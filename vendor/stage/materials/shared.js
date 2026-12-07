// Shared parts of the materials library.
//
// Every material here is one ShaderMaterial put together by build(): the
// engine chunks, one vertex shader, and a fixed run of insertion points:
//   surface (colour, roughness, height, glow, mask)
//   -> normal (normal map through a tangent frame made from screen derivatives,
//      then bump from the surface height, also by screen derivatives)
//   -> the material's own materialMain()
//   -> emit -> lamps and glows -> fog patch -> dither -> colour + bloom weight.
// A material is picture light or a short formula. There is no light object anywhere.

import {
  ShaderMaterial, Color, Vector2, Vector3, Vector4, DataTexture, RGBAFormat, UnsignedByteType, LinearFilter, FrontSide,
} from '../lib/three.module.min.js';
import { CHUNK } from '../render/chunks.js';
import { sceneColor, shadeOf } from '../core/signals.js';
import { fieldOf } from '../field/field.js';
import { DISSOLVE_GLSL } from '../particles/dissolve-glsl.js';

/** Layer for glass meshes (drawn after the screen copy) and for shadow casters. */
export const LAYER_GLASS = 5;
export const LAYER_CAST = 6;

/** Late links between files of the library (surfaces.js fills in surfaceOf). */
export const hooks = { surfaceOf: null };

const PALETTE = { paper: 'uPaper', ink: 'uInk', accent: 'uAccent', shade: 'uShade', fog: 'uFog' };

/** Factories take (stage, options). The stage may be left out: the last Stage made is used. */
export function resolve(a, b) {
  if (a && a.signals && a.chapters) return [a, b || {}];
  const st = typeof window !== 'undefined' && window.__stage ? window.__stage.stage : null;
  if (!st) throw new Error('Stage materials: make the Stage first, or pass it as the first argument.');
  return [st, a || {}];
}

/**
 * A colour option as a uniform. Palette words (paper, ink, accent, shade, fog) return the
 * shared signal uniform, so the material follows the palette. A Color is used as it is
 * (a scene colour). [a, b, amount] mixes two. Anything else is a CSS colour.
 */
export function colour(stage, spec, fallback) {
  if (spec == null) spec = fallback;
  if (spec == null) spec = 'paper';
  if (spec.isColor) return { value: spec };
  if (typeof spec === 'object' && !Array.isArray(spec) && spec.value && spec.value.isColor) return spec;
  if (typeof spec === 'string' && PALETTE[spec]) return stage.signals.uniforms[PALETTE[spec]];
  if (Array.isArray(spec)) {
    if (typeof spec[0] === 'number') return { value: new Color(spec[0], spec[1], spec[2]) };
    const a = colour(stage, spec[0]).value, b = colour(stage, spec[1]).value;
    return { value: a.clone().lerp(b, spec[2] == null ? 0.5 : spec[2]) };
  }
  return { value: sceneColor(spec, new Color()) };
}

/** The tinted shade of a colour option, as a new uniform (never black). */
export function shadeUniform(stage, spec) { return { value: shadeOf(colour(stage, spec).value, new Color()) }; }

export const vec2 = (v, d = [0, 0]) => new Vector2(...(v || d));
export const vec3 = (v, d = [0, 0, 0]) => (v && v.isVector3 ? v : new Vector3(...(v || d)));
export const unit3 = (v, d) => vec3(v, d).clone().normalize();
export const glsl = (x) => { const s = Number(x).toString(); return /[.e]/.test(s) ? s : s + '.0'; };

let white = null;
/** A 1 x 1 white texture: what a material shows until its real picture is ready. */
export function placeholder() {
  if (!white) {
    white = new DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1, RGBAFormat, UnsignedByteType);
    white.minFilter = white.magFilter = LinearFilter;
    white.needsUpdate = true;
  }
  return white;
}

// ---- shared textures, counted so dispose() frees a picture only when its last user goes ----

const registry = new Map();
export function shared(key, make) {
  let e = registry.get(key);
  if (!e) { e = { texture: make(), count: 0 }; registry.set(key, e); }
  e.count++;
  let released = false;
  return {
    texture: e.texture,
    release() {
      if (released) return;
      released = true;
      if (--e.count <= 0) { e.texture.dispose(); registry.delete(key); }
    },
  };
}

