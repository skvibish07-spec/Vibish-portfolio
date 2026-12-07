// The two-axis fog patch: every material can take it in its `fog` option.
//
// Two factors, view distance and height (measured from the camera), each with near, far and
// strength, plus how much of the haze is the object's own colour: near things haze in their
// own tint, far things arrive at the world fog colour. The fog colour is the backdrop token:
// by default the palette's fog colour; pass the room's own background word when it differs
// (the gate compares the two).

import { Vector3, Vector4 } from '../lib/three.module.min.js';
import { colour, resolve } from './shared.js';

const GLSL = /* glsl */ `
uniform vec3 uFogDist;     // near, far, strength
uniform vec3 uFogHigh;     // bottom (full fog), top (no fog), strength
uniform vec3 uFogColour;
uniform vec4 uFogMix;      // world share of the haze colour, heights from the camera (0 or 1), band width, unused
float matFog(Geo g, inout vec3 c) {
  // A blue-noise offset on both inputs breaks the bands before the lookups.
  float jit = blueNoiseStill(gl_FragCoord.xy).g - 0.5;
  float dist = length(g.viewPos) + jit * (uFogDist.y - uFogDist.x) * 0.012;
  float height = g.world.y - cameraPosition.y * uFogMix.y + jit * (uFogHigh.y - uFogHigh.x) * 0.012;
  vec3 d = uFogDist, h = uFogHigh;
  if (uFogMix.z > 0.0) d.z *= 1.0 - smoothstep(uFogDist.x, uFogDist.y + uFogMix.z, dist);   // a band of mist, clear again beyond it
  float amount = fogAmount(dist, height, d, h);
  vec3 haze = mix(mix(c, uFogColour, uFogMix.x), uFogColour, amount);
  c = applyFog(c, haze, amount, gl_FragCoord.xy);
  return clamp(max(amount, uVeil), 0.0, 1.0);
}
`;

/**
 * materials.fog(stage?, { near 8, far 60, strength 0.95, bottom -2, top 2, heightStrength 0.5, own 0.3, relative true, band 0, colour 'fog' })
 *   near, far, strength          by view distance
 *   bottom, top, heightStrength  by height: full at `bottom`, gone at `top`
 *   own        0..1, how much of the haze near the camera is the object's own colour
 *   relative   true: heights are measured from the camera
 *   band       above 0: the distance fog is a band this wide, clear beyond it
 *   colour     the backdrop token: 'fog' (default), 'paper', 'ink', 'accent', 'shade', or a colour
 * Returns a patch for the `fog` option of any material; one patch can be shared by many.
 * `patch.set({ near, far, ... })` changes it later (animate the numbers along the camera path).
 */
export function fog(a, b) {
  const [stage, o] = resolve(a, b);
  const uniforms = {
    uFogDist: { value: new Vector3(o.near == null ? 8 : o.near, o.far == null ? 60 : o.far, o.strength == null ? 0.95 : o.strength) },
    uFogHigh: { value: new Vector3(o.bottom == null ? -2 : o.bottom, o.top == null ? 2 : o.top, o.heightStrength == null ? 0.5 : o.heightStrength) },
    uFogColour: colour(stage, o.colour, 'fog'),
    uFogMix: { value: new Vector4(1 - (o.own == null ? 0.3 : o.own), o.relative === false ? 0 : 1, o.band || 0, 0) },
  };
  return {
    patch: true, kind: 'fog', glsl: GLSL, uniforms,
    set(v = {}) {
      const d = uniforms.uFogDist.value, h = uniforms.uFogHigh.value, m = uniforms.uFogMix.value;
      if (v.near != null) d.x = v.near; if (v.far != null) d.y = v.far; if (v.strength != null) d.z = v.strength;
      if (v.bottom != null) h.x = v.bottom; if (v.top != null) h.y = v.top; if (v.heightStrength != null) h.z = v.heightStrength;
      if (v.own != null) m.x = 1 - v.own; if (v.band != null) m.z = v.band;
      stage.invalidate();
      return this;
    },
  };
}
