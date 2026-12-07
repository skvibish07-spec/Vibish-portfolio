// Sitepeel Stage materials: light in pictures and short formulas. No light objects, no files.
// Exported from stage.js as `materials`. See the "Materials" section of STAGE-API.md.

import { sphere, paintSphere, paintSphereCanvas, paintSpherePixels, SPHERES } from './sphere.js';
import { clay } from './clay.js';
import { envStudio, envRamp, paintEnv, paintEnvPixels, ENVS } from './env.js';
import { lit } from './lit.js';
import { shadowCaster, shadowPlane, contactShadow, shadowSprite, sdfShadow } from './ground.js';
import { fog } from './fog.js';
import { glass, screenCopy } from './glass.js';
import { print, stepped } from './print.js';
import { painted, backdrop } from './painted.js';
import { surfaces } from './surfaces.js';
import { lamps, glows } from './masks.js';
import { gate } from './gate.js';
import { build, role, MAT_VERTEX, MAT_GEO, LAYER_GLASS, LAYER_CAST } from './shared.js';

export const materials = {
  // sphere pictures
  sphere, paintSphere, paintSphereCanvas, paintSpherePixels, SPHERES,
  clay,
  // environments and the studio material
  envStudio, envRamp, paintEnv, paintEnvPixels, ENVS, lit,
  // grounding
  shadowCaster, shadowPlane, contactShadow, shadowSprite, sdfShadow,
  // patches any material takes
  fog, lamps, glows,
  // glass
  glass, screenCopy,
  // print and paint
  print, stepped, painted, backdrop,
  // texture-free surfaces
  surfaces,
  // the gate
  gate,
  // for your own material on the same insertion points
  build, role, CHUNKS: { vertex: MAT_VERTEX, geo: MAT_GEO }, LAYER_GLASS, LAYER_CAST,
};

export {
  sphere, paintSphere, SPHERES, clay, envStudio, envRamp, paintEnv, ENVS, lit,
  shadowCaster, shadowPlane, contactShadow, shadowSprite, sdfShadow, fog, lamps, glows, glass, screenCopy,
  print, stepped, painted, backdrop, surfaces, gate,
};
export default materials;
