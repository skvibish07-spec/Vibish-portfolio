// Glass, three levels.
//
//   'bubble'      highlights and rim only: alpha from a sphere picture's bright parts plus the edge. No refraction.
//   'screen'      screen-copy refraction: reads a copy of the room's own picture behind it, blurred by
//                 roughness (a lower level of the copy) and tinted by how much glass the ray crosses.
//   'dispersion'  the same read several times with a different index per colour, so edges split.
//
// Screen and dispersion glass bend what is really behind them. With nothing behind there is nothing
// to bend, so they refuse to run and say why: make a copy with materials.screenCopy(stage), return
// its `render` from the room builder, and put something in the room behind the glass.

import {
  WebGLRenderTarget, ShaderMaterial, Mesh, BufferGeometry, Float32BufferAttribute, Camera, Vector2, Vector4, Frustum, Matrix4,
  HalfFloatType, UnsignedByteType, RGBAFormat, LinearFilter, LinearMipmapLinearFilter,
} from '../lib/three.module.min.js';
import { CHUNK } from '../render/chunks.js';
import { build, colour, resolve, placeholder, LAYER_GLASS } from './shared.js';
import { sphereSource } from './sphere.js';

const NOTHING_BEHIND = 'glass has nothing behind it. Screen and dispersion glass bend a copy of the room\'s own picture: '
  + 'make one with `const behind = materials.screenCopy(stage)`, pass `behind` to the glass, return `render: behind.render` '
  + 'from the room builder, and draw something in that room behind the glass. For a clear shell with no picture behind it use level: \'bubble\'.';

const COPY_FRAGMENT = /* glsl */ `
uniform sampler2D tSource;
varying vec2 vUv;
void main() { gl_FragColor = vec4(texture(tSource, vUv).rgb, 1.0); }`;

/**
 * materials.screenCopy(stage?, { scale 0.5 (0.25 on phones) })
 * The room's own picture, copied after everything that is not glass has been drawn, with levels
 * for blur. In the room builder: `const behind = materials.screenCopy(stage)`, give `behind` to each
 * glass material, and `return { render: behind.render }`. Glass meshes are found by their material;
 * `behind.add(mesh)` registers one made later.
 */
