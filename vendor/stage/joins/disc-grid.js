// Disc grid. The next room arrives as rows of round lenses, packed like a
// honeycomb, that swell until they close over the old room. Each disc is a
// small dome of glass: it magnifies what it shows and carries a bright ring.
// The discs open in a wave that climbs the screen with the middle leading; a
// logo or any grey picture can be given so the discs under it open first.
//
// Phone: the same discs and rings, each picture slides 10% of the screen on a
// cubic in-out ease, no magnifying.

import { defineJoin } from './define.js';
import { JOIN_EDGE, edgeSetup, toTexture, opt } from './edge.js';

const GLSL = /* glsl */ `
uniform float uCells;
uniform float uBulge;
uniform float uJitter;
uniform float uDome;
uniform float uSlide;
uniform sampler2D uLead;
uniform float uLeadAmount;

void join(vec2 uv, float p, out vec3 colour, out vec3 glow) {
  float aspect = joinAspect();
  bool phone = uPhone > 0.5;
  float env = joinEnvelope(p);
  float live = min(env * 4.0, 1.0);

  // Honeycomb packing: two offset lattices, keep the nearer centre. Discs touch at radius 0.5
  // and fill their hexagon at 0.577.
  vec2 at = vec2(uv.x * aspect, uv.y) * uCells;
  const vec2 s = vec2(1.0, 1.7320508);
  vec2 ha = mod(at, s) - s * 0.5;
  vec2 hb = mod(at - s * 0.5, s) - s * 0.5;
  vec2 g = dot(ha, ha) < dot(hb, hb) ? ha : hb;
  float rr = length(g);
  vec2 centre = (at - g) / uCells;
  vec2 cuv = vec2(centre.x / aspect, centre.y);
  vec2 id = floor((at - g) / vec2(0.5, 0.8660254) + 0.5);

  // When this disc starts: its height, a dome across the width so the middle leads,
  // a little chance, the site's grain, and a head start under the logo.
  float lead = cuv.y + uDome * pow(abs(cuv.x - 0.5) * 2.0, 2.0) + uJitter * hash12(id + 23.0);
  lead += (edgeGrain(centre * 0.6) + 0.5) * uEdgeAmount;
  lead /= 1.0 + uDome + uJitter + uEdgeAmount;
  if (uLeadAmount > 0.0) lead -= texture(uLead, cuv).r * uLeadAmount;
  lead = clamp(lead, 0.0, 1.0);

  float over = uEdgeWidth + uEdgeAmount;
  float front = joinFront(p, over);
  float grow = clamp((front - lead) / uEdgeWidth, 0.0, 1.0);
  float radius = grow * 0.61;
  float e = rr - radius;                               // below zero: inside the disc (the next room)
  float aa = max(fwidth(rr), 1e-4);
  float cut = (1.0 - smoothstep(-aa, aa, e)) * step(1e-4, grow);

  // Counter-motion: the old room slides up and away, the new one rises into place.
  vec2 uvA = uv - vec2(0.0, uSlide * p * p);
  vec2 uvB = uv + vec2(0.0, uSlide * (1.0 - p) * (1.0 - p));
  if (phone) {
    float k = easeInOut(p);
    uvA = uv - vec2(0.0, 0.1 * k);
    uvB = uv + vec2(0.0, 0.1 * (1.0 - k));
  } else {
    // Each disc is a dome: it pulls its picture toward its centre. The dome flattens as discs merge.
    vec2 nrm = g / max(radius, 1e-3);
    float z = sqrt(max(1.0 - min(dot(nrm, nrm), 1.0), 0.0));
    float dome = 1.0 - smoothstep(0.42, 0.577, radius);
    vec2 pull = nrm * (1.0 - z) * uBulge * dome * live;
    uvB -= vec2(pull.x / aspect, pull.y);
    // The old room is squeezed between the discs.
    vec2 away = rr > 1e-4 ? g / rr : vec2(0.0);
    vec2 squeeze = away * uBulge * 0.35 * smoothstep(0.0, 0.5, radius) * (1.0 - smoothstep(0.0, 0.25, e)) * live;
    uvA += vec2(squeeze.x / aspect, squeeze.y);
  }

  vec3 ca = vec3(0.0), ga = vec3(0.0), cb = vec3(0.0), gb = vec3(0.0);
  if (cut < 1.0) { ca = roomA(uvA); ga = glowA(uvA); }
  if (cut > 0.0) { cb = roomB(uvB); gb = glowB(uvB); }
  colour = mix(ca, cb, cut);
  glow = mix(ga, gb, cut);

  // A thin shadow outside each disc, a lit crescent inside it, and the ring. All fade as discs merge.
  float open = step(1e-4, grow) * (1.0 - smoothstep(0.5, 0.6, radius));
  colour *= 1.0 - 0.28 * open * (1.0 - smoothstep(0.0, 0.07, e)) * step(0.0, e);
  float crescent = joinRim(e + 0.05, 0.05) * clamp(dot(rr > 1e-4 ? g / rr : vec2(0.0), vec2(-0.5, 0.86)), 0.0, 1.0);
  vec3 rimColour = edgeRimColour(colour);
  float ring = (joinRim(e, uRimWidth * uCells * 2.0 + aa) + crescent * 0.35) * open;
  colour += rimColour * ring * 0.6;
  glow += rimColour * ring;
}`;

/**
 * joins.discGrid(options)
 *   cells 6        discs per screen height
 *   bulge 0.05     how strongly each disc magnifies
 *   jitter 0.12    chance in the order the discs open
 *   dome 0.3       how far the middle of the screen leads the sides
 *   slide 0.1      how far each room slides, in screen heights
 *   logo           a grey picture (texture, canvas, image): discs under its bright parts open first
 *   logoLead 0.5   how much head start the logo gives
 *   edge           { material: 'noise', amount: 0.1, width: 0.34 (how long a disc takes to grow), rim: 5, rimTint: 0.6, rimColour: 'accent' }
 */
export function discGrid(options = {}) {
  const edge = edgeSetup(options.edge, { material: 'noise', scale: 1, amount: 0.1, width: 0.34, rim: 5, rimTint: 0.6, rimColour: 'accent' });
  const logo = options.logo ? toTexture(options.logo, { repeat: false }) : null;
  return defineJoin({
    name: 'discGrid',
    glsl: JOIN_EDGE + GLSL,
    uniforms: {
      ...edge.uniforms,
      uCells: { value: opt(options.cells, 6) },
      uBulge: { value: opt(options.bulge, 0.05) },
      uJitter: { value: opt(options.jitter, 0.12) },
      uDome: { value: opt(options.dome, 0.3) },
      uSlide: { value: opt(options.slide, 0.1) },
      uLead: { value: logo ? logo.texture : edge.uniforms.uEdgeTex.value },
      uLeadAmount: { value: logo ? opt(options.logoLead, 0.5) : 0 },
    },
    prepare: edge.prepare,
    dispose() { edge.dispose(); if (logo && logo.owned) logo.texture.dispose(); },
  });
}
