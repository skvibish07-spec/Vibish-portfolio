// Shared parts of the pictures module.
//
// Every picture is a DOM-bound plane (core/mirror.js) with one fragment skeleton:
//
//   reveal (moves the lookup, sets the alpha)
//   -> lens (the site's one treatment; reads the piece's own picture)
//   -> rounded box -> stageUntone -> colour + bloom weight (zero unless asked)
//
// A piece (plane, video, depth card, layer set, relief) only supplies
//   vec4 pictureAt(vec2 uv)                 the picture at a plane uv, best quality
//   vec4 pictureAtLod(vec2 uv, float px)    the same, averaged over a footprint of px CSS pixels
// so the lens and every reveal work on all of them.
//
// Colours inside these shaders are display-linear; stageUntone runs once, last.

import { Color, Vector2, Vector4, Texture, SRGBColorSpace, NoColorSpace, LinearFilter, NearestFilter, ClampToEdgeWrapping } from '../lib/three.module.min.js';
import { CHUNK } from '../render/chunks.js';
import { mirrorMaterial } from '../core/mirror.js';
import { clamp, bezier } from '../core/clock.js';
import { LENS_GLSL } from './lens.js';
import { REVEAL_GLSL } from './reveals.js';
import { fieldOf } from '../field/field.js';

/** (stage?, element, options): the stage may be left out; the last Stage made is used. */
export function args(a, b, c) {
  if (a && a.signals && a.chapters) return [a, b, c || {}];
  const st = typeof window !== 'undefined' && window.__stage ? window.__stage.stage : null;
  if (!st) throw new Error('Stage pictures: make the Stage first, or pass it as the first argument.');
  return [st, a, b || {}];
}

/** An element, or the first match of a selector. */
export function element(target) {
  const el = typeof target === 'string' ? document.querySelector(target) : target;
  if (!el) throw new Error(`Stage pictures: no element for "${target}"`);
  return el;
}

/** A palette word or CSS colour as a display-linear colour (not a scene colour: stageUntone comes later). */
export function linearColour(stage, spec, fallback = 'paper', target = new Color()) {
  const pal = stage.signals.palette;
  let css = spec == null ? fallback : spec;
  if (css && css.isColor) return target.copy(css);
  if (css === 'shade') {
    const p = new Color(pal.paper), hsl = {};
    p.getHSL(hsl);
    return target.setHSL((hsl.h + 0.98) % 1, hsl.s, hsl.l * 0.5);
  }
  if (css === 'fog') css = pal[pal.fog] || pal.fog || pal.paper;
  return target.set(pal[css] || css);
}

/** Perceived brightness 0..1 of a display-linear colour, as the shaders measure it. */
export const brightness = (c) => 0.2126 * Math.sqrt(Math.max(c.r, 0)) + 0.7152 * Math.sqrt(Math.max(c.g, 0)) + 0.0722 * Math.sqrt(Math.max(c.b, 0));

