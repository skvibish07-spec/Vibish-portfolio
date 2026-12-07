// Texture-free surfaces: physical detail from short formulas, with no image files.
//
// Each surface returns colour, roughness and a height. The material that takes it tilts its
// normal by the slope of that height, so one surface feeds the sphere, lit, clay, glass, print
// and painted materials alike:
//
//   materials.lit({ base: 'paper', surface: materials.surfaces.tiles({ gap: 0.05 }) })
//
// Shared options on every surface: scale (features per object unit), bump (how strongly the
// height tilts the normal), mapping 'object' | 'uv' | 'cylinder' | 'world', around (how many
// units fit round a 'cylinder' mapping, a whole number so the pattern has no seam).
// Lines use screen derivatives for their width, so they do not thicken or shimmer with distance.

import { Color } from '../lib/three.module.min.js';
import { shadeOf } from '../core/signals.js';
import { colour, glsl as f, hooks } from './shared.js';

const HELP = /* glsl */ `
#ifndef STAGE_SURFACE_HELP
#define STAGE_SURFACE_HELP
// Four octaves of the engine's 3D value noise, 0..1.
float sFbm3(vec3 p) {
  float sum = 0.0, amp = 0.5;
  for (int i = 0; i < 4; i++) { sum += amp * vnoise(p); p = p * 2.03 + 11.7; amp *= 0.5; }
  return sum / 0.9375;
}
// 2D value noise that repeats sideways every \`period\` cells (0 = never): no seam round a cylinder.
float sWrapNoise(vec2 p, float period) {
  vec2 i = floor(p), u = fract(p);
  u = u * u * (3.0 - 2.0 * u);
  float x0 = i.x, x1 = i.x + 1.0;
  if (period > 0.0) { x0 = mod(x0, period); x1 = mod(x1, period); }
  return mix(mix(hash12(vec2(x0, i.y)), hash12(vec2(x1, i.y)), u.x),
             mix(hash12(vec2(x0, i.y + 1.0)), hash12(vec2(x1, i.y + 1.0)), u.x), u.y);
}
#endif
`;

/** The shade of the material's base colour, as a uniform. */
const shadeOfBase = (baseUniform, towards = 1) => {
  const c = shadeOf(baseUniform.value, new Color());
  return { value: towards === 1 ? c : baseUniform.value.clone().lerp(c, towards) };
};

function make(name, defaults, body, uniforms) {
  const factory = (options = {}) => {
    const o = { ...defaults, ...options };
    return {
      surface: true, name, options: o,
      glsl: HELP + body(o),
      uniforms: (stage, baseUniform) => (uniforms ? uniforms(o, stage, baseUniform) : {}),
      scale: o.scale, bump: o.bump, mapping: o.mapping, around: o.around,
    };
  };
  factory.defaults = defaults;
  return factory;
}

// ---- tiles and bricks -------------------------------------------------------------

/** tiles({ size [1, 1], gap 0.06, bevel 0.08, depth 0.04, tone 0.1, gloss 0.12, grout }): glazed tiles with grout and a bevel. */
const tiles = make('tiles', { scale: 4, bump: 1, size: [1, 1], gap: 0.06, bevel: 0.08, depth: 0.04, tone: 0.1, gloss: 0.12, grout: null }, (o) => /* glsl */ `
Surface surfaceMain(SurfaceIn s, vec3 base) {
  vec2 q = s.q * vec2(${f(o.size[0])}, ${f(o.size[1])});
  vec2 cell = floor(q), fr = fract(q) - 0.5;
  if (s.period > 0.0) cell.x = mod(cell.x, s.period * ${f(o.size[0])});
  vec2 w = stageWidth(q);
  vec2 d = (0.5 - ${f(o.gap)} * 0.5) - abs(fr);
  float edge = min(d.x, d.y);
  float aa = max(w.x, w.y) * 0.75;
  float inside = smoothstep(-aa, aa, edge);
  float bevel = smoothstep(0.0, ${f(o.bevel)}, edge);
  float tone = hash12(cell + 17.0);
  float glaze = tnoise(q * 0.31 + cell * 0.173).g;
  vec3 tile = base * (1.0 + ${f(o.tone)} * (tone * 2.0 - 1.0)) * (0.96 + 0.08 * glaze);
  Surface o;
  o.colour = mix(uSurfA, tile, inside);
  o.rough = mix(0.9, ${f(o.gloss)} + 0.1 * tone, inside);
  o.height = (bevel + (glaze - 0.5) * 0.1) * inside * ${f(o.depth / o.size[0])};
  o.glow = 0.0;
  o.mask = 1.0 - inside;
  return o;
}`, (o, stage, base) => ({ uSurfA: o.grout != null ? colour(stage, o.grout) : shadeOfBase(base, 0.8) }));

