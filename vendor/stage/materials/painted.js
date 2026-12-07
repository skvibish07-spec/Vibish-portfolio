// The unlit painted path: the picture (or a surface, or one colour) already holds its light.
//
//   levels   floor + gain x value^gamma, in display space: one picture serves dawn, noon and night
//   grain    a tiled noise at 32 times the uv multiplies colour by 0.95 to 1.05
//   haze     mix toward a haze colour below a height band
//   fade     one uniform that takes everything to a void colour
//   live     one cheap highlight, so a painted set is not frozen when the camera moves
// Plus backdrop(): the gradient a room stands in front of, dithered with blue noise.

import { Vector2, Vector3, Vector4, Color } from '../lib/three.module.min.js';
import { build, colour, resolve, unit3 } from './shared.js';

const HEAD = /* glsl */ `
uniform vec3 uLevels;        // floor, gain, gamma
uniform vec2 uGrain;         // amount, tiles
uniform vec3 uHazeColour;
uniform vec3 uHaze;          // bottom, top, strength
uniform vec3 uVoidColour;
uniform float uFade;
uniform vec4 uLive;          // blend, power, unused, unused
uniform vec3 uLiveFrom;
`;

const BODY = /* glsl */ `
vec3 materialMain(Geo g, Surface s, inout vec3 glow, inout float alpha) {
  vec3 c = s.colour;
  // Levels, in display space.
  c = stageLinear(clamp(uLevels.x + uLevels.y * pow(stageDisplay(c), vec3(uLevels.z)), 0.0, 1.6));
  // Grain: no large area is one value.
#ifdef PAINTED_UV
  vec2 gq = g.uv * uGrain.y;
#else
  vec2 gq = (g.local.xy + g.local.z * vec2(0.61, 0.37)) * uGrain.y * 0.25;
#endif
  c *= 1.0 + uGrain.x * (tnoise(gq).r * 2.0 - 1.0);
  // One live highlight from a fixed direction.
  vec3 h = normalize(stageWorldDir(g.v) + uLiveFrom);
  float spec = pow(clamp(dot(stageWorldDir(g.n), h), 0.0, 1.0), uLive.y);
  c = mix(c, c + vec3(spec), uLive.x);
  // Haze below a height band, then the fade to the void.
  float hz = (1.0 - smoothstep(uHaze.x, uHaze.y, g.world.y)) * uHaze.z;
  c = mix(c, uHazeColour, clamp(hz + ditherSoft(gl_FragCoord.xy) * 4.0 * step(0.001, hz), 0.0, 1.0));
  return mix(c, uVoidColour, uFade);
}`;

/**
 * materials.painted(stage?, options)
 *   base      colour (multiplies `map`)                                   default 'paper'
 *   map       the painted picture (a texture, by uv), mapRepeat
 *   surface   or a texture-free surface as the paint
 *   levels    { floor 0, gain 1, gamma 1 }
 *   grain     0.05 (colour x 0.95 to 1.05), grainTiles 32
 *   haze      { colour 'fog', bottom 0, top 1, strength 0 }
 *   fade      0..1 toward `void` (default 'ink'); material.fade(x) changes it
 *   live      0..1 blend of one moving highlight, liveFrom [x,y,z], livePower 40      default 0
 *   plus the options every material takes
 */
