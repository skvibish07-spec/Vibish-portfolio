// The grounding kit: an object belongs to the page when its shadow falls on it.
// No light object and no shadow map from the renderer; the kit draws its own.
//
//   shadowPlane     shadow only, for an object over the HTML page: a plane that shows nothing but
//                   shade where the object blocks the light. alpha = (1 - visibility) * reveal, opacity 0.3.
//   contactShadow   soft shadow straight under an object: opacity 0.5, blur 2 to 5, resolution 128 to 512.
//   shadowSprite    a pre-blurred blob, painted once; fades and spreads as the object lifts.
//   sdfShadow       the object's own outline as a distance field, offset sideways.
// Shadows are a mix toward the shade colour, never black.

import {
  WebGLRenderTarget, OrthographicCamera, ShaderMaterial, Mesh, PlaneGeometry, BufferGeometry, Float32BufferAttribute, Camera,
  Box3, Sphere, Vector2, Vector3, Vector4, Matrix4, Color, CanvasTexture, CustomBlending, MinEquation, OneFactor,
  UnsignedByteType, RGBAFormat, LinearFilter, NoBlending,
} from '../lib/three.module.min.js';
import { CHUNK } from '../render/chunks.js';
import { build, colour, resolve, shared, unit3, vec3, LAYER_CAST } from './shared.js';

const CAST_VERTEX = /* glsl */ `
varying vec3 vWorld;
void main() {
  mat4 m = modelMatrix;
#ifdef USE_INSTANCING
  m = modelMatrix * instanceMatrix;
#endif
  vec4 wp = m * vec4(position, 1.0);
  vWorld = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}`;
// r: 0 where something blocks the light. g: how far that thing is from the receiving plane (0 touching).
const CAST_FRAGMENT = /* glsl */ `
uniform vec3 uPlanePoint;
uniform vec3 uPlaneNormal;
uniform float uFar;
varying vec3 vWorld;
void main() {
  float d = clamp(dot(vWorld - uPlanePoint, uPlaneNormal) / uFar, 0.0, 1.0);
  gl_FragColor = vec4(0.0, d, 0.0, 1.0);
}`;
const BLUR_FRAGMENT = /* glsl */ `
uniform sampler2D tSource;
uniform vec2 uStep;
varying vec2 vUv;
void main() {
  vec4 sum = texture(tSource, vUv) * 0.2270270270;
  sum += (texture(tSource, vUv + uStep * 1.3846153846) + texture(tSource, vUv - uStep * 1.3846153846)) * 0.3162162162;
  sum += (texture(tSource, vUv + uStep * 3.2307692308) + texture(tSource, vUv - uStep * 3.2307692308)) * 0.0702702703;
  gl_FragColor = sum;
}`;

/**
 * materials.shadowCaster(stage?, { scene, direction [x,y,z] toward the light, plane { point, normal }, resolution 256, blur 3, far 4, live true })
 * Draws what blocks the light into a small picture, as seen from the light, and blurs it.
 * `caster.add(object)` marks an object (and its children) as casting. Receivers read `caster.uniforms`.
 * It redraws while its room is live (`live: false`: only after `caster.update()`).
 */
