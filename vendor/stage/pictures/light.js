// Picture as light: the page takes its colour from the active picture.
//
//   pictures.palette(image)        a few colours read from a 48 px copy of the picture
//   const light = pictures.light(stage?, { toward: 'dark', within: section })
//   stage.room('glow', light.room(), { background: 'ink' })     the room is the light
//   light.watch(elements)          the picture under the pointer, or nearest the middle of the window, is active
//   light.set(element)             or choose it yourself
//
// The room draws a wide-blurred copy of the active picture, mixed 60% toward
// near-black (or toward paper), and cross-fades when the active picture
// changes. The same colours are published as CSS variables (--light,
// --light-ink, --light-accent), so words and rules can follow.
//
// With no WebGL the same job is done by a 2D canvas inside `within`: two
// drifting radial blobs in the picture's colours, blurred by CSS.

import { ShaderMaterial, Mesh, BufferGeometry, Float32BufferAttribute, Color, Vector4, CanvasTexture, SRGBColorSpace, LinearFilter, ClampToEdgeWrapping } from '../lib/three.module.min.js';
import { CHUNK } from '../render/chunks.js';
import { Tween, args, kitOf, linearColour, injectStyle } from './shared.js';

const LONG = 48, SHORT = 16;
const hex = (r, g, b) => '#' + [r, g, b].map((v) => Math.round(Math.min(Math.max(v, 0), 255)).toString(16).padStart(2, '0')).join('');

/** Draw a picture small: 48 px on its long side, the short side at least 16. Returns the canvas. */
function tiny(source) {
  const w = source.naturalWidth || source.videoWidth || source.width || 1, h = source.naturalHeight || source.videoHeight || source.height || 1;
  const k = LONG / Math.max(w, h);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(Math.round(w * k), w >= h ? LONG : SHORT);
  canvas.height = Math.max(Math.round(h * k), h > w ? LONG : SHORT);
  const g = canvas.getContext('2d', { willReadFrequently: true });
  g.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas;
}

/**
 * pictures.palette(image | canvas | video, { count: 5 })
 * Reads the picture once on a tiny canvas. Returns
 * { colours (CSS, most common first), average, dark, light, vivid, canvas }.
 * The picture must be loaded and readable (same origin, or served with CORS headers).
 */
export function palette(source, options = {}) {
  const count = options.count || 5;
  const canvas = tiny(source);
  let data;
  try { data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data; }
  catch (e) { return { colours: [], average: '#808080', dark: '#202020', light: '#e0e0e0', vivid: '#808080', canvas }; }
  // 512 boxes of colour (three bits a channel): count them, keep each box's own mean.
  const boxes = new Map();
  let ar = 0, ag = 0, ab = 0, n = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 128) continue;
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const key = (r >> 5) << 6 | (g >> 5) << 3 | (b >> 5);
    let box = boxes.get(key);
    if (!box) { box = { r: 0, g: 0, b: 0, n: 0 }; boxes.set(key, box); }
    box.r += r; box.g += g; box.b += b; box.n++;
    ar += r; ag += g; ab += b; n++;
  }
  n = Math.max(n, 1);
  const list = [...boxes.values()].map((box) => {
    const r = box.r / box.n, g = box.g / box.n, b = box.b / box.n;
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    return { r, g, b, share: box.n / n, sat: max > 0 ? (max - min) / max : 0, value: max / 255, luma: (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 };
  }).sort((x, y) => y.share - x.share);
  // The most common colours that are not near-copies of one already chosen.
  const chosen = [];
  for (const c of list) {
    if (chosen.length >= count) break;
    if (chosen.every((o) => Math.abs(o.r - c.r) + Math.abs(o.g - c.g) + Math.abs(o.b - c.b) > 70)) chosen.push(c);
  }
  const css = (c) => hex(c.r, c.g, c.b);
  const by = (fn) => list.filter((c) => c.share > 0.004).reduce((best, c) => (best == null || fn(c) > fn(best) ? c : best), null) || list[0] || { r: 128, g: 128, b: 128 };
  return {
    colours: chosen.map(css),
    average: hex(ar / n, ag / n, ab / n),
    dark: css(by((c) => -c.luma)),
    light: css(by((c) => c.luma)),
    vivid: css(by((c) => c.sat * Math.sqrt(c.value) * Math.min(c.share * 40, 1))),
    canvas,
  };
}

