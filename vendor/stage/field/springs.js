// Springs and fake gravity, all frame-rate correct. No physics engine: the
// measured sites did not use one.
//
//   new Spring({ stiffness 0.05, friction 0.9, value 0 })   .target, .update(dt) -> value, .kick(v), .resting
//   wobble(t, { decay 6.5, frequency 23 })                 closed-form impulse: exp(-6.5 t) sin(23 t), settled by 0.76 s
//   new Impulse(options)                                   .kick(strength), .value(now) sums the kicks still ringing
//   new Inertia({ blend 0.8, decay 0.1, rest 0.02 })       drag(delta) while held, release(), update(dt) -> position
//   friction(state, dt, { friction 0.9, rest 0.02 })       coasting {x, v}; returns true while it moves
//   new Hold({ charge 0.5, back 0.2, onCommit })           hold-to-commit: press(), release(), update(dt) -> 0..1
//
// Per-frame constants are written for 60 Hz and stepped in fixed 1/120 s slices, so the
// same spring settles in the same time on any display.

const SLICE = 1 / 120;

export class Spring {
  constructor(options = {}) {
    this.stiffness = options.stiffness == null ? 0.05 : options.stiffness;
    this.friction = options.friction == null ? 0.9 : options.friction;
    this.rest = options.rest == null ? 0.0005 : options.rest;
    this.value = options.value || 0;
    this.target = options.target == null ? this.value : options.target;
    this.velocity = 0;                 // units per 60 Hz frame
    this.resting = true;
    this._left = 0;
  }
  /** Add speed at once (a strike, a click). */
  kick(v) { this.velocity += v; this.resting = false; return this; }
  set(value) { this.value = this.target = value; this.velocity = 0; this.resting = true; return this; }
  update(dt) {
    if (this.resting && this.target === this.value) return this.value;
    this.resting = false;
    this._left += Math.min(dt, 0.1);
    // Half a 60 Hz frame per slice: stiffness and friction are scaled to match.
    const k = this.stiffness * 0.5, f = Math.sqrt(this.friction);
    while (this._left >= SLICE) {
      this._left -= SLICE;
      this.velocity = (this.velocity + (this.target - this.value) * k) * f;
      this.value += this.velocity * 0.5;
    }
    if (Math.abs(this.velocity) < this.rest && Math.abs(this.target - this.value) < this.rest) {
      this.value = this.target; this.velocity = 0; this.resting = true;
    }
    return this.value;
  }
}

/** A struck thing ringing down: 1 strike at t = 0 (seconds). */
export function wobble(t, options = {}) {
  if (t < 0) return 0;
  const d = options.decay == null ? 6.5 : options.decay, f = options.frequency == null ? 23 : options.frequency;
  const v = Math.exp(-d * t) * Math.sin(f * t);
  return Math.abs(v) < 0.002 && t > 0.5 ? 0 : v;
}

/** Several strikes on one thing; value(now) is their sum. `now` is any seconds clock. */
export class Impulse {
  constructor(options = {}) { this.options = options; this.kicks = []; this.life = options.life == null ? 1.2 : options.life; }
  kick(strength = 1, now = 0) { this.kicks.push({ strength, t: now }); if (this.kicks.length > 8) this.kicks.shift(); return this; }
  get ringing() { return this.kicks.length > 0; }
  value(now) {
    let sum = 0;
    for (let i = this.kicks.length - 1; i >= 0; i--) {
      const age = now - this.kicks[i].t;
      if (age > this.life) { this.kicks.splice(i, 1); continue; }
      sum += wobble(age, this.options) * this.kicks[i].strength;
    }
    return sum;
  }
}

/** Coasting with friction and a rest cut-off. state = { x, v } with v in units per second. */
export function friction(state, dt, options = {}) {
  const f = options.friction == null ? 0.9 : options.friction, rest = options.rest == null ? 0.02 : options.rest;
  if (state.v === 0) return false;
  state.x += state.v * dt;
  state.v *= Math.pow(f, dt * 60);
  if (Math.abs(state.v) < rest) { state.v = 0; return false; }
  return true;
}

/**
 * Drag with a throw at the end. While held, call drag(delta) on each move; the
 * speed is a blend of the last moves (0.8 toward each new one). After
 * release() the position coasts and loses `decay` of its speed per frame.
 */
export class Inertia {
  constructor(options = {}) {
    this.blend = options.blend == null ? 0.8 : options.blend;
    this.decay = options.decay == null ? 0.1 : options.decay;
    this.rest = options.rest == null ? 0.02 : options.rest;
    this.min = options.min == null ? -Infinity : options.min;
    this.max = options.max == null ? Infinity : options.max;
    this.edge = options.edge == null ? 0.75 : options.edge;      // resistance past a bound
    this.position = options.position || 0;
    this.velocity = 0;                 // units per second
    this.held = false;
    this._moved = 0;
  }
  press() { this.held = true; this.velocity = 0; this._moved = 0; return this; }
  drag(delta) {
    const out = this.position < this.min || this.position > this.max;
    this.position += out ? delta * (1 - this.edge) : delta;
    this._moved += delta;
    return this;
  }
  release() { this.held = false; return this; }
  get moving() { return this.held || this.velocity !== 0; }
  update(dt) {
    if (dt <= 0) return this.position;
    if (this.held) {
      const v = this._moved / dt;
      this.velocity += (v - this.velocity) * (1 - Math.pow(1 - this.blend, dt * 60));
      this._moved = 0;
      return this.position;
    }
    if (this.velocity !== 0) {
      this.position += this.velocity * dt;
      this.velocity *= Math.pow(1 - this.decay, dt * 60);
      if (Math.abs(this.velocity) < this.rest) this.velocity = 0;
    }
    // Past a bound: ease back.
    const bound = this.position < this.min ? this.min : this.position > this.max ? this.max : null;
    if (bound != null) {
      this.position += (bound - this.position) * (1 - Math.pow(0.82, dt * 60));
      if (Math.abs(bound - this.position) < 1e-3) { this.position = bound; this.velocity = 0; } else if (this.velocity === 0) this.velocity = 1e-9;
    }
    return this.position;
  }
}

/**
 * Hold to commit. progress climbs while pressed (`charge` seconds to full),
 * falls back in `back` seconds when let go early, and calls onCommit once at 1.
 */
export class Hold {
  constructor(options = {}) {
    this.charge = options.charge == null ? 0.5 : options.charge;
    this.back = options.back == null ? 0.2 : options.back;
    this.onCommit = options.onCommit || null;
    this.progress = 0;
    this.pressed = false;
    this.done = false;
  }
  press() { if (!this.done) this.pressed = true; return this; }
  release() { this.pressed = false; return this; }
  reset() { this.progress = 0; this.pressed = false; this.done = false; return this; }
  get active() { return this.pressed || (this.progress > 0 && !this.done); }
  update(dt) {
    if (this.done) return 1;
    if (this.pressed) {
      this.progress = Math.min(this.progress + dt / this.charge, 1);
      if (this.progress >= 1) { this.done = true; this.pressed = false; if (this.onCommit) this.onCommit(); }
    } else if (this.progress > 0) {
      this.progress = Math.max(this.progress - dt / this.back, 0);
    }
    return this.progress;
  }
}

export const springs = { Spring, wobble, Impulse, friction, Inertia, Hold };
