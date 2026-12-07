// Shutter. The old room is painted on the slats of a blind. The slats turn on
// their long axis until they are edge on, and the new room is what stands
// behind them. A slat does not turn all at once: the turn runs along it, each
// slat from the opposite end to its neighbours, so the gaps open as long
// tapering wedges. The print on a slat is squeezed as it turns away and falls
// into shade, its edge catches the light, and it drops a shadow on the room
// behind.
//
// Phone: the same slats, wedges and shading, and the new room slides 10% of
// the screen on a cubic in-out ease.

import { defineJoin } from './define.js';
import { JOIN_EDGE, edgeSetup, opt } from './edge.js';

const GLSL = /* glsl */ `
uniform float uSlats;
uniform float uTwist;
uniform float uStagger;
uniform float uVertical;
uniform float uZoom;
uniform float uShadow;

void join(vec2 uv, float p, out vec3 colour, out vec3 glow) {
  float aspect = joinAspect();
  bool phone = uPhone > 0.5;
  bool upright = uVertical > 0.5;
  float env = joinEnvelope(p);
  float live = min(env * 8.0, 1.0);

  // st.y runs across the slats, st.x along one.
  vec2 st = upright ? vec2(uv.y, uv.x) : uv;
  float k = floor(st.y * uSlats);
  float f = fract(st.y * uSlats) - 0.5;                // -0.5..0.5 across this slat
  float turnFrom = mod(k, 2.0) < 0.5 ? st.x : 1.0 - st.x;

  // When this point of this slat starts to turn, and how far it has got.
  float over = uEdgeAmount + uEdgeWidth;
  float front = joinFront(p, over);
  float lead = (k + 0.5) / uSlats * uStagger + turnFrom * uTwist
    + (edgeGrain(vec2(st.x * 0.8, k * 0.31)) + 0.5) * uEdgeAmount;
  float took = max(1.0 - uStagger - uTwist, 0.05);
  float turn = clamp((front - lead) / took, 0.0, 1.0);
  float angle = turn * STAGE_PI * 0.5;
  float face = cos(angle);                             // how much of the slat's face is still seen

  float aa = max(fwidth(st.y) * uSlats, 1e-4);
  // Below zero: on the slat. Above: the gap. An edge-on slat is gone, not a hairline.
  float e = abs(f) - 0.5 * face + 2.0 * aa * smoothstep(0.9, 1.0, turn);
  float gap = smoothstep(-aa, aa, e) * step(1e-5, turn);

  // The print on the slat is squeezed toward its axis as it turns, and slides a little along it.
  float along = (mod(k, 2.0) * 2.0 - 1.0) * 0.03 * turn;
  vec2 sa = vec2(st.x + along * (1.0 - 2.0 * abs(st.x - 0.5)), (k + 0.5 + f / max(face, 0.02)) / uSlats);
  sa.y = clamp(sa.y, k / uSlats, (k + 1.0) / uSlats);
  vec2 uvA = upright ? sa.yx : sa;

  // The room behind comes forward, against the slide of the slats.
  vec2 uvB = (uv - 0.5) * (1.0 - uZoom * (1.0 - p) * (1.0 - p)) + 0.5;
  if (phone) uvB = uv + vec2(0.0, 0.1 * (1.0 - easeInOut(p)));

  vec3 ca = vec3(0.0), ga = vec3(0.0), cb = vec3(0.0), gb = vec3(0.0);
  if (gap < 1.0) {
    ca = roomA(uvA); ga = glowA(uvA);
    // A slat turning away loses the light; its upper half goes first.
    float shade = sin(angle) * (0.55 + 0.25 * (f / max(face, 0.02)));
    ca *= 1.0 - clamp(shade, 0.0, 0.9);
    ga *= 1.0 - clamp(shade, 0.0, 0.9);
  }
  if (gap > 0.0) {
    cb = roomB(uvB); gb = glowB(uvB);
    // Each slat's shadow on the room behind, on one side of it.
    float drop = uShadow * (1.0 - smoothstep(0.0, 0.3, e)) * step(f, 0.0) * (1.0 - turn) * live;
    cb *= 1.0 - drop;
    gb *= 1.0 - drop;
  }
  colour = mix(ca, cb, gap);
  glow = mix(ga, gb, gap);

  // The edges of a turning slat catch the light, brightest when it is nearly edge on.
  float unit = 1.0 / uSlats;
  float glint = (joinRim(e * unit, uRimWidth + aa * unit) + joinRim(e * unit, uRimWidth * 4.0 + aa * unit) * 0.2)
    * sin(angle) * step(1e-5, turn) * (1.0 - smoothstep(0.92, 1.0, turn)) * live;
  vec3 rimColour = edgeRimColour(colour) * glint;
  colour += rimColour * 0.6;
  glow += rimColour;
}`;

/**
 * joins.shutter(options)
 *   slats 11       slats on screen
 *   twist 0.35     how much of the join a turn takes to run along one slat (wedge-shaped gaps)
 *   stagger 0.3    how far the last slat starts behind the first
 *   vertical false true: upright slats
 *   zoom 0.1       how far the new room comes forward
 *   shadow 0.45    darkness of each slat's shadow on the new room
 *   edge           { material: 'smooth', scale: 0.55, amount: 0.05, width: 0.02, rim: 3.5, rimTint: 0.6, rimColour: 'accent' }
 */
export function shutter(options = {}) {
  const edge = edgeSetup(options.edge, { material: 'smooth', scale: 1, amount: 0.0625, width: 0.02, rim: 3.5, rimTint: 0.6, rimColour: 'accent' });
  return defineJoin({
    name: 'shutter',
    glsl: JOIN_EDGE + GLSL,
    uniforms: {
      ...edge.uniforms,
      uSlats: { value: opt(options.slats, 11) },
      uTwist: { value: opt(options.twist, 0.35) },
      uStagger: { value: opt(options.stagger, 0.3) },
      uVertical: { value: options.vertical ? 1 : 0 },
      uZoom: { value: opt(options.zoom, 0.1) },
      uShadow: { value: opt(options.shadow, 0.45) },
    },
    prepare: edge.prepare,
    dispose: edge.dispose,
  });
}
