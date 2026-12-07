// Simulated particles: position and velocity live in two float textures and one
// small pass moves them. They are held to something (the surface they were
// emitted on, or a set of curves), wander on curl noise, get blown about by the
// pointer field and flow back.
//
//   const beads = particles.sim(stage, {
//     emit: knotMesh,            // emit on a mesh surface (a Mesh, a geometry, a shapes.* result or xyz numbers)
//     count: 16384,              // rounded up to a square; the phone tier uses the stateless twin with 40%
//     spring: 0.004,             // pull back to the emit point, per frame (0 = off)
//     curl: { strength: 0.0007, scale: 0.9, speed: 0.12 },
//     curve: { curves: [[[x, y, z], ...], ...], speed: 0.05, ease: 0.07, radius: 0.12 },   // follow curves instead
//     push: 1,                   // the pointer field blows them across the screen
//     life: [5, 11],             // seconds before a particle starts again at its emit point (0 = never)
//     friction: 0.9,
//     camera, room: 'name',      // the room camera (for the push) and the room it lives in (the pass runs only then)
//     size: 0.03, colour: 'ink', hot: 'accent', bloom: 0.5,
//   });
//   scene.add(beads);
//
// Modules are options: leave one out (or set it to 0) and it is not compiled in.
// Needs 32-bit float render targets. Without them, and on the phone tier, the
// same call returns the stateless twin: the same points, wandering on sines
// around their emit points and pushed directly by the field (`beads.stateless`).
// Reduced motion: the pass keeps answering the pointer; the wander stands still.

import {
  Points, BufferGeometry, BufferAttribute, ShaderMaterial, WebGLRenderTarget, DataTexture, Mesh, Camera, Matrix4, Vector3, Vector4,
  Float32BufferAttribute, FloatType, RGBAFormat, NearestFilter, ClampToEdgeWrapping,
} from '../lib/three.module.min.js';
import { CHUNK } from '../render/chunks.js';
import { fieldOf } from '../field/field.js';
import { toShape } from './shapes.js';
import { resolve, colour, rng, register, unregister, keepDrawing, countFor } from './shared.js';

/** A wandering flow with no sources or sinks: each part ignores its own axis. */
const CURL = /* glsl */ `
vec3 simCurl(vec3 p, float t) {
  vec3 a = vec3(sin(p.y * 1.3 + t) + cos(p.z * 1.7 - t * 0.7), sin(p.z * 1.1 - t * 0.9) + cos(p.x * 1.9 + t * 0.6), sin(p.x * 1.5 + t * 0.8) + cos(p.y * 2.1 - t));
  vec3 b = vec3(sin(p.y * 3.1 - t * 1.3 + 1.7) + cos(p.z * 2.7 + t), sin(p.z * 3.3 + t * 1.1 + 0.4) + cos(p.x * 2.9 - t * 0.5), sin(p.x * 2.6 - t + 2.2) + cos(p.y * 3.7 + t * 0.9));
  return a * 0.5 + b * 0.25;
}
`;

