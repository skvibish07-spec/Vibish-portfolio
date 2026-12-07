// DOM-bound planes. The real element stays in the page and holds the space;
// a shader plane is drawn exactly on top of it through a camera in which one
// world unit is one CSS pixel. Rectangles are measured once in page
// coordinates, re-measured on resize and after fonts load, and placed every
// frame from the same smoothed scroll value the page uses.

import {
  Scene, PerspectiveCamera, PlaneGeometry, Mesh, ShaderMaterial, Texture, CanvasTexture, VideoTexture,
  SRGBColorSpace, Vector2, MathUtils,
} from '../lib/three.module.min.js';
import { CHUNK } from '../render/chunks.js';
import { clamp } from './clock.js';

/** Cover-fit scale pair (each 1 or more) for a plane of pw x ph showing media of iw x ih. */
export function coverScale(pw, ph, iw, ih, out = new Vector2()) {
  if (!pw || !ph || !iw || !ih) return out.set(1, 1);
  const plane = pw / ph, media = iw / ih;
  return plane > media ? out.set(1, plane / media) : out.set(media / plane, 1);
}

/** Set a perspective camera so one world unit is one CSS pixel at z = 0. */
export function pixelCamera(camera, width, height, distance = 1000) {
  camera.fov = MathUtils.radToDeg(2 * Math.atan(height / 2 / distance));
  camera.aspect = width / height;
  camera.near = distance / 100;
  camera.far = distance * 3;
  camera.position.set(0, 0, distance);
  camera.updateProjectionMatrix();
  return camera;
}

export const MIRROR_VERTEX = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

const DEFAULT_FRAGMENT = CHUNK.frag + CHUNK.cover + CHUNK.untone + /* glsl */ `
uniform sampler2D uMap;
uniform vec2 uSize;
uniform vec2 uCover;
uniform vec2 uOffset;
uniform float uRadius;
uniform float uOpacity;
varying vec2 vUv;
void main() {
  vec4 tex = texture(uMap, coverUv(vUv, uCover, uOffset));
  float alpha = tex.a * boxMask(vUv, uSize, uRadius) * uOpacity;
  gl_FragColor = vec4(stageUntone(tex.rgb), alpha);
  gBloom = vec4(0.0, 0.0, 0.0, alpha);
}`;

/**
 * A plane material with the per-plane uniforms every mirrored element gets:
 * uMap, uSize (px), uCover, uOffset, uRadius (px), uOpacity, uInView (0 entering at the bottom, 1 gone at the top).
 * Pass your own fragment to treat the picture; keep the same uniform names.
 */
export function mirrorMaterial(options = {}) {
  return new ShaderMaterial({
    vertexShader: options.vertex || MIRROR_VERTEX,
    fragmentShader: options.fragment || DEFAULT_FRAGMENT,
    uniforms: { ...(options.uniforms || {}) },
    transparent: true,
    depthTest: false,
    depthWrite: false,
  });
}

export class Mirror {
  constructor(stage) {
    this.stage = stage;
    this.scene = new Scene();
    this.camera = new PerspectiveCamera();
    this.items = [];
    this.width = 1;
    this.height = 1;
    this.margin = 500;          // planes further than this outside the window are parked
    this.visible = 0;
    this.ambient = 0;           // planes on screen that change with time (video, drifting layers): set by modules, read by the stage
    this.released = false;
    this._geometries = new Map();
  }

  _geometry(segments) {
    let g = this._geometries.get(segments);
    if (!g) { g = new PlaneGeometry(1, 1, segments, segments); this._geometries.set(segments, g); }
    return g;
  }

  /**
   * Bind an element to a plane.
   * material: a ShaderMaterial, a function (item) => material, or nothing for the plain cover-fit picture.
   * options: live (measure every frame, for slots moved by transforms), fixed (element does not scroll),
   * segments (32; halved on tier 1), source (media element when it is not `element` itself),
   * hide (true: make the real media transparent once the plane is ready), order (draw order).
   * Use one material per element: the per-plane uniforms live on it.
   */
  add(element, material, options = {}) {
    const stage = this.stage;
    const media = options.source || (/^(IMG|CANVAS|VIDEO)$/.test(element.tagName) ? element : element.querySelector('img, canvas, video'));
    const item = {
      el: element, media, options, mesh: null, material: null, uniforms: null, texture: null,
      rect: { left: 0, top: 0, width: 0, height: 0 }, radius: 0,
      fixed: options.fixed != null ? !!options.fixed : stage.scroll ? stage.scroll.mode !== 'page' : false,
      live: !!options.live, ready: false, mediaSize: new Vector2(1, 1), inView: 0,
      refresh: () => { if (item.texture) item.texture.needsUpdate = true; stage.invalidate(); },
      remove: () => this.remove(item),
    };
    const mat = typeof material === 'function' ? material(item) : material || mirrorMaterial();
    stage.signals.bind(mat);
    const u = mat.uniforms;
    const ensure = (name, value) => { if (!u[name]) u[name] = { value }; };
    ensure('uMap', null); ensure('uSize', new Vector2(1, 1)); ensure('uCover', new Vector2(1, 1));
    ensure('uOffset', new Vector2(0, 0)); ensure('uRadius', 0); ensure('uOpacity', 1); ensure('uInView', 0);
    item.material = mat;
    item.uniforms = u;

    const base = options.segments || 32;
    const segments = stage.quality.tier <= 1 ? Math.max(1, base >> 1) : base;
    item.mesh = new Mesh(this._geometry(segments), mat);
    item.mesh.frustumCulled = false;
    item.mesh.visible = false;
    item.mesh.renderOrder = options.order || 0;
    this.scene.add(item.mesh);
    this.items.push(item);

    if (media && options.texture !== false) this._load(item);
    else item.ready = true;
    this.measureItem(item);
    return item;
  }

