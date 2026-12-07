// Environments for reflections, per material, with no file.
//
//   envStudio(options)   floor colour to sky colour by height, a narrow bright band at the
//                        horizon (Gaussian centred at 0.52) and one soft box light
//   envRamp(options)     ground, horizon, sky
//   paintEnv(recipe)     a small painted room (strip lights, one soft box, dots, soft top
//                        light, window, horizon), 64 to 256 px tall, blurred level by level
//                        at start so roughness is one read at a lower level
// Each returns an environment a material takes in its `env` option. Colours come from the palette.

import {
  DataTexture, DataUtils, RGBAFormat, HalfFloatType, UnsignedByteType, LinearFilter, LinearMipmapLinearFilter,
  RepeatWrapping, ClampToEdgeWrapping, Vector2, Vector3, Vector4, Color,
} from '../lib/three.module.min.js';
import { colour, resolve, shared, unit3 } from './shared.js';
import { linear } from './sphere.js';

/**
 * Environment recipes (same names and fields as the Node tool's `sp env`).
 * bg / floor: the dark of the room. glow: soft light from above. lights: boxes at (turn, lift)
 * degrees, each { turn, lift, wide, tall, power, soft, colour }. dots: { count, size, power }.
 * band: { at, width, power } a bright horizon line. turn 0 is the middle of the picture.
 */
export const ENVS = {
  strips: { about: 'dark room with long strip lights: hard reflections for polished metal and black gloss',
    bg: '#07080a', floor: '#030303', glow: 0.04,
    lights: [{ turn: -55, lift: 20, wide: 9, tall: 90, power: 14, soft: 2 }, { turn: 35, lift: 15, wide: 5, tall: 70, power: 9, soft: 1.5 }, { turn: 130, lift: 25, wide: 14, tall: 80, power: 6, soft: 3 }, { turn: -150, lift: 10, wide: 4, tall: 60, power: 5, soft: 1.5 }, { turn: 0, lift: 78, wide: 70, tall: 7, power: 8, soft: 2 }] },
  softbox: { about: 'one broad soft light, upper left: leather, cloth, skin, matte things',
    bg: '#1b1c1f', floor: '#0e0e10', glow: 0.25, lights: [{ turn: -40, lift: 42, wide: 60, tall: 44, power: 5, soft: 16 }, { turn: 120, lift: 5, wide: 80, tall: 50, power: 0.35, soft: 30 }] },
  dots: { about: 'a field of small lights: sparkle for stones, glass and sequins',
    bg: '#0a0a0d', floor: '#050506', glow: 0.08, dots: { count: 90, size: 2.6, power: 22 }, lights: [{ turn: -30, lift: 60, wide: 40, tall: 20, power: 1.6, soft: 14 }] },
  top: { about: 'soft light from straight above fading to a dark floor: calm product light',
    bg: '#26272b', floor: '#08080a', glow: 1.6, glowTight: 2.2, lights: [{ turn: 0, lift: 88, wide: 360, tall: 26, power: 3.2, soft: 18 }] },
  window: { about: 'a four-pane window to the left and its bounce on the floor: rooms, ceramics, glass',
    bg: '#17181b', floor: '#1c1a17', glow: 0.12,
    lights: [{ turn: -62, lift: 38, wide: 15, tall: 17, power: 9, soft: 1.2 }, { turn: -29, lift: 38, wide: 15, tall: 17, power: 9, soft: 1.2 }, { turn: -62, lift: 13, wide: 15, tall: 11, power: 8, soft: 1.2 }, { turn: -29, lift: 13, wide: 15, tall: 11, power: 8, soft: 1.2 }, { turn: -40, lift: -40, wide: 60, tall: 24, power: 0.6, soft: 18 }] },
  horizon: { about: 'floor, sky and a thin bright band between them, all from the palette: sheen with no real lamps',
    bg: 'paper', floor: 'ink', glow: 0, band: { at: 2, width: 3.5, power: 3 }, split: true, lights: [] },
};

