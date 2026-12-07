// The edge kit: how a join is given the site's own material.
//
// Every join in the library takes the same `edge` option. It decides what the
// moving front is made of: which grain roughens it, how coarse that grain is,
// how wide the band around the front is, and what colour the rim burns in.
// One site picks one join and one edge and reuses them at every boundary, so
// the cut reads as that site's substance (ice, paper, smoke, ink) and not as a
// stock effect.
//
//   edge: 'ice'                       a named material, or
//   edge: {
//     material: 'noise',              'noise' | 'ice' | 'paper' | 'smoke' | 'ink' | 'smooth' | 'straight'
//     scale,                          size of the grain (larger = finer); each join has its own default
//     amount,                         how far the grain pushes the front, in screen heights
//     width,                          width of the band around the front (soft joins: the softness)
//     texture,                        a grey picture used in place of the built-in grain:
//                                     a THREE.Texture, canvas, image, video, or (ctx, size) => void
//     rim,                            rim brightness, 2 to 10
//     rimColour,                      'accent' | 'paper' | 'ink' | 'fog' | 'shade', a CSS colour or a THREE.Color
//     rimTint,                        0 = the picture's own colour, 1 = the rim colour
//     rimWidth,                       hairline half-width in screen heights (0.003)
//   }
//
// In a join's GLSL (after JOIN_EDGE):
//   float edgeGrain(vec2 at)          the material at a point, about -0.5..0.5. Add
//                                     `edgeGrain(at) * 2.0 * uEdgeAmount` to the distance to the front.
//   void edgeRim(e, aa, p, colour, glow)   adds the rim to both outputs
//   vec3 edgeRimColour(under)         the rim colour over a picture colour, already times its gain
//   uniforms uEdgeScale uEdgeAmount uEdgeWidth uRimGain uRimTint uRimWidth uRimColour

import {
  Color, Texture, CanvasTexture, DataTexture, RedFormat, RGBAFormat, HalfFloatType, UnsignedByteType, LinearFilter,
  RepeatWrapping, ClampToEdgeWrapping, NoColorSpace, DataUtils,
} from '../lib/three.module.min.js';
import { sceneColor } from '../core/signals.js';

export const JOIN_EDGE = /* glsl */ `
#ifndef STAGE_JOIN_EDGE
#define STAGE_JOIN_EDGE
uniform vec4 uEdgeMask;        // weights of the noise tile's channels: smooth, fbm, white, cell edges
uniform float uEdgeScale;
uniform float uEdgeAmount;
uniform float uEdgeWidth;
uniform sampler2D uEdgeTex;
uniform float uEdgeUseTex;
uniform float uRimGain;
uniform float uRimTint;
uniform float uRimWidth;
uniform vec3 uRimColour;
// The site's material at a point, about -0.5..0.5. at: aspect-corrected screen units.
float edgeGrain(vec2 at) {
  vec2 q = at * uEdgeScale;
  float weight = uEdgeMask.x + uEdgeMask.y + uEdgeMask.z + uEdgeMask.w;
  float v = 0.5;
  if (uEdgeUseTex > 0.5) v = texture(uEdgeTex, q).r;
  else if (weight > 0.0) v = dot(tnoise(q), uEdgeMask) / weight;
  return v - 0.5;
}
// A hairline on the front and a soft band around it. e: signed distance to the front, aa: one pixel of e.
float edgeRimShape(float e, float aa) {
  return joinRim(e, uRimWidth + aa) + joinRim(e, uRimWidth * 12.0 + aa) * 0.22;
}
// Full strength over a dark picture, half over a bright one, so a light room is not flooded.
vec3 edgeRimColour(vec3 under) {
  return mix(max(under, vec3(0.04)), uRimColour, uRimTint) * uRimGain * (1.0 - 0.5 * clamp(luma(under), 0.0, 1.0));
}
void edgeRim(float e, float aa, float p, inout vec3 colour, inout vec3 glow) {
  float live = min(joinEnvelope(p) * 8.0, 1.0);
  vec3 rim = edgeRimColour(colour) * edgeRimShape(e, aa) * live;
  colour += rim * 0.6;
  glow += rim;
}
#endif
`;

