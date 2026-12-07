// Stateless points: one draw call, nothing uploaded per frame. Every position
// is worked out in the vertex shader from a seed and the time, so 60,000 points
// cost the CPU nothing. All of them read the pointer field: the wake pushes them.
//
//   scene.add(particles.points(stage, { preset: 'dust' }));
//   scene.add(particles.points({ preset: 'snow', count: 6000, box: [14, 8, 10], centre: [0, 1, -2] }));
//
// Presets: dust, snow, embers, pollen, rain, bubbles, sparks, fireflies.
//
// options (defaults come from the preset)
//   count      points; the phone tier draws 40% of them                              up to 60,000
//   box        [x, y, z] size of the volume they fill and wrap in (room units)       [10, 6, 8]
//   centre     [x, y, z]; `follow: camera` keeps the volume around a camera instead  [0, 0, 0]
//   drift      [x, y, z] units per second (fall, rise, wind); each point has its own mass
//   size       world units; the size on screen is divided by the distance
//   wobble     sine wobble amplitude; wobbleSpeed
//   layers     3: depth slices from near to far (far ones are dimmer)
//   focus      { distance, range, blur 1 }: points away from `distance` grow soft and faint, with no blur pass
//   colour, colour2   palette words or CSS colours; each point sits somewhere between the two
//   opacity, twinkle (blinks per second), bloom (share sent to the bloom output)
//   light      false: specks that cover what is behind them. true: light that adds
//   shape      'disc' | 'flake' | 'streak' | 'ring' | 'spark'
//   push       1: how far the pointer field moves them
//   pulse      { at: [x, y, z], speed 0.8, spacing 0.2, lift 0.15, grow 1, colour }: rings travel out through the points
// Returns a Points object with `material`, `set(options)` and `dispose()`.
// Reduced motion: time stands still, so they hold their places; the pointer still pushes them.

import { Points, BufferGeometry, BufferAttribute, ShaderMaterial, Vector3, Vector4 } from '../lib/three.module.min.js';
import { CHUNK } from '../render/chunks.js';
import { fieldOf } from '../field/field.js';
import { resolve, colour, PREMULTIPLIED, rng, register, unregister, keepDrawing, countFor } from './shared.js';

const SHAPES = { disc: 0, flake: 1, streak: 2, ring: 3, spark: 4 };

/** Presets. Colours are palette words, so every preset follows the site. */
export const POINT_PRESETS = {
  dust: { count: 6000, box: [10, 6, 8], drift: [0.05, 0.03, 0], size: 0.03, wobble: 0.14, wobbleSpeed: 0.35, colour: 'ink', colour2: 'shade', opacity: 0.5, shape: 'disc', push: 1.2, focus: { distance: 6, range: 5, blur: 1 } },
  snow: { count: 6000, box: [14, 9, 10], drift: [0.25, -0.9, 0], size: 0.06, wobble: 0.1, wobbleSpeed: 0.6, colour: '#ffffff', colour2: 'paper', opacity: 0.9, shape: 'flake', push: 1, focus: { distance: 6, range: 6, blur: 1 } },
  embers: { count: 900, box: [8, 6, 6], drift: [0.12, 0.7, 0], size: 0.045, wobble: 0.22, wobbleSpeed: 0.9, colour: 'accent', colour2: '#fff1c9', opacity: 1, shape: 'disc', light: true, bloom: 0.6, twinkle: 1.6, push: 1.4, rise: true },
  pollen: { count: 1500, box: [10, 6, 8], drift: [0.1, 0.02, 0.02], size: 0.06, wobble: 0.3, wobbleSpeed: 0.25, colour: 'accent', colour2: 'paper', opacity: 0.75, shape: 'disc', bloom: 0.2, push: 1.6, focus: { distance: 6, range: 4, blur: 1.4 } },
  rain: { count: 4000, box: [14, 10, 8], drift: [-0.8, -11, 0], size: 0.5, wobble: 0, wobbleSpeed: 0, colour: 'paper', colour2: 'fog', opacity: 0.35, shape: 'streak', push: 0.5 },
  bubbles: { count: 500, box: [9, 7, 6], drift: [0, 0.4, 0], size: 0.16, wobble: 0.25, wobbleSpeed: 0.7, colour: 'paper', colour2: 'accent', opacity: 0.8, shape: 'ring', bloom: 0.15, push: 1.5, rise: true },
  sparks: { count: 500, box: [1, 1, 1], drift: [0, 0, 0], size: 0.05, wobble: 0, wobbleSpeed: 0, colour: 'accent', colour2: '#fff6dc', opacity: 1, shape: 'spark', light: true, bloom: 0.7, push: 0.6, burst: { speed: 3, gravity: 3.2, rate: 0.8, up: 0.6 } },
  fireflies: { count: 160, box: [10, 5, 8], drift: [0.02, 0, 0], size: 0.09, wobble: 0.9, wobbleSpeed: 0.22, colour: 'accent', colour2: '#f4ffb0', opacity: 1, shape: 'disc', light: true, bloom: 0.7, twinkle: 0.45, push: 2 },
};

