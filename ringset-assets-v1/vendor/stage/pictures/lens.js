// The site lens: one treatment for every photograph and video on a site.
//
//   const stage = new Stage({ lens: pictures.lens({ mode: 'palette' }) });
//
// Every picture plane carries the same lens uniforms by reference and its own
// `uLens` progress: 0 = treated, 1 = the clean picture. Hover or keyboard focus
// clears a picture (0.4 s for thumbnails, 1 s for a hero); on touch screens a
// picture clears while it crosses the middle of the screen. The mode is a
// shader define, because a site has one; lens.set({ mode }) recompiles.
//
// Modes: pixel, dither, grey, palette, led, halftone, engraving, duotone, grain.

import { Color, Vector4 } from '../lib/three.module.min.js';
import { ease as EASE } from '../core/clock.js';
import { linearColour, brightness } from './shared.js';

export const LENS_MODES = ['pixel', 'dither', 'grey', 'palette', 'led', 'halftone', 'engraving', 'duotone', 'grain'];

/** Per-mode defaults. cell is in CSS pixels; angle in radians. */
const MODE_DEFAULTS = {
  pixel: { cell: 14, levels: 6, grain: 0.03 },
  dither: { cell: 2, levels: 2, grain: 0 },
  grey: { cell: 1, levels: 2, grain: 0.06 },
  palette: { cell: 2, levels: 2, grain: 0.012 },
  led: { cell: 7, levels: 2, grain: 0 },
  halftone: { cell: 7, levels: 2, grain: 0.02, angle: 0.785 },
  engraving: { cell: 5, levels: 2, grain: 0.02, angle: 0.62 },
  duotone: { cell: 1, levels: 2, grain: 0.05, dark: ['ink', 'accent', 0.42] },
  grain: { cell: 1, levels: 2, grain: 0.13 },
};