export function shadowCaster(a, b) {
  const [stage, o] = resolve(a, b);
  if (!o.scene) throw new Error('Stage materials: a shadow caster needs the room scene: shadowCaster(stage, { scene }).');
  const scene = o.scene;
  const phone = stage.quality.tier <= 1;
  const resolution = Math.min(512, Math.max(128, phone ? (o.resolution || 256) >> 1 : o.resolution || 256));
  const options = { type: UnsignedByteType, format: RGBAFormat, minFilter: LinearFilter, magFilter: LinearFilter, depthBuffer: false, stencilBuffer: false };
  const targetA = new WebGLRenderTarget(resolution, resolution, options), targetB = new WebGLRenderTarget(resolution, resolution, options);
  const camera = new OrthographicCamera(-1, 1, 1, -1, 0.01, 10);
  camera.layers.set(LAYER_CAST);
  const direction = unit3(o.direction, [0, 1, 0]);
  const plane = { point: vec3(o.plane && o.plane.point, [0, 0, 0]).clone(), normal: unit3(o.plane && o.plane.normal, [0, 1, 0]) };
  const depth = new ShaderMaterial({
    vertexShader: CAST_VERTEX, fragmentShader: CAST_FRAGMENT,
    uniforms: { uPlanePoint: { value: plane.point }, uPlaneNormal: { value: plane.normal }, uFar: { value: o.far == null ? 4 : o.far } },
    blending: CustomBlending, blendEquation: MinEquation, blendSrc: OneFactor, blendDst: OneFactor, depthTest: false, depthWrite: false,
  });
  const blur = new ShaderMaterial({
    vertexShader: CHUNK.screenVert, fragmentShader: BLUR_FRAGMENT,
    uniforms: { tSource: { value: null }, uStep: { value: new Vector2() } },
    depthTest: false, depthWrite: false, blending: NoBlending,
  });
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
  const quad = new Mesh(geometry, blur);
  quad.frustumCulled = false;
  const flat = new Camera();
  const casters = new Set();
  const box = new Box3(), part = new Box3(), ball = new Sphere(), clear = new Color();
  const room = [...stage.chapters.rooms.values()].find((r) => r.scene === scene) || null;
  let frame = 0;

  const caster = {
    shadowCaster: true, camera, direction, plane, casters, live: o.live !== false, dirty: true, blur: o.blur == null ? 3 : o.blur,
    receiver: null, wanted: true,
    uniforms: { uShadowMap: { value: targetA.texture }, uShadowMatrix: { value: new Matrix4() } },
    add(object) { object.traverse((m) => m.layers.enable(LAYER_CAST)); casters.add(object); caster.dirty = true; return object; },
    /** Ask for one redraw (for a caster that is not live). */
    update() { caster.dirty = true; stage.invalidate(2); },
    render(renderer) {
      if (!casters.size) return;
      // A linked receiver carries the plane with it (and, for a contact shadow, the direction).
      const rc = caster.receiver;
      if (rc) {
        rc.mesh.updateWorldMatrix(true, false);
        plane.point.setFromMatrixPosition(rc.mesh.matrixWorld);
        plane.normal.copy(rc.normal).transformDirection(rc.mesh.matrixWorld);
        if (rc.contact) direction.copy(plane.normal);
      }
      // Fit the light's view round everything that casts.
      box.makeEmpty();
      for (const c of casters) { part.setFromObject(c); box.union(part); }
      if (box.isEmpty()) return;
      box.getBoundingSphere(ball);
      const r = ball.radius * 1.04 + 1e-3;
      camera.left = -r; camera.right = r; camera.top = r; camera.bottom = -r;
      camera.near = 0.01; camera.far = r * 2.2 + 0.02;
      camera.position.copy(ball.center).addScaledVector(direction, r * 1.1 + 0.01);
      camera.up.set(0, 1, 0);
      if (Math.abs(direction.y) > 0.98) camera.up.set(0, 0, -1);
      camera.lookAt(ball.center);
      camera.updateProjectionMatrix();
      camera.updateMatrixWorld(true);
      caster.uniforms.uShadowMatrix.value.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);

      const alpha = renderer.getClearAlpha();
      renderer.getClearColor(clear);
      const override = scene.overrideMaterial;
      renderer.setRenderTarget(targetA);
      renderer.setClearColor(0xffffff, 1);
      renderer.clear(true, false, false);
      scene.overrideMaterial = depth;
      renderer.render(scene, camera);
      scene.overrideMaterial = override;
      // Two passes of blur: across, then down.
      const step = caster.blur / resolution;
      blur.uniforms.tSource.value = targetA.texture; blur.uniforms.uStep.value.set(step, 0);
      renderer.setRenderTarget(targetB); renderer.render(quad, flat);
      blur.uniforms.tSource.value = targetB.texture; blur.uniforms.uStep.value.set(0, step);
      renderer.setRenderTarget(targetA); renderer.render(quad, flat);
      renderer.setClearColor(clear, alpha);
      caster.dirty = false;
    },
    dispose() {
      off();
      targetA.dispose(); targetB.dispose(); depth.dispose(); blur.dispose(); geometry.dispose();
      for (const c of casters) c.traverse((m) => m.layers.disable(LAYER_CAST));
      casters.clear();
    },
  };
  const off = stage.pipeline
    ? stage.pipeline.addPass({
      name: 'shadow', phase: 'sim',
      // Live casters redraw while their room is live and, when a receiver is linked, only while it was on screen last frame.
      enabled: () => casters.size > 0 && (caster.dirty || (caster.live && (!room || room.active) && (!caster.receiver || caster.wanted) && !(phone && (frame++ & 1)))),
      render: (ctx) => { caster.render(ctx.renderer); caster.wanted = false; },
    })
    : () => {};
  return caster;
}