const VERTEX = CHUNK.vert + CHUNK.field + /* glsl */ `
attribute vec4 aRand;          // phase, mass, size, layer pick
uniform vec3 uBox;
uniform vec3 uCentre;
uniform vec3 uDrift;
uniform vec4 uShape;           // size, wobble amplitude, wobble speed, field push
uniform vec4 uFocus;           // distance, range, blur gain, layers
uniform vec4 uLook;            // opacity, twinkle rate, wall fade, rise fade
uniform vec4 uPulse;           // strength, speed, spacing, lift
uniform vec4 uPulseAt;         // xyz, grow
uniform vec4 uBurst;           // speed, gravity, rate, upward lean
varying vec4 vLook;            // alpha, blur, seed, pulse
void main() {
  float layers = max(uFocus.w, 1.0);
  float layer = min(floor(aRand.w * layers), layers - 1.0);
  float far = layers > 1.0 ? layer / (layers - 1.0) : 0.5;
  float mass = 0.55 + aRand.y * 0.9;
  float alpha = uLook.x;
  float size = uShape.x * (0.55 + aRand.z * 0.9);
#if POINT_MOTION == 1
  // Burst: every point is thrown from the centre again and again, each on its own beat.
  float age = fract(uTime * uBurst.z * (0.6 + aRand.y * 0.8) + aRand.x);
  vec3 dir = normalize(position - 0.5 + vec3(0.0, uBurst.w, 0.0));
  vec3 p = uCentre + dir * (uBurst.x * age * (0.35 + aRand.z)) - vec3(0.0, uBurst.y * age * age, 0.0);
  alpha *= (1.0 - age) * (1.0 - age);
  size *= 1.0 - 0.6 * age;
#else
  // A lattice that fills space and repeats every box: the copy nearest the centre is the one drawn.
  vec3 seed = position;
  seed.z = 1.0 - (layer + seed.z) / layers;
  vec3 world = seed * uBox + uDrift * (uTime * mass);
  vec3 q = fract((world - uCentre) / uBox + 0.5);
  vec3 p = uCentre + (q - 0.5) * uBox;
  float ph = aRand.x * STAGE_TAU;
  float ws = uTime * uShape.z;
  p += vec3(sin(ws * (0.6 + aRand.y) + ph), sin(ws * 0.8 * (0.5 + aRand.z) + ph * 1.7), sin(ws * 0.7 + ph * 2.3)) * uShape.y * (0.4 + aRand.z);
  // No pop at the walls of the box.
  vec3 wall = smoothstep(vec3(0.0), vec3(uLook.z), q) * smoothstep(vec3(0.0), vec3(uLook.z), 1.0 - q);
  alpha *= wall.x * wall.y * wall.z;
  alpha *= mix(1.0, 0.55, far);
  if (uLook.w > 0.0) alpha *= 1.0 - q.y * uLook.w;           // rising things burn out
#endif
  float pulse = 0.0;
  if (uPulse.x > 0.0) {
    float d = distance(p, uPulseAt.xyz);
    pulse = pow(0.5 + 0.5 * sin(d / max(uPulse.z, 1e-3) - uTime * uPulse.y - 1.0), 60.0) * uPulse.x;
    p.y += pulse * uPulse.w;
    size *= 1.0 + pulse * uPulseAt.w;
  }
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  // The pointer's wake pushes the point across the screen.
  vec3 push = fieldPush(projectionMatrix * mv, uShape.w * (0.5 + 0.5 * mass));
  mv.xy += push.xy;
  gl_Position = projectionMatrix * mv;
  float dist = max(-mv.z, 0.05);
  float blur = clamp(abs(dist - uFocus.x) / max(uFocus.y, 1e-3), 0.0, 1.0) * uFocus.z;
  float px = size * projectionMatrix[1][1] * uResolution.y * 0.5 / dist;
  px *= 1.0 + 2.5 * blur;
  alpha /= pow(1.0 + 2.5 * blur, 1.3);
  if (uLook.y > 0.0) alpha *= pow(0.5 + 0.5 * sin(uTime * uLook.y * STAGE_TAU * (0.6 + aRand.y) + aRand.x * STAGE_TAU), 3.0);
  // Smaller than a pixel and a half: keep the size, lose the light instead.
  float small = min(px / 1.5, 1.0);
  alpha *= small * small;
  gl_PointSize = clamp(px, 1.5, 120.0);
  vLook = vec4(alpha, blur, aRand.x, pulse);
}`;

