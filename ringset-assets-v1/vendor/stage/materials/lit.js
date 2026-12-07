// The analytic studio material: key, fill and rim from formulas, reflections from an
// environment function. No light objects.
//
// What it keeps to, from the study:
//   - roughness = min(max(r, 0.0525) + largest screen-space change of the geometric normal, 1)
//   - normal maps work without stored tangents (the frame comes from screen derivatives)
//   - the unlit side goes to a tinted shade (hue - 0.02, value x 0.5), mixed in, never multiplied
//   - no lit term reaches black

import { Vector3, Vector4 } from '../lib/three.module.min.js';
import { build, colour, resolve, unit3 } from './shared.js';
import { envOf } from './env.js';

const HEAD = /* glsl */ `
#define STAGE_LIT 1
uniform vec3 uKeyFrom;
uniform vec3 uFillFrom;
uniform vec3 uKeyColour;
uniform vec3 uFillColour;
uniform vec3 uRimColour;
uniform vec3 uShadeColour;
uniform vec3 uSheenColour;
uniform vec4 uLitMix;     // ambient, key, fill, rim
uniform vec4 uLitShape;   // metal, rim power, sheen, wrap
uniform vec4 uLitMore;    // follow the camera, shade from the surface colour, highlight to bloom, reflection strength
uniform float uLitShine;
uniform float uLitNear;
`;

const BODY = /* glsl */ `
vec3 materialMain(Geo g, Surface s, inout vec3 glow, inout float alpha) {
  vec3 n = stageWorldDir(g.n), v = stageWorldDir(g.v);
  vec3 key = uLitMore.x > 0.5 ? stageWorldDir(uKeyFrom) : uKeyFrom;
  vec3 fill = uLitMore.x > 0.5 ? stageWorldDir(uFillFrom) : uFillFrom;
  float rough = stageRough(s.rough, g);
  float metal = uLitShape.x;

  // Diffuse: the light picks a place between the tinted shade and the surface colour.
  vec3 shade = mix(uShadeColour, shadeOf(s.colour), uLitMore.y);
  float ndl = dot(n, key);
  float kd = clamp((ndl + uLitShape.w) / (1.0 + uLitShape.w), 0.0, 1.0);
  // The key is a soft box close to the object, not a far sun: the side nearer to it is brighter, even on a flat face.
  vec3 keyView = uLitMore.x > 0.5 ? uKeyFrom : normalize((viewMatrix * vec4(uKeyFrom, 0.0)).xyz);
  kd *= clamp(1.0 + uLitNear * dot(g.offset, keyView), 0.55, 1.5);
  float fd = clamp(dot(n, fill) * 0.5 + 0.5, 0.0, 1.0);
  vec3 light = vec3(uLitMix.x) + uKeyColour * (uLitMix.y * kd) + uFillColour * (uLitMix.z * fd);
#ifdef LIT_ENV_DIFFUSE
  light += envMain(n, 1.0) * LIT_ENV_DIFFUSE;
#endif
  float amount = max(light.r, max(light.g, light.b));
  vec3 tint = light / max(amount, 1e-4);
  float t = pow(clamp(amount, 0.0, 1.0), 1.3);
  vec3 body = mix(shade, s.colour * tint, t) * (1.0 + max(amount - 1.0, 0.0) * 0.6);

  // One highlight from the key, its width set by roughness.
  vec3 f0 = mix(vec3(0.04), s.colour, metal);
  vec3 h = normalize(key + v);
  float ndh = clamp(dot(n, h), 0.0, 1.0), vdh = clamp(dot(v, h), 0.0, 1.0);
  float a = max(rough * rough, 0.006);
  float d = ndh * ndh * (a * a - 1.0) + 1.0;
  float lobe = a * a / (STAGE_PI * d * d);
  vec3 fresnel = f0 + (1.0 - f0) * pow(1.0 - vdh, 5.0);
  vec3 spec = uKeyColour * fresnel * min(lobe * 0.25, 24.0) * smoothstep(-0.05, 0.25, ndl) * (uLitMix.y * uLitShine);

  // Reflection of the material's own environment; strong at grazing angles on anything that is not metal.
  vec3 refl = vec3(0.0);
#ifdef LIT_ENV
  float grazing = pow(1.0 - g.ndv, 5.0);
  vec3 fe = f0 + (max(vec3(1.0 - rough), f0) - f0) * grazing;
  refl = envMain(reflect(-v, n), rough) * fe * uLitMore.w;
#endif

  vec3 c = body * (1.0 - metal) + shade * (0.14 * metal) + refl + spec;

  // Rim: the third colour, strongest away from the key and broken into patches.
  float rim = pow(1.0 - g.ndv, uLitShape.y) * uLitMix.w * (0.35 + 0.65 * clamp(0.5 - 0.5 * ndl, 0.0, 1.0));
  rim *= 0.55 + 0.45 * smoothstep(0.3, 0.7, stageVary(g.local * 1.9 + 5.3));
  c += uRimColour * rim * mix(vec3(1.0), s.colour + 0.2, 0.5);
  // Sheen: cloth and powder go pale toward the edge.
  c = mix(c, uSheenColour, pow(1.0 - g.ndv, 3.0) * uLitShape.z);
  c = max(c, shade * 0.3);
  glow += (spec + refl * step(1.0, luma(refl))) * uLitMore.z;
  return c;
}`;

