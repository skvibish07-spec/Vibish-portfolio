// Band stack. The screen is cut into slanted strips, like film laid in a
// stack. In each strip the next room pushes up from the strip's lower line,
// the lower strips leading, so for a while the screen is a ladder of slanted
// bands of both rooms. Every line is hard. Neighbouring strips slide along the
// slant in opposite directions, and the two rooms slide against each other, so
// nothing lines up across a line until the join is over.
//
// Phone: the same bands and rims, each picture slides 10% of the screen on a
// cubic in-out ease, no sliding between strips.

import { defineJoin } from './define.js';
import { JOIN_EDGE, edgeSetup, opt } from './edge.js';

const GLSL = /* glsl */ `
uniform float uBands;
uniform float uSlope;
uniform float uStagger;
uniform float uShear;
uniform float uUneven;

void join(vec2 uv, float p, out vec3 colour, out vec3 glow) {
  float aspect = joinAspect();
  bool phone = uPhone > 0.5;
  float env = joinEnvelope(p);
  float live = min(env * 8.0, 1.0);
  float tilt = uSlope * aspect;

  // Slanted height, 0..1 across the screen, then bands of uneven depth.
  float s = (uv.y + (uv.x - 0.5) * tilt + 0.5 * abs(tilt)) / (1.0 + abs(tilt));
  float warped = s + uUneven * sin(s * STAGE_TAU * 1.5 + 0.9) / (STAGE_TAU * 1.5);
  float k = floor(warped * uBands);
  float f = fract(warped * uBands);                    // 0 on the band's lower line, 1 on its upper
  float side = mod(k, 2.0) * 2.0 - 1.0;

  // Each band has its own start: lower bands lead, with a little chance.
  float lead = (k + hash11(k + 3.0) * 0.6) / (uBands + 0.6) * uStagger;
  float over = uEdgeAmount + uEdgeWidth;             // the tilt is already folded into s
  float front = joinFront(p, over);
  float t = (front - lead) / (1.0 - uStagger);         // this band's own progress
  float grain = edgeGrain(vec2(uv.x * aspect + k * 0.37, k * 0.13 + p * 0.2)) * 2.0 * uEdgeAmount;
  float e = f - t + grain;                             // below zero: the next room
  float aa = max(fwidth(warped) * uBands, 1e-4);
  float cut = 1.0 - smoothstep(-aa, aa, e);

  // Counter-motion: both rooms push in so there is slack to slide; the old room slides along
  // the slant one way, the new room the other, and neighbouring bands against each other.
  vec2 slant = normalize(vec2(1.0, -uSlope)) * vec2(1.0 / aspect, 1.0);
  float ka = p * p, kb = (1.0 - p) * (1.0 - p);
  vec2 uvA = (uv - 0.5) * (1.0 - 2.0 * uShear * ka) + 0.5 + slant * uShear * side * ka * 0.8;
  vec2 uvB = (uv - 0.5) * (1.0 - 2.0 * uShear * kb) + 0.5 - slant * uShear * side * kb * 0.8;
  if (phone) {
    float q = easeInOut(p);
    uvA = uv - vec2(0.0, 0.1 * q);
    uvB = uv + vec2(0.0, 0.1 * (1.0 - q));
  }

  vec3 ca = vec3(0.0), ga = vec3(0.0), cb = vec3(0.0), gb = vec3(0.0);
  if (cut < 1.0) { ca = roomA(uvA); ga = glowA(uvA); }
  if (cut > 0.0) { cb = roomB(uvB); gb = glowB(uvB); }
  // Each strip of the new room lies on the old one: a short shadow above its line.
  float lift = (1.0 - smoothstep(0.0, 0.09, e)) * step(0.0, e) * live;
  ca *= 1.0 - 0.3 * lift;
  colour = mix(ca, cb, cut);
  glow = mix(ga, gb, cut);

  // The rim, measured in screen heights so it is as thin on every band.
  float unit = (1.0 + abs(tilt)) / uBands;
  edgeRim(e * unit, aa * unit, p, colour, glow);
}`;

/**
 * joins.bandStack(options)
 *   bands 5        slanted strips on screen
 *   slope 0.28     tilt of the lines, times the aspect ratio
 *   stagger 0.45   how far the top band starts behind the bottom one (0 = all together, under 0.9)
 *   shear 0.07     how far strips and rooms slide against each other
 *   uneven 0.5     0 = equal bands, 1 = very unequal
 *   edge           { material: 'straight', amount: 0, width: 0.02, rim: 6, rimTint: 0.7, rimColour: 'accent' }
 *                  the hard line is the look; give a material and an amount (0.05) to roughen it
 */
export function bandStack(options = {}) {
  const edge = edgeSetup(options.edge, { material: 'straight', scale: 1, amount: 0.05, width: 0.02, rim: 6, rimTint: 0.7, rimColour: 'accent' });
  return defineJoin({
    name: 'bandStack',
    glsl: JOIN_EDGE + GLSL,
    uniforms: {
      ...edge.uniforms,
      uBands: { value: opt(options.bands, 5) },
      uSlope: { value: opt(options.slope, 0.28) },
      uStagger: { value: Math.min(opt(options.stagger, 0.45), 0.9) },
      uShear: { value: opt(options.shear, 0.07) },
      uUneven: { value: Math.min(Math.max(opt(options.uneven, 0.5), 0), 0.95) },
    },
    prepare: edge.prepare,
    dispose: edge.dispose,
  });
}
