// The noise kit. Nothing is downloaded:
//   blue   128 px blue-noise tile (made offline by tools/make-blue-noise.mjs and embedded),
//          four channels, each the same tile at a different offset
//   grain  256 px film-grain tile, drawn at start from a seeded generator
//   tile   256 px tiling noise baked once on the GPU:
//          r = smooth gradient noise, g = fbm, b = white, a = cell edges (cracks)

import {
  DataTexture, RGBAFormat, UnsignedByteType, NearestFilter, LinearFilter, LinearMipmapLinearFilter, RepeatWrapping,
  WebGLRenderTarget, ShaderMaterial, Mesh, BufferGeometry, Float32BufferAttribute, Camera, NoColorSpace,
} from '../lib/three.module.min.js';
import { BLUE_SIZE, BLUE_B64 } from './blue-noise-data.js';
import { CHUNK } from './chunks.js';

export { BLUE_SIZE };
export const GRAIN_SIZE = 256;
export const TILE_SIZE = 256;

function decode(b64) {
  const text = atob(b64);
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i);
  return out;
}

function blueTexture() {
  const one = decode(BLUE_B64);
  const n = BLUE_SIZE;
  const data = new Uint8Array(n * n * 4);
  // Offsets chosen far apart so the four channels are not correlated at short range.
  const shifts = [[0, 0], [47, 83], [101, 29], [67, 113]];
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const o = (y * n + x) * 4;
      for (let c = 0; c < 4; c++) {
        data[o + c] = one[((y + shifts[c][1]) % n) * n + ((x + shifts[c][0]) % n)];
      }
    }
  }
  const t = new DataTexture(data, n, n, RGBAFormat, UnsignedByteType);
  t.wrapS = t.wrapT = RepeatWrapping;
  t.minFilter = t.magFilter = NearestFilter;
  t.colorSpace = NoColorSpace;
  t.needsUpdate = true;
  return t;
}

function grainTexture() {
  const n = GRAIN_SIZE;
  const data = new Uint8Array(n * n * 4);
  let s = 0x2545f491;
  const rnd = () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
  for (let i = 0; i < n * n; i++) {
    const o = i * 4;
    // r: bell-shaped grain (three samples), g and b: flat, a: bell-shaped again for a second layer.
    data[o] = Math.round(((rnd() + rnd() + rnd()) / 3) * 255);
    data[o + 1] = Math.floor(rnd() * 256);
    data[o + 2] = Math.floor(rnd() * 256);
    data[o + 3] = Math.round(((rnd() + rnd() + rnd()) / 3) * 255);
  }
  const t = new DataTexture(data, n, n, RGBAFormat, UnsignedByteType);
  t.wrapS = t.wrapT = RepeatWrapping;
  t.minFilter = t.magFilter = NearestFilter;
  t.colorSpace = NoColorSpace;
  t.needsUpdate = true;
  return t;
}

const TILE_FRAGMENT = CHUNK.noise + /* glsl */ `
varying vec2 vUv;
// Distance to the nearest cell edge of a repeating cell pattern.
float cellEdge(vec2 p, float period) {
  vec2 i = floor(p), f = fract(p);
  float d1 = 9.0, d2 = 9.0;
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      vec2 g = vec2(float(x), float(y));
      vec2 cell = mod(i + g, period);
      vec2 o = hash22(cell + 31.0) * 0.8 + 0.1;
      float d = length(g + o - f);
      if (d < d1) { d2 = d1; d1 = d; } else if (d < d2) { d2 = d; }
    }
  }
  return d2 - d1;
}
void main() {
  float smoothN = gnoise(vUv * 6.0, 6.0) * 0.7 + 0.5;
  float sum = 0.0, amp = 0.5, freq = 4.0;
  for (int i = 0; i < 5; i++) { sum += amp * gnoise(vUv * freq + float(i) * 3.0, freq); freq *= 2.0; amp *= 0.5; }
  float fbmN = sum * 0.75 + 0.5;
  float white = hash12(vUv * ${TILE_SIZE}.0 + 7.0);
  float cells = clamp(cellEdge(vUv * 7.0, 7.0) * 1.6, 0.0, 1.0);
  gl_FragColor = vec4(clamp(smoothN, 0.0, 1.0), clamp(fbmN, 0.0, 1.0), white, cells);
}`;

function tileTexture(renderer) {
  const target = new WebGLRenderTarget(TILE_SIZE, TILE_SIZE, {
    type: UnsignedByteType, format: RGBAFormat, depthBuffer: false, stencilBuffer: false,
    generateMipmaps: true, minFilter: LinearMipmapLinearFilter, magFilter: LinearFilter,
    wrapS: RepeatWrapping, wrapT: RepeatWrapping, colorSpace: NoColorSpace,
  });
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
  const material = new ShaderMaterial({ vertexShader: CHUNK.screenVert, fragmentShader: TILE_FRAGMENT, depthTest: false, depthWrite: false });
  const mesh = new Mesh(geometry, material);
  mesh.frustumCulled = false;
  const before = renderer.getRenderTarget();
  renderer.setRenderTarget(target);
  renderer.render(mesh, new Camera());
  renderer.setRenderTarget(before);
  geometry.dispose();
  material.dispose();
  return target;
}

/** Build the kit. Returns { blue, grain, tile, dispose }, all textures. */
export function createNoise(renderer) {
  const blue = blueTexture();
  const grain = grainTexture();
  const tileTarget = tileTexture(renderer);
  return {
    blue, grain, tile: tileTarget.texture,
    dispose() { blue.dispose(); grain.dispose(); tileTarget.dispose(); },
  };
}
