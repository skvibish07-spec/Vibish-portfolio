// The frame, in one fixed order:
//   1. extra simulation passes (pointer field, particles ...)
//   2. each live room into its own half-float target with two outputs:
//      colour, and gBloom (glow colour premultiplied by its weight)
//   3. the join: one fullscreen triangle that mixes two rooms (only while joining)
//   4. DOM-bound planes on top of that frame (behind a DOM chapter the room is
//      first copied in its quiet state, so the planes themselves stay clear)
//   5. selective bloom from the gBloom output
//   6. one merged final pass to the screen: bend, colour split, quiet, add bloom,
//      reveal (loader), tone map, grade, vignette, grain, dither
// One room draws most of the time, two during a join.

import {
  WebGLRenderTarget, DepthTexture, ShaderMaterial, Mesh, BufferGeometry, Float32BufferAttribute, Camera, Vector2, Color,
  HalfFloatType, UnsignedByteType, RGBAFormat, LinearFilter, DataTexture, NearestFilter,
} from '../lib/three.module.min.js';
import { CHUNK } from './chunks.js';
import { Bloom } from './bloom.js';
import { GRAIN_SIZE } from './noise.js';

export const FINISH_DEFAULTS = { grain: 0.05, vignette: 0.2, fringe: 0.005, bloom: 0.6, bend: 0.012, exposure: 1 };

const JOIN_HEAD = /* glsl */ `
uniform sampler2D tA;
uniform sampler2D tB;
uniform sampler2D tGlowA;
uniform sampler2D tGlowB;
uniform float uJoin;
uniform float uJoinDir;
uniform float uQuietA;
uniform float uQuietB;
uniform vec3 uJoinColour;
uniform vec2 uJoinCentre;
varying vec2 vUv;
float stageEdgeAt(sampler2D t, vec2 uv, vec3 c) {
  vec2 px = 1.5 / uResolution;
  float l = luma(c);
  return (abs(luma(texture(t, uv + vec2(px.x, 0.0)).rgb) - l) + abs(luma(texture(t, uv + vec2(0.0, px.y)).rgb) - l)) * 8.0;
}
// The two rooms. uv is clamped by the targets; quiet rooms arrive already quiet.
vec3 roomA(vec2 uv) { vec3 c = texture(tA, uv).rgb; if (uQuietA > 0.0) c = stageQuiet(c, stageEdgeAt(tA, uv, c), uQuietA); return c; }
vec3 roomB(vec2 uv) { vec3 c = texture(tB, uv).rgb; if (uQuietB > 0.0) c = stageQuiet(c, stageEdgeAt(tB, uv, c), uQuietB); return c; }
vec3 glowA(vec2 uv) { return texture(tGlowA, uv).rgb * (1.0 - 0.85 * uQuietA); }
vec3 glowB(vec2 uv) { return texture(tGlowB, uv).rgb * (1.0 - 0.85 * uQuietB); }
float joinAspect() { return uResolution.x / uResolution.y; }
`;

// The quiet copy: used only when DOM-bound planes sit over a quiet room.
const QUIET_FRAGMENT = CHUNK.frag + CHUNK.quiet + /* glsl */ `
uniform sampler2D tA;
uniform sampler2D tGlowA;
uniform float uQuietA;
varying vec2 vUv;
void main() {
  vec3 c = texture(tA, vUv).rgb;
  vec2 px = 1.5 / uResolution;
  float l = luma(c);
  float edge = (abs(luma(texture(tA, vUv + vec2(px.x, 0.0)).rgb) - l) + abs(luma(texture(tA, vUv + vec2(0.0, px.y)).rgb) - l)) * 8.0;
  gl_FragColor = vec4(stageQuiet(c, edge, uQuietA), 1.0);
  gBloom = vec4(texture(tGlowA, vUv).rgb * (1.0 - 0.85 * uQuietA), 1.0);
}`;

const JOIN_MAIN = /* glsl */ `
void main() {
  vec3 colour = vec3(0.0);
  vec3 glow = vec3(0.0);
  join(vUv, clamp(uJoin, 0.0, 1.0), colour, glow);
  gl_FragColor = vec4(colour, 1.0);
  gBloom = vec4(max(glow, 0.0), 1.0);
}`;

