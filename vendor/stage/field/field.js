// The shared pointer field: one small texture per stage that remembers how the
// pointer moved, bound to `uField` in every material. A single gesture then
// changes every material that reads it, in the same place at the same time.
//
//   new Stage({ field: 'paint' })       8-bit, quarter resolution, no solver (default mode)
//   new Stage({ field: 'fluid' })       half-float 128 x 128 with one pressure iteration: the wake curls
//   new Stage({ field: false })         never made
//   new Stage({ field: { mode: 'paint', radius: 0.085, ghost: 3 } })
//
// With no `field` option the field is made the first time a reader asks for it
// (a material, picture or particle option), so a page without readers pays nothing.
//
// Texture layout, both modes: rg = flow + 0.5 (screen heights, the same scale on x
// and y; 0.5 is about 2.3 screen heights a second), b = stroke weight (fades in
// about a second), a = linger (fades in two to three seconds).
//
// Both modes: the stroke is stamped along the segment between the last and the
// current pointer position, the buffer shifts with the page so marks stay on the
// content they were made on, every fade is frame-rate correct, and the pass stops
// when the field is empty. The ghost pointer of core/pointer.js feeds it on touch
// screens and after 3 s without input. A chapter writes only while it is the
// current one: `stage.chapter(id, { field: false })` stops it there, a number
// scales the stroke. Reduced motion halves the force and removes drift and curl.

import {
  WebGLRenderTarget, ShaderMaterial, Mesh, BufferGeometry, Float32BufferAttribute, Camera, Vector4,
  UnsignedByteType, HalfFloatType, RGBAFormat, LinearFilter, ClampToEdgeWrapping,
} from '../lib/three.module.min.js';
import { CHUNK } from '../render/chunks.js';
import { clamp, damp, decay } from '../core/clock.js';

export const FIELD_MODES = ['paint', 'fluid'];
const STAMPS = 4;

/** Defaults. Fades are per 60 Hz frame; lengths are screen heights. */
export const FIELD_DEFAULTS = {
  paint: {
    scale: 0.25,          // share of the canvas resolution (0.2 on the phone tier and after an adaptive step)
    radius: 0.095,        // stroke half-width
    follow: 0.3,          // how fast the stroke chases the pointer (share per frame)
    threshold: 0.45,      // pointer speed (heights per second) that gives a full-strength stroke
    gain: 0.22,           // flow stored per height-per-second of pointer speed
    flowFade: 0.98, weightFade: 0.955, lingerFade: 0.985,
    push: 0.02,           // self-advection: how far the stroke carries itself per frame at full flow
    curl: 1,              // drift from the noise tile
    ghost: 3,             // the ghost pointer moves slowly; its stroke is boosted by this
    floor: 0.004,         // smallest change per 60 Hz frame, so 8-bit values always reach zero
  },
  fluid: {
    size: 128,
    radius: 0.05,         // splat radius
    follow: 0.3, threshold: 0.45, gain: 0.22,
    flowFade: 0.985, weightFade: 0.9, lingerFade: 0.975, pressureFade: 0.8,
    curl: 8,              // vorticity
    advect: 0.03,         // how far the fluid carries itself per frame at full flow
    ghost: 3,
    floor: 0.0006,
  },
};

const HEAD = CHUNK.noise + /* glsl */ `
uniform sampler2D tPrev;
uniform vec4 uSeg[${STAMPS}];       // from.xy, to.xy (screen uv)
uniform vec4 uStamp[${STAMPS}];     // flow.xy, strength, radius
uniform int uCount;
uniform vec4 uFade;        // multipliers for this frame: flow, weight, linger; w = smallest step
uniform vec4 uMove;        // x scroll shift (uv), y self-advection, z curl, w aspect
varying vec2 vUv;
float segDistance(vec2 uv, vec4 seg, vec2 iso) {
  vec2 p = (uv - seg.xy) / iso, ab = (seg.zw - seg.xy) / iso;
  float t = clamp(dot(p, ab) / max(dot(ab, ab), 1e-9), 0.0, 1.0);
  return length(p - ab * t);
}
float insideUnit(vec2 p) { return step(0.0, p.x) * step(p.x, 1.0) * step(0.0, p.y) * step(p.y, 1.0); }
`;

