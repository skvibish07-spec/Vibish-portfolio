// The house material: light painted into a sphere picture, read by the surface normal.
//
// materials.paintSphere(recipe) paints a sphere picture on a small canvas at start, from the
// same recipe names and fields as the Node tool (scripts/lib/sphere.mjs: `sp sphere`), so a
// picture can be painted here or loaded from a file that tool made.
// materials.sphere(options) reads the picture by the normal measured against the line of sight
// and blends it with the base colour.

import { CanvasTexture, Color, SRGBColorSpace, TextureLoader, Vector3 } from '../lib/three.module.min.js';
import { sceneColor } from '../core/signals.js';
import { build, colour, resolve, shared, placeholder } from './shared.js';

const KEY = [-0.5, 0.65, 0.6];   // the house light: upper left, in front

/**
 * Sphere recipes. Colours are "#hex" (any CSS colour here), a palette word (base, accent,
 * paper, ink, white, black), or [colourA, colourB, amount].
 *   base, shade, ambient, falloff, key / fill { from, strength, wrap, colour }, twoTone { at, soft },
 *   gloss { strength, power, colour, from }, rim { strength, power, colour, add },
 *   mirror { strength, f0, sky, zenith, ground, nadir, band, bandWidth, edge, rough },
 *   strips [{ from, width, length, turn, strength, soft, colour, panes }], metal, brush { amount, lines },
 *   pearl { strength, shift }, through { strength, colour }, scatter { strength, colour }, grain { amount, scale }
 * `panes: [columns, rows]` (cuts window bars into a strip) is read here only; the Node tool ignores it.
 */
