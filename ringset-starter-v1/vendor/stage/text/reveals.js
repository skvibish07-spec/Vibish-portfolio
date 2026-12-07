// Text reveals. Registered once, used on every heading and paragraph of a site.
//
//   <h2 data-text="rise">...</h2>            picked up by stage.start()
//   text.reveal(stage?, element, { name: 'bar' })
//   text.register('mine', { by: 'words', render(ctx, piece, e) { ... } })
//
// A reveal is a pure function of one value v:
//   0 = hidden, before it arrives      1 = at rest      2 = gone
// Entrances run v from 0 to 1; exits run it from 1 to 2 in half the time. The
// scrubbed variant of any reveal sets v from scroll or chapter progress
// instead of from the clock. Every duration, stagger and curve comes from the
// site's one motion brief: new Stage({ motion: { curve, wipe, exit, durations, stagger } }).
//
//   rise      masked rise from below: letters on headings, lines on paragraphs
//   bar       each line is a solid bar first; the bar slides away and leaves the words
//   scramble  lines decode from random characters behind a wipe; nothing reflows
//   focus     letters condense out of blur in random order

import { bezier, clamp } from '../core/clock.js';
import { split } from './split.js';

const registry = new Map();

/**
 * Register a reveal under a name (also usable as data-text="name").
 *   by        'lines' | 'words' | 'chars' | (element) => one of them      the default unit
 *   chars     true if it needs letters even when the unit is lines
 *   mask      false to leave lines unclipped
 *   timing    (brief, unit, count) => { duration, stagger }               default: the ladder for that unit
 *   setup     (ctx)                    after every split
 *   render    (ctx, piece, e, i, leaving, t)   e = eased 0..1 (1 = in place), t = the same before easing
 *   rest      (ctx, piece, i)          clear what render wrote, once in place
 *   settle    (ctx)                    everything is at rest
 */
export function register(name, def) { registry.set(name, def); return def; }
export const names = () => [...registry.keys()];

/** The site's motion brief as the numbers text reads: three curves and one duration ladder. */
export function brief(stage) {
  const m = stage.motion, d = m.durations, s = m.stagger;
  return {
    curve: m.ease, wipe: m.wipeEase, exit: bezier(...(m.exit || [0.5, 0, 0.75, 0])),
    short: d[0], mid: d[1], long: d[2], stagger: s,
    ladder: {
      lines: { duration: d[1], stagger: s },                       // 0.8 s, 0.08
      words: { duration: d[1] * 0.75, stagger: s * 0.75 },         // 0.6 s, 0.06
      chars: { duration: d[1] * 0.5, stagger: s * 0.1 },           // 0.4 s, 0.008
    },
  };
}

const HEADING = /^H[1-6]$/;
const auto = (el) => (HEADING.test(el.tagName) ? 'chars' : 'lines');

// ---- the four reveals ---------------------------------------------------------------

register('rise', {
  by: auto,
  render(ctx, piece, e, i, leaving) {
    piece.style.transform = `translate3d(0,${((leaving ? -1 : 1) * (1 - e) * 118).toFixed(2)}%,0)`;
  },
  rest(ctx, piece) { piece.style.transform = ''; },
});

register('bar', {
  by: 'lines',
  mask: false,
  timing: (b) => ({ duration: b.mid, stagger: b.stagger * 0.625 }),
  setup(ctx) {
    const colour = getComputedStyle(ctx.el).color;
    ctx.bars = ctx.pieces.map((line) => {
      const bar = document.createElement('span');
      bar.setAttribute('aria-hidden', 'true');
      bar.style.cssText = `position:absolute;left:0;top:0;width:100%;height:100%;background:${colour};transform:scaleX(0);visibility:visible;pointer-events:none`;
      line.appendChild(bar);
      return bar;
    });
  },
  render(ctx, line, e, i, leaving, t) {
    const bar = ctx.bars[i];
    // First half: the bar grows from the reading edge, words hidden. Second half: words shown, bar leaves the other way.
    if (t < 0.5) {
      line.style.visibility = 'hidden';
      bar.style.transformOrigin = '0 50%';
      bar.style.transform = `scaleX(${ctx.brief.wipe(t * 2).toFixed(4)})`;
    } else {
      line.style.visibility = '';
      bar.style.transformOrigin = '100% 50%';
      bar.style.transform = `scaleX(${(1 - ctx.brief.wipe((t - 0.5) * 2)).toFixed(4)})`;
    }
  },
  rest(ctx, line, i) { line.style.visibility = ''; ctx.bars[i].style.transform = 'scaleX(0)'; },
});

