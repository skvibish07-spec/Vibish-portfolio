// The join library. One file per join; each exports a factory that returns a
// join object made with defineJoin (see define.js for the contract).
// To add a join: write joins/<name>.js, export its factory, add it here.
//
// Every factory takes an `edge` option (see edge.js): the material of the
// moving front. Pick one join and one edge for a site and reuse them at every
// boundary. DOM chapters are joined by dom.js and dom.css.

import { defineJoin } from './define.js';
import { JOIN_EDGE, EDGE_MATERIALS, edgeSetup, toTexture, valueTexture } from './edge.js';
import { slantedCut } from './slanted-cut.js';
import { fadeThroughColour } from './fade-through-colour.js';
import { waveSweep } from './wave-sweep.js';
import { noiseWash } from './noise-wash.js';
import { lens } from './lens.js';
import { discGrid } from './disc-grid.js';
import { ringBurst } from './ring-burst.js';
import { linesThenColour } from './lines-then-colour.js';
import { cloudCover } from './cloud-cover.js';
import { mixTexture, MIX_PATTERNS } from './mix-texture.js';
import { blockMask } from './block-mask.js';
import { paperTear } from './paper-tear.js';
import { bandStack } from './band-stack.js';
import { inkBleed } from './ink-bleed.js';
import { curtain } from './curtain.js';
import { shutter } from './shutter.js';
import { domJoins, DOM_JOINS } from './dom.js';

export {
  defineJoin, slantedCut, fadeThroughColour,
  waveSweep, noiseWash, lens, discGrid, ringBurst, linesThenColour, cloudCover, mixTexture, blockMask, paperTear,
  bandStack, inkBleed, curtain, shutter,
  JOIN_EDGE, EDGE_MATERIALS, MIX_PATTERNS, edgeSetup, toTexture, valueTexture,
  domJoins, DOM_JOINS,
};

export const joins = {
  define: defineJoin,
  slantedCut,
  fadeThroughColour,
  waveSweep,
  noiseWash,
  lens,
  discGrid,
  ringBurst,
  linesThenColour,
  cloudCover,
  mixTexture,
  blockMask,
  paperTear,
  bandStack,
  inkBleed,
  curtain,
  shutter,
  /** DOM joins: joins.dom(stage) reads data-join attributes. See dom.js. */
  dom: domJoins,
  /** Named edge materials and mix patterns, for listing in tools. */
  materials: EDGE_MATERIALS,
  patterns: MIX_PATTERNS,
};