const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
const smooth = (a, b, x) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };
function hash3(x, y, z) {
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(z, 2147483647);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

/**
 * Paint an environment into linear floats, rows from the floor up.
 * options: { size 128 (height in px, 64 to 256), light, bg, paper, ink, accent }.
 */
export function paintEnvPixels(recipe, options = {}) {
  const R = typeof recipe === 'string' ? ENVS[recipe] : recipe && recipe.like ? { ...ENVS[recipe.like], ...recipe } : recipe;
  if (!R) throw new Error(`Stage materials: no environment recipe is called "${recipe}". Named recipes: ${Object.keys(ENVS).join(', ')}.`);
  const H = Math.min(256, Math.max(64, Math.round((options.size || 128) / 2) * 2)), W = H * 2, rad = Math.PI / 180;
  const pal = {
    paper: linear(options.paper || R.paper || '#ece6d8'), ink: linear(options.ink || R.ink || '#0b0c0e'),
    accent: linear(options.accent || R.accent || '#d9a441'), light: linear(options.light || R.light || '#fff6ea'),
    white: [1, 1, 1], black: [0, 0, 0],
  };
  const col = (spec, fb) => (spec == null ? fb : Array.isArray(spec) && typeof spec[0] !== 'number'
    ? (() => { const a = col(spec[0]), b = col(spec[1]); return a.map((v, i) => v + (b[i] - v) * spec[2]); })()
    : pal[spec] || linear(spec));
  const bg = options.bg ? linear(options.bg) : col(R.bg == null ? '#0b0c0e' : R.bg);
  const floor = options.bg && !R.split ? bg.map((v) => v * 0.5) : col(R.floor, bg);
  const lights = (R.lights || []).map((l) => ({
    turn: l.turn || 0, lift: l.lift == null ? 30 : l.lift, wide: l.wide == null ? 20 : l.wide, tall: l.tall == null ? 20 : l.tall,
    power: l.power == null ? 4 : l.power, soft: Math.max(0.3, l.soft == null ? 3 : l.soft), colour: col(l.colour, pal.light),
  }));
  const dots = [];
  if (R.dots) {
    const D = { count: R.dots.count || 60, size: R.dots.size || 3, power: R.dots.power || 15 };
    for (let i = 0; i < D.count; i++) {       // spread over the upper two thirds of the sphere, then nudged
      const y = 1 - ((i + 0.5) / D.count) * 1.5, r = Math.sqrt(Math.max(0, 1 - y * y)), a = i * 2.399963 + hash3(i, 7, 1) * 0.5;
      const size = D.size * (0.6 + hash3(i, 3, 2) * 0.9);
      dots.push({ x: Math.cos(a) * r, y, z: Math.sin(a) * r, size, power: D.power * (0.4 + hash3(i, 5, 4) * 0.9), near: Math.cos(Math.min(size * 3, 89) * rad) });
    }
  }
  const glow = R.glow || 0, tight = R.glowTight || 1.2, band = R.band || null, split = !!R.split, L = pal.light;
  const data = new Float32Array(W * H * 3), S = 2;
  let peak = 0;
  for (let py = 0; py < H; py++) {
    for (let px = 0; px < W; px++) {
      let r = 0, g = 0, b = 0;
      for (let sy = 0; sy < S; sy++) {
        for (let sx = 0; sx < S; sx++) {
          const turn = ((px + (sx + 0.5) / S) / W - 0.5) * 360, lift = ((py + (sy + 0.5) / S) / H - 0.5) * 180;
          const cl = Math.cos(lift * rad), up = Math.sin(lift * rad);
          const k = split ? smooth(-6, 6, lift) : smooth(-25, 20, lift);
          let cr = floor[0] + (bg[0] - floor[0]) * k, cg = floor[1] + (bg[1] - floor[1]) * k, cb = floor[2] + (bg[2] - floor[2]) * k;
          let add = 0;
          if (glow) add += glow * Math.pow(Math.max(0, up), tight) * 0.5;
          if (band) { const e = (lift - band.at) / band.width; add += band.power * Math.exp(-e * e); }
          cr += L[0] * add; cg += L[1] * add; cb += L[2] * add;
          for (const l of lights) {
            let dt = Math.abs(turn - l.turn); if (dt > 180) dt = 360 - dt;
            dt *= l.wide >= 360 ? 0 : Math.max(cl, 0.05);
            const q = (1 - smooth(l.wide / 2 - l.soft, l.wide / 2 + l.soft, dt)) * (1 - smooth(l.tall / 2 - l.soft, l.tall / 2 + l.soft, Math.abs(lift - l.lift))) * l.power;
            if (q > 0) { cr += l.colour[0] * q; cg += l.colour[1] * q; cb += l.colour[2] * q; }
          }
          if (dots.length) {
            const dx = Math.sin(turn * rad) * cl, dz = -Math.cos(turn * rad) * cl;
            for (const d of dots) {
              const c = dx * d.x + up * d.y + dz * d.z;
              if (c < d.near) continue;
              const ang = Math.acos(Math.min(1, c)) / rad / d.size, q = d.power * Math.exp(-ang * ang * 2);
              cr += L[0] * q; cg += L[1] * q; cb += L[2] * q;
            }
          }
          r += cr; g += cg; b += cb;
        }
      }
      const o = (py * W + px) * 3;
      data[o] = r / (S * S); data[o + 1] = g / (S * S); data[o + 2] = b / (S * S);
      peak = Math.max(peak, data[o], data[o + 1], data[o + 2]);
    }
  }
  return { width: W, height: H, data, peak };
}

// One level down: halve, then a short blur (wrapping sideways), so each level is a rougher mirror.
function nextLevel(src, w, h) {
  const W = Math.max(w >> 1, 1), H = Math.max(h >> 1, 1), half = new Float32Array(W * H * 3);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      for (let c = 0; c < 3; c++) {
        let s = 0;
        for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) s += src[(Math.min(y * 2 + j, h - 1) * w + Math.min(x * 2 + i, w - 1)) * 3 + c];
        half[(y * W + x) * 3 + c] = s * 0.25;
      }
    }
  }
  const out = new Float32Array(W * H * 3);
  for (let y = 0; y < H; y++) {
    const y0 = Math.max(y - 1, 0), y1 = Math.min(y + 1, H - 1);
    for (let x = 0; x < W; x++) {
      const x0 = (x + W - 1) % W, x1 = (x + 1) % W;
      for (let c = 0; c < 3; c++) {
        const at = (yy, xx) => half[(yy * W + xx) * 3 + c];
        out[(y * W + x) * 3 + c] = (at(y, x) * 4 + (at(y, x0) + at(y, x1) + at(y0, x) + at(y1, x)) * 2 + at(y0, x0) + at(y0, x1) + at(y1, x0) + at(y1, x1)) / 16;
      }
    }
  }
  return { data: out, width: W, height: H };
}