export const LENS_GLSL = /* glsl */ `
#if LENS_MODE >= 0
uniform vec4 uLensSet;        // x cell (CSS px), y levels, z angle, w grain
uniform vec4 uLensMore;       // x dither bias, y spread between palette bands, z palette count, w tint
uniform vec3 uLensDark;
uniform vec3 uLensLight;
uniform vec3 uLensPalette[6];

vec3 lensTreat(vec2 uv, vec2 px, float k) {
  float base = 1.0 / uDpr;
#if LENS_MODE == 0
  // Blocks: the cell shrinks to one pixel as the lens clears.
  float cell = max(mix(uLensSet.x, 1.0, k * k), 1.0);
  vec3 c = pictureAtLod((floor(px / cell) + 0.5) * cell / uSize, cell).rgb;
  // A few steps of brightness, the hue kept: blocks read as tiles of paint, not as a broken picture.
  float n = max(uLensSet.y, 2.0) - 1.0;
  float g = pictureLuma(c);
  float q = floor(g * n + 0.5) / n;
  c *= (q * q) / max(g * g, 1e-4);
  vec2 f = abs(fract(px / cell) - 0.5);
  float gap = smoothstep(0.5 - 0.7 / cell, 0.5, max(f.x, f.y)) * step(5.0, cell);
  return c * (1.0 - 0.12 * gap);
#elif LENS_MODE == 1
  // Ordered dither: grey, an 8 x 8 threshold, two to four tones of ink on paper.
  float cell = max(uLensSet.x, 1.0);
  vec2 id = floor(px / cell);
  float g = pictureLuma(pictureAtLod((id + 0.5) * cell / uSize, cell).rgb);
  float n = max(uLensSet.y, 2.0) - 1.0;
  float q = clamp(floor(g * n + 0.5 + (stageBayer(id) - 0.5) * uLensMore.x) / n, 0.0, 1.0);
  return mix(uLensDark, uLensLight, q);
#elif LENS_MODE == 2
  // Grey from luminance, leaning a little toward the page's own ink and paper.
  float g = pictureLuma(pictureAtLod(uv, base).rgb);
  g = mix(g, smoothstep(0.0, 1.0, g), 0.5);
  return mix(vec3(g * g), mix(uLensDark, uLensLight, g), uLensMore.w);
#elif LENS_MODE == 3
  // Palette map: brightness picks one of the site's colours; bands meet in a dither, like a screen print.
  float cell = max(uLensSet.x, 1.0);
  vec2 id = floor(px / cell);
  float g = pictureLuma(pictureAtLod((id + 0.5) * cell / uSize, cell * 1.5).rgb);
  float count = uLensMore.z;
  float f = g * count + (stageBayer(id) - 0.5) * uLensMore.y;
  int i = int(clamp(floor(f), 0.0, count - 1.0));
  return uLensPalette[i];
#elif LENS_MODE == 4
  // LED wall: one lamp per cell, larger where the picture is brighter, on a dark board.
  float cell = max(uLensSet.x, 3.0);
  vec2 g2 = px / cell;
  vec2 f = fract(g2) - 0.5;
  vec3 c = pictureAtLod((floor(g2) + 0.5) * cell / uSize, cell).rgb;
  float l = pictureLuma(c);
  float r = 0.2 + 0.27 * l;
  float aa = 0.75 / (cell * uDpr);
  float lamp = 1.0 - smoothstep(r - aa, r + aa, length(f));
  vec3 board = uLensDark * 0.5 + c * 0.2;
  return mix(board, c * 1.9 + 0.03, lamp);
#elif LENS_MODE == 5
  // Halftone: a turned grid of ink dots, larger where the picture is darker, on paper.
  float cell = max(uLensSet.x, 3.0);
  mat2 turn = rot2(uLensSet.z);
  vec2 g2 = turn * px / cell;
  vec2 f = fract(g2) - 0.5;
  vec2 centre = (transpose(turn) * ((floor(g2) + 0.5) * cell)) / uSize;
  float dark = clamp(1.0 - pictureLuma(pictureAtLod(centre, cell).rgb), 0.0, 1.0);
  float r = sqrt(pow(dark, 1.3)) * 0.6;
  float aa = 0.75 / (cell * uDpr);
  float dot_ = (1.0 - smoothstep(r - aa, r + aa, length(f))) * smoothstep(0.02, 0.08, dark);
  return mix(uLensLight, uLensDark, dot_);
#elif LENS_MODE == 6
  // Engraving: one family of swelling lines, crossed by a second only in the darkest parts.
  float pitch = max(uLensSet.x, 3.0);
  vec2 across = vec2(cos(uLensSet.z), sin(uLensSet.z));
  vec2 along = vec2(-across.y, across.x);
  float t = dot(px, across) / pitch + sin(dot(px, along) / pitch * 0.21) * 0.32;
  float dark = clamp(1.0 - pictureLuma(pictureAtLod(uv, pitch * 0.8).rgb), 0.0, 1.0);
  dark = smoothstep(0.05, 0.95, dark);
  float aa = 0.75 / (pitch * uDpr);
  float w = dark * 0.47;
  float line = (1.0 - smoothstep(w - aa, w + aa, abs(fract(t) - 0.5))) * smoothstep(0.0, 0.08, dark);
  vec2 across2 = vec2(cos(uLensSet.z + 1.15), sin(uLensSet.z + 1.15));
  float w2 = clamp((dark - 0.62) * 1.0, 0.0, 0.36);
  float cross_ = (1.0 - smoothstep(w2 - aa, w2 + aa, abs(fract(dot(px, across2) / pitch) - 0.5))) * step(0.001, w2);
  return mix(uLensLight, uLensDark, max(line, cross_));
#elif LENS_MODE == 7
  // Duotone: shadows in one colour, highlights in another.
  float g = pictureLuma(pictureAtLod(uv, base).rgb);
  return mix(uLensDark, uLensLight, smoothstep(0.03, 0.97, g));
#else
  // Grain: the picture itself, a little drained and lifted, under heavy film grain.
  vec3 c = pictureAtLod(uv, base).rgb;
  float g = pictureLuma(c);
  return mix(c, vec3(g * g), 0.32) * 0.9 + 0.03;
#endif
}
#endif

vec4 stageLens(vec2 uv) {
#if LENS_MODE < 0
  return pictureRead(uv);
#else
  vec4 result;
  if (uLens >= 0.999) {
    result = pictureRead(uv);
  } else {
    vec2 px = uv * uSize;
    vec3 t = lensTreat(uv, px, uLens);
    // Grain is laid on in the eye's own scale, so it sits evenly in shadows and highlights.
    vec3 s = sqrt(max(t, 0.0));
    float l = pictureLuma(t);
    s += (hash12(floor(px) + 5.0) - 0.5) * 2.0 * uLensSet.w * (0.3 + 0.7 * 4.0 * l * (1.0 - l));
    t = max(s, 0.0) * max(s, 0.0);
    if (uLens <= 0.001) {
      result = vec4(t, 1.0);
    } else {
      vec4 clean = pictureRead(uv);
      result = vec4(mix(t, clean.rgb, smoothstep(0.08, 1.0, uLens)), clean.a);
    }
  }
  return result;
#endif
}
`;