function finalFragment(effects) {
  const decl = effects.map((e) => e.glsl).join('\n');
  const call = (slot, line) => effects.filter((e) => e.slot === slot).map(line).join('\n  ');
  return CHUNK.signals + CHUNK.common + CHUNK.front + CHUNK.noise + CHUNK.dither + CHUNK.quiet + CHUNK.tone + /* glsl */ `
uniform sampler2D tScene;
uniform sampler2D tBloom;
uniform sampler2D tGrain;
uniform float uBloomGain;
uniform float uGrain;
uniform vec2 uGrainShift;
uniform float uVignette;
uniform float uFringe;
uniform float uBend;
uniform float uQuiet;
uniform float uExposure;
uniform float uRevealA;
uniform float uRevealB;
varying vec2 vUv;
${decl}
void main() {
  vec2 uv = vUv;
  vec2 c = uv * 2.0 - 1.0;
  float r2 = dot(c, c);

  // 1. Bend: a slight bulge that only exists while the page is moving.
  uv = c * (1.0 + uBend * (r2 - 2.0) * 0.5) * 0.5 + 0.5;
  ${call('uv', (e) => `uv = ${e.name}(uv);`)}

  // 2. Colour split, growing toward the frame edge. The centre stays clean.
  vec3 col;
  if (uFringe > 0.0) {
    vec2 off = c * r2 * uFringe;
    col = vec3(texture(tScene, uv + off).r, texture(tScene, uv).g, texture(tScene, uv - off).b);
  } else {
    col = texture(tScene, uv).rgb;
  }

  // Quiet state behind DOM chapters: dim toward paper, keep the edge lines.
  if (uQuiet > 0.0) {
    vec2 px = 1.5 / uResolution;
    float l = luma(col);
    float edge = (abs(luma(texture(tScene, uv + vec2(px.x, 0.0)).rgb) - l) + abs(luma(texture(tScene, uv + vec2(0.0, px.y)).rgb) - l)) * 8.0;
    col = stageQuiet(col, edge, uQuiet);
  }

  // 3. Bloom, before tone mapping.
  col += texture(tBloom, uv).rgb * uBloomGain;
  ${call('hdr', (e) => `col = ${e.name}(col, uv);`)}

#ifdef STAGE_REVEAL
  // Loader: the live scene is under here from the first frame. Wipe A clears
  // blank paper into a line drawing of the scene; wipe B, a little behind,
  // replaces the drawing with the real picture behind a bright ragged front.
  if (uRevealB < 1.0) {
    if (uReduced > 0.5) {
      col = mix(uPaper, col, uRevealB);
    } else {
      float aspect = uResolution.x / uResolution.y;
      vec2 q = (vUv - 0.5) * vec2(aspect, 1.0);
      float d = length(q) / (0.5 * length(vec2(aspect, 1.0)));
      float n = tnoise(q * 0.55 + 0.37).g - 0.5;
      vec2 px = 1.25 / uResolution;
      float lx = luma(texture(tScene, uv + vec2(px.x, 0.0)).rgb) - luma(texture(tScene, uv - vec2(px.x, 0.0)).rgb);
      float ly = luma(texture(tScene, uv + vec2(0.0, px.y)).rgb) - luma(texture(tScene, uv - vec2(0.0, px.y)).rgb);
      float line = clamp(length(vec2(lx, ly)) * 9.0, 0.0, 1.0);
      vec3 sketch = mix(uPaper, uInk, line * 0.6);
      float fa = joinFront(uRevealA, 0.34);
      float ma = 1.0 - smoothstep(-0.05, 0.05, d + n * 0.5 - fa);
      vec3 waiting = mix(uPaper, sketch, ma);
      float eb = d + n * 0.42 - joinFront(uRevealB, 0.3);
      float mb = 1.0 - smoothstep(-0.006, 0.006, eb);
      float rim = joinRim(eb, 0.02) * joinEnvelope(uRevealB);
      col = mix(waiting, col, mb) + uAccent * rim * 1.6;
    }
  }
#endif

  // 4. Tone map. This is the only place it happens.
  col = stageTone(col * uExposure);
  // 5. Grade.
  ${call('grade', (e) => `col = ${e.name}(col, uv);`)}
  // 6. Vignette.
  col *= 1.0 - uVignette * smoothstep(0.35, 1.9, r2);

  col = stageEncode(col);

  // 7. Grain: by screen pixel, weighted to the midtones, stepped by the caller 24 times a second.
  float g = texture(tGrain, (gl_FragCoord.xy + uGrainShift) / ${GRAIN_SIZE}.0).r - 0.5;
  float l2 = luma(col);
  col += g * 2.0 * uGrain * (0.3 + 0.7 * 4.0 * l2 * (1.0 - l2));
  // 8. Dither, 1/255.
  col = dither(col, gl_FragCoord.xy);
  gl_FragColor = vec4(col, 1.0);
}`;
}