// ---- paint: one pass ------------------------------------------------------------

const PAINT = HEAD + /* glsl */ `
const float MID = 128.0 / 255.0;
uniform float uRound;      // this frame's rounding offset, in 8-bit steps (-0.5..0.5)
// The larger of the two losses: the multiplier, or the smallest step. So a value always reaches zero.
float fade(float v, float f) {
  float a = abs(v);
  return sign(v) * min(a * f, max(a - uFade.w, 0.0));
}
void main() {
  vec2 iso = vec2(1.0 / uMove.w, 1.0);
  // Marks stay with the page, and the stroke carries itself along.
  vec2 look = vUv - vec2(0.0, uMove.x);
  vec4 here = texture(tPrev, look);
  look -= (here.xy - MID) * uMove.y * iso;
  if (uMove.z > 0.0) {
    // A slight curl from the noise tile, only where there is a stroke.
    vec2 q = vUv * vec2(uMove.w, 1.0) * 1.3 + uTime * 0.04;
    float n0 = tnoise(q).r;
    vec2 curl = vec2(tnoise(q + vec2(0.0, 0.03)).r - n0, n0 - tnoise(q + vec2(0.03, 0.0)).r);
    look += curl * uMove.z * here.z * iso;
  }
  vec4 f = texture(tPrev, look);
  float inside = insideUnit(look);
  vec2 v = (f.xy - MID) * inside;
  float w = f.z * inside, l = f.w * inside;
  v = vec2(fade(v.x, uFade.x), fade(v.y, uFade.x));
  w = fade(w, uFade.y);
  l = fade(l, uFade.z);
  for (int i = 0; i < ${STAMPS}; i++) {
    if (i >= uCount) break;
    float fall = 1.0 - smoothstep(0.0, uStamp[i].w, segDistance(vUv, uSeg[i], iso));
    float s = fall * fall * uStamp[i].z;
    v = mix(v, uStamp[i].xy, s);
    w = max(w, s);
    l = max(l, s);
  }
  // 8 bits cannot hold a slow fade: the rounding point moves every frame (the same for every texel,
  // so there is no grain), and over a few frames the stored value follows the exact one at any frame rate.
  gl_FragColor = vec4(v + MID, w, l) + uRound / 255.0;
}`;

// ---- fluid: three passes ----------------------------------------------------------

// 1. Carry the page shift, add the vorticity force and the splats.
const FLUID_FORCE = HEAD + /* glsl */ `
uniform vec2 uTexel;
vec2 velAt(vec2 uv) { return texture(tPrev, uv).xy - 0.5; }
float curlAt(vec2 uv) {
  return (velAt(uv + vec2(uTexel.x, 0.0)).y - velAt(uv - vec2(uTexel.x, 0.0)).y)
       - (velAt(uv + vec2(0.0, uTexel.y)).x - velAt(uv - vec2(0.0, uTexel.y)).x);
}
void main() {
  vec2 iso = vec2(1.0 / uMove.w, 1.0);
  vec2 look = vUv - vec2(0.0, uMove.x);
  float inside = insideUnit(look);
  vec4 f = texture(tPrev, look);
  vec2 v = (f.xy - 0.5) * inside;
  float w = f.z * inside, l = f.w * inside;
  if (uMove.z > 0.0) {
    float c = curlAt(look);
    vec2 grad = vec2(abs(curlAt(look + vec2(uTexel.x, 0.0))) - abs(curlAt(look - vec2(uTexel.x, 0.0))),
                     abs(curlAt(look + vec2(0.0, uTexel.y))) - abs(curlAt(look - vec2(0.0, uTexel.y))));
    grad /= length(grad) + 1e-4;
    v += vec2(grad.y, -grad.x) * c * uMove.z;
  }
  for (int i = 0; i < ${STAMPS}; i++) {
    if (i >= uCount) break;
    float d = segDistance(vUv, uSeg[i], iso);
    float s = exp(-d * d / (uStamp[i].w * uStamp[i].w)) * uStamp[i].z;
    v = mix(v, uStamp[i].xy, min(s, 1.0));
    w = min(w + s, 1.0);
    l = max(l, min(s, 1.0));
  }
  gl_FragColor = vec4(clamp(v, -0.5, 0.5) + 0.5, w, l);
}`;

