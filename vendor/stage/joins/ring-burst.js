// Ring burst. Flat rings of the site's own colours grow from one point, each
// lying on the one before like cut paper, until the last of them clears and
// the next room is what is left. The old room is pushed outward ahead of the
// first ring while the new one settles inward behind the last.
//
// The point is the join's `centre` option (bottom centre by default).
//
// Phone: the same rings, each picture slides 10% of the screen on a cubic
// in-out ease in place of the zoom.

import { Color } from '../lib/three.module.min.js';
import { defineJoin } from './define.js';
import { JOIN_EDGE, edgeSetup, paletteColour, opt, chain } from './edge.js';

const MAX_RINGS = 5;

const GLSL = /* glsl */ `
uniform vec3 uRing[${MAX_RINGS}];
uniform float uRings;
uniform float uGap;
uniform float uZoom;
uniform float uShadow;

void join(vec2 uv, float p, out vec3 colour, out vec3 glow) {
  float aspect = joinAspect();
  bool phone = uPhone > 0.5;
  float env = joinEnvelope(p);
  float live = min(env * 8.0, 1.0);
  vec2 asp = vec2(aspect, 1.0);
  vec2 c = uJoinCentre;

  vec2 q = (uv - c) * asp;
  float r = length(q);
  vec2 dir = r > 1e-5 ? q / r : vec2(0.0, 1.0);
  float reach = length((abs(c - 0.5) + 0.5) * asp);
  float d = r / reach;
  float aa = max(fwidth(d), 1e-4);

  // The stack of rings is uGap * uRings deep and is centred on the front.
  float depth = uGap * uRings;
  float over = depth * 0.5 + uEdgeAmount + uEdgeWidth;
  float front = joinFront(p, over);
  float first = front + depth * 0.5;                   // radius of the leading ring
  float last = front - depth * 0.5;                    // radius where the next room begins

  // Counter-motion about the point: the old room swells outward, the new one settles inward.
  vec2 uvA = c + (uv - c) * (1.0 - uZoom * p * p);
  vec2 uvB = c + (uv - c) * (1.0 - uZoom * (1.0 - p) * (1.0 - p));
  if (phone) {
    float k = easeInOut(p);
    uvA = uv - vec2(0.0, 0.1 * k);
    uvB = uv + vec2(0.0, 0.1 * (1.0 - k));
  }

  // Each edge is cut by hand: the site's grain, read around a circle so it has no seam.
  float e0 = d - first + edgeGrain(dir * 0.5 + vec2(0.17, p * 0.25)) * 2.0 * uEdgeAmount;
  colour = vec3(0.0);
  glow = vec3(0.0);
  if (e0 > -aa) { colour = roomA(uvA); glow = glowA(uvA); }

  // From the outside in. Every sheet drops a thin shadow on the one under it.
  float ek = e0;
  for (int k = 0; k < ${MAX_RINGS}; k++) {
    if (float(k) >= uRings) break;
    float cover = 1.0 - smoothstep(-aa, aa, ek);
    float shadow = uShadow * (1.0 - smoothstep(0.0, 0.035, ek)) * step(0.0, ek) * live;
    colour = mix(colour * (1.0 - shadow), uRing[k], cover);
    glow = mix(glow, uRing[k] * 0.12, cover);
    ek = d - (first - uGap * float(k + 1)) + edgeGrain(dir * 0.5 + vec2(0.17 + 0.31 * float(k + 1), p * 0.25)) * 2.0 * uEdgeAmount;
  }
  // ek is now the distance to the edge of the next room.
  float coverB = 1.0 - smoothstep(-aa, aa, ek);
  if (coverB > 0.0) {
    float shadow = uShadow * (1.0 - smoothstep(0.0, 0.035, ek)) * step(0.0, ek) * live;
    colour = mix(colour * (1.0 - shadow), roomB(uvB), coverB);
    glow = mix(glow, glowB(uvB), coverB);
  }

  // Rims on the leading edge and on the edge of the next room.
  float rim = edgeRimShape(e0, aa) + edgeRimShape(ek, aa) * 0.7;
  vec3 rimColour = edgeRimColour(colour) * rim * live;
  colour += rimColour * 0.6;
  glow += rimColour;
}`;

/**
 * joins.ringBurst(options)
 *   centre [0.5, 0]   the point the rings grow from, 0..1 from the bottom left
 *   colours ['accent', 'ink', 'paper', 'shade']   up to 5 rings, outermost first: palette keys, CSS colours or THREE.Colors
 *   gap 0.11       width of one ring, as a share of the distance to the far corner
 *   zoom 0.14      how far each room moves in scale about the point
 *   shadow 0.35    darkness of the shadow each sheet drops
 *   edge           { material: 'smooth', amount: 0.016 (a hand-cut wobble), width: 0.02, rim: 4, rimTint: 0.5, rimColour: 'paper' }
 */
export function ringBurst(options = {}) {
  const edge = edgeSetup(options.edge, { material: 'smooth', scale: 1, amount: 0.02, width: 0.02, rim: 4, rimTint: 0.5, rimColour: 'paper' });
  const list = (options.colours || ['accent', 'ink', 'paper', 'shade']).slice(0, MAX_RINGS).map((c) => paletteColour(c));
  const rings = [];
  for (let i = 0; i < MAX_RINGS; i++) rings.push(list[i] ? list[i].colour : new Color());
  const centre = options.centre || [0.5, 0];
  return defineJoin({
    name: 'ringBurst',
    glsl: JOIN_EDGE + GLSL,
    uniforms: {
      ...edge.uniforms,
      uRing: { value: rings },
      uRings: { value: list.length },
      uGap: { value: opt(options.gap, 0.11) },
      uZoom: { value: opt(options.zoom, 0.14) },
      uShadow: { value: opt(options.shadow, 0.35) },
    },
    prepare: chain(edge.prepare, (u, ctx) => {
      u.uJoinCentre.value.set(centre[0], centre[1]);
      const palette = ctx.stage.signals.uniforms;
      list.forEach((entry, i) => { if (entry.name) rings[i].copy(palette[entry.name].value); });
    }),
    dispose: edge.dispose,
  });
}
