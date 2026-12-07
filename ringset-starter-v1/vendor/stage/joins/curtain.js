// Curtain. The old room is printed on two curtains that are drawn aside from
// a seam. As each half is pulled toward its side it gathers: the print is
// squeezed into vertical folds that are lit on one flank and dark on the
// other, and the hem trails behind at the bottom. The new room stands behind,
// in the shadow of the cloth near the hems, and comes forward as the gap
// widens.
//
// The seam is at the x of the join's `centre` option.
//
// Phone: the same curtains, hems and shading, the cloth slides without the
// squeeze inside the folds, and the new room slides 10% of the screen on a
// cubic in-out ease.

import { defineJoin } from './define.js';
import { JOIN_EDGE, edgeSetup, opt, chain } from './edge.js';

const GLSL = /* glsl */ `
uniform float uFolds;
uniform float uFoldDepth;
uniform float uSway;
uniform float uZoom;
uniform float uShadow;

void join(vec2 uv, float p, out vec3 colour, out vec3 glow) {
  float aspect = joinAspect();
  bool phone = uPhone > 0.5;
  bool calm = uReduced > 0.5;
  float env = joinEnvelope(p);
  float live = min(env * 8.0, 1.0);

  float cx = clamp(uJoinCentre.x, 0.05, 0.95);
  float side = uv.x < cx ? -1.0 : 1.0;
  float reach = side < 0.0 ? cx : 1.0 - cx;            // width of this curtain
  float x = abs(uv.x - cx) / reach;                    // 0 at the seam, 1 at the screen edge

  // The hem: where this curtain ends. The bottom trails, the cloth ripples, the site's grain frays it.
  float over = uEdgeAmount + uSway + uEdgeWidth + 0.012;
  float front = joinFront(p, over);
  float low = (1.0 - uv.y) * (1.0 - uv.y);
  float ripple = calm ? 0.0 : sin(uv.y * 9.0 + p * 8.0 + side * 1.3) * 0.012;
  float hem = front - (uSway * low + ripple) * env + edgeGrain(vec2(uv.y * 0.9, side * 0.31 + p * 0.3)) * 2.0 * uEdgeAmount;
  float e = x - hem;                                   // below zero: the gap (the next room)
  float aa = max(fwidth(x), 1e-4);
  float cut = 1.0 - smoothstep(-aa, aa, e);

  // The cloth between the hem and the screen edge holds the whole half of the picture, gathered.
  float h0 = clamp(hem, 0.0, 0.999);
  float u = clamp((x - h0) / (1.0 - h0), 0.0, 1.0);    // 0 on the hem, 1 where the curtain hangs from
  float gather = h0;
  float phase = u * uFolds * STAGE_TAU;
  float pleat = phone ? 0.0 : sin(phase) / (uFolds * STAGE_TAU) * 0.9 * smoothstep(0.0, 0.25, gather);
  vec2 uvA = vec2(cx + side * reach * clamp(u + pleat, 0.0, 1.0), uv.y);
  if (!phone && !calm) uvA.y += cos(phase) * 0.006 * gather * low;           // the folds lift the hemline unevenly

  // The new room: forward as the gap widens, and against the cloth.
  vec2 uvB = (uv - 0.5) * (1.0 - uZoom * (1.0 - p) * (1.0 - p)) + 0.5;
  if (phone) uvB = uv + vec2(0.0, 0.1 * (1.0 - easeInOut(p)));

  vec3 ca = vec3(0.0), ga = vec3(0.0), cb = vec3(0.0), gb = vec3(0.0);
  if (cut < 1.0) {
    ca = roomA(uvA); ga = glowA(uvA);
    // Folds: one flank in shade, a narrow light on each crest.
    float depth = uFoldDepth * smoothstep(0.0, 0.3, gather);
    float flank = 0.5 - 0.5 * cos(phase + 0.7);
    float crest = pow(max(cos(phase - 0.5), 0.0), 10.0);
    ca *= 1.0 - depth * flank;
    ca += max(ca, vec3(0.03)) * crest * depth * 0.9;
    ga *= 1.0 - depth * flank;
  }
  if (cut > 0.0) {
    cb = roomB(uvB); gb = glowB(uvB);
    float shade = uShadow * (1.0 - smoothstep(0.0, 0.1, -e)) * live;
    cb *= 1.0 - shade;
    gb *= 1.0 - shade;
  }
  colour = mix(ca, cb, cut);
  glow = mix(ga, gb, cut);

  // The hem: a sewn trim of light on the edge of the cloth.
  edgeRim(e * reach, aa * reach, p, colour, glow);
}`;

/**
 * joins.curtain(options)
 *   centre [0.5, 0.5]   the seam is at centre[0], 0..1 from the left
 *   folds 7        folds in each curtain
 *   depth 0.5      darkness of the shaded flank of a fold
 *   sway 0.1       how far the bottom of the hem trails behind the top
 *   zoom 0.1       how far the new room comes forward
 *   shadow 0.5     darkness of the cloth's shadow on the new room
 *   edge           { material: 'smooth', scale: 0.55, amount: 0.012, width: 0.02, rim: 5, rimTint: 0.7, rimColour: 'accent' }
 */
export function curtain(options = {}) {
  const edge = edgeSetup(options.edge, { material: 'smooth', scale: 1, amount: 0.015, width: 0.02, rim: 5, rimTint: 0.7, rimColour: 'accent' });
  const centre = options.centre || [0.5, 0.5];
  return defineJoin({
    name: 'curtain',
    glsl: JOIN_EDGE + GLSL,
    uniforms: {
      ...edge.uniforms,
      uFolds: { value: opt(options.folds, 7) },
      uFoldDepth: { value: opt(options.depth, 0.5) },
      uSway: { value: opt(options.sway, 0.1) },
      uZoom: { value: opt(options.zoom, 0.1) },
      uShadow: { value: opt(options.shadow, 0.5) },
    },
    prepare: chain(edge.prepare, (u) => { u.uJoinCentre.value.set(centre[0], centre[1]); }),
    dispose: edge.dispose,
  });
}
