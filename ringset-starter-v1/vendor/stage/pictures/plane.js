// The media plane: one WebGL plane per image or video element.
//
// The real element stays in the page (transparent once the plane is ready),
// so layout, alt text and the no-WebGL result are the browser's own. The plane
// is sized from the element's rectangle, cover fit is worked out on the CPU,
// corners are rounded in the shader, and the fit is redone whenever the slot
// or the media changes shape (`live: true` re-measures every frame, for slots
// moved by a tween).
//
//   pictures.plane(stage?, element, options)
//   <img data-stage="picture" data-reveal="tiles" data-travel="0.1" src="..." alt="...">
//
// options
//   lens      true    false keeps this one picture out of the site lens
//   hero      auto    true: clears in 1 s on hover (auto: slots of 30% of the window or more)
//   reveal    none    a name or { mode, at, scrub, once, duration, delay, count, soft, direction, origin }
//   travel    0       share of the picture that slides inside the frame during one pass through the window
//   zoom      1       inner scale (raised by itself to make room for `travel`)
//   position  CSS     [x, y] 0..1; default is the element's own object-position
//   bloom     0       share of the picture's colour sent to bloom
//   field     none    'clear': the pointer wipes the lens off; 'smear': the picture drags along the pointer's wake (data-field)
//   live, order, source, hover (the element whose hover and focus clear the lens)

import { Reveal } from './reveals.js';
import { Tween, kitOf, pictureMaterial, slotTop, args, element } from './shared.js';

const num = (v, fallback) => { const n = parseFloat(v); return Number.isFinite(n) ? n : fallback; };

/** Options written as data attributes on the element. Explicit options win. */
export function datasetOptions(el) {
  const d = el.dataset, o = {};
  if (d.reveal) {
    o.reveal = { mode: d.reveal };
    if ('revealScrub' in d) o.reveal.scrub = true;
    if (d.revealAt) o.reveal.at = num(d.revealAt, 0.88);
    if (d.revealDirection) o.reveal.direction = d.revealDirection;
    if (d.revealCount) o.reveal.count = num(d.revealCount);
    if (d.revealDelay) o.reveal.delay = num(d.revealDelay, 0);
    if ('revealRepeat' in d) o.reveal.once = false;
  }
  if (d.lens === 'off') o.lens = false;
  if (d.lens === 'hero') o.hero = true;
  if (d.travel) o.travel = num(d.travel, 0);
  if (d.zoom) o.zoom = num(d.zoom, 1);
  if (d.bloom) o.bloom = num(d.bloom, 0);
  if (d.field) o.field = d.field;
  if ('live' in d) o.live = true;
  return o;
}

export class Picture {
  /**
   * spec (from the piece): { kind, source, uniforms, defines, ambient, tick(picture, frame, top), ready: Promise }
   */
  constructor(stage, el, options = {}, spec = {}) {
    const kit = kitOf(stage);
    const before = kit.byElement.get(el);
    if (before) before.dispose();
    options = { ...datasetOptions(el), ...options };
    this.stage = stage;
    this.kit = kit;
    this.el = el;
    this.options = options;
    this.kind = spec.kind || 'plane';
    this.ambient = !!spec.ambient;
    this.spec = spec;
    this.lensOn = !!kit.lens && options.lens !== false;
    this.reveal = new Reveal(this, options.reveal);
    this.material = pictureMaterial(stage, spec, this.lensOn ? kit.lens : null, this.reveal.index, options.field);
    this.item = stage.bind(el, this.material, {
      live: !!options.live, segments: 2, order: options.order || 0, source: options.source, hide: options.hide,
    });
    this.uniforms = this.item.uniforms;
    this.media = this.item.media;
    this.reveal.bind(this.uniforms);
    this.uniforms.uBloom.value = options.bloom || 0;
    this.lensTween = new Tween(this.lensOn ? 0 : 1);
    this.hero = options.hero;
    this.hovered = false;
    this._fit = '';
    this._off = [];

    if (this.lensOn && kit.lens.options.hover !== false) {
      const target = options.hover || el.closest('a, button, [data-lens-hover]') || el;
      const on = () => { this.hovered = true; this.clear(true); };
      const off = () => { this.hovered = false; this.clear(false); };
      for (const [type, fn] of [['pointerenter', on], ['pointerleave', off], ['focusin', on], ['focusout', off]]) {
        target.addEventListener(type, fn);
        this._off.push(() => target.removeEventListener(type, fn));
      }
    }
    if (spec.ready) stage.wait(spec.ready);
    el.__stagePicture = this;
    kit.add(this);
    this.refit(false);
  }

