// Sitepeel Stage field: one pointer field with memory that every material reads.
// Exported from stage.js as `field`. See the "Field" section of STAGE-API.md.

import { Field, fieldOf, fieldIf, mountField, disposeField, FIELD_MODES, FIELD_DEFAULTS } from './field.js';
import { FIELD_READERS, fieldSmear } from './readers.js';
import { Memory, memory } from './memory.js';
import { pick, catcher, uv, watch, pointerNdc, pointerRay } from './pick.js';
import { springs, Spring, wobble, Impulse, friction, Inertia, Hold } from './springs.js';

export const field = {
  /** The stage's field (made on first use; null with `field: false`). */
  of: fieldOf,
  exists: fieldIf,
  /** The final-pass smear: field.smear(stage, { amount, split, rainbow, taps }). */
  smear: fieldSmear,
  /** Surface memory in an object's own uv: field.memory(stage, options). */
  memory,
  /** Picking: field.pick.catcher / uv / watch. */
  pick,
  /** Springs and fake gravity: Spring, wobble, Impulse, friction, Inertia, Hold. */
  springs, Spring, wobble, Impulse, friction, Inertia, Hold,
  /** For the stage and for module builders. */
  mount: mountField, dispose: disposeField, Field, Memory, MODES: FIELD_MODES, DEFAULTS: FIELD_DEFAULTS, GLSL: FIELD_READERS,
};

export {
  Field, fieldOf, fieldIf, mountField, disposeField, fieldSmear, FIELD_READERS, Memory, memory,
  pick, catcher, uv, watch, pointerNdc, pointerRay, springs, Spring, wobble, Impulse, friction, Inertia, Hold,
};
export default field;
