// Shared parts of the particles module.

import { CustomBlending, OneFactor, OneMinusSrcAlphaFactor, AddEquation } from '../lib/three.module.min.js';
import { resolve, colour } from '../materials/shared.js';

export { resolve, colour };

/** Premultiplied blend: the shader writes rgb x alpha and alpha x solid (solid 0 = additive light, 1 = an opaque speck). */
export const PREMULTIPLIED = {
  transparent: true, depthWrite: false, blending: CustomBlending, blendEquation: AddEquation,
  blendSrc: OneFactor, blendDst: OneMinusSrcAlphaFactor, blendSrcAlpha: OneFactor, blendDstAlpha: OneMinusSrcAlphaFactor,
};

/** A small repeatable random stream. */
export function rng(seed = 1) {
  let s = (seed * 2654435761) >>> 0 || 1;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---- everything made for a stage, so stage.dispose() can free it ------------------

const made = new WeakMap();

export function register(stage, item) {
  let set = made.get(stage);
  if (!set) { set = new Set(); made.set(stage, set); }
  set.add(item);
  return item;
}
export function unregister(stage, item) { const set = made.get(stage); if (set) set.delete(item); }
export function disposeAll(stage) {
  const set = made.get(stage);
  if (!set) return;
  for (const item of [...set]) item.dispose();
  made.delete(stage);
}

/**
 * Particles move with time, so the room they are drawn in must be redrawn every
 * frame even if it has no update() of its own. The first time the object is
 * drawn it marks its room as ambient (unless the room was made with `ambient: false`).
 */
export function keepDrawing(stage, object) {
  let found = false;
  object.onBeforeRender = (renderer, scene) => {
    if (found) return;
    found = true;
    for (const room of stage.chapters.rooms.values()) {
      if (room.scene === scene && room.options.ambient !== false) room.ambient = true;
    }
  };
  return object;
}

/** Count for this device: the phone tier draws fewer points, never none. */
export function countFor(stage, count, phoneShare = 0.4) {
  return Math.max(1, Math.round(stage.quality.tier <= 1 ? count * phoneShare : count));
}
