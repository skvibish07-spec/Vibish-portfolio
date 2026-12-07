// The clay preset: soft matte toy objects with one soft highlight and a grounded
// contact, with no lights in the shader.
//
//   colour = overlay(sphere picture, base)
//   then four mixes toward chosen colours (mixes, never multiplies, so shade keeps its tint):
//   1. occlusion colour   in creases and near the ground
//   2. rim colour         by (1 - facing)^p
//   3. highlight colour   from a second sphere picture, turned by a fixed angle, raised to a power
//   4. shadow colour      on the underside, or from a shadow value you feed it

import { Vector3, Vector4, Color } from '../lib/three.module.min.js';
import { shadeOf } from '../core/signals.js';
import { build, colour, resolve } from './shared.js';
import { sphereSource } from './sphere.js';

const HEAD = /* glsl */ `
uniform sampler2D uSphere;
uniform sampler2D uSphere2;
uniform vec3 uOcclusionColour;
uniform vec3 uRimColour;
uniform vec3 uHighlightColour;
uniform vec3 uShadowColour;
uniform vec4 uClay;        // occlusion, rim, highlight, shadow
uniform vec4 uClayShape;   // rim power, highlight power, highlight turn, crease gain
uniform vec3 uClayGround;  // ground height (world y), fade height, strength
uniform float uShadowTerm;
`;

const BODY = /* glsl */ `
vec3 materialMain(Geo g, Surface s, inout vec3 glow, inout float alpha) {
  vec2 uv = stageSphereUv(g.n, g.v);
  vec3 c = stageOverlay(s.colour, texture(uSphere, uv).rgb);
  vec3 up = stageWorldDir(g.n);

  // 1. Occlusion: where the surface folds inward, and where the object meets what it stands on.
  float turn = dot(dFdx(g.ng), dFdx(g.viewPos)) + dot(dFdy(g.ng), dFdy(g.viewPos));
  float span = dot(dFdx(g.viewPos), dFdx(g.viewPos)) + dot(dFdy(g.viewPos), dFdy(g.viewPos));
  float crease = clamp(-turn / max(span, 1e-12) * g.scale * uClayShape.w, 0.0, 1.0);
  float ground = (1.0 - smoothstep(0.0, max(uClayGround.y, 1e-4), g.world.y - uClayGround.x)) * uClayGround.z;
  c = mix(c, uOcclusionColour, clamp(crease + ground, 0.0, 1.0) * uClay.x);

  // 2. Rim, a little stronger where the surface faces up.
  float rim = pow(1.0 - g.ndv, uClayShape.x) * (0.55 + 0.45 * (up.y * 0.5 + 0.5));
  c = mix(c, uRimColour, clamp(rim * uClay.y, 0.0, 1.0));

  // 3. Highlight: the second picture, turned by a fixed angle.
  vec2 turned = rot2(uClayShape.z) * (uv - 0.5) + 0.5;
  float spec = pow(luma(texture(uSphere2, turned).rgb), uClayShape.y);
  c = mix(c, uHighlightColour, clamp(spec * uClay.z, 0.0, 1.0));

  // 4. Shadow: the underside, or a shadow value from outside.
  float under = smoothstep(0.15, 0.95, 0.5 - 0.5 * up.y);
  c = mix(c, uShadowColour, clamp(max(uShadowTerm, under * 0.75), 0.0, 1.0) * uClay.w);
  return c;
}`;

/**
 * materials.clay(stage?, options)
 *   base        colour                                                      default 'accent'
 *   sphere      first picture (recipe name, recipe, Texture, file)          default 'studio'
 *   sphere2     highlight picture                                           default 'highlight'
 *   occlusion   { colour: shade of the base, amount 0.85, crease 0.16 }
 *   rim         { colour: base mixed 55% to white, amount 0.4, power 3 }
 *   highlight   { colour '#fff6e8', amount 0.55, power 2.2, turn 0.6 (radians) }
 *   shadow      { colour: shade of the base cooled, amount 0.6 }
 *   ground      { y, height 0.5, strength 0.8 }: darken toward a join or the floor
 *   plus the options every material takes. `material.shadow(x)` feeds a shadow value 0..1.
 */
export function clay(a, b) {
  const [stage, o] = resolve(a, b);
  const base = o.base == null ? 'accent' : o.base;
  const baseColour = colour(stage, base).value;
  const occ = o.occlusion || {}, rim = o.rim || {}, hi = o.highlight || {}, sh = o.shadow || {}, gr = o.ground || null;
  const first = sphereSource(stage, o.sphere == null ? 'studio' : o.sphere, { size: o.size });
  const second = sphereSource(stage, o.sphere2 == null ? 'highlight' : o.sphere2, { size: o.size });
  const shade = shadeOf(baseColour, new Color());
  const uniforms = {
    uSphere: first.uniform, uSphere2: second.uniform,
    uOcclusionColour: occ.colour != null ? colour(stage, occ.colour) : { value: shade.clone() },
    uRimColour: colour(stage, rim.colour, [base, '#ffffff', 0.55]),
    uHighlightColour: colour(stage, hi.colour, '#fff6e8'),
    uShadowColour: sh.colour != null ? colour(stage, sh.colour) : { value: shade.clone().lerp(new Color(0.03, 0.04, 0.12), 0.3) },
    uClay: { value: new Vector4(occ.amount == null ? 0.85 : occ.amount, rim.amount == null ? 0.4 : rim.amount, hi.amount == null ? 0.55 : hi.amount, sh.amount == null ? 0.6 : sh.amount) },
    uClayShape: { value: new Vector4(rim.power == null ? 3 : rim.power, hi.power == null ? 2.2 : hi.power, hi.turn == null ? 0.6 : hi.turn, occ.crease == null ? 0.16 : occ.crease) },
    uClayGround: { value: new Vector3(gr ? gr.y || 0 : 0, gr ? (gr.height == null ? 0.5 : gr.height) : 1, gr ? (gr.strength == null ? 0.8 : gr.strength) : 0) },
    uShadowTerm: { value: 0 },
  };
  const material = build(stage, {
    kind: 'clay', options: { ...o, base }, head: HEAD, body: BODY, uniforms, owns: [first.release, second.release], roughness: 1,
    shades: [uniforms.uOcclusionColour, uniforms.uShadowColour],
  });
  material.shadow = (x) => { uniforms.uShadowTerm.value = x; stage.invalidate(); return material; };
  return material;
}