export const SPHERES = {
  'matte-paper': { about: 'uncoated paper or card: broad soft light, no highlight',
    base: '#e9e4d8', shade: ['base', '#4d4f5c', 0.8], ambient: 0.14, key: { strength: 0.9, wrap: 0.4 }, fill: { from: [0.7, -0.3, 0.5], strength: 0.16, colour: '#dfe6ff' },
    rim: { strength: 0.08, power: 3, colour: ['base', 'white', 0.5] }, grain: { amount: 0.025, scale: 30 } },
  'glazed-ceramic': { about: 'glazed pottery: deep colour under a hard window highlight and a clear edge reflection',
    base: '#2f5f8f', shade: ['base', 'black', 0.78], ambient: 0.14, key: { strength: 0.9, wrap: 0.25 }, fill: { from: [0.8, 0.1, 0.4], strength: 0.1 },
    mirror: { strength: 1, f0: 0.05, sky: '#cfd6dd', ground: ['base', 'black', 0.6], band: 0.12, edge: 0.5 },
    strips: [{ from: [-0.55, 0.62, 0.56], width: 0.2, length: 0.27, turn: 12, strength: 9, soft: 0.02, panes: [2, 2] }, { from: [0.75, 0.2, 0.3], width: 0.05, length: 0.5, strength: 1.6, soft: 0.05 }],
    gloss: { strength: 0.25, power: 40 } },
  'brushed-steel': { about: 'brushed steel: soft upright streaks of light, fine brush lines, grey with a cool cast',
    base: '#c3c8ce', shade: '#2a2d31', ambient: 0.1, key: { strength: 0.3, wrap: 0.4 }, metal: 1, brush: { amount: 0.55, lines: 0.09 },
    mirror: { strength: 1, f0: 0.62, sky: '#aab2bb', zenith: '#6d757f', ground: '#4a4e55', nadir: '#24262a', band: 0.2, bandWidth: 0.3, edge: 0.7, rough: 0.5 },
    strips: [{ from: [-0.42, 0.12, 0.8], width: 0.1, length: 0.75, strength: 1.3, soft: 0.3 }, { from: [0.55, 0, 0.7], width: 0.03, length: 0.6, strength: 0.7, soft: 0.2 }] },
  'soft-rubber': { about: 'soft rubber or silicone: dark, a wide dull highlight, a faint pale edge',
    base: '#2b2d31', shade: ['base', 'black', 0.6], ambient: 0.22, key: { strength: 0.8, wrap: 0.45 }, fill: { from: [0.7, -0.3, 0.4], strength: 0.1 },
    gloss: { strength: 0.2, power: 7, colour: ['base', 'white', 0.75] }, rim: { strength: 0.2, power: 2.6, colour: ['base', 'white', 0.4] } },
  wax: { about: 'wax or soap: light sinks in, shade stays warm and glowing, highlight soft',
    base: '#efd9a8', shade: ['base', '#9a4a22', 0.75], ambient: 0.16, key: { strength: 0.85, wrap: 0.6 }, scatter: { strength: 0.35, colour: '#ff8a4a' },
    through: { strength: 0.22, colour: ['base', '#ffb070', 0.5] }, gloss: { strength: 0.28, power: 14, colour: '#fff6e6' }, rim: { strength: 0.1, power: 2.5, colour: ['base', 'white', 0.4] } },
  'warm-plaster': { about: 'plaster or limewash: chalky, warm light, cool shade, slightly uneven',
    base: '#e3d3bf', shade: ['base', '#565c70', 0.75], ambient: 0.14, key: { strength: 0.95, wrap: 0.3, colour: '#fff0da' }, fill: { from: [0.75, -0.1, 0.45], strength: 0.16, colour: '#cfdcff' },
    grain: { amount: 0.045, scale: 34 }, rim: { strength: 0.05, power: 3, colour: 'white' } },
  'ink-gloss': { about: 'black lacquer or piano gloss: near black with sharp strip-light reflections',
    base: '#0b0b0d', shade: 'black', ambient: 0.1, key: { strength: 0.3, wrap: 0.2 },
    mirror: { strength: 1, f0: 0.06, sky: '#3a3f47', ground: '#050506', band: 0.2 },
    strips: [{ from: [-0.5, 0.55, 0.65], width: 0.07, length: 0.75, turn: 18, strength: 14, soft: 0.012 }, { from: [0.72, 0.3, 0.4], width: 0.03, length: 0.6, turn: -8, strength: 6, soft: 0.012 }, { from: [0, -0.9, 0.3], width: 0.6, length: 0.08, strength: 0.7, soft: 0.1 }],
    rim: { strength: 0.3, power: 5, colour: '#8f98a6' } },
  pearl: { about: 'pearl or shell: pale, a soft glow, colour that turns pink and green toward the edge',
    base: '#efe9e2', shade: ['base', '#6f7192', 0.7], ambient: 0.2, key: { strength: 0.8, wrap: 0.55 }, fill: { from: [0.7, -0.2, 0.5], strength: 0.18, colour: '#ffe3ee' },
    pearl: { strength: 0.3, shift: 0.92 }, gloss: { strength: 0.45, power: 20, colour: 'white' }, mirror: { strength: 0.5, f0: 0.08, sky: 'white', ground: '#a9a6bd', band: 0, rough: 0.6 } },
  copper: { about: 'polished copper: warm metal, bright band at the horizon, darker underside',
    base: '#c8743c', shade: '#1a0d08', ambient: 0.06, key: { strength: 0.25, wrap: 0.3 }, metal: 1,
    mirror: { strength: 1.05, f0: 0.72, sky: '#f3dccb', zenith: '#b08a76', ground: '#3a1d12', nadir: '#7a4a34', band: 0.7, rough: 0.16 },
    strips: [{ from: [-0.5, 0.6, 0.6], width: 0.14, length: 0.4, turn: 15, strength: 4, soft: 0.06 }, { from: [0.8, 0.15, 0.3], width: 0.05, length: 0.7, strength: 1.6, soft: 0.05 }],
    gloss: { strength: 0.5, power: 60 } },
  'frosted-glass': { about: 'frosted or sandblasted glass: pale, bright at the edge, light glowing through, no hard reflection',
    base: '#cfe0e6', shade: ['base', '#3f6272', 0.7], ambient: 0.24, key: { strength: 0.6, wrap: 0.7 },
    through: { strength: 0.5, colour: 'white' }, rim: { strength: 0.7, power: 1.6, colour: ['base', 'white', 0.9] },
    mirror: { strength: 0.4, f0: 0.04, sky: 'white', ground: ['base', 'black', 0.3], band: 0, rough: 0.8 }, gloss: { strength: 0.2, power: 8, colour: 'white' }, grain: { amount: 0.03, scale: 70 } },
  chalk: { about: 'chalk, bisque or unfired clay: flat dusty light right to the edge, no highlight at all',
    base: '#dfe5ea', shade: ['base', '#4c5766', 0.74], ambient: 0.16, falloff: 0.75, key: { strength: 0.9, wrap: 0.12 }, fill: { from: [0.7, -0.2, 0.5], strength: 0.12, colour: '#fff1e2' },
    rim: { strength: 0.3, power: 1.5, colour: ['base', 'white', 0.7] }, grain: { amount: 0.08, scale: 58 } },
  lacquer: { about: 'coloured lacquer or car paint: saturated colour under a clear coat, long sharp strip reflections',
    base: '#b3261e', shade: ['base', 'black', 0.74], ambient: 0.12, falloff: 1.7, key: { strength: 0.85, wrap: 0.3 },
    mirror: { strength: 1, f0: 0.055, sky: '#e8ecf0', ground: ['base', 'black', 0.5], band: 0.16, edge: 0.4 },
    strips: [{ from: [-0.35, 0.72, 0.6], width: 0.42, length: 0.05, turn: -14, strength: 11, soft: 0.012 }, { from: [-0.3, 0.45, 0.82], width: 0.34, length: 0.02, turn: -14, strength: 5, soft: 0.01 }, { from: [0.8, 0.1, 0.35], width: 0.04, length: 0.7, strength: 2.2, soft: 0.03 }],
    gloss: { strength: 0.35, power: 120 }, rim: { strength: 0.2, power: 4, colour: ['base', 'white', 0.6] } },
  chrome: { about: 'chrome: a mirror of a bright studio, hard contrast',
    base: '#e6e9ee', shade: '#050608', ambient: 0, key: { strength: 0.05 }, metal: 1,
    mirror: { strength: 1.1, f0: 0.9, sky: '#f4f6f8', zenith: '#6f86a3', ground: '#0c0d10', nadir: '#5a5d63', band: 1.2, bandWidth: 0.04, edge: 0.05 },
    strips: [{ from: [-0.5, 0.6, 0.6], width: 0.12, length: 0.5, turn: 20, strength: 6, soft: 0.015 }, { from: [0.85, 0.3, 0.2], width: 0.04, length: 0.8, strength: 3, soft: 0.015 }] },
  gold: { about: 'polished gold: rich yellow metal in a small light box',
    base: '#e2b04a', shade: '#1d1204', ambient: 0.05, key: { strength: 0.2, wrap: 0.3 }, metal: 1,
    mirror: { strength: 1.1, f0: 0.78, sky: '#fff1cf', zenith: '#c9a15a', ground: '#3d2609', nadir: '#8a5a14', band: 1, rough: 0.08 },
    strips: [{ from: [-0.45, 0.65, 0.6], width: 0.1, length: 0.6, turn: 25, strength: 5, soft: 0.03 }, { from: [0.6, -0.5, 0.5], width: 0.3, length: 0.06, strength: 1.2, soft: 0.06 }], gloss: { strength: 0.6, power: 90 } },
  velvet: { about: 'velvet or suede: dark when faced, pale and soft toward the edge',
    base: '#5a1f33', shade: ['base', 'black', 0.7], ambient: 0.16, key: { strength: 0.55, wrap: 0.6 },
    rim: { strength: 0.75, power: 1.9, colour: ['base', 'white', 0.5] }, grain: { amount: 0.05, scale: 90 } },
  clay: { about: 'modelling clay or matte toy plastic: even colour, one soft highlight, tinted shade',
    base: '#e8795a', shade: ['base', '#4b2452', 0.7], ambient: 0.16, key: { strength: 0.9, wrap: 0.45 }, fill: { from: [0.75, -0.15, 0.45], strength: 0.14, colour: '#ffd9e6' },
    gloss: { strength: 0.22, power: 12, colour: ['base', 'white', 0.8] }, rim: { strength: 0.12, power: 3, colour: ['base', 'white', 0.5] } },
  toon: { about: 'two flat tones with a hard edge, for drawn or printed looks',
    base: '#f2c14e', shade: ['base', 'ink', 0.6], ink: '#2a2140', ambient: 0.15, key: { strength: 0.9, wrap: 0.1 }, twoTone: { at: 0.5, soft: 0.015 },
    gloss: { strength: 0.9, power: 250, colour: 'white' } },
  // Light only: what the blend modes read when no recipe is named. Grey where the light is plain.
  studio: { about: 'plain studio light on a grey ball: the picture the blend modes use by default',
    base: '#808080', shade: ['base', '#30344a', 0.82], ambient: 0.16, key: { strength: 0.9, wrap: 0.35 }, fill: { from: [0.75, -0.2, 0.45], strength: 0.14, colour: '#dfe6ff' },
    gloss: { strength: 0.3, power: 18, colour: 'white' }, rim: { strength: 0.1, power: 3, colour: 'white' } },
  // One soft highlight on black: the second picture of the clay preset.
  highlight: { about: 'one broad highlight on black: the second, turned picture of the clay preset',
    base: '#000000', shade: 'black', ambient: 0, key: { strength: 0 }, gloss: { strength: 1, power: 9, colour: 'white', from: [-0.45, 0.6, 0.65] } },
};