export class Pipeline {
  constructor(stage) {
    this.stage = stage;
    this.renderer = stage.renderer;
    this.signals = stage.signals;
    this.quality = stage.quality;
    this.finish = { ...FINISH_DEFAULTS, ...(stage.options.finish || {}) };
    this.hdr = stage.quality.hdr;
    this.width = 2;
    this.height = 2;
    this.passes = { sim: [], post: [] };
    this.effects = [];
    this.ran = [];
    this.held = 0;              // rooms drawn as their background last frame because their shaders were compiling
    this.binds = 0;             // render-target binds in the last frame
    this.reveal = { a: 0, b: 0, active: true };
    this.bloom = new Bloom(this.renderer, { hdr: this.hdr });
    this.frameTarget = null;

    this._pool = [];
    this._targets = new Set();
    this._composite = null;
    this._joins = new Map();
    this._camera = new Camera();
    this._geometry = new BufferGeometry();
    this._geometry.setAttribute('position', new Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
    this._mesh = new Mesh(this._geometry, null);
    this._mesh.frustumCulled = false;
    this._black = new DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1, RGBAFormat, UnsignedByteType);
    this._black.minFilter = this._black.magFilter = NearestFilter;
    this._black.needsUpdate = true;
    this._bg = new Float32Array(4);
    this._grainStep = -1;
    this._quietMaterial = null;

    // Count render-target binds (the scoring tool reads this through stage stats).
    const r = this.renderer;
    this._setTarget = r.setRenderTarget;
    this._bound = undefined;
    r.setRenderTarget = (target, ...rest) => {
      if (target !== this._bound) { this._bound = target; this.binds++; }
      return this._setTarget.call(r, target, ...rest);
    };

    this._finalUniforms = {
      tScene: { value: this._black }, tBloom: { value: this._black }, tGrain: { value: stage.noise.grain },
      uBloomGain: { value: 0 }, uGrain: { value: this.finish.grain }, uGrainShift: { value: new Vector2() },
      uVignette: { value: this.finish.vignette }, uFringe: { value: 0 }, uBend: { value: 0 }, uQuiet: { value: 0 },
      uExposure: { value: this.finish.exposure }, uRevealA: { value: 0 }, uRevealB: { value: 0 },
    };
    this._buildFinal();
  }

  _buildFinal() {
    if (this._final) { this._final.reveal.dispose(); this._final.plain.dispose(); }
    const fragmentShader = finalFragment(this.effects);
    const make = (defines) => {
      const m = new ShaderMaterial({ vertexShader: CHUNK.screenVert, fragmentShader, defines, depthTest: false, depthWrite: false });
      m.uniforms = this._finalUniforms;
      this.signals.bind(m);
      for (const e of this.effects) Object.assign(m.uniforms, e.uniforms || {});
      return m;
    };
    this._final = { reveal: make({ STAGE_REVEAL: 1 }), plain: make({}) };
  }

  /**
   * Add a function to the merged final pass. No new pass is created.
   *   { name, slot: 'uv' | 'hdr' | 'grade', glsl, uniforms }
   * slot 'uv':    glsl defines  vec2 name(vec2 uv)                 (lens effects, before the scene is read)
   * slot 'hdr':   glsl defines  vec3 name(vec3 colour, vec2 uv)    (after bloom, before tone mapping)
   * slot 'grade': glsl defines  vec3 name(vec3 colour, vec2 uv)    (after tone mapping, display-linear 0..1)
   * Add effects before stage.start() so they are warmed with everything else.
   */
  addEffect(effect) {
    if (!/^[A-Za-z_]\w*$/.test(effect.name)) throw new Error('Stage: effect name must be a GLSL identifier');
    this.effects = this.effects.filter((e) => e.name !== effect.name);
    this.effects.push({ slot: 'hdr', uniforms: {}, ...effect });
    this._buildFinal();
    return () => { this.effects = this.effects.filter((e) => e !== effect && e.name !== effect.name); this._buildFinal(); };
  }