export function painted(a, b) {
  const [stage, o] = resolve(a, b);
  const lv = o.levels || {}, hz = o.haze || {};
  const uniforms = {
    uLevels: { value: new Vector3(lv.floor || 0, lv.gain == null ? 1 : lv.gain, lv.gamma == null ? 1 : lv.gamma) },
    uGrain: { value: new Vector2(o.grain == null ? 0.05 : o.grain, o.grainTiles == null ? 32 : o.grainTiles) },
    uHazeColour: colour(stage, hz.colour, 'fog'),
    uHaze: { value: new Vector3(hz.bottom || 0, hz.top == null ? 1 : hz.top, hz.strength || 0) },
    uVoidColour: colour(stage, o.void, 'ink'),
    uFade: { value: o.fade || 0 },
    uLive: { value: new Vector4(o.live || 0, o.livePower == null ? 40 : o.livePower, 0, 0) },
    uLiveFrom: { value: unit3(o.liveFrom, [-0.5, 0.65, 0.6]) },
  };
  const material = build(stage, {
    kind: 'painted', options: { ...o, base: o.base == null && o.map ? new Color(1, 1, 1) : o.base }, head: HEAD, body: BODY, uniforms, variation: 0, roughness: 1,
    defines: o.map || o.grainBy === 'uv' ? { PAINTED_UV: 1 } : {},
    neverFlat: (o.grain == null ? 0.05 : o.grain) > 0,
  });
  material.fade = (x) => { uniforms.uFade.value = x; stage.invalidate(); return material; };
  material.levels = (floor, gain, gamma) => { uniforms.uLevels.value.set(floor, gain, gamma); stage.invalidate(); return material; };
  return material;
}

const BACK_HEAD = /* glsl */ `
uniform vec3 uTop;
uniform vec3 uBottom;
uniform vec4 uSweep;         // horizon (0..1), softness, 1 = by direction instead of uv, vignette
uniform vec3 uPoolColour;
uniform vec4 uPool;          // centre (uv), radius, strength
`;

const BACK_BODY = /* glsl */ `
vec3 materialMain(Geo g, Surface s, inout vec3 glow, inout float alpha) {
  vec2 uv = g.uv;
  float y = mix(uv.y, normalize(g.world - cameraPosition).y * 0.5 + 0.5, uSweep.z);
  float n = (blueNoiseStill(gl_FragCoord.xy).r - 0.5) * 0.008;      // 0.4% blue noise before the ramp
  vec3 c = mix(uBottom, uTop, smoothstep(uSweep.x - uSweep.y, uSweep.x + uSweep.y, y + n));
  float pool = 1.0 - smoothstep(0.0, uPool.z, length((uv - uPool.xy) * vec2(1.0, 1.0)) + n);
  c = mix(c, uPoolColour, pool * pool * uPool.w);
  vec2 e = uv - 0.5;
  c = mix(c, uBottom, clamp(dot(e, e) * 2.0 * uSweep.w + n, 0.0, 1.0) * (1.0 - uSweep.z));
  return c * (s.colour / max(uBase, vec3(1e-3)));
}`;

/**
 * materials.backdrop(stage?, { top 'paper', bottom 'shade', horizon 0.45, soft 0.35, by 'uv' | 'direction',
 *                              pool { colour, at [0.5, 0.6], radius 0.6, strength 0 }, vignette 0 })
 * The wall a room stands in front of: two palette colours with a soft change between them,
 * an optional pool of light, and blue-noise dither so the gradient never bands. Use `by: 'direction'`
 * on a large inside-out sphere.
 */
export function backdrop(a, b) {
  const [stage, o] = resolve(a, b);
  const pool = o.pool || {}, at = pool.at || [0.5, 0.6];
  const uniforms = {
    uTop: colour(stage, o.top, 'paper'),
    uBottom: colour(stage, o.bottom, 'shade'),
    uSweep: { value: new Vector4(o.horizon == null ? 0.45 : o.horizon, o.soft == null ? 0.35 : o.soft, o.by === 'direction' ? 1 : 0, o.vignette || 0) },
    uPoolColour: colour(stage, pool.colour, ['paper', '#ffffff', 0.5]),
    uPool: { value: new Vector4(at[0], at[1], pool.radius == null ? 0.6 : pool.radius, pool.strength || 0) },
  };
  return build(stage, {
    kind: 'backdrop', options: { ...o, base: o.base == null ? '#ffffff' : o.base }, head: BACK_HEAD, body: BACK_BODY, uniforms,
    variation: 0, role: 'set', neverFlat: true,
  });
}
