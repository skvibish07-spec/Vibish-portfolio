// The depth card: a photograph plus its depth map, seen from a virtual eye.
//
// The eye sits several card heights above the card and moves with the pointer
// and with the scroll. Each pixel shoots a ray from the eye into the depth map
// (a fixed number of steps, started at a blue-noise fraction of one step), so
// near and far parts of the photograph slide against each other. Parts away
// from the focus depth blur, the focus follows the pointer, and far parts
// fade toward the page colour, so the card belongs to the page it sits on.
//
//   pictures.depth(stage?, element, { depth: 'photo.depth.png' })
//   <img data-stage="depth" data-depth="photo.depth.png" src="photo.jpg" alt="...">
//
// On touch screens the pointer service's ghost pointer and the scroll move the
// eye. Under reduced motion the eye rests over the card's centre.
//
// The depth-map loader is shared with the relief: 8-bit grey (near = white) to
// floats, blurred enough to merge the 256 steps, stored as half floats.

import { DataTexture, DataUtils, RedFormat, HalfFloatType, LinearFilter, ClampToEdgeWrapping, Vector2, Vector4 } from '../lib/three.module.min.js';
import { clamp, damp } from '../core/clock.js';
import { Picture } from './plane.js';
import { Tween, args, element, loadImage, blank, linearColour } from './shared.js';

const cache = new Map();

function boxBlur(src, w, h, radius) {
  const tmp = new Float32Array(src.length), out = new Float32Array(src.length);
  const span = radius * 2 + 1;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let sum = 0;
    for (let x = -radius; x <= radius; x++) sum += src[row + Math.min(Math.max(x, 0), w - 1)];
    for (let x = 0; x < w; x++) {
      tmp[row + x] = sum / span;
      sum += src[row + Math.min(x + radius + 1, w - 1)] - src[row + Math.max(x - radius, 0)];
    }
  }
  for (let x = 0; x < w; x++) {
    let sum = 0;
    for (let y = -radius; y <= radius; y++) sum += tmp[Math.min(Math.max(y, 0), h - 1) * w + x];
    for (let y = 0; y < h; y++) {
      out[y * w + x] = sum / span;
      sum += tmp[Math.min(y + radius + 1, h - 1) * w + x] - tmp[Math.max(y - radius, 0) * w + x];
    }
  }
  return out;
}

/**
 * Load a depth map (grey, near = white) for shaders that read its slope.
 * options: size 512 (longest side; 256 on phones), blur (pixels at that size; default size / 200, at least 2).
 * Resolves to { texture, data (Float32Array, bottom row first), width, height, sample(u, v), dispose() }.
 */
export function loadDepth(url, options = {}) {
  const size = options.size || 512;
  const key = `${url}|${size}|${options.blur == null ? '' : options.blur}`;
  if (cache.has(key)) return cache.get(key);
  const job = loadImage(url).then((img) => {
    const k = Math.min(size / Math.max(img.naturalWidth, img.naturalHeight), 1);
    const w = Math.max(Math.round(img.naturalWidth * k), 2), h = Math.max(Math.round(img.naturalHeight * k), 2);
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    const g = canvas.getContext('2d', { willReadFrequently: true });
    g.drawImage(img, 0, 0, w, h);
    const px = g.getImageData(0, 0, w, h).data;
    let data = new Float32Array(w * h);
    // Bottom row first, so v runs the same way as the photograph's texture.
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data[(h - 1 - y) * w + x] = px[(y * w + x) * 4] / 255;
    const radius = options.blur != null ? options.blur : Math.max(2, Math.round(size / 200));
    // Two box passes make a tent: enough to merge the 256 steps without losing the silhouettes.
    if (radius > 0) data = boxBlur(boxBlur(data, w, h, radius), w, h, Math.max(1, radius >> 1));
    const half = new Uint16Array(w * h);
    for (let i = 0; i < half.length; i++) half[i] = DataUtils.toHalfFloat(data[i]);
    const texture = new DataTexture(half, w, h, RedFormat, HalfFloatType);
    texture.minFilter = texture.magFilter = LinearFilter;
    texture.wrapS = texture.wrapT = ClampToEdgeWrapping;
    texture.needsUpdate = true;
    return {
      texture, data, width: w, height: h,
      /** Nearness at a texture uv (v up), nearest texel. */
      sample(u, v) {
        const x = Math.min(Math.max(Math.round(u * w - 0.5), 0), w - 1), y = Math.min(Math.max(Math.round(v * h - 0.5), 0), h - 1);
        return data[y * w + x];
      },
      dispose() { texture.dispose(); cache.delete(key); },
    };
  });
  cache.set(key, job);
  job.catch(() => cache.delete(key));
  return job;
}

