// Rooms, chapters and the film they make.
//
// A room is a three.js scene with its own camera rig. A chapter is a
// <section data-chapter="id"> plus a range of the film, and names the room it
// plays in. This file turns one scroll position into: the room on screen, the
// room joining it (if any) and the join progress, the quiet amount for DOM
// chapters, and a local progress and phase map for each active chapter.
// Everything here is a pure function of the scroll position.

import { Scene, PerspectiveCamera, Group, Vector3, Matrix4, Color, MathUtils } from '../lib/three.module.min.js';
import { clamp, damp, range, lerp } from './clock.js';
import { sceneColor } from './signals.js';

const _m = new Matrix4();
const _up = new Vector3(0, 1, 0);
const _a = new Vector3();
const _b = new Vector3();

const vec = (v, fallback) => (v ? (Array.isArray(v) ? new Vector3(v[0], v[1], v[2]) : new Vector3().copy(v)) : fallback.clone());

/**
 * Camera rig with layers that never fight: the outer group takes the scripted
 * pose (position + look-at target), the inner group takes pointer sway, and
 * the camera sits inside. Set rig.position / rig.target (or call pose) from
 * scrub(); the stage calls update() each frame.
 */
export class Rig {
  constructor(camera, options = {}) {
    this.camera = camera;
    this.outer = new Group();
    this.inner = new Group();
    this.outer.add(this.inner);
    this.inner.add(camera);
    this.position = new Vector3(0, 0, 6);
    this.target = new Vector3(0, 0, 0);
    this.roll = 0;
    this.fov = options.fov || 40;            // vertical, for landscape windows
    this.hfov = options.hfov || null;        // set to hold a fixed horizontal field of view
    this.sway = { x: 0.05, y: 0.035, max: 0.6, smoothing: 0.05, ...(options.sway || {}) };
    this.orbit = options.orbit || 0;         // sway turns about a point this far ahead
    this.muted = false;                      // true while an overlay owns attention
    this.aspect = 1;
    this.phone = false;
    this._sx = 0;
    this._sy = 0;
    this.moving = false;                     // sway has not settled yet: keep drawing
  }

  pose(position, target, roll) {
    if (position) Array.isArray(position) ? this.position.fromArray(position) : this.position.copy(position);
    if (target) Array.isArray(target) ? this.target.fromArray(target) : this.target.copy(target);
    if (roll != null) this.roll = roll;
    return this;
  }

  /**
   * A shot list as a function of progress. Keys: { at, position, target, roll, ease, phone }.
   * `ease` shapes the move that arrives at that key (default linear, the glide
   * comes from the smoothed scroll). `phone` overrides position/target on phones.
   */
  shots(keys) {
    const list = keys.map((k) => ({
      at: k.at, ease: k.ease || null, roll: k.roll || 0,
      position: vec(k.position, this.position), target: vec(k.target, this.target),
      phonePosition: k.phone && k.phone.position ? vec(k.phone.position, this.position) : null,
      phoneTarget: k.phone && k.phone.target ? vec(k.phone.target, this.target) : null,
    })).sort((x, y) => x.at - y.at);
    return (p) => {
      let i = 0;
      while (i < list.length - 2 && p > list[i + 1].at) i++;
      const from = list[i], to = list[Math.min(i + 1, list.length - 1)];
      let t = range(p, from.at, to.at);
      if (to.ease) t = to.ease(t);
      const narrow = this.phone;
      _a.copy((narrow && from.phonePosition) || from.position).lerp((narrow && to.phonePosition) || to.position, t);
      _b.copy((narrow && from.phoneTarget) || from.target).lerp((narrow && to.phoneTarget) || to.target, t);
      this.position.copy(_a);
      this.target.copy(_b);
      this.roll = lerp(from.roll, to.roll, t);
    };
  }

  resize(aspect, phone) {
    this.aspect = aspect;
    this.phone = !!phone;
    const cam = this.camera;
    let fov = this.fov;
    if (this.hfov) fov = MathUtils.radToDeg(2 * Math.atan(Math.tan(MathUtils.degToRad(this.hfov) / 2) / aspect));
    else if (aspect < 1) {
      // Portrait: keep what a square window would show from side to side, so the subject is never cropped.
      fov = MathUtils.radToDeg(2 * Math.atan(Math.tan(MathUtils.degToRad(this.fov) / 2) / Math.max(aspect, 0.42)));
    }
    cam.fov = Math.min(fov, 100);
    cam.aspect = aspect;
    cam.updateProjectionMatrix();
  }