// ---- GLSL -----------------------------------------------------------------------

export const MAT_VERTEX = CHUNK.vert + /* glsl */ `
varying vec3 vWorld;
varying vec3 vLocal;
varying vec3 vNormalL;
varying vec3 vNormalW;
varying vec3 vNormalV;
varying vec3 vViewPos;
varying vec2 vUv;
varying float vScale;
varying vec2 vOrigin;
varying vec3 vOriginView;
#ifdef MAT_MEMORY_DISPLACE
uniform sampler2D uMemory;
uniform float uMemoryDisplace;
#endif
void main() {
  mat4 m = modelMatrix;
#ifdef USE_INSTANCING
  m = modelMatrix * instanceMatrix;
#endif
  vec3 moved = position;
#ifdef MAT_MEMORY_DISPLACE
  moved += normal * texture(uMemory, uv).r * uMemoryDisplace;     // surface memory: the mark moves the surface
#endif
  vec4 wp = m * vec4(moved, 1.0);
  vLocal = position;
  vNormalL = normal;
  vUv = uv;
  vWorld = wp.xyz;
  vScale = length(m[0].xyz);
  vec4 oc = projectionMatrix * viewMatrix * m[3];
  vOrigin = oc.xy / max(oc.w, 1e-4) * 0.5 + 0.5;
  vOriginView = (viewMatrix * m[3]).xyz;
  vNormalW = normalize(mat3(m) * normal);
  vec4 mv = viewMatrix * wp;
  vViewPos = mv.xyz;
  vNormalV = normalize(mat3(viewMatrix) * vNormalW);
  gl_Position = projectionMatrix * mv;
}`;