const SHADOW_HEAD = /* glsl */ `
uniform sampler2D uShadowMap;
uniform mat4 uShadowMatrix;
uniform vec3 uShadowColour;
uniform vec4 uShadow;       // opacity, reveal, how much nearness darkens, edge fade
`;
const SHADOW_BODY = /* glsl */ `
vec3 materialMain(Geo g, Surface s, inout vec3 glow, inout float alpha) {
  vec4 sc = uShadowMatrix * vec4(g.world, 1.0);
  vec2 uv = sc.xy * 0.5 + 0.5;
  vec2 m = texture(uShadowMap, uv).rg;
  vec2 e = smoothstep(vec2(0.0), vec2(0.04), uv) * (1.0 - smoothstep(vec2(0.96), vec2(1.0), uv));
  float cover = (1.0 - m.r) * e.x * e.y;                      // 1 - visibility
  cover *= mix(1.0, 1.0 - 0.75 * m.g, uShadow.z);             // darkest where the object touches
  vec2 f = abs(g.uv - 0.5) * 2.0;
  cover *= 1.0 - smoothstep(1.0 - uShadow.w, 1.0, max(f.x, f.y));
  alpha = clamp(cover * uShadow.y * uShadow.x + ditherSoft(gl_FragCoord.xy) * 2.0 * step(0.002, cover), 0.0, 1.0);
  return uShadowColour;
}`;

function receiver(stage, o, caster, defaults) {
  const uniforms = {
    uShadowMap: caster.uniforms.uShadowMap, uShadowMatrix: caster.uniforms.uShadowMatrix,
    uShadowColour: colour(stage, o.colour, 'shade'),
    uShadow: { value: new Vector4(o.opacity == null ? defaults.opacity : o.opacity, o.reveal == null ? 1 : o.reveal, o.contact == null ? defaults.contact : o.contact, o.edge == null ? 0.25 : o.edge) },
  };
  const material = build(stage, {
    kind: 'shadow', options: { ...o, opacity: 1, base: '#ffffff' }, head: SHADOW_HEAD, body: SHADOW_BODY, uniforms, variation: 0, role: 'ground',
    transparent: true, depthWrite: false, neverFlat: true, shades: [uniforms.uShadowColour],
  });
  material.reveal = (x) => { uniforms.uShadow.value.y = x; stage.invalidate(); return material; };
  return material;
}

/**
 * materials.shadowPlane(stage?, { scene, objects, direction [-0.4, 0.6, 1], size [4, 4], opacity 0.3, colour 'shade', reveal 1,
 *                                 resolution 256, blur 3, far 4, contact 0.5, live true })
 * A plane facing +z that is invisible except for the shadow of `objects`: put it just behind an object
 * that sits over the page. Returns the Mesh; `mesh.caster` is its shadow caster, `mesh.material.reveal(x)`
 * fades the shadow in. Move the mesh with the object, or tilt it for a longer shadow.
 */
export function shadowPlane(a, b) {
  const [stage, o] = resolve(a, b);
  const size = o.size || [4, 4];
  const mesh = new Mesh(new PlaneGeometry(size[0], size[1]), null);
  const caster = o.caster || shadowCaster(stage, {
    scene: o.scene, direction: o.direction || [-0.4, 0.6, 1], resolution: o.resolution, blur: o.blur, far: o.far, live: o.live,
    plane: { point: o.at || [0, 0, 0], normal: o.normal || [0, 0, 1] },
  });
  for (const obj of o.objects || []) caster.add(obj);
  mesh.material = receiver(stage, o, caster, { opacity: 0.3, contact: 0.5 });
  mesh.caster = caster;
  if (!o.caster) caster.receiver = { mesh, normal: new Vector3(0, 0, 1), contact: false };
  mesh.onBeforeRender = () => { caster.wanted = true; };
  if (o.at) mesh.position.copy(vec3(o.at));
  mesh.renderOrder = -1;
  mesh.dispose = () => { mesh.geometry.dispose(); mesh.material.dispose(); if (!o.caster) caster.dispose(); };
  return mesh;
}

