// Picture reveals. Each is a stateless piece of shader with one progress
// (uReveal: 0 hides the picture, 1 shows all of it) built on the engine's
// front function, so nothing shows at 0 and nothing is missing at 1.
//
//   pixel    a few fat blocks arrive, then sharpen
//   radial   opens from a point behind a ragged edge
//   noise    soaks in through a cloud pattern
//   blinds   slats open one after another
//   tiles    a grid of tiles grows from their centres, on a diagonal
//   dither   an ordered-dither wipe
//   ink      dark strokes first, like a drawing; colour follows
//   frame    the frame opens while the picture inside eases from 1.2 to 1
//
// A reveal plays once when the element's top reaches 88% of the window height
// (`at`), or follows the scroll (`scrub`). The curve lives here, in the caller.

import { clamp } from '../core/clock.js';
import { Tween } from './shared.js';

export const REVEALS = ['none', 'pixel', 'radial', 'noise', 'blinds', 'tiles', 'dither', 'ink', 'frame'];

/** uRevealSet defaults: x count or scale, y softness, z direction. Seconds on the site's long duration = 1. */
const DEFAULTS = {
  pixel: { count: 20, soft: 0, time: 1.25 },
  radial: { count: 0, soft: 0.06, time: 1 },
  noise: { count: 1.4, soft: 0.08, time: 1 },
  blinds: { count: 9, soft: 0, time: 1 },
  tiles: { count: 6, soft: 0, time: 1 },
  dither: { count: 3, soft: 0, time: 1 },
  ink: { count: 1.7, soft: 0.1, time: 1.4 },
  frame: { count: 1.2, soft: 0, time: 1 },
};

const DIRECTIONS = { up: 0, right: 1, down: 2, left: 3, centre: 4, center: 4, horizontal: 0, vertical: 1 };

