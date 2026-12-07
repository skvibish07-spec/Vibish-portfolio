// Surface memory: a small texture stretched over one object, in that object's
// own uv, that remembers where it was touched. Frost wiped off glass, a
// footprint in dust, a path burned into paper.
//
//   const frost = field.memory(stage, { decay: 0.994 });
//   frost.track(pane, { camera });                       // the pointer wipes it; or frost.stamp(u, v)
//   pane.material = materials.glass({ behind, memory: { map: frost, invert: true, roughness: 0.85, tint: '#eef4f6', veil: 0.5 } });
//
// Channels: r = the mark (stamped as a capsule between the last two touches,
// spread a little into its neighbours, multiplied by `decay` 60 times a
// second), g = the rim (where the mark has just grown: the moving edge),
// b = a copy that never fades (only when `keep` is set).
//
// The effect belongs in the material, not on top of it. Every library material
// takes `memory: { map, invert, hold, roughness, normal, bump, tint, veil, emit, colour, displace, grain }`:
//   invert     false   true: the surface is covered where it has NOT been touched (frost, dust)
//   hold       1       the mark counts as full until it has faded to this value (0.3: stays open, then closes from its edges)
//   roughness  -       roughness where covered
//   normal     0       share of the normal map and bump removed where covered (0..1)
//   bump       0       the mark's own relief: + raised, - pressed in
//   tint       -       colour mixed into the surface where covered; `tintAmount` 0.6
//   veil       0       the same colour laid over the finished colour (milky frost over glass)
//   emit       0       the moving rim glows: weight; `colour` (default accent)
//   displace   0       vertices move along the normal by the mark (object units)
//   grain      0.25    noise that breaks the edge of the cover
// For your own shader: bind `memory.uniform` as a sampler and read it at the object's uv.
//
// The simulation steps at a fixed 60 Hz whatever the display does, runs only
// while a mark is alive, and keeps running under reduced motion (it is a direct
// response). Half-float where the device has it, 8-bit with random rounding otherwise.

import {
  WebGLRenderTarget, ShaderMaterial, Mesh, BufferGeometry, Float32BufferAttribute, Camera, Vector2, Vector3, Vector4,
  UnsignedByteType, HalfFloatType, RGBAFormat, LinearFilter, ClampToEdgeWrapping,
} from '../lib/three.module.min.js';
import { CHUNK } from '../render/chunks.js';
import { uv as pickUv } from './pick.js';

const FRAGMENT = CHUNK.noise + /* glsl */ `
uniform sampler2D tPrev;
uniform vec4 uSeg;        // last and current touch, object uv
uniform vec4 uStamp;      // strength, radius, gain of the lasting channel, aspect (width / height of the uv square)
uniform vec4 uSet;        // decay, spread, wander, tick
uniform vec2 uTexel;
varying vec2 vUv;
void main() {
  // The shape wanders by a texel so it never looks stamped.
  vec2 wob = (tnoise(vUv * 2.7 + uTime * 0.02).rg - 0.5) * 2.0 * uSet.z * uTexel;
  vec4 c = texture(tPrev, vUv + wob);
  float m = c.r;
  if (uSet.y > 0.0) {
    float nb = max(max(texture(tPrev, vUv + vec2(uTexel.x, 0.0)).r, texture(tPrev, vUv - vec2(uTexel.x, 0.0)).r),
                   max(texture(tPrev, vUv + vec2(0.0, uTexel.y)).r, texture(tPrev, vUv - vec2(0.0, uTexel.y)).r));
    m = max(m, nb * uSet.y);
  }
  m *= uSet.x;
#ifdef MEMORY_BYTE
  // 8-bit: round up or down at random so a slow fade still averages out right.
  m = floor(m * 255.0 + hash12(gl_FragCoord.xy + uSet.w * 17.0)) / 255.0;
#else
  if (m < 0.004) m = 0.0;
#endif
  vec2 asp = vec2(uStamp.w, 1.0);
  vec2 p = (vUv - uSeg.xy) * asp, ab = (uSeg.zw - uSeg.xy) * asp;
  float t = clamp(dot(p, ab) / max(dot(ab, ab), 1e-9), 0.0, 1.0);
  float fall = 1.0 - smoothstep(0.0, uStamp.y, length(p - ab * t));
  float s = fall * fall * fall * uStamp.x;
  float n = min(m + s, 1.0);
  float rim = max(c.g * 0.86, (n - c.r) * 5.0);
  if (rim < 0.006) rim = 0.0;
  gl_FragColor = vec4(n, min(rim, 1.0), min(c.b + s * uStamp.z, 1.0), 1.0);
}`;