const FRAGMENT = CHUNK.frag + /* glsl */ `
uniform vec3 uColour;
uniform vec3 uColour2;
uniform vec3 uPulseColour;
uniform vec4 uOut;             // solid (1 covers, 0 adds), bloom share, spare, spare
varying vec4 vLook;
void main() {
  vec2 c = gl_PointCoord - 0.5;
  float d = length(c) * 2.0;
  float a;
#if POINT_SHAPE == 2
  // Streak: a thin line the height of the sprite, bright at the head.
  float across = 1.0 - smoothstep(0.02, 0.07, abs(c.x));
  a = across * smoothstep(-0.5, 0.4, c.y) * (1.0 - smoothstep(0.42, 0.5, abs(c.y)));
#elif POINT_SHAPE == 3
  // Ring: a thin wall, a faint body and one highlight.
  float wall = smoothstep(0.62, 0.82, d) * (1.0 - smoothstep(0.86, 1.0, d));
  float shine = 1.0 - smoothstep(0.0, 0.16, length(c - vec2(-0.16, -0.18)));
  a = wall * 0.9 + (1.0 - smoothstep(0.7, 0.95, d)) * 0.1 + shine * 0.7;
#elif POINT_SHAPE == 4
  // Spark: a hot core with four short rays.
  float rays = max(1.0 - smoothstep(0.0, 0.07, abs(c.x)), 1.0 - smoothstep(0.0, 0.07, abs(c.y))) * (1.0 - smoothstep(0.2, 1.0, d));
  a = max(pow(max(1.0 - d, 0.0), 2.5), rays * 0.7);
#else
  // Soft disc: sharper in focus, wider and softer out of it.
  a = pow(1.0 - smoothstep(mix(0.5, 0.0, clamp(vLook.y, 0.0, 1.0)), 1.0, d), 1.5);
#if POINT_SHAPE == 1
  a *= 0.75 + 0.25 * sin(atan(c.y, c.x) * 6.0 + vLook.z * 40.0);
#endif
#endif
  a *= vLook.x;
  if (a < 0.003) discard;
  vec3 col = mix(uColour, uColour2, fract(vLook.z * 7.31));
  col = mix(col, uPulseColour, clamp(vLook.w, 0.0, 1.0));
  gl_FragColor = vec4(col * a, a * uOut.x);
  gBloom = vec4(col * a * uOut.y, a * uOut.x);
}`;