/**
 * materials.contactShadow(stage?, { scene, objects, y 0, size 4, opacity 0.5, blur 3.5, resolution 256, far 2, colour 'shade', live true })
 * A soft shadow straight under `objects`, on a flat plane at height `y`. Returns the Mesh (see shadowPlane).
 */
export function contactShadow(a, b) {
  const [stage, o] = resolve(a, b);
  const size = o.size == null ? 4 : o.size, y = o.y || 0;
  const mesh = new Mesh(new PlaneGeometry(size, size).rotateX(-Math.PI / 2), null);
  const caster = o.caster || shadowCaster(stage, {
    scene: o.scene, direction: [0, 1, 0], resolution: o.resolution, blur: o.blur == null ? 3.5 : o.blur, far: o.far == null ? 2 : o.far, live: o.live,
    plane: { point: [0, y, 0], normal: [0, 1, 0] },
  });
  for (const obj of o.objects || []) caster.add(obj);
  mesh.material = receiver(stage, o, caster, { opacity: 0.5, contact: 0.8 });
  mesh.caster = caster;
  if (!o.caster) caster.receiver = { mesh, normal: new Vector3(0, 1, 0), contact: true };
  mesh.onBeforeRender = () => { caster.wanted = true; };
  mesh.position.y = y;
  mesh.renderOrder = -1;
  mesh.dispose = () => { mesh.geometry.dispose(); mesh.material.dispose(); if (!o.caster) caster.dispose(); };
  return mesh;
}

function blobTexture() {
  const size = 96, canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const g = canvas.getContext('2d'), grad = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  // A Gaussian falloff, so the edge of the sprite is already at zero.
  for (let i = 0; i <= 16; i++) { const t = i / 16, v = Math.round(255 * Math.exp(-t * t * 4.2) * (1 - t * t * t)); grad.addColorStop(t, `rgb(${v},${v},${v})`); }
  g.fillStyle = '#000'; g.fillRect(0, 0, size, size);
  g.fillStyle = grad; g.fillRect(0, 0, size, size);
  const t = new CanvasTexture(canvas);
  t.needsUpdate = true;
  return t;
}

const SPRITE_HEAD = /* glsl */ `
uniform sampler2D uBlob;
uniform vec3 uShadowColour;
uniform vec4 uSprite;       // opacity, lift (0..1), spread with lift, hardness
`;
const SPRITE_BODY = /* glsl */ `
vec3 materialMain(Geo g, Surface s, inout vec3 glow, inout float alpha) {
  // Lifting the object spreads the blob and thins it.
  vec2 uv = (g.uv - 0.5) / (1.0 + uSprite.y * uSprite.z) * (1.0 + uSprite.z) + 0.5;
  float v = texture(uBlob, uv).r;
  v = pow(v, uSprite.w) * step(0.0, uv.x) * step(uv.x, 1.0) * step(0.0, uv.y) * step(uv.y, 1.0);
  alpha = clamp(v * uSprite.x * (1.0 - 0.8 * uSprite.y) + ditherSoft(gl_FragCoord.xy) * 2.0 * step(0.002, v), 0.0, 1.0);
  return uShadowColour;
}`;

/**
 * materials.shadowSprite(stage?, { size [2, 2], y 0, opacity 0.5, colour 'shade', map, hardness 1, spread 0.6, flat true })
 * A pre-blurred blob under an object: no extra drawing at all. `map` is your own blurred shape (white on
 * black). Returns the Mesh; `mesh.lift(h)` (0 touching, 1 high) spreads and thins it as the object rises.
 */