// 2. One relaxation of the pressure, from the faded old pressure.
const FLUID_PRESSURE = /* glsl */ `
uniform sampler2D tVel;
uniform sampler2D tPressure;
uniform vec2 uTexel;
uniform float uPressureFade;
varying vec2 vUv;
void main() {
  vec2 ex = vec2(uTexel.x, 0.0), ey = vec2(0.0, uTexel.y);
  float div = 0.5 * ((texture(tVel, vUv + ex).x - texture(tVel, vUv - ex).x) + (texture(tVel, vUv + ey).y - texture(tVel, vUv - ey).y));
  float p = (texture(tPressure, vUv + ex).x + texture(tPressure, vUv - ex).x + texture(tPressure, vUv + ey).x + texture(tPressure, vUv - ey).x) * uPressureFade;
  gl_FragColor = vec4((p - div) * 0.25, 0.0, 0.0, 1.0);
}`;

// 3. Take the pressure slope out, carry everything along the flow, fade.
const FLUID_ADVECT = /* glsl */ `
uniform sampler2D tVel;
uniform sampler2D tPressure;
uniform vec2 uTexel;
uniform vec4 uFade;       // flow, weight, linger multipliers; w = straight-line loss
uniform vec4 uMove;       // y advection, w aspect
varying vec2 vUv;
vec2 projected(vec2 uv) {
  vec2 ex = vec2(uTexel.x, 0.0), ey = vec2(0.0, uTexel.y);
  vec2 slope = 0.5 * vec2(texture(tPressure, uv + ex).x - texture(tPressure, uv - ex).x, texture(tPressure, uv + ey).x - texture(tPressure, uv - ey).x);
  return texture(tVel, uv).xy - 0.5 - slope;
}
void main() {
  vec2 iso = vec2(1.0 / uMove.w, 1.0);
  vec2 from = vUv - projected(vUv) * uMove.y * iso;
  vec2 v = projected(from) * uFade.x;
  v -= sign(v) * min(abs(v), vec2(uFade.w));
  vec4 f = texture(tVel, from);
  float w = f.z * uFade.y, l = f.w * uFade.z;
  if (w < 0.002) w = 0.0;
  if (l < 0.002) l = 0.0;
  gl_FragColor = vec4(clamp(v, -0.5, 0.5) + 0.5, w, l);
}`;

const fields = new WeakMap();

export class Field {
  constructor(stage, options = {}) {
    this.stage = stage;
    let mode = options.mode || 'paint';
    if (!FIELD_MODES.includes(mode)) throw new Error(`Stage field: mode "${mode}" is not one of ${FIELD_MODES.join(', ')}`);
    this.wanted = mode;
    this.mode = mode;
    this.options = { ...FIELD_DEFAULTS[mode], ...options, mode };
    this.awake = false;           // false: the pass does not run and the texture is exactly neutral
    this.runs = 0;                // passes run since the start (tests read this)
    this.idleFrames = 0;          // frames since the last stroke
    this.held = false;            // hold(true): the wake stays as it is (stills, posters, tests)
    this.width = 0;
    this.height = 0;
    this.pos = { x: 0.5, y: 0.5 };
    this.texture = null;

    this._attached = false;
    this._targets = null;
    this._extra = null;           // fluid: the working buffer and the pressure pair
    this._index = 0;
    this._dirty = true;
    this._pending = false;        // a step is due this clock frame
    this._ending = false;         // the last step: clear to neutral, then sleep
    this._shift = 0;
    this._scrollY = null;
    this._idleBefore = 999;
    this._driver = 0;
    this._peaks = [0, 0, 0];      // upper bounds of flow, weight, linger still in the buffer
    this._tail = 0;
    this._tick = 0;
    this._count = 0;
    this._queued = [];
    this._off = [];
    this._camera = new Camera();
    this._geometry = null;
    this._mesh = null;
    this._materials = null;
    this._uniforms = {
      tPrev: { value: null },
      uSeg: { value: Array.from({ length: STAMPS }, () => new Vector4()) },
      uStamp: { value: Array.from({ length: STAMPS }, () => new Vector4()) },
      uCount: { value: 0 },
      uFade: { value: new Vector4(1, 1, 1, 0.004) },
      uMove: { value: new Vector4(0, 0, 0, 1) },
      uTexel: { value: { x: 1 / 128, y: 1 / 128 } },
      uRound: { value: 0 },
      tVel: { value: null }, tPressure: { value: null }, uPressureFade: { value: 0.8 },
    };
    if (stage.pipeline) this.attach();
  }

