// The dissolve kit: an object erodes behind a ragged front, and the thin band
// right at that front is the only place particles are born. They are flakes of
// the object's own colour, sampled from its surface, and they drift off on the wind.
//
//   const gone = particles.dissolve(stage, vase, { wind: [1, 0.25, 0] });
//   return { scrub(p) { gone.set(p); } };           // 0 whole, 1 gone; scrolling back puts it together again
//
// Works on any material of the library (the dissolve is already compiled in and
// is switched on here) and on any ShaderMaterial of your own that declares
// `varying vec3 vLocal` (the object-space position).
//
// Everything is a function of the one progress value: a flake's age is how far
// the front has moved past the place it came from. So the pool needs no
// per-frame bookkeeping, and the same progress always gives the same frame.
//
// options
//   pool      2400 flakes in one draw call (40% on the phone tier): many small ones, a few large chips
//   width     0.1    width of the thinning band at the front (share of the whole dissolve)
//   scale     1      size of the noise that makes the front ragged (per object unit)
//   sweep     0.55   0: pure noise, the object goes everywhere at once. 1: a clean front that crosses it
//   wind      [1, 0.25, 0]  world direction the flakes leave in; the object goes from its windward side
//   life      0.4    share of the dissolve a flake lives for
//   drift     2.4    how far the wind carries it in that time (object units); rise 0.3; wobble 0.3
//   size      0.07   flake size (object units); spin 5; push 1 (how far the pointer field moves loose flakes)
//   colour    the object's own base colour; edge: colour of the thinning band (default: its shade)

import {
  Mesh, InstancedBufferGeometry, InstancedBufferAttribute, BufferAttribute, ShaderMaterial, DataTexture, Vector3, Vector4, Quaternion, Color, Box3,
  RedFormat, UnsignedByteType, LinearFilter, RepeatWrapping, DoubleSide,
} from '../lib/three.module.min.js';
import { CHUNK } from '../render/chunks.js';
import { shadeOf } from '../core/signals.js';
import { clamp } from '../core/clock.js';
import { DISSOLVE_GLSL } from './dissolve-glsl.js';
import { mesh as sampleMesh } from './shapes.js';
import { fieldOf } from '../field/field.js';
import { colour, rng, register, unregister, keepDrawing, countFor } from './shared.js';

// ---- the noise both sides read ---------------------------------------------------

const NOISE_SIZE = 64;
let noise = null;
/** A small tiling noise picture, made once. The bytes are kept so JavaScript can read the same values. */
function noisePicture() {
  if (noise) return noise;
  const random = rng(97), cells = 8, N = NOISE_SIZE;
  const lattice = new Float32Array(cells * cells);
  for (let i = 0; i < lattice.length; i++) lattice[i] = random();
  const data = new Uint8Array(N * N);
  const smooth = (t) => t * t * (3 - 2 * t);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const fx = x / N * cells, fy = y / N * cells;
      const x0 = Math.floor(fx), y0 = Math.floor(fy), tx = smooth(fx - x0), ty = smooth(fy - y0);
      const at = (i, j) => lattice[((j % cells) + cells) % cells * cells + ((i % cells) + cells) % cells];
      const v = (at(x0, y0) * (1 - tx) + at(x0 + 1, y0) * tx) * (1 - ty) + (at(x0, y0 + 1) * (1 - tx) + at(x0 + 1, y0 + 1) * tx) * ty;
      data[y * N + x] = Math.round(v * 255);
    }
  }
  const texture = new DataTexture(data, N, N, RedFormat, UnsignedByteType);
  texture.minFilter = texture.magFilter = LinearFilter;
  texture.wrapS = texture.wrapT = RepeatWrapping;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  noise = { texture, data };
  return noise;
}

/** The picture read the way the GPU reads it: bilinear, repeating. */
function readNoise(u, v) {
  const N = NOISE_SIZE, d = noise.data;
  const x = u * N - 0.5, y = v * N - 0.5;
  const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
  const w = (i) => ((i % N) + N) % N;
  const a = d[w(y0) * N + w(x0)], b = d[w(y0) * N + w(x0 + 1)], c = d[w(y0 + 1) * N + w(x0)], e = d[w(y0 + 1) * N + w(x0 + 1)];
  return ((a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + e * fx) * fy) / 255;
}

/** The JavaScript twin of dissolveOrder() in dissolve-glsl.js. */
export function dissolveOrder(x, y, z, set, axis) {
  const qx = x * set.z, qy = y * set.z, qz = z * set.z;
  const a = readNoise(qx * 0.37 + qz * 0.11, qy * 0.37 + qz * 0.23);
  const b = readNoise(qy * 0.53 + qx * 0.19 + 0.5, qz * 0.53 + qx * 0.07 + 0.5);
  const n = clamp(((a + b) * 0.5 - 0.5) * 1.9 + 0.5);
  const sweep = clamp(x * axis.x + y * axis.y + z * axis.z + axis.w);
  return n + (sweep - n) * set.w;
}

// ---- the pool ----------------------------------------------------------------------

