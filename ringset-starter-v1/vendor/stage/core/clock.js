// One loop for the whole site, plus the frame-rate-correct helpers every
// module must use instead of bare per-frame constants.

export const clamp = (x, a = 0, b = 1) => (x < a ? a : x > b ? b : x);
export const lerp = (a, b, t) => a + (b - a) * t;

/** Blend amount for a per-frame fraction k (written for 60 Hz) at any frame time. */
export const smoothing = (k, dt) => 1 - Math.pow(1 - k, dt * 60);
/** Move current toward target. k is the fraction per 60 Hz frame (0.1 = scroll, 0.05 = pointer). */
export const damp = (current, target, k, dt) => current + (target - current) * smoothing(k, dt);
/** A per-frame multiplier f (written for 60 Hz) at any frame time. speed *= decay(0.85, dt). */
export const decay = (f, dt) => Math.pow(f, dt * 60);
/** Clamped remap of p to 0..1 over the sub-range a..b. */
export const range = (p, a, b) => (a === b ? (p >= b ? 1 : 0) : clamp((p - a) / (b - a)));
/** Appears over inA..inB, leaves over outA..outB. */
export const between = (p, inA, inB, outA, outB) => range(p, inA, inB) - range(p, outA, outB);
/** Quantised time for drawn looks. Presets seen: 6, 8, 18, 24. */
export const stepTime = (t, rate) => Math.floor(t * rate) / rate;
/** Positive modulo for loops. */
export const wrap = (n, m) => ((n % m) + m) % m;

/** Different speeds up and down (attack 0.34, release 0.075 suit impacts). */
export function attackRelease(current, target, attack, release, dt) {
  return damp(current, target, target > current ? attack : release, dt);
}

/** Spring step on a {x, v} state. Defaults from the study: stiffness 0.05, friction 0.9. */
export function spring(state, target, dt, stiffness = 0.05, friction = 0.9) {
  const s = dt * 60;
  state.v = (state.v + (target - state.x) * stiffness * s) * Math.pow(friction, s);
  state.x += state.v * s;
  return state.x;
}

/** cubic-bezier(x1, y1, x2, y2) as a function of t, 0..1. */
export function bezier(x1, y1, x2, y2) {
  const ax = 3 * x1 - 3 * x2 + 1, bx = 3 * x2 - 6 * x1, cx = 3 * x1;
  const ay = 3 * y1 - 3 * y2 + 1, by = 3 * y2 - 6 * y1, cy = 3 * y1;
  const fx = (s) => ((ax * s + bx) * s + cx) * s;
  const fy = (s) => ((ay * s + by) * s + cy) * s;
  const dx = (s) => (3 * ax * s + 2 * bx) * s + cx;
  return (t) => {
    if (t <= 0) return 0;
    if (t >= 1) return 1;
    let s = t;
    for (let i = 0; i < 6; i++) {
      const slope = dx(s);
      if (Math.abs(slope) < 1e-6) break;
      s -= (fx(s) - t) / slope;
    }
    // Fall back to bisection if Newton left the unit range.
    if (s < 0 || s > 1) {
      let lo = 0, hi = 1;
      for (let i = 0; i < 24; i++) { s = (lo + hi) / 2; if (fx(s) < t) lo = s; else hi = s; }
    }
    return fy(s);
  };
}

export const ease = {
  linear: (t) => t,
  inOutCubic: (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2),
  outCubic: (t) => 1 - Math.pow(1 - t, 3),
  outQuart: (t) => 1 - Math.pow(1 - t, 4),
  outExpo: (t) => (t >= 1 ? 1 : 1 - Math.pow(2, -10 * t)),
  inOutExpo: (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t < 0.5 ? Math.pow(2, 20 * t - 10) / 2 : (2 - Math.pow(2, -20 * t + 10)) / 2),
  smooth: (t) => t * t * (3 - 2 * t),
};

const RATES = new Set([0, 60, 30, 10]);