/**
 * materials.lit(stage?, options)
 *   base        colour                                                    default 'paper'
 *   roughness   0..1                                                      default 0.5
 *   metal       0..1 (reflections take the base colour)                   default 0
 *   key         { from [-0.5, 0.65, 0.6], colour, strength 0.74 }
 *   fill        { from [0.7, -0.2, 0.5], colour, strength 0.16 }
 *   rim         { colour, strength 0.35, power 3 }
 *   ambient     0.12
 *   wrap        0.3 (how far the key reaches round the form)
 *   shade       'auto' (hue - 0.02, value x 0.5 of the surface colour) or a colour
 *   sheen       0..1, with sheenColour: a pale edge for cloth                default 0
 *   env         'studio' (default) | 'ramp' | 'strips' 'softbox' 'dots' 'top' 'window' 'horizon' | envStudio() envRamp() paintEnv() | false
 *   reflect     strength of the reflection                                default 1
 *   shine       strength of the key highlight                             default 2.5
 *   near        how close the key is: brightness falls off across the object, flat faces included   default 0.22
 *   envDiffuse  0..1, tint the ambient light with the environment         default 0
 *   follow      true: lights ride with the camera (authored highlights)   default false (fixed in the room)
 *   highlights  share of the highlight sent to bloom                      default 0
 *   plus the options every material takes
 */
export function lit(a, b) {
  const [stage, o] = resolve(a, b);
  const key = o.key || {}, fill = o.fill || {}, rim = o.rim === false ? { strength: 0 } : (o.rim || {});
  const auto = o.shade == null || o.shade === 'auto';
  const uniforms = {
    uKeyFrom: { value: unit3(key.from, [-0.5, 0.65, 0.6]) },
    uFillFrom: { value: unit3(fill.from, [0.7, -0.2, 0.5]) },
    uKeyColour: colour(stage, key.colour, ['paper', '#ffffff', 0.7]),
    uFillColour: colour(stage, fill.colour, ['paper', '#bcd0ff', 0.45]),
    uRimColour: colour(stage, rim.colour, ['paper', 'accent', 0.35]),
    uShadeColour: colour(stage, auto ? 'shade' : o.shade),
    uSheenColour: colour(stage, o.sheenColour, ['paper', '#ffffff', 0.5]),
    uLitMix: { value: new Vector4(o.ambient == null ? 0.12 : o.ambient, key.strength == null ? 0.74 : key.strength, fill.strength == null ? 0.16 : fill.strength, rim.strength == null ? 0.35 : rim.strength) },
    uLitShape: { value: new Vector4(o.metal || 0, rim.power == null ? 3 : rim.power, o.sheen || 0, o.wrap == null ? 0.3 : o.wrap) },
    uLitShine: { value: o.shine == null ? 2.5 : o.shine },
    uLitNear: { value: o.near == null ? 0.22 : o.near },
    uLitMore: { value: new Vector4(o.follow ? 1 : 0, auto ? 1 : 0, o.highlights || 0, o.reflect == null ? 1 : o.reflect) },
  };
  const defines = {};
  const owns = [];
  let pre = '';
  if (o.env !== false) {
    const env = envOf(stage, o.env);
    defines.LIT_ENV = 1;
    if (o.envDiffuse) defines.LIT_ENV_DIFFUSE = Number(o.envDiffuse).toFixed(3);
    pre = env.glsl;
    Object.assign(uniforms, env.uniforms);
    if (o.envTurn != null) uniforms.uEnvTurn = { value: (o.envTurn * Math.PI) / 180 };
    if (o.envIntensity != null) uniforms.uEnvGain = { value: o.envIntensity };
    if (env.release) owns.push(env.release);
  }
  return build(stage, {
    kind: 'lit', options: o, pre, head: HEAD, body: BODY, uniforms, defines, owns, lit: true, antiSparkle: true,
    shades: auto ? [] : [uniforms.uShadeColour], meta: { metal: o.metal || 0 },
  });
}