  /**
   * Add a pass with its own buffers.
   *   { name, phase: 'sim' | 'post', enabled(ctx), render(ctx) }
   * 'sim' runs before the rooms (pointer field, particle simulation).
   * 'post' runs on the finished frame target before bloom (ctx.frame is a two-output target).
   * enabled() is asked every frame; a pass that returns false costs nothing.
   */
  addPass(pass) {
    const phase = pass.phase === 'post' ? 'post' : 'sim';
    this.passes[phase].push(pass);
    return () => { const i = this.passes[phase].indexOf(pass); if (i >= 0) this.passes[phase].splice(i, 1); };
  }

  _makeTarget(depth) {
    const options = {
      count: 2, type: this.hdr ? HalfFloatType : UnsignedByteType, format: RGBAFormat,
      minFilter: LinearFilter, magFilter: LinearFilter, depthBuffer: depth, stencilBuffer: false,
    };
    if (depth) options.depthTexture = new DepthTexture(this.width, this.height);
    const t = new WebGLRenderTarget(this.width, this.height, options);
    t.textures[0].name = 'colour';
    t.textures[1].name = 'gBloom';
    this._targets.add(t);
    return t;
  }

  /** The compositor's own two-output target (no depth). Free to draw into outside a frame. */
  scratch() {
    if (!this._composite) this._composite = this._makeTarget(false);
    return this._composite;
  }

  /** Give a room a target while it is live. */
  acquire(room) {
    if (!room.target) room.target = this._pool.pop() || this._makeTarget(true);
    return room.target;
  }
  release(room) {
    if (!room.target) return;
    this._pool.push(room.target);
    room.target = null;
  }

  setSize(cssWidth, cssHeight, dpr) {
    const r = this.renderer;
    r.setPixelRatio(dpr);
    r.setSize(cssWidth, cssHeight, false);
    const size = r.getDrawingBufferSize(new Vector2());
    const w = Math.max(size.x, 2), h = Math.max(size.y, 2);
    const q = this.quality;
    const small = q.tier <= 1 || !q.blur;
    if (w !== this.width || h !== this.height) {
      this.width = w; this.height = h;
      for (const t of this._targets) t.setSize(w, h);
    }
    this.bloom.resize(w, h, small ? 3 : 5, small ? 4 : 2);
    this.signals.uniforms.uResolution.value.set(w, h);
    this.signals.uniforms.uDpr.value = dpr;
  }

  /** Clear a two-output target: colour to `colour`, bloom to zero, depth to far. */
  clear(target, colour) {
    const r = this.renderer;
    r.setRenderTarget(target);
    r.state.buffers.color.setMask(true);
    r.state.buffers.depth.setMask(true);
    r.clear(true, true, false);
    const bg = this._bg;
    bg[0] = colour.r; bg[1] = colour.g; bg[2] = colour.b; bg[3] = 1;
    r.getContext().clearBufferfv(r.getContext().COLOR, 0, bg);
  }

  _draw(material, target) {
    this._mesh.material = material;
    this.renderer.setRenderTarget(target);
    this.renderer.render(this._mesh, this._camera);
  }

  _joinMaterial(def) {
    let m = this._joins.get(def);
    if (m) return m;
    const fragmentShader = CHUNK.frag + CHUNK.front + CHUNK.noise + CHUNK.blueNoise + CHUNK.quiet + JOIN_HEAD + def.glsl + JOIN_MAIN;
    m = new ShaderMaterial({ vertexShader: CHUNK.screenVert, fragmentShader, depthTest: false, depthWrite: false });
    this.signals.bind(m, {
      tA: null, tB: null, tGlowA: null, tGlowB: null, uJoin: 0, uJoinDir: 1, uQuietA: 0, uQuietB: 0,
      uJoinColour: new Color(), uJoinCentre: new Vector2(0.5, 0.5),
    });
    Object.assign(m.uniforms, def.uniforms || {});
    m.name = 'join:' + def.name;
    this._joins.set(def, m);
    return m;
  }

