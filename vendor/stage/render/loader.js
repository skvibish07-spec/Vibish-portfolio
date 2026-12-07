// Loader: warm-up, the readiness gate, and the reveal.
//
// The scene renders from the first frame its shaders are ready; the loader is
// a look applied to it inside the final pass. Wipe A (paper clears to a line
// drawing of the real first frame) starts as soon as a frame exists. Wipe B
// (the drawing becomes the picture) waits for the gate: rooms built, shaders
// compiled and run once, fonts loaded, textures uploaded, anything passed to
// wait(). Every wait has a deadline, so the page can never stay hidden.

import { bezier, clamp } from '../core/clock.js';

const timeout = (ms) => new Promise((resolve) => setTimeout(resolve, ms, 'timeout'));
const frame = () => new Promise((resolve) => requestAnimationFrame(() => resolve()));

export const LOADER_DEFAULTS = {
  compileTimeout: 1200,   // ms a room may take to compile before we go on
  gateTimeout: 5000,      // ms before the reveal starts whatever is still loading
  guardTimeout: 8000,     // ms after navigation when hidden content is shown whatever happens
  sketch: 1.1,            // s, wipe A
  reveal: 1.4,            // s, wipe B
  repeat: 0.5,            // duration factor on later loads in the same browser session
  sessionKey: 'stage-seen',
};

export class Loader {
  constructor(stage, options = {}) {
    this.stage = stage;
    this.options = { ...LOADER_DEFAULTS, ...options };
    this.a = 0;                 // wipe A progress
    this.b = 0;                 // wipe B progress
    this.phase = 'idle';        // idle | waiting | sketch | reveal | done
    this.ready = false;         // the gate has passed
    this.warmed = false;
    this.busy = 0;              // frames whose interval holds warm-up work (adaptive quality skips them)
    this.timedOut = false;
    this._waits = [];
    this._ta = 0;
    this._tb = 0;
    this._scale = 1;
    this._curve = bezier(...stage.motion.wipe);
    this.done = new Promise((resolve) => { this._done = resolve; });
  }

  /** Add something the reveal must wait for (a texture, a fetch). It still obeys the gate deadline. */
  wait(promise) {
    this._waits.push(Promise.resolve(promise).catch(() => {}));
    return promise;
  }

  /**
   * Compile every material by drawing one real frame of each room off screen.
   * The first room on screen is compiled first; then all other rooms are
   * handed to the browser's shader compiler at once (in parallel where
   * KHR_parallel_shader_compile allows), in the order the film shows them.
   * A room counts as compiling until its programs are ready; the pipeline
   * draws it as its background colour meanwhile instead of stalling the loop
   * on the compile. Each room is then drawn once off screen as soon
   * as it is ready: make everything visible, render, restore. A room still
   * compiling after compileTimeout is passed over and drawn after the others.
   * Then every engine program (joins, bloom, both final passes) runs once.
   */
  async warm() {
    const stage = this.stage, r = stage.renderer, pipeline = stage.pipeline;
    const rooms = Loader.order(stage);
    const ctx = { renderer: r, stage, pipeline, signals: stage.signals, state: null, width: pipeline.width, height: pipeline.height, frame: null };
    const reveal = (room, fn) => {
      const hidden = [];
      room.scene.traverse((o) => { if (o.visible === false) { hidden.push(o); o.visible = true; } });
      try { return fn(); } finally { for (const o of hidden) o.visible = false; }
    };
    const compiles = new Map();
    const compile = (room) => {
      this.busy = 2;
      let job;
      try { job = reveal(room, () => r.compileAsync(room.scene, room.camera)); } catch (e) { job = Promise.resolve(); }
      compiles.set(room, Promise.resolve(job).catch(() => {}).then(() => { room.compiling = false; stage.invalidate(2); }));
    };
    if (r.compileAsync && rooms.length) {
      for (const room of rooms) room.compiling = true;
      // The first room goes alone, so the picture is not queued behind rooms far down the film.
      compile(rooms[0]);
      await Promise.race([compiles.get(rooms[0]), timeout(this.options.compileTimeout)]);
      for (const room of rooms.slice(1)) compile(room);
    }
    const draw = (room) => {
      const had = !!room.target;
      const target = pipeline.acquire(room);
      reveal(room, () => {
        if (room.api.render) { ctx.target = target; ctx.room = room; ctx.next = null; ctx.clear = () => pipeline.clear(target, room.background); room.api.render(ctx); }
        else { pipeline.clear(target, room.background); r.render(room.scene, room.camera); }
      });
      if (!had && !room.active) pipeline.release(room);
      this.busy = 2;              // this draw and any compile it forced sit inside the next frame's interval
      // Wipe A may start once the first room has drawn a real frame.
      if (this.phase === 'waiting') this.phase = 'sketch';
    };
    const later = [];
    for (const room of rooms) {
      if (stage.isStatic) return;
      const job = compiles.get(room);
      // The first room is the picture itself, so it is always waited for (the gate keeps its own deadline).
      if (job) await (room === rooms[0] ? job : Promise.race([job, timeout(this.options.compileTimeout)]));
      if (stage.isStatic) return;
      if (room.compiling) { later.push(room); continue; }
      draw(room);
      await frame();              // one room per frame, so uploads never pile into one frame
    }
    for (const room of later) {
      await compiles.get(room);
      if (stage.isStatic) return;
      draw(room);
      await frame();
    }
    const defs = new Set([stage.join]);
    for (const ch of stage.chapters.list) if (ch.join) defs.add(ch.join);
    pipeline.warm([...defs]);
    stage.mirror.warm(r, pipeline.scratch());
    r.setRenderTarget(null);
    this.busy = 2;
    this.warmed = true;
    stage.invalidate(3);
  }

