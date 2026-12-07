// Sitepeel Stage: one film on one stage.
// Entry point. A site imports this file only. See STAGE-API.md.

import { WebGLRenderer, LinearSRGBColorSpace, NoToneMapping } from './lib/three.module.min.js';
import {
  Clock, clamp, lerp, damp, decay, smoothing, range, between, stepTime, wrap, attackRelease, spring, bezier, ease,
} from './core/clock.js';
import { createScroll } from './core/scroll.js';
import { Signals, sceneColor, shadeOf } from './core/signals.js';
import { Pointer } from './core/pointer.js';
import { Quality } from './core/quality.js';
import { Chapters, Rig } from './core/chapters.js';
import { Mirror, mirrorMaterial, coverScale, pixelCamera, MIRROR_VERTEX } from './core/mirror.js';
import { Pipeline, FINISH_DEFAULTS } from './render/pipeline.js';
import { Bloom } from './render/bloom.js';
import { createNoise } from './render/noise.js';
import { CHUNK, TONE_KNEE, stockGlow } from './render/chunks.js';
import { Loader, LOADER_DEFAULTS } from './render/loader.js';
import { joins, defineJoin, slantedCut, fadeThroughColour } from './joins/index.js';
import { materials } from './materials/index.js';
import { pictures } from './pictures/index.js';
import { text } from './text/index.js';
import { field } from './field/index.js';
import { particles } from './particles/index.js';

export const VERSION = '0.1.0';

export const MOTION_DEFAULTS = { curve: [0.16, 1, 0.3, 1], wipe: [0.76, 0, 0.24, 1], durations: [0.3, 0.8, 1.2], stagger: 0.08 };

const now = () => performance.now();

export class Stage {
  /**
   * options:
   *   scroll   'page' | 'film' | 'virtual'                          default 'page'
   *   palette  { paper, ink, accent, shade: 'auto', fog: 'paper' }
   *   motion   { curve, wipe, durations: [short, mid, long], stagger }
   *   join     the site's signature join                            default joins.fadeThroughColour()
   *   lens     the site's one picture treatment (read by the pictures module)
   *   field    'paint' | 'fluid' | false: the shared pointer field (unset: made when a reader first asks for it)
   *   finish   { grain, vignette, fringe, bloom, bend, exposure }
   *   quality  { tier, adaptive, downAbove, upBelow, cooldown }
   *   pointer  { smoothing, ghost, ghostAfter }
   *   scrollOptions { lerp, wheel, smooth, drag }
   *   loader   { gateTimeout, compileTimeout, sketch, reveal }
   *   snap     false | true (glide to the nearest chapter start after scrolling stops)
   *   ambientRate 0 (display rate) | 30 (cap the loop while only ambient motion is on screen)
   *   cssVars  true (publish --stage-scroll, --stage-velocity and per-section --p)
   *   shell, canvas  existing elements to use
   *   debug    force the debug panel on (otherwise only with #debug in the address)
   */
  constructor(options = {}) {
    this.options = options;
    this.started = false;
    this.isStatic = false;
    this.disposed = false;
    this.failure = null;

    const query = typeof location !== 'undefined' ? location.search : '';
    const qualityOptions = { ...(options.quality || {}) };
    if (/[?&]nogl\b/.test(query)) qualityOptions.tier = 0;        // test hook: take the static path
    this.quality = new Quality(qualityOptions);
    const reduced = this.quality.reduced;

    this.motion = { ...MOTION_DEFAULTS, ...(options.motion || {}) };
    this.motion.ease = bezier(...this.motion.curve);
    this.motion.wipeEase = bezier(...this.motion.wipe);
    this.amplitude = reduced ? 0.25 : 1;                          // modules multiply ambient motion by this

    this.signals = new Signals(options.palette);
    this.signals.cssVars = options.cssVars !== false;
    this.clock = new Clock();
    if (reduced) { this.clock.timeScale = 0; this.clock.time = 4; }
    this.pointer = new Pointer({ reduced, ...(options.pointer || {}) });
    this.scroll = createScroll(options.scroll || 'page', { reduced, touch: this.quality.touch, ...(options.scrollOptions || {}) });
    this.chapters = new Chapters(this);
    this.mirror = new Mirror(this);
    this.join = options.join || fadeThroughColour();
    this.lens = options.lens || null;
    this.field = null;                                            // the shared pointer field, once made (field/field.js)
    this.loader = new Loader(this, options.loader);

    this.renderer = null;
    this.pipeline = null;
    this.noise = null;
    this.shell = null;
    this.canvas = null;
    this.debug = null;
    this.size = { width: 1, height: 1, svh: 1, dpr: 1, aspect: 1, pixelWidth: 1, pixelHeight: 1 };
    // Raw per-frame numbers (the debug panel reads these). report() is the stable shape for tools.
    this.frameStats = {
      frame: 0, ms: 0, interval: 0, average: 0, draws: 0, triangles: 0, binds: 0, passes: [], rooms: [], chapter: '', progress: 0,
      join: null, quiet: 0, rendered: false, skipped: 0, tier: this.quality.tier, dpr: 1, level: 0,
    };
    this.frozen = false;

    this._events = new Map();
    this._live = new Set();
    this._forced = 4;
    this._off = [];
    this._resizeTimer = 0;
    this._lastLayout = '';
    this._frame = 0;
    this._t0 = 0;
    this._createdShell = false;

    const root = document.documentElement.style;
    const m = this.motion;
    root.setProperty('--stage-curve', `cubic-bezier(${m.curve.join(',')})`);
    root.setProperty('--stage-wipe', `cubic-bezier(${m.wipe.join(',')})`);
    m.durations.forEach((d, i) => root.setProperty(`--stage-d${i + 1}`, `${d}s`));
    root.setProperty('--stage-stagger', `${m.stagger}s`);

    // The handle scoring tools and tests read. See STAGE-API.md, "Reading the stage from outside".
    if (typeof window !== 'undefined') {
      window.__stage = {
        stage: this,
        version: VERSION,
        stats: () => this.report(),
        marks: () => this.chapters.marks(),
        settle: (timeout) => this.settle(timeout),
        freeze: (on) => this.freeze(on),
        capture: (type, quality) => this.capture(type, quality),
      };
    }
  }