  update(dt, pointer, amplitude = 1) {
    this.outer.position.copy(this.position);
    _m.lookAt(this.position, this.target, _up);
    this.outer.quaternion.setFromRotationMatrix(_m);
    if (this.roll) this.outer.rotateZ(this.roll);
    const s = this.sway;
    const on = this.muted || !pointer ? 0 : amplitude;
    const wantX = pointer ? clamp(-pointer.ndc.x * s.x * on, -s.max, s.max) : 0;
    const wantY = pointer ? clamp(pointer.ndc.y * s.y * on, -s.max, s.max) : 0;
    this._sx = damp(this._sx, wantX, s.smoothing, dt);
    this._sy = damp(this._sy, wantY, s.smoothing, dt);
    this.moving = Math.abs(this._sx - wantX) + Math.abs(this._sy - wantY) > 1e-4;
    if (!this.moving) { this._sx = wantX; this._sy = wantY; }
    this.inner.position.set(0, 0, -this.orbit);
    this.inner.rotation.set(this._sy, this._sx, 0);
    this.camera.position.set(0, 0, this.orbit);
  }
}

class Room {
  constructor(name, builder, options) {
    this.name = name;
    this.builder = builder;
    this.options = options || {};
    this.scene = new Scene();
    this.camera = new PerspectiveCamera(this.options.fov || 40, 1, this.options.near || 0.1, this.options.far || 200);
    this.rig = new Rig(this.camera, this.options);
    this.scene.add(this.rig.outer);
    this.background = new Color();           // scene colour the target is cleared to
    this.backgroundSource = this.options.background || 'paper';
    this.api = {};
    this.built = false;
    this.active = false;
    this.ambient = true;                     // false: nothing moves unless scroll or pointer does
    this.target = null;                      // render target while active (owned by the pipeline)
    this.progress = 0;
    this.lights = 0;
  }
}

/** Options for stage.chapter(id, options). */
const CHAPTER_DEFAULTS = { room: null, length: null, pin: false, phases: null, join: null, joinLength: 1, still: 0.5 };

export class Chapters {
  constructor(stage) {
    this.stage = stage;
    this.rooms = new Map();
    this.list = [];
    this.byId = new Map();
    this.limit = 0;
    this.vh = 800;
    this.state = null;
    this._current = -1;
    this._created = [];
  }

  addRoom(name, builder, options) {
    if (this.rooms.has(name)) throw new Error(`Stage: room "${name}" is already defined`);
    const room = new Room(name, builder, options);
    this.rooms.set(name, room);
    return room;
  }

  addChapter(id, options = {}) {
    if (this.byId.has(id)) throw new Error(`Stage: chapter "${id}" is already defined`);
    const ch = { id, ...CHAPTER_DEFAULTS, ...options, index: this.list.length, el: null, top: 0, height: 0,
      start: 0, end: 0, scrubStart: 0, scrubEnd: 0, joinLength: options.joinLength == null ? 1 : options.joinLength,
      joinPx: 0, p: 0, phaseValues: {}, shown: null, driver: null };
    this.list.push(ch);
    this.byId.set(id, ch);
    return ch;
  }

  /** Run every room builder once. Builders may be async. */
  async build() {
    const stage = this.stage;
    for (const ch of this.list) {
      if (ch.room != null && !this.rooms.has(ch.room)) throw new Error(`Stage: chapter "${ch.id}" names room "${ch.room}", which is not defined`);
    }
    for (const room of this.rooms.values()) {
      if (room.built) continue;
      this._paint(room);
      const made = await room.builder({
        name: room.name, scene: room.scene, camera: room.camera, rig: room.rig,
        signals: stage.signals, stage, quality: stage.quality, renderer: stage.renderer, size: stage.size, room,
      });
      room.api = made || {};
      if (room.options.ambient != null) room.ambient = !!room.options.ambient;
      else room.ambient = typeof room.api.update === 'function';
      room.lights = 0;
      room.scene.traverse((o) => { if (o.isLight) room.lights++; });
      room.built = true;
    }
    // Which room a chapter shows, and which chapter drives that room.
    const withRoom = this.list.filter((c) => c.room != null);
    for (const ch of this.list) {
      if (ch.room != null) { ch.shown = this.rooms.get(ch.room); ch.driver = ch; continue; }
      let d = null;
      for (let i = ch.index - 1; i >= 0 && !d; i--) if (this.list[i].room != null) d = this.list[i];
      if (!d) d = withRoom.find((c) => c.index > ch.index) || null;
      ch.driver = d;
      ch.shown = d ? this.rooms.get(d.room) : null;
    }
  }

  _paint(room) {
    const src = room.backgroundSource;
    const signals = this.stage.signals;
    const pal = signals.palette;
    if (src && src.isColor) room.background.copy(src);
    else if (src === 'shade') room.background.copy(signals.uniforms.uShade.value);
    else if (src === 'fog') room.background.copy(signals.uniforms.uFog.value);
    else sceneColor(pal[src] || src, room.background);
  }

