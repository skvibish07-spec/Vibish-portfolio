// Sitepeel Stage text: motion on real DOM text. The words are never replaced.
// Exported from stage.js as `text`. See the "Text" section of STAGE-API.md.
//
//   <h2 data-text="rise">...</h2>                         picked up by stage.start()
//   <p data-text="rise" data-text-scrub>...</p>           the same reveal, driven by scroll
//   text.reveal(stage?, element, { name: 'scramble' })    by hand
//   text.split(element, { by: 'lines,words,chars' })      the splitter alone
//   text.toTexture(stage?, element)                       the words as a texture; the DOM copy stays
//
// With no WebGL, and under reduced motion, nothing is split or hidden: the page is its plain text.

import { split, fontsReady } from './split.js';
import { TextReveal, register, names, brief } from './reveals.js';
import { toTexture, surface, TEXT_GLSL } from './toTexture.js';

const kits = new WeakMap();

function stageOf(a) {
  if (a && a.signals && a.chapters) return a;
  const st = typeof window !== 'undefined' && window.__stage ? window.__stage.stage : null;
  if (!st) throw new Error('Stage text: make the Stage first, or pass it as the first argument.');
  return st;
}

class Kit {
  constructor(stage) {
    this.stage = stage;
    this.reveals = new Set();
    this.byElement = new WeakMap();
    this.frame = { height: 1, scrollY: 0, dt: 0, ready: false };
    this._off = [
      stage.onFrame(() => this.update(), { order: 0 }),
      stage.on('resize', () => { for (const r of this.reveals) if (r.ctx) r.measure(); }),
      stage.on('fail', () => this.release()),
    ];
  }
  update() {
    const stage = this.stage, f = this.frame;
    f.height = stage.size.height;
    f.scrollY = stage.scroll.dom != null ? stage.scroll.dom : stage.scroll.y;
    f.dt = stage.clock.rawDt;
    f.ready = stage.loader.phase === 'reveal' || stage.loader.phase === 'done';
    for (const r of this.reveals) r.update(f);
  }
  /** The stage went static: every element is its plain text again. */
  release() {
    for (const r of [...this.reveals]) r.dispose();
    this.reveals.clear();
  }
  dispose() {
    for (const off of this._off) off();
    this.release();
    kits.delete(this.stage);
  }
}

function kitOf(stage) {
  let kit = kits.get(stage);
  if (!kit) { kit = new Kit(stage); kits.set(stage, kit); }
  return kit;
}

/** What a reveal is when motion is off: the text at rest, and the same methods doing nothing. */
const still = (el) => ({ el, v: 1, still: true, in() { return this; }, out() { return this; }, set() { return this; }, reset() { return this; }, update() { return false; }, dispose() {} });

function datasetOptions(el) {
  const d = el.dataset, o = { name: d.text || 'rise' };
  if (d.textBy) o.by = d.textBy;
  if ('textScrub' in d) {
    o.scrub = d.textScrub === 'chapter' ? 'chapter' : true;
    if (/,/.test(d.textScrub)) { o.range = d.textScrub.split(',').map(Number); o.scrub = true; }
  }
  if (d.textRange) o.range = d.textRange.split(',').map(Number);
  if (d.textAt) o.at = parseFloat(d.textAt);
  if (d.textDelay) o.delay = parseFloat(d.textDelay);
  if ('textExit' in d) o.exit = true;
  if ('textRepeat' in d) o.once = false;
  return o;
}

/**
 * text.reveal(stage?, element, { name: 'rise', by, scrub, range, at: 0.88, delay: 0, exit: false, once: true })
 * Returns the reveal: in(), out() (half as long), set(v) (0 hidden, 1 at rest, 2 gone), reset(), dispose().
 */
export function reveal(a, b, c) {
  const stage = stageOf(a);
  const hasStage = a && a.signals && a.chapters;
  const target = hasStage ? b : a, options = (hasStage ? c : b) || {};
  const el = typeof target === 'string' ? document.querySelector(target) : target;
  if (!el) throw new Error(`Stage text: no element for "${target}"`);
  if (stage.isStatic || stage.quality.tier === 0 || stage.quality.reduced) return still(el);
  const kit = kitOf(stage);
  const before = kit.byElement.get(el);
  if (before) { before.dispose(); kit.reveals.delete(before); }
  const r = new TextReveal(stage, el, { ...datasetOptions(el), ...options });
  kit.reveals.add(r);
  kit.byElement.set(el, r);
  return r;
}

/** Pick up every `[data-text]` under `root` that has no reveal yet. stage.start() calls this for the page. */
export function scan(a, b) {
  const stage = stageOf(a);
  const root = (a && a.signals && a.chapters ? b : a) || document;
  const made = [];
  if (stage.isStatic || stage.quality.tier === 0 || stage.quality.reduced) return made;
  const found = root.querySelectorAll('[data-text]');
  if (!found.length) return made;
  const kit = kitOf(stage);
  for (const el of found) {
    if (kit.byElement.has(el)) continue;
    try { made.push(reveal(stage, el)); } catch (e) { console.warn('[stage] ' + e.message); }
  }
  return made;
}

/** Called by stage.start(). */
export function attach(stage) { scan(stage, document); }

/** The reveal on an element, if any. */
export function of(a, b) {
  const stage = stageOf(a);
  const el = a && a.signals && a.chapters ? b : a;
  const kit = kits.get(stage);
  return kit ? kit.byElement.get(typeof el === 'string' ? document.querySelector(el) : el) || null : null;
}

export function dispose(stage) { const kit = kits.get(stageOf(stage)); if (kit) kit.dispose(); }

export const text = {
  split, reveal, register, names, brief, toTexture, surface, scan, attach, of, dispose, fontsReady, TEXT_GLSL, TextReveal,
};

export { split, register, brief, toTexture, surface, TEXT_GLSL, TextReveal };
export default text;