  // ---- authoring ---------------------------------------------------------

  /**
   * Define a room. builder({ scene, camera, rig, signals, stage, quality, renderer, size, room })
   * runs once and may be async. It returns any of:
   *   scrub(p, phases, ctx)  pure function of chapter progress (0..1); phases already remapped to 0..1
   *   update(dt, t)          ambient motion and simulations only
   *   resize(size)           after a size change
   *   enter() / leave()      the room became live / stopped being live
   *   render(ctx)            take over drawing: call ctx.clear(), then draw into ctx.target
   *   teardown()             dispose what the builder made
   * options: { background: 'paper' | 'ink' | 'accent' | 'fog' | css colour, fov, hfov, near, far, sway, orbit, ambient }
   */
  room(name, builder, options) { this.chapters.addRoom(name, builder, options); return this; }

  /**
   * Define a chapter, in film order. It binds to <section data-chapter="id">.
   * options: { room, length, pin, phases, join, joinLength, still }
   *   room        room name, or null for a DOM chapter (the previous room is shown in its quiet state)
   *   length      viewport heights; omit to use the section's own height
   *   pin         true: sticky stage, progress covers the hold, the release is the join out
   *   phases      { name: [from, to] } sub-ranges of progress
   *   join        a join for the boundary INTO this chapter (default: the stage's signature join)
   *   joinLength  viewport heights the join into this chapter takes (default 1)
   *   still       progress held under reduced motion (default 0.5)
   */
  chapter(id, options) { this.chapters.addChapter(id, options); return this; }

  /** Bind a DOM element to a shader plane. Same as stage.mirror.add. */
  bind(element, material, options) { return this.mirror.add(element, material, options); }

  /** Make the reveal wait for something (it still obeys the gate deadline). */
  wait(promise) { return this.loader.wait(promise); }

  /**
   * Run fn(dt, t) on the stage clock. options: { rate: 0 | 60 | 30 | 10, order, room, chapter }.
   * With room or chapter it is skipped whenever that room or chapter is not live.
   */
  onFrame(fn, options = {}) {
    let when = options.when || null;
    if (options.room) { const room = this.chapters.rooms.get(options.room); when = () => !!room && room.active; }
    if (options.chapter) { const id = options.chapter; when = () => { const s = this.chapters.state; return !!s && (s.chapter.id === id || (s.join && s.next && s.next.id === id)); }; }
    return this.clock.on(fn, { rate: options.rate || 0, order: options.order || 0, when });
  }