/** A wide-blurred copy of a picture as a small texture: the tiny canvas, blurred again. */
function glowTexture(canvas) {
  const out = document.createElement('canvas');
  out.width = canvas.width; out.height = canvas.height;
  const g = out.getContext('2d');
  // Blur by drawing it smaller and back up twice: no filter support needed.
  const small = document.createElement('canvas');
  small.width = Math.max(canvas.width >> 2, 4); small.height = Math.max(canvas.height >> 2, 4);
  const sg = small.getContext('2d');
  sg.imageSmoothingQuality = 'high';
  sg.drawImage(canvas, 0, 0, small.width, small.height);
  g.imageSmoothingQuality = 'high';
  g.drawImage(small, 0, 0, out.width, out.height);
  const t = new CanvasTexture(out);
  t.colorSpace = SRGBColorSpace;
  t.minFilter = t.magFilter = LinearFilter;
  t.wrapS = t.wrapT = ClampToEdgeWrapping;
  t.generateMipmaps = false;
  return t;
}

const GLOW_VERTEX = /* glsl */ `
varying vec2 vUv;
void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 1.0, 1.0); }`;

const GLOW_FRAGMENT = CHUNK.frag + CHUNK.noise + CHUNK.dither + CHUNK.untone + /* glsl */ `
uniform sampler2D uGlowA;
uniform sampler2D uGlowB;
uniform float uGlowMix;
uniform vec3 uGlowToward;
uniform vec4 uGlowSet;       // x share toward the ground colour, y drift, z zoom, w strength (0 = no active picture)
varying vec2 vUv;
// Four reads half a texel apart: a tent wide enough to hide the grid of a 48 px picture.
vec3 glowTap(sampler2D t, vec2 uv) {
  vec2 px = 0.75 / vec2(textureSize(t, 0));
  return (texture(t, uv + px).rgb + texture(t, uv - px).rgb + texture(t, uv + vec2(px.x, -px.y)).rgb + texture(t, uv + vec2(-px.x, px.y)).rgb) * 0.25;
}
void main() {
  vec2 uv = (vUv - 0.5) * uGlowSet.z + 0.5;
  vec2 wander = (tnoise(vUv * 0.21 + uTime * 0.006).rg - 0.5) * 0.16 + 0.03 * vec2(sin(uTime * 0.13), cos(uTime * 0.11));
  uv += wander * uGlowSet.y;
  vec3 c = mix(glowTap(uGlowA, uv), glowTap(uGlowB, uv), uGlowMix);
  c = mix(uGlowToward, mix(c, uGlowToward, uGlowSet.x), uGlowSet.w);
  c = dither(c, gl_FragCoord.xy);
  gl_FragColor = vec4(stageUntone(max(c, 0.0)), 1.0);
  gBloom = vec4(0.0, 0.0, 0.0, 1.0);
}`;

class Light {
  constructor(stage, options) {
    const o = this.options = { toward: 'dark', amount: 0.6, drift: 1, zoom: 0.72, watch: true, within: null, cssVars: true, ...options };
    this.stage = stage;
    this.kit = kitOf(stage);
    this.ambient = false;
    this.visible = false;
    this.active = null;
    this.palette = null;
    this.entries = new Map();          // element -> { palette, texture }
    this.watched = [];
    this._off = [];
    this.toward = o.toward === 'dark' ? new Color('#07080b') : linearColour(stage, o.toward);
    this.towardCss = o.toward === 'dark' ? '#07080b' : (stage.signals.palette[o.toward] || o.toward);
    this.mix = new Tween(0);
    this.strength = new Tween(0);
    const first = glowTexture(tiny(Object.assign(document.createElement('canvas'), { width: 4, height: 4 })));
    this._blank = first;
    this.uniforms = {
      uGlowA: { value: first }, uGlowB: { value: first }, uGlowMix: { value: 0 },
      uGlowToward: { value: this.toward }, uGlowSet: { value: new Vector4(o.amount, o.drift, o.zoom, 0) },
    };
    this.material = null;
    this.blobs = null;
    this.kit.systems.add(this);
    if (stage.quality.tier === 0 || stage.isStatic) this._fallback();
  }

