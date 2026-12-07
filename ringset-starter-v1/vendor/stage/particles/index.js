// Sitepeel Stage particles: points that cost the CPU nothing, particles held to
// a shape, clouds that form one shape and then another, objects that blow away,
// and a small flock. All of them read the shared pointer field.
// Exported from stage.js as `particles`. See the "Particles" section of STAGE-API.md.

import { points, POINT_PRESETS } from './points.js';
import { sim } from './sim.js';
import { morph } from './morph.js';
import { dissolve, dissolveOrder } from './dissolve.js';
import { swarm } from './swarm.js';
import { shapes } from './shapes.js';
import { DISSOLVE_GLSL } from './dissolve-glsl.js';
import { disposeAll } from './shared.js';

export const particles = {
  /** Stateless points in one draw call: particles.points(stage?, { preset: 'dust' }). */
  points, PRESETS: POINT_PRESETS,
  /** Simulated particles held to a surface or to curves: particles.sim(stage?, { emit, camera }). */
  sim,
  /** One cloud, several shapes: particles.morph(stage?, { shapes }). */
  morph,
  /** An object that erodes into flakes of itself: particles.dissolve(stage?, mesh, options). */
  dissolve, dissolveOrder, DISSOLVE_GLSL,
  /** A flock or school: particles.swarm(stage?, { path, camera }). */
  swarm,
  /** Shape samplers: shapes.mesh, shapes.text, shapes.image, shapes.cloud. */
  shapes,
  /** Free everything this module made for a stage (stage.dispose() calls it). */
  dispose: disposeAll,
};

export { points, sim, morph, dissolve, swarm, shapes, POINT_PRESETS };
export default particles;
