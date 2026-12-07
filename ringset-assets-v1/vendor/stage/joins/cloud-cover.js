// Cloud cover. A bank of cloud rolls up the screen; when it thins the camera
// is somewhere else. The bank is built from three sizes of the site's grain
// drifting at different speeds, lit from above so it has body, with a bright
// lining where it thins. The two rooms slide against each other inside it, and
// the cloud bends what is seen through its edges. The cut between the rooms is
// under the thickest part of the bank and is never seen.
//
// The cloud is the join colour ('paper' by default). Both rooms' own fog is
// pushed a little toward it through uVeil while the bank is over them.
//
// Phone: the same bank from two reads in place of four, each picture slides
// 10% of the screen on a cubic in-out ease.

import { defineJoin } from './define.js';
import { JOIN_EDGE, edgeSetup, opt } from './edge.js';

const GLSL = /* glsl */ `
uniform float uTravel;
uniform float uPuff;
uniform float uBend;
uniform float uShadeAmount;

// Billows: one broad layer for the mass, two ridged layers for the round lobes and the creases between them.
float cloudBillow(vec2 at, vec2 wind, bool cheap) {
  float big = edgeGrain(at * 1.1 + wind) + 0.5;
  float mid = 1.0 - abs(edgeGrain(at * 2.7 + wind * 1.9 + 0.37)) * 2.0;
  if (cheap) return clamp(big * 0.62 + mid * 0.38, 0.0, 1.0);
  float fine = 1.0 - abs(edgeGrain(at * 6.1 + wind * 2.6 + 0.71)) * 2.0;
  return clamp(big * 0.5 + mid * 0.32 + fine * 0.18, 0.0, 1.0);
}

void join(vec2 uv, float p, out vec3 colour, out vec3 glow) {
  float aspect = joinAspect();
  bool phone = uPhone > 0.5;
  bool calm = uReduced > 0.5;
  float env = joinEnvelope(p);
  float live = min(env * 6.0, 1.0);
  vec2 at = vec2(uv.x * aspect, uv.y);

  float over = uEdgeWidth + uEdgeAmount;
  float front = joinFront(p, over);
  vec2 wind = vec2(0.35, 0.12) * p + (calm ? vec2(0.0) : vec2(uTime * 0.008, 0.0));
  float billow = cloudBillow(at, wind, phone);

  // The bank: thickest on the front, gone one band-width away. The billows carve its edges.
  float e = uv.y - front;
  float body = 1.0 - smoothstep(0.0, uEdgeWidth, abs(e));
  float cloud = clamp((body * (1.0 + uPuff) - (1.0 - billow) * 2.0 * uPuff) * 3.4, 0.0, 1.0) * step(1e-4, body);

  // The cut itself, bent by the billows, hidden under the bank.
  float ec = e + (billow - 0.5) * 2.0 * uEdgeAmount;      // below zero: the next room
  float aa = max(fwidth(ec), 1e-4);
  float cut = 1.0 - smoothstep(-aa * 3.0, aa * 3.0, ec);

  // Counter-motion: the old room is carried up with the bank, the new one rises into place under it.
  vec2 uvA = uv - vec2(0.0, uTravel * p * p);
  vec2 uvB = uv + vec2(0.0, uTravel * (1.0 - p) * (1.0 - p));
  if (phone) {
    float k = easeInOut(p);
    uvA = uv - vec2(0.0, 0.1 * k);
    uvB = uv + vec2(0.0, 0.1 * (1.0 - k));
  } else if (!calm) {
    vec2 bend = (vec2(billow, cloudBillow(at + 0.19, wind, true)) - 0.5) * uBend * cloud * live;
    uvA += bend;
    uvB += bend;
  }

  vec3 ca = vec3(0.0), ga = vec3(0.0), cb = vec3(0.0), gb = vec3(0.0);
  if (cut < 1.0 && cloud < 1.0) { ca = roomA(uvA); ga = glowA(uvA); }
  if (cut > 0.0 && cloud < 1.0) { cb = roomB(uvB); gb = glowB(uvB); }
  colour = mix(ca, cb, cut);
  glow = mix(ga, gb, cut);

  // Light from above: a billow is lit where the cloud thins upward, and the underside of the bank is in shade.
  float lit = clamp(0.22 + billow * 0.85, 0.0, 1.0);          // phone: thick parts are bright, no extra read
  if (!phone) {
    float up = cloudBillow(at + vec2(0.012, 0.04), wind, true);
    lit = clamp(0.58 + (billow - up) * 6.0, 0.0, 1.0);
  }
  lit *= 1.0 - 0.4 * smoothstep(0.15, -0.85, e / uEdgeWidth);
  vec3 dark = mix(mix(uJoinColour, uShade, uShadeAmount), uFog, 0.14);
  vec3 body3 = mix(dark, uJoinColour, lit);
  colour = mix(colour, body3, cloud);
  glow *= 1.0 - cloud;

  // The lining: brightest where the bank is thin, and a glow from its core.
  float lining = smoothstep(0.04, 0.3, cloud) * (1.0 - smoothstep(0.3, 0.75, cloud)) * live;
  vec3 rimColour = mix(uJoinColour, uRimColour, uRimTint) * uRimGain;
  colour += rimColour * lining * 0.1;
  glow += rimColour * (lining * 0.12 + pow(cloud, 8.0) * lit * 0.05 * live);
}`;

/**
 * joins.cloudCover(options)
 *   colour 'paper'   the cloud: 'paper' | 'fog' | 'ink' | 'accent' | 'shade' | a THREE.Color made with sceneColor()
 *   travel 0.25    how far each room slides, in screen heights
 *   puff 0.75      how deeply the billows carve the bank (0 = a flat band)
 *   bend 0.03      how far the cloud bends what is seen through it
 *   shade 0.6      how dark the unlit side of a billow is
 *   veil 0.3       how far each room's own fog is pushed toward the cloud
 *   edge           { material: 'smoke', scale: 0.42, amount: 0.1, width: 0.33 (half the depth of the bank), rim: 3, rimTint: 0.35, rimColour: 'accent' }
 */
export function cloudCover(options = {}) {
  const edge = edgeSetup(options.edge, { material: 'smoke', scale: 1, amount: 0.077, width: 0.15, rim: 3, rimTint: 0.35, rimColour: 'accent' });
  const veil = opt(options.veil, 0.3);
  const sm = (x) => { x = Math.min(Math.max(x, 0), 1); return x * x * (3 - 2 * x); };
  return defineJoin({
    name: 'cloudCover',
    glsl: JOIN_EDGE + GLSL,
    colour: options.colour || 'paper',
    uniforms: {
      ...edge.uniforms,
      uTravel: { value: opt(options.travel, 0.25) },
      uPuff: { value: opt(options.puff, 0.75) },
      uBend: { value: opt(options.bend, 0.03) },
      uShadeAmount: { value: opt(options.shade, 0.6) },
    },
    prepare: edge.prepare,
    dispose: edge.dispose,
    veil: (p) => [sm(p * 2) * veil, sm((1 - p) * 2) * veil],
  });
}