/** Geometry at the fragment, the tangent frame, bump, the anti-sparkle rule, blends. */
export const MAT_GEO = /* glsl */ `
#ifndef STAGE_MAT_GEO
#define STAGE_MAT_GEO
#define STAGE_ANTISPARKLE 1
varying vec3 vWorld;
varying vec3 vLocal;
varying vec3 vNormalL;
varying vec3 vNormalW;
varying vec3 vNormalV;
varying vec3 vViewPos;
varying vec2 vUv;
varying float vScale;
varying vec2 vOrigin;
varying vec3 vOriginView;

struct Geo {
  vec3 n;        // shading normal in view space (after normal map and bump)
  vec3 ng;       // geometric normal in view space
  vec3 v;        // toward the eye, view space
  vec3 viewPos;
  vec3 world;
  vec3 local;
  vec3 nLocal;
  vec2 uv;
  float ndv;
  float scale;
  float sparkle; // largest screen-space change of the geometric normal
  vec2 origin;   // where the object's own origin is on screen, 0..1
  vec3 offset;   // from the object's origin to this point, view space, in object units
};
struct Surface { vec3 colour; float rough; float height; float glow; float mask; };
struct SurfaceIn { vec3 p; vec2 q; vec3 n; float ndv; float period; };

Geo stageGeo() {
  Geo g;
  vec3 n = normalize(vNormalV);
  g.ng = gl_FrontFacing ? n : -n;
  g.n = g.ng;
  g.viewPos = vViewPos;
  g.v = normalize(-vViewPos);
  g.world = vWorld;
  g.local = vLocal;
  g.nLocal = vNormalL;
  g.uv = vUv;
  g.scale = vScale;
  g.origin = vOrigin;
  g.offset = (vViewPos - vOriginView) / max(vScale, 1e-5);
  g.ndv = clamp(dot(g.n, g.v), 0.0, 1.0);
  vec3 d = max(abs(dFdx(n)), abs(dFdy(n)));
  g.sparkle = max(d.x, max(d.y, d.z));
  return g;
}

// The anti-sparkle rule: a floor of 0.0525, plus how fast the geometric normal turns on screen.
float stageRough(float r, Geo g) { return min(max(r, 0.0525) + g.sparkle, 1.0); }

// A view-space normal as a world direction.
vec3 stageWorldDir(vec3 d) { return normalize((vec4(d, 0.0) * viewMatrix).xyz); }

// Tangent frame from screen derivatives of position and uv: generated models need no stored tangents.
mat3 stageTangentFrame(vec3 n, vec3 viewPos, vec2 uv) {
  vec3 px = dFdx(viewPos), py = dFdy(viewPos);
  vec2 ux = dFdx(uv), uy = dFdy(uv);
  vec3 a = cross(py, n), b = cross(n, px);
  vec3 t = a * ux.x + b * uy.x;
  vec3 bt = a * ux.y + b * uy.y;
  float m = max(dot(t, t), dot(bt, bt));
  if (m < 1e-20) return mat3(vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), n);
  float inv = inversesqrt(m);
  return mat3(t * inv, bt * inv, n);
}

// Tilt a normal by the slope of a height, measured between neighbouring pixels.
vec3 stageBump(vec3 n, vec3 viewPos, float h) {
  vec3 px = dFdx(viewPos), py = dFdy(viewPos);
  float hx = dFdx(h), hy = dFdy(h);
  vec3 a = cross(py, n), b = cross(n, px);
  float det = dot(px, a);
  vec3 grad = sign(det) * (hx * a + hy * b);
  return normalize(abs(det) * n - grad);
}

// Sphere picture coordinate from a normal, measured against the line of sight, so an
// object at the edge of the screen reads the same picture as one in the middle.
vec2 stageSphereUv(vec3 n, vec3 v) {
  vec3 x = normalize(vec3(v.z, 0.0, -v.x));
  vec3 y = cross(v, x);
  return vec2(dot(x, n), dot(y, n)) * 0.492 + 0.5;
}

vec3 stageDisplay(vec3 c) { return pow(max(c, 0.0), vec3(0.4545)); }
vec3 stageLinear(vec3 c) { return pow(max(c, 0.0), vec3(2.2)); }
// Overlay in display space (0.5 is neutral), returned in scene space.
vec3 stageOverlay(vec3 baseColour, vec3 top) {
  vec3 b = stageDisplay(baseColour), s = stageDisplay(top);
  vec3 r = mix(2.0 * b * s, 1.0 - 2.0 * (1.0 - b) * (1.0 - s), step(0.5, b));
  return stageLinear(r);
}
// Width of one pixel in a coordinate that may wrap (cylinder mapping has one seam).
vec2 stageWidth(vec2 q) { return max(min(fwidth(q), fwidth(fract(q + 0.5))), vec2(1e-5)); }
float stageWidth(float q) { return max(min(fwidth(q), fwidth(fract(q + 0.5))), 1e-5); }
// Small unevenness in object space, 0..1: no surface is one flat value.
float stageVary(vec3 p) { return tnoise(p.xy * 0.37 + p.z * vec2(0.23, 0.41)).g; }
#endif
`;

const SURFACE_IN = /* glsl */ `
uniform float uSurfScale;
uniform float uSurfAround;
SurfaceIn stageSurfaceIn(Geo g) {
  SurfaceIn s;
  s.n = normalize(g.nLocal);
  s.ndv = g.ndv;
  s.period = 0.0;
#if MAT_MAPPING == 1
  s.q = g.uv * uSurfScale;
  s.p = vec3(s.q, 0.0);
#elif MAT_MAPPING == 2
  s.p = g.local * uSurfScale;
  s.q = vec2((atan(g.local.z, g.local.x) / STAGE_TAU + 0.5) * uSurfAround, g.local.y * uSurfScale);
  s.period = uSurfAround;
#elif MAT_MAPPING == 3
  s.p = g.world * uSurfScale;
  vec3 aw = abs(normalize(vNormalW));
  s.q = aw.x > aw.y && aw.x > aw.z ? s.p.zy : (aw.y > aw.z ? s.p.xz : s.p.xy);
#else
  s.p = g.local * uSurfScale;
  vec3 ao = abs(s.n);
  s.q = ao.x > ao.y && ao.x > ao.z ? s.p.zy : (ao.y > ao.z ? s.p.xz : s.p.xy);
#endif
  return s;
}
`;

const NO_SURFACE = /* glsl */ `
Surface surfaceMain(SurfaceIn s, vec3 base) { return Surface(base, uRoughness, 0.0, 0.0, 0.0); }
`;