// ---- colour and vector helpers (linear light, plain arrays) -------------------------

const WHITE = [1, 1, 1], BLACK = [0, 0, 0];
const scratch = new Color();
const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
const smooth = (a, b, x) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const mix3 = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const norm = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const toSrgb = (v) => (v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055);

/** A CSS colour (or a Color, or three linear numbers) as linear light. */
export function linear(css) {
  if (css && css.isColor) return [css.r, css.g, css.b];
  if (Array.isArray(css)) return css.slice(0, 3);
  scratch.set(css);
  return [scratch.r, scratch.g, scratch.b];
}

function resolveColour(spec, palette, fallback = WHITE) {
  if (spec === undefined || spec === null) return fallback;
  if (spec && spec.isColor) return [spec.r, spec.g, spec.b];
  if (Array.isArray(spec)) {
    if (spec.length === 3 && typeof spec[2] === 'number' && typeof spec[0] !== 'number') return mix3(resolveColour(spec[0], palette), resolveColour(spec[1], palette), spec[2]);
    if (spec.length === 3 && spec.every((v) => typeof v === 'number')) return spec;
  }
  const word = String(spec).trim().toLowerCase();
  if (word === 'white') return WHITE;
  if (word === 'black') return BLACK;
  if (palette[word]) return palette[word];
  return linear(spec);
}

function hash3(x, y, z) {
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(z, 2147483647);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}
function noise3(px, py, pz) {
  const x0 = Math.floor(px), y0 = Math.floor(py), z0 = Math.floor(pz);
  let fx = px - x0, fy = py - y0, fz = pz - z0;
  fx = fx * fx * (3 - 2 * fx); fy = fy * fy * (3 - 2 * fy); fz = fz * fz * (3 - 2 * fz);
  let v = 0;
  for (let i = 0; i < 8; i++) {
    const dx = i & 1, dy = (i >> 1) & 1, dz = (i >> 2) & 1;
    v += hash3(x0 + dx, y0 + dy, z0 + dz) * (dx ? fx : 1 - fx) * (dy ? fy : 1 - fy) * (dz ? fz : 1 - fz);
  }
  return v;
}

