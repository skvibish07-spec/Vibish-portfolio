// Readers of the shared pointer field.
//
// The field is one small texture per stage, bound to `uField` in every
// material: rg = flow + 0.5 (the way the pointer moved there, in screen
// heights, the same number along x and y), b = stroke weight (fades in about a
// second), a = linger (fades in two to three seconds).
//
// This file holds only strings, so render/chunks.js can import it into
// `CHUNK.field` with no import cycle. Every reader takes the screen uv of the
// point being drawn (`gl_FragCoord.xy / uResolution` in a fragment shader, the
// projected position in a vertex shader), so the same chunk works in both.
//
//   vec2  fieldFlow(s)                         flow at s, about -0.5..0.5, exactly 0 at rest
//   float fieldWeight(s) / fieldLinger(s)      0..1
//   vec3  fieldAt(s)                           xy flow, z weight
//   vec2  fieldDisplace(uv, s, amount)         uv moved along the flow (amount 0.1 = up to 5% of the screen height)
//   vec3  fieldSplit(map, uv, s, amount)       red and blue read at uv +- flow x amount (0.05)
//   float fieldMask(s)                         soft: smoothstep(0, 0.2, |flow|)
//   float fieldMask(s, hard)                   hard 1: a step at 0.1
//   vec2  fieldMosaic(uv, s, blocks, gain)     uv snapped to cell centres by the flow's strength, then pushed
//   vec2  fieldSlope(s)                        slope of the stroke, for normals
//   vec3  fieldEmboss(n, s, bump)              a view-space normal tilted by that slope (bump 1; clamped to +-0.75)
//   vec3  fieldPush(clip, amount)              for particles: xy = view-space push for a point at this clip position
//                                              (already scaled by its depth), z = stroke weight

export const FIELD_READERS = /* glsl */ `
#ifndef STAGE_FIELD
#define STAGE_FIELD
vec4 fieldRaw(vec2 s) { return texture(uField, s); }
// The dead zone makes rest exactly zero for 8-bit and float fields alike.
vec2 fieldFlowOf(vec4 f) { vec2 v = f.xy - 0.5; return v - clamp(v, -0.003, 0.003); }
vec2 fieldFlow(vec2 s) { return fieldFlowOf(texture(uField, s)); }
float fieldWeight(vec2 s) { return texture(uField, s).z; }
float fieldLinger(vec2 s) { return texture(uField, s).w; }
vec3 fieldAt(vec2 s) { vec4 f = texture(uField, s); return vec3(fieldFlowOf(f), f.z); }
vec2 fieldAspect() { return vec2(uResolution.y / uResolution.x, 1.0); }

vec2 fieldDisplace(vec2 uv, vec2 s, float amount) { return uv + fieldFlow(s) * fieldAspect() * amount; }

vec3 fieldSplit(sampler2D map, vec2 uv, vec2 s, float amount) {
  vec2 off = fieldFlow(s) * fieldAspect() * amount;
  return vec3(texture(map, uv + off).r, texture(map, uv).g, texture(map, uv - off).b);
}

float fieldMask(vec2 s) { return smoothstep(0.0, 0.2, length(fieldFlow(s))); }
float fieldMask(vec2 s, float hard) {
  float l = length(fieldFlow(s));
  return mix(smoothstep(0.0, 0.2, l), step(0.1, l), hard);
}

vec2 fieldMosaic(vec2 uv, vec2 s, float blocks, float gain) {
  float amount = clamp(length(fieldFlow(s)) * gain, 0.0, 1.0);
  vec2 cells = vec2(blocks * uResolution.x / uResolution.y, blocks);
  vec2 snapped = (floor(uv * cells) + 0.5) / cells;
  vec2 uv2 = mix(uv, snapped, amount);
  vec2 s2 = s + (uv2 - uv);
  return uv2 + fieldFlow(s2) * fieldAspect() * 0.1 * amount;
}

// Slope of the stroke (linger with a share of the fresh weight), per screen height.
float fieldHeight(vec2 s) { vec4 f = texture(uField, s); return f.w * 0.65 + f.z * 0.35; }
vec2 fieldSlope(vec2 s) {
  vec2 e = 1.75 / vec2(textureSize(uField, 0));
  float hx = fieldHeight(s + vec2(e.x, 0.0)) - fieldHeight(s - vec2(e.x, 0.0));
  float hy = fieldHeight(s + vec2(0.0, e.y)) - fieldHeight(s - vec2(0.0, e.y));
  return vec2(hx / (2.0 * e.x) * fieldAspect().x, hy / (2.0 * e.y));
}
vec3 fieldEmboss(vec3 n, vec2 s, float bump) {
  vec2 t = clamp(fieldSlope(s) * 0.085 * bump, -0.75, 0.75);
  return normalize(n - vec3(t, 0.0));
}

vec3 fieldPush(vec4 clip, float amount) {
  vec2 s = clip.xy / max(clip.w, 1e-4) * 0.5 + 0.5;
  vec4 f = texture(uField, clamp(s, 0.0, 1.0));
  float inside = step(0.0, s.x) * step(s.x, 1.0) * step(0.0, s.y) * step(s.y, 1.0);
  return vec3(fieldFlowOf(f) * amount * clip.w * inside, f.z * inside);
}
#endif
`;

