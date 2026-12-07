// Block mask. The picture changes cell by cell. Each block of a coarse grid
// has its own moment, part chance, part the site's grain and part its height
// on the screen, and flips the instant the front passes it: there is no wipe
// line. A block about to go breaks into large pixels, jumps a little and parts
// into red and blue; a block that has just arrived lands as one flat tile of
// the new room, flashes, then sharpens.
//
// Phone: the same blocks and flash, each picture slides 10% of the screen on
// a cubic in-out ease, no jump and no colour split.

import { defineJoin } from './define.js';
import { JOIN_EDGE, edgeSetup, opt } from './edge.js';

const GLSL = /* glsl */ `
uniform float uBlocks;
uniform float uWarp;
uniform float uSplit;
uniform float uRise;
uniform float uZoom;
uniform float uMelt;

// Snap a lookup to a grid of 'cells' per screen height.
vec2 snapTo(vec2 uv, float cells, float aspect) {
  vec2 g = vec2(cells * aspect, cells);
  return (floor(uv * g) + 0.5) / g;
}

void join(vec2 uv, float p, out vec3 colour, out vec3 glow) {
  float aspect = joinAspect();
  bool phone = uPhone > 0.5;
  bool calm = uReduced > 0.5;
  float env = joinEnvelope(p);
  float live = min(env * 8.0, 1.0);

  vec2 at = vec2(uv.x * aspect, uv.y) * uBlocks;
  vec2 id = floor(at);
  vec2 f = fract(at);
  vec2 mid = (id + 0.5) / uBlocks;

  // The moment this block flips.
  float chance = hash12(id + 11.0);
  float grain = clamp(edgeGrain(mid * 0.6) * 2.0 * uEdgeAmount + 0.5, 0.0, 1.0);
  float lead = clamp(mix(mix(chance, grain, 0.5), mid.y, uRise), 0.0, 1.0);
  float over = uEdgeWidth;
  float front = joinFront(p, over);
  float e = lead - front;                              // below zero: this block shows the next room
  float cut = step(e, 0.0);
  float before = (1.0 - cut) * (1.0 - smoothstep(0.0, uEdgeWidth, e));      // about to flip
  float after = cut * (1.0 - smoothstep(0.0, uEdgeWidth, -e));              // has just flipped

  // Pixel melt, on the screen's own grid: coarser the nearer a block is to its flip. Exact at rest.
  vec2 sa = uv, sb = uv;
  if (uMelt > 0.0) {
    if (before > 0.0) sa = snapTo(uv, uBlocks * exp2(floor(mix(5.0, 1.0, min(before * uMelt, 1.0)))), aspect);
    if (after > 0.0) sb = snapTo(uv, uBlocks * exp2(floor(mix(5.0, 0.0, min(after * uMelt, 1.0)))), aspect);
  }

  // Counter-motion: the old room pushes in, the new one settles back.
  vec2 uvA = (sa - 0.5) * (1.0 - uZoom * p * p) + 0.5;
  vec2 uvB = (sb - 0.5) * (1.0 - uZoom * (1.0 - p) * (1.0 - p)) + 0.5;
  vec2 so = vec2(0.0);
  if (phone) {
    float k = easeInOut(p);
    uvA = sa - vec2(0.0, 0.1 * k);
    uvB = sb + vec2(0.0, 0.1 * (1.0 - k));
  } else if (!calm) {
    // Blocks in transit jump as whole tiles, the two rooms in opposite directions.
    vec2 jump = (hash22(id + 5.0) - 0.5) * 2.0 * uWarp * env;
    uvA += jump * before;
    uvB -= jump * after;
    so = vec2(uSplit * env * max(before, after), 0.0);
  }

  if (cut < 0.5) {
    colour = so.x > 0.0 ? vec3(roomA(uvA + so).r, roomA(uvA).g, roomA(uvA - so).b) : roomA(uvA);
    glow = glowA(uvA);
  } else {
    colour = so.x > 0.0 ? vec3(roomB(uvB + so).r, roomB(uvB).g, roomB(uvB - so).b) : roomB(uvB);
    glow = glowB(uvB);
  }

  // The flash: a newly arrived tile is lit and outlined, a tile about to go carries a faint outline.
  float inset = min(min(f.x, 1.0 - f.x), min(f.y, 1.0 - f.y));
  float outline = 1.0 - smoothstep(0.0, 0.07, inset);
  vec3 rimColour = edgeRimColour(colour);
  float flash = (after * after * 0.16 + outline * (after * 0.7 + before * 0.3)) * live;
  colour += rimColour * flash * 0.5;
  glow += rimColour * flash * 0.8;
}`;

/**
 * joins.blockMask(options)
 *   blocks 12      blocks per screen height (they are square)
 *   warp 0.02      how far a block in transit jumps
 *   split 0.008    colour split on blocks in transit
 *   rise 0.4       0 = pure chance, 1 = a strict wave up the screen
 *   zoom 0.1       how far each room moves in scale
 *   melt 1         pixel melt before and after a flip (0 = off)
 *   edge           { material: 'noise', scale: 1, amount: 0.9 (how much the grain decides the order), width: 0.1 (how long a block is in transit), rim: 4, rimTint: 0.7, rimColour: 'accent' }
 */
export function blockMask(options = {}) {
  const edge = edgeSetup(options.edge, { material: 'noise', scale: 1, amount: 0.9, width: 0.1, rim: 4, rimTint: 0.7, rimColour: 'accent' });
  return defineJoin({
    name: 'blockMask',
    glsl: JOIN_EDGE + GLSL,
    uniforms: {
      ...edge.uniforms,
      uBlocks: { value: opt(options.blocks, 12) },
      uWarp: { value: opt(options.warp, 0.02) },
      uSplit: { value: opt(options.split, 0.008) },
      uRise: { value: opt(options.rise, 0.4) },
      uZoom: { value: opt(options.zoom, 0.1) },
      uMelt: { value: opt(options.melt, 1) },
    },
    prepare: edge.prepare,
    dispose: edge.dispose,
  });
}