const POOL_VERTEX = CHUNK.vert + CHUNK.field + /* glsl */ `
attribute vec3 aOrigin;
attribute vec3 aNormal;
attribute vec4 aData;          // order, seed, size, spin
uniform vec4 uDissolve;
uniform vec4 uPool;            // life, drift, rise, wobble
uniform vec4 uPoolMore;        // size, spin, amplitude, field push
uniform vec3 uWind;            // the wind in the object's own space
varying vec3 vNormalV;
varying vec2 vLook;            // age, seed
void main() {
  float age = (uDissolve.x * 1.02 - 0.01 - aData.x) / max(uPool.x, 1e-3);
  if (age <= 0.0 || age >= 1.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }   // not born yet, or gone
  float seed = aData.y;
  float grow = smoothstep(0.0, 0.05, age) * (1.0 - smoothstep(0.72, 1.0, age));
  vec3 n = normalize(aNormal);
  vec3 t = normalize(cross(n, abs(n.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0)));
  vec3 b = cross(n, t);
  // The flake starts flat on the surface and tumbles as it leaves.
  float turn = aData.w * uPoolMore.y * age + uTime * (0.4 + seed) * uPoolMore.z * smoothstep(0.0, 0.3, age);
  vec3 across = b * cos(turn) + n * sin(turn);
  vec3 facing = n * cos(turn) - b * sin(turn);
  float travel = pow(age, 1.4);
  vec3 p = aOrigin + n * (0.05 * age)
    + uWind * (uPool.y * travel * (0.55 + 0.9 * seed))
    + vec3(0.0, uPool.z * travel * (0.4 + fract(seed * 3.7)), 0.0)
    + vec3(sin(age * 9.0 + seed * 40.0 + uTime * 1.3 * uPoolMore.z), cos(age * 7.0 + seed * 23.0 + uTime * 1.1 * uPoolMore.z), sin(age * 8.0 + seed * 57.0)) * (uPool.w * age);
  p += (t * position.x + across * position.y) * (aData.z * uPoolMore.x * grow);
  vNormalV = normalize(normalMatrix * facing);
  vLook = vec2(age, seed);
  // Once loose, a flake is pushed by the pointer's wake like any other particle.
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  mv.xy += fieldPush(projectionMatrix * mv, uPoolMore.w * smoothstep(0.05, 0.4, age) * (0.5 + seed)).xy;
  gl_Position = projectionMatrix * mv;
}`;

const POOL_FRAGMENT = CHUNK.frag + CHUNK.shade + /* glsl */ `
uniform vec3 uColour;
uniform vec3 uDissolveEdge;
varying vec3 vNormalV;
varying vec2 vLook;
void main() {
  // The object's own colour, lit by the same kind of formula as a two-tone surface. No lamp.
  vec3 n = normalize(vNormalV);
  n = gl_FrontFacing ? n : -n;
  float ndl = dot(n, normalize(vec3(-0.4, 0.62, 0.68))) * 0.5 + 0.5;
  vec3 c = mix(shadeOf(uColour), uColour, smoothstep(0.3, 0.7, ndl));
  c *= 0.82 + 0.36 * fract(vLook.y * 11.3);
  c = mix(uDissolveEdge, c, smoothstep(0.0, 0.25, vLook.x));
  gl_FragColor = vec4(c, 1.0);
  gBloom = vec4(0.0, 0.0, 0.0, 1.0);
}`;