/**
 * Named materials. `mask` weights the four channels of the engine's noise tile
 * (smooth, fbm, white, cell edges). The other numbers multiply the join's own
 * defaults, so 'ice' is sharper and 'smoke' is softer on every join.
 */
export const EDGE_MATERIALS = {
  noise: { mask: [0, 1, 0, 0], scale: 1, amount: 1, width: 1 },                    // fbm: a torn, drifting edge
  ice: { mask: [0, 0.35, 0, 0.65], scale: 0.65, amount: 1.2, width: 0.55 },        // cell edges: shards and cracks
  paper: { mask: [0.2, 0.55, 0.25, 0], scale: 1.3, amount: 0.9, width: 0.6 },      // fbm with white fibres
  smoke: { mask: [0.7, 0.3, 0, 0], scale: 0.42, amount: 1.3, width: 2.2 },         // broad and soft
  ink: { mask: [0.3, 0.5, 0, 0.2], scale: 0.8, amount: 1.1, width: 1 },            // blots with a few veins
  smooth: { mask: [1, 0, 0, 0], scale: 0.55, amount: 0.8, width: 1 },              // a few broad waves
  straight: { mask: [0, 0, 0, 0], scale: 1, amount: 0, width: 1 },
};

const PALETTE = { accent: 'uAccent', paper: 'uPaper', ink: 'uInk', fog: 'uFog', shade: 'uShade' };

let grey = null;
function greyPixel() {
  if (!grey) {
    grey = new DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1, RGBAFormat, UnsignedByteType);
    grey.colorSpace = NoColorSpace;
    grey.needsUpdate = true;
  }
  return grey;
}

const isDrawable = (s) => (typeof HTMLCanvasElement !== 'undefined' && s instanceof HTMLCanvasElement)
  || (typeof OffscreenCanvas !== 'undefined' && s instanceof OffscreenCanvas)
  || (typeof HTMLImageElement !== 'undefined' && s instanceof HTMLImageElement)
  || (typeof ImageBitmap !== 'undefined' && s instanceof ImageBitmap)
  || (typeof HTMLVideoElement !== 'undefined' && s instanceof HTMLVideoElement);

/**
 * Turn anything picture-like into a texture a join can read.
 *   source: THREE.Texture | canvas | image | video | ImageBitmap | (ctx, size) => void
 *   options: { repeat: true, size: 512, values: false }
 * A function is a painter: it draws on a square 2D canvas. With { values: true }
 * it is read as (u, v) => 0..1 instead and sampled into a half-float texture.
 * Returns { texture, owned }: `owned` textures are disposed by the join's dispose().
 */
export function toTexture(source, options = {}) {
  const repeat = options.repeat !== false;
  const finish = (t) => {
    t.wrapS = t.wrapT = repeat ? RepeatWrapping : ClampToEdgeWrapping;
    t.minFilter = t.magFilter = LinearFilter;
    t.generateMipmaps = false;
    t.colorSpace = NoColorSpace;
    t.needsUpdate = true;
    return t;
  };
  if (!source) return { texture: greyPixel(), owned: false };
  if (source.isTexture) return { texture: source, owned: false };
  if (isDrawable(source)) {
    const canvasLike = !(typeof HTMLImageElement !== 'undefined' && source instanceof HTMLImageElement) && !(typeof HTMLVideoElement !== 'undefined' && source instanceof HTMLVideoElement);
    const t = finish(canvasLike ? new CanvasTexture(source) : new Texture(source));
    if (!canvasLike && source instanceof HTMLImageElement && !source.complete) {
      t.needsUpdate = false;
      source.addEventListener('load', () => { t.needsUpdate = true; }, { once: true });
    }
    return { texture: t, owned: true };
  }
  if (typeof source === 'function') {
    if (options.values) return { texture: valueTexture(source, options.size || 256, repeat), owned: true };
    const size = options.size || 512;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    source(canvas.getContext('2d'), size);
    return { texture: finish(new CanvasTexture(canvas)), owned: true };
  }
  throw new Error('Stage join: a texture option must be a THREE.Texture, a canvas, an image, a video or a function');
}

