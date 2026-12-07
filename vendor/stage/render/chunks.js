// Shared GLSL. Every chunk is guarded, so a shader may include any mix of
// them in any order and repeats are skipped by the preprocessor.
// Modules compose these; nobody rewrites noise, dither or the join front.

import { FIELD_READERS, FIELD_SURFACE } from '../field/readers.js';

/** Tone curve knee: scene values below it reach the screen unchanged. */
export const TONE_KNEE = 0.9;

/** Uniform declarations for everything `signals.bind(material)` provides. */
const signals = /* glsl */ `
#ifndef STAGE_SIGNALS
#define STAGE_SIGNALS
uniform float uTime;
uniform float uDt;
uniform float uFrame;
uniform vec2 uResolution;
uniform float uDpr;
uniform float uScroll;
uniform float uVelocity;
uniform float uProgress;
uniform float uEnter;
uniform float uLeave;
uniform float uVeil;
uniform vec2 uPointer;
uniform vec2 uPointerNdc;
uniform float uPointerSpeed;
uniform float uPointerPresence;
uniform sampler2D uField;
uniform sampler2D uBlueNoise;
uniform sampler2D uNoise;
uniform sampler2D uNext;
uniform float uPhone;
uniform float uTier;
uniform float uReduced;
uniform vec3 uPaper;
uniform vec3 uInk;
uniform vec3 uAccent;
uniform vec3 uShade;
uniform vec3 uFog;
#endif
`;

/** Second scene output. Fragment shaders only. Write `gBloom = vec4(rgb * weight, alpha)`. */
const out = /* glsl */ `
#ifndef STAGE_OUT
#define STAGE_OUT
layout(location = 1) out highp vec4 gBloom;
#endif
`;

const common = /* glsl */ `
#ifndef STAGE_COMMON
#define STAGE_COMMON
#define STAGE_PI 3.141592653589793
#define STAGE_TAU 6.283185307179586
float sat(float x) { return clamp(x, 0.0, 1.0); }
vec3 sat(vec3 x) { return clamp(x, 0.0, 1.0); }
float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
float remap(float x, float a, float b) { return clamp((x - a) / (b - a), 0.0, 1.0); }
mat2 rot2(float a) { float c = cos(a), s = sin(a); return mat2(c, -s, s, c); }
float easeInOut(float t) { t = clamp(t, 0.0, 1.0); return t < 0.5 ? 4.0 * t * t * t : 1.0 - pow(-2.0 * t + 2.0, 3.0) * 0.5; }
float stepTime(float t, float rate) { return floor(t * rate) / rate; }
#endif
`;

/**
 * Noise. Integer hashes, value and gradient noise, fbm, a periodic gradient
 * noise for baking tiles, and `tnoise(uv)` which reads the baked tile:
 * r = smooth gradient noise, g = fbm, b = white, a = cell edges (cracks).
 * Prefer `tnoise` at run time: one read instead of a noise function.
 */