  on(type, fn) {
    if (!this._events.has(type)) this._events.set(type, []);
    this._events.get(type).push(fn);
    return () => { const l = this._events.get(type); const i = l.indexOf(fn); if (i >= 0) l.splice(i, 1); };
  }
  emit(type, detail) {
    const l = this._events.get(type);
    if (l) for (const fn of l.slice()) fn(detail);
  }

  /** Ask for frames even if nothing is moving (after changing a uniform by hand). */
  invalidate(frames = 1) { this._forced = Math.max(this._forced, frames); }

  /** Scroll to a chapter. options: { immediate, duration, ease, offset (0..1 of the chapter) }. */
  goTo(id, options = {}) {
    const ch = this.chapters.byId.get(id);
    if (!ch) return;
    this.scroll.scrollTo(ch.start + (ch.end - ch.start) * (options.offset || 0) + 1, options);
  }

  /** Number of light objects in all rooms. The engine is light-free by design; the gate reads this. */
  get lights() { return this.chapters.lights; }

  // ---- start -------------------------------------------------------------

  /** Build, warm and reveal. Resolves when the reveal has finished, or at once on the static path. */
  async start() {
    if (this.started) return this;
    this.started = true;
    const root = document.documentElement;
    try {
      pictures.attach(this);                                      // data-stage elements; the lens goes live
      text.attach(this);                                          // data-text elements
      if (this.quality.tier === 0) throw new Error('WebGL2 is not available');
      this._mount();
      await this.chapters.build();
      if (this.isStatic) return this;
      root.classList.add('stage-on', 'stage-' + this.scroll.mode);
      this._layout(true);
      this._listen();
      // Take the first-paint guard off and raise the loader in the same tick.
      root.classList.add('stage-loading');
      root.classList.remove('stage-guard');
      const left = Math.max(this.loader.options.guardTimeout - now(), 0);
      this._guardTimer = setTimeout(() => this._onReveal(), left);
      this._off.push(this.clock.on(() => this._advance(), { order: -100 }));
      this._off.push(this.clock.on(() => this._draw(), { order: 100 }));
      this.clock.onResume(() => { this.scroll.target = this.scroll.y; this.quality.reset(); this.invalidate(2); });
      this.clock.start();
      if (this.options.debug || /debug/.test(location.hash)) {
        import('./debug/panel.js').then((m) => { if (!this.disposed) this.debug = m.mount(this); }).catch(() => {});
      }
      await this.loader.run();
    } catch (error) {
      this.fail(error);
    }
    return this;
  }

  _mount() {
    const o = this.options;
    let shell = o.shell || document.querySelector('.stage-shell');
    if (!shell) {
      shell = document.createElement('div');
      shell.className = 'stage-shell';
      shell.setAttribute('aria-hidden', 'true');
      document.body.insertBefore(shell, document.body.firstChild);
      this._createdShell = true;
    }
    let canvas = o.canvas || shell.querySelector('canvas');
    if (!canvas) { canvas = document.createElement('canvas'); shell.appendChild(canvas); }
    const probe = document.createElement('div');
    probe.className = 'stage-probe';
    shell.appendChild(probe);
    this.shell = shell; this.canvas = canvas; this._probe = probe;

    // Post chain is always on, so the canvas itself needs no antialias, alpha, depth or stencil.
    const renderer = new WebGLRenderer({
      canvas, antialias: false, alpha: false, depth: false, stencil: false,
      powerPreference: this.quality.tier <= 1 ? 'low-power' : 'high-performance',
    });
    renderer.autoClear = false;
    renderer.info.autoReset = false;
    renderer.outputColorSpace = LinearSRGBColorSpace;   // the final pass encodes for the display itself
    renderer.toneMapping = NoToneMapping;               // tone mapping happens once, in the final pass
    renderer.setClearColor(0x000000, 0);
    renderer.debug.onShaderError = (gl, program, vs, fs) => {
      console.error('[stage] shader failed to compile\n' + (gl.getProgramInfoLog(program) || '') + '\n' + (gl.getShaderInfoLog(vs) || '') + '\n' + (gl.getShaderInfoLog(fs) || ''));
      setTimeout(() => this.fail(new Error('A shader failed to compile')), 0);
    };
    this._onLost = (e) => { e.preventDefault(); this.fail(new Error('The WebGL context was lost')); };
    canvas.addEventListener('webglcontextlost', this._onLost);
    this.renderer = renderer;
    this.quality.hdr = renderer.extensions.has('EXT_color_buffer_float') || renderer.extensions.has('EXT_color_buffer_half_float');

    this.noise = createNoise(renderer);
    this.signals.set('uBlueNoise', this.noise.blue);
    this.signals.set('uNoise', this.noise.tile);
    this.pipeline = new Pipeline(this);
    field.mount(this);                                            // the pointer field asked for in the options, or by an early reader
    this._off.push(this.quality.on(() => this._applyQuality()));

    if (this.scroll.mode === 'virtual') {
      const bar = document.createElement('div');
      bar.className = 'stage-progress';
      bar.setAttribute('aria-hidden', 'true');
      bar.appendChild(document.createElement('i'));
      document.body.appendChild(bar);
      this._bar = bar;
    }
  }

