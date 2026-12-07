// Device tiers and adaptive quality.
//   tier 0  no WebGL2: static fallback
//   tier 1  phone or weak device
//   tier 2  mid
//   tier 3  full desktop
// Steps change resolution, tap counts and the pass set. They never change content.
//
// Levels: 0 full, then pixel ratio x0.8, x0.64, x0.5, x0.4 (blur-class passes off from level 1).
// Drawing cost scales with the pixel count, so one slow reading predicts every level:
// `estimate` is the slowest cost seen, in ms per frame at level 0. It is only raised by
// frames that were really slow, never by frames held at the display's beat.
//
//   start check  the first frames that draw the real scene. When the median of the last 8 frame
//                intervals is above 20 ms (or a quarter of them are while most frames miss the
//                display's beat), the level predicted to draw in 12 ms is taken at once, several
//                levels in one go if needed. It ends after 16 frames in a row at or under
//                20 ms, or after 4 s of drawn frames (stalls over 250 ms, such as a shader
//                compile, do not count).
//   running      a rolling window. Down when at least 30 frames average above 22 ms, or more
//                than 20% of them take over 20 ms while they are bound by drawing (spikes
//                between full-rate frames are script or layout work a smaller canvas would not
//                fix): to the level predicted to draw in 12 ms, read from the average of the
//                last 30 frames, at least one level. Up one level when 90 frames average below
//                12 ms (or hold the display's beat for four cooldowns with script time to spare)
//                and the estimate says the richer level still draws in 12 ms; or, whatever the
//                estimate, when 90% of the window has hit the display's beat without a break for
//                20 s (the load that set it is gone; the estimate starts again). At most two tries up, and
//                a 2.5 s cooldown after every change.

const SCALES = [1, 0.8, 0.64, 0.5, 0.4];
const MIN_DPR = 0.4;
// Frames right after a step are not read: the resize itself costs a frame or two.
const SETTLE_FRAMES = 3;

function hasWebGL2() {
  try {
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl2', { failIfMajorPerformanceCaveat: false });
    if (!gl) return false;
    const lose = gl.getExtension('WEBGL_lose_context');
    if (lose) lose.loseContext();
    return true;
  } catch (e) {
    return false;
  }
}

function median(list) {
  const a = list.slice().sort((x, y) => x - y), n = a.length;
  return n % 2 ? a[(n - 1) / 2] : (a[n / 2 - 1] + a[n / 2]) / 2;
}

export class Quality {
  /**
   * options: tier (force 0..3), post (true: the pass chain is on, which lowers the pixel-ratio cap),
   * adaptive (true), downAbove 22 (ms), upBelow 12 (ms), cooldown 2500 (ms), window 90 (frames),
   * downAfter 30 (frames before a running step down), target 12 (ms a chosen level should draw in),
   * start (true: the start check), startAbove 20 (ms), startFrames 8, startFor 4000 (ms).
   */
  constructor(options = {}) {
    this.options = options;
    this.post = options.post !== false;
    this.adaptive = options.adaptive !== false;
    this.downAbove = options.downAbove || 22;
    this.upBelow = options.upBelow || 12;
    this.cooldown = options.cooldown || 2500;
    this.window = options.window || 90;
    this.downAfter = Math.min(options.downAfter || 30, this.window);
    this.target = options.target || 12;
    this.startAbove = options.startAbove || 20;
    this.startFrames = options.startFrames || 8;
    this.startFor = options.startFor || 4000;

    this.tier = 3;
    this.touch = false;
    this.phone = false;         // drives uPhone: cheaper join path, phone framing
    this.reduced = false;
    this.hdr = true;            // half-float targets available
    this.level = 0;             // adaptive step, 0 = as detected
    this.levels = SCALES.length;
    this.locked = false;
    this.dprCap = 1.5;
    this.dpr = 1;
    this.blur = true;           // false: blur-class passes shrink or stop
    this.textureSize = 1024;
    this.starting = options.start !== false;   // the start check is still running
    this.estimate = 0;          // slowest cost seen, ms per frame at level 0 (0 = never slow)
    this.beat = Infinity;       // the display's beat: the shortest frame interval seen (ms)

    this._listeners = [];
    this._times = new Float32Array(this.window);
    this._count = 0;
    this._index = 0;
    this._sum = 0;
    this._changed = 0;          // clock time of the last level change (0 = none yet)
    this._settle = 0;
    this._upTries = 0;
    this._first = [];           // start check: the last few intervals
    this._firstFor = 0;         // start check: ms of frames read so far
    this._good = 0;
    this._fullSince = 0;        // when the current run of frames on the display's beat began
    this.average = 0;
    this.detect();
  }