const noise = signals + common + /* glsl */ `
#ifndef STAGE_NOISE
#define STAGE_NOISE
uint stageMix(uint x) {
  x ^= x >> 16; x *= 0x9e3779b1u;
  x ^= x >> 13; x *= 0x85ebca77u;
  x ^= x >> 16;
  return x;
}
uint stageMix(ivec2 p) { return stageMix(uint(p.x) + stageMix(uint(p.y) + 0x27d4eb2fu)); }
uint stageMix(ivec3 p) { return stageMix(uint(p.x) + stageMix(uint(p.y) + stageMix(uint(p.z) + 0x165667b1u))); }
float stageUnit(uint h) { return float(h >> 8) * (1.0 / 16777216.0); }
float hash11(float p) { return stageUnit(stageMix(uint(int(floor(p))))); }
float hash12(vec2 p) { return stageUnit(stageMix(ivec2(floor(p)))); }
float hash13(vec3 p) { return stageUnit(stageMix(ivec3(floor(p)))); }
vec2 hash22(vec2 p) { uint h = stageMix(ivec2(floor(p))); return vec2(stageUnit(h), stageUnit(stageMix(h + 0x68bc21ebu))); }
vec3 hash33(vec3 p) { uint h = stageMix(ivec3(floor(p))); uint h2 = stageMix(h + 0x68bc21ebu); return vec3(stageUnit(h), stageUnit(h2), stageUnit(stageMix(h2 + 0x02e5be93u))); }

float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash12(i), hash12(i + vec2(1.0, 0.0)), u.x),
             mix(hash12(i + vec2(0.0, 1.0)), hash12(i + vec2(1.0, 1.0)), u.x), u.y);
}
float vnoise(vec3 p) {
  vec3 i = floor(p), f = fract(p);
  vec3 u = f * f * (3.0 - 2.0 * f);
  float a = mix(hash13(i), hash13(i + vec3(1.0, 0.0, 0.0)), u.x);
  float b = mix(hash13(i + vec3(0.0, 1.0, 0.0)), hash13(i + vec3(1.0, 1.0, 0.0)), u.x);
  float c = mix(hash13(i + vec3(0.0, 0.0, 1.0)), hash13(i + vec3(1.0, 0.0, 1.0)), u.x);
  float d = mix(hash13(i + vec3(0.0, 1.0, 1.0)), hash13(i + vec3(1.0, 1.0, 1.0)), u.x);
  return mix(mix(a, b, u.y), mix(c, d, u.y), u.z);
}
vec2 stageGrad(ivec2 i) { float a = stageUnit(stageMix(i)) * STAGE_TAU; return vec2(cos(a), sin(a)); }
// Gradient noise, about -0.7..0.7. period > 0 makes it repeat every period cells.
float gnoise(vec2 p, float period) {
  ivec2 i = ivec2(floor(p));
  vec2 f = fract(p);
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  ivec2 i00 = i, i10 = i + ivec2(1, 0), i01 = i + ivec2(0, 1), i11 = i + ivec2(1, 1);
  if (period > 0.0) {
    ivec2 m = ivec2(int(period));
    i00 = ((i00 % m) + m) % m; i10 = ((i10 % m) + m) % m;
    i01 = ((i01 % m) + m) % m; i11 = ((i11 % m) + m) % m;
  }
  float a = dot(stageGrad(i00), f);
  float b = dot(stageGrad(i10), f - vec2(1.0, 0.0));
  float c = dot(stageGrad(i01), f - vec2(0.0, 1.0));
  float d = dot(stageGrad(i11), f - vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}
float gnoise(vec2 p) { return gnoise(p, 0.0); }
float fbm(vec2 p) {
  float sum = 0.0, amp = 0.5;
  for (int i = 0; i < 4; i++) { sum += amp * gnoise(p); p = p * 2.03 + 17.7; amp *= 0.5; }
  return sum;
}
// Baked tile: r smooth, g fbm, b white, a cell edges. All 0..1, repeats at uv 1.
vec4 tnoise(vec2 uv) { return texture(uNoise, uv); }
#endif
`;

/** Blue noise by screen pixel. `blueNoise` moves every frame; `blueNoiseStill` does not. */
const blueNoise = signals + /* glsl */ `
#ifndef STAGE_BLUE
#define STAGE_BLUE
vec4 blueNoiseStill(vec2 fragCoord) {
  return texture(uBlueNoise, fragCoord / vec2(textureSize(uBlueNoise, 0)));
}
vec4 blueNoise(vec2 fragCoord) {
  vec2 size = vec2(textureSize(uBlueNoise, 0));
  vec2 shift = floor(fract(uFrame * vec2(0.7548776662, 0.5698402910)) * size);
  return texture(uBlueNoise, (fragCoord + shift) / size);
}
// Start offset for a multi-tap loop: a different fraction of one step per pixel and frame.
float jitter(vec2 fragCoord) { return blueNoise(fragCoord).r; }
#endif
`;

/** Banding guards. `dither` for the last write, `ditherSoft` before a gradient lookup. */
const dither = blueNoise + /* glsl */ `
#ifndef STAGE_DITHER
#define STAGE_DITHER
vec3 dither(vec3 c, vec2 fragCoord) {
  vec4 b = blueNoise(fragCoord);
  return c + (b.r + b.g - 1.0) / 255.0;
}
float ditherSoft(vec2 fragCoord) { return (blueNoiseStill(fragCoord).b - 0.5) * 0.0045; }
#endif
`;

