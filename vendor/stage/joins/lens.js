// Liquid lens. The next room pushes through the old one as a growing disc of
// liquid. Its rim wobbles, rings of ripples run out from it and bend both
// pictures, and red and blue part across the rim. Inside the disc the new room
// is magnified and settles; outside, the old room swells away from the centre.
//
// The centre is the join's `centre` option (0..1 from the bottom left).
//
// Phone: the same disc and rim, each picture slides 10% of the screen on a
// cubic in-out ease, no ripples and no colour split.

import { defineJoin } from './define.js';
import { JOIN_EDGE, edgeSetup, opt, chain } from './edge.js';

const GLSL = /* glsl */ `
uniform float uSplit;
uniform float uWobble;
uniform float uRipple;
uniform float uZoom;
uniform float uReachBand;

void join(vec2 uv, float p, out vec3 colour, out vec3 glow) {
  float aspect = joinAspect();
  bool phone = uPhone > 0.5;
  bool calm = uReduced > 0.5;
  float env = joinEnvelope(p);
  vec2 asp = vec2(aspect, 1.0);
  vec2 c = uJoinCentre;

  vec2 q = (uv - c) * asp;
  float r = length(q);
  vec2 dir = r > 1e-5 ? q / r : vec2(0.0, 1.0);
  // The radius that reaches the farthest corner is 1.
  float reach = length((abs(c - 0.5) + 0.5) * asp);
  float d = r / reach;

  float w = uEdgeWidth * 0.5;
  float over = uEdgeWidth + uWobble + uEdgeAmount;
  float R = joinFront(p, over);
  float t = calm ? 0.0 : uTime;
  // The rim: six slow lobes and the site's grain, both strongest mid-join.
  float lobes = calm ? 0.0 : sin(6.0 * atan(q.y, q.x) + 3.0 * t + p * 9.0) * uWobble * smoothstep(0.0, 0.2, R);
  float grain = edgeGrain(dir * 0.55 + vec2(p * 0.3, 0.21)) * 2.0 * uEdgeAmount;
  float e = d - R - (lobes + grain) * env;            // below zero: inside the lens (the next room)
  float aa = max(fwidth(e), 1e-4);
  float mask = 1.0 - smoothstep(-w, w, e);
  float band = 1.0 - smoothstep(0.0, uReachBand, abs(e));

  // Counter-motion: the old room swells outward, the new one starts magnified and settles.
  vec2 uvA = c + (uv - c) * (1.0 - 0.5 * uZoom * p);
  vec2 uvB = c + (uv - c) * (1.0 - uZoom * (1.0 - p));
  vec2 so = vec2(0.0);
  if (phone) {
    float k = easeInOut(p);
    uvA = uv - vec2(0.0, 0.1 * k);
    uvB = uv + vec2(0.0, 0.1 * (1.0 - k));
  } else if (!calm) {
    // Ripples: tight rings near the rim, one slow swell across the whole screen.
    float rings = sin(40.0 * d - 8.0 * t - p * 14.0) * band * uRipple + sin(8.0 * d - 2.0 * t) * uRipple * 0.2;
    vec2 offset = dir / asp * env * smoothstep(0.0, 0.15, d) * rings;
    uvA -= offset;
    uvB += offset;
    so = dir / asp * uSplit * band * env;
  }

  bool parted = so.x != 0.0 || so.y != 0.0;
  vec3 ca = vec3(0.0), ga = vec3(0.0), cb = vec3(0.0), gb = vec3(0.0);
  if (mask < 1.0) {
    ca = parted ? vec3(roomA(uvA + so).r, roomA(uvA).g, roomA(uvA - so).b) : roomA(uvA);
    ga = glowA(uvA);
  }
  if (mask > 0.0) {
    cb = parted ? vec3(roomB(uvB + so).r, roomB(uvB).g, roomB(uvB - so).b) : roomB(uvB);
    gb = glowB(uvB);
  }
  colour = mix(ca, cb, mask);
  glow = mix(ga, gb, mask);

  // The meniscus: both pictures brighten where the liquid is thickest, then the rim.
  float live = min(env * 8.0, 1.0);
  float lip = joinRim(e, w * 1.2) * live;
  colour *= 1.0 + lip * 0.3;
  glow += colour * lip * 0.06;
  edgeRim(e, aa, p, colour, glow);
}`;

/**
 * joins.lens(options)
 *   centre [0.5, 0.5]   where the lens opens, 0..1 from the bottom left
 *   split 0.018    colour split across the rim
 *   wobble 0.04    how far the rim's lobes move
 *   ripple 0.06    how far the ripples bend the pictures
 *   zoom 0.2       magnification of the new room as it arrives
 *   band 0.36      how far from the rim the ripples reach
 *   edge           { material: 'smooth', amount: 0.03, width: 0.12, rim: 4, rimTint: 0.45, rimColour: 'accent' }
 */
export function lens(options = {}) {
  const edge = edgeSetup(options.edge, { material: 'smooth', scale: 1, amount: 0.04, width: 0.12, rim: 4, rimTint: 0.45, rimColour: 'accent', rimWidth: 0.0025 });
  const centre = options.centre || [0.5, 0.5];
  return defineJoin({
    name: 'lens',
    glsl: JOIN_EDGE + GLSL,
    uniforms: {
      ...edge.uniforms,
      uSplit: { value: opt(options.split, 0.018) },
      uWobble: { value: opt(options.wobble, 0.04) },
      uRipple: { value: opt(options.ripple, 0.06) },
      uZoom: { value: opt(options.zoom, 0.2) },
      uReachBand: { value: opt(options.band, 0.36) },
    },
    prepare: chain(edge.prepare, (u) => { u.uJoinCentre.value.set(centre[0], centre[1]); }),
    dispose: edge.dispose,
  });
}
