// The dissolve order, as a string with no imports, so the materials library and
// the particle pool read exactly the same numbers (particles/dissolve.js has the
// JavaScript twin of this function).

export const DISSOLVE_GLSL = /* glsl */ `
#ifndef STAGE_DISSOLVE
#define STAGE_DISSOLVE
uniform sampler2D uDissolveNoise;
uniform vec4 uDissolve;       // x progress 0..1, y band width, z noise scale, w share of the sweep (0 = noise only)
uniform vec4 uDissolveAxis;   // xyz sweep direction over the object's length along it, w offset
uniform vec3 uDissolveEdge;   // colour of the thinning edge
// 0..1 for every point of the object, in its own space: the order in which it goes.
float dissolveOrder(vec3 p) {
  vec3 q = p * uDissolve.z;
  float a = texture(uDissolveNoise, q.xy * 0.37 + q.z * vec2(0.11, 0.23)).r;
  float b = texture(uDissolveNoise, q.yz * 0.53 + q.x * vec2(0.19, 0.07) + 0.5).r;
  float n = clamp(((a + b) * 0.5 - 0.5) * 1.9 + 0.5, 0.0, 1.0);      // stretched so it spans 0..1
  float sweep = clamp(dot(p, uDissolveAxis.xyz) + uDissolveAxis.w, 0.0, 1.0);
  return mix(n, sweep, uDissolve.w);
}
// Everything whose order is below the front is gone. Nothing at progress 0, everything at 1.
float dissolveFront() { return uDissolve.x * 1.02 - 0.01; }
#endif
`;