const SIM = CHUNK.frag + CHUNK.field + CURL + /* glsl */ `
uniform sampler2D tPos;        // xyz, life 1..0
uniform sampler2D tVel;        // xyz (units per 60 Hz frame), heat
uniform sampler2D tOrigin;     // xyz emit point, seed
uniform sampler2D tCurve;
uniform vec4 uSim;             // x frames this step, y init flag, z friction for this step, w amplitude
uniform vec4 uForce;           // spring, curl strength, curl scale, curl speed
uniform vec4 uLife;            // min seconds, max seconds, seconds this step, push
uniform vec4 uCurve;           // curve count, points per curve, speed, radius
uniform float uCurveEase;
uniform mat4 uViewProj;
uniform vec3 uRight;
uniform vec3 uUp;
varying vec2 vUv;
vec3 curveAt(float row, float t) {
  float n = uCurve.y - 1.0;
  float x = clamp(t, 0.0, 1.0) * n;
  float i = min(floor(x), n - 1.0);
  vec2 size = vec2(uCurve.y, uCurve.x);
  vec3 a = texture(tCurve, (vec2(i, row) + 0.5) / size).xyz;
  vec3 b = texture(tCurve, (vec2(i + 1.0, row) + 0.5) / size).xyz;
  return mix(a, b, x - i);
}
void main() {
  vec4 P = texture(tPos, vUv), V = texture(tVel, vUv), O = texture(tOrigin, vUv);
  float seed = O.w, seed2 = fract(seed * 7.3197), seed3 = fract(seed * 13.713);
  if (uSim.y > 0.5) {
#ifdef SIM_LIFE
    gl_FragColor = vec4(O.xyz, fract(seed * 3.17) * 0.999 + 0.001);
#else
    gl_FragColor = vec4(O.xyz, 0.5);
#endif
    gBloom = vec4(0.0);
    return;
  }
  vec3 p = P.xyz, v = V.xyz;
  float life = P.w, k = uSim.x;
  vec3 force = vec3(0.0);
#ifdef SIM_SPRING
  force += (O.xyz - p) * uForce.x;
#endif
#ifdef SIM_CURL
  force += simCurl(p * uForce.z + seed2 * 0.3, uTime * uForce.w) * uForce.y * uSim.w;
#endif
#ifdef SIM_PUSH
  // Where the particle is on screen, the field says which way the pointer went.
  vec3 push = fieldPush(uViewProj * vec4(p, 1.0), 1.0);
  force += (uRight * push.x + uUp * push.y) / max((uViewProj * vec4(p, 1.0)).w, 0.1) * uLife.w * (0.5 + seed3);
#endif
  v += force * k;
  v *= uSim.z;
  p += v * k;
#ifdef SIM_CURVE
  {
    float row = min(floor(seed2 * uCurve.x), uCurve.x - 1.0);
    float t = fract(uTime * uCurve.z * (0.5 + seed3) + seed);
    vec3 off = (vec3(fract(seed * 91.7), fract(seed * 47.3), fract(seed * 23.9)) - 0.5) * 2.0 * uCurve.w * (seed3 > 0.93 ? 3.0 : 1.0);
    vec3 target = curveAt(row, t) + off;
    p += (target - p) * (1.0 - pow(1.0 - uCurveEase, k));
  }
#endif
#ifdef SIM_LIFE
  life -= uLife.z / mix(uLife.x, uLife.y, seed3);
  if (life <= 0.0) { p = O.xyz; v = vec3(0.0); life = 1.0; }
#endif
  float heat = mix(V.w, clamp(length(v) * 14.0, 0.0, 1.0), 0.15);
  gl_FragColor = vec4(p, life);
  gBloom = vec4(v, heat);
}`;

const DRAW_VERTEX = CHUNK.vert + CHUNK.field + CURL + /* glsl */ `
uniform vec4 uDraw;            // size, twin wander, twin push, amplitude
#ifdef SIM_STATELESS
attribute vec4 aSeed;
uniform vec4 uForce;
#else
uniform sampler2D tPos;
uniform sampler2D tVel;
#endif
varying vec3 vLook;            // heat, life, seed
void main() {
#ifdef SIM_STATELESS
  // The stateless twin: the emit point, a wander on the same flow, and the field as a direct push.
  vec3 p = position + simCurl(position * uForce.z + aSeed.x * 0.3, uTime * uForce.w) * uDraw.y * (0.4 + aSeed.y) * uDraw.w;
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  vec3 push = fieldPush(projectionMatrix * mv, uDraw.z * (0.5 + aSeed.z));
  mv.xy += push.xy;
  vLook = vec3(clamp(length(push.xy) * 4.0, 0.0, 1.0), 0.5, aSeed.x);
#else
  vec4 P = texture(tPos, position.xy);
  vec4 mv = modelViewMatrix * vec4(P.xyz, 1.0);
  vLook = vec3(texture(tVel, position.xy).w, P.w, position.z);
#endif
  gl_Position = projectionMatrix * mv;
  float px = uDraw.x * (0.6 + 0.8 * fract(vLook.z * 5.37)) * projectionMatrix[1][1] * uResolution.y * 0.5 / max(-mv.z, 0.05);
  // Born small and gone small, so a restart never pops.
  px *= smoothstep(0.0, 0.06, vLook.y) * (1.0 - smoothstep(0.94, 1.0, vLook.y));
  gl_PointSize = clamp(px, 1.0, 64.0);
}`;