/** bricks({ rows 1, length 2.2, gap 0.1, radius 0.06, bevel 0.1, depth 0.05, tone 0.16, mortar }): running bond, rounded corners, bevel. */
const bricks = make('bricks', { scale: 5, bump: 1, rows: 1, length: 2.2, gap: 0.1, radius: 0.06, bevel: 0.1, depth: 0.05, tone: 0.16, mortar: null }, (o) => /* glsl */ `
Surface surfaceMain(SurfaceIn s, vec3 base) {
  vec2 q = s.q * vec2(${f(o.rows / o.length)}, ${f(o.rows)});
  vec2 w = stageWidth(q);
  float row = floor(q.y);
  q.x += 0.5 * mod(row, 2.0);
  vec2 cell = vec2(floor(q.x), row), fr = fract(q) - 0.5;
  if (s.period > 0.0) cell.x = mod(cell.x, max(floor(s.period * ${f(o.rows / o.length)}), 1.0));
  // Rounded box per brick, measured in row heights.
  vec2 halfSize = vec2(${f(o.length)} * 0.5, 0.5) - ${f(o.gap)} * 0.5;
  vec2 pp = abs(fr) * vec2(${f(o.length)}, 1.0) - halfSize + ${f(o.radius)};
  float dist = length(max(pp, 0.0)) + min(max(pp.x, pp.y), 0.0) - ${f(o.radius)};
  float aa = max(w.x * ${f(o.length)}, w.y) * 0.75;
  float inside = 1.0 - smoothstep(-aa, aa, dist);
  float bevel = smoothstep(0.0, ${f(o.bevel)}, -dist);
  float tone = hash12(cell + 5.0);
  float face = tnoise(q * vec2(${f(o.length)}, 1.0) * 0.47 + cell * 0.29).g;
  vec3 brick = base * (1.0 + ${f(o.tone)} * (tone * 2.0 - 1.0)) * (0.9 + 0.2 * face);
  Surface o;
  o.colour = mix(uSurfA, brick, inside);
  o.rough = mix(0.95, 0.72 + 0.2 * face, inside);
  o.height = (bevel + (face - 0.5) * 0.35) * inside * ${f(o.depth / o.rows)};
  o.glow = 0.0;
  o.mask = 1.0 - inside;
  return o;
}`, (o, stage, base) => ({ uSurfA: o.mortar != null ? colour(stage, o.mortar) : colour(stage, [base.value, 'paper', 0.55]) }));

// ---- contour lines, speckle, caustics, windows ------------------------------------

