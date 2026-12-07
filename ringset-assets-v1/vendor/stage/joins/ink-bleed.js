// Ink bleed. Drops of ink land on the old room and spread through it as ink
// spreads through paper: outward from each drop, faster along the fibres, so
// the edge of every blot is feathered with fine fingers. Just ahead of a blot
// the paper is stained dark; just inside, the ink is still wet and dark, and
// it dries into the new room. A thin wet line of light runs on the edge.
//
// Phone: the same drops and stain, fibres from one read in place of three,
// each picture slides 10% of the screen on a cubic in-out ease.

import { defineJoin } from './define.js';
import { JOIN_EDGE, edgeSetup, opt } from './edge.js';

const GLSL = /* glsl */ `
uniform float uDrops;
uniform float uFibres;
uniform float uStain;
uniform float uWet;
uniform float uZoom;

void join(vec2 uv, float p, out vec3 colour, out vec3 glow) {
  float aspect = joinAspect();
  bool phone = uPhone > 0.5;
  float env = joinEnvelope(p);
  float live = min(env * 8.0, 1.0);
  vec2 at = vec2(uv.x * aspect, uv.y);

  // When the ink arrives here: distance to the nearest drop, plus that drop's own delay.
  vec2 gp = at * uDrops + vec2(0.31, 0.17);
  vec2 gi = floor(gp), gf = fract(gp);
  float arrive = 9.0;
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      vec2 o = vec2(float(x), float(y));
      vec2 id = gi + o;
      vec2 spot = o + 0.15 + 0.7 * hash22(id + 17.0) - gf;
      float delay = hash12(id + 91.0) * 0.42;
      arrive = min(arrive, length(spot) * 0.72 + delay);
    }
  }
  arrive = clamp(arrive / 1.1, 0.0, 1.0);

  // The paper: broad blotting, and two sets of fibres crossing at an angle.
  float blot = edgeGrain(at * 0.6 + 0.4);
  float fibre = edgeGrain(vec2(at.x * 5.5, at.y * 0.6));
  if (!phone) {
    vec2 turned = vec2(at.x * 0.82 + at.y * 0.57, at.y * 0.82 - at.x * 0.57);
    fibre = fibre * 0.6 + edgeGrain(vec2(turned.x * 0.6, turned.y * 5.5) + 0.23) * 0.4;
  }
  float over = uEdgeAmount + uEdgeWidth;
  float front = joinFront(p, over);
  float e = arrive - front + mix(blot, fibre, uFibres) * 2.0 * uEdgeAmount;      // below zero: the next room
  float aa = max(fwidth(e), 1e-4);
  float cut = 1.0 - smoothstep(-aa, aa, e);

  // Counter-motion: the old room pushes in, the new one settles back.
  vec2 uvA = (uv - 0.5) * (1.0 - uZoom * p * p) + 0.5;
  vec2 uvB = (uv - 0.5) * (1.0 - uZoom * (1.0 - p) * (1.0 - p)) + 0.5;
  if (phone) {
    float k = easeInOut(p);
    uvA = uv - vec2(0.0, 0.1 * k);
    uvB = uv + vec2(0.0, 0.1 * (1.0 - k));
  }

  vec3 ca = vec3(0.0), ga = vec3(0.0), cb = vec3(0.0), gb = vec3(0.0);
  vec3 inkTone = mix(uInk, uJoinColour, 0.25);
  if (cut < 1.0) {
    ca = roomA(uvA); ga = glowA(uvA);
    // The stain running ahead of the ink.
    float stain = (1.0 - smoothstep(0.0, uEdgeWidth, e)) * uStain * live;
    ca = mix(ca, ca * inkTone * 1.6 + inkTone * 0.25, stain * stain);
    ga *= 1.0 - stain;
  }
  if (cut > 0.0) {
    cb = roomB(uvB); gb = glowB(uvB);
    // Still wet just inside the edge; it dries into the picture.
    float wet = (1.0 - smoothstep(0.0, uEdgeWidth * 1.6, -e)) * uWet * live;
    cb = mix(cb, inkTone, wet);
    gb *= 1.0 - wet;
  }
  colour = mix(ca, cb, cut);
  glow = mix(ga, gb, cut);
  edgeRim(e, aa, p, colour, glow);
}`;

/**
 * joins.inkBleed(options)
 *   colour 'ink'   tint of the ink: 'ink' | 'accent' | 'fog' | 'paper' | 'shade' | a THREE.Color
 *   drops 2.6      drops per screen height
 *   fibres 0.55    0 = round blots, 1 = the edge follows the fibres only
 *   stain 0.85     darkness of the stain ahead of the ink
 *   wet 0.8        darkness of the wet ink just inside the edge
 *   zoom 0.1       how far each room moves in scale
 *   edge           { material: 'ink', scale: 0.8, amount: 0.1, width: 0.05, rim: 2.5, rimTint: 0.5, rimColour: 'paper' }
 */
export function inkBleed(options = {}) {
  const edge = edgeSetup(options.edge, { material: 'ink', scale: 1, amount: 0.09, width: 0.05, rim: 2.5, rimTint: 0.5, rimColour: 'paper', rimWidth: 0.002 });
  return defineJoin({
    name: 'inkBleed',
    glsl: JOIN_EDGE + GLSL,
    colour: options.colour || 'ink',
    uniforms: {
      ...edge.uniforms,
      uDrops: { value: opt(options.drops, 2.6) },
      uFibres: { value: opt(options.fibres, 0.55) },
      uStain: { value: opt(options.stain, 0.85) },
      uWet: { value: opt(options.wet, 0.8) },
      uZoom: { value: opt(options.zoom, 0.1) },
    },
    prepare: edge.prepare,
    dispose: edge.dispose,
  });
}