  detect() {
    const o = this.options;
    const nav = typeof navigator !== 'undefined' ? navigator : {};
    const w = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const coarse = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
    const mobile = /Android|iPhone|iPad|iPod|Mobile/i.test(nav.userAgent || '') || (nav.maxTouchPoints > 1 && /Mac/i.test(nav.platform || ''));
    const cores = nav.hardwareConcurrency || 8;
    const memory = nav.deviceMemory || 8;
    this.touch = coarse || mobile;
    this.reduced = o.reduced != null ? !!o.reduced : (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches);

    let tier;
    if (o.tier != null) tier = o.tier;
    else if (!hasWebGL2()) tier = 0;
    else if (mobile || cores <= 4 || memory <= 4 || w < 450) tier = 1;
    else if (cores >= 8 && memory >= 8 && !coarse) tier = 3;
    else tier = 2;
    this.tier = tier;
    this.phone = tier === 1 || w < 768;
    this.textureSize = tier >= 3 ? 1024 : tier === 2 ? 512 : 256;
    this._apply();
    return this;
  }

  /** The pixel ratio a level draws at on this device. */
  dprAt(level) {
    const device = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    return Math.max(Math.min(device, this.dprCap) * SCALES[Math.max(0, Math.min(level, SCALES.length - 1))], MIN_DPR);
  }

  /** Predicted ms per frame at a level, from the estimate (0 when nothing was ever slow). */
  predict(level) { return this.estimate * (this.dprAt(level) / this.dprAt(0)) ** 2; }

  /** The best level the estimate allows: the first predicted to draw within `target` ms. */
  get ceiling() {
    if (!this.estimate) return 0;
    for (let l = 0; l < SCALES.length; l++) if (this.predict(l) <= this.target) return l;
    return SCALES.length - 1;
  }

  _apply() {
    this.dprCap = this.touch ? 1.25 : this.post ? 1.5 : 2;
    this.dpr = this.dprAt(this.level);
    this.blur = this.level === 0 && this.tier >= 2;
  }

  /** fn(quality) whenever tier, level or pixel ratio changes. */
  on(fn) {
    this._listeners.push(fn);
    return () => { const i = this._listeners.indexOf(fn); if (i >= 0) this._listeners.splice(i, 1); };
  }
  _emit() { for (const fn of this._listeners.slice()) fn(this); }

  /** Re-read the device pixel ratio (window moved to another screen, zoom). */
  refresh() {
    const before = this.dpr;
    this._apply();
    if (before !== this.dpr) this._emit();
  }

  /** Force an adaptive step: 0 = full, 1 = pixel ratio x0.8 and blur-class passes off, 2 to 4 = smaller again. */
  setLevel(level) {
    level = Math.max(0, Math.min(SCALES.length - 1, level));
    if (level === this.level) return;
    this.level = level;
    this._apply();
    this.reset();
    this._settle = SETTLE_FRAMES;
    this._emit();
  }

  /** Any frame interval, drawn or not: the shortest one seen is the display's beat. */
  seen(interval) { if (interval > 2 && interval < this.beat) this.beat = interval; }

  /** Stop automatic steps (tests, frame export). */
  lock(locked = true) { this.locked = locked; }

  /** Forget the rolling window. Called when the loop pauses so a hidden tab never reads as a slow device. */
  reset() { this._count = 0; this._index = 0; this._sum = 0; this._first.length = 0; this._good = 0; this._fullSince = 0; }