const COMMON_UNIFORMS = /* glsl */ `
uniform vec3 uBase;
uniform float uRoughness;
uniform float uVariation;
uniform float uBump;
uniform float uOpacity;
uniform vec3 uEmitColour;
uniform float uEmitWeight;
uniform float uEmitAdd;
uniform float uEmitSelf;
uniform vec3 uSurfA;
uniform vec3 uSurfB;
uniform vec3 uSurfC;
uniform vec3 uSurfGlow;
uniform float uSurfBloom;
#ifdef MAT_MAP
uniform sampler2D uMap;
uniform vec2 uMapRepeat;
#endif
#ifdef MAT_NORMALMAP
uniform sampler2D uNormalMap;
uniform vec2 uNormalRepeat;
uniform float uNormalScale;
#endif
#if MAT_FIELD > 0
uniform float uFieldAmount;
#endif
#ifdef MAT_MEMORY
uniform sampler2D uMemory;
uniform vec4 uMemorySet;      // x invert, y roughness where covered (below 0: leave), z share of the normal removed, w bump
uniform vec4 uMemoryMore;     // x tint amount, y veil, z rim glow, w grain
uniform vec3 uMemoryTint;
uniform vec3 uMemoryGlow;
uniform float uMemoryHold;   // the mark counts as full above this value
#endif
`;

