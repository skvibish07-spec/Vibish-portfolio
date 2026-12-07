// Slanted cut. A diagonal line sweeps up the screen with the next room behind
// it. The line is a hard cut with a jagged, material edge; all the softness is
// in the bands around it: a wide band of colour split, a middle band where the
// picture shifts in blocks, and a bright rim on the line itself. Both rooms
// slide against each other while it passes.
//
// Phone: the same jagged threshold and rim, each picture slides 10% of the
// screen on a cubic in-out ease, and the multi-tap colour split is skipped.

import { defineJoin } from './define.js';
import { toTexture, paletteColour } from './edge.js';

const GLSL = /* glsl */ `
uniform float uSlope;
uniform float uSlide;
uniform float uShift;
uniform float uSplit;
uniform float uRimGain;
uniform float uEdgeNoise;
uniform float uEdgeScale;
uniform vec4 uEdgeMask;
uniform sampler2D uEdgeTex;
uniform float uEdgeUseTex;
uniform float uRimTint;
uniform vec3 uRimColour;

void join(vec2 uv, float p, out vec3 colour, out vec3 glow) {
  float aspect = joinAspect();
  float tilt = uSlope * aspect;
  bool phone = uPhone > 0.5;
  float env = joinEnvelope(p);

  // Where this pixel sits along the sweep: screen height, slanted.
  float s = uv.y + (uv.x - 0.5) * tilt;
  float over = 0.1 + uEdgeNoise + 0.5 * abs(tilt);
  float front = joinFront(p, over);

  // The straight line becomes a jagged threshold. The pattern rides with the
  // line and creeps sideways, so the edge reads as a solid, breaking thing.
  vec2 nuv = vec2(uv.x * aspect * uEdgeScale + p * 0.35, (s - front) * uEdgeScale * 0.6 + 0.21);
  float jag = (uEdgeUseTex > 0.5 ? texture(uEdgeTex, nuv).r : dot(tnoise(nuv), uEdgeMask)) - 0.5;
  float e = s - front + jag * 2.0 * uEdgeNoise;      // below zero: the next room
  float aa = max(fwidth(e), 1e-4);
  float cut = 1.0 - smoothstep(-aa, aa, e);

  // Three ramps that travel with the line. Widths 2.0, 0.9 and 0.2 (the cut).
  float wide = clamp(1.0 - abs(e), 0.0, 1.0);
  float block = clamp(0.5 - e / 0.9, 0.0, 1.0);
  vec2 cell = floor(vec2(uv.x * aspect, s) * 9.0);
  float shard = clamp(block + (hash12(cell) - 0.5) * 0.5, 0.0, 1.0);

  // Counter-motion: the old room rises away as the new one rises into place.
  float slideA = uSlide * p * p;
  float slideB = uSlide * (1.0 - p) * (1.0 - p);
  float shiftA = uShift * shard * env;
  float shiftB = uShift * (1.0 - shard) * env;
  if (phone) {
    float k = easeInOut(p);
    slideA = 0.1 * k; slideB = 0.1 * (1.0 - k);
    shiftA = 0.0; shiftB = 0.0;
  }
  vec2 uvA = uv - vec2(0.0, slideA + shiftA);
  vec2 uvB = uv + vec2(0.0, slideB + shiftB);

  // Colour split across the line, strongest near it, gone at the screen border.
  float border = smoothstep(0.0, 0.08, uv.x) * smoothstep(0.0, 0.08, 1.0 - uv.x) * smoothstep(0.0, 0.08, uv.y) * smoothstep(0.0, 0.08, 1.0 - uv.y);
  float split = phone || uReduced > 0.5 ? 0.0 : uSplit * wide * wide * env * border * (0.5 + blueNoise(gl_FragCoord.xy).r);
  vec2 so = normalize(vec2(tilt, 1.0)) * split;

  vec3 ca = vec3(0.0), ga = vec3(0.0), cb = vec3(0.0), gb = vec3(0.0);
  if (cut < 1.0) {
    ca = split > 0.0 ? vec3(roomA(uvA + so).r, roomA(uvA).g, roomA(uvA - so).b) : roomA(uvA);
    ga = glowA(uvA);
  }
  if (cut > 0.0) {
    cb = split > 0.0 ? vec3(roomB(uvB + so).r, roomB(uvB).g, roomB(uvB - so).b) : roomB(uvB);
    gb = glowB(uvB);
  }
  colour = mix(ca, cb, cut);
  glow = mix(ga, gb, cut);

  // The rim: a hairline on the line, a soft band around it, both written to
  // the bloom output so the edge glows after the join.
  float live = min(env * 8.0, 1.0);
  float rim = joinRim(e, 0.003 + aa) + joinRim(e, 0.035) * 0.22;
  vec3 rimColour = mix(max(colour, vec3(0.04)), uRimColour, uRimTint) * uRimGain;
  colour += rimColour * rim * live * 0.6;
  glow += rimColour * rim * live;
}`;

