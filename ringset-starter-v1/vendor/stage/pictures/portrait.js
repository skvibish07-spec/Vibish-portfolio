// The point portrait: a photograph rebuilt as points standing in depth.
//
// The files come from `sp points <image>`: a small colour picture and a depth
// picture on the same grid, plus a JSON that says how to read them. One point
// per grid cell, placed by its nearness, sized by its brightness, softened
// when it is off the focus depth. The whole cloud is one draw call that
// follows its DOM slot. Between two portraits the points scatter at the
// midpoint, each in its own time window. The pointer pushes the points it is
// over and turns the cloud a little, so the depth can be seen.
//
//   pictures.portrait(stage?, element, { points: ['a.points.json', 'b.points.json'] })
//   <img data-stage="portrait" data-points="a.points.json b.points.json" src="a.jpg" alt="...">

import { Points, BufferGeometry, Float32BufferAttribute, ShaderMaterial, Vector2, Vector3, Vector4 } from '../lib/three.module.min.js';
import { CHUNK } from '../render/chunks.js';
import { mirrorMaterial } from '../core/mirror.js';
import { clamp } from '../core/clock.js';
import { Tween, args, element, kitOf, loadImage, imageTexture, blank, slotTop } from './shared.js';

const VERTEX = CHUNK.vert + CHUNK.noise + /* glsl */ `
uniform sampler2D uColA;
uniform sampler2D uDepA;
uniform sampler2D uColB;
uniform sampler2D uDepB;
uniform vec3 uMinA;
uniform vec3 uMaxA;
uniform vec3 uMinB;
uniform vec3 uMaxB;
uniform vec4 uCloud;        // x morph 0..1, y scatter, z point size (grid cells), w grid size
uniform vec4 uCloudFocus;   // x focus depth, y softness off focus, z cut (darker points are dropped), w fit
uniform vec4 uCloudPush;    // xy pointer in cloud units, z radius, w strength
uniform vec2 uCloudTurn;    // radians about the upright and the level axis
uniform vec2 uSize;
varying vec3 vColour;
varying float vAlpha;
varying float vSoft;

// Nearness from the depth picture: 12 bits across red and green, 1 = nearest.
float nearness(sampler2D t, vec2 uv) { vec4 d = texture(t, uv); return (d.r * 255.0 * 256.0 + d.g * 255.0) / 65535.0; }

void main() {
  vec2 uv = position.xy;                 // v = 0 is the top row of the picture
  float seed = position.z;
  vec3 ca = texture(uColA, uv).rgb, cb = texture(uColB, uv).rgb;
  float na = nearness(uDepA, uv), nb = nearness(uDepB, uv);
  vec3 pa = vec3(mix(uMinA.x, uMaxA.x, uv.x), mix(uMaxA.y, uMinA.y, uv.y), mix(uMinA.z, uMaxA.z, na));
  vec3 pb = vec3(mix(uMinB.x, uMaxB.x, uv.x), mix(uMaxB.y, uMinB.y, uv.y), mix(uMinB.z, uMaxB.z, nb));

  // Each point leaves and lands in its own window, so the cloud never moves as one sheet.
  float start = seed * 0.4;
  float m = smoothstep(start, start + 0.6, uCloud.x);
  float burst = sin(STAGE_PI * m);
  vec3 p = mix(pa, pb, m);
  vec3 away = hash33(vec3(uv * 913.0, seed * 71.0)) - 0.5;
  p += away * burst * uCloud.y * (0.5 + seed);
  p.xy = rot2(burst * (seed - 0.5) * 2.2) * p.xy;
  vec3 colour = mix(ca, cb, m);
  float n = mix(na, nb, m);

  // The pointer pushes the points under it aside and toward the eye.
  vec2 d = p.xy - uCloudPush.xy;
  float push = exp(-dot(d, d) / max(uCloudPush.z * uCloudPush.z, 1e-5)) * uCloudPush.w;
  p.xy += normalize(d + 1e-5) * push * 0.6;
  p.z += push;

  // Turn about the middle of the cloud's depth.
  p.z -= 0.125;
  p.xz = rot2(uCloudTurn.x) * p.xz;
  p.yz = rot2(uCloudTurn.y) * p.yz;
  p.z += 0.125;

  float fit = uCloudFocus.w;
  vec4 mv = modelViewMatrix * vec4(p.x * fit * uSize.y / max(uSize.x, 1.0), p.y * fit, p.z * fit * uSize.y, 1.0);
  gl_Position = projectionMatrix * mv;

  float l = sqrt(max(luma(colour), 0.0));
  float soft = clamp(abs(n - uCloudFocus.x) * uCloudFocus.y + burst * 0.5, 0.0, 1.0);
  float cell = fit * uSize.y / uCloud.w;
  float size = cell * uCloud.z * (0.4 + 1.0 * l) * (1.0 + soft * 1.8);
  gl_PointSize = max(size * uDpr * 1000.0 / max(-mv.z, 1.0), 1.0);
  vColour = colour;
  vSoft = soft;
  vAlpha = (1.0 - 0.6 * soft) * smoothstep(uCloudFocus.z, uCloudFocus.z + 0.07, l);
}`;