  _listen() {
    const relayout = () => {
      clearTimeout(this._resizeTimer);
      this._resizeTimer = setTimeout(() => { if (!this.isStatic && !this.disposed) { this.quality.refresh(); this._layout(false); } }, 200);
    };
    if (typeof ResizeObserver === 'function') {
      // Size comes from the shell, and from the body so a reflow that changes the film length is seen too.
      const ro = new ResizeObserver(relayout);
      ro.observe(this.shell);
      ro.observe(document.body);
      this._off.push(() => ro.disconnect());
    }
    window.addEventListener('resize', relayout);
    this._off.push(() => window.removeEventListener('resize', relayout));
  }

  _anchor() {
    const s = this.chapters.state;
    if (!s) return null;
    const c = s.chapter;
    return { id: c.id, t: c.end > c.start ? clamp((this.scroll.y - c.start) / (c.end - c.start)) : 0 };
  }

  /** Measure everything. Identical sizes are ignored so targets are never rebuilt for nothing. */
  _layout(first) {
    const shell = this.shell;
    const width = Math.max(shell.clientWidth, 1), height = Math.max(shell.clientHeight, 1);
    const svh = this._probe.offsetHeight || window.innerHeight;
    const key = [width, height, svh, this.quality.dpr, document.documentElement.scrollHeight, window.innerHeight].join(',');
    if (!first && key === this._lastLayout) return;
    const keep = first ? null : this._anchor();

    const size = this.size;
    size.width = width; size.height = height; size.svh = svh; size.aspect = width / height; size.dpr = this.quality.dpr;
    this.pipeline.setSize(width, height, this.quality.dpr);
    size.pixelWidth = this.pipeline.width; size.pixelHeight = this.pipeline.height;
    const narrow = this.quality.phone || width < 768;
    this.signals.uniforms.uPhone.value = narrow ? 1 : 0;
    this.signals.uniforms.uTier.value = this.quality.tier;
    this.signals.uniforms.uReduced.value = this.quality.reduced ? 1 : 0;
    for (const room of this.chapters.rooms.values()) {
      room.rig.resize(size.aspect, narrow);
      if (room.api.resize) room.api.resize(size);
    }
    this.mirror.resize(width, height);
    const limit = this.chapters.layout();
    this.scroll.resize(limit, svh);
    this.mirror.measure();
    if (keep) {
      // Same place in the film after the page has changed shape.
      const ch = this.chapters.byId.get(keep.id);
      const y = ch ? ch.start + (ch.end - ch.start) * keep.t : this.scroll.y;
      if (Math.abs(y - this.scroll.y) > 1) this.scroll.jump(y);
    }
    this._lastLayout = [width, height, svh, this.quality.dpr, document.documentElement.scrollHeight, window.innerHeight].join(',');
    this.invalidate(3);
    this.emit('resize', size);
  }

  _applyQuality() {
    if (!this.pipeline || this.isStatic) return;
    const size = this.size;
    this.pipeline.setSize(size.width, size.height, this.quality.dpr);
    size.dpr = this.quality.dpr; size.pixelWidth = this.pipeline.width; size.pixelHeight = this.pipeline.height;
    this._lastLayout = '';
    this.invalidate(3);
    this.emit('quality', this.quality);
  }