const EXTRA = '#%&/<>*+=';
register('scramble', {
  by: 'lines',
  chars: true,
  mask: false,
  timing: (b) => ({ duration: b.mid * 0.75, stagger: b.stagger * 1.25 }),
  setup(ctx) {
    const el = ctx.el;
    // Lock the block's height and every letter's width before anything is replaced: nothing may reflow.
    el.style.minHeight = el.getBoundingClientRect().height + 'px';
    const set = new Set();
    ctx.letters = ctx.pieces.map((line) => [...line.querySelectorAll('.st-char')].map((c) => {
      const final = c.textContent;
      set.add(final);
      c.style.width = c.getBoundingClientRect().width + 'px';
      c.style.textAlign = 'center';
      return { c, final, shown: final };
    }));
    // The line's own letters, plus a little punctuation so it reads as decoding and not as a fade.
    ctx.set = [...set, ...EXTRA].filter((ch) => ch.trim());
    ctx.locked = true;
  },
  render(ctx, line, e, i, leaving, t) {
    const list = ctx.letters[i], n = list.length;
    const solved = Math.floor(t * n + 1e-6);
    const beat = Math.floor(performance.now() / 55);
    for (let k = 0; k < n; k++) {
      const L = list[k];
      let want = L.final;
      if (k >= solved) {
        let h = Math.imul(k * 2654435761 + i * 40503 + beat * 97, 2246822519) >>> 0;
        h ^= h >>> 15;
        want = ctx.set[h % ctx.set.length];
      }
      if (want !== L.shown) { L.c.textContent = want; L.shown = want; }
    }
    // The wipe opens ahead of the decoding (eased out against a linear decode), so some scramble is always in view.
    line.style.clipPath = `inset(-10% ${((1 - e) * 100).toFixed(2)}% -10% 0)`;
  },
  rest(ctx, line, i) {
    for (const L of ctx.letters[i]) if (L.shown !== L.final) { L.c.textContent = L.final; L.shown = L.final; }
    line.style.clipPath = '';
  },
  settle(ctx) {
    if (!ctx.locked) return;
    ctx.locked = false;
    for (const list of ctx.letters) for (const L of list) { L.c.style.width = ''; L.c.style.textAlign = ''; }
    ctx.el.style.minHeight = '';
  },
});

register('focus', {
  by: 'chars',
  mask: false,
  timing: (b, unit, count) => ({ duration: b.mid, stagger: Math.min(b.stagger, b.mid / Math.max(count, 1)) }),
  setup(ctx) {
    // Random order, the same one every time for the same text.
    let s = 0x2f6e2b1 ^ ctx.pieces.length;
    const rnd = () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
    const order = ctx.pieces.map((_, i) => i);
    for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
    ctx.order = new Array(order.length);
    order.forEach((piece, slot) => { ctx.order[piece] = slot; });
  },
  render(ctx, piece, e) {
    piece.style.willChange = 'filter, opacity';
    piece.style.opacity = e.toFixed(3);
    piece.style.filter = `blur(${((1 - e) * 12).toFixed(2)}px)`;
  },
  rest(ctx, piece) { piece.style.willChange = ''; piece.style.opacity = ''; piece.style.filter = ''; },
});

// ---- one reveal on one element ------------------------------------------------------

const CAP = 2.4;      // seconds: a long paragraph never takes longer than this to arrive

export class TextReveal {
  /**
   * options: { name 'rise', by, scrub false | true | 'chapter' | [from, to], at 0.88, delay 0, exit false, once true, live }
   *   scrub  true: follows the element's own travel (top from 90% to 40% of the window);
   *          'chapter': follows its chapter's progress; [from, to] narrows either range
   *   exit   true: leaves (half as long) when it passes out through the top, returns when scrolled back
   */
  constructor(stage, el, options = {}) {
    const def = registry.get(options.name || 'rise');
    if (!def) throw new Error(`Stage text: no reveal is called "${options.name}" (have: ${names().join(', ')})`);
    this.stage = stage;
    this.el = el;
    this.def = def;
    this.options = options;
    this.unit = options.by || (typeof def.by === 'function' ? def.by(el) : def.by) || 'lines';
    this.brief = brief(stage);
    this.v = 0;
    this.target = 0;
    this.delay = 0;
    this.played = false;
    this.ctx = null;
    this.at = options.at == null ? 0.88 : options.at;
    this.scrub = options.scrub || null;
    this.range = Array.isArray(options.scrub) ? options.scrub : Array.isArray(options.range) ? options.range : null;
    this.chapter = options.scrub === 'chapter' || options.chapter ? (el.closest('[data-chapter]') || {}).dataset : null;
    this.live = !!options.live || stage.scroll.mode !== 'page' || !!el.closest('[data-pin]');
    this.top = 0; this.height = 0;
    const by = ['lines'];
    if (this.unit === 'words' || this.unit === 'chars' || def.chars) by.push('words');
    if (this.unit === 'chars' || def.chars) by.push('chars');
    this.split = split(el, { by: by.join(','), mask: def.mask !== false, onSplit: (s) => this._built(s) });
  }

