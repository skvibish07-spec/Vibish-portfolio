// Text to texture: real DOM text painted to a canvas, so the words can sit
// inside the WebGL scene (on a surface, behind glass, bent by a join) while
// the DOM copy stays in the page for selection, search and screen readers.
//
//   const words = text.toTexture(stage?, element, { hide: true });   words.texture, words.canvas
//   const s = text.surface(stage?, element, { camera });             a mesh fixed to the camera, exactly over the element
//
// Every word is drawn where the browser laid it out (Range rectangles), in its
// own computed font, weight, style, letter spacing, case and colour. It is
// painted after the fonts are ready and again after every resize.

import {
  CanvasTexture, SRGBColorSpace, NoColorSpace, LinearFilter, LinearMipmapLinearFilter, ClampToEdgeWrapping,
  Mesh, PlaneGeometry, ShaderMaterial, MathUtils,
} from '../lib/three.module.min.js';
import { CHUNK } from '../render/chunks.js';
import { fontsReady } from './split.js';

function lastStage(a) {
  if (a && a.signals && a.chapters) return a;
  const st = typeof window !== 'undefined' && window.__stage ? window.__stage.stage : null;
  if (!st) throw new Error('Stage text: make the Stage first, or pass it as the first argument.');
  return st;
}
function unpack(a, b, c) { return a && a.signals && a.chapters ? [a, b, c || {}] : [lastStage(), a, b || {}]; }

let styled = false;
function style() {
  if (styled) return;
  styled = true;
  const s = document.createElement('style');
  s.id = 'stage-text-painted-style';
  // The fill goes transparent, the colour stays: the words can still be selected, found and read.
  s.textContent = 'html.stage-on .stage-text-painted{-webkit-text-fill-color:transparent}';
  document.head.appendChild(s);
}

const cased = (text, transform) => (transform === 'uppercase' ? text.toUpperCase() : transform === 'lowercase' ? text.toLowerCase()
  : transform === 'capitalize' ? text.replace(/(^|\s)(\S)/g, (m, a, b) => a + b.toUpperCase()) : text);

/**
 * Read a texel of a transparent text texture (see toTexture): returns display-linear colour and coverage.
 * Use it in your own material: `vec4 t = stageText(uMap, uv);`
 */
export const TEXT_GLSL = /* glsl */ `
#ifndef STAGE_TEXT
#define STAGE_TEXT
vec4 stageText(sampler2D map, vec2 uv) {
  vec4 t = texture(map, uv);
  vec3 s = t.rgb / max(t.a, 1e-4);
  vec3 lin = mix(s / 12.92, pow((s + 0.055) / 1.055, vec3(2.4)), step(0.04045, s));
  return vec4(lin, t.a);
}
#endif
`;

/**
 * text.toTexture(stage?, element, options)
 *   hide        false   make the DOM copy's fill transparent (it stays selectable); undone if the stage goes static
 *   scale       2       canvas pixels per CSS pixel (never more than `maxSize` across)
 *   maxSize     2048
 *   pad         0       CSS pixels of empty margin round the text (room for blur or distortion)
 *   colour      null    one colour for everything (default: each run's own computed colour)
 *   background  null    a palette word or CSS colour to paint behind the words. With one, the texture is an
 *                       ordinary opaque sRGB picture (use it as any material's `map`). Without, it is
 *                       transparent with premultiplied colour: read it with TEXT_GLSL's stageText().
 * Returns { texture, canvas, width, height (CSS px, with pad), pad, update(), dispose(), ready }.
 */
export function toTexture(a, b, c) {
  const [stage, target, o] = unpack(a, b, c);
  const el = typeof target === 'string' ? document.querySelector(target) : target;
  if (!el) throw new Error(`Stage text: no element for "${target}"`);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 2;
  const g = canvas.getContext('2d');
  const texture = new CanvasTexture(canvas);
  const opaque = o.background != null;
  texture.colorSpace = opaque ? SRGBColorSpace : NoColorSpace;
  texture.premultiplyAlpha = !opaque;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.magFilter = LinearFilter;
  texture.generateMipmaps = true;
  texture.wrapS = texture.wrapT = ClampToEdgeWrapping;
  const pad = o.pad || 0;
  const range = document.createRange();
  const out = { el, canvas, texture, width: 1, height: 1, pad, painted: false, ready: null };

  function paint() {
    const rect = el.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return out;
    const w = rect.width + pad * 2, h = rect.height + pad * 2;
    const scale = Math.min(o.scale || 2, (o.maxSize || 2048) / Math.max(w, h));
    canvas.width = Math.max(Math.ceil(w * scale), 2);
    canvas.height = Math.max(Math.ceil(h * scale), 2);
    out.width = w; out.height = h;
    g.setTransform(scale, 0, 0, scale, 0, 0);
    g.clearRect(0, 0, w, h);
    if (opaque) {
      const pal = stage.signals.palette;
      g.fillStyle = pal[o.background] || o.background;
      g.fillRect(0, 0, w, h);
    }
    g.textBaseline = 'alphabetic';
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const styles = new Map();
    let node;
    while ((node = walker.nextNode())) {
      const parent = node.parentElement;
      if (!parent || !node.nodeValue.trim() || parent.closest('.st-sr, [data-text-skip]')) continue;
      let cs = styles.get(parent);
      if (!cs) { cs = getComputedStyle(parent); styles.set(parent, cs); }
      if (cs.visibility === 'hidden' || cs.display === 'none') continue;
      g.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
      if ('letterSpacing' in g) g.letterSpacing = cs.letterSpacing === 'normal' ? '0px' : cs.letterSpacing;
      if ('fontKerning' in g) g.fontKerning = cs.fontKerning || 'auto';
      g.fillStyle = o.colour || cs.color;
      const value = node.nodeValue;
      const word = /\S+/g;
      let m;
      while ((m = word.exec(value))) {
        const draw = (from, to) => {
          range.setStart(node, from); range.setEnd(node, to);
          const rects = range.getClientRects();
          if (!rects.length) return false;
          if (rects.length > 1 && to - from > 1) return false;          // broken across lines: draw it letter by letter
          const r = rects[0];
          const str = cased(value.slice(from, to), cs.textTransform);
          const metrics = g.measureText(str);
          const up = metrics.fontBoundingBoxAscent || metrics.actualBoundingBoxAscent, down = metrics.fontBoundingBoxDescent || metrics.actualBoundingBoxDescent;
          const base = r.top - rect.top + pad + (up + down > 0 ? r.height * up / (up + down) : r.height * 0.8);
          g.fillText(str, r.left - rect.left + pad, base);
          return true;
        };
        if (!draw(m.index, m.index + m[0].length)) for (let i = 0; i < m[0].length; i++) draw(m.index + i, m.index + i + 1);
      }
    }
    texture.needsUpdate = true;
    out.painted = true;
    if (o.hide) { style(); el.classList.add('stage-text-painted'); }
    stage.invalidate(2);
    return out;
  }

  out.update = paint;
  out.ready = fontsReady().then(() => { if (!out.disposed) paint(); return out; });
  const offResize = stage.on('resize', () => { if (out.painted) paint(); });
  const offFail = stage.on('fail', () => el.classList.remove('stage-text-painted'));
  out.dispose = () => {
    out.disposed = true;
    offResize(); offFail();
    el.classList.remove('stage-text-painted');
    texture.dispose();
  };
  stage.wait(out.ready);
  return out;
}