const MAIN = /* glsl */ `
void main() {
  Geo g = stageGeo();
#ifdef MAT_DISSOLVE
  // Dissolve (particles/dissolve.js): what the front has passed is gone.
  float dOrder = dissolveOrder(g.local), dFront = dissolveFront();
  if (dOrder < dFront) discard;
#endif
#if MAT_FIELD > 0
  // The pointer field, read where this fragment is on screen (the field option).
  vec2 fS = gl_FragCoord.xy / uResolution;
  vec4 fRaw = texture(uField, fS);
  vec2 fFlow = fieldFlowOf(fRaw);
#if MAT_FIELD == 2
  // displace: the pattern and the picture slide along the wake
  vec3 fDrag = (vec4(fFlow, 0.0, 0.0) * viewMatrix).xyz * uFieldAmount * 0.3 / max(g.scale, 1e-4);
  g.local -= fDrag;
  g.world -= fDrag * g.scale;
  g.uv -= fFlow * uFieldAmount * 0.05;
#endif
#endif
  vec3 base = uBase;
#ifdef MAT_MAP
  base *= texture(uMap, g.uv * uMapRepeat).rgb;
#endif
  Surface s = surfaceMain(stageSurfaceIn(g), base);
  s.colour *= 1.0 + uVariation * (stageVary(g.local) * 2.0 - 1.0);
#ifdef MAT_MEMORY
  // Surface memory (the memory option): the mark changes what the surface is made of.
  vec4 mem = texture(uMemory, vUv);
  float mMark = clamp(max(mem.r, mem.b) / uMemoryHold, 0.0, 1.0);
  mMark = mMark * mMark * (3.0 - 2.0 * mMark);
  float mCover = mix(mMark, 1.0 - mMark, uMemorySet.x);
  mCover = clamp(mCover + (tnoise(vUv * 4.0).g - 0.5) * uMemoryMore.w * 4.0 * mCover * (1.0 - mCover), 0.0, 1.0);
  if (uMemorySet.y >= 0.0) s.rough = mix(s.rough, uMemorySet.y, mCover);
  s.colour = mix(s.colour, uMemoryTint, mCover * uMemoryMore.x);
#endif
#if MAT_FIELD == 4
  // wet: where the pointer has been the surface is smoother and deeper in colour
  float fWet = smoothstep(0.02, 0.5, fRaw.w) * uFieldAmount;
  s.rough *= 1.0 - 0.85 * fWet;
  s.colour *= 1.0 - 0.3 * fWet;
#endif
#ifdef MAT_NORMALMAP
  {
    vec3 t = texture(uNormalMap, g.uv * uNormalRepeat).xyz * 2.0 - 1.0;
    t.xy *= uNormalScale;
    g.n = normalize(stageTangentFrame(g.ng, g.viewPos, g.uv) * t);
  }
#endif
#ifdef MAT_SURFACE
  g.n = stageBump(g.n, g.viewPos, s.height * uBump * g.scale / uSurfScale);
#endif
#ifdef MAT_MEMORY
  g.n = normalize(mix(g.n, g.ng, clamp(mCover * uMemorySet.z, 0.0, 1.0)));
  if (uMemorySet.w != 0.0) g.n = stageBump(g.n, g.viewPos, mCover * uMemorySet.w * g.scale);
#endif
#if MAT_FIELD == 1
  g.n = fieldFurrow(g.n, g.viewPos, fS, uFieldAmount);                 // emboss: the stroke is a furrow in the surface
  s.colour *= 1.0 - 0.07 * fieldHeight(fS) * min(uFieldAmount, 1.5);   // and its bed lies in a little shade
#elif MAT_FIELD == 2
  g.n = normalize(g.n + vec3(fFlow, 0.0) * uFieldAmount * 0.9);         // displace: the light slides with the pattern
#elif MAT_FIELD == 4
  g.n = fieldFurrow(g.n, g.viewPos, fS, uFieldAmount * 0.35);
#endif
  g.ndv = clamp(dot(g.n, g.v), 0.0, 1.0);
  vec3 glow = vec3(0.0);
  float alpha = uOpacity;
  vec3 c = materialMain(g, s, glow, alpha);
#ifdef MAT_MEMORY
  c = mix(c, uMemoryTint * (0.9 + 0.2 * tnoise(vUv * 3.0 + 0.37).g), mCover * uMemoryMore.y);   // a veil, never one flat value
  c += uMemoryGlow * (mem.g * uMemoryMore.z);
  glow += uMemoryGlow * (mem.g * uMemoryMore.z * 0.6);
#endif
#if MAT_FIELD == 3
  // glow: the surface's own colour lifts where the wake is fresh
  c += c * (fRaw.z * uFieldAmount * 0.6);
  glow += c * (fRaw.z * uFieldAmount * 0.5);
#endif
#ifdef MAT_DISSOLVE
  {
    float band = (1.0 - smoothstep(0.0, max(uDissolve.y, 1e-4), dOrder - dFront)) * smoothstep(0.0, 0.04, uDissolve.x);
    c = mix(c, uDissolveEdge, band * 0.85);
  }
#endif
  c += uSurfGlow * s.glow;
  glow += c * uEmitSelf + uEmitColour * uEmitWeight + uSurfGlow * (s.glow * uSurfBloom);
  c += uEmitColour * uEmitAdd;
  matLamps(g, c, glow);
  float fogged = matFog(g, c);
  glow *= 1.0 - fogged;
  c += ditherSoft(gl_FragCoord.xy);
  gl_FragColor = vec4(c, alpha);
  gBloom = vec4(glow, alpha);
}`;

const MAPPINGS = { object: 0, box: 0, uv: 1, cylinder: 2, world: 3 };
const FIELD_MODES = { emboss: 1, displace: 2, glow: 3, wet: 4 };

/**
 * Put a material together.
 * spec: { kind, options, head, body, uniforms, defines, lit, role, transparent, premultiplied, side, depthWrite, depthTest, owns, meta }
 *   head   uniform declarations and helper functions
 *   body   defines  vec3 materialMain(Geo g, Surface s, inout vec3 glow, inout float alpha)
 * Common options handled here for every material:
 *   base, roughness, variation, surface, surfaceScale, mapping, bump, map, normalMap, normalScale,
 *   emit, lamps, glows, fog, opacity, side
 *   field    'emboss' | 'displace' | 'glow' | 'wet', or { mode, amount 1 }: how it reads the pointer field
 *   memory   what field.memory() returns, or { map, invert, hold, roughness, normal, bump, tint, tintAmount, veil, emit, colour, displace, grain }
 */