export function screenCopy(a, b) {
  const [stage, o] = resolve(a, b);
  const uniform = { value: placeholder() };
  const size = { value: new Vector2(1, 1) };
  let target = null, scanned = null, warned = false;
  const camera = new Camera();
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
  const copyMaterial = new ShaderMaterial({ vertexShader: CHUNK.screenVert, fragmentShader: COPY_FRAGMENT, uniforms: { tSource: { value: null } }, depthTest: false, depthWrite: false });
  const quad = new Mesh(geometry, copyMaterial);
  quad.frustumCulled = false;
  const frustum = new Frustum(), matrix = new Matrix4();

  const kit = {
    screenCopy: true, uniform, size, meshes: new Set(), frames: 0, drawnBehind: -1, room: null,
    /** Register a glass mesh (done for you for meshes already in the room when it first draws). */
    add(mesh) { mesh.traverse((m) => { if (m.isMesh) { m.layers.set(LAYER_GLASS); kit.meshes.add(m); } }); return mesh; },
    /** Look through the room again for glass that uses this copy. */
    scan(scene) {
      scene.traverse((m) => {
        const mats = m.isMesh ? (Array.isArray(m.material) ? m.material : [m.material]) : [];
        if (mats.some((mat) => mat && mat.userData && mat.userData.stage && mat.userData.stage.glass && mat.userData.stage.glass.behind === kit)) kit.add(m);
      });
      scanned = scene;
    },
    /** The room's render hook. */
    render(ctx) {
      const r = ctx.renderer, room = ctx.room, cam = room.camera, scene = room.scene;
      kit.room = room;
      if (scanned !== scene) kit.scan(scene);
      ctx.clear();
      const before = r.info.render.calls;
      cam.layers.set(0);
      r.render(scene, cam);                       // everything that is not glass
      kit.drawnBehind = r.info.render.calls - before;
      kit.frames++;
      // Is any glass on screen? If not, the copy is skipped and the frame costs nothing extra.
      matrix.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
      frustum.setFromProjectionMatrix(matrix);
      let visible = false;
      for (const m of kit.meshes) {
        let shown = m.visible;
        for (let p = m.parent; p && shown; p = p.parent) shown = p.visible;
        if (shown && frustum.intersectsObject(m)) { visible = true; break; }
      }
      if (!visible) return;
      if (kit.drawnBehind === 0) {
        if (!warned) { warned = true; console.warn('[stage] ' + NOTHING_BEHIND + ` (room "${room.name}": the glass is not drawn.)`); }
        return;                                    // refuse: nothing to bend
      }
      const scale = o.scale || (stage.quality.tier <= 1 || !stage.quality.blur ? 0.25 : 0.5);
      const w = Math.max(Math.round(ctx.target.width * scale), 2), h = Math.max(Math.round(ctx.target.height * scale), 2);
      if (!target) {
        target = new WebGLRenderTarget(w, h, {
          type: stage.quality.hdr ? HalfFloatType : UnsignedByteType, format: RGBAFormat, depthBuffer: false, stencilBuffer: false,
          minFilter: LinearMipmapLinearFilter, magFilter: LinearFilter, generateMipmaps: true,
        });
        uniform.value = target.texture;
      } else if (target.width !== w || target.height !== h) target.setSize(w, h);
      size.value.set(w, h);
      copyMaterial.uniforms.tSource.value = ctx.target.textures[0];
      r.setRenderTarget(target);
      r.render(quad, camera);                      // levels are made when the target is left
      r.setRenderTarget(ctx.target);
      cam.layers.set(LAYER_GLASS);
      r.render(scene, cam);                        // the glass, over the picture it reads
      cam.layers.set(0);
    },
    dispose() {
      if (target) target.dispose();
      target = null;
      uniform.value = placeholder();
      copyMaterial.dispose();
      geometry.dispose();
      for (const m of kit.meshes) m.layers.set(0);
      kit.meshes.clear();
    },
  };
  return kit;
}

const HEAD = /* glsl */ `
uniform mat4 projectionMatrix;
uniform sampler2D uBehind;
uniform vec2 uBehindSize;
uniform sampler2D uSphere;
uniform vec4 uGlass;        // offset, magnify, blur, index of refraction
uniform vec4 uGlassB;       // thickness, attenuation distance, rim power, rim strength
uniform vec4 uGlassC;       // reflection strength, colour split, bright power, highlight to bloom
uniform vec3 uTint;
uniform vec3 uRimColour;
uniform vec4 uBubble;       // threshold, softness, strength, second power
uniform vec3 uBodyColour;

vec2 glassScreen(vec3 viewPoint) {
  vec4 clip = projectionMatrix * vec4(viewPoint, 1.0);
  return clip.xy / clip.w * 0.5 + 0.5;
}
// Where a ray that enters here leaves the glass, on screen.
vec2 glassExit(Geo g, vec3 n, float ior, float thickness) {
  vec3 ray = refract(-g.v, n, 1.0 / ior);
  vec2 uv = glassScreen(g.viewPos + ray * thickness * g.scale);
  // The offset form on top: push by the normal, and magnify a little about the object's own centre.
  uv -= n.xy * uGlass.x * vec2(uResolution.y / uResolution.x, 1.0);
  return (uv - g.origin) / uGlass.y + g.origin;
}
float glassLod(float rough) { return log2(max(uBehindSize.x, 2.0)) * rough * uGlass.z; }
vec3 glassRead(vec2 uv, float lod) { return textureLod(uBehind, clamp(uv, vec2(0.002), vec2(0.998)), lod).rgb; }
// Thin-film colour for the edge of a shell: three wavelengths in the ratio 1 : 0.8 : 0.6.
vec3 glassFilm(float facing, float thickness) {
  vec3 w = vec3(1.0, 0.8, 0.6);
  return 0.5 + 0.5 * cos(thickness / w * facing * STAGE_TAU + uTime * 0.1);
}
`;

