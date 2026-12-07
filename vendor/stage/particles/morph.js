// Point-cloud morph: one cloud that forms one shape, then another. Stateless:
// each point is a mix of its place in two shapes, so it is a pure function of
// one progress value and runs backwards exactly as it ran forwards.
//
//   const word = particles.morph(stage, {
//     shapes: [particles.shapes.cloud(14000, { radius: 4 }), particles.shapes.text('FIELD', { count: 14000 }), particles.shapes.text('ALIVE', { count: 14000 })],
//   });
//   scene.add(word);
//   return { scrub(p) { word.set(p * 2); } };        // 0 = first shape, 1 = second, 2 = third
//
// options
//   shapes     two or more: shapes.* results, meshes, geometries or xyz arrays (all brought to `count` points)
//   count      points (default: the first shape's count; 40% on the phone tier)                   up to 60,000
//   stagger    0.5: share of the travel used to spread the starts, each point on its own beat
//   swell      0.6: how far points fly out in mid-flight (room units); they are half size there
//   size       0.03; colour, colour2 (or per-point colours from shapes.image), opacity 1, light false, bloom 0
//   push       1: the pointer field pushes them
//   wander     0.02: a slow drift at rest so the shape breathes (stands still under reduced motion)
// Methods: set(p), to(i, seconds), value. Returns a Points object.

import { Points, BufferGeometry, BufferAttribute, ShaderMaterial, Vector4 } from '../lib/three.module.min.js';
import { CHUNK } from '../render/chunks.js';
import { fieldOf } from '../field/field.js';
import { clamp, ease as EASE } from '../core/clock.js';
import { toShape } from './shapes.js';
import { resolve, colour, PREMULTIPLIED, rng, register, unregister, keepDrawing, countFor } from './shared.js';

const VERTEX = CHUNK.vert + CHUNK.field + /* glsl */ `
attribute vec3 aTo;
attribute vec4 aSeed;
#ifdef MORPH_COLOURS
attribute vec3 aColour;
attribute vec3 aColourTo;
varying vec3 vColour;
#endif
uniform float uMorph;          // 0..1 between the two shapes bound now
uniform vec4 uSet;             // stagger, swell, size, field push
uniform vec4 uMore;            // wander, opacity, amplitude, spare
varying vec3 vLook;            // alpha, seed, flight
void main() {
  // Each point leaves on its own beat. Dividing by the span makes both ends exact.
  float lag = fract(aSeed.x * 7.3197) * uSet.x;
  float m = clamp((uMorph - lag) / max(1.0 - uSet.x, 1e-3), 0.0, 1.0);
  float e = m * m * (3.0 - 2.0 * m);
  e = 1.0 - pow(1.0 - e, 1.7);
  float flight = sin(STAGE_PI * e);
  vec3 dir = normalize(aSeed.yzw - 0.5 + 1e-4);
  vec3 p = mix(position, aTo, e) + dir * (uSet.y * flight * (0.35 + aSeed.x));
  // At rest the shape breathes a little; in flight the cloud churns.
  float ph = aSeed.x * STAGE_TAU;
  p += vec3(sin(uTime * 0.7 + ph), cos(uTime * 0.6 + ph * 1.7), sin(uTime * 0.5 + ph * 2.9)) * uMore.x * uMore.z * (1.0 + 6.0 * flight);
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  vec3 push = fieldPush(projectionMatrix * mv, uSet.w * (0.4 + 0.6 * aSeed.z));
  mv.xy += push.xy;
  gl_Position = projectionMatrix * mv;
  float px = uSet.z * (0.7 + 0.6 * aSeed.w) * (1.0 - 0.5 * flight) * projectionMatrix[1][1] * uResolution.y * 0.5 / max(-mv.z, 0.05);
  float small = min(px / 1.5, 1.0);
  gl_PointSize = clamp(px, 1.5, 64.0);
  vLook = vec3(uMore.y * small * small, aSeed.x, flight);
#ifdef MORPH_COLOURS
  vColour = mix(aColour, aColourTo, e);
#endif
}`;

const FRAGMENT = CHUNK.frag + /* glsl */ `
uniform vec3 uColour;
uniform vec3 uColour2;
uniform vec4 uOut;             // solid, bloom share
varying vec3 vLook;
#ifdef MORPH_COLOURS
varying vec3 vColour;
#endif
void main() {
  float d = length(gl_PointCoord - 0.5) * 2.0;
  float a = (1.0 - smoothstep(0.55, 1.0, d)) * vLook.x;
  if (a < 0.003) discard;
#ifdef MORPH_COLOURS
  vec3 col = vColour;
#else
  vec3 col = mix(uColour, uColour2, fract(vLook.y * 5.71));
#endif
  gl_FragColor = vec4(col * a, a * uOut.x);
  gBloom = vec4(col * a * uOut.y * (0.4 + 0.6 * vLook.z), a * uOut.x);
}`;