const SURFACE_VERTEX = /* glsl */ `
varying vec2 vUv;
void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;

const SURFACE_FRAGMENT = CHUNK.frag + CHUNK.untone + TEXT_GLSL + /* glsl */ `
uniform sampler2D uMap;
uniform float uOpacity;
varying vec2 vUv;
void main() {
  vec4 t = stageText(uMap, vUv);
  float a = t.a * uOpacity;
  gl_FragColor = vec4(stageUntone(t.rgb), a);
  gBloom = vec4(0.0, 0.0, 0.0, a);
}`;

/**
 * text.surface(stage?, element, { camera, distance: 5, material, hide: true, live, pad, scale, colour })
 * The element's text as a mesh inside a room, fixed to that room's camera and sized so it lies exactly
 * over the DOM text while the page scrolls. Add nothing else: it parents itself to the camera.
 * Put glass in front of it, or pass your own `material` (it receives the texture as uniforms.uMap).
 * Returns { mesh, source, update(), dispose() }.
 */
export function surface(a, b, c) {
  const [stage, target, o] = unpack(a, b, c);
  if (!o.camera) throw new Error('Stage text: text.surface needs the room\'s camera ({ camera }).');
  const el = typeof target === 'string' ? document.querySelector(target) : target;
  const source = toTexture(stage, el, { hide: o.hide !== false, pad: o.pad || 0, scale: o.scale, colour: o.colour, maxSize: o.maxSize });
  const material = o.material || stage.signals.bind(new ShaderMaterial({
    vertexShader: SURFACE_VERTEX, fragmentShader: SURFACE_FRAGMENT, transparent: true, depthTest: false, depthWrite: false,
  }), { uMap: source.texture, uOpacity: 1 });
  if (o.material && material.uniforms && material.uniforms.uMap) material.uniforms.uMap.value = source.texture;
  const mesh = new Mesh(new PlaneGeometry(1, 1), material);
  mesh.frustumCulled = false;
  mesh.renderOrder = o.order == null ? 10 : o.order;
  mesh.visible = false;
  o.camera.add(mesh);
  const distance = o.distance || 5;
  const live = !!o.live || stage.scroll.mode !== 'page' || !!el.closest('[data-pin]');
  const box = { left: 0, top: 0, width: 0, height: 0 };
  const measure = () => {
    const r = el.getBoundingClientRect();
    box.left = r.left; box.top = r.top + (live ? 0 : window.scrollY); box.width = r.width; box.height = r.height;
  };
  const place = () => {
    if (!source.painted || stage.isStatic) { mesh.visible = false; return; }
    if (live) measure();
    const W = stage.size.width, H = stage.size.height, pad = source.pad;
    const y = stage.scroll.dom != null ? stage.scroll.dom : stage.scroll.y;
    const top = live ? box.top : box.top - y;
    // One CSS pixel in world units, at this distance in front of the camera.
    const k = 2 * distance * Math.tan(MathUtils.degToRad(o.camera.fov) / 2) / H;
    mesh.position.set((box.left + box.width / 2 - W / 2) * k, -(top + box.height / 2 - H / 2) * k, -distance);
    mesh.scale.set((box.width + pad * 2) * k, (box.height + pad * 2) * k, 1);
    mesh.visible = top < H + 200 && top + box.height > -200;
  };
  source.ready.then(() => { measure(); place(); });
  const offFrame = stage.onFrame(place, { order: 50 });
  const offResize = stage.on('resize', () => { measure(); place(); });
  return {
    mesh, source, material,
    update() { source.update(); measure(); place(); },
    dispose() {
      offFrame(); offResize();
      o.camera.remove(mesh);
      mesh.geometry.dispose();
      if (!o.material) material.dispose();
      source.dispose();
    },
  };
}
