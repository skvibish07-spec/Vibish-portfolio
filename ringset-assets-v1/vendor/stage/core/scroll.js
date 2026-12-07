// Three scroll modes behind one interface.
//   page     real document scroll, eased (wheel is smoothed; touch, keys and the scrollbar stay native)
//   film     the document scrolls natively over one spacer; the stage chases it with heavy smoothing
//   virtual  nothing scrolls; wheel, touch, drag and keys move a number
// All three publish: y, target, limit, progress, velocity (-1..1), speed (px/s), direction, moving.
// The stage's clock calls update(dt); a scroll never runs a loop of its own.

import { clamp, damp, decay, ease as EASE } from './clock.js';

const KEYS = { ArrowDown: 0.12, ArrowUp: -0.12, PageDown: 0.9, PageUp: -0.9, ' ': 0.9 };

function wheelPixels(e, viewport) {
  let d = e.deltaY;
  if (e.deltaMode === 1) d *= 40;
  else if (e.deltaMode === 2) d *= viewport;
  return d;
}

// True when the wheel should be left to an inner scrollable element.
function insideNativeScroller(node, delta) {
  for (let el = node; el && el !== document.body && el !== document.documentElement; el = el.parentElement) {
    if (el.nodeType !== 1) continue;
    if (el.hasAttribute('data-stage-native')) return true;
    if (el.scrollHeight > el.clientHeight + 1) {
      const o = getComputedStyle(el).overflowY;
      if (o === 'auto' || o === 'scroll') {
        if (delta > 0 ? el.scrollTop + el.clientHeight < el.scrollHeight - 1 : el.scrollTop > 0) return true;
      }
    }
  }
  return false;
}

class Scroll {
  constructor(mode, options = {}) {
    this.mode = mode;
    this.y = 0;
    this.target = 0;
    this.limit = 1;
    this.viewport = typeof window !== 'undefined' ? window.innerHeight : 800;
    this.velocity = 0;        // signed, smoothed, about -1..1 (1 = 2.5 screens a second)
    this.speed = 0;           // raw pixels per second
    this.direction = 1;
    this.moving = false;
    this.enabled = false;
    this.reduced = !!options.reduced;
    this.touch = !!options.touch;
    this.lerp = options.lerp;
    this.wheel = options.wheel == null ? 1 : options.wheel;
    this.whole = false;       // true: positions asked for land on whole pixels (page mode, so text rests crisp)
    this.velocityDamp = 0.1;
    this.velocityFloor = 0.002;
    this.idle = 0;            // seconds since the position last moved
    this.dom = null;          // page mode: where the document really is (whole device pixels); null otherwise
    this._last = 0;
    this._tween = null;
    this._off = [];
  }

  get progress() { return this.limit > 0 ? clamp(this.y / this.limit) : 0; }

  _listen(target, type, fn, options) {
    target.addEventListener(type, fn, options);
    this._off.push(() => target.removeEventListener(type, fn, options));
  }

  /** Input is attached here, when the reveal starts, not before. */
  start() { this.enabled = true; }
  /** Ignore input and hold position (overlays, page transitions). */
  stop() { this.enabled = false; this.target = this.y; this._tween = null; }

  resize(limit, viewport) {
    this.limit = Math.max(limit, 0);
    this.viewport = Math.max(viewport, 1);
    this.target = clamp(this.target, 0, this.limit);
    this.y = clamp(this.y, 0, this.limit);
  }

  /**
   * Go to a position in pixels of film.
   * { immediate } jumps; { duration, ease } glides in seconds; neither = the mode's own smoothing.
   */
  scrollTo(y, options = {}) {
    y = clamp(y, 0, this.limit);
    if (this.whole) y = Math.round(y);
    this._tween = null;
    if (options.immediate || this.reduced) {
      this.y = this.target = this._last = y;
      this.velocity = 0;
      this._place(y, true);
    } else if (options.duration) {
      this._tween = { from: this.y, to: y, t: 0, duration: options.duration, ease: options.ease || EASE.outQuart };
    } else {
      this.target = y;
      this._place(y, false);
    }
  }
  jump(y) { this.scrollTo(y, { immediate: true }); }

