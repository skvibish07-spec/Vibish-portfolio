// Light that changes without light objects.
//
//   lamps   up to four lamps, one per channel of a mask. Each can be switched, and all can be
//           swept on in order. colour = mix(colour, colour + lampColour * on, mask). With no baked
//           mask the mask is worked out from the distance to the lamp.
//   glows   up to eight moving points of light as uniforms: smoothstep(1.3, 0, distance), with
//           one shared flicker read from the noise tile.
// Both are patches: give them to any material in its `lamps` and `glows` options.

import { Vector3, Vector4, Color } from '../lib/three.module.min.js';
import { colour, resolve, placeholder, vec3 } from './shared.js';

const LAMPS = /* glsl */ `
uniform vec4 uLampAt[4];       // world position, reach
uniform vec3 uLampColour[4];
uniform vec4 uLampOn;
uniform vec4 uLampSweep;       // position of the front, softness, bloom weight, 1 = read the baked mask
uniform vec3 uLampFrom;
uniform vec3 uLampTo;
uniform sampler2D uLampMap;
void stageLamps(Geo g, inout vec3 c, inout vec3 glow) {
  vec3 axis = uLampTo - uLampFrom;
  float along = dot(g.world - uLampFrom, axis) / max(dot(axis, axis), 1e-6);
  float arrived = 1.0 - smoothstep(uLampSweep.x - uLampSweep.y, uLampSweep.x + uLampSweep.y, along);
  vec4 baked = texture(uLampMap, g.uv);
  vec3 n = stageWorldDir(g.n);
  for (int i = 0; i < 4; i++) {
    vec3 to = uLampAt[i].xyz - g.world;
    float d = length(to);
    float reach = smoothstep(uLampAt[i].w, 0.0, d) * clamp(dot(n, to / max(d, 1e-4)) * 0.7 + 0.5, 0.3, 1.0);
    float mask = mix(reach, baked[i], uLampSweep.w);
    float on = uLampOn[i] * arrived;
    c = mix(c, c + uLampColour[i] * on, mask);
    glow += uLampColour[i] * (on * mask * uLampSweep.z);
  }
}
`;

/**
 * materials.lamps(stage?, { lamps: [{ at [x,y,z], reach 1.3, colour 'accent', on 1 }], map, sweep { from, to, soft 0.15 }, bloom 0.5 })
 *   map     optional RGBA texture in the object's uv space, one lamp's reach per channel (a baked mask)
 *   sweep   the lamps come on along a line from `from` to `to` (world positions)
 * Returns a patch with: on(i, value) switch one lamp; sweep(t) 0 = dark, 1 = all arrived;
 * move(i, [x,y,z]); colour(i, colour). sweep and move are meant for scrub() or update();
 * from anywhere else call stage.invalidate() after them.
 */
export function lamps(a, b) {
  const [stage, o] = resolve(a, b);
  const list = (o.lamps || []).slice(0, 4);
  const at = [], colours = [], on = new Vector4(0, 0, 0, 0);
  for (let i = 0; i < 4; i++) {
    const l = list[i];
    const p = l ? vec3(l.at) : new Vector3();
    at.push(new Vector4(p.x, p.y, p.z, l ? (l.reach == null ? 1.3 : l.reach) : 1));
    colours.push(l ? colour(stage, l.colour, 'accent').value : new Color(0, 0, 0));
    on.setComponent(i, l ? (l.on == null ? 1 : l.on) : 0);
  }
  const sw = o.sweep || {}, soft = sw.soft == null ? 0.15 : sw.soft;
  const uniforms = {
    uLampAt: { value: at }, uLampColour: { value: colours }, uLampOn: { value: on },
    uLampSweep: { value: new Vector4(1 + soft, soft, o.bloom == null ? 0.5 : o.bloom, o.map ? 1 : 0) },
    uLampFrom: { value: vec3(sw.from, [0, -1, 0]) }, uLampTo: { value: vec3(sw.to, [0, 1, 0]) },
    uLampMap: { value: o.map || placeholder() },
  };
  return {
    patch: true, kind: 'lamps', glsl: LAMPS, call: 'stageLamps', uniforms,
    on(i, value) { on.setComponent(i, value); stage.invalidate(); return this; },
    sweep(t) { uniforms.uLampSweep.value.x = -soft + Math.min(Math.max(t, 0), 1) * (1 + 2 * soft); return this; },
    move(i, p) { const v = vec3(p); at[i].set(v.x, v.y, v.z, at[i].w); return this; },
    colour(i, c) { colours[i].copy(colour(stage, c).value); stage.invalidate(); return this; },
  };
}

const GLOWS = /* glsl */ `
uniform vec4 uGlowAt[8];       // world position, radius
uniform vec3 uGlowColour[8];
uniform vec4 uGlowShape;       // strength, flicker speed, bloom weight, count
void stageGlows(Geo g, inout vec3 c, inout vec3 glow) {
  for (int i = 0; i < 8; i++) {
    float live = step(float(i) + 0.5, uGlowShape.w);
    float d = distance(g.world, uGlowAt[i].xyz) / max(uGlowAt[i].w, 1e-4) * 1.3;
    float flicker = 0.7 + 0.6 * textureLod(uNoise, vec2(uTime * uGlowShape.y + float(i) * 0.37, 0.31 + float(i) * 0.13), 0.0).r;
    vec3 add = uGlowColour[i] * (smoothstep(1.3, 0.0, d) * uGlowShape.x * flicker * live);
    c += add;
    glow += add * uGlowShape.z;
  }
}
`;

/**
 * materials.glows(stage?, { points: [{ at [x,y,z], colour 'accent', radius 1.3 }], strength 2, flicker 0.18, bloom 0.3 })
 * Returns a patch with: move(i, [x,y,z]); points (the positions, to animate in update()).
 */
export function glows(a, b) {
  const [stage, o] = resolve(a, b);
  const list = (o.points || []).slice(0, 8);
  const at = [], colours = [];
  for (let i = 0; i < 8; i++) {
    const p = list[i];
    const v = p ? vec3(p.at) : new Vector3();
    at.push(new Vector4(v.x, v.y, v.z, p ? (p.radius == null ? 1.3 : p.radius) : 1));
    colours.push(p ? colour(stage, p.colour, 'accent').value.clone() : new Color(0, 0, 0));
  }
  const uniforms = {
    uGlowAt: { value: at }, uGlowColour: { value: colours },
    uGlowShape: { value: new Vector4(o.strength == null ? 2 : o.strength, o.flicker == null ? 0.18 : o.flicker, o.bloom == null ? 0.3 : o.bloom, list.length) },
  };
  return {
    patch: true, kind: 'glows', glsl: GLOWS, call: 'stageGlows', uniforms, points: at,
    move(i, p) { const v = vec3(p); at[i].set(v.x, v.y, v.z, at[i].w); return this; },
  };
}