const FRAGMENT = CHUNK.frag + CHUNK.untone + /* glsl */ `
uniform float uCloudOpacity;
uniform float uCloudBloom;
varying vec3 vColour;
varying float vAlpha;
varying float vSoft;
void main() {
  float d = length(gl_PointCoord - 0.5) * 2.0;
  float a = (1.0 - smoothstep(mix(0.5, 0.0, vSoft), 1.0, d)) * vAlpha * uCloudOpacity;
  if (a < 0.004) discard;
  gl_FragColor = vec4(stageUntone(vColour), a);
  gBloom = vec4(vColour * uCloudBloom, a);
}`;

async function loadPoints(url, phone) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Stage pictures: could not load ${url}`);
  const json = await res.json();
  const base = new URL(url, location.href).href;
  const v = phone && json.phone ? json.phone : json;
  const [colour, depth] = await Promise.all([loadImage(new URL(v.colour, base).href), loadImage(new URL(v.depth, base).href)]);
  const tc = imageTexture(colour, { mipmaps: false });
  tc.flipY = false;                                  // row 0 of the texture is the top row, like the depth picture
  return {
    size: v.size, colour: tc, depth: imageTexture(depth, { data: true }),
    min: new Vector3(...json.box.min), max: new Vector3(...json.box.max),
    aspect: (json.box.max[0] - json.box.min[0]) / Math.max(json.box.max[1] - json.box.min[1], 1e-5),
  };
}

/**
 * pictures.portrait(stage?, element, options)
 *   points     ['a.points.json', ...] from `sp points` (or data-points, separated by spaces)      required
 *   pointSize  1.1    point diameter in grid cells, before brightness scales it (0.4 to 1.4 times)
 *   scale      1      size of the cloud in its slot (1 = the whole photograph fits)
 *   scatter    0.3    how far points fly at the middle of a morph (slot heights)
 *   focus      0.6    the depth that is sharp; softness 2 is how fast points soften away from it
 *   cut        0.05   points darker than this are dropped, so a dark ground does not become a slab
 *   push       0.07   how far the pointer pushes points; pushRadius 0.16
 *   turn       0.3    radians the cloud turns across one slot height of pointer travel
 *   auto       0      seconds between morphs to the next portrait (0: only when asked)
 *   duration   2.4    seconds a morph takes
 *   bloom      0
 * Returns { to(index, seconds), next(), morph (0..1, settable), index, count, ready (promise), dispose() }.
 */
export function portrait(a, b, c) {
  const [stage, target, o] = args(a, b, c);
  const el = element(target);
  const kit = kitOf(stage);
  const list = (Array.isArray(o.points) ? o.points : String(o.points || el.dataset.points || '').split(/[\s,]+/)).filter(Boolean);
  if (!list.length) throw new Error('Stage pictures: a portrait needs its points files (options.points or data-points). Make them with `sp points <image>`.');
  const phone = stage.quality.tier <= 1;
  if (o.scale == null && el.dataset.scale) o.scale = parseFloat(el.dataset.scale) || 1;

  // The slot: an undrawn mirror item. The cloud is its child, so it follows the element.
  const hidden = mirrorMaterial();
  hidden.visible = false;
  const item = stage.bind(el, hidden, { texture: false, segments: 2, order: o.order || 0 });
  item.ready = false;

  const uniforms = {
    uColA: { value: blank() }, uDepA: { value: blank() }, uColB: { value: blank() }, uDepB: { value: blank() },
    uMinA: { value: new Vector3(-0.5, -0.5, 0) }, uMaxA: { value: new Vector3(0.5, 0.5, 0.25) },
    uMinB: { value: new Vector3(-0.5, -0.5, 0) }, uMaxB: { value: new Vector3(0.5, 0.5, 0.25) },
    uCloud: { value: new Vector4(0, o.scatter == null ? 0.3 : o.scatter, o.pointSize || 1.1, 256) },
    uCloudFocus: { value: new Vector4(o.focus == null ? 0.6 : o.focus, o.softness == null ? 2 : o.softness, o.cut == null ? 0.05 : o.cut, 1) },
    uCloudPush: { value: new Vector4(0, 0, o.pushRadius || 0.16, 0) },
    uCloudTurn: { value: new Vector2(0, 0) },
    uSize: item.uniforms.uSize,
    uCloudOpacity: { value: 1 },
    uCloudBloom: { value: o.bloom || 0 },
  };
  const material = stage.signals.bind(new ShaderMaterial({
    vertexShader: VERTEX, fragmentShader: FRAGMENT, transparent: true, depthTest: false, depthWrite: false,
  }), uniforms);
  const geometry = new BufferGeometry();
  const cloud = new Points(geometry, material);
  cloud.frustumCulled = false;
  item.mesh.add(cloud);

  const sets = [];
  const morph = new Tween(0);
  const state = { index: 0, target: 0, idle: 0, aspect: 1, disposed: false };
  const turn = o.turn == null ? 0.3 : o.turn, pushBy = o.push == null ? 0.07 : o.push;

  const show = (slot, set) => {
    uniforms['uCol' + slot].value = set.colour; uniforms['uDep' + slot].value = set.depth;
    uniforms['uMin' + slot].value.copy(set.min); uniforms['uMax' + slot].value.copy(set.max);
  };

  const ready = Promise.all(list.map((url) => loadPoints(url, phone))).then((loaded) => {
    if (state.disposed) { for (const s of loaded) { s.colour.dispose(); s.depth.dispose(); } return; }
    sets.push(...loaded);
    const size = sets[0].size, count = size * size;
    const position = new Float32Array(count * 3);
    let s = 0x9e3779b9;
    const rnd = () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
    for (let j = 0, k = 0; j < size; j++) for (let i = 0; i < size; i++) { position[k++] = (i + 0.5) / size; position[k++] = (j + 0.5) / size; position[k++] = rnd(); }
    geometry.setAttribute('position', new Float32BufferAttribute(position, 3));
    uniforms.uCloud.value.w = size;
    state.aspect = Math.max(...sets.map((x) => x.aspect));
    show('A', sets[0]); show('B', sets[Math.min(1, sets.length - 1)]);
    item.ready = true;
    if (item.media) item.media.classList.add('stage-mirrored');
    stage.mirror.measureItem(item);
    stage.invalidate(3);
  }).catch((e) => { console.warn('[stage] ' + e.message + ' (the picture stays as it is)'); });
  stage.wait(ready);

  const api = {
    el, item, cloud, uniforms, ready, ambient: false,
    get visible() { return item.mesh.visible; },
    get index() { return state.index; },
    get count() { return sets.length; },
    /** Morph progress between the current portrait (0) and the one it is turning into (1). */
    get morph() { return morph.value; },
    set morph(v) { morph.set(clamp(v)); uniforms.uCloud.value.x = morph.value; stage.invalidate(2); },
    /** Morph to portrait `index`. */
    to(index, seconds) {
      if (!sets.length) return api;
      index = ((index % sets.length) + sets.length) % sets.length;
      if (index === state.index && !morph.active) return api;
      if (morph.active) { state.index = state.target; show('A', sets[state.index]); }
      state.target = index;
      show('B', sets[index]);
      const d = stage.quality.reduced ? 0 : seconds == null ? o.duration || 2.4 : seconds;
      const land = () => { state.index = index; show('A', sets[index]); morph.set(0); uniforms.uCloud.value.x = 0; stage.emit('portrait', { index, element: el }); stage.invalidate(2); };
      morph.set(0);
      if (d === 0) land(); else { morph.done = land; morph.go(1, d, kit.wipe); }
      state.idle = 0;
      stage.invalidate(2);
      return api;
    },
    next(seconds) { return api.to((morph.active ? state.target : state.index) + 1, seconds); },
    refit() {},
    update(frame) {
      if (!item.ready || !item.mesh.visible) return false;
      const r = item.rect, h = Math.max(r.height, 1), top = slotTop(item, frame);
      const fit = Math.min(1, (r.width / h) / state.aspect) * (o.scale || 1);
      uniforms.uCloudFocus.value.w = fit;
      const ox = (frame.x - (r.left + r.width / 2)) / h, oy = -(frame.y - (top + h / 2)) / h;
      const amp = frame.reduced ? 0 : frame.amplitude;
      uniforms.uCloudTurn.value.set(clamp(ox, -1.2, 1.2) * turn * amp, clamp(-oy, -1.2, 1.2) * turn * 0.7 * amp);
      uniforms.uCloudPush.value.set(ox / fit, oy / fit, o.pushRadius || 0.16, pushBy * Math.min(frame.presence * 2, 1) * (frame.reduced ? 0 : 1));
      let busy = morph.step(frame.dt);
      if (uniforms.uCloud.value.x !== morph.value) { uniforms.uCloud.value.x = morph.value; busy = true; }
      // Turn to the next portrait by itself, on the stage's own (freezable) time.
      if (o.auto && sets.length > 1 && !morph.active && !frame.reduced) {
        state.idle += stage.clock.dt;
        if (state.idle >= o.auto) api.next();
      }
      return busy;
    },
    release() {},
    dispose() {
      state.disposed = true;
      if (el.__stagePicture === api) delete el.__stagePicture;
      kit.systems.delete(api);
      item.mesh.remove(cloud);
      geometry.dispose();
      material.dispose();
      for (const s2 of sets) { s2.colour.dispose(); s2.depth.dispose(); }
      sets.length = 0;
      item.remove();
    },
  };
  el.__stagePicture = api;
  kit.systems.add(api);
  return api;
}