/** particles.dissolve(stage?, mesh, options): see the top of this file. */
export function dissolve(a, b, c) {
  const hasStage = a && a.signals && a.chapters;
  const stage = hasStage ? a : (typeof window !== 'undefined' && window.__stage ? window.__stage.stage : null);
  const target = hasStage ? b : a, given = (hasStage ? c : b) || {};
  if (!stage) throw new Error('Stage particles: make the Stage first, or pass it as the first argument.');
  if (!target || !target.isMesh) throw new Error('Stage particles: dissolve takes a Mesh.');
  const o = { pool: 2400, width: 0.1, scale: 1, sweep: 0.55, wind: [1, 0.25, 0], life: 0.4, drift: 2.4, rise: 0.3, wobble: 0.3, size: 0.07, spin: 5, push: 1, ...given };
  const picture = noisePicture();
  if (o.push) fieldOf(stage);
  const material = target.material;

  // The front crosses the object along the wind: the windward side goes first.
  target.updateWorldMatrix(true, false);
  const windWorld = new Vector3(...o.wind);
  const strength = windWorld.length() || 1;
  const inverse = new Quaternion();
  target.getWorldQuaternion(inverse).invert();
  const windLocal = windWorld.clone().normalize().applyQuaternion(inverse);
  if (!target.geometry.boundingBox) target.geometry.computeBoundingBox();
  const box = new Box3().copy(target.geometry.boundingBox), corner = new Vector3();
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < 8; i++) {
    corner.set(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z);
    const d = corner.dot(windLocal);
    lo = Math.min(lo, d); hi = Math.max(hi, d);
  }
  const span = Math.max(hi - lo, 1e-4);

  const baseUniform = given.colour != null ? colour(stage, given.colour) : (material.uniforms && material.uniforms.uBase) || colour(stage, 'accent');
  const edgeUniform = given.edge != null ? colour(stage, given.edge) : { value: shadeOf(baseUniform.value, new Color()) };
  const uniforms = {
    uDissolveNoise: { value: picture.texture },
    uDissolve: { value: new Vector4(0, o.width, o.scale, clamp(o.sweep)) },
    uDissolveAxis: { value: new Vector4(windLocal.x / span, windLocal.y / span, windLocal.z / span, -lo / span) },
    uDissolveEdge: edgeUniform,
  };

  // Switch the dissolve on in the object's own material.
  const before = { side: material.side, fragment: null };
  if (material.userData && material.userData.stage) {
    material.defines.MAT_DISSOLVE = 1;
  } else if (material.isShaderMaterial && /varying\s+vec3\s+vLocal\s*;/.test(material.fragmentShader)) {
    before.fragment = material.fragmentShader;
    material.fragmentShader = material.fragmentShader.replace(/void\s+main\s*\(\s*\)\s*\{/, DISSOLVE_GLSL + 'void main() {\n  if (dissolveOrder(vLocal) < dissolveFront()) discard;\n');
  } else {
    throw new Error('Stage particles: dissolve needs a material from `materials`, or a ShaderMaterial that declares `varying vec3 vLocal` (the object-space position).');
  }
  Object.assign(material.uniforms, uniforms);
  material.side = DoubleSide;                                // the inside shows through the holes
  material.needsUpdate = true;

  // The pool: flakes sampled from the surface, each knowing when the front reaches it.
  const count = countFor(stage, o.pool);
  const sample = sampleMesh(target.geometry, count, { seed: o.seed || 53 });
  const random = rng(o.seed || 53);
  const data = new Float32Array(count * 4);
  const set = uniforms.uDissolve.value, axis = uniforms.uDissolveAxis.value;
  for (let i = 0; i < count; i++) {
    const x = sample.positions[i * 3], y = sample.positions[i * 3 + 1], z = sample.positions[i * 3 + 2];
    const big = random();
    data.set([dissolveOrder(x, y, z, set, axis), random(), 0.35 + big * big * big * 2.1, (random() - 0.5) * 2], i * 4);
  }
  const geometry = new InstancedBufferGeometry();
  // One flake: an uneven chip, about one unit across.
  geometry.setAttribute('position', new BufferAttribute(new Float32Array([-0.5, -0.32, 0, 0.55, -0.4, 0, 0.42, 0.38, 0, -0.5, -0.32, 0, 0.42, 0.38, 0, -0.3, 0.5, 0]), 3));
  geometry.setAttribute('aOrigin', new InstancedBufferAttribute(sample.positions, 3));
  geometry.setAttribute('aNormal', new InstancedBufferAttribute(sample.normals, 3));
  geometry.setAttribute('aData', new InstancedBufferAttribute(data, 4));
  geometry.instanceCount = count;
  const poolUniforms = {
    uDissolve: uniforms.uDissolve, uDissolveEdge: edgeUniform, uColour: baseUniform,
    uPool: { value: new Vector4(o.life, o.drift * strength, o.rise, o.wobble) },
    uPoolMore: { value: new Vector4(o.size, o.spin, stage.quality.reduced ? 0 : 1, 0.5 * o.push) },
    uWind: { value: windLocal.clone() },
  };
  const poolMaterial = stage.signals.bind(new ShaderMaterial({ vertexShader: POOL_VERTEX, fragmentShader: POOL_FRAGMENT, side: DoubleSide }), poolUniforms);
  poolMaterial.name = 'particles:dissolve';
  const pool = new Mesh(geometry, poolMaterial);
  pool.frustumCulled = false;
  pool.visible = false;
  pool.name = 'particles:dissolve';
  keepDrawing(stage, pool);
  const mark = pool.onBeforeRender;
  pool.onBeforeRender = (...args) => {
    // The wind is a world direction; the flakes live in the object's space.
    target.getWorldQuaternion(inverse).invert();
    poolUniforms.uWind.value.copy(windWorld).normalize().applyQuaternion(inverse);
    mark(...args);
  };
  target.add(pool);

  const api = {
    pool, target, uniforms, count,
    get value() { return uniforms.uDissolve.value.x; },
    /** 0 = whole, 1 = gone. */
    set(p) {
      const v = clamp(p);
      if (v === uniforms.uDissolve.value.x) return api;
      uniforms.uDissolve.value.x = v;
      pool.visible = v > 0;
      stage.invalidate();
      return api;
    },
    dispose() {
      unregister(stage, api);
      target.remove(pool);
      geometry.dispose();
      poolMaterial.dispose();
      if (material.userData && material.userData.stage) delete material.defines.MAT_DISSOLVE;
      else if (before.fragment) material.fragmentShader = before.fragment;
      material.side = before.side;
      material.needsUpdate = true;
    },
  };
  return register(stage, api);
}