  /** Called when wipe B starts: input attaches now, and the words arrive with the picture. */
  _onReveal() {
    if (this._revealed) return;
    this._revealed = true;
    clearTimeout(this._guardTimer);
    const root = document.documentElement;
    root.classList.add('stage-ready');
    root.classList.remove('stage-loading', 'stage-guard');
    if (!this.isStatic) { this.scroll.start(); this.pointer.start(); }
  }

  // ---- the frame ---------------------------------------------------------

  // Order -100: input, scroll, progress, signals, rooms. Module listeners (order 0) run after this.
  _advance() {
    const clock = this.clock, dt = clock.rawDt, sdt = clock.dt, t = clock.time;
    this._t0 = now();
    const size = this.size, pointer = this.pointer, scroll = this.scroll, pipeline = this.pipeline;

    pointer.update(dt, t, size.width, size.height);
    scroll.update(dt);
    if (this.options.snap && scroll.idle > 0.5 && !this.quality.reduced) this._snap();
    const state = this.chapters.update(scroll.y);

    // Rooms go live and stop being live here. Only live rooms hold a target or run anything.
    const live = this._live;
    const a = state && state.a && state.a.room ? state.a : null;
    const b = state && state.b && state.b.room ? state.b : null;
    for (const room of live) {
      if ((a && a.room === room) || (b && b.room === room)) continue;
      live.delete(room);
      room.active = false;
      if (room.api.leave) room.api.leave();
      pipeline.release(room);
    }
    for (const entry of [a, b]) {
      if (!entry || live.has(entry.room)) continue;
      live.add(entry.room);
      entry.room.active = true;
      pipeline.acquire(entry.room);
      if (entry.room.api.enter) entry.room.api.enter();
    }

    const u = this.signals.uniforms, reduced = this.quality.reduced;
    u.uTime.value = t;
    u.uDt.value = sdt;
    if (clock.timeScale > 0) this._frame = (this._frame + 1) % 4096;
    u.uFrame.value = this._frame;
    u.uScroll.value = scroll.progress;
    u.uVelocity.value = reduced ? 0 : scroll.velocity;
    u.uPointer.value.set(pointer.uv.x, pointer.uv.y);
    u.uPointerNdc.value.set(pointer.ndc.x, pointer.ndc.y);
    u.uPointerSpeed.value = pointer.speed;
    u.uPointerPresence.value = pointer.presence;
    const sig = this.signals;
    sig.cssVar('--stage-scroll', scroll.progress, 4);
    sig.cssVar('--stage-velocity', u.uVelocity.value, 3);

    for (const entry of [a, b]) {
      if (!entry) continue;
      const room = entry.room, api = room.api;
      room.progress = entry.progress;
      if (api.scrub) {
        api.scrub(entry.progress, entry.phases || {}, {
          id: entry.chapter ? entry.chapter.id : null, index: entry.chapter ? entry.chapter.index : -1,
          enter: entry.enter, leave: entry.leave, quiet: entry.quiet,
          velocity: u.uVelocity.value, direction: scroll.direction, film: scroll.progress,
        });
      }
      if (api.update) api.update(sdt, t);
      room.rig.update(dt, pointer, this.amplitude);
    }

    this.loader.update(dt);
    const cap = this.options.ambientRate || 0;
    if (cap) clock.cap = scroll.moving || pointer.idle < pointer.sleepAfter || this.loader.phase !== 'done' || this._forced > 0 ? 0 : cap;
  }

  _snap() {
    const scroll = this.scroll, vh = this.size.svh;
    let best = null, gap = vh * 0.3;
    for (const ch of this.chapters.list) {
      const d = Math.abs(ch.start - scroll.y);
      if (d > 1 && d < gap) { gap = d; best = ch.start; }
    }
    if (best != null) scroll.scrollTo(best, { duration: 0.9, ease: ease.outQuart });
  }