export const REVEAL_GLSL = /* glsl */ `
#if REVEAL_MODE > 0
float revealAxis(vec2 uv, float d) {
  if (d < 0.5) return uv.y;
  if (d < 1.5) return uv.x;
  if (d < 2.5) return 1.0 - uv.y;
  if (d < 3.5) return 1.0 - uv.x;
  return abs(uv.y - 0.5) * 2.0;
}
float revealAxisPx(float d) { return d < 0.5 || (d > 1.5 && d < 2.5) || d > 3.5 ? uSize.y : uSize.x; }

void stageReveal(inout vec2 uv, out float shown, out float ink) {
  float p = clamp(uReveal, 0.0, 1.0);
  float aspect = uSize.x / uSize.y;
  shown = 1.0;
  ink = 0.0;
#if REVEAL_MODE == 1
  float cols = max(uRevealSet.x, 2.0);
  vec2 grid = vec2(cols, max(floor(cols / aspect + 0.5), 1.0));
  float h = hash12(floor(uv * grid) + 3.0) * 0.94 + 0.03;
  shown = step(h, joinFront(min(p / 0.42, 1.0), 0.03));
  float fine = exp2(floor(smoothstep(0.16, 0.9, p) * 5.0 + 0.001));
  vec2 g2 = grid * fine;
  gFoot = uSize.x / g2.x;
  uv = mix((floor(uv * g2) + 0.5) / g2, uv, smoothstep(0.6, 1.0, p));
#elif REVEAL_MODE == 2
  vec2 d = (uv - uRevealAt) * vec2(aspect, 1.0);
  vec2 span = max(uRevealAt, 1.0 - uRevealAt) * vec2(aspect, 1.0);
  float n = (tnoise(uv * vec2(aspect, 1.0) * 0.9 + 0.31).g - 0.5) * 0.14;
  float soft = max(uRevealSet.y, 0.004);
  float e = length(d) / max(length(span), 1e-3) + n - joinFront(p, soft + 0.08);
  shown = 1.0 - smoothstep(-soft, soft, e);
#elif REVEAL_MODE == 3
  vec2 q = uv * vec2(aspect, 1.0) * uRevealSet.x;
  float v = smoothstep(0.22, 0.78, tnoise(q * 0.5 + 0.17).g * 0.75 + tnoise(q * 1.6).r * 0.25);
  float soft = max(uRevealSet.y, 0.004);
  shown = 1.0 - smoothstep(-soft, soft, v - joinFront(p, soft));
#elif REVEAL_MODE == 4
  float n = max(uRevealSet.x, 1.0);
  float upright = step(0.5, uRevealSet.z);
  float c = mix(1.0 - uv.y, uv.x, upright) * n;
  float idx = floor(c);
  float local = clamp(p * 1.6 - 0.6 * idx / max(n - 1.0, 1.0), 0.0, 1.0);
  local = 1.0 - pow(1.0 - local, 3.0);
  float aa = n / mix(uSize.y, uSize.x, upright);
  shown = 1.0 - smoothstep(-aa, aa, fract(c) - joinFront(local, aa * 2.0));
  uv += mix(vec2(0.0, 1.0), vec2(-1.0, 0.0), upright) * (1.0 - local) * 0.05;
#elif REVEAL_MODE == 5
  float cols = max(uRevealSet.x, 1.0);
  vec2 grid = vec2(cols, max(floor(cols / aspect + 0.5), 1.0));
  vec2 g2 = uv * grid;
  vec2 id = floor(g2);
  vec2 f = abs(fract(g2) - 0.5);
  float order = (id.x / grid.x + (grid.y - 1.0 - id.y) / grid.y) * 0.5;
  float start = (order * 0.75 + hash12(id + 11.0) * 0.25) * 0.6;
  float t = clamp((p - start) / 0.4, 0.0, 1.0);
  t = 1.0 - pow(1.0 - t, 3.0);
  float aa = max(grid.x / uSize.x, grid.y / uSize.y);
  shown = 1.0 - smoothstep(-aa, 0.0, max(f.x, f.y) - 0.5 * joinFront(t, aa * 2.0));
#elif REVEAL_MODE == 6
  float th = stageBayer(floor(vUv * uSize / max(uRevealSet.x, 1.0)));
  float band = 0.4;
  shown = step(revealAxis(uv, uRevealSet.z) + (th - 0.5) * band - joinFront(p, band * 0.5), 0.0);
#elif REVEAL_MODE == 7
  float dark = 1.0 - pictureLuma(pictureAtLod(uv, 2.0).rgb);
  float n = tnoise(uv * vec2(aspect, 1.0) * uRevealSet.x + 0.4).g;
  float v = clamp(dark * 0.62 + n * 0.38, 0.0, 1.0);
  float soft = max(uRevealSet.y, 0.004);
  float e = (1.0 - v) - joinFront(p, soft);
  shown = 1.0 - smoothstep(-soft, soft, e);
  ink = (1.0 - smoothstep(0.0, 0.3, -e)) * (1.0 - smoothstep(0.7, 1.0, p));
#elif REVEAL_MODE == 8
  float aa = 1.0 / revealAxisPx(uRevealSet.z);
  shown = 1.0 - smoothstep(-aa, aa, revealAxis(uv, uRevealSet.z) - joinFront(p, aa));
  uv = 0.5 + (uv - 0.5) / mix(max(uRevealSet.x, 1.0), 1.0, p);
#endif
}
#endif
`;

/**
 * The reveal of one picture.
 * options: { mode, at 0.88, scrub false | true | [from, to], once true, duration, delay 0, ease, count, soft, direction, origin [u, v] }
 *   at       share of the window height the element's top must reach
 *   scrub    follow the scroll: true = top from 95% to 45% of the window; [from, to] = your own shares
 *   once     false: hides again when the element leaves through the bottom
 */