/** A recipe plus palette colours, as ready numbers. overrides: { base, accent, paper, ink }. */
export function prepareSphere(recipe, overrides = {}) {
  const R = { ...recipe }, palette = {};
  palette.base = linear(overrides.base || R.base || '#cccccc');
  for (const k of ['accent', 'paper', 'ink']) { const v = overrides[k] || R[k]; if (v) palette[k] = linear(v); }
  if (!palette.accent) palette.accent = mix3(palette.base, WHITE, 0.5);
  if (!palette.paper) palette.paper = linear('#ece6d8');
  if (!palette.ink) palette.ink = linear('#0b0c0e');
  const c = (spec, fb) => resolveColour(spec, palette, fb);
  const light = (L, from) => (L ? { from: norm(L.from || from), strength: L.strength == null ? 0 : L.strength, wrap: L.wrap == null ? 0.3 : L.wrap, colour: c(L.colour) } : null);
  const base = palette.base, metal = R.metal || 0;
  const P = {
    base, palette, metal,
    shade: c(R.shade, mix3(base, BLACK, 0.7)),
    ambient: R.ambient == null ? 0.2 : R.ambient,
    falloff: R.falloff == null ? 1.4 : R.falloff,
    key: light(R.key || { strength: 0.8 }, KEY),
    fill: light(R.fill, [0.7, -0.2, 0.5]),
    twoTone: R.twoTone || null,
    gloss: null, rim: null, mirror: null, strips: [],
    brush: R.brush || null, pearl: R.pearl || null, grain: R.grain || null, through: null, scatter: null,
  };
  if (R.gloss) {
    const from = norm(R.gloss.from || (R.key && R.key.from) || KEY);
    P.gloss = { strength: R.gloss.strength == null ? 0.5 : R.gloss.strength, power: R.gloss.power == null ? 30 : R.gloss.power, colour: c(R.gloss.colour, mix3(WHITE, base, metal)), half: norm([from[0], from[1], from[2] + 1]) };
  }
  if (R.rim) P.rim = { strength: R.rim.strength == null ? 0.3 : R.rim.strength, power: R.rim.power == null ? 3 : R.rim.power, colour: c(R.rim.colour), add: !!R.rim.add };
  if (R.mirror) {
    const M = R.mirror;
    P.mirror = {
      strength: M.strength == null ? 1 : M.strength, f0: M.f0 == null ? 0.04 : M.f0, sky: c(M.sky, WHITE), zenith: c(M.zenith == null ? M.sky : M.zenith, WHITE),
      ground: c(M.ground, BLACK), nadir: c(M.nadir == null ? M.ground : M.nadir, BLACK), band: M.band || 0, bandWidth: M.bandWidth == null ? 0.09 : M.bandWidth,
      edge: M.edge == null ? 0.3 : M.edge, rough: M.rough || 0,
    };
  }
  for (const s of R.strips || []) {
    const d = norm(s.from || KEY), up = Math.abs(d[1]) > 0.95 ? [1, 0, 0] : [0, 1, 0];
    let t1 = norm(cross(up, d)), t2 = cross(d, t1);
    const a = ((s.turn || 0) * Math.PI) / 180, ca = Math.cos(a), sa = Math.sin(a);
    const u1 = [0, 1, 2].map((i) => t1[i] * ca + t2[i] * sa), u2 = [0, 1, 2].map((i) => t2[i] * ca - t1[i] * sa);
    t1 = u1; t2 = u2;
    P.strips.push({ d, t1, t2, width: s.width == null ? 0.1 : s.width, length: s.length == null ? 0.5 : s.length, strength: s.strength == null ? 3 : s.strength, soft: s.soft == null ? 0.03 : s.soft, colour: c(s.colour), panes: s.panes || null });
  }
  if (R.through) P.through = { strength: R.through.strength == null ? 0.3 : R.through.strength, colour: c(R.through.colour) };
  if (R.scatter) P.scatter = { strength: R.scatter.strength == null ? 0.2 : R.scatter.strength, colour: c(R.scatter.colour, linear('#ff8a4a')) };
  return P;
}

const NO_MIRROR = { strength: 1, f0: 0.04, sky: BLACK, zenith: BLACK, ground: BLACK, nadir: BLACK, band: 0, bandWidth: 0.09, edge: 0.3, rough: 0 };
const wrapLight = (ndl, wrap) => clamp01((ndl + wrap) / (1 + wrap));