export function shadowSprite(a, b) {
  const [stage, o] = resolve(a, b);
  const size = o.size || [2, 2];
  const geometry = new PlaneGeometry(size[0], size[1]);
  if (o.flat !== false) geometry.rotateX(-Math.PI / 2);
  const blob = o.map ? null : shared('shadow-blob', blobTexture);
  const uniforms = {
    uBlob: { value: o.map || blob.texture },
    uShadowColour: colour(stage, o.colour, 'shade'),
    uSprite: { value: new Vector4(o.opacity == null ? 0.5 : o.opacity, 0, o.spread == null ? 0.6 : o.spread, o.hardness == null ? 1 : o.hardness) },
  };
  const material = build(stage, {
    kind: 'shadow', options: { ...o, opacity: 1, base: '#ffffff' }, head: SPRITE_HEAD, body: SPRITE_BODY, uniforms, variation: 0, role: 'ground',
    transparent: true, depthWrite: false, neverFlat: true, owns: [blob], shades: [uniforms.uShadowColour],
  });
  const mesh = new Mesh(geometry, material);
  mesh.position.y = o.y || 0;
  mesh.renderOrder = -1;
  mesh.lift = (h) => { uniforms.uSprite.value.y = Math.min(Math.max(h, 0), 1); return mesh; };
  mesh.dispose = () => { geometry.dispose(); material.dispose(); };
  return mesh;
}

const SHAPES = {
  circle: 'length(p) - uSdfSize.x',
  box: 'sdfBox(p, uSdfSize.xy, uSdfSize.z)',
  capsule: 'sdfBox(p, uSdfSize.xy, min(uSdfSize.x, uSdfSize.y))',
  ring: 'abs(length(p) - uSdfSize.x) - uSdfSize.y',
};

/**
 * materials.sdfShadow(stage?, { shape 'circle' | 'box' | 'capsule' | 'ring' | a GLSL expression of `vec2 p`,
 *                               size [0.5, 0.5], radius 0.1, plane [2, 2], offset [0.15, -0.1], soft 0.18, opacity 0.4, colour 'shade' })
 * A material for a plane: the shadow is the shape's own distance field, evaluated a little to one side.
 * `size`, `offset` and `soft` are in the plane's own units (`plane` is its width and height).
 * `material.offset(x, y)` and `material.soften(s)` move it as the light or the object moves.
 */
export function sdfShadow(a, b) {
  const [stage, o] = resolve(a, b);
  const size = o.size || [0.5, 0.5], plane = o.plane || [2, 2], offset = o.offset || [0.15, -0.1];
  const expr = SHAPES[o.shape || 'circle'] || o.shape;
  const uniforms = {
    uSdfSize: { value: new Vector3(size[0], size[1] == null ? size[0] : size[1], o.radius == null ? 0.1 : o.radius) },
    uSdfPlane: { value: new Vector2(plane[0], plane[1]) },
    uSdfOffset: { value: new Vector2(offset[0], offset[1]) },
    uSdf: { value: new Vector4(o.soft == null ? 0.18 : o.soft, o.opacity == null ? 0.4 : o.opacity, 0, 0) },
    uShadowColour: colour(stage, o.colour, 'shade'),
  };
  const material = build(stage, {
    kind: 'shadow', options: { ...o, opacity: 1, base: '#ffffff' }, uniforms, variation: 0, role: 'ground',
    transparent: true, depthWrite: false, neverFlat: true, shades: [uniforms.uShadowColour],
    head: /* glsl */ `
uniform vec3 uSdfSize;
uniform vec2 uSdfPlane;
uniform vec2 uSdfOffset;
uniform vec4 uSdf;
uniform vec3 uShadowColour;
float sdfBox(vec2 p, vec2 halfSize, float radius) {
  vec2 q = abs(p) - halfSize + radius;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - radius;
}
float sdfShape(vec2 p) { return ${expr}; }
`,
    body: /* glsl */ `
vec3 materialMain(Geo g, Surface s, inout vec3 glow, inout float alpha) {
  vec2 p = (g.uv - 0.5) * uSdfPlane - uSdfOffset;
  float d = sdfShape(p);
  // The further the shadow is thrown, the softer its edge.
  float soft = uSdf.x * (1.0 + length(uSdfOffset) * 2.0);
  float v = 1.0 - smoothstep(-soft, soft, d);
  alpha = clamp(v * v * uSdf.y + ditherSoft(gl_FragCoord.xy) * 2.0 * step(0.002, v), 0.0, 1.0);
  return uShadowColour;
}`,
  });
  material.offset = (x, y) => { uniforms.uSdfOffset.value.set(x, y); return material; };
  material.soften = (s) => { uniforms.uSdf.value.x = s; return material; };
  return material;
}
