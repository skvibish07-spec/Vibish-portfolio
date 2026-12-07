// Shape samplers: turn a mesh, a word, a picture or a volume into a list of points.
// Used by the simulation (where particles are emitted), the morph (its shapes) and
// the dissolve (where the pool's flakes come from).
//
//   shapes.mesh(meshOrGeometry, count)                    points spread evenly over the surface, with normals
//   shapes.text('ALIVE', { count, width: 6 })             a word sampled from a canvas: it can form out of dust
//   shapes.image(imgOrCanvas, { count, width: 5 })        a picture as a grid of coloured points
//   shapes.cloud(count, { radius: 3 })                    scattered points (a ball, or a box with `box: [x, y, z]`)
// Every sampler returns { positions: Float32Array, count } and may add `normals` and `colours`.

import { Vector3, Color } from '../lib/three.module.min.js';
import { rng } from './shared.js';

/** Points spread evenly over a surface (by triangle area). A Mesh gives world-space points. */
export function mesh(source, count, options = {}) {
  const geometry = source.isMesh ? source.geometry : source;
  const pos = geometry.attributes.position, index = geometry.index;
  const tris = index ? index.count / 3 : pos.count / 3;
  const random = rng(options.seed || 3);
  const a = new Vector3(), b = new Vector3(), c = new Vector3(), ab = new Vector3(), ac = new Vector3();
  const at = (t, k, out) => out.fromBufferAttribute(pos, index ? index.getX(t * 3 + k) : t * 3 + k);
  const areas = new Float32Array(tris);
  let total = 0;
  for (let t = 0; t < tris; t++) {
    at(t, 0, a); at(t, 1, b); at(t, 2, c);
    total += ab.subVectors(b, a).cross(ac.subVectors(c, a)).length() * 0.5;
    areas[t] = total;
  }
  const positions = new Float32Array(count * 3), normals = new Float32Array(count * 3);
  if (source.isMesh && options.world !== false) source.updateWorldMatrix(true, false);
  const matrix = source.isMesh && options.world !== false ? source.matrixWorld : null;
  const p = new Vector3(), n = new Vector3();
  for (let i = 0; i < count; i++) {
    // Stratified pick along the running total, so the spread is even with few points too.
    const want = (i + random()) / count * total;
    let lo = 0, hi = tris - 1;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (areas[mid] < want) lo = mid + 1; else hi = mid; }
    at(lo, 0, a); at(lo, 1, b); at(lo, 2, c);
    let u = random(), v = random();
    if (u + v > 1) { u = 1 - u; v = 1 - v; }
    ab.subVectors(b, a); ac.subVectors(c, a);
    p.copy(a).addScaledVector(ab, u).addScaledVector(ac, v);
    n.crossVectors(ab, ac).normalize();
    if (matrix) { p.applyMatrix4(matrix); n.transformDirection(matrix); }
    positions[i * 3] = p.x; positions[i * 3 + 1] = p.y; positions[i * 3 + 2] = p.z;
    normals[i * 3] = n.x; normals[i * 3 + 1] = n.y; normals[i * 3 + 2] = n.z;
  }
  return { positions, normals, count };
}

/**
 * A word as points. options: count 12000, width 6 (room units; the height follows), depth 0.12,
 * font '700 200px system-ui, sans-serif', lineHeight 1.05, centre [0, 0, 0], seed.
 * Lines are split at "\n". The points cover the letters evenly, so the word reads when formed.
 */
export function text(string, options = {}) {
  const o = { count: 12000, width: 6, depth: 0.12, font: '700 200px system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif', lineHeight: 1.05, centre: [0, 0, 0], ...options };
  const random = rng(o.seed || 11);
  const lines = String(string).split('\n');
  const canvas = document.createElement('canvas');
  let g = canvas.getContext('2d', { willReadFrequently: true });
  g.font = o.font;
  const px = parseFloat((o.font.match(/(\d+(?:\.\d+)?)px/) || [0, 200])[1]);
  const widths = lines.map((l) => g.measureText(l).width);
  const w = Math.ceil(Math.max(...widths, 1)) + 8, h = Math.ceil(lines.length * px * o.lineHeight) + 8;
  // Work at about 900 px wide: enough to carry the letter shapes, small enough to read back at once.
  const scale = Math.min(1, 900 / w);
  canvas.width = Math.max(Math.ceil(w * scale), 2); canvas.height = Math.max(Math.ceil(h * scale), 2);
  g = canvas.getContext('2d', { willReadFrequently: true });
  g.scale(scale, scale);
  g.font = o.font;
  g.textBaseline = 'middle';
  g.textAlign = 'center';
  g.fillStyle = '#fff';
  lines.forEach((l, i) => g.fillText(l, w / 2, 4 + (i + 0.5) * px * o.lineHeight));
  const data = g.getImageData(0, 0, canvas.width, canvas.height).data;
  const inked = [];
  for (let y = 0; y < canvas.height; y++) for (let x = 0; x < canvas.width; x++) if (data[(y * canvas.width + x) * 4 + 3] > 110) inked.push(x, y);
  const total = inked.length / 2;
  const positions = new Float32Array(o.count * 3);
  const unit = o.width / canvas.width;
  for (let i = 0; i < o.count; i++) {
    const k = total ? Math.min(Math.floor((i + random()) / o.count * total), total - 1) : 0;
    const x = total ? inked[k * 2] + random() : canvas.width / 2, y = total ? inked[k * 2 + 1] + random() : canvas.height / 2;
    positions[i * 3] = o.centre[0] + (x - canvas.width / 2) * unit;
    positions[i * 3 + 1] = o.centre[1] - (y - canvas.height / 2) * unit;
    positions[i * 3 + 2] = o.centre[2] + (random() - 0.5) * o.depth;
  }
  return { positions, count: o.count, width: o.width, height: canvas.height * unit };
}