/** The colour of the ball where its normal is (nx, ny, nz): y up, z toward the viewer. Linear, may pass 1. */
function shadeBall(nx, ny, nzIn, P, out) {
  const nz = nzIn > 0 ? nzIn : 0, facing = 1 - nz, K = P.key, B = P.base, SH = P.shade;
  // Diffuse light chooses a place between the shade colour and the base colour.
  const ndl = nx * K.from[0] + ny * K.from[1] + nz * K.from[2], kd = wrapLight(ndl, K.wrap) * K.strength;
  let lr = P.ambient + K.colour[0] * kd, lg = P.ambient + K.colour[1] * kd, lb = P.ambient + K.colour[2] * kd;
  if (P.fill) {
    const F = P.fill, fd = wrapLight(nx * F.from[0] + ny * F.from[1] + nz * F.from[2], 0.5) * F.strength;
    lr += F.colour[0] * fd; lg += F.colour[1] * fd; lb += F.colour[2] * fd;
  }
  let amount = Math.max(lr, lg, lb, 1e-4);
  const tr = lr / amount, tg = lg / amount, tb = lb / amount;
  if (P.twoTone) amount = P.ambient + K.strength * smooth(P.twoTone.at - P.twoTone.soft, P.twoTone.at + P.twoTone.soft, amount);
  const t = Math.pow(clamp01(amount), P.falloff), over = 1 + Math.max(0, amount - 1) * 0.6;
  let r = (SH[0] + (B[0] * tr - SH[0]) * t) * over, g = (SH[1] + (B[1] * tg - SH[1]) * t) * over, b = (SH[2] + (B[2] * tb - SH[2]) * t) * over;
  if (P.scatter) {
    const e = (ndl + 0.05) / 0.32, q = P.scatter.strength * Math.exp(-e * e), C = P.scatter.colour;
    r += C[0] * B[0] * q; g += C[1] * B[1] * q; b += C[2] * B[2] * q;
  }
  if (P.grain) {
    const s = P.grain.scale, q = 1 + P.grain.amount * 2 * (noise3(nx * s + 31, ny * s + 17, nz * s + 5) - 0.5);
    r *= q; g *= q; b *= q;
  }

  // The reflection of a small studio: floor, sky, a bright band between them, strip lights.
  if (P.mirror || P.strips.length) {
    const M = P.mirror || NO_MIRROR;
    let ax = nx, ay = ny, az = nz;
    if (P.brush) { ay = ny * (1 - P.brush.amount); az = Math.max(nz, 0.02); const l = Math.hypot(ax, ay, az); ax /= l; ay /= l; az /= l; }
    let rx = 2 * az * ax, ry = 2 * az * ay, rz = 2 * az * az - 1;
    if (M.rough) {
      const k = M.rough * 0.8;
      rx += (ax - rx) * k; ry += (ay - ry) * k; rz += (az - rz) * k;
      const l = Math.hypot(rx, ry, rz) || 1; rx /= l; ry /= l; rz /= l;
    }
    const edge = M.edge + M.rough * 0.5, up = smooth(-edge, edge, ry + 0.04), hi = smooth(0, 1, ry), lo = smooth(0, 1, -ry);
    let er = (M.ground[0] + (M.nadir[0] - M.ground[0]) * lo) * (1 - up) + (M.sky[0] + (M.zenith[0] - M.sky[0]) * hi) * up;
    let eg = (M.ground[1] + (M.nadir[1] - M.ground[1]) * lo) * (1 - up) + (M.sky[1] + (M.zenith[1] - M.sky[1]) * hi) * up;
    let eb = (M.ground[2] + (M.nadir[2] - M.ground[2]) * lo) * (1 - up) + (M.sky[2] + (M.zenith[2] - M.sky[2]) * hi) * up;
    if (M.band) { const e = ry / (M.bandWidth + M.rough * 0.2), q = M.band * Math.exp(-e * e); er += q; eg += q; eb += q; }
    for (const s of P.strips) {
      const along = rx * s.d[0] + ry * s.d[1] + rz * s.d[2];
      if (along <= 0.02) continue;
      const u = (rx * s.t1[0] + ry * s.t1[1] + rz * s.t1[2]) / along, v = (rx * s.t2[0] + ry * s.t2[1] + rz * s.t2[2]) / along, soft = s.soft + M.rough * 0.15;
      let q = (1 - smooth(s.width - soft, s.width + soft, Math.abs(u))) * (1 - smooth(s.length - soft, s.length + soft, Math.abs(v))) * s.strength * smooth(0.02, 0.2, along);
      if (q > 0 && s.panes) {
        // Window bars: dark lines that split the strip into panes.
        const bar = 0.035 + soft * 0.6;
        const cu = (u / s.width * 0.5 + 0.5) * s.panes[0], cv = (v / s.length * 0.5 + 0.5) * s.panes[1];
        const du = Math.abs(cu - Math.round(cu)) / s.panes[0] * 2 * s.width, dv = Math.abs(cv - Math.round(cv)) / s.panes[1] * 2 * s.length;
        const inside = (x, n) => x > 0.25 && x < n - 0.25;
        if (inside(cu, s.panes[0])) q *= smooth(bar * 0.4, bar, du);
        if (inside(cv, s.panes[1])) q *= smooth(bar * 0.4, bar, dv);
      }
      if (q > 0) { er += s.colour[0] * q; eg += s.colour[1] * q; eb += s.colour[2] * q; }
    }
    if (P.brush && P.brush.lines) {
      const q = 1 + P.brush.lines * 2 * (noise3(ny * 140, nx * 1.5, 3) * 0.6 + noise3(ny * 420, nx * 2.5, 9) * 0.4 - 0.5);
      er *= q; eg *= q; eb *= q;
    }
    const f5 = Math.pow(facing, 5), fres = M.f0 + (1 - M.f0) * f5, ms = M.strength, mk = ms * (0.55 + (0.45 * fres) / Math.max(M.f0, 0.5)), m = P.metal;
    r = (r + er * fres * ms) * (1 - m) + (r * 0.12 + er * (B[0] + (1 - B[0]) * f5) * mk) * m;
    g = (g + eg * fres * ms) * (1 - m) + (g * 0.12 + eg * (B[1] + (1 - B[1]) * f5) * mk) * m;
    b = (b + eb * fres * ms) * (1 - m) + (b * 0.12 + eb * (B[2] + (1 - B[2]) * f5) * mk) * m;
  }
  if (P.gloss) {
    const G = P.gloss, q = Math.pow(Math.max(nx * G.half[0] + ny * G.half[1] + nz * G.half[2], 0), G.power) * G.strength;
    r += G.colour[0] * q; g += G.colour[1] * q; b += G.colour[2] * q;
  }
  if (P.pearl) {
    const ph = (P.pearl.shift || 0) + 0.8 * facing + 0.14 * ny + 0.06 * nx, k = P.pearl.strength * smooth(0, 0.75, facing);
    const ir = 0.5 + 0.5 * Math.cos(6.2832 * ph), ig = 0.5 + 0.5 * Math.cos(6.2832 * (ph + 1 / 3)), ib = 0.5 + 0.5 * Math.cos(6.2832 * (ph + 2 / 3));
    r = r * (1 - k) + (r * (0.6 + 0.8 * ir) + 0.05 * ir) * k;
    g = g * (1 - k) + (g * (0.6 + 0.8 * ig) + 0.05 * ig) * k;
    b = b * (1 - k) + (b * (0.6 + 0.8 * ib) + 0.05 * ib) * k;
  }
  if (P.through) {
    // Light arriving through the body, strongest on the side away from the key light.
    const ll = Math.hypot(K.from[0], K.from[1]) || 1, away = clamp01((-(nx * K.from[0] + ny * K.from[1]) / ll) * 0.5 + 0.5);
    const q = P.through.strength * Math.pow(away, 2.2) * smooth(0.15, 0.95, facing), C = P.through.colour;
    r += C[0] * q; g += C[1] * q; b += C[2] * q;
  }
  if (P.rim) {
    const C = P.rim.colour, q = P.rim.strength * Math.pow(facing, P.rim.power);
    if (P.rim.add) { r += C[0] * q; g += C[1] * q; b += C[2] * q; }
    else { const k = clamp01(q); r += (C[0] - r) * k; g += (C[1] - g) * k; b += (C[2] - b) * k; }
  }
  out[0] = r; out[1] = g; out[2] = b;
}