  _quiet() {
    if (!this._quietMaterial) {
      const m = new ShaderMaterial({ vertexShader: CHUNK.screenVert, fragmentShader: QUIET_FRAGMENT, depthTest: false, depthWrite: false });
      this.signals.bind(m, { tA: null, tGlowA: null, uQuietA: 0 });
      m.name = 'quiet';
      this._quietMaterial = m;
    }
    return this._quietMaterial;
  }

  _room(entry, veil, nextTexture, ctx) {
    const room = entry.room, u = this.signals.uniforms, r = this.renderer;
    const target = this.acquire(room);
    u.uProgress.value = entry.progress;
    u.uEnter.value = entry.enter;
    u.uLeave.value = entry.leave;
    u.uVeil.value = veil;
    u.uNext.value = nextTexture || this._black;
    if (room.compiling) {
      // Its shaders are still compiling (the loader started them): draw its background
      // for now rather than stall the whole loop on the compile.
      this.clear(target, room.background);
      this.held++;
    } else if (room.api.render) {
      // A room may take over its own drawing (extra buffers, glass backdrops ...).
      ctx.target = target; ctx.next = nextTexture; ctx.room = room;
      ctx.clear = () => this.clear(target, room.background);
      room.api.render(ctx);
    } else {
      this.clear(target, room.background);
      r.render(room.scene, room.camera);
    }
    this.ran.push('room:' + room.name);
    return target;
  }

  /** Draw one frame from the state made by Chapters.update(). */
  render(state) {
    const r = this.renderer, stage = this.stage, u = this.signals.uniforms, f = this.finish, fu = this._finalUniforms;
    const ran = this.ran;
    ran.length = 0;
    this.held = 0;
    r.info.reset();
    this.binds = 0;
    this._bound = undefined;
    const ctx = { renderer: r, stage, pipeline: this, signals: this.signals, state, width: this.width, height: this.height, frame: null };

    for (const pass of this.passes.sim) {
      if (pass.enabled && !pass.enabled(ctx)) continue;
      pass.render(ctx);
      ran.push(pass.name);
    }

    const a = state && state.a && state.a.room ? state.a : null;
    const b = state && state.b && state.b.room ? state.b : null;
    const join = b ? state.join : null;
    let frame = null;

    if (a) {
      let needA = true, needB = !!join, veilA = 0, veilB = 0;
      if (join) {
        if (join.def.needs) { const n = join.def.needs(join.p); needA = n.a !== false; needB = n.b !== false; }
        if (join.def.veil) { const v = join.def.veil(join.p); veilA = v[0]; veilB = v[1]; }
      }
      // Next room first, so the current room can show it inside itself (uNext).
      let targetB = null;
      if (join) { targetB = this.acquire(b.room); if (needB) this._room(b, veilB, null, ctx); }
      const targetA = this.acquire(a.room);
      if (needA) this._room(a, veilA, targetB ? targetB.textures[0] : null, ctx);

      if (join) {
        const m = this._joinMaterial(join.def), ju = m.uniforms;
        if (!this._composite) this._composite = this._makeTarget(false);
        ju.tA.value = targetA.textures[0]; ju.tGlowA.value = targetA.textures[1];
        ju.tB.value = targetB.textures[0]; ju.tGlowB.value = targetB.textures[1];
        ju.uJoin.value = join.p;
        ju.uJoinDir.value = stage.scroll ? stage.scroll.direction : 1;
        ju.uQuietA.value = a.quiet;
        ju.uQuietB.value = b.quiet;
        const jc = join.def.colour;
        if (jc && jc.isColor) ju.uJoinColour.value.copy(jc);
        else ju.uJoinColour.value.copy(u[jc === 'paper' ? 'uPaper' : jc === 'ink' ? 'uInk' : jc === 'accent' ? 'uAccent' : jc === 'shade' ? 'uShade' : 'uFog'].value);
        if (join.def.prepare) join.def.prepare(ju, { p: join.p, direction: ju.uJoinDir.value, state, stage });
        this._draw(m, this._composite);
        ran.push('join:' + join.def.name);
        frame = this._composite;
        fu.uQuiet.value = 0;
      } else if (a.quiet > 0 && stage.mirror && stage.mirror.visible > 0) {
        // Planes are about to be drawn on this frame: quieten the room first, in a copy.
        if (!this._composite) this._composite = this._makeTarget(false);
        const m = this._quiet(), qu = m.uniforms;
        qu.tA.value = targetA.textures[0]; qu.tGlowA.value = targetA.textures[1];
        qu.uQuietA.value = a.quiet;
        this._draw(m, this._composite);
        ran.push('quiet');
        frame = this._composite;
        fu.uQuiet.value = 0;
      } else {
        frame = targetA;
        fu.uQuiet.value = a.quiet;
      }
    }

    if (frame) {
      const mirror = stage.mirror;
      if (mirror && mirror.visible > 0) {
        r.setRenderTarget(frame);
        r.render(mirror.scene, mirror.camera);
        ran.push('mirror');
      }
      ctx.frame = frame;
      for (const pass of this.passes.post) {
        if (pass.enabled && !pass.enabled(ctx)) continue;
        pass.render(ctx);
        ran.push(pass.name);
      }
    }
    this.frameTarget = frame;

    // Bloom from the second output only.
    let glow = null;
    if (frame && f.bloom > 0) {
      glow = this.bloom.render(frame.textures[1], frame.width, frame.height);
      ran.push('bloom');
    }

    // The one final pass.
    const reduced = this.quality.reduced;
    const speed = Math.abs(u.uVelocity.value);
    fu.tScene.value = frame ? frame.textures[0] : this._black;
    fu.tBloom.value = glow || this._black;
    fu.uBloomGain.value = glow ? f.bloom * (2 / this.bloom.down.length) * (1 - 0.85 * fu.uQuiet.value) : 0;
    fu.uGrain.value = f.grain;
    fu.uVignette.value = f.vignette;
    fu.uExposure.value = f.exposure;
    // A trace of colour split at rest, the full amount only while the page moves.
    fu.uFringe.value = this.quality.blur ? f.fringe * (reduced ? 0.15 : 0.15 + 1.3 * Math.min(speed * 1.5, 1)) : 0;
    fu.uBend.value = reduced ? 0 : f.bend * Math.min(speed * 1.5, 1);
    fu.uRevealA.value = this.reveal.a;
    fu.uRevealB.value = this.reveal.b;
    // Grain steps 24 times a second whatever the display rate.
    const step = Math.floor(u.uTime.value * 24) % 64;
    if (step !== this._grainStep) {
      this._grainStep = step;
      const hx = (Math.imul(step + 1, 0x9e3779b1) >>> 0) % GRAIN_SIZE;
      const hy = (Math.imul(step + 7, 0x85ebca77) >>> 0) % GRAIN_SIZE;
      fu.uGrainShift.value.set(hx, hy);
    }
    this._draw(this.reveal.active ? this._final.reveal : this._final.plain, null);
    ran.push('final');
    return ran;
  }

