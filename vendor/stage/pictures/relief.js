// Photo relief: a flat photograph that takes a moving light.
//
// The surface normal comes from the slope of the depth map, fine detail from
// the slope of the photograph's own brightness (grooves, grain and painted
// lines catch the light), and a soft shadow from marching the depth map toward
// the light. The light is a small lamp that follows the pointer just above
// the surface, so the side of the picture nearest the pointer is lit and the
// far side falls into a tinted shade (never black). There is no light object.
//
//   pictures.relief(stage?, element, { depth: 'photo.depth.png' })
//   <img data-stage="relief" data-depth="photo.depth.png" src="photo.jpg" alt="...">

import { Vector3, Vector4, Color } from '../lib/three.module.min.js';
import { Picture } from './plane.js';
import { loadDepth } from './depth.js';
import { args, element, blank, linearColour } from './shared.js';

const SOURCE = /* glsl */ `
uniform sampler2D uDepth;
uniform vec3 uLight;         // xy from the card's centre, z above the surface: card heights
uniform vec4 uRelief;        // x height of the relief (card heights), y detail, z shadow strength, w floor of light
uniform vec4 uReliefMore;    // x reach of the lamp (card heights), y gain where lit, z shadow softness, w steps
uniform vec3 uReliefShade;   // what unlit parts are multiplied by

float reliefDepth(vec2 uv) { return textureLod(uDepth, pictureUv(uv), 0.0).r; }

vec4 reliefRead(vec2 uv, float lod) {
  float aspect = uSize.x / uSize.y;
  vec2 unit = vec2(aspect, 1.0);
  vec4 c = textureLod(uMap, pictureUv(uv), lod);
  // Slope of the depth map, measured about one of its texels apart, in card heights.
  vec2 e = 1.6 / vec2(textureSize(uDepth, 0)) * uCover * uInner.x;
  float d = reliefDepth(uv);
  vec2 slope = vec2(reliefDepth(uv + vec2(e.x, 0.0)) - reliefDepth(uv - vec2(e.x, 0.0)),
                    reliefDepth(uv + vec2(0.0, e.y)) - reliefDepth(uv - vec2(0.0, e.y))) * 0.5 * uRelief.x / (e * unit);
  // Detail: the same slope on the photograph's own brightness.
  vec2 f = 1.5 / uSize;
  vec2 fine = vec2(
    pictureLuma(textureLod(uMap, pictureUv(uv + vec2(f.x, 0.0)), lod).rgb) - pictureLuma(textureLod(uMap, pictureUv(uv - vec2(f.x, 0.0)), lod).rgb),
    pictureLuma(textureLod(uMap, pictureUv(uv + vec2(0.0, f.y)), lod).rgb) - pictureLuma(textureLod(uMap, pictureUv(uv - vec2(0.0, f.y)), lod).rgb)) * uRelief.y;
  vec3 n = normalize(vec3(-slope - fine, 1.0));

  vec3 S = vec3((uv - 0.5) * unit, d * uRelief.x);
  vec3 toLight = vec3(uLight.xy, uLight.z + uRelief.x) - S;
  float dist = length(toLight);
  vec3 L = toLight / max(dist, 1e-4);
  float facing = clamp(dot(n, L), 0.0, 1.0);
  float closeness = 1.0 / (1.0 + dist * dist / (uReliefMore.x * uReliefMore.x));

  // Soft shadow: walk toward the lamp; anything standing above the ray blocks it, softer with distance.
  float steps = uPhone > 0.5 ? min(uReliefMore.w, 8.0) : uReliefMore.w;
  float jit = jitter(gl_FragCoord.xy);
  float span = min(length(toLight.xy), 0.55);
  vec2 dir = toLight.xy / max(length(toLight.xy), 1e-4);
  float rise = toLight.z / max(length(toLight.xy), 1e-4);
  float blocked = 0.0;
  for (int i = 0; i < 24; i++) {
    if (float(i) >= steps) break;
    float t = (float(i) + 0.35 + jit * 0.65) / steps;
    float along = span * t;
    float ray = S.z + rise * along + 0.004;
    float there = reliefDepth((S.xy + dir * along) / unit + 0.5) * uRelief.x;
    blocked = max(blocked, clamp((there - ray) / (uReliefMore.z * (t * 3.0 + 1.0)), 0.0, 1.0));
  }
  float light = facing * closeness * (1.0 - blocked * uRelief.z);
  light = uRelief.w + (1.0 - uRelief.w) * smoothstep(0.0, 0.85, light);
  c.rgb *= mix(uReliefShade, vec3(uReliefMore.y), light);
  return c;
}
vec4 pictureAt(vec2 uv) { return reliefRead(uv, pictureLod(1.0 / uDpr)); }
vec4 pictureAtLod(vec2 uv, float px) { return reliefRead(uv, pictureLod(px)); }
`;