function envTexture(painted, hdr) {
  const levels = [{ data: painted.data, width: painted.width, height: painted.height }];
  while (levels[levels.length - 1].width > 1 || levels[levels.length - 1].height > 1) {
    const l = levels[levels.length - 1];
    levels.push(nextLevel(l.data, l.width, l.height));
  }
  const pack = (l) => {
    const n = l.width * l.height;
    if (hdr) {
      const d = new Uint16Array(n * 4);
      for (let i = 0; i < n; i++) {
        d[i * 4] = DataUtils.toHalfFloat(Math.min(l.data[i * 3], 60000));
        d[i * 4 + 1] = DataUtils.toHalfFloat(Math.min(l.data[i * 3 + 1], 60000));
        d[i * 4 + 2] = DataUtils.toHalfFloat(Math.min(l.data[i * 3 + 2], 60000));
        d[i * 4 + 3] = DataUtils.toHalfFloat(1);
      }
      return { data: d, width: l.width, height: l.height };
    }
    const d = new Uint8Array(n * 4);          // no half floats: lamps stop at white
    for (let i = 0; i < n; i++) {
      for (let c = 0; c < 3; c++) d[i * 4 + c] = Math.round(clamp01(l.data[i * 3 + c]) * 255);
      d[i * 4 + 3] = 255;
    }
    return { data: d, width: l.width, height: l.height };
  };
  const mips = levels.map(pack);
  const t = new DataTexture(mips[0].data, mips[0].width, mips[0].height, RGBAFormat, hdr ? HalfFloatType : UnsignedByteType);
  t.mipmaps = mips;
  t.generateMipmaps = false;
  t.minFilter = LinearMipmapLinearFilter;
  t.magFilter = LinearFilter;
  t.wrapS = RepeatWrapping;
  t.wrapT = ClampToEdgeWrapping;
  t.needsUpdate = true;
  t.envLevels = mips.length;
  return t;
}

