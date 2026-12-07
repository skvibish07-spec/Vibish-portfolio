// The signal bus: one set of uniform objects shared by reference with every
// material, and the same numbers as CSS variables.

import { Color, Vector2, DataTexture, RGBAFormat, FloatType, NearestFilter } from '../lib/three.module.min.js';
import { TONE_KNEE } from '../render/chunks.js';

/** Inverse of the final pass's tone curve for one display-linear channel. */
function untone(x) {
  if (x <= TONE_KNEE) return x;
  const y = Math.min((x - TONE_KNEE) / (1 - TONE_KNEE), 0.995);
  return TONE_KNEE + (1 - TONE_KNEE) * Math.atanh(y);
}

/**
 * A CSS colour as a scene colour. The value is chosen so that, drawn flat and
 * sent through the final pass, it comes out as exactly that CSS colour. Use it
 * for every colour that must match the page.
 */
export function sceneColor(css, target = new Color()) {
  target.set(css);                       // three converts sRGB to linear here
  target.r = untone(target.r); target.g = untone(target.g); target.b = untone(target.b);
  return target;
}

/** The shadow tone of a colour: hue - 0.02, value x 0.5. Never black. */
export function shadeOf(color, target = new Color()) {
  const hsl = {};
  target.copy(color);
  const max = Math.max(target.r, target.g, target.b), min = Math.min(target.r, target.g, target.b);
  if (max <= 1e-5) return target.setRGB(0.02, 0.02, 0.025);
  target.getHSL(hsl);
  // HSV value halves; rebuild through HSL with the same hue shift.
  const v = max * 0.5, s = (max - min) / max;
  const l = v * (1 - s / 2);
  const sl = l <= 0 || l >= 1 ? 0 : (v - l) / Math.min(l, 1 - l);
  return target.setHSL((hsl.h - 0.02 + 1) % 1, sl, l);
}

const PALETTE_DEFAULT = { paper: '#ece6d8', ink: '#0b0c0e', accent: '#d9a441', shade: 'auto', fog: 'paper' };

function pixel(r, g, b, a) {
  const t = new DataTexture(new Float32Array([r, g, b, a]), 1, 1, RGBAFormat, FloatType);
  t.minFilter = t.magFilter = NearestFilter;
  t.needsUpdate = true;
  return t;
}

export class Signals {
  constructor(palette = {}) {
    this._neutralField = pixel(0.5, 0.5, 0, 0);       // no flow, no stroke, no linger
    this._blank = pixel(0, 0, 0, 1);
    const u = (value) => ({ value });
    this.uniforms = {
      uTime: u(0), uDt: u(0), uFrame: u(0),
      uResolution: u(new Vector2(1, 1)), uDpr: u(1),
      uScroll: u(0), uVelocity: u(0),
      uProgress: u(0), uEnter: u(1), uLeave: u(0), uVeil: u(0),
      uPointer: u(new Vector2(0.5, 0.5)), uPointerNdc: u(new Vector2(0, 0)),
      uPointerSpeed: u(0), uPointerPresence: u(0),
      uField: u(this._neutralField), uBlueNoise: u(this._blank), uNoise: u(this._blank), uNext: u(this._blank),
      uPhone: u(0), uTier: u(3), uReduced: u(0),
      uPaper: u(new Color()), uInk: u(new Color()), uAccent: u(new Color()), uShade: u(new Color()), uFog: u(new Color()),
    };
    this.palette = {};
    this.css = { paper: '', ink: '', accent: '' };
    this._vars = new Map();
    this.cssVars = true;
    this.setPalette(palette);
  }

  /** Names every bound material receives. */
  get names() { return Object.keys(this.uniforms); }

  /**
   * Give a material every signal. The uniform objects are shared, so the
   * material follows the bus with no per-frame work. Extra uniforms may be
   * passed as plain values or as { value } objects.
   */
  bind(material, extra) {
    const target = material.uniforms || (material.uniforms = {});
    for (const name in this.uniforms) target[name] = this.uniforms[name];
    if (extra) {
      for (const name in extra) {
        const v = extra[name];
        target[name] = v && typeof v === 'object' && 'value' in v && Object.keys(v).length === 1 ? v : { value: v };
      }
    }
    return material;
  }

  /**
   * Set a signal. A CSS colour given for a colour signal is converted with
   * sceneColor. A new name creates a new signal; add those before materials
   * are bound, because bind() copies the list of names it sees.
   */
  set(name, value) {
    const slot = this.uniforms[name] || (this.uniforms[name] = { value: null });
    const cur = slot.value;
    if (cur && cur.isColor && (typeof value === 'string' || typeof value === 'number')) sceneColor(value, cur);
    else slot.value = value;
  }

  get(name) { return this.uniforms[name] ? this.uniforms[name].value : undefined; }

  setPalette(palette) {
    const p = { ...PALETTE_DEFAULT, ...this.palette, ...palette };
    this.palette = p;
    const u = this.uniforms;
    sceneColor(p.paper, u.uPaper.value);
    sceneColor(p.ink, u.uInk.value);
    sceneColor(p.accent, u.uAccent.value);
    if (!p.shade || p.shade === 'auto') shadeOf(u.uPaper.value, u.uShade.value);
    else sceneColor(p[p.shade] || p.shade, u.uShade.value);
    sceneColor(p[p.fog] || p.fog || p.paper, u.uFog.value);
    this.css = { paper: p.paper, ink: p.ink, accent: p.accent };
    if (typeof document !== 'undefined') {
      const s = document.documentElement.style;
      s.setProperty('--stage-paper', p.paper);
      s.setProperty('--stage-ink', p.ink);
      s.setProperty('--stage-accent', p.accent);
    }
  }

  /** Write a number as a CSS variable on an element, only when it changed. */
  cssVar(name, value, digits = 4, element = document.documentElement) {
    if (!this.cssVars) return;
    const text = value.toFixed(digits);
    let per = this._vars.get(element);
    if (!per) { per = new Map(); this._vars.set(element, per); }
    if (per.get(name) === text) return;
    per.set(name, text);
    element.style.setProperty(name, text);
  }

  dispose() {
    this._neutralField.dispose();
    this._blank.dispose();
    this._vars.clear();
  }
}
