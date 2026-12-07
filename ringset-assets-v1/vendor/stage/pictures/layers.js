// The layer set: one photograph cut into 3 to 6 layers (back to front, the
// farthest solid), put back together in one shader. Each layer slides by its
// own depth with the pointer and with the scroll, one layer of drifting mist
// (or dust) hangs between two depths, and grain goes on last. Nothing is lit:
// the light is already in the photograph.
//
//   pictures.layers(stage?, element, { layers: 'photo.layers.json' })
//   <img data-stage="layers" data-layers="photo.layers.json" src="photo.jpg" alt="...">
//
// The element's own image is the flat photograph: it is what shows before the
// layers load, with no WebGL, and to screen readers.

import { Vector2, Vector4, Color } from '../lib/three.module.min.js';
import { clamp } from '../core/clock.js';
import { Picture } from './plane.js';
import { args, element, loadImage, imageTexture, blank, linearColour } from './shared.js';
import { palette } from './light.js';

const MAX = 6;

const each = (fn) => Array.from({ length: MAX }, (_, i) => fn(i)).join('\n');

const SOURCE = /* glsl */ `
${each((i) => `uniform sampler2D uLayer${i};`)}
uniform float uLayerDepth[${MAX}];
uniform float uLayerCount;
uniform vec4 uLayerMove;     // xy pointer shift per unit of depth, z scroll shift per unit of depth, w pivot depth
uniform vec4 uMist;          // x after which layer, y amount, z scale, w speed
uniform vec4 uMistBand;      // x centre height (0 bottom .. 1 top), y half height, z 1 = dust, w spare
uniform vec3 uMistColour;
uniform vec2 uMistWind;
uniform vec2 uLayerFit;      // x shrink (so edges never show at full tilt), y grain

vec2 layerUv(vec2 uv, float d) {
  float k = d - uLayerMove.w;
  return (uv - 0.5) * uLayerFit.x + 0.5 + vec2(uLayerMove.x, uLayerMove.y - uLayerMove.z) * k;
}
vec3 layerMist(vec3 col, vec2 uv, float d) {
  vec2 q = layerUv(uv, d + 0.06);
  vec2 p = q * vec2(uSize.x / uSize.y, 1.0) * uMist.z;
  vec2 drift = uMistWind * uTime * uMist.w;
  float a;
  if (uMistBand.z > 0.5) {
    // Dust: sparse specks that drift and wink.
    float n = tnoise(p * 2.4 + drift).b;
    float wink = 0.6 + 0.4 * sin(uTime * 1.3 + tnoise(p * 2.4 + drift).r * 30.0);
    a = smoothstep(0.93, 1.0, n) * wink;
  } else {
    float n = tnoise(p * 0.33 + drift).g * 0.65 + tnoise(p * 0.85 + drift * 1.7 + 0.37).r * 0.35;
    a = smoothstep(0.36, 0.8, n);
  }
  float band = 1.0 - smoothstep(0.0, max(uMistBand.y, 1e-3), abs(q.y - uMistBand.x));
  return mix(col, uMistColour, clamp(a * band * uMist.y, 0.0, 1.0));
}
vec4 layersRead(vec2 uv, float lod) {
  vec3 col = vec3(0.0);
  vec4 t;
  if (uLayerCount < 0.5) col = textureLod(uMap, pictureUv(uv), lod).rgb;      // not loaded yet: the flat photograph
${each((i) => `  if (uLayerCount > ${i}.5) {
    t = textureLod(uLayer${i}, pictureUv(layerUv(uv, uLayerDepth[${i}])), lod);
    col = ${i === 0 ? 't.rgb' : 'mix(col, t.rgb, t.a)'};
    if (uMist.y > 0.0 && abs(uMist.x - ${i}.0) < 0.5) col = layerMist(col, uv, uLayerDepth[${i}]);
  }`)}
  vec3 s = sqrt(max(col, 0.0)) + (hash12(floor(uv * uSize) + 9.0) - 0.5) * uLayerFit.y;      // grain, in the eye's own scale
  return vec4(max(s, 0.0) * max(s, 0.0), 1.0);
}
vec4 pictureAt(vec2 uv) { return layersRead(uv, pictureLod(1.0 / uDpr)); }
vec4 pictureAtLod(vec2 uv, float px) { return layersRead(uv, pictureLod(px)); }
`;