  /**
   * Feed one frame that drew the real scene. interval = milliseconds between frames,
   * work = milliseconds of script time this frame, now = a millisecond clock.
   */
  sample(interval, work, now) {
    this.seen(interval);
    if (!this.adaptive || this.locked || interval <= 0 || interval > 250) return;
    if (this._settle > 0) { this._settle--; return; }
    if (this.starting) { this._start(interval, now); return; }

    if (this._count === this.window) this._sum -= this._times[this._index];
    else this._count++;
    this._times[this._index] = interval;
    this._sum += interval;
    this._index = (this._index + 1) % this.window;
    this.average = this._sum / this._count;
    const since = this._changed ? now - this._changed : Infinity;
    if (since < this.cooldown) return;

    if (this._count >= this.downAfter && this.level < SCALES.length - 1) {
      // The last 30 frames: the room on screen now.
      const last = [];
      for (let i = 1; i <= this.downAfter; i++) last.push(this._times[(this._index - i + this.window) % this.window]);
      let over = 0, beat = this.beat;
      for (let i = 0; i < this._count; i++) { const x = this._times[i]; if (x > this.startAbove) over++; if (x < beat) beat = x; }
      // Many frames over 20 ms count only when they are bound by drawing (see _bound).
      if (this.average > this.downAbove || (over > this._count * 0.2 && this._bound(last, beat))) {
        this._slow(last.reduce((a, b) => a + b, 0) / last.length, now);
        return;
      }
    }
    if (this._count === this.window && this.level > 0 && this._upTries < 2) {
      // Frames off the display's beat are drawing-bound, so they measure the cost at this level too:
      // fold them into the estimate before asking whether the richer level would keep up.
      if (this._bound(Array.from(this._times), Math.min(this.beat, this._windowMin()))) {
        const pixels = (this.dprAt(this.level) / this.dprAt(0)) ** 2;
        this.estimate = Math.max(this.estimate, Math.round(this.average / pixels * 10) / 10);
      }
      // Frames on the display's beat without a break for eight cooldowns (20 s): the slowness that set the
      // estimate is gone (another app let go of the GPU, a heavy room was left). Try one level up and
      // let the next slow reading set the estimate again.
      const sorted = Array.from(this._times).sort((x, y) => x - y);
      const fullRate = sorted[Math.floor(sorted.length * 0.9)] <= Math.min(this.beat, sorted[0]) * 1.25 && work < 5;
      if (!fullRate) this._fullSince = 0;
      else if (!this._fullSince) this._fullSince = now;
      if (this._fullSince && now - this._fullSince >= this.cooldown * 8 && this.predict(this.level - 1) > this.target) {
        this._upTries++;
        this.estimate = 0;
        this._step(this.level - 1, now);
        return;
      }
      if (this.predict(this.level - 1) > this.target) return;
      // Fast enough to try the richer level again: clearly under the threshold,
      // or steady on the display's beat with script time to spare. Two tries at
      // most, and only to a level the estimate says keeps up, so quality never
      // flips back and forth.
      const steady = this.average < 17.5 && work < 5 && since > this.cooldown * 4;
      if (this.average < this.upBelow || steady) {
        this._upTries++;
        this._step(this.level - 1, now);
      }
    }
  }

  /**
   * Are these frames bound by drawing? Yes when most of them miss the display's beat, or when the
   * slow ones mostly took just two beats (a frame that barely misses on a 60 Hz screen). Long
   * spikes between frames at the full rate are script or layout work a smaller canvas would not fix.
   */
  _bound(list, beat) {
    if (!(beat < Infinity)) return true;
    if (median(list) > beat * 1.25) return true;
    let slow = 0, near = 0;
    for (const x of list) if (x > this.startAbove) { slow++; if (x <= beat * 2.2) near++; }
    return slow > 0 && near >= slow * 0.75;
  }

  _windowMin() { let m = Infinity; for (let i = 0; i < this._count; i++) if (this._times[i] < m) m = this._times[i]; return m; }

  /** The start check: jump straight to a level that keeps up, from the median of the first frames. */
  _start(interval, now) {
    this._firstFor += interval;
    const list = this._first;
    list.push(interval);
    if (list.length > this.startFrames) list.shift();
    this.average = list.reduce((a, b) => a + b, 0) / list.length;
    if (this._firstFor > this.startFor) { this._end(); return; }
    if (list.length < this.startFrames) return;
    const sorted = list.slice().sort((a, b) => a - b), n = sorted.length;
    const m = median(sorted), high = sorted[Math.floor(n * 0.75)];
    // Slow: most frames over 20 ms, or a quarter of them while most frames miss the display's beat
    // (a canvas that takes two or three beats a frame, which a smaller canvas does fix).
    const slow = m > this.startAbove || (high > this.startAbove && this._bound(sorted, Math.min(this.beat, sorted[0])));
    if (!slow) {
      if (++this._good >= this.startFrames * 2) this._end();
      return;
    }
    this._good = 0;
    // The cost: the larger of the median and the mean without the slowest frame (one stall must not decide it).
    const trimmed = sorted.slice(0, n - 1).reduce((a, b) => a + b, 0) / (n - 1);
    if (this.level < SCALES.length - 1) this._slow(Math.max(m, trimmed), now);
  }

  /** A slow reading of `ms` per frame at this level: raise the estimate and step down to a level that keeps up. */
  _slow(ms, now) {
    const pixels = (this.dprAt(this.level) / this.dprAt(0)) ** 2;
    this.estimate = Math.max(this.estimate, Math.round(ms / pixels * 10) / 10);
    this._step(Math.max(this.level + 1, this.ceiling), now);
  }

  _end() {
    this.starting = false;
    this._count = 0; this._index = 0; this._sum = 0;
  }

  _step(level, now) {
    this.setLevel(level);
    this._changed = now;
  }
}