  /**
   * Compile and run every engine program once with empty inputs, so nothing
   * compiles on the first join or the first frame after the reveal.
   */
  warm(joinDefs = []) {
    const r = this.renderer, scratch = new WebGLRenderTarget(4, 4, { depthBuffer: false });
    if (!this._composite) this._composite = this._makeTarget(false);
    for (const def of joinDefs) {
      if (!def) continue;
      const m = this._joinMaterial(def), ju = m.uniforms;
      ju.tA.value = ju.tB.value = ju.tGlowA.value = ju.tGlowB.value = this._black;
      this._draw(m, this._composite);
    }
    const q = this._quiet();
    q.uniforms.tA.value = q.uniforms.tGlowA.value = this._black;
    this._draw(q, this._composite);
    this.bloom.render(this._black, 1, 1);
    this._finalUniforms.tScene.value = this._black;
    this._finalUniforms.tBloom.value = this._black;
    this._draw(this._final.reveal, scratch);
    this._draw(this._final.plain, scratch);
    r.setRenderTarget(null);
    scratch.dispose();
  }

  dispose() {
    for (const t of this._targets) { if (t.depthTexture) t.depthTexture.dispose(); t.dispose(); }
    this._targets.clear();
    this._pool.length = 0;
    this._composite = null;
    for (const m of this._joins.values()) m.dispose();
    this._joins.clear();
    if (this._quietMaterial) this._quietMaterial.dispose();
    this.renderer.setRenderTarget = this._setTarget;
    this._final.reveal.dispose();
    this._final.plain.dispose();
    this.bloom.dispose();
    this._geometry.dispose();
    this._black.dispose();
  }
}