  /** Called once the stage has a renderer and a pipeline. */
  attach() {
    if (this._attached) return this;
    const stage = this.stage;
    this._attached = true;
    if (this.mode === 'fluid' && !stage.quality.hdr) {
      // No float targets on this device: the painted buffer gives most of the look.
      this.mode = 'paint';
      this.options = { ...FIELD_DEFAULTS.paint, ...this.options, ...FIELD_DEFAULTS.paint, mode: 'paint' };
    }
    this._geometry = new BufferGeometry();
    this._geometry.setAttribute('position', new Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
    this._mesh = new Mesh(this._geometry, null);
    this._mesh.frustumCulled = false;
    const make = (fragmentShader) => {
      const m = new ShaderMaterial({ vertexShader: CHUNK.screenVert, fragmentShader, depthTest: false, depthWrite: false });
      stage.signals.bind(m);
      Object.assign(m.uniforms, this._uniforms);
      return m;
    };
    this._materials = this.mode === 'fluid'
      ? { force: make(FLUID_FORCE), pressure: make(FLUID_PRESSURE), advect: make(FLUID_ADVECT) }
      : { paint: make(PAINT) };
    this._off.push(
      stage.pipeline.addPass({ name: 'field', phase: 'sim', enabled: () => this._pending && (this.awake || this._ending), render: (ctx) => this._render(ctx) }),
      stage.onFrame(() => this.update(), { order: 0 }),
      stage.on('resize', () => { this._dirty = true; }),
      stage.on('quality', () => { this._dirty = true; }),
    );
    return this;
  }

  /** Change options at run time: field.set({ radius: 0.12 }). */
  set(options = {}) { Object.assign(this.options, options); return this; }

  /**
   * Add a stroke by hand (an object moving through the scene, a click): from and to
   * are screen uv [x, y] with y up. options: { strength 1, radius, flow [x, y] }.
   * It is drawn on the next frame; up to three a frame besides the pointer.
   */
  stamp(from, to = from, options = {}) {
    if (this._queued.length >= STAMPS - 1) return this;
    this._queued.push({ from, to, strength: options.strength == null ? 1 : options.strength, radius: options.radius, flow: options.flow });
    this.stage.invalidate();
    return this;
  }

  /** Stop the field where it is: nothing fades and nothing new is written until hold(false). */
  hold(on = true) { this.held = !!on; if (!on) this._idleBefore = 0; this.stage.invalidate(2); return this; }

  /** Empty the field now. */
  clear() {
    if (this._targets) this._ending = true;
    this.awake = false;
    this._tail = 0;
    this._peaks[0] = this._peaks[1] = this._peaks[2] = 0;
    this._pending = true;
    this.stage.invalidate(2);
    return this;
  }

  _slot(i, ax, ay, bx, by, fx, fy, strength, radius) {
    this._uniforms.uSeg.value[i].set(ax, ay, bx, by);
    this._uniforms.uStamp.value[i].set(fx, fy, strength, radius);
  }

  /** Compile the programs and make the buffers before the first stroke, so it never hitches. */
  _warm() {
    this._warmed = true;
    this._ensure();
    this._uniforms.uCount.value = 0;
    this._uniforms.tPrev.value = this._targets[0].texture;
    if (this.mode === 'paint') this._draw(this._materials.paint, this._targets[1]);
    else {
      const x = this._extra;
      this._uniforms.tVel.value = x.work.texture; this._uniforms.tPressure.value = x.pressure[0].texture;
      this._draw(this._materials.force, x.work);
      this._draw(this._materials.pressure, x.pressure[1]);
      this._draw(this._materials.advect, this._targets[1]);
    }
    this._wipe();
    this.stage.renderer.setRenderTarget(null);
  }

  /** Once per clock frame, after the pointer and the scroll have been read. */
  update() {
    const stage = this.stage, ptr = stage.pointer, o = this.options, size = stage.size;
    const dt = stage.clock.rawDt;
    if (dt <= 0 || stage.isStatic) return;
    if (!this._warmed && size.pixelWidth > 2) this._warm();
    if (this.held) { this._queued.length = 0; this._scrollY = null; return; }
    const aspect = size.aspect || 1, reduced = stage.quality.reduced;
    const u = this._uniforms;

    // Where the stroke is, and how it moved. A pointer that has just arrived starts a new stroke there.
    const ghost = clamp(ptr.ghost);
    const driver = ghost > 0.01 ? 1 : 0;
    const tx = driver ? ptr.uv.x : ptr.raw.x, ty = driver ? ptr.uv.y : ptr.raw.y;
    const fresh = (ptr.idle === 0 && this._idleBefore > 0.5) || (driver !== this._driver && !driver);
    this._idleBefore = ptr.idle;
    this._driver = driver;
    const px = fresh ? tx : this.pos.x, py = fresh ? ty : this.pos.y;
    let nx = damp(px, tx, o.follow, dt), ny = damp(py, ty, o.follow, dt);
    if (Math.abs(nx - tx) + Math.abs(ny - ty) < 2e-4) { nx = tx; ny = ty; }
    this.pos.x = nx; this.pos.y = ny;
    const dx = (nx - px) * aspect, dy = ny - py;
    const boost = 1 + (o.ghost - 1) * ghost;
    const speed = Math.hypot(dx, dy) / dt * boost;

    // Only the current chapter writes.
    const state = stage.chapters.state, chapter = state ? state.chapter : null;
    let gain = chapter && chapter.field === false ? 0 : chapter && typeof chapter.field === 'number' ? chapter.field : 1;
    if (reduced) gain *= 0.5;
    if (stage.loader.phase !== 'done' && stage.loader.phase !== 'reveal') gain = 0;

    let count = 0;
    const strength = clamp(speed / o.threshold) * Math.min(gain, 1);
    if (strength > 0.004) {
      const k = o.gain * boost * gain / dt;
      this._slot(count++, px, py, nx, ny, clamp(dx * k, -0.5, 0.5), clamp(dy * k, -0.5, 0.5), strength, o.radius);
    }
    for (const q of this._queued) {
      const ax = q.from[0], ay = q.from[1], bx = q.to[0], by = q.to[1];
      const calm = reduced ? 0.5 : 1;
      const fx = (q.flow ? q.flow[0] : clamp((bx - ax) * aspect * 4, -0.5, 0.5)) * calm, fy = (q.flow ? q.flow[1] : clamp((by - ay) * 4, -0.5, 0.5)) * calm;
      this._slot(count++, ax, ay, bx, by, fx, fy, clamp(q.strength * calm), q.radius || o.radius);
    }
    this._queued.length = 0;
    this._count = count;
    u.uCount.value = count;

    // The page moved: the marks move with it.
    const page = stage.scroll.mode === 'page';
    const y = stage.scroll.dom != null ? stage.scroll.dom : stage.scroll.y;
    if (this._scrollY != null && page && this.awake) this._shift += (y - this._scrollY) / Math.max(size.height, 1);
    this._scrollY = y;

    // Fades for this frame, and the same fades on the largest value that can still be in the buffer.
    const fv = decay(o.flowFade, dt), fw = decay(o.weightFade, dt), fl = decay(o.lingerFade, dt);
    const least = o.floor * dt * 60;
    u.uFade.value.set(fv, fw, fl, least);
    this._tick = (this._tick + 1) % 4096;
    u.uRound.value = (((this._tick * 0.6180339887) % 1) - 0.5) * 0.98;
    const p = this._peaks;
    if (this.mode === 'paint') {
      const step = (v, f) => Math.max(Math.min(v * f, v - least), 0);
      p[0] = step(p[0], fv); p[1] = step(p[1], fw); p[2] = step(p[2], fl);
      // Below half a step of 8 bits the stored value is zero, give or take the rounding: a short tail covers that.
      for (let i = 0; i < 3; i++) if (p[i] < 0.5 / 255) p[i] = 0;
      if (count) { p[0] = 0.5; p[1] = p[2] = 1; }
    } else {
      p[0] = Math.max(p[0] * fv - least, 0); p[1] *= fw; p[2] *= fl;
      if (p[0] < 0.003) p[0] = 0;
      if (p[1] < 0.002) p[1] = 0;
      if (p[2] < 0.002) p[2] = 0;
      if (count) { p[0] = 0.55; p[1] = p[2] = 1; }
    }
    this.idleFrames = count ? 0 : this.idleFrames + 1;
    if (p[0] > 0 || p[1] > 0 || p[2] > 0 || count) this._tail = 10;
    else if (this._tail > 0) this._tail--;
    const live = this._tail > 0;

    const drift = reduced ? 0 : 1, f60 = dt * 60;
    if (this.mode === 'paint') u.uMove.value.set(this._shift, o.push * f60 * drift, 0.0045 * o.curl * f60 * drift, aspect);
    else u.uMove.value.set(this._shift, o.advect * f60 * drift, 0.012 * o.curl * f60 * drift, aspect);
    u.uPressureFade.value = decay(o.pressureFade || 0.8, dt);

    // While the pointer is awake the stage draws anyway; after that the field asks for its own frames.
    if (live) {
      this.awake = true;
      this._ending = false;
      this._pending = true;
      if (!ptr.active) stage.invalidate();
    } else if (this.awake) {
      // Empty: one last step clears the buffer to exactly neutral, then the pass stops.
      this.awake = false;
      this._ending = true;
      this._pending = true;
      stage.invalidate(2);
    }
  }

  _ensure() {
    const stage = this.stage, o = this.options, q = stage.quality;
    let w, h, type;
    if (this.mode === 'fluid') { w = h = o.size; type = HalfFloatType; }
    else {
      const scale = q.tier <= 1 || !q.blur ? Math.min(o.scale, 0.2) : o.scale;
      const pw = stage.size.pixelWidth, ph = stage.size.pixelHeight;
      const cut = Math.min(1, 480 / Math.max(pw * scale, ph * scale, 1));
      w = Math.max(Math.round(pw * scale * cut), 8); h = Math.max(Math.round(ph * scale * cut), 8);
      type = UnsignedByteType;
    }
    if (this._targets && !this._dirty) return;
    this._dirty = false;
    if (this._targets && this.width === w && this.height === h) return;
    const make = () => {
      const t = new WebGLRenderTarget(w, h, { type, format: RGBAFormat, minFilter: LinearFilter, magFilter: LinearFilter, depthBuffer: false, stencilBuffer: false });
      t.texture.wrapS = t.texture.wrapT = ClampToEdgeWrapping;
      t.texture.generateMipmaps = false;
      return t;
    };
    this._free();
    this._targets = [make(), make()];
    if (this.mode === 'fluid') this._extra = { work: make(), pressure: [make(), make()], p: 0 };
    this.width = w; this.height = h;
    this._uniforms.uTexel.value.x = 1 / w; this._uniforms.uTexel.value.y = 1 / h;
    this._wipe();
  }

  /** Every buffer to exactly neutral. */
  _wipe() {
    // The values are written as they are (the renderer's own clear would premultiply them by alpha).
    const r = this.stage.renderer, gl = r.getContext();
    const mid = this.mode === 'paint' ? 128 / 255 : 0.5;
    const neutral = new Float32Array([mid, mid, 0, 0]), zero = new Float32Array(4);
    const all = [...this._targets, ...(this._extra ? [this._extra.work] : [])];
    r.state.buffers.color.setMask(true);
    for (const t of all) { r.setRenderTarget(t); gl.clearBufferfv(gl.COLOR, 0, neutral); }
    if (this._extra) for (const t of this._extra.pressure) { r.setRenderTarget(t); gl.clearBufferfv(gl.COLOR, 0, zero); }
    this.texture = this._targets[this._index].texture;
    this.stage.signals.uniforms.uField.value = this.texture;
  }

  _draw(material, target) {
    this._mesh.material = material;
    const r = this.stage.renderer;
    r.setRenderTarget(target);
    r.render(this._mesh, this._camera);
  }

  _render() {
    this._ensure();
    this._pending = false;
    if (this._ending) {
      this._ending = false;
      this._shift = 0;
      this._wipe();
      return;
    }
    const u = this._uniforms, read = this._targets[this._index], write = this._targets[1 - this._index];
    if (this.mode === 'paint') {
      u.tPrev.value = read.texture;
      this._draw(this._materials.paint, write);
    } else {
      const x = this._extra, pOld = x.pressure[x.p], pNew = x.pressure[1 - x.p];
      u.tPrev.value = read.texture;
      this._draw(this._materials.force, x.work);
      u.tVel.value = x.work.texture;
      u.tPressure.value = pOld.texture;
      this._draw(this._materials.pressure, pNew);
      u.tPressure.value = pNew.texture;
      this._draw(this._materials.advect, write);
      x.p = 1 - x.p;
    }
    this._index = 1 - this._index;
    this._shift = 0;
    this.runs++;
    this.texture = write.texture;
    this.stage.signals.uniforms.uField.value = this.texture;
  }

  _free() {
    if (this._targets) for (const t of this._targets) t.dispose();
    if (this._extra) { this._extra.work.dispose(); for (const t of this._extra.pressure) t.dispose(); }
    this._targets = null; this._extra = null;
  }

  dispose() {
    for (const off of this._off) off();
    this._off.length = 0;
    this._free();
    if (this._materials) for (const k in this._materials) this._materials[k].dispose();
    if (this._geometry) this._geometry.dispose();
    const signals = this.stage.signals;
    if (signals.uniforms.uField.value === this.texture) signals.uniforms.uField.value = signals._neutralField;
    this.awake = false;
    fields.delete(this.stage);
    if (this.stage.field === this) this.stage.field = null;
  }
}

/**
 * The field of a stage. Made on first use unless the stage was created with
 * `field: false` (then null). Library readers call this; so can a site:
 * `const f = field.of(stage)`.
 */
export function fieldOf(stage, options) {
  let f = fields.get(stage);
  if (f) return f;
  const spec = stage.options ? stage.options.field : undefined;
  if (spec === false) return null;
  const given = typeof spec === 'string' ? { mode: spec } : spec && typeof spec === 'object' ? spec : {};
  f = new Field(stage, { ...given, ...(options || {}) });
  fields.set(stage, f);
  stage.field = f;
  return f;
}

/** The field of a stage only if one exists. */
export function fieldIf(stage) { return fields.get(stage) || null; }

/** Called by the stage when its renderer exists: make the field it was asked for, attach one made early. */
export function mountField(stage) {
  const spec = stage.options ? stage.options.field : undefined;
  const f = spec ? fieldOf(stage) : fields.get(stage);
  if (f) f.attach();
  if (stage._fieldEffects) { for (const add of stage._fieldEffects) add(); stage._fieldEffects = null; }
  return f || null;
}

export function disposeField(stage) { const f = fields.get(stage); if (f) f.dispose(); }
