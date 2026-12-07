// One pointer service for the whole site. Events only store the latest
// position; all work happens once per frame in update(). When there is no real
// pointer (touch) or it has been still for a while, a ghost pointer feeds the
// same outputs so pointer-driven scenes never sit dead.

import { clamp, damp, decay } from './clock.js';

export class Pointer {
  /**
   * options: smoothing 0.05, ghost true, ghostAfter 3 (seconds), sleepAfter 1.5 (seconds, 90 frames),
   * reduced false.
   */
  constructor(options = {}) {
    this.smoothing = options.smoothing == null ? 0.05 : options.smoothing;
    this.ghostOn = options.ghost !== false && !options.reduced;
    this.ghostAfter = options.ghostAfter == null ? 3 : options.ghostAfter;
    this.sleepAfter = options.sleepAfter == null ? 1.5 : options.sleepAfter;
    this.reduced = !!options.reduced;
    this.fine = typeof matchMedia === 'function' ? matchMedia('(hover: hover) and (pointer: fine)').matches : true;

    this.px = { x: 0, y: 0 };            // latest position in CSS pixels
    this.raw = { x: 0.5, y: 0.5 };       // latest position as uv (y up), before smoothing
    this.uv = { x: 0.5, y: 0.5 };        // smoothed, 0..1, y up
    this.ndc = { x: 0, y: 0 };           // smoothed, -1..1, y up
    this.velocity = { x: 0, y: 0 };      // pixels per second, clamped at 5000
    this.direction = { x: 0, y: 0 };     // smoothed unit direction of travel
    this.speed = 0;                      // 0..1, decays x0.85 per 60 Hz frame
    this.presence = 0;                   // 0..1: something is there to respond to
    this.down = false;
    this.hold = 0;                       // seconds the press has lasted
    this.idle = 999;                     // seconds since real input
    this.ghost = 0;                      // 0..1 how much the ghost is driving
    this.active = false;                 // false = pointer effects may sleep
    this.enabled = false;

    this._inside = false;
    this._seen = false;
    this._moved = false;
    this._lastPx = { x: 0, y: 0 };
    this._size = { w: 1, h: 1 };
    this._taps = [];
    this._off = [];
  }

  start() {
    if (this.enabled) return;
    this.enabled = true;
    const on = (type, fn) => {
      window.addEventListener(type, fn, { passive: true });
      this._off.push(() => window.removeEventListener(type, fn));
    };
    on('pointermove', (e) => this._store(e));
    on('pointerdown', (e) => {
      this._store(e);
      this.down = true; this.hold = 0;
      for (const fn of this._taps) fn(this.raw.x, this.raw.y, e);
    });
    const up = () => { this.down = false; };
    on('pointerup', up);
    on('pointercancel', up);
    on('blur', () => { this._inside = false; this.down = false; });
    document.documentElement.addEventListener('pointerleave', this._leave = () => { this._inside = false; }, { passive: true });
    this._off.push(() => document.documentElement.removeEventListener('pointerleave', this._leave));
  }

  stop() {
    for (const off of this._off) off();
    this._off.length = 0;
    this.enabled = false;
  }

  /** Forget the real pointer, as if it had never entered the page (tests, frame export, overlays). */
  reset() {
    this._seen = false; this._inside = false; this._moved = false;
    this.down = false; this.hold = 0; this.idle = 999;
    this.velocity.x = this.velocity.y = 0;
  }

  /** fn(u, v, event) on every press, in uv. Returns an unsubscribe function. */
  onTap(fn) {
    this._taps.push(fn);
    return () => { const i = this._taps.indexOf(fn); if (i >= 0) this._taps.splice(i, 1); };
  }

  _store(e) {
    this.px.x = e.clientX; this.px.y = e.clientY;
    this._inside = e.pointerType === 'mouse' || e.pointerType === 'pen' || e.type === 'pointerdown' || this.down;
    this._seen = true;
    this._moved = true;
    this.fine = e.pointerType === 'mouse' || e.pointerType === 'pen';
  }