  get lights() {
    let n = 0;
    for (const room of this.rooms.values()) n += room.lights;
    return n;
  }

  /** Bind sections, apply lengths and pins, measure, and compute every range. */
  layout() {
    const stage = this.stage;
    const mode = stage.scroll ? stage.scroll.mode : 'page';
    const vh = this.vh = Math.max(stage.size.svh || window.innerHeight, 1);
    const unit = typeof CSS !== 'undefined' && CSS.supports && CSS.supports('height', '1svh') ? 'svh' : 'vh';
    const flow = mode === 'page';

    for (const ch of this.list) {
      if (!ch.el) ch.el = document.querySelector(`[data-chapter="${ch.id}"]`);
      if (!ch.el && flow) {
        // A film beat with no words still needs room in the page.
        ch.el = document.createElement('section');
        ch.el.setAttribute('data-chapter', ch.id);
        ch.el.setAttribute('aria-hidden', 'true');
        const after = this.list[ch.index - 1] && this.list[ch.index - 1].el;
        if (after && after.parentNode) after.parentNode.insertBefore(ch.el, after.nextSibling);
        else (document.querySelector('main') || document.body).appendChild(ch.el);
        this._created.push(ch.el);
      }
      if (!ch.el) continue;
      ch.el.toggleAttribute('data-quiet', ch.room == null);
      if (!flow || stage.isStatic) continue;
      if (ch.length != null) {
        const size = `${ch.length * 100}${unit}`;
        if (ch.pin) { ch.el.style.height = size; ch.el.style.minHeight = ''; } else { ch.el.style.minHeight = size; }
      }
      if (ch.pin) {
        ch.el.setAttribute('data-pinned', '');
        if (!ch.el.querySelector(':scope > [data-pin]')) {
          const pin = document.createElement('div');
          pin.setAttribute('data-pin', '');
          while (ch.el.firstChild) pin.appendChild(ch.el.firstChild);
          ch.el.appendChild(pin);
        }
      }
    }

    if (flow) {
      const sy = window.scrollY;
      for (const ch of this.list) {
        const r = ch.el.getBoundingClientRect();
        ch.top = r.top + sy;
        ch.height = r.height;
      }
      this.limit = Math.max(document.documentElement.scrollHeight - window.innerHeight, 0);
    } else {
      let top = 0;
      for (const ch of this.list) {
        ch.top = top;
        ch.height = (ch.length == null ? 1 : ch.length) * vh;
        top += ch.height;
      }
      this.limit = top;
      if (mode === 'film') {
        let spacer = document.querySelector('[data-stage-spacer]');
        if (!spacer) {
          spacer = document.createElement('div');
          spacer.setAttribute('data-stage-spacer', '');
          spacer.setAttribute('aria-hidden', 'true');
          document.body.appendChild(spacer);
          this._created.push(spacer);
        }
        spacer.style.height = `${Math.ceil(this.limit + window.innerHeight)}px`;
      }
    }

    const n = this.list.length;
    for (let i = 0; i < n; i++) {
      const ch = this.list[i], next = this.list[i + 1];
      ch.start = i === 0 ? 0 : Math.min(ch.top, this.limit);
      ch.end = next ? Math.min(next.top, this.limit) : this.limit;
      if (ch.end < ch.start) ch.end = ch.start;
      // A pinned chapter's own progress covers the hold; the release is the way out.
      const pinEnd = flow && ch.pin ? Math.max(Math.min(ch.end, ch.top + ch.height - vh), ch.start) : ch.end;
      ch.scrubStart = ch.start;
      ch.scrubEnd = pinEnd;
      if (ch.scrubEnd - ch.scrubStart < vh * 0.25) ch.scrubStart = ch.scrubEnd - vh;   // too short to scrub: progress follows its entrance
      ch.joinPx = next ? Math.min((next.joinLength == null ? 1 : next.joinLength) * vh, Math.max(ch.end - ch.start, 1)) : 0;
    }
    this._current = -1;
    return this.limit;
  }

  /** A chapter's live record: { id, p (0..1), phaseValues: { name: 0..1 }, start, end, el, room, pin }. */
  get(id) { return this.byId.get(id) || null; }

  /** Scroll position where a chapter starts (for scrollTo and snapping). */
  startOf(id) { const ch = this.byId.get(id); return ch ? ch.start : 0; }