/** particles.points(stage?, options): see the top of this file. */
export function points(a, b) {
  const [stage, given] = resolve(a, b);
  const preset = POINT_PRESETS[given.preset || 'dust'];
  if (!preset) throw new Error(`Stage particles: preset "${given.preset}" is not one of ${Object.keys(POINT_PRESETS).join(', ')}.`);
  const o = { layers: 3, ...preset, ...given };
  if (!(o.shape in SHAPES)) throw new Error(`Stage particles: shape "${o.shape}" is not one of ${Object.keys(SHAPES).join(', ')}.`);
  fieldOf(stage);                                            // the wake pushes them; make sure there is a field
  const count = Math.min(countFor(stage, o.count), 60000);
  const random = rng(o.seed || 7);
  const seeds = new Float32Array(count * 3), rand = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) {
    seeds[i * 3] = random(); seeds[i * 3 + 1] = random(); seeds[i * 3 + 2] = random();
    rand[i * 4] = random(); rand[i * 4 + 1] = random(); rand[i * 4 + 2] = random(); rand[i * 4 + 3] = random();
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(seeds, 3));
  geometry.setAttribute('aRand', new BufferAttribute(rand, 4));

  const focus = o.focus || {}, pulse = o.pulse || null, burst = o.burst || null;
  const uniforms = {
    uBox: { value: new Vector3(...o.box) },
    uCentre: { value: new Vector3(...(o.centre || [0, 0, 0])) },
    uDrift: { value: new Vector3(...o.drift) },
    uShape: { value: new Vector4(o.size, o.wobble, o.wobbleSpeed, 0.5 * (o.push == null ? 1 : o.push)) },
    uFocus: { value: new Vector4(focus.distance == null ? 6 : focus.distance, focus.range == null ? 6 : focus.range, o.focus ? (focus.blur == null ? 1 : focus.blur) : 0, o.layers) },
    uLook: { value: new Vector4(o.opacity, o.twinkle || 0, 0.07, o.rise ? 0.85 : 0) },
    uPulse: { value: new Vector4(pulse ? 1 : 0, pulse && pulse.speed != null ? pulse.speed : 0.8, pulse && pulse.spacing != null ? pulse.spacing : 0.2, pulse && pulse.lift != null ? pulse.lift : 0.15) },
    uPulseAt: { value: new Vector4(...(pulse && pulse.at ? pulse.at : [0, 0, 0]), pulse && pulse.grow != null ? pulse.grow : 1) },
    uBurst: { value: new Vector4(burst ? burst.speed : 0, burst ? burst.gravity : 0, burst ? burst.rate : 0, burst ? burst.up : 0) },
    uColour: colour(stage, o.colour, 'ink'),
    uColour2: colour(stage, o.colour2 == null ? o.colour : o.colour2, 'ink'),
    uPulseColour: colour(stage, pulse && pulse.colour, 'accent'),
    uOut: { value: new Vector4(o.light ? 0 : 1, o.bloom || 0, 0, 0) },
  };
  const material = new ShaderMaterial({
    vertexShader: VERTEX, fragmentShader: FRAGMENT,
    defines: { POINT_SHAPE: SHAPES[o.shape], POINT_MOTION: burst ? 1 : 0 },
    ...PREMULTIPLIED,
  });
  stage.signals.bind(material, uniforms);
  material.name = 'points:' + (given.preset || 'dust');

  const object = new Points(geometry, material);
  object.frustumCulled = false;                             // positions are made in the shader
  object.renderOrder = o.order == null ? 10 : o.order;
  object.name = material.name;
  keepDrawing(stage, object);

  // Keep the volume round a camera: the lattice stays put in the world, so nothing slides with the view.
  let off = null;
  if (o.follow && o.follow.isCamera) {
    const eye = new Vector3(), ahead = new Vector3();
    off = stage.onFrame(() => {
      o.follow.getWorldPosition(eye);
      o.follow.getWorldDirection(ahead);
      uniforms.uCentre.value.copy(eye).addScaledVector(ahead, o.box[2] * 0.5);
    }, { order: 1 });
  }

  object.set = (next = {}) => {
    if (next.centre) uniforms.uCentre.value.set(...next.centre);
    if (next.drift) uniforms.uDrift.value.set(...next.drift);
    if (next.size != null) uniforms.uShape.value.x = next.size;
    if (next.push != null) uniforms.uShape.value.w = 0.5 * next.push;
    if (next.opacity != null) uniforms.uLook.value.x = next.opacity;
    if (next.pulse) { uniforms.uPulse.value.x = 1; if (next.pulse.at) uniforms.uPulseAt.value.set(...next.pulse.at, uniforms.uPulseAt.value.w); }
    stage.invalidate(2);
    return object;
  };
  object.dispose = () => {
    if (off) off();
    unregister(stage, object);
    geometry.dispose();
    material.dispose();
    if (object.parent) object.parent.remove(object);
  };
  return register(stage, object);
}