/**
 * Fragment shaders only (it measures the surface with screen derivatives):
 *   vec3 fieldFurrow(n, viewPos, s, depth)   the stroke as a real furrow in the surface under it: the normal
 *                                            is tilted by the stroke's slope along the surface itself, so it
 *                                            reads right on a floor seen at a low angle. depth 1 = as deep as
 *                                            a twelfth of its distance from the eye.
 */
export const FIELD_SURFACE = /* glsl */ `
#ifndef STAGE_FIELD_SURFACE
#define STAGE_FIELD_SURFACE
vec3 fieldFurrow(vec3 n, vec3 viewPos, vec2 s, float depth) {
  // Slope of the stroke per pixel, from wide taps so the field's own texels never show.
  vec2 slope = fieldSlope(s) / vec2(uResolution.y, uResolution.y);
  float deep = depth * 0.08 * max(-viewPos.z, 0.1);
  vec3 px = dFdx(viewPos), py = dFdy(viewPos);
  vec3 a = cross(py, n), b = cross(n, px);
  float det = dot(px, a);
  vec3 grad = sign(det) * (slope.x * a + slope.y * b) * deep;
  return normalize(abs(det) * n + grad);
}
#endif
`;

const SMEAR = /* glsl */ `
uniform vec4 uSmear;      // x reach (screen heights per unit of flow), y colour split, z rainbow, w taps
vec3 fieldSmear(vec3 col, vec2 uv) {
  vec4 f = texture(uField, uv);
  vec2 flow = fieldFlowOf(f);
  float len = length(flow);
  // A still field leaves the frame untouched: one read, nothing else.
  if (len < 0.004 || uSmear.x <= 0.0 || uQuiet > 0.01) return col;
  vec3 base = texture(tScene, uv).rgb;
  vec2 reach = flow * vec2(uResolution.y / uResolution.x, 1.0) * uSmear.x * (0.35 + 0.65 * f.z);
  float taps = uPhone > 0.5 ? min(uSmear.w, 4.0) : uSmear.w;
  float start = blueNoise(gl_FragCoord.xy).g;
  vec3 sum = vec3(0.0);
  for (int i = 0; i < 9; i++) {
    if (float(i) >= taps) break;
    float t = (float(i) + start) / taps;
    vec2 at = uv - reach * t;
    vec2 wide = reach * uSmear.y;
    sum += vec3(texture(tScene, at - wide).r, texture(tScene, at).g, texture(tScene, at + wide).b);
  }
  vec3 smeared = sum / taps;
  if (uSmear.z > 0.0) {
    float fall = smoothstep(0.02, 0.25, len) * f.z;
    smeared += sin((flow.x + flow.y) * 40.0 + vec3(0.0, 2.0, 4.0)) * fall * max(abs(flow.x), abs(flow.y)) * uSmear.z;
  }
  // What the final pass already added (bloom, colour split at the frame edge) is kept.
  return mix(base, smeared, 0.8) + (col - base);
}
`;

/**
 * field.smear(stage, { amount 1, split 0.35, rainbow 0, taps 9 })
 * The finished frame drags behind the pointer like wet ink and settles: the
 * final pass steps its lookup against the flow (9 taps, 4 on phones, started
 * at a blue-noise offset) and reads red and blue a little apart along it.
 * One texture read when the field is still. Call it before stage.start().
 * Returns { uniforms, set({ amount, split, rainbow }), remove() }.
 */
export function fieldSmear(stage, options = {}) {
  const o = { amount: 1, split: 0.35, rainbow: 0, taps: 9, ...options };
  const reduced = stage.quality.reduced ? 0.5 : 1;
  const uniforms = { uSmear: { value: [0.11 * o.amount * reduced, o.split, o.rainbow, Math.max(1, Math.min(9, Math.round(o.taps)))] } };
  const add = () => stage.pipeline.addEffect({ name: 'fieldSmear', slot: 'hdr', glsl: FIELD_READERS + SMEAR, uniforms });
  let remove = null;
  if (stage.pipeline) remove = add();
  else stage._fieldEffects = (stage._fieldEffects || []).concat(() => { remove = add(); });
  return {
    uniforms,
    set(next = {}) {
      const u = uniforms.uSmear.value;
      if (next.amount != null) u[0] = 0.11 * next.amount * reduced;
      if (next.split != null) u[1] = next.split;
      if (next.rainbow != null) u[2] = next.rainbow;
      stage.invalidate(2);
      return this;
    },
    remove() { if (remove) remove(); remove = null; },
  };
}
