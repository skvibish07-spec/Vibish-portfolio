// Noise wash. The next room soaks up through the old one like spray or blown
// sand. A drifting field of the site's grain decides where it lands first, so
// the front is a coast of bays and islands and never a line. The wide band is
// not a blend: it is resolved into grains, so every speck on screen belongs to
// one room or the other. A thin haze of the join colour hangs in the band and
// a lit thread runs along the middle of it.
//
// Phone: the same grains, each picture slides 10% of the screen on a cubic
// in-out ease in place of the zoom.

import { defineJoin } from './define.js';
import { JOIN_EDGE, edgeSetup, opt } from './edge.js';

const GLSL = /* glsl */ `
uniform float uZoom;
uniform float uSpeck;
uniform float uHaze;
uniform float uRise;

void join(vec2 uv, float p, out vec3 colour, out vec3 glow) {
  float aspect = joinAspect();
  bool phone = uPhone > 0.5;
  float env = joinEnvelope(p);
  vec2 at = vec2(uv.x * aspect, uv.y);

  // The usual overshoot, less the part of the screen the direction does not use.
  float over = uEdgeWidth + uEdgeAmount - 0.5 * (1.0 - uRise);
  float front = joinFront(p, over);
  // Two sizes of the site's grain; the large one drifts as the wash climbs.
  float n = edgeGrain(at * 0.5 + vec2(0.13, p * 0.18)) * 0.7 + edgeGrain(at * 1.7 - vec2(p * 0.1, 0.31)) * 0.3;
  // uRise 1: a rising tide. uRise 0: no direction, the field alone decides.
  float pos = mix(0.5, uv.y, uRise);
  float e = pos - front + n * 2.0 * uEdgeAmount;         // below zero: the next room
  float aa = max(fwidth(e), 1e-4);

  // A soft ramp, resolved to specks of a few pixels.
  float ramp = 1.0 - smoothstep(-uEdgeWidth, uEdgeWidth, e);
  float speck = blueNoiseStill(floor(gl_FragCoord.xy / max(uSpeck * uDpr, 1.0))).r;
  float cut = step(speck * 0.998 + 0.001, ramp);
  float band = 1.0 - smoothstep(0.0, uEdgeWidth, abs(e));

  // Counter-motion: the old room pushes in and lifts, the new one settles back.
  vec2 uvA = (uv - 0.5) * (1.0 - uZoom * p * p) + 0.5 - vec2(0.0, 0.3 * uZoom * p * p);
  vec2 uvB = (uv - 0.5) * (1.0 - uZoom * (1.0 - p) * (1.0 - p)) + 0.5 + vec2(0.0, 0.3 * uZoom * (1.0 - p) * (1.0 - p));
  if (phone) {
    float k = easeInOut(p);
    uvA = uv - vec2(0.0, 0.1 * k);
    uvB = uv + vec2(0.0, 0.1 * (1.0 - k));
  }

  if (cut < 0.5) { colour = roomA(uvA); glow = glowA(uvA); }
  else { colour = roomB(uvB); glow = glowB(uvB); }

  // Haze in the band, then the lit thread through the middle of it.
  float live = min(env * 8.0, 1.0);
  colour = mix(colour, uJoinColour, band * band * uHaze * live);
  edgeRim(e, aa, p, colour, glow);
}`;

/**
 * joins.noiseWash(options)
 *   colour 'fog'   the haze in the band: 'fog' | 'paper' | 'ink' | 'accent' | 'shade' | a THREE.Color
 *   zoom 0.12      how far each room moves in scale
 *   speck 2        size of the grains, in CSS pixels
 *   haze 0.22      how much of the join colour hangs in the band
 *   rise 0.55      1 = a rising tide, 0 = no direction (the grain alone decides)
 *   edge           { material: 'noise', scale: 1, amount: 0.3, width: 0.14, rim: 4, rimTint: 0.7, rimColour: 'accent' }
 *                  a large width is mist a quarter of the screen deep; a small one is a torn line
 */
export function noiseWash(options = {}) {
  const edge = edgeSetup(options.edge, { material: 'noise', scale: 1, amount: 0.3, width: 0.14, rim: 4, rimTint: 0.7, rimColour: 'accent', rimWidth: 0.004 });
  return defineJoin({
    name: 'noiseWash',
    glsl: JOIN_EDGE + GLSL,
    colour: options.colour || 'fog',
    uniforms: {
      ...edge.uniforms,
      uZoom: { value: opt(options.zoom, 0.12) },
      uSpeck: { value: opt(options.speck, 2) },
      uHaze: { value: opt(options.haze, 0.22) },
      uRise: { value: opt(options.rise, 0.55) },
    },
    prepare: edge.prepare,
    dispose: edge.dispose,
  });
}