/**
 * pictures.relief(stage?, element, options)
 *   depth     the depth map file (or data-depth)                                    required
 *   height    0.16   how tall the relief stands, in card heights
 *   detail    1.2    how strongly the photograph's own brightness tilts the surface
 *   lamp      0.32   height of the light above the surface (card heights): lower is more raking
 *   reach     0.9    distance at which the lamp has lost half its strength
 *   shadow    0.85   strength of the cast shadow; softness 0.035
 *   floor     0.1    light that reaches everything
 *   gain      1.3    brightness where fully lit
 *   shade     [0.36, 0.38, 0.5]  multiplier where unlit (a cool tint, never black) or a CSS colour
 *   rest      [-0.45, 0.4]  where the lamp sits (card heights from the centre) with no pointer and under reduced motion
 *   steps     14     shadow steps (8 on phones)
 *   size, depthBlur   depth-map working size and blur; the default blur is wider than the depth card's
 *   plus everything a plane takes (lens, reveal, hero ...).
 */
export function relief(a, b, c) {
  const [stage, target, o] = args(a, b, c);
  const el = element(target);
  const src = o.depth || el.dataset.depth;
  if (!src) throw new Error('Stage pictures: a relief needs a depth map (options.depth or data-depth). Make one with `sp depth <image>`.');
  const phone = stage.quality.tier <= 1;
  const rest = o.rest || [-0.45, 0.4];
  const lamp = o.lamp == null ? 0.32 : o.lamp;
  const shade = Array.isArray(o.shade) ? new Color(o.shade[0], o.shade[1], o.shade[2]) : o.shade ? linearColour(stage, o.shade) : new Color(0.36, 0.38, 0.5);
  const uniforms = {
    uDepth: { value: blank() },
    uLight: { value: new Vector3(rest[0], rest[1], lamp) },
    uRelief: { value: new Vector4(o.height == null ? 0.16 : o.height, o.detail == null ? 1.2 : o.detail, o.shadow == null ? 0.85 : o.shadow, o.floor == null ? 0.1 : o.floor) },
    uReliefMore: { value: new Vector4(o.reach == null ? 0.9 : o.reach, o.gain == null ? 1.3 : o.gain, o.softness == null ? 0.035 : o.softness, o.steps || 14) },
    uReliefShade: { value: shade },
  };
  const size = o.size || (phone ? 256 : 512);
  const ready = loadDepth(src, { size, blur: o.depthBlur != null ? o.depthBlur : Math.max(3, Math.round(size / 128)) }).then((map) => {
    uniforms.uDepth.value = map.texture;
    stage.invalidate(3);
  }).catch((e) => { console.warn('[stage] ' + e.message + ' (the relief stays flat)'); });

  return new Picture(stage, el, o, {
    kind: 'relief', source: SOURCE, uniforms, ready,
    tick(p, frame, top) {
      const r = p.item.rect, h = Math.max(r.height, 1);
      const aspect = r.width / h;
      let x = (frame.x - (r.left + r.width / 2)) / h, y = -(frame.y - (top + h / 2)) / h;
      // The lamp stays near the card: just past its edge at most.
      x = Math.min(Math.max(x, -0.5 * aspect - 0.25), 0.5 * aspect + 0.25);
      y = Math.min(Math.max(y, -0.75), 0.75);
      // With nobody there (no pointer yet, reduced motion) it rests where the picture was designed to be lit from.
      const k = frame.reduced ? 0 : Math.min(frame.presence * 4, 1);
      uniforms.uLight.value.set(rest[0] * aspect + (x - rest[0] * aspect) * k, rest[1] + (y - rest[1]) * k, lamp);
      return false;
    },
  });
}