export class Memory {
  /**
   * options: size 256 (128 on the phone tier), radius 0.05, decay 0.985 (per 60 Hz frame; 0.994 returns in about
   * 15 s), spread 0.75 (0 = off), wander 1, keep 0 (gain of the channel that never fades), aspect 1 (width / height
   * of the surface, so the stamp is round), fill 0 (start value of the mark), strength 1, name.
   */
  constructor(stage, options = {}) {
    this.stage = stage;
    this.options = { size: stage.quality.tier <= 1 ? 128 : 256, radius: 0.05, decay: 0.985, spread: 0.75, wander: 1, keep: 0, aspect: 1, fill: 0, strength: 1, ...options };
    const o = this.options;
    this.byte = !stage.quality.hdr;
    this.awake = false;
    this.steps = 0;
    this.uniform = { value: null };            // bind this as the sampler: it follows the ping-pong
    this._peak = 0;
    this._last = null;
    this._touch = null;
    this._acc = 0;
    this._index = 0;
    this._pending = 0;
    this._ending = 0;
    this._idle = 0;
    this._stamped = false;
    this._watching = [];
    const make = () => {
      const t = new WebGLRenderTarget(o.size, o.size, {
        type: this.byte ? UnsignedByteType : HalfFloatType, format: RGBAFormat, minFilter: LinearFilter, magFilter: LinearFilter, depthBuffer: false, stencilBuffer: false,
      });
      t.texture.wrapS = t.texture.wrapT = ClampToEdgeWrapping;
      t.texture.generateMipmaps = false;
      return t;
    };
    this._targets = [make(), make()];
    this.uniform.value = this._targets[0].texture;
    this._uniforms = {
      tPrev: { value: null }, uSeg: { value: new Vector4() }, uStamp: { value: new Vector4(0, o.radius, o.keep, o.aspect) },
      uSet: { value: new Vector4(o.decay, o.spread, o.wander, 0) }, uTexel: { value: new Vector2(1 / o.size, 1 / o.size) },
    };
    this._material = new ShaderMaterial({ vertexShader: CHUNK.screenVert, fragmentShader: FRAGMENT, defines: this.byte ? { MEMORY_BYTE: 1 } : {}, depthTest: false, depthWrite: false });
    stage.signals.bind(this._material);
    Object.assign(this._material.uniforms, this._uniforms);
    this._geometry = new BufferGeometry();
    this._geometry.setAttribute('position', new Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
    this._mesh = new Mesh(this._geometry, this._material);
    this._mesh.frustumCulled = false;
    this._camera = new Camera();
    this._off = [
      stage.pipeline.addPass({ name: 'memory' + (o.name ? ':' + o.name : ''), phase: 'sim', enabled: () => this._pending > 0, render: () => this._render() }),
      stage.onFrame(() => this._update(), { order: 1 }),
    ];
    this.fill(o.fill);
  }

  get texture() { return this.uniform.value; }

  /** Set the whole mark to one value (1 = touched everywhere, 0 = untouched). The lasting channel is emptied. */
  fill(value = 0) {
    const r = this.stage.renderer, gl = r.getContext(), colour = new Float32Array([value, 0, 0, 1]);
    r.state.buffers.color.setMask(true);
    for (const t of this._targets) { r.setRenderTarget(t); gl.clearBufferfv(gl.COLOR, 0, colour); }
    r.setRenderTarget(null);
    this._peak = value;
    this.awake = value > 0;
    this.stage.invalidate(2);
    return this;
  }

  /** Touch the surface at object uv (u, v). Consecutive touches join into one stroke. */
  stamp(u, v, strength = 1) {
    this._touch = { u, v, strength };
    this.stage.invalidate();
    return this;
  }

  /** End the stroke: the next touch starts a new one. */
  lift() { this._last = null; return this; }

  /**
   * Let the pointer touch a flat mesh: the mark follows wherever the pointer travels over it.
   * options: camera (the room's), room or chapter (only then), pad 0, strength 1, still false
   * (true: a resting pointer keeps pressing).
   */
  track(mesh, options = {}) {
    const stage = this.stage, hit = { hit: false, uv: { x: 0, y: 0 }, point: new Vector3() };
    let lastU = -9, lastV = -9;
    const off = stage.onFrame(() => {
      const p = stage.pointer;
      if (!p.active || (p.presence <= 0.02 && p.ghost <= 0.02)) { this.lift(); return; }
      const h = pickUv(stage, mesh, options, hit);
      if (!h.hit) { this.lift(); lastU = -9; return; }
      const moved = Math.hypot(h.uv.x - lastU, h.uv.y - lastV);
      if (moved > 2e-4 || options.still) {
        const reduced = stage.quality.reduced ? 0.6 : 1;
        // A slow hand presses lightly: full strength at 0.35 of the surface a second.
        const speed = moved / Math.max(stage.clock.rawDt, 1e-3);
        this.stamp(h.uv.x, h.uv.y, (options.strength == null ? this.options.strength : options.strength) * reduced * (options.still ? 1 : Math.min(speed / 0.35, 1)));
      }
      lastU = h.uv.x; lastV = h.uv.y;
    }, { order: 0, room: options.room, chapter: options.chapter });
    this._watching.push(off);
    return this;
  }

  _update() {
    const stage = this.stage, o = this.options, u = this._uniforms;
    const dt = stage.clock.rawDt;
    if (dt <= 0 || stage.isStatic) return;
    const touch = this._touch;
    this._touch = null;
    if (touch) {
      const from = this._last || touch;
      u.uSeg.value.set(from.u, from.v, touch.u, touch.v);
      u.uStamp.value.set(touch.strength, o.radius, o.keep, o.aspect);
      this._last = touch;
      this._peak = 1;
      this.awake = true;
      this._stamped = true;
    } else {
      u.uStamp.value.x = 0;
      this._stamped = false;
      if (this._idle++ > 2) this._last = null;
    }
    if (touch) this._idle = 0;
    if (!this.awake) { this._acc = 0; return; }
    // Fixed 60 Hz steps, two a frame at most.
    this._acc = Math.min(this._acc + dt, 0.05);
    let steps = Math.floor(this._acc * 60 + 1e-6);
    if (touch && steps < 1) steps = 1;
    steps = Math.min(steps, 2);
    this._acc = Math.max(this._acc - steps / 60, 0);
    if (!steps) { stage.invalidate(); return; }
    this._pending = steps;
    for (let i = 0; i < steps; i++) this._peak *= o.decay;
    if (this._peak < (this.byte ? 1 / 512 : 0.004) && !touch) {
      // Nothing left but the rim's tail: a few more steps let it reach zero, then sleep.
      if (this._ending++ > 24) { this.awake = false; this._ending = 0; this._peak = 0; }
    } else this._ending = 0;
    // While ending, what is left is halved each step so 8-bit stragglers go too.
    u.uSet.value.set(this._ending > 0 ? Math.min(o.decay, 0.5) : o.decay, o.spread, o.wander, this.steps % 4096);
    stage.invalidate();
  }

  _render() {
    const r = this.stage.renderer, u = this._uniforms;
    const n = this._pending;
    this._pending = 0;
    for (let i = 0; i < n; i++) {
      const read = this._targets[this._index], write = this._targets[1 - this._index];
      u.tPrev.value = read.texture;
      if (i > 0) u.uStamp.value.x = 0;
      u.uSet.value.w = (this.steps + i) % 4096;
      r.setRenderTarget(write);
      r.render(this._mesh, this._camera);
      this._index = 1 - this._index;
      this.steps++;
    }
    this.uniform.value = this._targets[this._index].texture;
  }

  dispose() {
    for (const off of this._off) off();
    for (const off of this._watching) off();
    this._off.length = this._watching.length = 0;
    for (const t of this._targets) t.dispose();
    this._material.dispose();
    this._geometry.dispose();
  }
}

/** field.memory(stage, options): see the top of this file. Call it inside a room builder (the stage must have started). */
export function memory(stage, options) {
  if (!stage || !stage.pipeline) throw new Error('Stage field: make a memory inside a room builder, after the stage has a renderer.');
  return new Memory(stage, options);
}
