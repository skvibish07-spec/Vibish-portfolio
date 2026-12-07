// Wave sweep. A swell rises up the screen with the next room under it. The
// crest is a few broad waves that travel sideways as it climbs; the cut on the
// crest is hard, and all the softness is in the band around it, where both
// pictures bend as if seen through the lip of the water. Both rooms breathe in
// scale as it passes: the old one pushes in, the new one settles back.
//
// Phone: the same crest and rim, each picture slides 10% of the screen on a
// cubic in-out ease, no bend and no colour split.

import { defineJoin } from './define.js';
import { JOIN_EDGE, edgeSetup, opt } from './edge.js';

const GLSL = /* glsl */ `
uniform float uTilt;
uniform float uZoom;
uniform float uBend;
uniform float uSplit;
uniform float uWaves;

void join(vec2 uv, float p, out vec3 colour, out vec3 glow) {
  float aspect = joinAspect();
  bool phone = uPhone > 0.5;
  bool calm = uReduced > 0.5;
  float env = joinEnvelope(p);
  float tilt = uTilt * aspect;

  float d = uv.y + (uv.x - 0.5) * tilt;
  float over = uEdgeWidth + uEdgeAmount + 0.5 * abs(tilt);
  float front = joinFront(p, over);

  // Two broad swells moving against each other, and a little of the site's grain.
  float x = uv.x * aspect;
  float swell = sin(x * uWaves * 2.0 + p * 5.0) * 0.6 + sin(x * uWaves * 4.3 - p * 3.4 + 1.3) * 0.25;
  float grain = edgeGrain(vec2(x, d) * 0.35 + vec2(p * 0.2, 0.0));
  float e = d - front + (swell * 0.42 + grain * 0.28) * 2.0 * uEdgeAmount;   // below zero: the next room
  float aa = max(fwidth(e), 1e-4);
  float cut = 1.0 - smoothstep(-aa, aa, e);

  // The band around the crest. m drives the zoom, ridge bends the picture.
  float m = 1.0 - smoothstep(-uEdgeWidth, uEdgeWidth, e);
  float band = 1.0 - smoothstep(0.0, uEdgeWidth, abs(e));
  float ridge = -sin(STAGE_PI * clamp(e / uEdgeWidth, -1.0, 1.0));
  vec2 n = normalize(vec2(tilt, 1.0));

  // Counter zoom: the old room pushes in while the new one settles back.
  vec2 uvA = (uv - 0.5) * (1.0 - uZoom * m) + 0.5;
  vec2 uvB = (uv - 0.5) * (1.0 - uZoom * (1.0 - m)) + 0.5;
  vec2 so = vec2(0.0);
  if (phone) {
    float k = easeInOut(p);
    uvA = uv - vec2(0.0, 0.1 * k);
    uvB = uv + vec2(0.0, 0.1 * (1.0 - k));
  } else if (!calm) {
    // The lip of the water: a ridge that magnifies, and ripples trailing behind it in the new room.
    float trail = sin(e * 70.0 + p * 30.0) * smoothstep(-3.0 * uEdgeWidth, 0.0, e) * step(e, 0.0);
    vec2 bend = n * uBend * env * (ridge + trail * 0.35);
    uvA += bend;
    uvB += bend;
    so = n * uSplit * band * env;
  }

  vec3 ca = vec3(0.0), ga = vec3(0.0), cb = vec3(0.0), gb = vec3(0.0);
  if (cut < 1.0) {
    ca = so.y != 0.0 ? vec3(roomA(uvA + so).r, roomA(uvA).g, roomA(uvA - so).b) : roomA(uvA);
    ga = glowA(uvA);
  }
  if (cut > 0.0) {
    cb = so.y != 0.0 ? vec3(roomB(uvB + so).r, roomB(uvB).g, roomB(uvB - so).b) : roomB(uvB);
    gb = glowB(uvB);
  }
  colour = mix(ca, cb, cut);
  glow = mix(ga, gb, cut);

  // Light caught under the crest, then the rim on the crest itself.
  float foam = band * band * step(e, 0.0) * env;
  colour += edgeRimColour(colour) * foam * 0.03;
  edgeRim(e, aa, p, colour, glow);
}`;

/**
 * joins.waveSweep(options)
 *   tilt 0.06     lean of the horizon, times the aspect ratio
 *   zoom 0.2      how far each room breathes in scale
 *   bend 0.03     how far the lip bends the picture
 *   split 0.006   colour split on the crest
 *   waves 2.4     swells across the screen
 *   edge          { material: 'smooth', amount: 0.12, width: 0.22, rim: 5, rimTint: 0.6, rimColour: 'accent' }
 */
export function waveSweep(options = {}) {
  const edge = edgeSetup(options.edge, { material: 'smooth', scale: 1, amount: 0.15, width: 0.22, rim: 5, rimTint: 0.6, rimColour: 'accent' });
  return defineJoin({
    name: 'waveSweep',
    glsl: JOIN_EDGE + GLSL,
    uniforms: {
      ...edge.uniforms,
      uTilt: { value: opt(options.tilt, 0.06) },
      uZoom: { value: opt(options.zoom, 0.2) },
      uBend: { value: opt(options.bend, 0.03) },
      uSplit: { value: opt(options.split, 0.006) },
      uWaves: { value: opt(options.waves, 2.4) },
    },
    prepare: edge.prepare,
    dispose: edge.dispose,
  });
}