export class Reveal {
  constructor(picture, options) {
    const o = typeof options === 'string' ? { mode: options } : { ...(options || {}) };
    this.picture = picture;
    this.mode = o.mode || 'none';
    if (!REVEALS.includes(this.mode)) throw new Error(`Stage pictures: reveal "${this.mode}" is not one of ${REVEALS.slice(1).join(', ')}`);
    this.index = REVEALS.indexOf(this.mode);
    this.options = o;
    this.at = o.at == null ? 0.88 : o.at;
    this.scrub = o.scrub === true ? [0.95, 0.45] : Array.isArray(o.scrub) ? o.scrub : null;
    this.once = o.once !== false;
    this.tween = new Tween(this.index ? 0 : 1);
    this.played = !this.index;
    this.held = false;                  // true once set() has taken over
  }

  /** Put the settings into the material. Called when the material is made. */
  bind(uniforms) {
    this.uniform = uniforms.uReveal;
    if (!this.index) { this.uniform.value = 1; return; }
    const d = DEFAULTS[this.mode], o = this.options;
    const dir = typeof o.direction === 'string' ? DIRECTIONS[o.direction] || 0 : o.direction || 0;
    uniforms.uRevealSet.value.set(o.count != null ? o.count : d.count, o.soft != null ? o.soft : d.soft, dir, 0);
    if (o.origin) uniforms.uRevealAt.value.set(o.origin[0], o.origin[1]);
    this.uniform.value = 0;
  }

  get progress() { return this.tween.value; }

  /** Hold the reveal at p (0..1) by hand: tests, your own timeline. */
  set(p) {
    this.held = true;
    this.played = true;
    this.tween.set(clamp(p));
    if (this.uniform) this.uniform.value = this.tween.value;
    this.picture.stage.invalidate(2);
    return this;
  }

  /** Play from where it is to 1 (or back to 0 with { to: 0 }). */
  play(options = {}) {
    const kit = this.picture.kit, stage = this.picture.stage, o = this.options;
    const to = options.to == null ? 1 : options.to;
    this.played = true;
    this.held = false;
    if (stage.quality.reduced) { this.tween.set(to); if (this.uniform) this.uniform.value = to; stage.invalidate(2); return this; }
    const base = stage.motion.durations[2] * (DEFAULTS[this.mode] ? DEFAULTS[this.mode].time : 1);
    let duration = options.duration != null ? options.duration : o.duration != null ? o.duration : base;
    if (to < this.tween.value) duration *= 0.5;                    // leaving takes half as long as arriving
    this.tween.go(to, duration, options.ease || o.ease || kit.wipe, options.delay != null ? options.delay : o.delay || 0);
    stage.invalidate(2);
    return this;
  }

  /** Back to hidden, ready to play again. */
  reset() {
    this.played = false;
    this.held = false;
    this.tween.set(this.index ? 0 : 1);
    if (this.uniform) this.uniform.value = this.tween.value;
    this.picture.stage.invalidate(2);
    return this;
  }

  /** Per frame. top = the element's top in the window, height = window height. Returns true while moving. */
  update(frame, top, slotHeight) {
    if (!this.index || !this.uniform) return false;
    if (this.held) return false;
    if (frame.reduced) {
      // Reduced motion: the picture is simply there.
      if (this.uniform.value !== 1) { this.tween.set(1); this.uniform.value = 1; return true; }
      return false;
    }
    const H = frame.height;
    if (this.scrub) {
      const p = clamp((this.scrub[0] * H - top) / Math.max((this.scrub[0] - this.scrub[1]) * H, 1));
      const eased = this.picture.kit.wipe(p);
      if (Math.abs(eased - this.uniform.value) < 1e-4) return false;
      this.tween.set(eased);
      this.uniform.value = eased;
      return true;
    }
    if (!this.played && frame.ready && top < H * this.at && top + slotHeight > 0) this.play();
    else if (!this.once && this.played && !this.tween.active && top > H * 1.02 && this.tween.value > 0) { this.tween.set(0); this.played = false; }
    const moving = this.tween.step(frame.dt);
    if (this.uniform.value !== this.tween.value) { this.uniform.value = this.tween.value; return true; }
    return moving;
  }
}