  /** Join windows and chapter ranges, for tests and tools. */
  marks() {
    const joins = [];
    for (let i = 0; i < this.list.length - 1; i++) {
      const a = this.list[i], b = this.list[i + 1];
      if (a.shown && b.shown && a.shown !== b.shown) {
        joins.push({ from: a.id, to: b.id, start: a.end - a.joinPx, end: a.end, join: this.joinFor(b).name });
      }
    }
    return {
      limit: this.limit,
      chapters: this.list.map((c) => ({ id: c.id, room: c.room, start: c.start, end: c.end, scrubStart: c.scrubStart, scrubEnd: c.scrubEnd, pin: !!c.pin })),
      joins,
    };
  }

  joinFor(chapter) { return chapter.join || this.stage.join; }

  _values(ch, y, reduced) {
    let p = range(y, ch.scrubStart, ch.scrubEnd);
    if (reduced) p = ch.still;
    ch.p = p;
    const out = ch.phaseValues;
    if (ch.phases) for (const name in ch.phases) out[name] = range(p, ch.phases[name][0], ch.phases[name][1]);
    return p;
  }

  /** One scroll position in, the whole picture state out. */
  update(y) {
    const list = this.list;
    if (!list.length) return null;
    const stage = this.stage;
    const reduced = stage.quality.reduced;
    let i = 0;
    for (let k = 1; k < list.length; k++) if (y >= list[k].start) i = k;
    const c = list[i], next = list[i + 1] || null;

    let leave = next && c.joinPx > 0 ? clamp((y - (c.end - c.joinPx)) / c.joinPx) : 0;
    if (reduced) leave = leave >= 0.5 ? 1 : 0;

    const a = { room: c.shown, chapter: c.driver, progress: 0, quiet: c.room == null ? 1 : 0, enter: 1, leave, phases: null, own: c.room != null };
    let b = null, join = null;
    if (a.chapter) {
      a.progress = a.own ? this._values(c, y, reduced) : (a.chapter.index < c.index ? this._hold(a.chapter, 1) : this._hold(a.chapter, 0));
      a.phases = a.chapter.phaseValues;
    }
    if (next && leave > 0) {
      const quietNext = next.room == null ? 1 : 0;
      if (next.shown === c.shown) {
        // Same room, words arriving or leaving. The picture goes quiet early (words coming up
        // from below must be readable at once) and comes back late (while words are still on screen).
        const t = quietNext > a.quiet ? range(leave, 0, 0.6) : range(leave, 0.4, 1);
        a.quiet = lerp(a.quiet, quietNext, t * t * (3 - 2 * t));
      } else if (next.shown) {
        b = { room: next.shown, chapter: next.driver, progress: 0, quiet: quietNext, enter: leave, leave: 0, phases: null, own: next.room != null };
        b.progress = b.own ? this._values(next, y, reduced) : this._hold(next.driver, next.driver.index < next.index ? 1 : 0);
        b.phases = next.driver.phaseValues;
        join = { def: this.joinFor(next), p: leave, from: c, to: next };
        if (leave >= 1) { join = null; }
      }
    }
    if (b && !join) { // the join has finished but the boundary has not been crossed yet (reduced motion cut)
      this.state = { index: i, chapter: c, next, a: b, b: null, join: null, y };
      b.enter = 1;
    } else {
      this.state = { index: i, chapter: c, next, a, b, join, y };
    }

    if (i !== this._current) {
      const before = this._current >= 0 ? list[this._current] : null;
      this._current = i;
      if (before && before.el) before.el.classList.remove('is-current');
      if (c.el) c.el.classList.add('is-current');
      stage.emit('chapter', { id: c.id, index: i, from: before ? before.id : null });
    }
    // Per-section CSS variables, scoped to the sections that are live.
    const sig = stage.signals;
    if (c.room == null) c.p = range(y, c.start, Math.max(c.end, c.start + 1));   // a DOM chapter's own progress is its travel
    if (c.el) { sig.cssVar('--p', c.p, 4, c.el); sig.cssVar('--leave', leave, 4, c.el); }
    if (next && next.el) sig.cssVar('--enter', leave, 4, next.el);
    return this.state;
  }

  _hold(ch, p) {
    ch.p = p;
    if (ch.phases) for (const name in ch.phases) ch.phaseValues[name] = range(p, ch.phases[name][0], ch.phases[name][1]);
    return p;
  }

  dispose() {
    for (const room of this.rooms.values()) {
      if (room.api && room.api.teardown) room.api.teardown();
      room.scene.traverse((o) => {
        if (o.geometry && o.geometry.dispose) o.geometry.dispose();
        const mats = Array.isArray(o.material) ? o.material : o.material ? [o.material] : [];
        for (const m of mats) m.dispose();
      });
    }
    for (const ch of this.list) {
      if (!ch.el) continue;
      ch.el.classList.remove('is-current');
      ch.el.style.height = ''; ch.el.style.minHeight = '';
    }
    for (const el of this._created) el.remove();
    this.rooms.clear();
    this.list.length = 0;
    this.byId.clear();
  }
}