export function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Stage pictures: could not load ${url}`));
    img.src = url;
  });
}

/** A texture from a loaded image. data: true = numbers, not colour (nearest, no conversion, top row first). */
export function imageTexture(img, { data = false, mipmaps = !data } = {}) {
  const t = new Texture(img);
  t.colorSpace = data ? NoColorSpace : SRGBColorSpace;
  t.wrapS = t.wrapT = ClampToEdgeWrapping;
  if (data) { t.minFilter = t.magFilter = NearestFilter; t.flipY = false; }
  else if (!mipmaps) t.minFilter = t.magFilter = LinearFilter;
  t.generateMipmaps = mipmaps;
  t.needsUpdate = true;
  return t;
}

let blankTexture = null;
/** 1 x 1 mid-grey: what a depth or layer input reads until its file has loaded. */
export function blank() {
  if (!blankTexture) {
    const c = document.createElement('canvas');
    c.width = c.height = 1;
    const g = c.getContext('2d');
    g.fillStyle = '#808080'; g.fillRect(0, 0, 1, 1);
    blankTexture = new Texture(c);
    blankTexture.colorSpace = NoColorSpace;
    blankTexture.minFilter = blankTexture.magFilter = LinearFilter;
    blankTexture.generateMipmaps = false;
    blankTexture.needsUpdate = true;
  }
  return blankTexture;
}

const styles = new Set();
/** Add one small style block to the page, once. */
export function injectStyle(id, css) {
  if (styles.has(id) || typeof document === 'undefined') return;
  styles.add(id);
  if (document.getElementById(id)) return;
  const s = document.createElement('style');
  s.id = id;
  s.textContent = css;
  document.head.appendChild(s);
}

/** A tween on one number, advanced with unscaled seconds. `ease` maps 0..1 to 0..1. */
export class Tween {
  constructor(value = 0) { this.value = value; this.from = value; this.to = value; this.t = 1; this.duration = 0; this.ease = null; this.delay = 0; this.done = null; }
  go(to, duration, ease, delay = 0) {
    if (to === this.to && this.t < 1) return this;
    this.from = this.value; this.to = to; this.duration = duration; this.ease = ease || null; this.delay = delay;
    this.t = duration > 0 ? 0 : 1;
    if (this.t >= 1) this.value = to;
    return this;
  }
  set(value) { this.value = this.from = this.to = value; this.t = 1; this.delay = 0; return this; }
  get active() { return this.t < 1; }
  /** Returns true while it is still moving. */
  step(dt) {
    if (this.t >= 1) return false;
    if (this.delay > 0) { this.delay -= dt; return true; }
    this.t = Math.min(this.t + dt / this.duration, 1);
    const k = this.ease ? this.ease(this.t) : this.t;
    this.value = this.from + (this.to - this.from) * k;
    if (this.t >= 1) { this.value = this.to; if (this.done) { const d = this.done; this.done = null; d(); } }
    return true;
  }
}

// ---- GLSL ---------------------------------------------------------------------------

export const PICTURE_HEAD = CHUNK.frag + CHUNK.cover + CHUNK.untone + CHUNK.noise + CHUNK.blueNoise + CHUNK.front + CHUNK.field + /* glsl */ `
uniform sampler2D uMap;
uniform vec2 uSize;        // the slot, CSS pixels
uniform vec2 uCover;
uniform vec2 uOffset;
uniform float uRadius;
uniform float uOpacity;
uniform float uInView;
uniform vec4 uInner;       // x zoom (1 or more), y travel (share of the picture per pass through the screen), zw pan
uniform float uTexel;      // picture texels per CSS pixel of the slot
uniform float uLens;       // 0 treated .. 1 clean
uniform float uReveal;     // 0 hidden .. 1 the full picture
uniform vec4 uRevealSet;   // x count or scale, y softness, z direction, w spare
uniform vec2 uRevealAt;    // origin of the radial reveal, plane uv
uniform float uBloom;
uniform float uFieldAmount; // how strongly the picture answers the pointer field (the field option)
uniform vec3 uPage;        // page colour, display-linear
uniform vec3 uPageInk;     // ink colour, display-linear
varying vec2 vUv;

float gFoot = 0.0;         // footprint (CSS px) a reveal asks the picture to be read at