// Bright values roll off softly above 0.8 so highlights keep their shape.
const shoulder = (v) => (v <= 0.8 ? Math.max(v, 0) : 0.8 + 0.2 * Math.tanh((v - 0.8) / 0.2));

/** Find a recipe: a name, or an object (which may start from a named one with `like`). */
export function sphereRecipe(spec) {
  if (typeof spec === 'string') {
    if (!SPHERES[spec]) throw new Error(`Stage materials: no sphere recipe is called "${spec}". Named recipes: ${Object.keys(SPHERES).join(', ')}.`);
    return SPHERES[spec];
  }
  if (spec && spec.like) {
    if (!SPHERES[spec.like]) throw new Error(`Stage materials: "like: ${spec.like}" is not a named sphere recipe.`);
    return { ...SPHERES[spec.like], ...spec };
  }
  return spec;
}

/**
 * Paint a sphere picture into RGBA bytes (sRGB). options: { size 256, samples 1 | 2, base, accent, paper, ink }.
 * Outside the ball the edge colour continues, so a reading just past the edge never lands on black.
 */
export function paintSpherePixels(recipe, options = {}) {
  const size = options.size || 256, S = options.samples || 1;
  const P = prepareSphere(sphereRecipe(recipe), options);
  const data = new Uint8ClampedArray(size * size * 4), c = [0, 0, 0], lim = 0.992, inv = 1 / (S * S);
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let ar = 0, ag = 0, ab = 0;
      for (let sy = 0; sy < S; sy++) {
        for (let sx = 0; sx < S; sx++) {
          let x = ((px + (sx + 0.5) / S) / size) * 2 - 1, y = 1 - ((py + (sy + 0.5) / S) / size) * 2;
          const rr = Math.hypot(x, y);
          if (rr > lim) { x *= lim / rr; y *= lim / rr; }
          shadeBall(x, y, Math.sqrt(Math.max(0, 1 - x * x - y * y)), P, c);
          ar += shoulder(c[0]); ag += shoulder(c[1]); ab += shoulder(c[2]);
        }
      }
      const o = (py * size + px) * 4;
      data[o] = Math.round(clamp01(toSrgb(ar * inv)) * 255);
      data[o + 1] = Math.round(clamp01(toSrgb(ag * inv)) * 255);
      data[o + 2] = Math.round(clamp01(toSrgb(ab * inv)) * 255);
      data[o + 3] = 255;
    }
  }
  return { size, data, base: P.base };
}

/** Paint a sphere picture on a canvas. Returns the canvas; `canvas.sphereBase` is the base it was painted in. */
export function paintSphereCanvas(recipe, options = {}) {
  const p = paintSpherePixels(recipe, options);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = p.size;
  canvas.getContext('2d').putImageData(new ImageData(p.data, p.size, p.size), 0, 0);
  canvas.sphereBase = p.base;
  return canvas;
}

function asTexture(source) {
  const t = new CanvasTexture(source);
  t.colorSpace = SRGBColorSpace;      // sphere pictures are display pictures
  t.needsUpdate = true;
  return t;
}

/**
 * materials.paintSphere(recipe, options): a sphere picture as a texture, painted in the browser.
 * recipe: a name from SPHERES, or a recipe object ({ like: 'copper', ... } starts from a named one).
 * options: { size, samples, base, accent, paper, ink, stage }. With a stage, paper, ink and accent default
 * to the site's palette, so the picture comes out in the site's own colours.
 */
