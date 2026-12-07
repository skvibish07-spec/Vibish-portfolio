// Sitepeel Stage pictures: every photograph and film belongs to the site's world.
// Exported from stage.js as `pictures`. See the "Pictures" section of STAGE-API.md.
//
// No picture is shown raw: each one gets depth (depth card, layer set, relief,
// point portrait), the site's one shared treatment (lens), or becomes the
// page's light. Every piece is a DOM-bound plane over the real element, so the
// page is a normal document without WebGL.

import { plane, Picture, datasetOptions } from './plane.js';
import { lens, LENS_MODES } from './lens.js';
import { REVEALS } from './reveals.js';
import { depth, loadDepth } from './depth.js';
import { layers } from './layers.js';
import { relief } from './relief.js';
import { light, palette } from './light.js';
import { portrait } from './portrait.js';
import { video, prepareVideo, playVideo } from './video.js';
import { kitOf, kitIf, args } from './shared.js';

const MAKERS = { picture: plane, plane, depth, layers, relief, portrait, video };

/**
 * Pick up every element marked `data-stage="picture | depth | layers | relief | portrait | video"`
 * under `root` that is not bound yet. stage.start() calls this for the whole page; call it again
 * after adding elements. Returns the pictures made.
 */
export function scan(a, b) {
  const [stage, root] = args(a, b, undefined);
  const kit = kitOf(stage);
  const made = [];
  if (stage.isStatic || stage.quality.tier === 0) return made;
  for (const el of (root && root.querySelectorAll ? root : document).querySelectorAll('[data-stage]')) {
    const make = MAKERS[el.dataset.stage];
    if (!make || kit.byElement.has(el) || el.__stagePicture) continue;
    try {
      made.push(make(stage, el, {}));
    } catch (e) {
      console.warn('[stage] ' + e.message);
    }
  }
  return made;
}

/** Called by stage.start(): make the kit (so the lens is live) and pick up the declarative elements. */
export function attach(stage) {
  if (!stage.lens && !kitIf(stage) && !document.querySelector('[data-stage]')) return;      // a page with no pictures pays nothing
  kitOf(stage);
  if (stage.quality.tier > 0) scan(stage, document);
}

/** The picture bound to an element, if any. */
export function of(a, b) {
  const [stage, target] = args(a, b, undefined);
  const el = typeof target === 'string' ? document.querySelector(target) : target;
  return el ? kitOf(stage).byElement.get(el) || el.__stagePicture || null : null;
}

/** Every picture on the stage (planes, cards, layer sets, reliefs, videos). */
export function all(stage) { return [...kitOf(args(stage)[0]).pictures]; }

/** Free everything this module made for a stage. */
export function dispose(stage) { const kit = kitIf(args(stage)[0]); if (kit) kit.dispose(); }

export const pictures = {
  plane, lens, depth, layers, relief, light, palette, portrait, video,
  loadDepth, prepareVideo, playVideo,
  scan, attach, of, all, dispose,
  LENS_MODES, REVEALS: REVEALS.slice(1), Picture, datasetOptions,
};

export { plane, lens, depth, layers, relief, light, palette, portrait, video, loadDepth, LENS_MODES, REVEALS, Picture };
export default pictures;