class Lens {
  constructor(options = {}) {
    this.isLens = true;
    this.options = { mode: 'palette', hover: true, thumb: 0.4, hero: 1, heroShare: 0.3, bias: 0.88, spread: 0.9, tint: 0.35, ...options };
    if (!LENS_MODES.includes(this.options.mode)) throw new Error(`Stage pictures: lens mode "${this.options.mode}" is not one of ${LENS_MODES.join(', ')}`);
    this.uniforms = {
      uLensSet: { value: new Vector4(2, 2, 0, 0.03) },
      uLensMore: { value: new Vector4(0.88, 0.9, 4, 0.35) },
      uLensDark: { value: new Color(0, 0, 0) },
      uLensLight: { value: new Color(1, 1, 1) },
      uLensPalette: { value: Array.from({ length: 6 }, () => new Color()) },
    };
    this.stage = null;
    this.kit = null;
  }

  get mode() { return this.options.mode; }
  get modeIndex() { return LENS_MODES.indexOf(this.options.mode); }

  /** Called once by the kit: colours need the stage's palette. */
  attach(stage, kit) {
    this.stage = stage;
    this.kit = kit;
    this._apply();
    return this;
  }

  _colour(spec, fallback, target) {
    const stage = this.stage;
    const s = spec == null ? fallback : spec;
    if (Array.isArray(s) && typeof s[2] === 'number') {
      return target.copy(linearColour(stage, s[0])).lerp(linearColour(stage, s[1]), s[2]);
    }
    return linearColour(stage, s, 'paper', target);
  }

  _apply() {
    if (!this.stage) return;
    const o = this.options, d = MODE_DEFAULTS[o.mode], u = this.uniforms;
    const pick = (name, fallback) => (o[name] != null ? o[name] : d[name] != null ? d[name] : fallback);
    u.uLensSet.value.set(pick('cell', 2), pick('levels', 2), pick('angle', 0), pick('grain', 0.03));
    this._colour(o.dark != null ? o.dark : d.dark, 'ink', u.uLensDark.value);
    this._colour(o.light != null ? o.light : d.light, 'paper', u.uLensLight.value);
    // Palette: 2 to 6 site colours, sorted dark to light (the other way round would invert the picture).
    const list = (o.colours && o.colours.length >= 2 ? o.colours : ['ink', 'shade', 'accent', 'paper']).slice(0, 6)
      .map((c) => this._colour(c, 'paper', new Color()))
      .sort((a, b) => brightness(a) - brightness(b));
    list.forEach((c, i) => u.uLensPalette.value[i].copy(c));
    for (let i = list.length; i < 6; i++) u.uLensPalette.value[i].copy(list[list.length - 1]);
    u.uLensMore.value.set(o.bias, o.spread, list.length, o.tint);
    this.stage.invalidate(2);
  }

  /** Change the treatment. A new mode recompiles every picture's program. */
  set(options = {}) {
    const before = this.options.mode;
    if (options.mode && !LENS_MODES.includes(options.mode)) throw new Error(`Stage pictures: lens mode "${options.mode}" is not one of ${LENS_MODES.join(', ')}`);
    if (options.mode && options.mode !== before) {
      // Values that belonged to the old mode go back to the new mode's defaults unless given again.
      for (const key of ['cell', 'levels', 'angle', 'grain', 'dark', 'light']) if (!(key in options)) delete this.options[key];
    }
    Object.assign(this.options, options);
    this._apply();
    if (this.kit && this.options.mode !== before) {
      for (const p of this.kit.pictures) {
        if (!p.lensOn) continue;
        p.material.defines.LENS_MODE = this.modeIndex;
        p.material.needsUpdate = true;
      }
      this.stage.invalidate(3);
    }
    return this;
  }

  /** How long a picture takes to clear, and on which curve. */
  timing(hero) {
    const o = this.options;
    return hero ? { duration: o.hero, ease: EASE.inOutCubic } : { duration: o.thumb, ease: this.kit ? this.kit.curve : null };
  }

  dispose() { this.kit = null; this.stage = null; }
}

/** pictures.lens({ mode, cell, levels, angle, grain, colours, dark, light, hover, thumb, hero }) */
export function lens(options) { return new Lens(options); }