/** contour({ lines 9, bold 5, relief 0.12, line 'ink', low, top, topAt 2 }): a height field drawn with contour lines, every fifth bolder. */
const contour = make('contour', { scale: 1.2, bump: 1, lines: 9, bold: 5, relief: 0.12, line: 'ink', low: null, top: null, topAt: 2 }, (o) => /* glsl */ `
Surface surfaceMain(SurfaceIn s, vec3 base) {
  float h = sFbm3(s.p + 3.7);
  float band = h * ${f(o.lines)};
  float fw = fwidth(band) * 2.0;
  float level = floor(band + 0.5);
  float dl = abs(band - level);
  float heavy = 1.0 + step(mod(level, ${f(o.bold)}), 0.5);
  float line = (1.0 - smoothstep(fw * 0.3 * heavy, fw * 0.75 * heavy, dl)) * (1.0 - smoothstep(0.5, 1.4, fw));
  vec3 c = mix(uSurfB, base, smoothstep(0.2, 0.8, h));
  c = mix(c, uSurfC, smoothstep(${f(o.topAt)} - 0.02, ${f(o.topAt)} + 0.02, h));
  Surface o;
  o.colour = mix(c, uSurfA, line * 0.7);
  o.rough = 0.85;
  o.height = h * ${f(o.relief)};
  o.glow = 0.0;
  o.mask = line;
  return o;
}`, (o, stage, base) => ({
  uSurfA: colour(stage, o.line), uSurfB: o.low != null ? colour(stage, o.low) : shadeOfBase(base, 0.75),
  uSurfC: colour(stage, o.top, ['paper', '#ffffff', 0.5]),
}));

/** speckle({ density 14, balance 0.42, soft 0.12, floor 0, page 'paper' }): spots of the base in the page's own colour, so edges dissolve into the page. */
const speckle = make('speckle', { scale: 1, bump: 0.6, density: 14, balance: 0.42, soft: 0.12, floor: 0, page: 'paper' }, (o) => /* glsl */ `
Surface surfaceMain(SurfaceIn s, vec3 base) {
  float n = 0.62 * vnoise(s.p * ${f(o.density)}) + 0.38 * vnoise(s.p * ${f(o.density * 2.7)} + 9.1);
  float spots = smoothstep(${f(o.balance)}, ${f(o.balance + o.soft)}, n);
  Surface o;
  o.colour = mix(uSurfA, base, mix(${f(o.floor)}, 1.0, spots));
  o.rough = mix(0.92, 0.5, spots);
  o.height = spots * ${f(0.25 / o.density)};
  o.glow = 0.0;
  o.mask = 1.0 - spots;
  return o;
}`, (o, stage) => ({ uSurfA: colour(stage, o.page) }));

/** caustics({ speed 0.2, power 7, gain 26, light, strength 0.8, bloom 0.3 }): the moving net of light under water, with no texture. */
const caustics = make('caustics', { scale: 1.6, bump: 0, speed: 0.2, power: 7, gain: 26, light: null, strength: 0.8, bloom: 0.3 }, (o) => /* glsl */ `
Surface surfaceMain(SurfaceIn s, vec3 base) {
  vec3 p = vec3(s.q, uTime * ${f(o.speed)});
  mat3 m = mat3(-2.0, -1.0, 2.0, 3.0, -2.0, 1.0, 1.0, 2.0, 2.0);
  vec3 a = p * m * 0.5, b = a * m * 0.4, c = b * m * 0.3;
  float v = min(min(length(0.5 - fract(a)), length(0.5 - fract(b))), length(0.5 - fract(c)));
  vec2 fq = stageWidth(s.q);
  float fine = max(fq.x, fq.y);
  float light = pow(v, ${f(o.power)}) * ${f(o.gain)} * (1.0 - smoothstep(0.08, 0.3, fine));
  Surface o;
  o.colour = base * (0.8 + 0.3 * min(light, 1.0));
  o.rough = 0.3;
  o.height = 0.0;
  o.glow = min(light, 2.5);
  o.mask = min(light, 1.0);
  return o;
}`, (o, stage) => ({
  uSurfGlow: { value: colour(stage, o.light, ['paper', '#ffffff', 0.7]).value.clone().multiplyScalar(o.strength) },
  uSurfBloom: { value: o.bloom },
}));