const BODY = /* glsl */ `
vec3 materialMain(Geo g, Surface s, inout vec3 glow, inout float alpha) {
  vec2 suv = stageSphereUv(g.n, g.v);
  vec3 shine = texture(uSphere, suv).rgb;
  float edge = 1.0 - g.ndv;
  float patchy = 0.45 + 0.55 * smoothstep(0.25, 0.75, tnoise(g.local.xy * 0.45 + g.local.z * 0.31 + uTime * 0.02).r);
  float rim = pow(edge, uGlassB.z) * uGlassB.w * patchy;
#if GLASS_LEVEL == 0
  // Bubble: alpha from the bright parts of the sphere picture plus the rim; the film is uneven.
  float bright = luma(shine);
  float a = smoothstep(uBubble.x, uBubble.x + uBubble.y, bright) * uBubble.z + pow(edge, uGlassB.z);
  a *= mix(0.4, 1.0, tnoise(g.local.xy * 0.6 + g.local.z * 0.43).r);
  a = clamp(a, 0.0, 1.0);
  vec3 film = glassFilm(g.ndv, 2.2 + stageVary(g.local * 1.3) * 1.5 + g.n.y * 0.7);
  vec3 c = mix(uBodyColour, uRimColour, pow(edge, uBubble.w));
  c = mix(c, c * (0.5 + film), 0.6) + shine * uGlassC.x;
  alpha = a * uOpacity;
  glow += shine * step(0.8, bright) * uGlassC.w;
  return c * alpha + shine * uGlassC.x * 0.35;
#else
  float rough = clamp(s.rough, 0.0, 1.0);
  float lod = glassLod(rough);
  float thickness = uGlassB.x;
  vec3 c;
#if GLASS_LEVEL == 1
  c = glassRead(glassExit(g, g.n, uGlass.w, thickness), lod);
#else
  // Dispersion: several reads, a longer path and a higher index for each colour as the sample moves out.
  float smear = pow(max(rough, 0.001), 1.0 / 3.0);
  vec3 grain = blueNoise(gl_FragCoord.xy).rgb;
  vec3 n = normalize(g.n + (grain - 0.5) * 2.0 * rough * rough);
  vec3 acc = vec3(0.0);
  float count = uPhone > 0.5 ? 2.0 : 5.0;
  for (int i = 0; i < 5; i++) {
    if (float(i) >= count) break;
    float f = (float(i) + grain.r) / count;
    float thick = thickness * (1.0 + smear * f);
    acc.r += glassRead(glassExit(g, n, uGlass.w, thick), lod).r;
    acc.g += glassRead(glassExit(g, n, uGlass.w * (1.0 + uGlassC.y * f), thick), lod).g;
    acc.b += glassRead(glassExit(g, n, uGlass.w * (1.0 + 2.0 * uGlassC.y * f), thick), lod).b;
  }
  c = acc / count;
#endif
  c = pow(max(c, 0.0), vec3(uGlassC.z));
  // Tint by the glass the ray crosses: thick and grazing parts go deeper.
  float path = thickness / max(g.ndv, 0.3);
  c *= pow(max(uTint, vec3(1e-3)), vec3(path / max(uGlassB.y, 1e-3)));
  c *= s.colour / max(uBase, vec3(1e-3));
  // Something to reflect: the sphere picture, stronger at grazing angles.
  float fres = 0.04 + 0.96 * pow(edge, 5.0);
  c += shine * (uGlassC.x * (0.25 + 0.75 * fres)) + uRimColour * rim;
  glow += (shine * step(0.8, luma(shine)) + uRimColour * rim) * uGlassC.w;
  return c;
#endif
}`;

const LEVELS = { bubble: 0, screen: 1, dispersion: 2 };