/**
 * The single requestAnimationFrame loop.
 *   clock.on(fn, rate)            rate 0 (every frame), 60, 30 or 10 per second
 *   clock.on(fn, { rate, order, when })
 * Listeners run in `order` (low first). The stage uses -100..-80 for input,
 * scroll and progress, 80..100 for planes and the render; modules use 0.
 * fn(dt, time) receives its own delta in seconds, already scaled by timeScale.
 */
export class Clock {
  constructor() {
    this.time = 0;          // scaled seconds; what uTime carries
    this.real = 0;          // unscaled seconds since start
    this.dt = 0;            // scaled delta of this frame
    this.rawDt = 0;         // unscaled, capped delta of this frame
    this.interval = 0;      // measured milliseconds between the last two frames
    this.frame = 0;
    this.timeScale = 1;     // 0 freezes time (reduced motion, tests)
    this.cap = 0;           // frames per second for the whole loop; 0 = display rate
    this.running = false;
    this.hidden = false;
    this._list = [];
    this._raf = 0;
    this._last = 0;
    this._lastRun = 0;
    this._skip = 0;
    this._resume = [];
    this._tick = this._tick.bind(this);
    this._onVisibility = this._onVisibility.bind(this);
  }

  on(fn, options = 0, order = 0) {
    const o = typeof options === 'number' ? { rate: options, order } : options || {};
    const rate = o.rate || 0;
    if (!RATES.has(rate)) throw new Error(`Stage clock: rate must be 0, 60, 30 or 10 (got ${rate})`);
    const item = { fn, rate, order: o.order || 0, when: o.when || null, acc: 0, interval: rate ? 1 / rate : 0 };
    this._list.push(item);
    this._list.sort((a, b) => a.order - b.order);
    return () => {
      const i = this._list.indexOf(item);
      if (i >= 0) this._list.splice(i, 1);
    };
  }

  /** Called after a hidden tab or a manual pause, before the first new frame. */
  onResume(fn) { this._resume.push(fn); }

  start() {
    if (this.running) return;
    this.running = true;
    document.addEventListener('visibilitychange', this._onVisibility);
    this.hidden = document.hidden;
    if (!this.hidden) this._wake();
  }

  stop() {
    this.running = false;
    document.removeEventListener('visibilitychange', this._onVisibility);
    cancelAnimationFrame(this._raf);
    this._raf = 0;
  }

  _wake() {
    this._last = 0;
    this._skip = 1;                 // first frame after a pause only re-arms the timer
    for (const fn of this._resume) fn();
    cancelAnimationFrame(this._raf);
    this._raf = requestAnimationFrame(this._tick);
  }

  _onVisibility() {
    this.hidden = document.hidden;
    if (this.hidden) { cancelAnimationFrame(this._raf); this._raf = 0; } else if (this.running) this._wake();
  }

  _tick(now) {
    this._raf = requestAnimationFrame(this._tick);
    if (!this._last) { this._last = now; this._lastRun = now; }
    if (this._skip > 0) { this._skip--; this._last = now; this._lastRun = now; this._afterPause = true; return; }
    // Whole-loop cap, with 8 ms of slack so the cap never lands on the display's own beat.
    if (this.cap && now - this._lastRun < 1000 / this.cap - 8) return;
    const elapsed = now - this._lastRun;
    this._lastRun = now;
    this.interval = elapsed;
    let dt = elapsed / 1000;
    if (this._afterPause) { dt = Math.min(dt, 1 / 60); this._afterPause = false; }
    this.step(Math.min(dt, 1 / 15));
  }

  /** Advance one frame by dt seconds. The loop calls this; tests and frame renderers may too. */
  step(dt) {
    this.rawDt = dt;
    this.dt = dt * this.timeScale;
    this.real += dt;
    this.time += this.dt;
    this.frame++;
    const list = this._list.slice();
    for (const item of list) {
      if (item.when && !item.when()) { item.acc = 0; continue; }
      if (!item.rate) { item.fn(this.dt, this.time); continue; }
      item.acc += dt;
      if (item.acc >= item.interval) {
        const own = item.acc - (item.acc % item.interval);
        item.acc -= own;                       // subtract, never reset: the remainder carries over
        item.fn(own * this.timeScale, this.time);
      }
    }
  }
}