/** windows({ cells [5, 8], lit 0.4, margin 0.18, seed 1, light, glass, bloom 0.5 }): lit and dark windows that settle to one flat tone far away. */
const windows = make('windows', { scale: 1, bump: 1, cells: [5, 8], lit: 0.4, margin: 0.18, seed: 1, light: null, glass: null, bloom: 0.5 }, (o) => /* glsl */ `
Surface surfaceMain(SurfaceIn s, vec3 base) {
  vec2 q = s.q * vec2(${f(o.cells[0])}, ${f(o.cells[1])});
  vec2 cell = floor(q), fr = fract(q);
  if (s.period > 0.0) cell.x = mod(cell.x, s.period * ${f(o.cells[0])});
  vec2 w = stageWidth(q);
  float rnd = hash12(cell + ${f(o.seed * 13)});
  float kind = hash12(cell + ${f(o.seed * 13 + 31)});
  float on = step(${f(1 - o.lit)}, rnd);
  vec2 mm = smoothstep(vec2(${f(o.margin)}) - w, vec2(${f(o.margin)}) + w, fr) * (1.0 - smoothstep(vec2(${f(1 - o.margin)}) - w, vec2(${f(1 - o.margin)}) + w, fr));
  float pane = mm.x * mm.y;
  float flick = on * (1.0 - 0.25 * step(0.86, kind) * (0.5 + 0.5 * sin(uTime * (1.0 + kind * 3.0) + rnd * 40.0)));
  // Far away the cells are smaller than a pixel: blend to the flat average instead of shimmering.
  float far = smoothstep(0.22, 0.6, max(w.x, w.y)) * 0.92;
  Surface o;
  vec3 near = mix(base, uSurfB, pane * (1.0 - on));
  o.colour = mix(near, mix(base, uSurfA, 0.22), far);
  o.rough = mix(mix(0.8, 0.12, pane), 0.6, far);
  o.height = -pane * 0.03 * (1.0 - far);
  o.glow = mix(pane * flick * (0.55 + 0.45 * kind), ${f(o.lit * 0.35)}, far);
  o.mask = pane * on;
  return o;
}`, (o, stage, base) => {
  const light = colour(stage, o.light, ['accent', '#fff1c4', 0.6]);
  return { uSurfA: light, uSurfB: o.glass != null ? colour(stage, o.glass) : shadeOfBase(base), uSurfGlow: light, uSurfBloom: { value: o.bloom } };
});

// ---- thin film, brushed metal ------------------------------------------------------

/** thinFilm({ thickness 1.5, uneven 0.9, strength 0.7 }): oil-on-water colour that turns with the angle of view, never one flat hue. */
const thinFilm = make('thinFilm', { scale: 1.3, bump: 0, thickness: 1.5, uneven: 0.9, strength: 0.7 }, (o) => /* glsl */ `
Surface surfaceMain(SurfaceIn s, vec3 base) {
  float thick = ${f(o.thickness)} + (sFbm3(s.p) - 0.5) * ${f(o.uneven)} + s.n.y * 0.6;
  vec3 film = 0.5 + 0.5 * cos(thick / vec3(1.0, 0.8, 0.6) * s.ndv * STAGE_TAU + uTime * 0.07);
  Surface o;
  film = mix(vec3(luma(film)), film, 0.75);
  o.colour = mix(base, base * 0.4 + film * 0.5, ${f(o.strength)});
  o.rough = 0.1;
  o.height = 0.0;
  o.glow = 0.0;
  o.mask = luma(film);
  return o;
}`);

