// Fade through colour. A complete change of scene hidden inside a flat colour
// the visitor already sees (the fog colour by default). The colour does not
// fade in evenly: it rises as a band with two ragged, bright fronts. The
// leading front covers the old room; the trailing front, a little behind it,
// drains the colour off the new room. Every pixel goes old room, flat colour,
// new room, so the cut itself is never seen.
//
// `band` is the height of the flat colour between the two fronts, in screen
// heights. 0.3 (the default) is a travelling band with both rooms on screen
// around it. 1.6 or more is a full cover: the whole screen is flat for a
// moment and only one room draws at a time.
//
// Both rooms' fog is pushed toward the colour through uVeil as their front
// approaches, so the band grows out of the picture instead of sliding over it.
//
// Phone: the same band, each picture slides 10% of the screen on a cubic
// in-out ease in place of the zoom.

import { defineJoin } from './define.js';
import { JOIN_EDGE, edgeSetup } from './edge.js';

const GLSL = /* glsl */ `
uniform float uWash;
uniform float uSoft;
uniform float uZoom;
uniform float uGap;

void join(vec2 uv, float p, out vec3 colour, out vec3 glow) {
  float aspect = joinAspect();
  bool phone = uPhone > 0.5;
  // Two linear clocks from the one progress number; the second runs uGap behind.
  float ka = clamp(p * (1.0 + uGap), 0.0, 1.0);            // 1: the old room is fully the colour
  float kc = clamp(p * (1.0 + uGap) - uGap, 0.0, 1.0);     // 1: the new room is fully clear

  // A few broad waves on the fronts, drifting as they climb.
  float n = edgeGrain(vec2(uv.x * aspect, uv.y) * 0.9 + vec2(0.17, p * 0.3));
  float pos = uv.y + n * 2.0 * uWash;
  float over = uSoft + uWash;
  float fa = joinFront(ka, over);
  float fb = joinFront(kc, over);
  float covered = 1.0 - smoothstep(fa - uSoft, fa + uSoft, pos);   // 1 where the colour has covered the old room
  float cleared = 1.0 - smoothstep(fb - uSoft, fb + uSoft, pos);   // 1 where the new room is clear

  // Counter-motion: the old room pushes in while the new one settles back.
  vec2 uvA = (uv - 0.5) * (1.0 - uZoom * ka) + 0.5;
  vec2 uvB = (uv - 0.5) * (1.0 - uZoom * 0.6 * (1.0 - kc)) + 0.5;
  if (phone) {
    float k = easeInOut(p);
    uvA = uv - vec2(0.0, 0.1 * k);
    uvB = uv + vec2(0.0, 0.1 * (1.0 - k));
  }

  vec3 a = uJoinColour, ga = vec3(0.0), b = uJoinColour, gb = vec3(0.0);
  if (covered < 1.0 && ka < 1.0) { a = roomA(uvA); ga = glowA(uvA); }
  if (cleared > 0.0 && kc > 0.0) { b = roomB(uvB); gb = glowB(uvB); }
  colour = mix(mix(a, uJoinColour, covered), b, cleared);
  glow = mix(ga * (1.0 - covered), gb, cleared);

  // A bright lip on each front, so the band reads as something passing.
  float lipA = joinRim(pos - fa, uSoft * 0.6) * joinEnvelope(ka);
  float lipB = joinRim(pos - fb, uSoft * 0.6) * joinEnvelope(kc);
  float lip = (lipA + lipB * 0.7) * (uReduced > 0.5 ? 0.0 : 1.0);
  vec3 lipColour = mix(uJoinColour, uRimColour, uRimTint) * uRimGain;
  colour += lipColour * lip * 0.3;
  glow += lipColour * lip * 0.45;
}`;

/**
 * joins.fadeThroughColour(options)
 *   colour 'fog'   'fog' | 'paper' | 'ink' | 'accent' | 'shade' | a THREE.Color made with sceneColor()
 *   band 0.3       height of the flat colour between the two fronts, in screen heights (1.6+ = full cover)
 *   wash 0.12      height of the waves on the fronts
 *   soft 0.14      softness of the fronts (large = mist, small = torn line)
 *   zoom 0.2       how far the old room pushes in
 *   rim 3          brightness of the lip on each front
 *   rimTint 0.5    0 = the join colour, 1 = the rim colour
 *   rimColour 'accent'   'accent' | 'paper' | 'ink' | 'shade' | 'fog': what the lip is tinted with
 *   veil           0..1 how far each room's own fog is pushed to the colour (0.35; 1 for a full cover)
 *   edge           the object every join takes (see edge.js). Here amount = wash, width = soft, and
 *                  rim, rimTint and rimColour are the same options as above.
 */
export function fadeThroughColour(options = {}) {
  const edge = edgeSetup(options.edge, {
    material: 'noise', scale: 1,
    amount: options.wash == null ? 0.12 : options.wash,
    width: options.soft == null ? 0.14 : options.soft,
    rim: options.rim == null ? 3 : options.rim,
    rimTint: options.rimTint == null ? 0.5 : options.rimTint,
    rimColour: options.rimColour || 'accent',
  });
  const wash = edge.values.amount;
  const soft = edge.values.width;
  const band = options.band == null ? 0.3 : Math.max(options.band, 0);
  const gap = band / (1 + 2 * (soft + wash));
  const veil = options.veil == null ? (band >= 1.5 ? 1 : 0.35) : options.veil;
  const sm = (x) => { x = Math.min(Math.max(x, 0), 1); return x * x * (3 - 2 * x); };
  return defineJoin({
    name: 'fadeThroughColour',
    glsl: JOIN_EDGE + GLSL,
    colour: options.colour || 'fog',
    uniforms: {
      ...edge.uniforms,
      uWash: { value: wash },
      uSoft: { value: soft },
      uZoom: { value: options.zoom == null ? 0.2 : options.zoom },
      uGap: { value: gap },
    },
    // The lip follows the live palette.
    prepare: edge.prepare,
    dispose: edge.dispose,
    // A room whose share of the screen is zero is not drawn.
    needs: (p) => ({ a: p * (1 + gap) < 1, b: p * (1 + gap) - gap > 0 }),
    veil: (p) => [sm(p * (1 + gap)) * veil, (1 - sm(p * (1 + gap) - gap)) * veil],
  });
}