  _built(s) {
    const pieces = s[this.unit] || s.lines;
    const custom = this.def.timing ? this.def.timing(this.brief, this.unit, pieces.length) : this.brief.ladder[this.unit] || this.brief.ladder.lines;
    let { duration, stagger } = custom;
    const n = pieces.length;
    if (n > 1 && duration + stagger * (n - 1) > CAP) stagger = Math.max(CAP - duration, 0) / (n - 1);
    this.ctx = { el: this.el, split: s, pieces, unit: this.unit, brief: this.brief, stage: this.stage, duration, stagger, total: duration + stagger * Math.max(n - 1, 0), order: null };
    if (this.def.setup) this.def.setup(this.ctx);
    this.measure();
    this.render();
  }

  measure() {
    const r = this.el.getBoundingClientRect();
    this.top = r.top + (this.live ? 0 : window.scrollY);
    this.height = r.height;
  }

  /** Draw the state for the current v. */
  render() {
    const ctx = this.ctx;
    if (!ctx) return;
    const def = this.def, pieces = ctx.pieces, n = pieces.length, v = this.v;
    if (v === 1) {
      for (let i = 0; i < n; i++) if (def.rest) def.rest(ctx, pieces[i], i);
      if (def.settle) def.settle(ctx);
      return;
    }
    const leaving = v > 1;
    const duration = leaving ? ctx.duration / 2 : ctx.duration, stagger = leaving ? ctx.stagger / 2 : ctx.stagger;
    const total = duration + stagger * Math.max(n - 1, 0);
    const time = (leaving ? v - 1 : v) * total;
    for (let i = 0; i < n; i++) {
      const slot = ctx.order ? ctx.order[i] : i;
      const local = clamp((time - slot * stagger) / duration);
      if (leaving) def.render(ctx, pieces[i], 1 - ctx.brief.exit(local), i, true, 1 - local);
      else def.render(ctx, pieces[i], ctx.brief.curve(local), i, false, local);
    }
  }

  /** Hold at a value by hand: 0 hidden, 1 at rest, 2 gone. */
  set(v) { this.v = this.target = clamp(v, 0, 2); this.played = true; this.held = true; this.render(); return this; }
  /** Play the entrance (after `delay` seconds). */
  in(delay = 0) { this.held = false; this.played = true; if (this.v > 1) this.v = 0; this.target = 1; this.delay = delay; return this; }
  /** Play the exit: half as long as the entrance. */
  out() { this.held = false; this.played = true; if (this.v < 1) { this.v = 0; this.target = 0; this.render(); return this; } this.target = 2; return this; }
  /** Back to hidden, ready to play again. */
  reset() { this.held = false; this.played = false; this.v = this.target = 0; this.render(); return this; }

  /** Per frame. Returns true while it is moving. */
  update(frame) {
    const ctx = this.ctx;
    if (!ctx || this.held) return false;
    const H = frame.height;
    const top = this.live ? (this.measure(), this.top) : this.top - frame.scrollY;
    if (this.scrub) {
      let p;
      if (this.chapter && this.chapter.chapter) {
        const ch = this.stage.chapters.get(this.chapter.chapter);
        p = ch ? ch.p : 0;
        if (this.range) p = clamp((p - this.range[0]) / Math.max(this.range[1] - this.range[0], 1e-4));
      } else {
        const r = this.range || [0.9, 0.4];
        p = clamp((r[0] * H - top) / Math.max((r[0] - r[1]) * H, 1));
      }
      if (Math.abs(p - this.v) < 1e-4) return false;
      this.v = p;
      this.render();
      return true;
    }
    if (!this.played) {
      if (frame.ready && top < H * this.at && top + this.height > 0) this.in(this.options.delay || 0);
    } else if (this.options.exit) {
      const gone = top + this.height < H * 0.06;
      if (gone && this.target === 1) this.target = 2;
      else if (!gone && this.target === 2) { if (this.v >= 2) this.v = 0; this.target = 1; }
    } else if (this.options.once === false && this.target === 1 && top > H * 1.02 && this.v === 1) {
      this.v = this.target = 0; this.played = false; this.render();
    }
    if (this.v === this.target) return false;
    if (this.delay > 0) { this.delay -= frame.dt; return true; }
    // v runs at a steady rate; each piece has its own eased window inside it.
    const rising = this.target > this.v && this.target <= 1;
    const seconds = Math.max(rising ? ctx.total : ctx.total / 2, 0.05);
    const step = frame.dt / seconds;
    if (this.target === 1 && this.v > 1) this.v = Math.max(this.v - step, 1);        // called back while leaving
    else this.v = this.target > this.v ? Math.min(this.v + step, this.target) : Math.max(this.v - step, this.target);
    this.render();
    return true;
  }

  /** Remove the reveal: the element is the plain text it started as. */
  dispose() {
    if (this.ctx && this.def.settle) this.def.settle(this.ctx);
    this.el.style.minHeight = '';
    this.split.revert();
    this.ctx = null;
  }
}