const TURN = /* glsl */ `
uniform float uEnvTurn;
uniform float uEnvGain;
vec3 envTurned(vec3 d) { float c = cos(uEnvTurn), s = sin(uEnvTurn); return vec3(d.x * c - d.z * s, d.y, d.x * s + d.z * c); }
`;

const common = (o) => ({ uEnvTurn: { value: ((o.turn == null ? 0 : o.turn) * Math.PI) / 180 }, uEnvGain: { value: o.intensity == null ? 1 : o.intensity } });

/**
 * envStudio(stage?, { floor, sky, band, bandAt 0.52, bandWidth 0.045, bandStrength 1.6, box, boxFrom, boxSize, boxStrength 2.2, turn 0, intensity 1 })
 * Floor colour to sky colour by the height of the direction, a narrow bright band at the horizon and one
 * soft box light upper left. Defaults: floor = shade of ink mixed with paper, sky = paper, band and box = warm white.
 */
export function envStudio(a, b) {
  const [stage, o] = resolve(a, b);
  const box = o.boxSize || [0.42, 0.3];
  return {
    env: true, name: 'studio',
    glsl: TURN + /* glsl */ `
uniform vec3 uEnvFloor;
uniform vec3 uEnvSky;
uniform vec3 uEnvBand;
uniform vec3 uEnvBox;
uniform vec4 uEnvShape;
uniform vec3 uEnvBoxFrom;
uniform vec2 uEnvBoxSize;
vec3 envMain(vec3 dir, float rough) {
  vec3 d = envTurned(dir);
  float h = d.y * 0.5 + 0.5;
  float soft = 0.03 + rough * 0.45;
  vec3 c = mix(uEnvFloor, uEnvSky, smoothstep(0.5 - soft, 0.5 + soft, h));
  c *= 1.0 - 0.35 * smoothstep(0.62, 1.0, h);                    // the ceiling is dimmer than the walls
  float width = uEnvShape.z + rough * 0.22;
  float e = (h - uEnvShape.y) / width;
  c += uEnvBand * exp(-e * e) * uEnvShape.x * (uEnvShape.z / width);
  vec3 f = uEnvBoxFrom;
  vec3 t1 = normalize(cross(vec3(0.0, 1.0, 0.0), f)), t2 = cross(f, t1);
  float along = dot(d, f);
  vec2 q = vec2(dot(d, t1), dot(d, t2)) / max(along, 1e-3);
  float blur = 0.025 + rough * 0.7;
  float lamp = (1.0 - smoothstep(uEnvBoxSize.x - blur, uEnvBoxSize.x + blur, abs(q.x))) * (1.0 - smoothstep(uEnvBoxSize.y - blur, uEnvBoxSize.y + blur, abs(q.y)));
  c += uEnvBox * lamp * step(0.0, along) * uEnvShape.w / (1.0 + rough * rough * 10.0);
  return c * uEnvGain;
}`,
    uniforms: {
      ...common(o),
      uEnvFloor: colour(stage, o.floor, ['ink', 'paper', 0.12]),
      uEnvSky: colour(stage, o.sky, ['paper', 'ink', 0.25]),
      uEnvBand: colour(stage, o.band, ['paper', '#ffffff', 0.6]),
      uEnvBox: colour(stage, o.box, ['paper', '#ffffff', 0.7]),
      uEnvShape: { value: new Vector4(o.bandStrength == null ? 1.6 : o.bandStrength, o.bandAt == null ? 0.52 : o.bandAt, o.bandWidth == null ? 0.045 : o.bandWidth, o.boxStrength == null ? 2.2 : o.boxStrength) },
      uEnvBoxFrom: { value: unit3(o.boxFrom, [-0.5, 0.62, 0.6]) },
      uEnvBoxSize: { value: new Vector2(box[0], box[1]) },
    },
    release: null,
  };
}