const SOURCE = /* glsl */ `
uniform sampler2D uDepth;
uniform vec2 uEye;          // eye offset from the card's centre, in card heights
uniform vec4 uDepthSet;     // x depth scale (card heights), y eye height, z pivot depth, w steps
uniform vec4 uFocus;        // x focus depth, y largest blur (card heights), z haze, w open 0..1
uniform float uDepthFit;    // the card shows a little less than the whole picture, so its edges never run out

float depthAt(vec2 uv) { return textureLod(uDepth, pictureUv(uv), 0.0).r; }

vec4 depthRead(vec2 uv, float lod) {
  float aspect = uSize.x / uSize.y;
  vec2 unit = vec2(aspect, 1.0);
  vec2 P = (uv - 0.5) * unit * uDepthFit;
  // A ray from the eye through this pixel: how far it travels sideways per unit of height.
  vec2 lean = (P - uEye) / uDepthSet.y * uDepthSet.x * (1.0 + uFocus.w * 2.0);
  float steps = uPhone > 0.5 ? min(uDepthSet.w, 12.0) : uDepthSet.w;
  float jit = jitter(gl_FragCoord.xy);
  float hPrev = 1.0;
  float dPrev = depthAt((P + lean * (uDepthSet.z - 1.0)) / unit + 0.5);
  float h = dPrev >= 1.0 ? 1.0 : 0.0;
  if (dPrev < 1.0) {
    for (int i = 0; i < 40; i++) {
      if (float(i) >= steps) break;
      float hi = 1.0 - (float(i) + jit) / steps;
      float d = depthAt((P + lean * (uDepthSet.z - hi)) / unit + 0.5);
      if (d >= hi) {
        float a = hPrev - dPrev, b = d - hi;
        h = mix(hPrev, hi, a / max(a + b, 1e-4));
        break;
      }
      hPrev = hi;
      dPrev = d;
    }
  }
  vec2 q = (P + lean * (uDepthSet.z - h)) / unit + 0.5;
  float dh = depthAt(q);
  // Focus: nothing at the focus depth, up to uFocus.y of the card away from it.
  float blur = uFocus.y * smoothstep(0.08, 0.6, abs(dh - uFocus.x));
  vec4 c;
  if (blur * uSize.y < 0.75) {
    c = textureLod(uMap, pictureUv(q), lod);
  } else {
    float taps = uPhone > 0.5 ? 5.0 : 9.0;
    float a0 = blueNoise(gl_FragCoord.xy).g * STAGE_TAU;
    float wide = lod + log2(max(blur * uSize.y * uTexel * 0.35, 1.0));
    c = vec4(0.0);
    for (int i = 0; i < 9; i++) {
      if (float(i) >= taps) break;
      float r = sqrt((float(i) + 0.5) / taps) * blur;
      float a = a0 + float(i) * 2.39996;
      c += textureLod(uMap, pictureUv(q + vec2(cos(a), sin(a)) * r / unit), wide);
    }
    c /= taps;
  }
  // Far parts go toward the page colour: a little always, fully as the card opens.
  float away = 1.0 - dh;
  float fade = clamp(uFocus.z * away * away + smoothstep(0.0, 0.5, uFocus.w * 1.4 - dh), 0.0, 1.0);
  c.rgb = mix(c.rgb, uPage, fade);
  return c;
}
vec4 pictureAt(vec2 uv) { return depthRead(uv, pictureLod(1.0 / uDpr)); }
vec4 pictureAtLod(vec2 uv, float px) { return depthRead(uv, pictureLod(px)); }
`;

/**
 * pictures.depth(stage?, element, options)
 *   depth        the depth map file (or data-depth on the element)                     required
 *   scale        0.15   depth of the scene, in card heights
 *   eyeHeight    6      card heights above the card (5 to 10)
 *   swing        1.2    how far the eye moves per card height of pointer travel
 *   scrollSwing  0.8    eye travel (card heights) during one pass through the window (1.4 on touch)
 *   pivot        0.5    the depth that stays put; nearer parts move one way, farther the other
 *   steps        24     march steps (12 on phones)
 *   blur         0.006  largest focus blur, share of the card height (up to 0.01)
 *   focus        'pointer' | number: the focus depth follows the pointer, or stays at one depth
 *   rest         0.6    focus depth while the pointer is elsewhere
 *   haze         0.16   how far the farthest parts go toward the page colour at rest
 *   fade         'paper' the colour far parts fade to
 *   size, depthBlur     depth-map working size and blur (see loadDepth)
 *   plus everything a plane takes (lens, reveal, hero, bloom ...).
 * Returns the picture, with open(amount 0..1, seconds): deepen the scene and send the back into the page colour.
 */