/** A smooth one-channel texture from fn(u, v) => 0..1, v measured from the bottom. Half float, so slow ramps do not band. */
export function valueTexture(fn, size = 256, repeat = false) {
  const data = new Uint16Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const v = fn((x + 0.5) / size, (y + 0.5) / size);
      data[y * size + x] = DataUtils.toHalfFloat(Math.min(Math.max(v, 0), 1));
    }
  }
  const t = new DataTexture(data, size, size, RedFormat, HalfFloatType);
  t.wrapS = t.wrapT = repeat ? RepeatWrapping : ClampToEdgeWrapping;
  t.minFilter = t.magFilter = LinearFilter;
  t.colorSpace = NoColorSpace;
  t.needsUpdate = true;
  return t;
}

const pick = (value, fallback) => (value == null ? fallback : value);

/** A palette key, a CSS colour or a THREE.Color as { name (uniform to follow) | null, colour }. */
export function paletteColour(value, fallback = 'accent') {
  const v = value == null ? fallback : value;
  if (v && v.isColor) return { name: null, colour: v.clone() };
  if (typeof v === 'string' && PALETTE[v]) return { name: PALETTE[v], colour: new Color() };
  return { name: null, colour: sceneColor(v) };
}

/**
 * Read a join's `edge` option against that join's defaults.
 *   defaults: { material, scale, amount, width, rim, rimTint, rimColour, rimWidth }
 * Returns { uniforms, values, prepare(uniforms, ctx), dispose() }.
 * Numbers given in the option are used as they are; numbers left out are the
 * join's default times the material's factor.
 */
export function edgeSetup(option, defaults = {}) {
  const o = typeof option === 'string' ? { material: option } : option || {};
  const name = o.material || defaults.material || 'noise';
  const material = EDGE_MATERIALS[name] || EDGE_MATERIALS.noise;
  const values = {
    material: name,
    scale: pick(o.scale, pick(defaults.scale, 1) * material.scale),
    amount: pick(o.amount, pick(defaults.amount, 0.1) * material.amount),
    width: pick(o.width, pick(defaults.width, 0.1) * material.width),
    rim: pick(o.rim, pick(defaults.rim, 5)),
    rimTint: pick(o.rimTint, pick(defaults.rimTint, 0.6)),
    rimWidth: pick(o.rimWidth, pick(defaults.rimWidth, 0.003)),
  };
  const made = o.texture ? toTexture(o.texture) : null;
  const rim = paletteColour(o.rimColour, defaults.rimColour || 'accent');
  const uniforms = {
    uEdgeMask: { value: material.mask.slice() },
    uEdgeScale: { value: values.scale },
    uEdgeAmount: { value: values.amount },
    uEdgeWidth: { value: values.width },
    uEdgeTex: { value: made ? made.texture : greyPixel() },
    uEdgeUseTex: { value: made ? 1 : 0 },
    uRimGain: { value: values.rim },
    uRimTint: { value: values.rimTint },
    uRimWidth: { value: values.rimWidth },
    uRimColour: { value: rim.colour },
  };
  return {
    uniforms,
    values,
    // The rim follows the live palette.
    prepare(u, ctx) {
      if (rim.name) u.uRimColour.value.copy(ctx.stage.signals.uniforms[rim.name].value);
    },
    dispose() { if (made && made.owned) made.texture.dispose(); },
  };
}

/** Run several prepare hooks as one. */
export function chain(...hooks) {
  const list = hooks.filter(Boolean);
  return (uniforms, ctx) => { for (const hook of list) hook(uniforms, ctx); };
}

/** option value or default. */
export const opt = pick;