  _load(item) {
    const m = item.media;
    const done = (texture, w, h) => {
      if (this.released || !this.items.includes(item)) { texture.dispose(); return; }
      texture.colorSpace = SRGBColorSpace;
      item.texture = texture;
      item.uniforms.uMap.value = texture;
      item.mediaSize.set(w, h);
      item.ready = true;
      if (item.options.hide !== false) m.classList.add('stage-mirrored');
      this.measureItem(item);
      this.stage.invalidate();
    };
    if (m.tagName === 'CANVAS') {
      done(new CanvasTexture(m), m.width, m.height);
    } else if (m.tagName === 'VIDEO') {
      const ready = () => done(new VideoTexture(m), m.videoWidth || 16, m.videoHeight || 9);
      if (m.readyState >= 2) ready(); else m.addEventListener('loadeddata', ready, { once: true });
    } else {
      const ready = () => {
        const finish = () => { const t = new Texture(m); t.needsUpdate = true; done(t, m.naturalWidth, m.naturalHeight); };
        if (m.decode) m.decode().then(finish, finish); else finish();
      };
      if (m.complete && m.naturalWidth) ready(); else m.addEventListener('load', ready, { once: true });
    }
  }

  remove(item) {
    const i = this.items.indexOf(item);
    if (i < 0) return;
    this.items.splice(i, 1);
    this.scene.remove(item.mesh);
    if (item.media) item.media.classList.remove('stage-mirrored');
    if (item.texture) item.texture.dispose();
    item.material.dispose();
  }

  measureItem(item) {
    const r = item.el.getBoundingClientRect();
    const fixed = item.fixed;
    item.rect.left = r.left + (fixed ? 0 : window.scrollX);
    item.rect.top = r.top + (fixed ? 0 : window.scrollY);
    item.rect.width = r.width;
    item.rect.height = r.height;
    if (!item.live || !item._styled) {
      item.radius = parseFloat(getComputedStyle(item.el).borderTopLeftRadius) || 0;
      item._styled = true;
    }
    const u = item.uniforms;
    u.uSize.value.set(r.width, r.height);
    u.uRadius.value = item.radius;
    coverScale(r.width, r.height, item.mediaSize.x, item.mediaSize.y, u.uCover.value);
  }

  /** Measure every slot. Called on load, on debounced resize and after fonts load. */
  measure() { for (const item of this.items) this.measureItem(item); }

  resize(width, height) {
    this.width = width;
    this.height = height;
    pixelCamera(this.camera, width, height);
  }

  /** Place every plane for this frame. scrollY is the smoothed scroll the page itself is at. */
  update(scrollY) {
    const W = this.width, H = this.height, margin = this.margin;
    let visible = 0;
    for (const item of this.items) {
      if (item.live) this.measureItem(item);
      const r = item.rect;
      const top = item.fixed ? r.top : r.top - scrollY;
      const left = r.left;
      const show = item.ready && !this.released && r.width > 0 && r.height > 0 && top < H + margin && top + r.height > -margin;
      item.mesh.visible = show;
      if (!show) continue;
      item.mesh.position.set(left + r.width / 2 - W / 2, -(top + r.height / 2 - H / 2), 0);
      item.mesh.scale.set(r.width, r.height, 1);
      item.inView = clamp((H - top) / (H + r.height));
      item.uniforms.uInView.value = item.inView;
      if (top < H && top + r.height > 0) visible++;
    }
    this.visible = visible;
    return visible;
  }

  /**
   * Upload textures and compile every plane's program now, so the first
   * appearance does not hitch. `target` is any two-output target to draw one throwaway frame into.
   */
  warm(renderer, target) {
    if (!this.items.length) return;
    for (const item of this.items) if (item.texture && renderer.initTexture) renderer.initTexture(item.texture);
    if (!target) return;
    const shown = this.items.map((item) => item.mesh.visible);
    for (const item of this.items) item.mesh.visible = true;
    renderer.setRenderTarget(target);
    renderer.render(this.scene, this.camera);
    this.items.forEach((item, i) => { item.mesh.visible = shown[i]; });
  }

  /** Hand the page back to the real elements (static fallback). */
  release() {
    this.released = true;
    for (const item of this.items) {
      item.mesh.visible = false;
      if (item.media) item.media.classList.remove('stage-mirrored');
    }
  }

  dispose() {
    for (const item of this.items.slice()) this.remove(item);
    for (const g of this._geometries.values()) g.dispose();
    this._geometries.clear();
  }
}