export function paintSphere(recipe, options = {}) {
  const o = { ...options };
  const stage = o.stage || (typeof window !== 'undefined' && window.__stage ? window.__stage.stage : null);
  if (stage) {
    const pal = stage.signals.palette;
    for (const k of ['paper', 'ink', 'accent']) if (o[k] == null) o[k] = pal[k];
    for (const k of ['base', 'paper', 'ink', 'accent']) if (typeof o[k] === 'string' && pal[o[k]] && typeof pal[o[k]] === 'string') o[k] = pal[o[k]];
    if (!o.size) o.size = stage.quality.tier <= 1 ? 128 : 256;
  }
  const canvas = paintSphereCanvas(recipe, o);
  const texture = asTexture(canvas);
  texture.sphereBase = canvas.sphereBase;
  return texture;
}

const BLENDS = { softLight: 0, linearLight: 1, lighten: 2, overlay: 3, add: 4, multiply: 5, picture: 6 };
// The base a named recipe is painted in when it is going to be blended, so the blend is neutral where the light is plain.
const NEUTRAL = { softLight: '#808080', linearLight: '#808080', overlay: '#808080', lighten: '#000000', add: '#000000', multiply: '#ffffff' };

const cssOf = (stage, spec) => {
  if (spec == null) return null;
  if (spec.isColor) return [spec.r, spec.g, spec.b];
  const pal = stage.signals.palette;
  if (typeof spec === 'string' && pal[spec] && typeof pal[spec] === 'string' && spec !== 'shade' && spec !== 'fog') return pal[spec];
  if (typeof spec === 'string' && (spec === 'shade' || spec === 'fog')) { const u = stage.signals.uniforms[spec === 'shade' ? 'uShade' : 'uFog'].value; return [u.r, u.g, u.b]; }
  if (Array.isArray(spec) && typeof spec[0] !== 'number') { const u = colour(stage, spec).value; return [u.r, u.g, u.b]; }
  return spec;
};

/**
 * Turn a `sphere` option into a texture uniform. Returns { uniform, release, painted }.
 * A recipe name or object is painted (and shared between materials that ask for the same one);
 * a Texture, canvas or image is used as it is; any other string is a file address: the material
 * starts on a 1 x 1 placeholder and swaps when the picture has loaded.
 */
export function sphereSource(stage, spec, paint = {}) {
  if (spec && spec.isTexture) return { uniform: { value: spec }, release: null, painted: null };
  if (typeof HTMLElement !== 'undefined' && spec instanceof HTMLElement) {
    const texture = asTexture(spec);
    return { uniform: { value: texture }, release: { release: () => texture.dispose() }, painted: null };
  }
  if (typeof spec === 'string' && !SPHERES[spec] && /[./]/.test(spec)) {
    const uniform = { value: placeholder() };
    let texture = null, gone = false;
    const loaded = new Promise((done) => {
      new TextureLoader().load(spec, (t) => {
        if (gone) { t.dispose(); done(); return; }
        t.colorSpace = SRGBColorSpace;
        texture = t; uniform.value = t;
        stage.invalidate(2);
        done();
      }, undefined, () => { console.warn(`[stage] sphere picture "${spec}" did not load; the material stays on its base colour.`); done(); });
    });
    stage.wait(loaded);
    return { uniform, release: { release: () => { gone = true; if (texture) texture.dispose(); } }, painted: null };
  }
  const recipe = sphereRecipe(spec);
  const pal = stage.signals.palette;
  const options = {
    size: paint.size || (stage.quality.tier <= 1 ? 128 : 256), samples: paint.samples || 1,
    base: cssOf(stage, paint.base), accent: cssOf(stage, paint.accent) || pal.accent, paper: cssOf(stage, paint.paper) || pal.paper, ink: cssOf(stage, paint.ink) || pal.ink,
  };
  const key = 'sphere:' + JSON.stringify([typeof spec === 'string' ? spec : recipe, options]);
  let painted = null;
  const entry = shared(key, () => {
    const canvas = paintSphereCanvas(recipe, options);
    const t = asTexture(canvas);
    t.sphereBase = canvas.sphereBase;
    return t;
  });
  painted = entry.texture.sphereBase;
  return { uniform: { value: entry.texture }, release: entry, painted };
}

const HEAD = /* glsl */ `
uniform sampler2D uSphere;
uniform sampler2D uSphere2;
uniform sampler2D uMaskMap;
uniform vec3 uPainted;
uniform float uStrength;
uniform float uMaskStrength;
uniform vec3 uRimColour;
uniform vec3 uRim;

// Roughness without blur: rough parts read the calmer middle of the picture.
vec3 sphereRead(sampler2D t, vec2 uv, float rough) {
  vec2 calm = (uv - 0.5) * 0.5 - 0.1 + 0.5;
  return mix(texture(t, uv).rgb, texture(t, calm).rgb, rough);
}
vec3 sphereBlend(vec3 baseColour, vec3 ball) {
#if SPHERE_BLEND == 6
  // The picture was painted in uPainted; a surface that changes the colour tints the picture by the same ratio.
  return ball * clamp((baseColour + 0.004) / (uPainted + 0.004), 0.0, 4.0);
#else
  vec3 b = stageDisplay(baseColour), s = stageDisplay(ball), r;
#if SPHERE_BLEND == 0
  r = mix(b - (1.0 - 2.0 * s) * b * (1.0 - b), b + (2.0 * s - 1.0) * (sqrt(b) - b), step(0.5, s));
#elif SPHERE_BLEND == 1
  r = b + 2.0 * s - 1.0;
#elif SPHERE_BLEND == 2
  r = max(b, s);
#elif SPHERE_BLEND == 3
  r = mix(2.0 * b * s, 1.0 - 2.0 * (1.0 - b) * (1.0 - s), step(0.5, b));
#elif SPHERE_BLEND == 4
  r = b + s;
#else
  r = b * s;
#endif
  return stageLinear(clamp(r, 0.0, 1.5));
#endif
}
`;