const DRAW_FRAGMENT = CHUNK.frag + CHUNK.shade + /* glsl */ `
uniform vec3 uColour;
uniform vec3 uHot;
uniform float uBloom;
varying vec3 vLook;
void main() {
  vec2 c = gl_PointCoord * 2.0 - 1.0;
  float r2 = dot(c, c);
  if (r2 > 1.0) discard;
  // A round bead: the light is worked out from the sprite, there is no lamp.
  vec3 n = vec3(c.x, -c.y, sqrt(1.0 - r2));
  float ndl = dot(n, normalize(vec3(-0.45, 0.6, 0.66))) * 0.5 + 0.5;
  vec3 col = mix(shadeOf(uColour), uColour, smoothstep(0.25, 0.75, ndl));
  col *= 0.86 + 0.28 * fract(vLook.z * 9.13);
  col = mix(col, uHot, vLook.x * 0.85);
  gl_FragColor = vec4(col, 1.0);
  gBloom = vec4(uHot * (vLook.x * uBloom), 1.0);
}`;

function curveTexture(curves, pointsPer = 64) {
  const rows = curves.length;
  const data = new Float32Array(rows * pointsPer * 4);
  const a = new Vector3(), b = new Vector3();
  curves.forEach((curve, r) => {
    const pts = curve.map((p) => (p.isVector3 ? p : new Vector3(p[0], p[1], p[2])));
    for (let i = 0; i < pointsPer; i++) {
      const x = i / (pointsPer - 1) * (pts.length - 1), k = Math.min(Math.floor(x), pts.length - 2);
      a.copy(pts[k]); b.copy(pts[k + 1]);
      a.lerp(b, x - k);
      data.set([a.x, a.y, a.z, 1], (r * pointsPer + i) * 4);
    }
  });
  const t = new DataTexture(data, pointsPer, rows, RGBAFormat, FloatType);
  t.minFilter = t.magFilter = NearestFilter;
  t.wrapS = t.wrapT = ClampToEdgeWrapping;
  t.needsUpdate = true;
  return t;
}