// Plane uv to picture uv: cover fit, inner zoom, pan, and travel inside the frame while it crosses the screen.
vec2 pictureUv(vec2 uv) {
  return coverUv(uv, uCover * uInner.x, uOffset + uInner.zw + vec2(0.0, (uInView - 0.5) * uInner.y));
}
float pictureLod(float px) { return log2(max(px * uTexel, 1.0)); }
// Brightness as the eye reads it, from display-linear colour.
float pictureLuma(vec3 c) { return dot(sqrt(max(c, 0.0)), vec3(0.2126, 0.7152, 0.0722)); }
// 8 x 8 ordered-dither threshold, 0..1.
float stageBayer(vec2 p) {
  ivec2 i = ivec2(mod(floor(p), 8.0));
  int x = i.x ^ i.y, y = i.y, v = 0;
  for (int b = 0; b < 3; b++) v = (v << 2) | (((x >> b) & 1) << 1) | ((y >> b) & 1);
  return (float(v) + 0.5) / 64.0;
}
`;

/** The plain picture: one cover-fitted read. */
export const PLAIN_SOURCE = /* glsl */ `
// A little sharper than the default level choice, to sit close to the browser's own downscaling.
vec4 pictureAt(vec2 uv) { return texture(uMap, pictureUv(uv), -0.4); }
vec4 pictureAtLod(vec2 uv, float px) { return textureLod(uMap, pictureUv(uv), pictureLod(px)); }
`;

const PICTURE_READ = /* glsl */ `
// The clean read. A reveal that snaps the lookup (pixel resolve) sets a footprint, so cell borders stay clean.
vec4 pictureRead(vec2 uv) {
#if REVEAL_MODE == 1
  vec4 c;
  if (uReveal < 1.0) c = pictureAtLod(uv, max(gFoot, 1.0 / uDpr));
  else c = pictureAt(uv);
  return c;
#else
  return pictureAt(uv);
#endif
}
`;

const PICTURE_MAIN = /* glsl */ `
void main() {
  vec2 uv = vUv;
  float shown = 1.0;
  float ink = 0.0;
#if PIC_FIELD > 0
  vec2 fieldUv = gl_FragCoord.xy / uResolution;
#endif
#if PIC_FIELD == 2
  // smear: the picture drags along the pointer's wake, inside its own frame
  uv += fieldFlow(fieldUv) * (uResolution.y / uDpr) / uSize * (0.11 * uFieldAmount);
#endif
#if REVEAL_MODE > 0
  if (uReveal < 1.0) stageReveal(uv, shown, ink);
#endif
  vec4 c = stageLens(uv);
#if PIC_FIELD == 1
  // clear: the pointer wipes the lens off the picture; it returns as the stroke fades
  if (uLens < 0.999) {
    float wipe = smoothstep(0.04, 0.5, fieldLinger(fieldUv)) * uFieldAmount;
    if (wipe > 0.0) c = mix(c, pictureRead(uv), min(wipe, 1.0));
  }
#endif
#if REVEAL_MODE == 7
  // Ink reveal: what has just arrived is still a drawing in the page's ink.
  c.rgb = mix(c.rgb, mix(uPage, uPageInk, clamp(1.15 - pictureLuma(c.rgb), 0.0, 1.0)), ink);
#endif
  float alpha = shown * c.a * boxMask(vUv, uSize, uRadius) * uOpacity;
  gl_FragColor = vec4(stageUntone(c.rgb), alpha);
  gBloom = vec4(c.rgb * uBloom, alpha);
}`;

/**
 * The material every picture uses.
 *   spec.source    GLSL: uniforms plus pictureAt / pictureAtLod (default: the plain cover read)
 *   spec.uniforms  the piece's own uniforms
 *   spec.defines   extra defines
 *   lens           the lens object, or null
 *   reveal         reveal mode number (0 = none)
 *   field          'clear' (the pointer wipes the lens off), 'smear' (the picture drags along the wake), or { mode, amount 1 }
 */
export function pictureMaterial(stage, spec, lens, reveal, field) {
  const fieldSpec = field ? (typeof field === 'string' ? { mode: field } : field) : null;
  const fieldMode = fieldSpec && fieldOf(stage) ? ({ clear: 1, smear: 2 })[fieldSpec.mode] || 0 : 0;
  const fragment = PICTURE_HEAD + (spec.source || PLAIN_SOURCE) + PICTURE_READ + LENS_GLSL + REVEAL_GLSL + PICTURE_MAIN;
  const paper = linearColour(stage, 'paper'), ink = linearColour(stage, 'ink');
  const material = mirrorMaterial({
    fragment,
    uniforms: {
      uInner: { value: new Vector4(1, 0, 0, 0) }, uTexel: { value: 1 }, uLens: { value: lens ? 0 : 1 },
      uReveal: { value: 1 }, uRevealSet: { value: new Vector4(20, 0.06, 0, 0) }, uRevealAt: { value: new Vector2(0.5, 0.5) },
      uBloom: { value: 0 }, uPage: { value: paper }, uPageInk: { value: ink },
      uFieldAmount: { value: fieldSpec && fieldSpec.amount != null ? fieldSpec.amount : 1 },
      ...(lens ? lens.uniforms : {}),
      ...(spec.uniforms || {}),
    },
  });
  material.defines = { LENS_MODE: lens ? lens.modeIndex : -1, REVEAL_MODE: reveal || 0, PIC_FIELD: fieldMode, ...(spec.defines || {}) };
  material.name = 'picture:' + (spec.kind || 'plane');
  return material;
}

// ---- the kit: one per stage -----------------------------------------------------------

const kits = new WeakMap();

class Kit {
  constructor(stage) {
    this.stage = stage;
    this.pictures = new Set();
    this.systems = new Set();           // things with update(dt, frame) that are not planes (portraits, lights)
    this.byElement = new WeakMap();
    this.lens = stage.lens && stage.lens.isLens ? stage.lens : null;
    if (this.lens) this.lens.attach(stage, this);
    this.frame = { width: 1, height: 1, scrollY: 0, x: 0, y: 0, presence: 0, amplitude: 1, reduced: false, touch: false, time: 0, dt: 0, ready: false };
    this.curve = bezier(...stage.motion.curve);
    this.wipe = bezier(...stage.motion.wipe);
    // The reveal waits until the picture programs have been compiled (off the main thread where the browser can).
    this.compiled = new Promise((resolve) => { this._compiled = resolve; });
    stage.wait(this.compiled);
    this._off = [
      stage.onFrame(() => this.update(), { order: 0 }),
      stage.on('resize', () => this.refit()),
      stage.on('fail', () => this.release()),
    ];
  }

  add(picture) { this.pictures.add(picture); this.byElement.set(picture.el, picture); this.stage.invalidate(2); return picture; }
  remove(picture) { this.pictures.delete(picture); this.byElement.delete(picture.el); }

  /** Size-dependent uniforms, after the mirror has measured. */
  refit() { for (const p of this.pictures) p.refit(false); for (const s of this.systems) if (s.refit) s.refit(); }

  /** Start compiling every picture program now, in the background, so the first frame with planes does not stall. */
  _precompile() {
    this._warmed = true;
    const stage = this.stage, r = stage.renderer, mirror = stage.mirror;
    if (!r || !r.compileAsync || !mirror.items.length) { this._compiled(); return; }
    const shown = mirror.items.map((item) => item.mesh.visible);
    for (const item of mirror.items) item.mesh.visible = true;
    let job;
    try { job = r.compileAsync(mirror.scene, mirror.camera); } catch (e) { job = null; }
    mirror.items.forEach((item, i) => { item.mesh.visible = shown[i]; });
    const done = () => this._compiled();
    if (job && job.then) job.then(done, done); else done();
    setTimeout(done, 4000);
  }

  update() {
    const stage = this.stage, f = this.frame, ptr = stage.pointer, size = stage.size, scroll = stage.scroll;
    if (!this._warmed) this._precompile();
    f.width = size.width; f.height = size.height;
    f.scrollY = scroll.dom != null ? scroll.dom : scroll.y;
    f.x = ptr.uv.x * size.width; f.y = (1 - ptr.uv.y) * size.height;
    f.presence = ptr.presence;
    f.amplitude = stage.amplitude;
    f.reduced = stage.quality.reduced;
    f.touch = !ptr.fine || stage.quality.touch;
    f.time = stage.clock.time;
    f.dt = stage.clock.rawDt;
    f.ready = stage.loader.phase === 'reveal' || stage.loader.phase === 'done';
    let busy = false, ambient = 0;
    for (const p of this.pictures) {
      if (p.update(f)) busy = true;
      if (p.ambient && p.item.mesh.visible) ambient++;
    }
    for (const s of this.systems) {
      if (s.update(f)) busy = true;
      if (s.ambient && s.visible) ambient++;
    }
    stage.mirror.ambient = ambient;     // planes that change with time ask the stage for frames
    if (busy) stage.invalidate();
  }

  /** The stage went static: every real element shows itself again. */
  release() {
    for (const p of this.pictures) if (p.release) p.release();
    for (const s of this.systems) if (s.release) s.release();
  }

  dispose() {
    for (const off of this._off) off();
    for (const p of [...this.pictures]) p.dispose();
    for (const s of [...this.systems]) s.dispose();
    kits.delete(this.stage);
  }
}

/** The kit of a stage, only if one was ever made. */
export function kitIf(stage) { return kits.get(stage) || null; }

export function kitOf(stage) {
  let kit = kits.get(stage);
  if (!kit) { kit = new Kit(stage); kits.set(stage, kit); }
  return kit;
}

/** Top of an element in the window, from the rectangle the mirror measured (no layout read). */
export function slotTop(item, frame) { return item.fixed ? item.rect.top : item.rect.top - frame.scrollY; }

export { clamp };
