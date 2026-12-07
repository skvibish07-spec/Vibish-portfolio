// The join interface.
//
// A join is a stateless shader with one progress number. The compositor
// renders the two rooms to their own targets and calls the join on one
// fullscreen triangle. The join decides, per pixel, what the screen shows and
// what glows.
//
// A join's GLSL must define:
//
//   void join(vec2 uv, float p, out vec3 colour, out vec3 glow)
//
// and may use:
//
//   vec3 roomA(vec2 uv)   colour of the room being left      (uv is clamped)
//   vec3 roomB(vec2 uv)   colour of the room arriving
//   vec3 glowA(vec2 uv)   bloom-weight output of each room
//   vec3 glowB(vec2 uv)
//   float joinAspect()    width / height
//   uniform float uJoinDir      +1 scrolling forward, -1 back
//   uniform vec3  uJoinColour   the join's colour (fog by default)
//   uniform vec2  uJoinCentre   0..1, for radial joins
//   every signal uniform (uResolution, uTime, uPhone, uReduced, palette ...)
//   CHUNK.front      joinFront(p, over), joinEnvelope(p), joinRim(e, width)
//   CHUNK.noise      tnoise(uv), hash12 ...
//   CHUNK.blueNoise  blueNoise(gl_FragCoord.xy)
//   CHUNK.common     luma, remap, easeInOut ...
//
// Rules every join follows:
//   - Nothing of B at p = 0 and nothing of A at p = 1: use joinFront(p, over)
//     with over = edge width + noise amount + half the tilt.
//   - Every distortion, wobble and colour split is multiplied by joinEnvelope(p).
//   - Both pictures move against each other while it passes.
//   - Something bright sits on the front and is also written to `glow`.
//   - A phone path lives in the same shader behind `uPhone > 0.5`: each picture
//     slides 10% of the screen on easeInOut(p), same threshold, no multi-tap work.
//   - `uReduced > 0.5` removes wobble and colour split (the stage also turns the
//     scrubbed join into a cut).

let count = 0;

/**
 * defineJoin({ name, glsl, uniforms, colour, needs, veil, prepare })
 *   name      shown in the debug panel and in stats
 *   glsl      the shader text described above
 *   uniforms  { uName: { value } } extra uniforms
 *   colour    'fog' | 'paper' | 'ink' | 'accent' | 'shade' | THREE.Color: fills uJoinColour
 *   needs     (p) => ({ a, b }): which rooms must draw at this progress (default both)
 *   veil      (p) => [a, b]: 0..1 fog boost for each room, sent to its materials as uVeil
 *   prepare   (uniforms, { p, direction, state, stage }): per-frame hook before the pass
 *   dispose   (): free any texture the join made for itself (the site calls join.dispose())
 * Returns the join object to pass as `join:` to the Stage or to a chapter.
 */
export function defineJoin(spec) {
  if (!spec || typeof spec.glsl !== 'string' || !/void\s+join\s*\(/.test(spec.glsl)) {
    throw new Error('Stage join: glsl must define void join(vec2 uv, float p, out vec3 colour, out vec3 glow)');
  }
  return {
    id: ++count,
    name: spec.name || 'join' + count,
    glsl: spec.glsl,
    uniforms: spec.uniforms || {},
    colour: spec.colour || 'fog',
    needs: spec.needs || null,
    veil: spec.veil || null,
    prepare: spec.prepare || null,
    dispose: spec.dispose || (() => {}),
    isJoin: true,
  };
}