  // Mode hooks.
  _place() {}
  _advance(dt) { this.y = damp(this.y, this.target, this.lerp, dt); }

  update(dt) {
    if (dt <= 0) return;
    if (this._tween) {
      const tw = this._tween;
      tw.t = Math.min(tw.t + dt / tw.duration, 1);
      this.y = this.target = tw.from + (tw.to - tw.from) * tw.ease(tw.t);
      this._place(this.y, true);
      if (tw.t >= 1) this._tween = null;
    } else {
      this._advance(dt);
    }
    // Clamp both together so smoothing can never overshoot an end.
    this.target = clamp(this.target, 0, this.limit);
    this.y = clamp(this.y, 0, this.limit);
    if (Math.abs(this.target - this.y) < 0.2) this.y = this.target;

    const moved = this.y - this._last;
    this._last = this.y;
    this.speed = moved / dt;
    const wanted = clamp(this.speed / (this.viewport * 2.5), -1, 1);
    this.velocity = damp(this.velocity, wanted, this.velocityDamp, dt);
    if (Math.abs(this.velocity) < this.velocityFloor && Math.abs(wanted) < this.velocityFloor) this.velocity = 0;
    if (moved !== 0) { this.direction = moved > 0 ? 1 : -1; this.idle = 0; } else this.idle += dt;
    this.moving = moved !== 0 || this.velocity !== 0 || this.target !== this.y;
  }

  dispose() {
    for (const off of this._off) off();
    this._off.length = 0;
    this.enabled = false;
  }
}

class PageScroll extends Scroll {
  constructor(options) {
    super('page', options);
    if (this.lerp == null) this.lerp = 0.1;
    this.smooth = !this.reduced && options.smooth !== false;
    this.whole = true;
    this._easing = false;       // true while our own writes are moving the document
    this.y = this.target = this._last = window.scrollY;
    this._listen(window, 'wheel', (e) => this._onWheel(e), { passive: false });
    // Any native way of scrolling takes over at once.
    const release = () => { if (this._easing) { this._easing = false; this.target = this.y; this._tween = null; } };
    this._listen(window, 'touchstart', release, { passive: true });
    this._listen(window, 'keydown', (e) => { if (e.key in KEYS || e.key === 'Home' || e.key === 'End' || e.key === 'Tab') release(); });
    this._listen(window, 'mousedown', (e) => { if (e.clientX >= document.documentElement.clientWidth) release(); });
  }
  _onWheel(e) {
    if (!this.enabled || !this.smooth || e.ctrlKey || e.defaultPrevented) return;
    if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
    const delta = wheelPixels(e, this.viewport) * this.wheel;
    if (insideNativeScroller(e.target, delta)) return;
    e.preventDefault();
    this._tween = null;
    this.target = Math.round(clamp(this.target + delta, 0, this.limit));
    this._easing = true;
  }
  _place(y, hard) {
    if (hard) { window.scrollTo(0, y); this.dom = window.scrollY; this._easing = false; } else this._easing = true;
  }
  _advance(dt) {
    if (this._easing) {
      this.y = damp(this.y, this.target, this.lerp, dt);
      if (Math.abs(this.target - this.y) < 0.2) { this.y = this.target; this._easing = false; }
      window.scrollTo(0, this.y);
      this.dom = window.scrollY;      // the browser may round: DOM-bound planes follow the document, not the wish
    } else {
      // Native scrolling (touch, keys, scrollbar, anchors, find-in-page): follow it exactly.
      this.y = this.target = this.dom = window.scrollY;
    }
  }
}