  /** A room builder: stage.room('glow', light.room(), { background: 'ink' }). */
  room() {
    return ({ scene, stage }) => {
      const geometry = new BufferGeometry();
      geometry.setAttribute('position', new Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
      const material = stage.signals.bind(new ShaderMaterial({ vertexShader: GLOW_VERTEX, fragmentShader: GLOW_FRAGMENT, depthTest: false, depthWrite: false }), this.uniforms);
      const mesh = new Mesh(geometry, material);
      mesh.frustumCulled = false;
      mesh.renderOrder = -1000;
      scene.add(mesh);
      this.material = material;
      return {
        update() {},                     // the light wanders slowly: this room has ambient motion
        teardown: () => { geometry.dispose(); material.dispose(); },
      };
    };
  }

  /** Read one picture's colours and blurred copy (once). */
  _entry(el) {
    let e = this.entries.get(el);
    if (e) return e;
    const media = /^(IMG|CANVAS|VIDEO)$/.test(el.tagName) ? el : el.querySelector('img, canvas, video');
    if (!media || (media.tagName === 'IMG' && !(media.complete && media.naturalWidth))) return null;
    const p = palette(media, { count: 5 });
    e = { palette: p, texture: glowTexture(p.canvas) };
    this.entries.set(el, e);
    return e;
  }

  /**
   * Make these pictures candidates. The one under the pointer (or with keyboard focus) is active;
   * with no hover, the one nearest the middle of the window.
   */
  watch(elements) {
    const list = typeof elements === 'string' ? [...document.querySelectorAll(elements)] : [...elements];
    for (const el of list) {
      if (this.watched.includes(el)) continue;
      this.watched.push(el);
      const target = el.closest('a, button, [data-lens-hover]') || el;
      const on = () => { this._hover = el; this.set(el); };
      const off = () => { if (this._hover === el) this._hover = null; };
      for (const [type, fn] of [['pointerenter', on], ['focusin', on], ['pointerleave', off], ['focusout', off]]) {
        target.addEventListener(type, fn);
        this._off.push(() => target.removeEventListener(type, fn));
      }
      const media = el.tagName === 'IMG' ? el : el.querySelector('img');
      if (media && !media.complete) media.addEventListener('load', () => { if (!this.active) this._nearest(true); }, { once: true });
    }
    this._measure();
    if (this.stage.isStatic) this._observe();
    return this;
  }

  _measure() {
    this._tops = this.watched.map((el) => { const r = el.getBoundingClientRect(); return { el, centre: r.top + window.scrollY + r.height / 2, height: r.height }; });
  }
  refit() { this._measure(); if (this.blobs) this._sizeBlobs(); }

  _nearest(force) {
    if (this._hover || !this._tops || !this._tops.length) return;
    const y = (this.stage.scroll.dom != null ? this.stage.scroll.dom : this.stage.scroll.y) + this.stage.size.height / 2;
    let best = null, gap = Infinity;
    for (const t of this._tops) { const d = Math.abs(t.centre - y); if (d < gap) { gap = d; best = t; } }
    const H = this.stage.size.height;
    if (best && gap < H * 0.75 + best.height / 2) { if (force || best.el !== this.active) this.set(best.el); }
    else if (this.active && gap > H * 1.2) this.set(null);
  }

  /** Make a picture the page's light (an element holding an image, or null for none). */
  set(el, seconds) {
    if (el === this.active && !(el && !this.palette)) return this;
    const stage = this.stage;
    const e = el ? this._entry(el) : null;
    if (el && !e) return this;
    this.active = el;
    this.palette = e ? e.palette : null;
    const d = stage.quality.reduced || stage.isStatic ? 0 : seconds == null ? stage.motion.durations[2] : seconds;
    const u = this.uniforms;
    if (e) {
      // Whatever is on screen now becomes A; the new picture arrives as B.
      if (this.mix.value > 0.5) u.uGlowA.value = u.uGlowB.value;
      u.uGlowB.value = e.texture;
      this.mix.set(0).go(1, d, this.kit.curve);
      if (this.strength.to !== 1) this.strength.go(1, d, this.kit.curve);
    } else {
      this.strength.go(0, d, this.kit.curve);
    }
    if (d === 0) { u.uGlowMix.value = this.mix.value; u.uGlowSet.value.w = this.strength.value; }
    this._publish();
    if (this.blobs) this._blobTargets();
    stage.invalidate(2);
    stage.emit('light', { element: el, palette: this.palette });
    return this;
  }

  _publish() {
    if (!this.options.cssVars) return;
    const root = (this.options.within || document.documentElement).style;
    const p = this.palette, o = this.options;
    if (!p) { root.removeProperty('--light'); root.removeProperty('--light-ink'); root.removeProperty('--light-accent'); return; }
    const a = new Color(p.average), t = new Color(this.towardCss);
    const ground = a.clone().lerp(t, o.amount);
    const hsl = {};
    ground.getHSL(hsl);
    root.setProperty('--light', '#' + ground.getHexString());
    root.setProperty('--light-ink', hsl.l < 0.42 ? '#ffffff' : this.stage.signals.palette.ink);
    root.setProperty('--light-accent', p.vivid);
  }

  /** Per frame, from the kit. */
  update(frame) {
    const u = this.uniforms;
    let busy = false;
    if (this.options.watch && this.watched.length && (this.stage.scroll.moving || !this._looked)) { this._looked = true; this._nearest(false); }
    if (this.mix.step(frame.dt)) busy = true;
    if (this.strength.step(frame.dt)) busy = true;
    if (u.uGlowMix.value !== this.mix.value) { u.uGlowMix.value = this.mix.value; busy = true; }
    if (u.uGlowSet.value.w !== this.strength.value) { u.uGlowSet.value.w = this.strength.value; busy = true; }
    return busy;
  }

  // ---- no WebGL: two drifting blobs on a 2D canvas ------------------------------------

  release() { this._fallback(); this._observe(); }

  _fallback() {
    const host = this.options.within;
    if (this.blobs || !host || typeof document === 'undefined') return;
    injectStyle('stage-light-style', '.stage-light-host{position:relative;isolation:isolate}.stage-light-blobs{position:absolute;inset:0;width:100%;height:100%;z-index:-1;pointer-events:none;filter:blur(24px) saturate(1.05)}');
    const canvas = document.createElement('canvas');
    canvas.className = 'stage-light-blobs';
    canvas.setAttribute('aria-hidden', 'true');
    host.classList.add('stage-light-host');
    host.insertBefore(canvas, host.firstChild);
    const still = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.blobs = { canvas, g: canvas.getContext('2d'), still, t: 0, timer: 0, now: [[20, 22, 28], [20, 22, 28], [7, 8, 11]], want: [[20, 22, 28], [20, 22, 28], [7, 8, 11]], shown: true };
    this._sizeBlobs();
    this._blobTargets();
    if (typeof IntersectionObserver === 'function') {
      const io = new IntersectionObserver((entries) => { this.blobs.shown = entries[0].isIntersecting; if (this.blobs.shown) this._paintLoop(); });
      io.observe(host);
      this._off.push(() => io.disconnect());
    }
    this._paintLoop();
  }

  /** In a static page there is no stage clock: an observer picks the picture nearest the middle. */
  _observe() {
    if (this._io || typeof IntersectionObserver !== 'function' || !this.watched.length) return;
    const seen = new Map();
    this._io = new IntersectionObserver((entries) => {
      for (const e of entries) seen.set(e.target, e.isIntersecting ? e.intersectionRatio : 0);
      if (this._hover) return;
      let best = null, most = 0.35;
      for (const [el, ratio] of seen) if (ratio > most) { most = ratio; best = el; }
      if (best) this.set(best);
    }, { threshold: [0, 0.35, 0.6, 0.9], rootMargin: '-25% 0px -25% 0px' });
    for (const el of this.watched) this._io.observe(el);
    this._off.push(() => this._io.disconnect());
    if (!this.active) for (const el of this.watched) { if (this._entry(el)) { this.set(el); break; } }
  }

  _sizeBlobs() {
    const b = this.blobs, r = b.canvas.getBoundingClientRect();
    b.canvas.width = Math.max(Math.round(r.width / 6), 8);
    b.canvas.height = Math.max(Math.round(r.height / 6), 8);
    this._paint();
  }

  _blobTargets() {
    const b = this.blobs, p = this.palette;
    const rgb = (css) => { const c = new Color(css); return [c.r, c.g, c.b].map((v) => Math.round(Math.pow(Math.max(v, 0), 1 / 2.2) * 255)); };
    const toward = rgb(this.towardCss);
    if (p) {
      const ground = rgb(p.average).map((v, i) => v + (toward[i] - v) * this.options.amount);
      b.want = [rgb(p.vivid), rgb(p.colours[0] || p.average), ground];
    } else b.want = [toward, toward, toward];
    if (b.still) b.now = b.want.map((c) => c.slice());
    this._paintLoop();
  }

  _paint() {
    const b = this.blobs;
    if (!b) return false;
    const g = b.g, w = b.canvas.width, h = b.canvas.height;
    let moving = false;
    b.now.forEach((c, i) => c.forEach((v, k) => { const d = b.want[i][k] - v; if (Math.abs(d) > 0.5) { c[k] = v + d * 0.12; moving = true; } else c[k] = b.want[i][k]; }));
    const css = (c, a) => `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${a})`;
    g.globalCompositeOperation = 'source-over';
    g.fillStyle = css(b.now[2], 1);
    g.fillRect(0, 0, w, h);
    const t = b.t, R = Math.max(w, h) * 0.62;
    const spots = [[0.3 + 0.1 * Math.sin(t * 0.21), 0.36 + 0.1 * Math.cos(t * 0.17)], [0.72 + 0.09 * Math.cos(t * 0.19), 0.64 + 0.1 * Math.sin(t * 0.23)]];
    spots.forEach(([x, y], i) => {
      const grad = g.createRadialGradient(x * w, y * h, 0, x * w, y * h, R);
      grad.addColorStop(0, css(b.now[i], 0.68));
      grad.addColorStop(1, css(b.now[i], 0));
      g.fillStyle = grad;
      g.fillRect(0, 0, w, h);
    });
    return moving;
  }

  _paintLoop() {
    const b = this.blobs;
    if (!b || b.timer) return;
    const tick = () => {
      b.timer = 0;
      if (!this.blobs) return;
      b.t += 0.033;
      const moving = this._paint();
      // About 30 pictures a second while it is on screen; a still picture under reduced motion.
      if (b.shown && !document.hidden && (moving || !b.still)) b.timer = setTimeout(tick, 33);
    };
    b.timer = setTimeout(tick, 0);
  }

  dispose() {
    for (const off of this._off) off();
    this._off.length = 0;
    for (const e of this.entries.values()) e.texture.dispose();
    this.entries.clear();
    this._blank.dispose();
    if (this.blobs) { clearTimeout(this.blobs.timer); this.blobs.canvas.remove(); this.blobs = null; }
    this.kit.systems.delete(this);
  }
}

/**
 * pictures.light(stage?, options)
 *   toward   'dark'   near-black, or 'paper', or any palette word or CSS colour: the ground the light is mixed into
 *   amount   0.6      share of the ground colour
 *   drift    1        how much the light wanders (0 holds it still)
 *   zoom     0.72     share of the blurred picture that fills the window
 *   watch    true     follow the pictures given to watch()
 *   within   null     the section that takes the colour: gets the CSS variables and, with no WebGL, the blob canvas
 */
export function light(a, b) {
  const stage = a && a.signals && a.chapters ? a : args(undefined, undefined)[0];
  const options = a && a.signals && a.chapters ? b || {} : a || {};
  return new Light(stage, options);
}