  /** dt: unscaled seconds. time: scaled seconds (the ghost is a pure function of it). */
  update(dt, time, width, height) {
    if (dt <= 0) return;
    this._size.w = width; this._size.h = height;
    const moved = this._moved;
    this._moved = false;
    if (moved) this.idle = 0; else this.idle += dt;
    if (this.down) this.hold += dt;

    if (this._seen) {
      this.raw.x = clamp(this.px.x / width);
      this.raw.y = clamp(1 - this.px.y / height);
    }

    // Velocity from real travel, clamped.
    const vx = clamp((this.px.x - this._lastPx.x) / dt, -5000, 5000);
    const vy = clamp((this.px.y - this._lastPx.y) / dt, -5000, 5000);
    this._lastPx.x = this.px.x; this._lastPx.y = this.px.y;
    this.velocity.x = moved ? vx : 0;
    this.velocity.y = moved ? vy : 0;
    const pxSpeed = Math.hypot(this.velocity.x, this.velocity.y);

    // Ghost: wakes after a quiet spell, and at once where no fine pointer exists.
    const wantGhost = this.ghostOn && (!this._seen || this.idle > (this.fine ? this.ghostAfter : 1.2)) ? 1 : 0;
    this.ghost = damp(this.ghost, wantGhost, wantGhost ? 0.03 : 0.2, dt);
    if (this.ghost < 0.001) this.ghost = 0;
    const gx = 0.5 + 0.27 * Math.sin(time * 0.37) + 0.08 * Math.sin(time * 0.91 + 1.3);
    const gy = 0.52 + 0.19 * Math.sin(time * 0.29 + 2.1) + 0.06 * Math.cos(time * 1.13);
    const tx = this.raw.x + (gx - this.raw.x) * this.ghost;
    const ty = this.raw.y + (gy - this.raw.y) * this.ghost;

    const beforeX = this.uv.x, beforeY = this.uv.y;
    this.uv.x = damp(this.uv.x, tx, this.smoothing, dt);
    this.uv.y = damp(this.uv.y, ty, this.smoothing, dt);
    if (Math.abs(this.uv.x - tx) < 1e-5) this.uv.x = tx;
    if (Math.abs(this.uv.y - ty) < 1e-5) this.uv.y = ty;
    this.ndc.x = this.uv.x * 2 - 1;
    this.ndc.y = this.uv.y * 2 - 1;

    // Speed: travel per second against the long side of the window, with decay.
    const fromInput = Math.min(pxSpeed / (Math.max(width, height) * 1.2), 1);
    const fromGhost = this.ghost * 0.12;
    this.speed = Math.max(this.speed * decay(0.85, dt), fromInput, fromGhost);
    if (this.speed < 0.001) this.speed = 0;

    const sx = this.uv.x - beforeX, sy = this.uv.y - beforeY;
    const len = Math.hypot(sx, sy);
    if (len > 1e-6) {
      this.direction.x = damp(this.direction.x, sx / len, 0.15, dt);
      this.direction.y = damp(this.direction.y, sy / len, 0.15, dt);
    }

    const here = this._seen && (this._inside || this.down) && this.idle < this.ghostAfter + 2 ? 1 : 0;
    const presenceBefore = this.presence;
    this.presence = damp(this.presence, Math.max(here, this.ghost * 0.7), 0.08, dt);
    if (this.presence < 0.001) this.presence = 0;

    // Still arriving, or still fading in or out: pointer effects must keep drawing.
    const settling = Math.abs(this.uv.x - tx) + Math.abs(this.uv.y - ty) > 3e-4 || Math.abs(this.presence - presenceBefore) > 1e-4;
    this.active = this.idle < this.sleepAfter || this.ghost > 0 || this.down || settling;
  }

  dispose() { this.stop(); this._taps.length = 0; }
}