  // Order 100: planes, render, measure.
  _draw() {
    if (this.isStatic) return;
    const scroll = this.scroll, state = this.chapters.state, stats = this.frameStats, clock = this.clock;
    this.mirror.update(scroll.dom != null ? scroll.dom : scroll.y);
    let ambient = false, swaying = false;
    for (const room of this._live) { if (room.ambient) ambient = true; if (room.rig.moving) swaying = true; }
    // Planes that change with time (a playing video, drifting mist) count as ambient too; modules set mirror.ambient.
    ambient = (ambient || this.mirror.ambient > 0) && clock.timeScale > 0;
    const busy = scroll.moving || this.pointer.active || swaying || this.loader.phase !== 'done' || this._forced > 0 || ambient;
    // At rest: the scroll has arrived and the reveal is over. When frozen, the pointer and sway must have settled too.
    this.resting = !scroll.moving && this.loader.phase === 'done' && this._forced <= 0 && (!this.frozen || (!this.pointer.active && !swaying));
    // One more frame after everything stops, so the picture at rest is drawn from values at rest.
    const draw = busy || this._wasBusy;
    this._wasBusy = busy;
    stats.rendered = draw;
    if (draw) {
      if (this._forced > 0) this._forced--;
      this._render(state);
    } else {
      stats.skipped++;
    }
    const ms = now() - this._t0;
    stats.frame = clock.frame;
    stats.ms = ms;
    stats.interval = clock.interval;
    stats.average = stats.average ? stats.average + (clock.interval - stats.average) * 0.1 : clock.interval;
    stats.tier = this.quality.tier;
    stats.dpr = this.quality.dpr;
    stats.level = this.quality.level;
    if (state) {
      stats.chapter = state.chapter.id;
      stats.progress = state.chapter.p;
      stats.join = state.join ? { name: state.join.def.name, p: state.join.p, from: state.join.from.id, to: state.join.to.id } : null;
      stats.quiet = state.a ? state.a.quiet : 0;
    }
    // Only frames that drew the real scene teach adaptive quality: not a room held while it compiles,
    // and not an interval that holds the loader's warm-up work (a room drawn off screen, a compile).
    this.quality.seen(clock.interval);
    if (this.loader.busy > 0) this.loader.busy--;
    else if (!clock.cap && busy && draw && !this.pipeline.held) this.quality.sample(clock.interval, ms, now());
    if (this._bar) this._bar.firstChild.style.transform = `scaleY(${scroll.progress.toFixed(4)})`;
    if (this.debug) this.debug.update();
  }

  _render(state) {
    const stats = this.frameStats, info = this.renderer.info;
    const passes = this.pipeline.render(state);
    stats.draws = info.render.calls;
    stats.triangles = info.render.triangles;
    stats.binds = this.pipeline.binds;
    stats.passes = passes.slice();
    stats.rooms = passes.filter((p) => p.startsWith('room:')).map((p) => p.slice(5));
  }

  /** Draw the current state now and return the canvas as a PNG data URL (tests, stills, posters). */
  capture(type = 'image/png', quality) {
    if (this.isStatic || !this.pipeline) return null;
    this.mirror.update(this.scroll.dom != null ? this.scroll.dom : this.scroll.y);
    this._render(this.chapters.state);
    return this.canvas.toDataURL(type, quality);
  }

  /**
   * The numbers a scoring tool reads (also at window.__stage.stats()).
   * draws, targetBinds and passes describe the last frame that was drawn.
   */
  report() {
    const s = this.frameStats, q = this.quality;
    const round = (x, d = 3) => Math.round(x * 10 ** d) / 10 ** d;
    return {
      lights: this.lights,
      rooms: this.chapters.rooms.size,
      activeRooms: this._live.size,
      roomsDrawn: s.rooms.slice(),
      passes: s.passes.slice(),
      draws: s.draws,
      triangles: s.triangles,
      targetBinds: s.binds,
      frameMs: round(s.average || s.interval, 2),
      workMs: round(s.ms, 2),
      tier: q.tier,
      chapter: s.chapter,
      progress: round(s.progress, 4),
      join: s.join ? { name: s.join.name, from: s.join.from, to: s.join.to, progress: round(s.join.p, 4) } : null,
      quiet: round(s.quiet, 3),
      scroll: round(this.scroll.progress, 4),
      dpr: round(q.dpr, 3),
      level: q.level,
      quality: { starting: q.starting, estimate: q.estimate, ceiling: q.ceiling, held: this.pipeline ? this.pipeline.held : 0 },
      reduced: q.reduced,
      phone: q.phone,
      width: this.size.pixelWidth,
      height: this.size.pixelHeight,
      drawing: s.rendered,
      loader: this.loader.phase,
      static: this.isStatic,
      frozen: this.frozen,
      version: VERSION,
    };
  }