/**
 * A picture as a grid of coloured points. options: count 20000, width 5, depth 0.2 (brighter parts
 * come forward), centre, seed. The source is a loaded image, a canvas or ImageData.
 */
export function image(source, options = {}) {
  const o = { count: 20000, width: 5, depth: 0.2, centre: [0, 0, 0], ...options };
  const random = rng(o.seed || 17);
  const sw = source.naturalWidth || source.videoWidth || source.width, sh = source.naturalHeight || source.videoHeight || source.height;
  const aspect = sw / sh;
  const cols = Math.max(Math.round(Math.sqrt(o.count * aspect)), 2), rows = Math.max(Math.round(o.count / cols), 2);
  let data;
  if (source.data && source.width) data = source.data;
  else {
    const canvas = document.createElement('canvas');
    canvas.width = cols; canvas.height = rows;
    const g = canvas.getContext('2d', { willReadFrequently: true });
    g.drawImage(source, 0, 0, cols, rows);
    data = g.getImageData(0, 0, cols, rows).data;
  }
  const dw = source.data ? source.width : cols, dh = source.data ? source.height : rows;
  const positions = new Float32Array(o.count * 3), colours = new Float32Array(o.count * 3);
  const height = o.width / aspect, c = new Color();
  for (let i = 0; i < o.count; i++) {
    const cell = i % (cols * rows), cx = cell % cols, cy = Math.floor(cell / cols);
    const u = (cx + random()) / cols, v = (cy + random()) / rows;
    const k = (Math.min(Math.floor(v * dh), dh - 1) * dw + Math.min(Math.floor(u * dw), dw - 1)) * 4;
    c.setRGB(data[k] / 255, data[k + 1] / 255, data[k + 2] / 255, 'srgb');
    const light = 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
    positions[i * 3] = o.centre[0] + (u - 0.5) * o.width;
    positions[i * 3 + 1] = o.centre[1] - (v - 0.5) * height;
    positions[i * 3 + 2] = o.centre[2] + (Math.sqrt(light) - 0.5) * o.depth;
    colours[i * 3] = c.r; colours[i * 3 + 1] = c.g; colours[i * 3 + 2] = c.b;
  }
  return { positions, colours, count: o.count, width: o.width, height };
}

/** Scattered points: a ball of `radius`, or a box. options: radius 3, box, centre, seed. */
export function cloud(count, options = {}) {
  const o = { radius: 3, centre: [0, 0, 0], ...options };
  const random = rng(o.seed || 23);
  const positions = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    let x, y, z;
    if (o.box) { x = (random() - 0.5) * o.box[0]; y = (random() - 0.5) * o.box[1]; z = (random() - 0.5) * o.box[2]; }
    else {
      const r = o.radius * Math.cbrt(random()), t = random() * Math.PI * 2, c = random() * 2 - 1, s = Math.sqrt(1 - c * c);
      x = r * s * Math.cos(t); y = r * c; z = r * s * Math.sin(t);
    }
    positions[i * 3] = o.centre[0] + x; positions[i * 3 + 1] = o.centre[1] + y; positions[i * 3 + 2] = o.centre[2] + z;
  }
  return { positions, count };
}

/** Bring any shape to exactly `count` points (repeats with a small jitter, or skips evenly). */
export function resample(shape, count, seed = 29) {
  if (shape.count === count) return shape;
  const random = rng(seed);
  const positions = new Float32Array(count * 3);
  const colours = shape.colours ? new Float32Array(count * 3) : null;
  const normals = shape.normals ? new Float32Array(count * 3) : null;
  for (let i = 0; i < count; i++) {
    const k = shape.count > count ? Math.floor((i + random()) / count * shape.count) : i % shape.count;
    const again = i >= shape.count ? 0.012 : 0;
    for (let j = 0; j < 3; j++) {
      positions[i * 3 + j] = shape.positions[k * 3 + j] + (random() - 0.5) * again;
      if (colours) colours[i * 3 + j] = shape.colours[k * 3 + j];
      if (normals) normals[i * 3 + j] = shape.normals[k * 3 + j];
    }
  }
  return { ...shape, positions, colours: colours || undefined, normals: normals || undefined, count };
}

/** Anything a module accepts as a shape: a sampler result, a Mesh, a geometry or a flat array of xyz. */
export function toShape(source, count, options) {
  if (!source) throw new Error('Stage particles: a shape is missing.');
  if (source.positions) return count ? resample(source, count) : source;
  if (source.isMesh || source.isBufferGeometry) return mesh(source, count, options);
  if (source.length != null) { const n = Math.floor(source.length / 3); const s = { positions: Float32Array.from(source), count: n }; return count ? resample(s, count) : s; }
  throw new Error('Stage particles: a shape is a sampler result, a Mesh, a geometry or an array of xyz.');
}

export const shapes = { mesh, text, image, cloud, resample, toShape };