const EDGES = {
  noise: { mask: [0, 1, 0, 0], scale: 2.6, amount: 0.11 },        // fbm: a torn, drifting edge
  ice: { mask: [0, 0.35, 0, 0.65], scale: 1.7, amount: 0.13 },    // cell edges: shards
  smooth: { mask: [1, 0, 0, 0], scale: 1.4, amount: 0.09 },       // a few broad waves
  paper: { mask: [0.2, 0.55, 0.25, 0], scale: 3.2, amount: 0.1 },  // fbm with white fibres: a torn sheet
  smoke: { mask: [0.7, 0.3, 0, 0], scale: 1.1, amount: 0.14 },     // slow, deep billows
  ink: { mask: [0.3, 0.5, 0, 0.2], scale: 2.1, amount: 0.12 },     // blots with a few veins
  straight: { mask: [0, 0, 0, 0], scale: 1, amount: 0 },
};

/**
 * joins.slantedCut(options)
 *   slope 0.2      tilt of the line, times the aspect ratio
 *   slide 0.4      how far each room slides, in screen heights
 *   shift 0.025    block shift near the line
 *   split 0.012    colour split at the line
 *   rim 6          rim brightness (2 to 10)
 *   rimTint 0.6    0 = the picture's own colour, 1 = the accent colour
 *   edge 'noise'   'noise' | 'ice' | 'smooth' | 'paper' | 'smoke' | 'ink' | 'straight', or the object every join takes:
 *                  { material, scale, amount, texture, rim, rimTint, rimColour } (see edge.js)
 *   edgeAmount, edgeScale   the same numbers as edge.amount and edge.scale
 */
export function slantedCut(options = {}) {
  const asked = typeof options.edge === 'object' && options.edge ? options.edge : { material: options.edge };
  const edge = EDGES[asked.material || 'noise'] || EDGES.noise;
  const made = asked.texture ? toTexture(asked.texture) : null;
  const rim = paletteColour(asked.rimColour, 'accent');
  const pick = (...values) => values.find((v) => v != null);
  return defineJoin({
    name: 'slantedCut',
    glsl: GLSL,
    uniforms: {
      uSlope: { value: options.slope == null ? 0.2 : options.slope },
      uSlide: { value: options.slide == null ? 0.4 : options.slide },
      uShift: { value: options.shift == null ? 0.025 : options.shift },
      uSplit: { value: options.split == null ? 0.012 : options.split },
      uRimGain: { value: pick(asked.rim, options.rim, 6) },
      uRimTint: { value: pick(asked.rimTint, options.rimTint, 0.6) },
      uRimColour: { value: rim.colour },
      uEdgeNoise: { value: pick(asked.amount, options.edgeAmount, edge.amount) },
      uEdgeScale: { value: pick(asked.scale, options.edgeScale, edge.scale) },
      uEdgeMask: { value: edge.mask },
      uEdgeTex: { value: made ? made.texture : toTexture(null).texture },
      uEdgeUseTex: { value: made ? 1 : 0 },
    },
    // The rim follows the live palette.
    prepare: (uniforms, { stage }) => { if (rim.name) uniforms.uRimColour.value.copy(stage.signals.uniforms[rim.name].value); },
    dispose: () => { if (made && made.owned) made.texture.dispose(); },
  });
}