  /**
   * Hold everything that moves by itself: time, the ghost pointer and adaptive
   * quality. Scroll and scrub still work, so the same scroll position always
   * gives the same frame. For tests, stills and frame export.
   */
  freeze(on = true) {
    this.frozen = !!on;
    if (on) {
      this._thaw = { timeScale: this.clock.timeScale, ghost: this.pointer.ghostOn, ghostAfter: this.pointer.ghostAfter, locked: this.quality.locked };
      this.clock.timeScale = 0;
      this.pointer.ghostOn = false;
      this.pointer.ghostAfter = Infinity;      // a resting pointer never times out while frozen
      this.pointer.reset();
      this.quality.lock(true);
    } else if (this._thaw) {
      this.clock.timeScale = this._thaw.timeScale;
      this.pointer.ghostOn = this._thaw.ghost;
      this.pointer.ghostAfter = this._thaw.ghostAfter;
      this.quality.lock(this._thaw.locked);
      this._thaw = null;
    }
    this.invalidate(3);
    return this;
  }

  /** Resolves true once scroll, pointer and loader have been at rest for a few frames (false on timeout, ms). */
  settle(timeout = 8000) {
    if (this.isStatic) return Promise.resolve(true);
    return new Promise((resolve) => {
      const t0 = now();
      let calm = 0;
      const off = this.clock.on(() => {
        calm = this.resting ? calm + 1 : 0;
        const late = now() - t0 > timeout;
        if (calm >= 4 || late || this.isStatic) { off(); resolve(calm >= 4 || this.isStatic); }
      }, { order: 200 });
    });
  }

  // ---- failure and disposal ----------------------------------------------

  /**
   * The one failure path: no WebGL2, a lost context and a shader that will not
   * compile all end here. The page becomes a normal readable document.
   */
  fail(error) {
    if (this.isStatic) return;
    this.isStatic = true;
    this.failure = error || null;
    console.warn('[stage] static fallback: ' + (error && error.message ? error.message : error));
    this.clock.stop();
    clearTimeout(this._guardTimer);
    clearTimeout(this._resizeTimer);
    const root = document.documentElement;
    root.classList.add('stage-static', 'stage-ready');
    root.classList.remove('stage-guard', 'stage-loading', 'stage-on');
    this.mirror.release();
    this.loader.skip();
    this.scroll.stop();
    this.emit('fail', { error });
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.clock.stop();
    clearTimeout(this._guardTimer);
    clearTimeout(this._resizeTimer);
    for (const off of this._off) off();
    this._off.length = 0;
    if (this.debug) this.debug.dispose();
    pictures.dispose(this);
    text.dispose(this);
    particles.dispose(this);
    field.dispose(this);
    this.mirror.dispose();
    this.chapters.dispose();
    if (this.pipeline) this.pipeline.dispose();
    if (this.noise) this.noise.dispose();
    this.scroll.dispose();
    this.pointer.dispose();
    this.signals.dispose();
    if (this.canvas) this.canvas.removeEventListener('webglcontextlost', this._onLost);
    if (this.renderer) this.renderer.dispose();
    if (this._bar) this._bar.remove();
    if (this._probe) this._probe.remove();
    if (this._createdShell && this.shell) this.shell.remove();
    document.documentElement.classList.remove('stage-on', 'stage-loading', 'stage-ready', 'stage-static', 'stage-page', 'stage-film', 'stage-virtual');
    this._events.clear();
  }
}

export {
  // joins
  joins, defineJoin, slantedCut, fadeThroughColour,
  // materials: light in pictures and formulas
  materials,
  // pictures (planes, lens, reveals, depth, layers, relief, light, portrait, video) and text (split, reveals, texture)
  pictures, text,
  // the pointer field (readers, memory, picking, springs) and particles (points, sim, morph, dissolve, swarm)
  field, particles,
  // shader contract
  CHUNK, TONE_KNEE, stockGlow, sceneColor, shadeOf,
  // helpers
  clamp, lerp, damp, decay, smoothing, range, between, stepTime, wrap, attackRelease, spring, bezier, ease,
  // parts, for module builders
  Clock, createScroll, Signals, Pointer, Quality, Chapters, Rig, Mirror, mirrorMaterial, coverScale, pixelCamera, MIRROR_VERTEX,
  Pipeline, Bloom, createNoise, Loader, FINISH_DEFAULTS, LOADER_DEFAULTS,
};