class FilmScroll extends Scroll {
  constructor(options) {
    super('film', options);
    if (this.lerp == null) this.lerp = this.touch ? 0.1 : 0.04;
    this.y = this.target = this._last = window.scrollY;
  }
  _place(y, hard) { window.scrollTo(0, y); if (hard) this.y = y; }
  _advance(dt) {
    this.target = window.scrollY;
    this.y = this.reduced ? this.target : damp(this.y, this.target, this.lerp, dt);
  }
}

class VirtualScroll extends Scroll {
  constructor(options) {
    super('virtual', options);
    if (this.lerp == null) this.lerp = 0.1;
    this.dragMouse = !!options.drag;
    this._drag = null;
    this._fling = 0;
    this._listen(window, 'wheel', (e) => {
      if (!this.enabled || e.ctrlKey) return;
      if (insideNativeScroller(e.target, e.deltaY)) return;
      e.preventDefault();
      this._tween = null;
      this.target = clamp(this.target + wheelPixels(e, this.viewport) * this.wheel, 0, this.limit);
    }, { passive: false });
    this._listen(window, 'keydown', (e) => {
      if (!this.enabled || e.defaultPrevented) return;
      const tag = e.target && e.target.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (e.target && e.target.isContentEditable)) return;
      let to = null;
      if (e.key === 'Home') to = 0;
      else if (e.key === 'End') to = this.limit;
      else if (e.key in KEYS) to = this.target + KEYS[e.key] * (e.key === ' ' && e.shiftKey ? -1 : 1) * this.viewport;
      if (to == null) return;
      e.preventDefault();
      this._tween = null;
      this.target = clamp(to, 0, this.limit);
    });
    this._listen(window, 'pointerdown', (e) => {
      if (!this.enabled) return;
      if (e.pointerType === 'mouse' && (!this.dragMouse || e.button !== 0)) return;
      this._fling = 0;
      this._drag = { id: e.pointerId, y0: e.clientY, target0: this.target, on: false, slop: e.pointerType === 'mouse' ? 5 : 15, lastY: e.clientY, lastT: e.timeStamp, v: 0 };
    }, { passive: true });
    this._listen(window, 'pointermove', (e) => {
      const d = this._drag;
      if (!d || d.id !== e.pointerId) return;
      const travel = e.clientY - d.y0;
      if (!d.on && Math.abs(travel) > d.slop) d.on = true;
      if (!d.on) return;
      this._tween = null;
      this.target = clamp(d.target0 - travel * 1.4, 0, this.limit);
      const dtMs = Math.max(e.timeStamp - d.lastT, 1);
      d.v = 0.8 * (-(e.clientY - d.lastY) / dtMs * 1000 * 1.4) + 0.2 * d.v;
      d.lastY = e.clientY; d.lastT = e.timeStamp;
    }, { passive: true });
    const end = (e) => {
      const d = this._drag;
      if (!d || d.id !== e.pointerId) return;
      if (d.on && !this.reduced) this._fling = clamp(d.v, -6000, 6000);
      this._drag = null;
    };
    this._listen(window, 'pointerup', end, { passive: true });
    this._listen(window, 'pointercancel', end, { passive: true });
  }
  _advance(dt) {
    if (this._fling) {
      this.target = clamp(this.target + this._fling * dt, 0, this.limit);
      this._fling *= decay(0.94, dt);
      if (Math.abs(this._fling) < 8) this._fling = 0;
    }
    this.y = this.reduced ? this.target : damp(this.y, this.target, this.lerp, dt);
  }
}

/** mode: 'page' | 'film' | 'virtual'. Options: lerp, wheel, smooth, drag, reduced, touch. */
export function createScroll(mode = 'page', options = {}) {
  if (mode === 'film') return new FilmScroll(options);
  if (mode === 'virtual') return new VirtualScroll(options);
  if (mode !== 'page') throw new Error(`Stage scroll: unknown mode "${mode}"`);
  return new PageScroll(options);
}