/**
 * pictures.layers(stage?, element, options)
 *   layers   the .layers.json from `sp layers` (or data-layers), or [{ file, depth }] back to front      required
 *   tilt     0.07   how far the nearest layer slides against the farthest, per card height of pointer travel
 *   travel   0.09   the same for one pass through the window (scroll)
 *   pivot    0.5    the depth that stays put
 *   mist     { after: 1, amount: 0.32, colour: 'auto', scale: 1, speed: 0.012, wind: [1, 0.15], height: 0.45, spread: 0.45, dust: false }
 *            `after` is the layer it hangs in front of; 'auto' takes the lightest colour of the farthest layer; false for none
 *   grain    0.03
 *   plus everything a plane takes (lens, reveal, hero ...).
 */
export function layers(a, b, c) {
  const [stage, target, o] = args(a, b, c);
  const el = element(target);
  const src = o.layers || el.dataset.layers;
  if (!src) throw new Error('Stage pictures: a layer set needs its layers (options.layers or data-layers). Make them with `sp layers <image>`.');
  const m = o.mist === false ? null : { after: 1, amount: 0.32, colour: 'auto', scale: 1, speed: 0.012, wind: [1, 0.15], height: 0.45, spread: 0.45, dust: false, ...(o.mist || {}) };
  const tilt = o.tilt == null ? 0.07 : o.tilt, travel = o.travel == null ? 0.09 : o.travel, pivot = o.pivot == null ? 0.5 : o.pivot;
  const reach = 1.2;
  const uniforms = {
    uLayerDepth: { value: new Array(MAX).fill(0) },
    uLayerCount: { value: 0 },
    uLayerMove: { value: new Vector4(0, 0, 0, pivot) },
    uMist: { value: new Vector4(m ? m.after : 0, m ? m.amount : 0, m ? m.scale : 1, m ? m.speed : 0) },
    uMistBand: { value: new Vector4(m ? m.height : 0.5, m ? m.spread : 0.5, m && m.dust ? 1 : 0, 0) },
    uMistColour: { value: m && m.colour !== 'auto' ? linearColour(stage, m.colour) : linearColour(stage, 'paper') },
    uMistWind: { value: new Vector2(...(m ? m.wind : [1, 0])) },
    uLayerFit: { value: new Vector2(1 / (1 + 2 * (tilt * reach + Math.abs(travel) * 0.5) * Math.max(pivot, 1 - pivot)), o.grain == null ? 0.03 : o.grain) },
  };
  for (let i = 0; i < MAX; i++) uniforms['uLayer' + i] = { value: blank() };
  const textures = [];
  const info = { count: 0, depths: [] };

  const list = Array.isArray(src)
    ? Promise.resolve({ base: location.href, layers: src })
    : fetch(src).then((r) => { if (!r.ok) throw new Error(`Stage pictures: could not load ${src}`); return r.json(); }).then((json) => ({ base: new URL(src, location.href).href, layers: json.layers }));
  const ready = list.then(({ base, layers: files }) => {
    const use = files.slice(0, MAX);
    return Promise.all(use.map((f) => loadImage(new URL(f.file, base).href))).then((images) => {
      if (disposed) return;
      images.forEach((img, i) => {
        const t = imageTexture(img);
        textures.push(t);
        uniforms['uLayer' + i].value = t;
        uniforms.uLayerDepth.value[i] = use[i].depth == null ? i / Math.max(use.length - 1, 1) : use[i].depth;
      });
      // Mist in the picture's own air: the lightest colour of the farthest layer.
      if (m && m.colour === 'auto') uniforms.uMistColour.value.set(palette(images[0]).light);
      info.count = use.length;
      info.depths = uniforms.uLayerDepth.value.slice(0, use.length);
      if (m) uniforms.uMist.value.x = clamp(m.after, 0, use.length - 1);
      uniforms.uLayerCount.value = use.length;
      stage.invalidate(3);
    });
  }).catch((e) => { console.warn('[stage] ' + e.message + ' (the picture stays flat)'); });

  let disposed = false;
  const picture = new Picture(stage, el, o, {
    kind: 'layers', source: SOURCE, uniforms, ready,
    ambient: !!m && m.amount > 0 && m.speed > 0,
    tick(p, frame, top) {
      const r = p.item.rect, h = Math.max(r.height, 1);
      let ox = (frame.x - (r.left + r.width / 2)) / h, oy = -(frame.y - (top + h / 2)) / h;
      const len = Math.hypot(ox, oy);
      if (len > reach) { ox *= reach / len; oy *= reach / len; }
      const amp = frame.reduced ? 0 : frame.amplitude;
      uniforms.uLayerMove.value.set(ox * tilt * amp, oy * tilt * amp, (p.item.inView - 0.5) * travel * (frame.reduced ? 0 : 1), pivot);
      return false;
    },
    dispose() { disposed = true; for (const t of textures) t.dispose(); textures.length = 0; },
  });
  picture.layers = info;
  return picture;
}