/** brushed({ density 150, depth 1, lift 0.3, rough 0.38 }): fine streaks along one direction; highlights stretch across them. */
const brushed = make('brushed', { scale: 1, bump: 1, density: 150, depth: 1, lift: 0.3, rough: 0.38, mapping: 'cylinder' }, (o) => /* glsl */ `
Surface surfaceMain(SurfaceIn s, vec3 base) {
  vec2 q = s.q;
  float fine = sWrapNoise(vec2(q.x * 2.0, q.y * ${f(o.density)}), s.period * 2.0);
  float broad = sWrapNoise(vec2(q.x, q.y * ${f(o.density * 0.19)} + 7.3), s.period);
  float h = fine * 0.65 + broad * 0.35;
  // Lines finer than a pixel settle to their average.
  h = mix(0.5, h, 1.0 - smoothstep(0.35, 1.0, stageWidth(q.y) * ${f(o.density)}));
  Surface o;
  o.colour = mix(base, vec3(0.92), ${f(o.lift)}) * (0.88 + 0.24 * h);
  o.rough = clamp(${f(o.rough)} + 0.3 * (h - 0.5), 0.06, 1.0);
  o.height = h * ${f((0.1 / o.density) * o.depth)};
  o.glow = 0.0;
  o.mask = h;
  return o;
}`);

// ---- wood, paper, cloth -----------------------------------------------------------

/** wood({ rings 7, wobble 0.5, pores 1, dark }): growth rings round a leaning axis, long grain on the sides, pores. */
const wood = make('wood', { scale: 1, bump: 1, rings: 7, wobble: 0.5, pores: 1, dark: null }, (o) => /* glsl */ `
Surface surfaceMain(SurfaceIn s, vec3 base) {
  vec3 p = s.p;
  p.yz = rot2(0.21) * p.yz;
  p.xy = rot2(0.13) * p.xy;
  float warp = sFbm3(p * vec3(1.6, 0.35, 1.6));
  float r = length(p.xz + (warp - 0.5) * ${f(o.wobble)}) * ${f(o.rings)} + warp * 1.4;
  float fr = fract(r);
  float late = smoothstep(0.5, 0.93, fr) * (1.0 - smoothstep(0.93, 1.0, fr));
  late = mix(late, 0.3, smoothstep(0.4, 1.0, fwidth(r)));
  float pore = smoothstep(0.6, 0.9, vnoise(vec3(p.x * 46.0, p.y * 2.2, p.z * 46.0))) * ${f(o.pores)};
  Surface o;
  o.colour = mix(base, uSurfA, clamp(late * 0.75 + pore * 0.25, 0.0, 1.0)) * (0.92 + 0.16 * warp);
  o.rough = 0.48 + 0.25 * late;
  o.height = -(late * 0.6 + pore * 0.5) * 0.012;
  o.glow = 0.0;
  o.mask = late;
  return o;
}`, (o, stage, base) => ({ uSurfA: o.dark != null ? colour(stage, o.dark) : shadeOfBase(base, 0.85) }));

/** paper({ fibre 1, tooth 1, flecks 0.4, fleck }): fibres lying three ways, a fine tooth, a few dark flecks. */
const paper = make('paper', { scale: 1, bump: 1, fibre: 1, tooth: 1, flecks: 0.4, fleck: null }, (o) => /* glsl */ `
Surface surfaceMain(SurfaceIn s, vec3 base) {
  vec3 p = s.p;
  float fib = vnoise(vec3(p.x * 7.0 + p.z * 3.0, p.y * 95.0, p.z * 7.0))
            + vnoise(vec3(p.x * 80.0 + p.y * 38.0, p.y * 6.0 - p.x * 3.0, p.z * 9.0) + 13.7)
            + vnoise(vec3(p.z * 88.0 - p.y * 30.0, p.x * 8.0, p.y * 7.0 + p.z * 3.0) + 29.1);
  fib /= 3.0;
  float tooth = vnoise(p * 64.0);
  float fleck = smoothstep(0.84, 0.92, vnoise(p * 70.0 + 41.0)) * smoothstep(0.42, 0.62, vnoise(p * 7.0 + 3.0)) * ${f(o.flecks)};
  Surface o;
  o.colour = mix(base * (1.0 + ${f(o.fibre * 0.16)} * (fib * 2.0 - 1.0)), uSurfA, clamp(fleck, 0.0, 1.0) * 0.7);
  o.rough = 0.9 + 0.1 * tooth;
  o.height = (fib * 0.6 + tooth * 0.4) * ${f(0.006 * o.tooth)};
  o.glow = 0.0;
  o.mask = fleck;
  return o;
}`, (o, stage, base) => ({ uSurfA: o.fleck != null ? colour(stage, o.fleck) : shadeOfBase(base) }));

