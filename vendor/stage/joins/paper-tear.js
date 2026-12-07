// Paper tear. The old room is a printed sheet that is torn away along a
// ragged diagonal. The print ends on one rough line; the white core of the
// paper runs a little further and ends in fibres. The loose edge lifts toward
// the viewer, so it catches light, bends the print along its lip and drops a
// soft shadow on the new room underneath. The sheet is pulled away while the
// room below settles the other way.
//
// The rip is made from three sizes of the site's grain along the tear, so a
// fibre scan given as `edge.texture` changes the paper.
//
// Phone: the same rip, fibres and shadow, each picture slides 10% of the
// screen on a cubic in-out ease, no bend on the lip.

import { defineJoin } from './define.js';
import { JOIN_EDGE, edgeSetup, opt } from './edge.js';

const GLSL = /* glsl */ `
uniform float uAngle;
uniform float uFibre;
uniform float uShadow;
uniform float uLift;
uniform float uCurl;
uniform float uZoom;

void join(vec2 uv, float p, out vec3 colour, out vec3 glow) {
  float aspect = joinAspect();
  bool phone = uPhone > 0.5;
  bool calm = uReduced > 0.5;
  float env = joinEnvelope(p);
  float live = min(env * 6.0, 1.0);

  // Axes of the tear: n is the way it travels, s runs along it.
  vec2 at = vec2((uv.x - 0.5) * aspect, uv.y - 0.5);
  vec2 n = vec2(sin(uAngle), cos(uAngle));
  vec2 along = vec2(n.y, -n.x);
  float span = abs(n.x) * aspect + abs(n.y);
  float d = dot(at, n) / span + 0.5;                   // 0..1 across the screen, the way the tear travels
  float s = dot(at, along);

  // The rip: a slow wander, a ragged middle and a fine tooth.
  float rip = edgeGrain(vec2(s * 0.12, 0.71)) * 0.5 + edgeGrain(vec2(s * 0.55, 0.11)) * 0.33 + edgeGrain(vec2(s * 3.6, 0.37)) * 0.17;
  // The white core beyond the print: uneven in width, ending in single fibres.
  float core = uFibre * (0.35 + 1.3 * (edgeGrain(vec2(s * 1.9, 0.9)) + 0.5));
  float hair = tnoise(vec2(s * 2.3, 0.33)).b * tnoise(vec2(s * 0.9, 0.67)).b * 2.0;
  float reachOut = core * (0.55 + 0.45 * min(hair, 2.0));

  float shadowReach = 0.05 + uLift * 0.35;
  float over = uEdgeAmount + uFibre * 2.4 + shadowReach + uEdgeWidth;
  float front = joinFront(p, over);
  float e = d - front + rip * 2.0 * uEdgeAmount;       // above zero: the printed sheet. Below: torn away
  float aa = max(fwidth(d), 1e-4);
  float sheet = smoothstep(-aa, aa, e);                // 1 on the print
  float white = (1.0 - sheet) * smoothstep(-aa, aa, e + reachOut);          // 1 on the bare core
  float under = 1.0 - smoothstep(-aa, aa, e + reachOut);                    // 1 where the next room shows

  // The sheet is pulled away the way the tear travels; the room below settles the other way.
  vec2 nUv = vec2(n.x / aspect, n.y);
  vec2 uvA = uv - nUv * uLift * p * p;
  vec2 uvB = (uv - 0.5) * (1.0 - uZoom * (1.0 - p) * (1.0 - p)) + 0.5 + nUv * uLift * 0.4 * (1.0 - p) * (1.0 - p);
  // The lip: the last stretch of the sheet before the rip stands up off the page.
  float lip = (1.0 - smoothstep(0.0, uEdgeWidth, e)) * step(0.0, e) * live;
  if (phone) {
    float k = easeInOut(p);
    uvA = uv - vec2(0.0, 0.1 * k);
    uvB = uv + vec2(0.0, 0.1 * (1.0 - k));
  } else if (!calm) {
    uvA += nUv * lip * lip * uCurl * 0.12;
  }

  vec3 ca = vec3(0.0), ga = vec3(0.0), cb = vec3(0.0), gb = vec3(0.0);
  if (sheet > 0.0) {
    ca = roomA(uvA); ga = glowA(uvA);
    // Light on the rise of the lip, a crease where it leaves the page.
    ca *= 1.0 + uCurl * (lip * lip * 0.9 - joinRim(e - uEdgeWidth, uEdgeWidth * 0.5) * 0.22 * live);
  }
  if (under > 0.0) {
    cb = roomB(uvB); gb = glowB(uvB);
    // The shadow of the lifted edge, deepest right under it.
    float depth = -(e + reachOut);
    float shade = uShadow * (1.0 - smoothstep(0.0, shadowReach, depth)) * live;
    cb = mix(cb, cb * uShade * 0.6, shade);
    gb *= 1.0 - shade;
  }

  // The core: paper white with fibres along the tear, darker where it thins.
  float fibres = 0.82 + 0.18 * tnoise(vec2(s * 3.1, e * 0.5 + 0.2)).b;
  float thin = smoothstep(0.0, max(reachOut, 1e-4), -e);
  vec3 paper = mix(vec3(1.0), uRimColour, uRimTint) * fibres * (1.0 - 0.22 * thin);

  colour = ca * sheet + paper * white + cb * under;
  glow = ga * sheet + gb * under + paper * white * 0.06 * uRimGain * live;
  // A hairline of light where the print breaks.
  float hairline = joinRim(e, uRimWidth + aa) * live;
  colour += paper * hairline * 0.12 * uRimGain;
  glow += paper * hairline * 0.1 * uRimGain;
}`;

/**
 * joins.paperTear(options)
 *   angle 0.38     lean of the tear, in radians from horizontal
 *   fibre 0.022    width of the white core beyond the print, in screen heights
 *   shadow 0.55    darkness of the shadow under the lifted edge
 *   lift 0.14      how far the sheet is pulled away
 *   curl 0.5       how much the lip stands up (light and bend)
 *   zoom 0.08      how far the room below settles
 *   edge           { material: 'paper', scale: 1.3, amount: 0.08, width: 0.036 (depth of the lifted lip), rim: 4, rimTint: 0.25, rimColour: 'paper' (tint of the core) }
 */
export function paperTear(options = {}) {
  const edge = edgeSetup(options.edge, { material: 'paper', scale: 1, amount: 0.09, width: 0.06, rim: 4, rimTint: 0.25, rimColour: 'paper', rimWidth: 0.0025 });
  return defineJoin({
    name: 'paperTear',
    glsl: JOIN_EDGE + GLSL,
    uniforms: {
      ...edge.uniforms,
      uAngle: { value: opt(options.angle, 0.38) },
      uFibre: { value: opt(options.fibre, 0.022) },
      uShadow: { value: opt(options.shadow, 0.55) },
      uLift: { value: opt(options.lift, 0.14) },
      uCurl: { value: opt(options.curl, 0.5) },
      uZoom: { value: opt(options.zoom, 0.08) },
    },
    prepare: edge.prepare,
    dispose: edge.dispose,
  });
}