export function depth(a, b, c) {
  const [stage, target, o] = args(a, b, c);
  const el = element(target);
  const src = o.depth || el.dataset.depth;
  if (!src) throw new Error('Stage pictures: a depth card needs a depth map (options.depth or data-depth). Make one with `sp depth <image>`.');
  const phone = stage.quality.tier <= 1;
  const uniforms = {
    uDepth: { value: blank() },
    uEye: { value: new Vector2(0, 0) },
    uDepthSet: { value: new Vector4(o.scale == null ? 0.15 : o.scale, o.eyeHeight || 6, o.pivot == null ? 0.5 : o.pivot, o.steps || 24) },
    uFocus: { value: new Vector4(typeof o.focus === 'number' ? o.focus : o.rest == null ? 0.6 : o.rest, o.blur == null ? 0.006 : o.blur, o.haze == null ? 0.16 : o.haze, 0) },
    uDepthFit: { value: 1 },
  };
  const state = { map: null, open: new Tween(0), focus: uniforms.uFocus.value.x, lean: 0.3 };
  const swing = o.swing == null ? 1.2 : o.swing, reach = 1.6;
  const ready = loadDepth(src, { size: o.size || (phone ? 256 : 512), blur: o.depthBlur }).then((map) => {
    state.map = map;
    uniforms.uDepth.value = map.texture;
    stage.invalidate(3);
  }).catch((e) => { console.warn('[stage] ' + e.message + ' (the card stays flat)'); });

  const picture = new Picture(stage, el, o, {
    kind: 'depth', source: SOURCE, uniforms, ready,
    refit(p) {
      // The farthest any ray can slide, per unit of depth: the card is cropped by that much (see tick).
      const set = uniforms.uDepthSet.value, r = p.item.rect;
      const aspect = r.height > 0 ? r.width / r.height : 1;
      state.lean = (0.5 * Math.max(aspect, 1) + reach * swing) / set.y * Math.max(set.z, 1 - set.z);
      if (p.options.fade) linearColour(stage, p.options.fade, 'paper', p.uniforms.uPage.value);
    },
    tick(p, frame, top) {
      const r = p.item.rect, h = Math.max(r.height, 1);
      const cx = r.left + r.width / 2, cy = top + h / 2;
      let ox = (frame.x - cx) / h, oy = -(frame.y - cy) / h;
      const len = Math.hypot(ox, oy);
      if (len > reach) { ox *= reach / len; oy *= reach / len; }
      const sway = (p.item.inView - 0.5) * (o.scrollSwing != null ? o.scrollSwing : frame.touch ? 1.4 : 0.8);
      const amp = frame.reduced ? 0 : frame.amplitude;
      uniforms.uEye.value.set(ox * swing * amp, (oy * swing + sway) * amp);
      let busy = false;
      // The focus depth follows the pointer while it is over the card.
      if (typeof o.focus !== 'number') {
        let want = o.rest == null ? 0.6 : o.rest;
        const u = (frame.x - r.left) / Math.max(r.width, 1), v = 1 - (frame.y - top) / h;
        if (state.map && frame.presence > 0.05 && u >= 0 && u <= 1 && v >= 0 && v <= 1) {
          const cover = p.uniforms.uCover.value, inner = p.uniforms.uInner.value, off = p.uniforms.uOffset.value;
          want = state.map.sample(off.x + 0.5 + (u - 0.5) / (cover.x * inner.x), off.y + 0.5 + (v - 0.5) / (cover.y * inner.x));
        }
        if (Math.abs(want - state.focus) > 0.002) { state.focus = frame.dt > 0 ? damp(state.focus, want, 0.07, frame.dt) : want; busy = true; }
        uniforms.uFocus.value.x = state.focus;
      }
      if (state.open.step(frame.dt)) busy = true;
      uniforms.uFocus.value.w = state.open.value;
      // Crop so the edge of the photograph never shows, however far the rays slide.
      uniforms.uDepthFit.value = clamp(1 - 2 * uniforms.uDepthSet.value.x * (1 + 2 * state.open.value) * state.lean, 0.7, 1);
      return busy;
    },
  });
  /** Open the card: the scene deepens and the back dissolves into the page colour. */
  picture.open = (amount = 1, seconds) => {
    const d = stage.quality.reduced ? 0 : seconds == null ? stage.motion.durations[2] : seconds;
    state.open.go(clamp(amount), d, picture.kit.curve);
    if (d === 0) uniforms.uFocus.value.w = state.open.value;
    stage.invalidate(2);
    return picture;
  };
  picture.depthState = state;
  return picture;
}