/** particles.morph(stage?, options): see the top of this file. */
export function morph(a, b) {
  const [stage, given] = resolve(a, b);
  const o = { stagger: 0.5, swell: 0.6, size: 0.03, opacity: 1, push: 1, wander: 0.02, bloom: 0, ...given };
  if (!o.shapes || o.shapes.length < 2) throw new Error('Stage particles: morph needs two or more `shapes`.');
  if (o.push) fieldOf(stage);
  const first = toShape(o.shapes[0]);
  const count = Math.min(countFor(stage, o.count || first.count), 60000);
  const list = o.shapes.map((s) => toShape(s, count));
  const coloured = list.some((s) => s.colours);
  const base = colour(stage, o.colour, 'ink').value;
  const attrs = list.map((s) => {
    let colours = null;
    if (coloured) {
      colours = s.colours || new Float32Array(count * 3);
      if (!s.colours) for (let i = 0; i < count; i++) colours.set([base.r, base.g, base.b], i * 3);
    }
    return { position: new BufferAttribute(s.positions, 3), colour: colours ? new BufferAttribute(colours, 3) : null };
  });
  const random = rng(o.seed || 41);
  const seeds = new Float32Array(count * 4);
  for (let i = 0; i < seeds.length; i++) seeds[i] = random();

  const geometry = new BufferGeometry();
  geometry.setAttribute('aSeed', new BufferAttribute(seeds, 4));
  const uniforms = {
    uMorph: { value: 0 },
    uSet: { value: new Vector4(clamp(o.stagger, 0, 0.95), o.swell, o.size, 0.5 * o.push) },
    uMore: { value: new Vector4(o.wander, o.opacity, stage.quality.reduced ? 0 : 1, 0) },
    uColour: colour(stage, o.colour, 'ink'),
    uColour2: colour(stage, o.colour2 == null ? o.colour : o.colour2, 'ink'),
    uOut: { value: new Vector4(o.light ? 0 : 1, o.bloom, 0, 0) },
  };
  const material = new ShaderMaterial({ vertexShader: VERTEX, fragmentShader: FRAGMENT, defines: coloured ? { MORPH_COLOURS: 1 } : {}, ...PREMULTIPLIED });
  stage.signals.bind(material, uniforms);
  material.name = 'particles:morph';
  const object = new Points(geometry, material);
  object.frustumCulled = false;
  object.renderOrder = o.order == null ? 10 : o.order;
  object.name = material.name;
  if (o.wander > 0) keepDrawing(stage, object);

  // Only two shapes are bound at a time; crossing a whole number swaps which two.
  let segment = -1, value = 0, tween = null;
  const bind = (i) => {
    segment = i;
    geometry.setAttribute('position', attrs[i].position);
    geometry.setAttribute('aTo', attrs[i + 1].position);
    if (coloured) { geometry.setAttribute('aColour', attrs[i].colour); geometry.setAttribute('aColourTo', attrs[i + 1].colour); }
  };
  object.set = (p) => {
    const next = clamp(p, 0, list.length - 1);
    if (next === value && segment >= 0) return object;       // scrub() calls this every frame: nothing to redraw
    value = next;
    const i = Math.min(Math.floor(value), list.length - 2);
    if (i !== segment) bind(i);
    uniforms.uMorph.value = value - i;
    stage.invalidate();
    return object;
  };
  /** Glide to shape i over `seconds` (default: the stage's long duration). */
  object.to = (i, seconds = stage.motion.durations[2] * 2) => {
    tween = { from: value, to: clamp(i, 0, list.length - 1), t: 0, d: Math.max(seconds, 1e-3) };
    return object;
  };
  const off = stage.onFrame(() => {
    if (!tween) return;
    tween.t = Math.min(tween.t + stage.clock.rawDt / tween.d, 1);
    object.set(tween.from + (tween.to - tween.from) * EASE.inOutCubic(tween.t));
    if (tween.t >= 1) tween = null;
  });
  Object.defineProperty(object, 'value', { get: () => value });
  object.count = count;
  object.set(o.start || 0);
  object.dispose = () => {
    off();
    unregister(stage, object);
    // Every shape's buffer, not only the two bound now.
    attrs.forEach((s, i) => { geometry.setAttribute('s' + i, s.position); if (s.colour) geometry.setAttribute('c' + i, s.colour); });
    geometry.dispose();
    material.dispose();
    if (object.parent) object.parent.remove(object);
  };
  return register(stage, object);
}