  /** Rooms in the order the film first shows them; rooms no chapter names come last. */
  static order(stage) {
    const out = [];
    for (const ch of stage.chapters.list) if (ch.shown && !out.includes(ch.shown)) out.push(ch.shown);
    for (const room of stage.chapters.rooms.values()) if (!out.includes(room)) out.push(room);
    return out;
  }

  /** Run the whole start-up. Resolves when the reveal has finished. */
  async run() {
    const stage = this.stage, o = this.options;
    this.phase = 'waiting';
    let seen = false;
    try { seen = sessionStorage.getItem(o.sessionKey) === '1'; sessionStorage.setItem(o.sessionKey, '1'); } catch (e) { /* storage may be blocked */ }
    this._scale = seen ? o.repeat : 1;
    if (stage.quality.reduced) this._scale = 0.3;

    const fonts = document.fonts && document.fonts.ready ? document.fonts.ready.then(() => { stage.mirror.measure(); }) : Promise.resolve();
    const warm = this.warm();
    const gate = Promise.all([warm, fonts, ...this._waits]);
    const result = await Promise.race([gate, timeout(o.gateTimeout)]);
    this.timedOut = result === 'timeout';
    if (stage.isStatic) { this._finish(); return this.done; }
    this.ready = true;
    if (this.phase === 'waiting') this.phase = 'sketch';
    stage.emit('ready', { timedOut: this.timedOut });
    return this.done;
  }

  /** Called by the stage every frame with unscaled seconds. */
  update(dt) {
    if (this.phase === 'done' || this.phase === 'idle') return false;
    const o = this.options, pipeline = this.stage.pipeline;
    if (this.phase === 'sketch' || this.phase === 'reveal') {
      this._ta = Math.min(this._ta + dt / (o.sketch * this._scale), 1);
      this.a = this._curve(this._ta);
    }
    // B starts when the gate has passed and A is well under way.
    if (this.ready && this.phase === 'sketch' && this._ta > 0.55) {
      this.phase = 'reveal';
      this.stage._onReveal();
    }
    if (this.phase === 'reveal') {
      this._tb = Math.min(this._tb + dt / (o.reveal * this._scale), 1);
      this.b = this._curve(this._tb);
      if (this._tb >= 1 && this._ta >= 1) this._finish();
    }
    pipeline.reveal.a = clamp(this.a);
    pipeline.reveal.b = clamp(this.b);
    return true;
  }

  /** Skip straight to the finished state. */
  skip() { this._finish(); }

  _finish() {
    if (this.phase === 'done') return;
    const wasRevealing = this.phase === 'reveal';
    this.phase = 'done';
    this.a = this.b = 1;
    const pipeline = this.stage.pipeline;
    if (pipeline) { pipeline.reveal.a = pipeline.reveal.b = 1; pipeline.reveal.active = false; }
    if (!wasRevealing) this.stage._onReveal();
    this.stage.invalidate(2);
    this._done();
  }
}