/**
 * materials.glass(stage?, options)
 *   level       'bubble' | 'screen' | 'dispersion'                           default 'screen'
 *   behind      materials.screenCopy(stage): required for 'screen' and 'dispersion'
 *   roughness   0..1: blur (reads a lower level of the copy)                 default 0.08
 *   blur        how far roughness reaches down the levels                    default 0.6
 *   ior         index of refraction                                          default 1.2
 *   thickness   how far the ray travels inside, in object units              default 0.6
 *   offset      push along the normal, share of the screen height            default 0.05
 *   magnify     the picture behind is enlarged about the object's centre     default 1.1
 *   tint        attenuation colour; tintDistance: thickness at which it is reached          default '#dff3ee', 1.2
 *   split       colour split for 'dispersion' (index grows by this for green, twice for blue)   default 0.08
 *   bright      power on the picture read (1.5 lets only bright things through)           default 1
 *   sphere      what the glass reflects (a sphere picture)                   default 'ink-gloss'
 *   reflect     strength of that reflection                                  default 0.9
 *   rim         { colour, strength 0.5, power 2.5 }: the edge glows in drifting patches
 *   highlights  share of the reflections sent to bloom                       default 0.3
 *   bubble:     body colour, threshold 0.25, soft 0.5, strength 0.9
 *   plus the options every material takes (a surface gives the glass roughness: frosted patches, ribs)
 */
export function glass(a, b) {
  const [stage, o] = resolve(a, b);
  const level = o.level || 'screen';
  if (!(level in LEVELS)) throw new Error(`Stage materials: glass level "${level}" is not one of bubble, screen, dispersion.`);
  if (level !== 'bubble' && !(o.behind && o.behind.screenCopy)) throw new Error('Stage materials: ' + NOTHING_BEHIND);
  const rim = o.rim || {};
  const shine = sphereSource(stage, o.sphere == null ? 'ink-gloss' : o.sphere, { size: o.size });
  const bubble = level === 'bubble';
  const uniforms = {
    uBehind: bubble ? { value: placeholder() } : o.behind.uniform,
    uBehindSize: bubble ? { value: new Vector2(1, 1) } : o.behind.size,
    uSphere: shine.uniform,
    uGlass: { value: new Vector4(o.offset == null ? 0.05 : o.offset, o.magnify == null ? 1.1 : o.magnify, o.blur == null ? 0.6 : o.blur, o.ior == null ? 1.2 : o.ior) },
    uGlassB: { value: new Vector4(o.thickness == null ? 0.6 : o.thickness, o.tintDistance == null ? 1.2 : o.tintDistance, rim.power == null ? 2.5 : rim.power, rim.strength == null ? 0.5 : rim.strength) },
    uGlassC: { value: new Vector4(o.reflect == null ? 0.9 : o.reflect, o.split == null ? 0.08 : o.split, o.bright == null ? 1 : o.bright, o.highlights == null ? 0.3 : o.highlights) },
    uTint: colour(stage, o.tint, '#dff3ee'),
    uRimColour: colour(stage, rim.colour, ['paper', '#ffffff', 0.6]),
    uBubble: { value: new Vector4(o.threshold == null ? 0.25 : o.threshold, o.soft == null ? 0.5 : o.soft, o.strength == null ? 0.9 : o.strength, 1.6) },
    uBodyColour: colour(stage, o.body, ['paper', 'accent', 0.25]),
  };
  return build(stage, {
    kind: 'glass', options: { ...o, base: o.base == null ? '#ffffff' : o.base }, head: HEAD, body: BODY, uniforms, owns: [shine.release],
    defines: { GLASS_LEVEL: LEVELS[level] }, roughness: 0.08, variation: 0, neverFlat: true,
    transparent: bubble, premultiplied: bubble, depthWrite: !bubble,
    meta: { glass: { level, behind: bubble ? null : o.behind } },
  });
}

export const GLASS_REASON = NOTHING_BEHIND;
