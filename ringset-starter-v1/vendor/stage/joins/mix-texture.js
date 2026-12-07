// Mix-texture wipe. A grey picture decides where the cut passes: each pixel of
// it is the moment that part of the screen changes rooms, dark first. Paint an
// order map, use a pattern, or hand it a render of an object from the next
// room and the wipe takes that object's shape. The cut is hard, both pictures
// bend along the slope of the map as it passes, and the rim follows it.
//
// `map` takes a THREE.Texture, a canvas, an image, a video, the name of a
// built-in pattern, or a function (u, v) => 0..1 (v from the bottom).
//
// Phone: the same map and rim, each picture slides 10% of the screen on a
// cubic in-out ease, no bend.

import { defineJoin } from './define.js';
import { JOIN_EDGE, edgeSetup, toTexture, valueTexture, opt } from './edge.js';

const GLSL = /* glsl */ `
uniform sampler2D uMix;
uniform float uMixCover;
uniform float uMixRepeat;
uniform float uMixInvert;
uniform float uSoft;
uniform float uZoom;
uniform float uBend;

void join(vec2 uv, float p, out vec3 colour, out vec3 glow) {
  float aspect = joinAspect();
  bool phone = uPhone > 0.5;
  bool calm = uReduced > 0.5;
  float env = joinEnvelope(p);
  vec2 at = vec2(uv.x * aspect, uv.y);

  // Cover fit for a square map (or stretch it to the screen), then repeat.
  vec2 muv = uv - 0.5;
  if (uMixCover > 0.5) muv *= aspect > 1.0 ? vec2(1.0, 1.0 / aspect) : vec2(aspect, 1.0);
  muv = muv * uMixRepeat + 0.5;
  float v = texture(uMix, muv).r;
  if (uMixInvert > 0.5) v = 1.0 - v;

  float over = uSoft + uEdgeAmount + uEdgeWidth;
  float front = joinFront(p, over);
  float e = v - front + edgeGrain(at + vec2(p * 0.15, 0.0)) * 2.0 * uEdgeAmount;     // below zero: the next room
  float aa = clamp(fwidth(e), 1e-4, 0.03);
  float cut = 1.0 - smoothstep(-uSoft - aa, uSoft + aa, e);

  // Which way the cut is travelling here: the slope of the map on screen.
  vec2 slope = vec2(dFdx(v), dFdy(v));
  float steep = length(slope);
  vec2 n = steep > 1e-6 && steep < 0.08 ? slope / steep : vec2(0.0);
  n.x /= aspect;
  float band = 1.0 - smoothstep(0.0, uEdgeWidth, abs(e));
  float ridge = -sin(STAGE_PI * clamp(e / uEdgeWidth, -1.0, 1.0));

  // Counter-motion for a hard wipe: the old room pushes in 15%, the new one starts 8% in and settles.
  vec2 uvA = (uv - 0.5) * (1.0 - uZoom * p * p) + 0.5;
  vec2 uvB = (uv - 0.5) * (1.0 - 0.55 * uZoom * (1.0 - p) * (1.0 - p)) + 0.5;
  if (phone) {
    float k = easeInOut(p);
    uvA = uv - vec2(0.0, 0.1 * k);
    uvB = uv + vec2(0.0, 0.1 * (1.0 - k));
  } else if (!calm) {
    vec2 bend = n * uBend * ridge * env;
    uvA += bend;
    uvB += bend;
  }

  vec3 ca = vec3(0.0), ga = vec3(0.0), cb = vec3(0.0), gb = vec3(0.0);
  if (cut < 1.0) { ca = roomA(uvA); ga = glowA(uvA); }
  if (cut > 0.0) { cb = roomB(uvB); gb = glowB(uvB); }
  colour = mix(ca, cb, cut);
  glow = mix(ga, gb, cut);

  // A lit band on the side that has just changed, then the rim.
  float wake = band * band * step(e, 0.0) * min(env * 8.0, 1.0);
  colour += edgeRimColour(colour) * wake * 0.035;
  edgeRim(e, aa, p, colour, glow);
}`;

const TAU = Math.PI * 2;
const fract = (x) => x - Math.floor(x);