/**
 * The one front function every join, reveal and wipe uses.
 * `over` = edge width + noise amount + half the tilt. Nothing shows at p = 0,
 * nothing is left at p = 1.
 */
const front = common + /* glsl */ `
#ifndef STAGE_FRONT
#define STAGE_FRONT
float joinFront(float p, float over) { return p * (1.0 + 2.0 * over) - over; }
float joinEnvelope(float p) { return sin(STAGE_PI * clamp(p, 0.0, 1.0)); }
// 1 on the front, 0 beyond width. e is the signed distance to the front.
float joinRim(float e, float width) { return 1.0 - smoothstep(0.0, width, abs(e)); }
#endif
`;

/** Tinted shade: shadows keep colour and never reach black. */
const shade = common + /* glsl */ `
#ifndef STAGE_SHADE
#define STAGE_SHADE
vec3 rgb2hsv(vec3 c) {
  float mx = max(c.r, max(c.g, c.b)), mn = min(c.r, min(c.g, c.b));
  float d = mx - mn, h = 0.0;
  if (d > 1e-5) {
    if (mx == c.r) h = mod((c.g - c.b) / d, 6.0);
    else if (mx == c.g) h = (c.b - c.r) / d + 2.0;
    else h = (c.r - c.g) / d + 4.0;
    h /= 6.0;
  }
  return vec3(h, mx > 1e-5 ? d / mx : 0.0, mx);
}
vec3 hsv2rgb(vec3 c) {
  vec3 k = abs(mod(c.x * 6.0 + vec3(0.0, 4.0, 2.0), 6.0) - 3.0) - 1.0;
  return c.z * mix(vec3(1.0), clamp(k, 0.0, 1.0), c.y);
}
vec3 shadeOf(vec3 c) { vec3 h = rgb2hsv(c); h.x = fract(h.x - 0.02); h.z *= 0.5; return hsv2rgb(h); }
float shadeEdge(float ndl) { return smoothstep(0.2, 0.4, ndl); }
float litFloor(float ndl) { return clamp(ndl, 0.0, 1.0) * 0.6 + 0.4; }
vec3 twoTone(vec3 base, float ndl) { return mix(shadeOf(base), base, shadeEdge(ndl)); }
#endif
`;

/**
 * Fog toward the world fog colour (uFog) by view distance and by height.
 * dist = (near, far, strength), high = (bottom, top, strength): fog is full
 * at `bottom` and gone at `top`. uVeil (set by a cover join) forces full fog.
 */
const fog = dither + /* glsl */ `
#ifndef STAGE_FOG
#define STAGE_FOG
float fogAmount(float viewDistance, float height, vec3 dist, vec3 high) {
  float byDistance = smoothstep(dist.x, dist.y, viewDistance) * dist.z;
  float byHeight = (1.0 - smoothstep(high.x, high.y, height)) * high.z;
  return clamp(1.0 - (1.0 - byDistance) * (1.0 - byHeight), 0.0, 1.0);
}
vec3 applyFog(vec3 c, vec3 fogColour, float amount, vec2 fragCoord) {
  amount = clamp(max(amount, uVeil) + ditherSoft(fragCoord) * 4.0, 0.0, 1.0);
  return mix(c, fogColour, amount);
}
vec3 applyFog(vec3 c, float amount, vec2 fragCoord) { return applyFog(c, uFog, amount, fragCoord); }
#endif
`;

/**
 * Pointer field readers (field/readers.js lists them). uField: xy = flow + 0.5, z = stroke
 * weight, w = linger. Every reader takes the screen uv, so the chunk works in vertex shaders too.
 */
const field = signals + FIELD_READERS;
/** The same, plus fieldFurrow (fragment shaders only). */
const fieldSurface = field + FIELD_SURFACE;