/** weave({ threads 26, depth 1, weft }): a plain weave, over and under, each thread with its own tone; one tone far away. */
const weave = make('weave', { scale: 1, bump: 1, threads: 26, depth: 1, weft: null, mapping: 'cylinder' }, (o) => /* glsl */ `
Surface surfaceMain(SurfaceIn s, vec3 base) {
  vec2 q = s.q * ${f(o.threads)};
  vec2 cell = floor(q), fr = fract(q);
  vec2 w = stageWidth(q);
  float over = mod(cell.x + cell.y, 2.0);
  float up = sin(fr.x * STAGE_PI), across = sin(fr.y * STAGE_PI);
  float h = mix(across * (0.5 + 0.5 * up), up * (0.5 + 0.5 * across), over);
  float thread = hash12(over > 0.5 ? vec2(cell.x, 3.0) : vec2(7.0, cell.y));
  float far = smoothstep(0.3, 0.75, max(w.x, w.y));
  vec3 c = mix(uSurfA, base, over) * (0.6 + 0.48 * h) * (0.92 + 0.16 * thread);
  Surface o;
  o.colour = mix(c, mix(base, uSurfA, 0.5) * 0.86, far);
  o.rough = 0.95;
  o.height = mix(h, 0.6, far) * ${f((0.3 / o.threads) * o.depth)};
  o.glow = 0.0;
  o.mask = over;
  return o;
}`, (o, stage, base) => ({ uSurfA: o.weft != null ? colour(stage, o.weft) : shadeOfBase(base, 0.45) }));

// ---- concrete, marble, water -------------------------------------------------------

/** concrete({ pits 1, boards 0.9, stain }): cloudy grey with fine grit, pits and faint board lines. */
const concrete = make('concrete', { scale: 1, bump: 1, pits: 1, boards: 0.9, stain: null }, (o) => /* glsl */ `
Surface surfaceMain(SurfaceIn s, vec3 base) {
  vec3 p = s.p;
  float blotch = sFbm3(p * 1.1);
  float fine = vnoise(p * 34.0);
  float pit = smoothstep(0.74, 0.86, vnoise(p * 15.0 + 4.0)) * smoothstep(0.35, 0.6, vnoise(p * 5.0 + 9.0)) * ${f(o.pits)};
  float board = (1.0 - smoothstep(0.0, 0.02, abs(fract(p.y * ${f(o.boards)}) - 0.5))) * step(0.001, ${f(o.boards)});
  Surface o;
  o.colour = mix(base * (0.72 + 0.48 * blotch) * (0.94 + 0.12 * fine), uSurfA, clamp(pit * 0.6 + board * 0.25, 0.0, 1.0));
  o.rough = 0.82 + 0.15 * fine;
  o.height = (fine * 0.25 + blotch * 0.5 - pit * 1.6 - board * 0.8) * 0.012;
  o.glow = 0.0;
  o.mask = pit;
  return o;
}`, (o, stage, base) => ({ uSurfA: o.stain != null ? colour(stage, o.stain) : shadeOfBase(base) }));