export function build(stage, spec) {
  const o = spec.options || {};
  const uniforms = {};
  const defines = { MAT_MAPPING: 0, MAT_FIELD: 0, ...(spec.defines || {}) };
  const owns = [...(spec.owns || [])];
  let chunks = '';

  uniforms.uBase = colour(stage, o.base, spec.base || 'paper');
  uniforms.uRoughness = { value: o.roughness == null ? (spec.roughness == null ? 0.5 : spec.roughness) : o.roughness };
  uniforms.uVariation = { value: o.variation == null ? (spec.variation == null ? 0.05 : spec.variation) : o.variation };
  uniforms.uOpacity = { value: o.opacity == null ? 1 : o.opacity };

  // Emit: a number is the share of the surface's own colour sent to bloom; an object names a glow colour.
  const emit = typeof o.emit === 'number' ? { self: o.emit } : (o.emit || {});
  uniforms.uEmitColour = colour(stage, emit.colour, 'accent');
  uniforms.uEmitWeight = { value: emit.colour != null || emit.weight != null ? (emit.weight == null ? 0.5 : emit.weight) : 0 };
  uniforms.uEmitAdd = { value: emit.add == null ? (emit.colour != null ? 1 : 0) : emit.add };
  uniforms.uEmitSelf = { value: emit.self || 0 };

  // Surface: a name, or what a function in materials.surfaces returns.
  const surface = o.surface ? (hooks.surfaceOf ? hooks.surfaceOf(o.surface) : o.surface) : null;
  uniforms.uBump = { value: 0 };
  uniforms.uSurfScale = { value: 1 };
  uniforms.uSurfAround = { value: 8 };
  uniforms.uSurfA = { value: new Color(1, 1, 1) };
  uniforms.uSurfB = { value: new Color(1, 1, 1) };
  uniforms.uSurfC = { value: new Color(1, 1, 1) };
  uniforms.uSurfGlow = { value: new Color(0, 0, 0) };
  uniforms.uSurfBloom = { value: 0 };
  if (surface) {
    if (!surface.glsl) throw new Error('Stage materials: `surface` takes a surface from materials.surfaces, for example materials.surfaces.tiles().');
    defines.MAT_SURFACE = 1;
    const mapping = o.mapping || surface.mapping || 'object';
    if (!(mapping in MAPPINGS)) throw new Error(`Stage materials: mapping "${mapping}" is not one of object, uv, cylinder, world.`);
    defines.MAT_MAPPING = MAPPINGS[mapping];
    const scale = o.surfaceScale == null ? surface.scale : o.surfaceScale;
    uniforms.uSurfScale.value = scale;
    uniforms.uSurfAround.value = Math.max(1, Math.round(o.around == null ? (surface.around || scale * 4) : o.around));
    uniforms.uBump.value = o.bump == null ? surface.bump : o.bump;
    Object.assign(uniforms, surface.uniforms(stage, uniforms.uBase));
    chunks += surface.glsl;
  } else {
    chunks += NO_SURFACE;
  }

  if (o.map) { defines.MAT_MAP = 1; uniforms.uMap = { value: o.map }; uniforms.uMapRepeat = { value: vec2(o.mapRepeat, [1, 1]) }; }
  if (o.normalMap) {
    defines.MAT_NORMALMAP = 1;
    uniforms.uNormalMap = { value: o.normalMap };
    uniforms.uNormalRepeat = { value: vec2(o.normalRepeat, [1, 1]) };
    uniforms.uNormalScale = { value: o.normalScale == null ? 1 : o.normalScale };
  }

  // Lamps and glows (masks.js) share one insertion point.
  const patches = [o.lamps, o.glows].filter(Boolean);
  let lampCalls = '';
  for (const p of patches) {
    if (!p.patch) throw new Error('Stage materials: `lamps` and `glows` take what materials.lamps() and materials.glows() return.');
    chunks += p.glsl;
    Object.assign(uniforms, p.uniforms);
    lampCalls += `  ${p.call}(g, c, glow);\n`;
  }
  chunks += `void matLamps(Geo g, inout vec3 c, inout vec3 glow) {\n${lampCalls}}\n`;

  // Fog patch (fog.js).
  const fog = o.fog && o.fog.patch ? o.fog : null;
  if (o.fog && !fog) throw new Error('Stage materials: `fog` takes what materials.fog() returns.');
  if (fog) { chunks += fog.glsl; Object.assign(uniforms, fog.uniforms); }
  else chunks += 'float matFog(Geo g, inout vec3 c) { return 0.0; }\n';

  // Pointer field (field/field.js). With `field: false` on the Stage the option does nothing.
  const fieldSpec = o.field ? (typeof o.field === 'string' ? { mode: o.field } : o.field) : null;
  if (fieldSpec && fieldOf(stage)) {
    const mode = FIELD_MODES[fieldSpec.mode];
    if (!mode) throw new Error(`Stage materials: field "${fieldSpec.mode}" is not one of ${Object.keys(FIELD_MODES).join(', ')}.`);
    defines.MAT_FIELD = mode;
    uniforms.uFieldAmount = { value: fieldSpec.amount == null ? 1 : fieldSpec.amount };
  }
  // Surface memory (field/memory.js): the mark feeds roughness, normal, colour, emission and displacement.
  if (o.memory) {
    const m = o.memory.map ? o.memory : { map: o.memory };
    defines.MAT_MEMORY = 1;
    uniforms.uMemory = m.map.uniform || { value: m.map };
    uniforms.uMemorySet = { value: new Vector4(m.invert ? 1 : 0, m.roughness == null ? -1 : m.roughness, m.normal || 0, m.bump || 0) };
    uniforms.uMemoryMore = { value: new Vector4(m.tint == null ? 0 : (m.tintAmount == null ? 0.6 : m.tintAmount), m.veil || 0, m.emit || 0, m.grain == null ? 0.25 : m.grain) };
    uniforms.uMemoryTint = colour(stage, m.tint, 'paper');
    uniforms.uMemoryGlow = colour(stage, m.colour, 'accent');
    uniforms.uMemoryHold = { value: Math.max(m.hold == null ? 1 : m.hold, 0.02) };
    if (m.displace) { defines.MAT_MEMORY_DISPLACE = 1; uniforms.uMemoryDisplace = { value: m.displace }; }
  }

  if (spec.premultiplied) defines.MAT_PREMULTIPLIED = 1;
  Object.assign(uniforms, spec.uniforms || {});

  const fragmentShader = CHUNK.frag + CHUNK.shade + CHUNK.noise + CHUNK.dither + CHUNK.fog + CHUNK.fieldSurface
    + '#ifdef MAT_DISSOLVE\n' + DISSOLVE_GLSL + '#endif\n' + MAT_GEO + COMMON_UNIFORMS
    + SURFACE_IN + (spec.pre || '') + chunks + (spec.head || '') + spec.body + MAIN;

  const material = new ShaderMaterial({
    vertexShader: spec.vertex || MAT_VERTEX,
    fragmentShader,
    defines,
    transparent: !!spec.transparent || uniforms.uOpacity.value < 1,
    premultipliedAlpha: !!spec.premultiplied,
    side: o.side == null ? (spec.side == null ? FrontSide : spec.side) : o.side,
    depthWrite: spec.depthWrite == null ? true : spec.depthWrite,
    depthTest: spec.depthTest == null ? true : spec.depthTest,
  });
  stage.signals.bind(material, uniforms);
  material.name = 'stage:' + spec.kind;

  const flat = !surface && !o.map && !o.normalMap && uniforms.uVariation.value <= 0 && !spec.neverFlat;
  material.userData.stage = {
    kind: spec.kind,
    role: o.role || spec.role || 'object',
    lit: !!spec.lit,
    antiSparkle: spec.lit ? spec.antiSparkle !== false : true,
    flat,
    shades: spec.shades || [],          // uniforms that hold a shade or shadow colour
    fog: fog ? fog.uniforms.uFogColour : null,
    surface: surface ? surface.name : null,
    ...(spec.meta || {}),
  };

  const threeDispose = material.dispose.bind(material);
  material.dispose = () => {
    for (const item of owns) { if (item && item.release) item.release(); else if (item && item.dispose) item.dispose(); }
    owns.length = 0;
    threeDispose();
  };
  return material;
}

/** Mark any material so the gate treats it as set dressing (backdrops, floors) or as the hero. */
export function role(material, name) {
  material.userData.stage = { ...(material.userData.stage || {}), role: name };
  return material;
}