const BODY = /* glsl */ `
vec3 materialMain(Geo g, Surface s, inout vec3 glow, inout float alpha) {
  vec2 uv = stageSphereUv(g.n, g.v);
  float rough = clamp(s.rough, 0.0, 1.0);
  vec3 ball = sphereRead(uSphere, uv, rough);
#ifdef SPHERE_MASK
  float m = clamp(SPHERE_MASK, 0.0, 1.0);
  ball = mix(ball, sphereRead(uSphere2, uv, rough) * uMaskStrength, m);
#endif
  vec3 c = mix(s.colour, sphereBlend(s.colour, ball), uStrength);
  // A rim that comes and goes in patches, never an even outline.
  float rim = uRim.x * pow(1.0 - g.ndv, uRim.y);
  rim *= mix(1.0, smoothstep(0.3, 0.7, stageVary(g.local * 1.7 + 3.1)), uRim.z);
  return mix(c, uRimColour, clamp(rim, 0.0, 1.0));
}`;

/**
 * materials.sphere(stage?, options)
 *   base        colour (default: the recipe's own base)
 *   sphere      recipe name | recipe object | Texture | canvas | file address    default 'matte-paper'
 *   blend       'picture' (default: the sphere is painted in the base colour and is the surface) or one of
 *               'softLight' 'linearLight' 'lighten' 'overlay' 'add' 'multiply' (the sphere is painted neutral and blended)
 *   strength    0..1, how much of the blend is used                              default 1
 *   roughness   0..1, mixes in a second, calmer read of the picture              default 0
 *   mask        Texture (red channel, by uv) | 'surface' (the surface's mask)    swaps to sphere2 where set
 *   sphere2     second sphere picture (as `sphere`)                              default 'gold'
 *   maskStrength  brightness of the second picture                               default 1.25
 *   normalMap, normalScale, normalRepeat   tangent frame comes from screen derivatives
 *   rim         { colour, strength 0.3, power 3, patchy 0.6 }
 *   size        sphere picture size in px                                        default 256 (128 on phones)
 *   plus the options every material takes (surface, mapping, bump, variation, emit, lamps, glows, fog, opacity, side)
 */
export function sphere(a, b) {
  const [stage, o] = resolve(a, b);
  const blend = o.blend || 'picture';
  if (!(blend in BLENDS)) throw new Error(`Stage materials: blend "${blend}" is not one of ${Object.keys(BLENDS).join(', ')}.`);
  const named = o.sphere == null || typeof o.sphere === 'string' || (typeof o.sphere === 'object' && !o.sphere.isTexture && !(typeof HTMLElement !== 'undefined' && o.sphere instanceof HTMLElement));
  const spec = o.sphere == null ? (blend === 'picture' ? 'matte-paper' : 'studio') : o.sphere;
  const paintBase = blend === 'picture' ? o.base : (o.sphereBase || NEUTRAL[blend]);
  const first = sphereSource(stage, spec, { base: paintBase, size: o.size, accent: o.accent, paper: o.paper, ink: o.ink });
  const owns = [first.release];
  const uniforms = {
    uSphere: first.uniform, uSphere2: { value: placeholder() }, uMaskMap: { value: placeholder() },
    uStrength: { value: o.strength == null ? 1 : o.strength },
    uMaskStrength: { value: o.maskStrength == null ? 1.25 : o.maskStrength },
    uPainted: { value: new Color(1, 1, 1) },
    uRimColour: colour(stage, o.rim && o.rim.colour, 'paper'),
    uRim: { value: new Vector3(o.rim ? (o.rim.strength == null ? 0.3 : o.rim.strength) : 0, o.rim && o.rim.power != null ? o.rim.power : 3, o.rim && o.rim.patchy != null ? o.rim.patchy : 0.6) },
  };
  // In picture mode the base is the colour the sphere was painted in, so a plain surface comes out as painted.
  let base = o.base;
  if (blend === 'picture' && named && first.painted) {
    const p = first.painted;
    if (base == null) base = new Color(p[0], p[1], p[2]);
    uniforms.uPainted.value = colour(stage, base).value.clone();
  }
  const defines = { SPHERE_BLEND: BLENDS[blend] };
  if (o.mask) {
    const second = sphereSource(stage, o.sphere2 == null ? 'gold' : o.sphere2, { size: o.size });
    owns.push(second.release);
    uniforms.uSphere2 = second.uniform;
    if (o.mask === 'surface') defines.SPHERE_MASK = 's.mask';
    else { defines.SPHERE_MASK = 'texture(uMaskMap, g.uv).r'; uniforms.uMaskMap = { value: o.mask }; }
  }
  return build(stage, {
    kind: 'sphere', options: { ...o, base }, head: HEAD, body: BODY, uniforms, defines, owns, roughness: 0,
    base: 'paper', meta: { sphere: typeof spec === 'string' ? spec : 'custom', blend },
  });
}