/** Built-in order maps: (u, v) => 0..1, dark changes first. v is measured from the bottom. */
export const MIX_PATTERNS = {
  // Two arms that wind out from the middle.
  spiral: (u, v) => { const x = u - 0.5, y = v - 0.5, r = Math.hypot(x, y); const a = Math.atan2(y, x) / TAU; return Math.min(fract(a * 2 + r * 2.6) * 0.62 + r * 0.54, 1); },
  // Corner to corner.
  diagonal: (u, v) => (u + v) * 0.5,
  // From the middle out.
  radial: (u, v) => Math.min(Math.hypot(u - 0.5, v - 0.5) / 0.7072, 1),
  // A hand sweeping round the middle, starting at twelve o'clock.
  clock: (u, v) => fract(Math.atan2(u - 0.5, v - 0.5) / TAU + 1),
  // A lattice of diamonds that each grow from their middle, bottom rows first.
  diamonds: (u, v) => { const n = 7, x = fract(u * n) - 0.5, y = fract(v * n) - 0.5; return Math.min((Math.abs(x) + Math.abs(y)) * 0.7 + v * 0.3, 1); },
  // Horizontal ripples running out from the centre line.
  ripples: (u, v) => { const d = Math.abs(v - 0.5) * 2; return Math.min(d * 0.7 + (0.5 + 0.5 * Math.sin(u * TAU * 3 + d * 9)) * 0.3, 1); },
  // Both sides closing on the middle.
  doors: (u) => 1 - Math.abs(u - 0.5) * 2,
  // A heart-like blot that grows from below the middle: a stand-in for an object's silhouette.
  blot: (u, v) => { const x = (u - 0.5) * 1.5, y = (v - 0.42) * 1.5; const a = Math.atan2(y, x); const r = Math.hypot(x, y) * (1 + 0.22 * Math.sin(a * 3 + 0.6) + 0.1 * Math.sin(a * 7)); return Math.min(r / 0.95, 1); },
};

/**
 * joins.mixTexture(options)
 *   map 'spiral'   a THREE.Texture, canvas, image, video, (u, v) => 0..1, or a pattern name:
 *                  'spiral' | 'diagonal' | 'radial' | 'clock' | 'diamonds' | 'ripples' | 'doors' | 'blot'
 *   fit 'cover'    'cover' keeps the map square and fills the screen; 'stretch' pulls it to the screen
 *   repeat 1       how many times the map repeats across the screen
 *   invert false   true: bright changes first
 *   soft 0.004     softness of the cut in grey levels (0.3 = a feathered sweep)
 *   zoom 0.15      how far the old room pushes in (the new one settles from about half of it)
 *   bend 0.02      how far the pictures bend along the map's slope at the cut
 *   edge           { material: 'noise', scale: 1.6, amount: 0.035, width: 0.09, rim: 5, rimTint: 0.6, rimColour: 'accent' }
 *   The map must reach from black to white, or parts of the screen change early or never finish.
 */
export function mixTexture(options = {}) {
  const edge = edgeSetup(options.edge, { material: 'noise', scale: 1.6, amount: 0.035, width: 0.09, rim: 5, rimTint: 0.6, rimColour: 'accent' });
  const source = options.map == null ? 'spiral' : options.map;
  const repeat = opt(options.repeat, 1);
  let made;
  if (typeof source === 'string') {
    if (!MIX_PATTERNS[source]) throw new Error(`Stage join mixTexture: unknown pattern "${source}"`);
    made = { texture: valueTexture(MIX_PATTERNS[source], 512, repeat !== 1), owned: true };
  } else if (typeof source === 'function') {
    made = { texture: valueTexture(source, 512, repeat !== 1), owned: true };
  } else {
    made = toTexture(source, { repeat: repeat !== 1 });
  }
  return defineJoin({
    name: 'mixTexture',
    glsl: JOIN_EDGE + GLSL,
    uniforms: {
      ...edge.uniforms,
      uMix: { value: made.texture },
      uMixCover: { value: options.fit === 'stretch' ? 0 : 1 },
      uMixRepeat: { value: repeat },
      uMixInvert: { value: options.invert ? 1 : 0 },
      uSoft: { value: opt(options.soft, 0.004) },
      uZoom: { value: opt(options.zoom, 0.15) },
      uBend: { value: opt(options.bend, 0.02) },
    },
    prepare: edge.prepare,
    dispose() { edge.dispose(); if (made.owned) made.texture.dispose(); },
  });
}