  /** Clear the lens on this picture (true) or bring it back (false). */
  clear(on = true, duration) {
    if (!this.lensOn) return this;
    const timing = this.kit.lens.timing(this.isHero);
    const d = this.stage.quality.reduced ? 0 : duration != null ? duration : timing.duration;
    this.lensTween.go(on ? 1 : 0, d, timing.ease);
    if (d === 0) this.uniforms.uLens.value = this.lensTween.value;
    this.stage.invalidate(2);
    return this;
  }

  /** Hold the lens at a value by hand (0 treated .. 1 clean). */
  lens(value) {
    this.lensTween.set(value);
    this.uniforms.uLens.value = value;
    this.stage.invalidate(2);
    return this;
  }

  get isHero() {
    if (this.hero != null) return !!this.hero;
    const r = this.item.rect, s = this.stage.size;
    return r.width * r.height >= (this.kit.lens ? this.kit.lens.options.heroShare : 0.3) * s.width * s.height;
  }

  /** Slide the picture inside its frame (uv units) and set the inner zoom. */
  pan(x = 0, y = 0, zoom) {
    if (zoom != null) this.options.zoom = zoom;
    this.options.pan = [x, y];
    this.refit(false);
    return this;
  }

  /**
   * Redo the fit. Call it from a tween that changes the slot's shape, or pass
   * `live: true` to have it done every frame.
   */
  refit(measure = true) {
    const item = this.item, u = this.uniforms, o = this.options;
    if (measure) this.stage.mirror.measureItem(item);
    const r = item.rect, cover = u.uCover.value;
    const travel = o.travel || 0;
    const zoom = Math.max(o.zoom || 1, 1 / Math.max(1 - Math.abs(travel), 0.2));
    const pan = o.pan || [0, 0];
    u.uInner.value.set(zoom, travel, pan[0], pan[1]);
    // object-position: the share of the spare picture on each side.
    let px = 0.5, py = 0.5;
    if (o.position) { px = o.position[0]; py = o.position[1]; }
    else if (this.media) {
      const parts = (getComputedStyle(this.media).objectPosition || '50% 50%').split(' ');
      const read = (s) => (s && s.endsWith('%') ? parseFloat(s) / 100 : 0.5);
      px = read(parts[0]); py = read(parts[1]);
    }
    const freeX = Math.max(1 - 1 / (cover.x * zoom), 0), freeY = Math.max(1 - 1 / (cover.y * zoom) - Math.abs(travel), 0);
    u.uOffset.value.set((px - 0.5) * freeX, -(py - 0.5) * freeY);
    u.uTexel.value = r.width > 0 ? item.mediaSize.x / (r.width * cover.x * zoom) : 1;
    this._fit = this._fitKey();
    if (this.spec.refit) this.spec.refit(this);
    this.stage.invalidate(2);
    return this;
  }

  _fitKey() { const i = this.item; return `${i.rect.width}|${i.rect.height}|${i.mediaSize.x}|${i.mediaSize.y}|${i.uniforms.uCover.value.x}`; }

  /** Per frame, from the kit. Returns true while something is still moving. */
  update(frame) {
    const item = this.item;
    if (!item.ready) return false;
    if (this._fit !== this._fitKey()) this.refit(false);
    const top = slotTop(item, frame), h = item.rect.height;
    let busy = this.reveal.update(frame, top, h);
    if (this.lensOn) {
      // Touch screens have no hover: a picture clears while it crosses the middle of the window.
      if (frame.touch && !this.hovered && this.kit.lens.options.hover !== false) {
        const mid = (top + h / 2) / frame.height;
        const want = mid > 0.3 && mid < 0.7 ? 1 : 0;
        if (want !== this.lensTween.to) this.clear(!!want);
      }
      if (this.lensTween.step(frame.dt)) busy = true;
      if (this.uniforms.uLens.value !== this.lensTween.value) { this.uniforms.uLens.value = this.lensTween.value; busy = true; }
    }
    // The piece's own work runs while the slot is near the window, and once more as it leaves (a film pauses then).
    const near = top < frame.height + 200 && top + h > -200;
    if (this.spec.tick && (near || this._near)) busy = this.spec.tick(this, frame, top) || busy;
    this._near = near;
    return busy;
  }

  dispose() {
    for (const off of this._off) off();
    this._off.length = 0;
    if (this.spec.dispose) this.spec.dispose(this);
    if (this.el.__stagePicture === this) delete this.el.__stagePicture;
    this.kit.remove(this);
    this.item.remove();
  }
}

/** pictures.plane(stage?, element, options): the plain media plane. */
export function plane(a, b, c) {
  const [stage, target, options] = args(a, b, c);
  return new Picture(stage, element(target), options, { kind: 'plane' });
}
