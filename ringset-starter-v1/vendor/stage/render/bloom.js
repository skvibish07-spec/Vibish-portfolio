// Selective bloom. The source is the bloom-weight output of the frame, never
// a brightness threshold: only what a material chose to write there glows.
// A pyramid of shrinking targets is filled on the way down and summed with a
// tent filter on the way up, with a touch of dither at each level so dark
// gradients do not band.

import {
  WebGLRenderTarget, ShaderMaterial, Mesh, BufferGeometry, Float32BufferAttribute, Camera, Vector2,
  HalfFloatType, UnsignedByteType, RGBAFormat, LinearFilter, ClampToEdgeWrapping, NoColorSpace,
} from '../lib/three.module.min.js';
import { CHUNK } from './chunks.js';

const DOWN = /* glsl */ `
uniform sampler2D tMap;
uniform vec2 uTexel;
uniform float uFirst;
varying vec2 vUv;
void main() {
  // Centre plus four diagonal bilinear taps: every source texel is weighed once.
  vec3 c = texture(tMap, vUv).rgb * 0.5;
  c += texture(tMap, vUv + uTexel * vec2(-1.0, -1.0)).rgb * 0.125;
  c += texture(tMap, vUv + uTexel * vec2( 1.0, -1.0)).rgb * 0.125;
  c += texture(tMap, vUv + uTexel * vec2(-1.0,  1.0)).rgb * 0.125;
  c += texture(tMap, vUv + uTexel * vec2( 1.0,  1.0)).rgb * 0.125;
  // The first level also cleans the source: nothing negative, no runaway sparks.
  if (uFirst > 0.5) c = min(max(c, 0.0), 24.0);
  gl_FragColor = vec4(c, 1.0);
}`;

const UP = CHUNK.noise + /* glsl */ `
uniform sampler2D tMap;    // the smaller level below
uniform sampler2D tAdd;    // this level from the way down
uniform vec2 uTexel;
uniform float uSpread;
varying vec2 vUv;
void main() {
  vec2 d = uTexel * uSpread;
  // Tent filter: weights 1 2 1 / 2 4 2 / 1 2 1 over 16.
  vec3 c = texture(tMap, vUv).rgb * 4.0;
  c += (texture(tMap, vUv + vec2(d.x, 0.0)).rgb + texture(tMap, vUv - vec2(d.x, 0.0)).rgb
      + texture(tMap, vUv + vec2(0.0, d.y)).rgb + texture(tMap, vUv - vec2(0.0, d.y)).rgb) * 2.0;
  c += texture(tMap, vUv + d).rgb + texture(tMap, vUv - d).rgb
     + texture(tMap, vUv + vec2(d.x, -d.y)).rgb + texture(tMap, vUv + vec2(-d.x, d.y)).rgb;
  c = c / 16.0 + texture(tAdd, vUv).rgb;
  // Triangular dither, 1/255, from two hashes.
  c += (hash12(gl_FragCoord.xy) + hash12(gl_FragCoord.xy + 173.0) - 1.0) / 255.0 * step(1e-5, max(c.r, max(c.g, c.b)));
  gl_FragColor = vec4(max(c, 0.0), 1.0);
}`;

export class Bloom {
  /** options: levels 5 (3 on the phone tier), hdr true. */
  constructor(renderer, options = {}) {
    this.renderer = renderer;
    this.levels = options.levels || 5;
    this.hdr = options.hdr !== false;
    this.down = [];
    this.up = [];
    this.width = 0;
    this.height = 0;
    this.texture = null;
    this.passes = 0;
    this._camera = new Camera();
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
    this._geometry = geometry;
    const base = { vertexShader: CHUNK.screenVert, depthTest: false, depthWrite: false };
    this._downMat = new ShaderMaterial({ ...base, fragmentShader: DOWN, uniforms: { tMap: { value: null }, uTexel: { value: new Vector2() }, uFirst: { value: 0 } } });
    this._upMat = new ShaderMaterial({ ...base, fragmentShader: UP, uniforms: { tMap: { value: null }, tAdd: { value: null }, uTexel: { value: new Vector2() }, uSpread: { value: 1 } } });
    this._mesh = new Mesh(geometry, this._downMat);
    this._mesh.frustumCulled = false;
  }

  _target(w, h) {
    return new WebGLRenderTarget(w, h, {
      type: this.hdr ? HalfFloatType : UnsignedByteType, format: RGBAFormat, minFilter: LinearFilter, magFilter: LinearFilter,
      wrapS: ClampToEdgeWrapping, wrapT: ClampToEdgeWrapping, depthBuffer: false, stencilBuffer: false, colorSpace: NoColorSpace,
    });
  }

  /**
   * width, height: the frame size in device pixels. levels and the starting
   * divisor shrink on the phone tier and when blur-class passes are reduced:
   * smaller buffers and fewer of them, never no glow.
   */
  resize(width, height, levels = this.levels, divisor = 2) {
    if (width === this.width && height === this.height && levels === this.down.length && divisor === this.divisor) return;
    this._free();
    this.width = width; this.height = height; this.divisor = divisor;
    let w = Math.max(Math.round(width / divisor), 2), h = Math.max(Math.round(height / divisor), 2);
    for (let i = 0; i < levels; i++) {
      this.down.push(this._target(w, h));
      if (i < levels - 1) this.up.push(this._target(w, h));
      w = Math.max(w >> 1, 2); h = Math.max(h >> 1, 2);
    }
  }

  _draw(material, target) {
    this._mesh.material = material;
    this.renderer.setRenderTarget(target);
    this.renderer.render(this._mesh, this._camera);
    this.passes++;
  }

  /** source: the bloom-weight texture of the frame. Returns the glow texture to add before tone mapping. */
  render(source, sourceWidth, sourceHeight) {
    const down = this.down, up = this.up, n = down.length;
    if (!n) return null;
    this.passes = 0;
    const d = this._downMat.uniforms, u = this._upMat.uniforms;
    let src = source, sw = sourceWidth, sh = sourceHeight;
    for (let i = 0; i < n; i++) {
      d.tMap.value = src;
      // Sample offsets are in source texels; a first level that shrinks by 4 needs wider taps.
      const reach = i === 0 ? this.divisor / 2 : 1;
      d.uTexel.value.set(reach / sw, reach / sh);
      d.uFirst.value = i === 0 ? 1 : 0;
      this._draw(this._downMat, down[i]);
      src = down[i].texture; sw = down[i].width; sh = down[i].height;
    }
    let low = down[n - 1];
    for (let i = n - 2; i >= 0; i--) {
      u.tMap.value = low.texture;
      u.tAdd.value = down[i].texture;
      u.uTexel.value.set(1 / low.width, 1 / low.height);
      this._draw(this._upMat, up[i]);
      low = up[i];
    }
    this.texture = low.texture;
    return this.texture;
  }

  _free() {
    for (const t of this.down) t.dispose();
    for (const t of this.up) t.dispose();
    this.down.length = 0;
    this.up.length = 0;
  }

  dispose() {
    this._free();
    this._geometry.dispose();
    this._downMat.dispose();
    this._upMat.dispose();
  }
}