/** envRamp(stage?, { ground, horizon, sky, turn, intensity }): three stops by height. Defaults: ink-shade, paper, fog-tinted paper. */
export function envRamp(a, b) {
  const [stage, o] = resolve(a, b);
  return {
    env: true, name: 'ramp',
    glsl: TURN + /* glsl */ `
uniform vec3 uEnvGround;
uniform vec3 uEnvHorizon;
uniform vec3 uEnvSky;
vec3 envMain(vec3 dir, float rough) {
  float y = dir.y;
  float soft = 0.08 + rough * 0.6;
  vec3 c = mix(uEnvGround, uEnvHorizon, smoothstep(-0.6 - soft, 0.02 + soft * 0.3, y));
  c = mix(c, uEnvSky, smoothstep(0.02 - soft * 0.3, 0.75 + soft, y));
  return c * uEnvGain;
}`,
    uniforms: {
      ...common(o),
      uEnvGround: colour(stage, o.ground, ['ink', 'paper', 0.2]),
      uEnvHorizon: colour(stage, o.horizon, ['paper', '#ffffff', 0.35]),
      uEnvSky: colour(stage, o.sky, ['paper', 'fog', 0.5]),
    },
    release: null,
  };
}

const PAINTED = TURN + /* glsl */ `
uniform sampler2D uEnvMap;
uniform float uEnvLevels;
vec3 envMain(vec3 dir, float rough) {
  vec3 d = envTurned(dir);
  vec2 uv = vec2(atan(d.x, -d.z) / STAGE_TAU + 0.5, asin(clamp(d.y, -1.0, 1.0)) / STAGE_PI + 0.5);
  return textureLod(uEnvMap, uv, rough * uEnvLevels).rgb * uEnvGain;
}`;

/**
 * paintEnv(stage?, recipe, { size 128, light, bg, paper, ink, accent, turn 180, intensity 1 })
 * recipe: 'strips' | 'softbox' | 'dots' | 'top' | 'window' | 'horizon' | a recipe object | a Texture
 * (an equirectangular picture, for example one the Node tool wrote).
 * `turn` 180 puts the middle of the picture behind the camera, where front faces reflect it.
 */
export function paintEnv(a, b, c) {
  let stage, recipe, o;
  if (a && a.signals && a.chapters) { stage = a; recipe = b; o = c || {}; }
  else { [stage] = resolve(null, null); recipe = a; o = b || {}; }
  const turned = { ...o, turn: o.turn == null ? 180 : o.turn };
  if (recipe && recipe.isTexture) {
    const levels = recipe.envLevels || Math.max(Math.log2((recipe.image && recipe.image.height) || 64) - 1, 1);
    return { env: true, name: 'picture', glsl: PAINTED, uniforms: { ...common(turned), uEnvMap: { value: recipe }, uEnvLevels: { value: levels } }, release: null };
  }
  const pal = stage.signals.palette;
  const options = { size: o.size || (stage.quality.tier <= 1 ? 64 : 128), light: o.light, bg: o.bg, paper: o.paper || pal.paper, ink: o.ink || pal.ink, accent: o.accent || pal.accent };
  const entry = shared('env:' + JSON.stringify([recipe, options, stage.quality.hdr]), () => envTexture(paintEnvPixels(recipe, options), stage.quality.hdr !== false));
  return {
    env: true, name: typeof recipe === 'string' ? recipe : 'custom', glsl: PAINTED,
    uniforms: { ...common(turned), uEnvMap: { value: entry.texture }, uEnvLevels: { value: Math.max(entry.texture.envLevels - 3, 1) } },
    release: entry, texture: entry.texture,
  };
}

/** Turn an `env` option into an environment: nothing or 'studio' | 'ramp' | a painted recipe name | what the functions above return. */
export function envOf(stage, spec) {
  if (spec && spec.env) return spec;
  if (spec == null || spec === 'studio') return envStudio(stage, {});
  if (spec === 'ramp') return envRamp(stage, {});
  return paintEnv(stage, spec, {});
}
