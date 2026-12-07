// Lines then colour. The old room drains to a line drawing of itself on the
// paper colour. A ragged, glowing front crosses the drawing, and behind it the
// new room is also a drawing at first, which then fills with its colour. Both
// drawings are made from the live pictures, so every line is in register.
//
// Phone: the same drawings and front, lines from one read in place of three,
// each picture slides 10% of the screen on a cubic in-out ease.

import { defineJoin } from './define.js';
import { JOIN_EDGE, edgeSetup, opt } from './edge.js';

const GLSL = /* glsl */ `
uniform float uGain;
uniform float uZoom;
uniform float uLean;
uniform float uKeep;
uniform float uLineInk;

// Ink strength at a point of each room, from the change in brightness around it.
float linesA(vec2 uv, vec3 c, float gain, bool cheap) {
  float l = luma(c);
  if (cheap) return clamp(fwidth(l) * gain, 0.0, 1.0);
  vec2 px = 1.25 / uResolution;
  return clamp((abs(luma(roomA(uv + vec2(px.x, 0.0))) - l) + abs(luma(roomA(uv + vec2(0.0, px.y))) - l)) * gain, 0.0, 1.0);
}
float linesB(vec2 uv, vec3 c, float gain, bool cheap) {
  float l = luma(c);
  if (cheap) return clamp(fwidth(l) * gain, 0.0, 1.0);
  vec2 px = 1.25 / uResolution;
  return clamp((abs(luma(roomB(uv + vec2(px.x, 0.0))) - l) + abs(luma(roomB(uv + vec2(0.0, px.y))) - l)) * gain, 0.0, 1.0);
}

void join(vec2 uv, float p, out vec3 colour, out vec3 glow) {
  float aspect = joinAspect();
  bool phone = uPhone > 0.5;
  bool calm = uReduced > 0.5;
  float env = joinEnvelope(p);
  vec2 at = vec2(uv.x * aspect, uv.y);

  // How far each room has drained: the old one is all lines by the middle, the new one fills late.
  float drainA = smoothstep(0.0, 0.5, p);
  float drainB = smoothstep(0.2, 0.8, 1.0 - p);

  // The front: screen height leaning across the width near the middle, a slow drift of the
  // site's grain and a finer layer whose strength breathes.
  float over = uEdgeAmount + uEdgeWidth + 0.5 * abs(uLean);
  float front = joinFront(p, over);
  float breath = calm ? 0.75 : 0.75 + 0.25 * sin(uTime * 0.7);
  float pos = uv.y + (uv.x - 0.5) * uLean * sin(STAGE_PI * uv.y);
  float n = edgeGrain(at * 0.45 + vec2(p * 0.2, 0.0)) * 0.55 + edgeGrain(at * 2.1 + vec2(0.37, -p * 0.12)) * 0.45 * breath;
  float e = pos - front + n * 2.0 * uEdgeAmount;         // below zero: the next room
  float aa = max(fwidth(e), 1e-4);
  float cut = 1.0 - smoothstep(-5.0 * aa, 5.0 * aa, e);

  // Both pictures move a tenth in scale, against each other.
  vec2 uvA = (uv - 0.5) * (1.0 - uZoom * p) + 0.5;
  vec2 uvB = (uv - 0.5) * (1.0 - uZoom * (1.0 - p)) + 0.5;
  if (phone) {
    float k = easeInOut(p);
    uvA = uv - vec2(0.0, 0.1 * k);
    uvB = uv + vec2(0.0, 0.1 * (1.0 - k));
  }

  vec3 ca = vec3(0.0), ga = vec3(0.0), cb = vec3(0.0), gb = vec3(0.0);
  if (cut < 1.0) {
    ca = roomA(uvA); ga = glowA(uvA);
    if (drainA > 0.0) {
      float ink = linesA(uvA, ca, mix(5.0, 10.0, p) * uGain, phone);
      vec3 drawn = mix(mix(uPaper, ca, uKeep), uInk, ink * uLineInk);
      ca = mix(ca, drawn, drainA);
      ga *= 1.0 - drainA;
    }
  }
  if (cut > 0.0) {
    cb = roomB(uvB); gb = glowB(uvB);
    if (drainB > 0.0) {
      float ink = linesB(uvB, cb, mix(5.0, 10.0, 1.0 - p) * uGain, phone);
      vec3 drawn = mix(mix(uPaper, cb, uKeep), uInk, ink * uLineInk);
      cb = mix(cb, drawn, drainB);
      gb *= 1.0 - drainB;
    }
  }
  colour = mix(ca, cb, cut);
  glow = mix(ga, gb, cut);

  // The front burns: the drawing chars just ahead of it, an ember band cools behind it in the
  // new room, and a hairline at full strength sits on the line itself.
  float live = min(env * 8.0, 1.0);
  float ahead = (1.0 - smoothstep(0.0, uEdgeWidth * 0.5, e)) * step(0.0, e) * live;
  float ember = (1.0 - smoothstep(0.0, uEdgeWidth, -e)) * step(e, 0.0) * live;
  vec3 hot = mix(colour, uRimColour, uRimTint);
  colour = mix(colour, mix(uInk, uRimColour, 0.3), ahead * ahead * 0.8);
  colour = mix(colour, hot, ember * ember * 0.7);
  glow += hot * ember * ember * 0.35;
  edgeRim(e, aa * 2.0, p, colour, glow);
}`;

/**
 * joins.linesThenColour(options)
 *   gain 1         line strength (the engine runs it from 5 to 10 times the brightness change)
 *   zoom 0.1       how far each room moves in scale
 *   lean 0.25      how far the front leans across the width near the middle
 *   keep 0.1       how much of the picture's colour stays in the drawing
 *   ink 0.85       darkness of the lines
 *   edge           { material: 'noise', scale: 1, amount: 0.16, width: 0.07, rim: 8, rimTint: 0.75, rimColour: 'accent' }
 */
export function linesThenColour(options = {}) {
  const edge = edgeSetup(options.edge, { material: 'noise', scale: 1, amount: 0.16, width: 0.07, rim: 8, rimTint: 0.75, rimColour: 'accent' });
  return defineJoin({
    name: 'linesThenColour',
    glsl: JOIN_EDGE + GLSL,
    uniforms: {
      ...edge.uniforms,
      uGain: { value: opt(options.gain, 1) },
      uZoom: { value: opt(options.zoom, 0.1) },
      uLean: { value: opt(options.lean, 0.25) },
      uKeep: { value: opt(options.keep, 0.1) },
      uLineInk: { value: opt(options.ink, 0.85) },
    },
    prepare: edge.prepare,
    dispose: edge.dispose,
  });
}