/** Cover fit and rounded boxes for picture planes. */
const cover = /* glsl */ `
#ifndef STAGE_COVER
#define STAGE_COVER
// scale: each value 1 or more (see coverScale in core/mirror.js).
vec2 coverUv(vec2 uv, vec2 scale, vec2 offset) { return offset + 0.5 + (uv - 0.5) / scale; }
float roundedBox(vec2 p, vec2 halfSize, float radius) {
  vec2 q = abs(p) - halfSize + radius;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - radius;
}
// 1 inside a rounded box of sizePx, with a one-pixel soft edge.
float boxMask(vec2 uv, vec2 sizePx, float radiusPx) {
  float d = roundedBox((uv - 0.5) * sizePx, sizePx * 0.5, min(radiusPx, min(sizePx.x, sizePx.y) * 0.5));
  float w = max(fwidth(d), 1e-4);
  return 1.0 - smoothstep(-w, 0.0, d);
}
#endif
`;

/**
 * The quiet state shown behind DOM chapters: the picture dims toward paper
 * and keeps its edge lines. `edge` is a 0..1 edge strength the caller measures.
 */
const quiet = signals + common + /* glsl */ `
#ifndef STAGE_QUIET
#define STAGE_QUIET
vec3 stageQuiet(vec3 c, float edge, float q) {
  vec3 base = mix(uPaper, uInk, 0.035);
  vec3 engraved = mix(base, uInk, clamp(edge, 0.0, 1.0) * 0.42);
  engraved = mix(engraved, c, 0.1);
  return mix(c, engraved, q);
}
#endif
`;

/** Tone curve and display encoding. Final pass only. */
const tone = /* glsl */ `
#ifndef STAGE_TONE
#define STAGE_TONE
#define STAGE_KNEE ${TONE_KNEE.toFixed(4)}
// Identity below the knee, a smooth shoulder to 1 above it.
vec3 stageTone(vec3 x) {
  x = max(x, 0.0);
  vec3 over = max(x - STAGE_KNEE, 0.0) / (1.0 - STAGE_KNEE);
  vec3 e = exp(-2.0 * over);
  vec3 shoulder = STAGE_KNEE + (1.0 - STAGE_KNEE) * (1.0 - e) / (1.0 + e);
  return mix(x, shoulder, step(STAGE_KNEE, x));
}
vec3 stageEncode(vec3 c) {
  c = clamp(c, 0.0, 1.0);
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}
#endif
`;

/**
 * Inverse of the tone curve, for pictures drawn into a room or onto a
 * DOM-bound plane: `stageUntone(texel.rgb)` reaches the screen as the picture's
 * own colour. (sceneColor() in core/signals.js is the same thing for one colour.)
 */
const untone = /* glsl */ `
#ifndef STAGE_UNTONE
#define STAGE_UNTONE
vec3 stageUntone(vec3 x) {
  const float knee = ${TONE_KNEE.toFixed(4)};
  vec3 y = min(max(x - knee, 0.0) / (1.0 - knee), 0.995);
  vec3 lifted = knee + (1.0 - knee) * 0.5 * log((1.0 + y) / (1.0 - y));
  return mix(x, lifted, step(knee, x));
}
#endif
`;

/** Vertex shader for a clip-space fullscreen triangle. */
const screenVert = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

export const CHUNK = {
  signals, out, common, noise, blueNoise, dither, front, shade, fog, field, fieldSurface, cover, quiet, tone, untone, screenVert,
  /** Usual fragment header: bloom output + signals + common helpers. */
  frag: out + signals + common,
  /** Usual vertex header: signals + common helpers. */
  vert: signals + common,
};

/**
 * Make a stock three.js material write the bloom output, so it can be drawn
 * into a room. `glow` is a GLSL vec3 expression; `gl_FragColor` holds the
 * finished colour at that point.
 */
export function stockGlow(material, glow = 'vec3(0.0)') {
  const previous = material.onBeforeCompile;
  material.onBeforeCompile = (shader, renderer) => {
    if (previous) previous.call(material, shader, renderer);
    shader.fragmentShader = out + shader.fragmentShader.replace(/}\s*$/, `  gBloom = vec4(${glow}, gl_FragColor.a);\n}`);
  };
  material.customProgramCacheKey = () => 'stage-glow:' + glow;
  material.needsUpdate = true;
  return material;
}