/** particles.sim(stage?, options): see the top of this file. */
export function sim(a, b) {
  const [stage, given] = resolve(a, b);
  const o = { count: 16384, spring: 0.004, push: 1, friction: 0.9, life: 0, size: 0.03, colour: 'ink', hot: 'accent', bloom: 0.5, ...given };
  const curl = o.curl === false || o.curl === 0 ? null : { strength: 0.0007, scale: 0.9, speed: 0.12, ...(typeof o.curl === 'object' ? o.curl : {}) };
  const curve = o.curve ? { speed: 0.05, ease: 0.07, radius: 0.12, ...o.curve } : null;
  if (!o.emit && !curve) throw new Error('Stage particles: sim needs `emit` (a mesh, a geometry or points) or `curve`.');
  const field = o.push ? fieldOf(stage) : null;
  const renderer = stage.renderer;
  const floats = !!renderer && renderer.extensions.has('EXT_color_buffer_float');
  const stateless = !floats || stage.quality.tier <= 1 || o.stateless === true;
  const side = Math.ceil(Math.sqrt(stateless ? countFor(stage, o.count) : o.count));
  const count = side * side;
  const random = rng(o.seed || 31);
  const amplitude = stage.quality.reduced ? 0 : 1;

  // Where each particle belongs.
  let origin;
  if (o.emit) origin = toShape(o.emit, count).positions;
  else {
    origin = new Float32Array(count * 3);
    const curves = curve.curves || [curve.points];
    for (let i = 0; i < count; i++) { const c = curves[i % curves.length], p = c[Math.floor(random() * c.length)]; origin.set(p.isVector3 ? [p.x, p.y, p.z] : p, i * 3); }
  }

  const drawUniforms = {
    uDraw: { value: new Vector4(o.size, curl ? Math.min((curl.strength / Math.max(o.spring, 0.0005)) * 1.2, 0.6) : 0, 0.5 * o.push, amplitude) },
    uForce: { value: new Vector4(o.spring, curl ? curl.strength : 0, curl ? curl.scale : 1, curl ? curl.speed : 0) },
    uColour: colour(stage, o.colour, 'ink'), uHot: colour(stage, o.hot, 'accent'), uBloom: { value: o.bloom },
  };
  const geometry = new BufferGeometry();
  const defines = {};
  let object;

  if (stateless) {
    defines.SIM_STATELESS = 1;
    const seeds = new Float32Array(count * 4);
    for (let i = 0; i < count * 4; i++) seeds[i] = random();
    geometry.setAttribute('position', new BufferAttribute(origin, 3));
    geometry.setAttribute('aSeed', new BufferAttribute(seeds, 4));
    const material = stage.signals.bind(new ShaderMaterial({ vertexShader: DRAW_VERTEX, fragmentShader: DRAW_FRAGMENT, defines }), drawUniforms);
    object = new Points(geometry, material);
    object.dispose = () => { unregister(stage, object); geometry.dispose(); material.dispose(); if (object.parent) object.parent.remove(object); };
    object.reset = () => object;
  } else {
    // State: two targets with two float textures each (position + life, velocity + heat), swapped every step.
    const make = () => {
      const t = new WebGLRenderTarget(side, side, { count: 2, type: FloatType, format: RGBAFormat, minFilter: NearestFilter, magFilter: NearestFilter, depthBuffer: false, stencilBuffer: false });
      for (const tex of t.textures) { tex.generateMipmaps = false; tex.wrapS = tex.wrapT = ClampToEdgeWrapping; }
      return t;
    };
    const targets = [make(), make()];
    const originData = new Float32Array(count * 4), refs = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      originData.set([origin[i * 3], origin[i * 3 + 1], origin[i * 3 + 2], random()], i * 4);
      refs.set([(i % side + 0.5) / side, (Math.floor(i / side) + 0.5) / side, originData[i * 4 + 3]], i * 3);
    }
    const originTexture = new DataTexture(originData, side, side, RGBAFormat, FloatType);
    originTexture.minFilter = originTexture.magFilter = NearestFilter;
    originTexture.needsUpdate = true;
    const curveTex = curve ? curveTexture(curve.curves || [curve.points], curve.samples || 64) : null;
    geometry.setAttribute('position', new BufferAttribute(refs, 3));

    const simDefines = {};
    if (o.spring > 0 && o.emit && !curve) simDefines.SIM_SPRING = 1;
    if (curl) simDefines.SIM_CURL = 1;
    if (field && o.camera) simDefines.SIM_PUSH = 1;
    if (curve) simDefines.SIM_CURVE = 1;
    const life = Array.isArray(o.life) ? o.life : o.life ? [o.life, o.life * 1.8] : null;
    if (life) simDefines.SIM_LIFE = 1;
    const u = {
      tPos: { value: null }, tVel: { value: null }, tOrigin: { value: originTexture }, tCurve: { value: curveTex },
      uSim: { value: new Vector4(1, 1, o.friction, amplitude) },
      uForce: drawUniforms.uForce,
      uLife: { value: new Vector4(life ? life[0] : 1, life ? life[1] : 1, 0, 0.02 * o.push) },
      uCurve: { value: new Vector4(curveTex ? curveTex.image.height : 1, curveTex ? curveTex.image.width : 2, curve ? curve.speed : 0, curve ? curve.radius : 0) },
      uCurveEase: { value: curve ? curve.ease : 0.07 },
      uViewProj: { value: new Matrix4() }, uRight: { value: new Vector3(1, 0, 0) }, uUp: { value: new Vector3(0, 1, 0) },
    };
    const simMaterial = stage.signals.bind(new ShaderMaterial({ vertexShader: CHUNK.screenVert, fragmentShader: SIM, defines: simDefines, depthTest: false, depthWrite: false }), u);
    const quadGeometry = new BufferGeometry();
    quadGeometry.setAttribute('position', new Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
    const quad = new Mesh(quadGeometry, simMaterial);
    quad.frustumCulled = false;
    const quadCamera = new Camera();

    drawUniforms.tPos = { value: targets[0].textures[0] };
    drawUniforms.tVel = { value: targets[0].textures[1] };
    const material = stage.signals.bind(new ShaderMaterial({ vertexShader: DRAW_VERTEX, fragmentShader: DRAW_FRAGMENT, defines }), drawUniforms);
    object = new Points(geometry, material);

    let index = 0, started = false, frame = -1, calm = 0, seen = -10;
    const room = o.room ? stage.chapters.rooms.get(o.room) : null;
    const step = (init) => {
      const read = targets[index], write = targets[1 - index];
      const dt = Math.min(stage.clock.rawDt, 1 / 30);
      u.tPos.value = read.textures[0]; u.tVel.value = read.textures[1];
      u.uSim.value.set(dt * 60, init ? 1 : 0, Math.pow(o.friction, dt * 60), stage.quality.reduced ? 0 : stage.amplitude);
      u.uLife.value.z = dt * (stage.clock.timeScale > 0 ? 1 : 0);
      if (o.camera) {
        o.camera.updateWorldMatrix(true, false);
        u.uViewProj.value.multiplyMatrices(o.camera.projectionMatrix, o.camera.matrixWorldInverse.copy(o.camera.matrixWorld).invert());
        u.uRight.value.setFromMatrixColumn(o.camera.matrixWorld, 0);
        u.uUp.value.setFromMatrixColumn(o.camera.matrixWorld, 1);
      }
      renderer.setRenderTarget(write);
      renderer.render(quad, quadCamera);
      index = 1 - index;
      drawUniforms.tPos.value = write.textures[0];
      drawUniforms.tVel.value = write.textures[1];
    };
    const offPass = stage.pipeline.addPass({
      name: 'particles', phase: 'sim',
      enabled: () => {
        if (frame === stage.clock.frame) return false;            // once per clock frame
        if (room ? !room.active : stage.clock.frame - seen > 3 && started) return false;
        // Time is standing still (reduced motion, freeze): run only while the pointer field is alive, then settle and stop.
        if (stage.clock.timeScale <= 0) {
          calm = field && field.awake ? 0 : calm + 1;
          if (calm > 90 && started) return false;
        } else calm = 0;
        return true;
      },
      render: () => {
        frame = stage.clock.frame;
        if (!started) { step(true); started = true; }
        step(false);
        if (stage.clock.timeScale <= 0 && calm <= 90) stage.invalidate();
      },
    });
    // The first step runs now: the state starts at the emit points and the program is compiled with the room.
    step(true);
    started = true;
    renderer.setRenderTarget(null);
    object.onBeforeRenderSim = () => { seen = stage.clock.frame; };
    object.reset = () => { started = false; stage.invalidate(2); return object; };
    object.dispose = () => {
      offPass();
      unregister(stage, object);
      for (const t of targets) t.dispose();
      originTexture.dispose();
      if (curveTex) curveTex.dispose();
      simMaterial.dispose(); quadGeometry.dispose();
      geometry.dispose(); material.dispose();
      if (object.parent) object.parent.remove(object);
    };
  }

  object.frustumCulled = false;
  object.stateless = stateless;
  object.count = count;
  object.name = 'particles:sim';
  keepDrawing(stage, object);
  if (object.onBeforeRenderSim) {
    const mark = object.onBeforeRender, seenNow = object.onBeforeRenderSim;
    object.onBeforeRender = (...args) => { seenNow(); mark(...args); };
  }
  return register(stage, object);
}