/** marble({ veins 1, vein, seam, polish 0.06 }): a cloudy body, dark veins that wander, thin seams of a second colour; veins reflect sharply. */
const marble = make('marble', { scale: 1, bump: 0.5, veins: 1, vein: null, seam: 'accent', polish: 0.06 }, (o) => /* glsl */ `
Surface surfaceMain(SurfaceIn s, vec3 base) {
  vec3 p = s.p;
  float warp = sFbm3(p * 0.8 + 2.1);
  float warp2 = sFbm3(p * 2.3 + 7.7);
  float a = abs(sin((p.x * 0.9 + p.y * 1.7 + p.z * 0.6 + warp * 4.2) * STAGE_PI));
  float b = abs(sin((p.x * 2.1 - p.y * 1.1 + p.z * 1.9 + warp2 * 2.6 + 0.37) * STAGE_PI));
  float vein = clamp((pow(1.0 - a, 9.0) * 0.9 + pow(1.0 - b, 16.0) * 0.5 * smoothstep(0.35, 0.7, warp)) * ${f(o.veins)}, 0.0, 1.0);
  float seam = pow(1.0 - b, 34.0) * smoothstep(0.5, 0.75, warp2);
  Surface o;
  o.colour = mix(mix(base * (0.82 + 0.3 * warp), uSurfA, vein * 0.9), uSurfB, seam);
  o.rough = mix(0.22, ${f(o.polish)}, max(vein, seam));
  o.height = -vein * 0.004;
  o.glow = 0.0;
  o.mask = seam;
  return o;
}`, (o, stage, base) => ({ uSurfA: o.vein != null ? colour(stage, o.vein) : shadeOfBase(base, 0.9), uSurfB: colour(stage, o.seam) }));

/** water({ waves 3, speed 0.6, chop 1, deep, glint 0.5 }): rounded swells that cross each other; half the waves on phones. */
const water = make('water', { scale: 1, bump: 1, waves: 3, speed: 0.6, chop: 1, deep: null, glint: 0.5 }, (o) => /* glsl */ `
Surface surfaceMain(SurfaceIn s, vec3 base) {
  float t = uTime * ${f(o.speed)};
  // The swells bend each other, so no crest is a straight line.
  vec2 q = s.q + 0.22 * vec2(sin(s.q.y * 1.7 + t * 0.6), cos(s.q.x * 1.3 - t * 0.5));
  float h = 0.0, amp = 0.5, total = 0.0, freq = ${f(o.waves)};
  float count = uPhone > 0.5 ? 3.0 : 6.0;
  vec2 dir = vec2(1.0, 0.0);
  for (int i = 0; i < 6; i++) {
    if (float(i) >= count) break;
    dir = rot2(1.9 + float(i) * 0.83) * dir;
    h += amp * exp(sin(dot(dir, q) * freq + t * (1.0 + float(i) * 0.31) + float(i) * 1.7) - 1.0);
    total += amp; amp *= 0.72; freq *= 1.47;
  }
  h /= total;
  Surface o;
  o.colour = mix(uSurfA, base, smoothstep(0.25, 0.8, h));
  o.rough = 0.04;
  o.height = h * ${f(0.11 * o.chop)};
  o.glow = pow(h, 6.0) * ${f(o.glint)};
  o.mask = h;
  return o;
}`, (o, stage, base) => ({
  uSurfA: o.deep != null ? colour(stage, o.deep) : shadeOfBase(base),
  uSurfGlow: colour(stage, ['paper', '#ffffff', 0.6]), uSurfBloom: { value: 0.3 },
}));

/** Every surface, by name. Call one with options: `surfaces.tiles({ gap: 0.05 })`. */
export const surfaces = { tiles, bricks, contour, speckle, caustics, windows, thinFilm, brushed, wood, paper, weave, concrete, marble, water };

/** A `surface` option as a surface: a name, or what one of the functions above returns. */
export function surfaceOf(spec) {
  if (!spec) return null;
  if (spec.surface) return spec;
  if (typeof spec === 'string' && surfaces[spec]) return surfaces[spec]();
  throw new Error(`Stage materials: no surface is called "${spec}". Surfaces: ${Object.keys(surfaces).join(', ')}.`);
}
hooks.surfaceOf = surfaceOf;
