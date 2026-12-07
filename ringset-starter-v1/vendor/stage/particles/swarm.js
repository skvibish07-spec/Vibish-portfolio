// A small flock or school: a few dozen bodies that follow a path loosely,
// keep out of each other's way and scatter from the pointer. One draw call.
//
//   const school = particles.swarm(stage, {
//     path: [[-4, 0, 0], [0, 1.2, -2], [4, 0, 0], [0, -1.2, 2]],   // a closed loop through these points
//     camera, room: 'pond',
//   });
//   scene.add(school);
//
// options
//   count     60 (40% on the phone tier)
//   path      points of a closed loop (arrays or Vector3), or (t, target) => target for t 0..1
//   speed     0.04 laps per second; each body has its own pace
//   spread    0.8: how far from the path they keep (room units)
//   pull      0.006, friction 0.93: a weak pull and little friction make them overshoot and trail loosely
//   avoid     1.8: how far they keep from the pointer, measured across the line of sight (so they clear
//             the place under the cursor at any depth); fear 0.16: how hard they turn away; top 0.14: top speed
//   apart     0.45: distance they keep from each other
//   shape     'fish' | 'bird'; size 0.34; colour 'ink'; colour2 'shade'; wiggle 1
// The simulation runs on the stage clock, so it stands still under reduced
// motion (the bodies rest spread along the path) and while time is frozen.

import {
  InstancedMesh, InstancedBufferAttribute, BufferGeometry, BufferAttribute, ShaderMaterial, CatmullRomCurve3, Vector3, Matrix4, Quaternion, Vector4, DoubleSide,
} from '../lib/three.module.min.js';
import { CHUNK } from '../render/chunks.js';
import { pointerRay } from '../field/pick.js';
import { resolve, colour, rng, register, unregister, keepDrawing, countFor } from './shared.js';

const VERTEX = CHUNK.vert + /* glsl */ `
attribute vec2 aBody;          // phase, tint
uniform vec4 uSwarm;           // wiggle, beat, kind (0 fish, 1 bird), spare
varying vec3 vNormalV;
varying float vTint;
void main() {
  vec3 p = position;
  float beat = uTime * uSwarm.y + aBody.x * STAGE_TAU;
  if (uSwarm.z < 0.5) {
    // Fish: the body bends from side to side, more toward the tail.
    float tail = 1.0 - smoothstep(-0.55, 0.35, p.z);
    p.x += sin(beat - p.z * 4.0) * 0.13 * tail * tail * uSwarm.x;
  } else {
    // Bird: the wings beat, more toward the tips.
    p.y += sin(beat) * abs(p.x) * 0.55 * uSwarm.x;
  }
  mat4 m = modelMatrix * instanceMatrix;
  vec4 mv = viewMatrix * m * vec4(p, 1.0);
  vNormalV = normalize(mat3(viewMatrix) * mat3(m) * normal);
  vTint = aBody.y;
  gl_Position = projectionMatrix * mv;
}`;

const FRAGMENT = CHUNK.frag + CHUNK.shade + /* glsl */ `
uniform vec3 uColour;
uniform vec3 uColour2;
varying vec3 vNormalV;
varying float vTint;
void main() {
  vec3 n = normalize(vNormalV);
  n = gl_FrontFacing ? n : -n;
  float ndl = dot(n, normalize(vec3(-0.35, 0.75, 0.55))) * 0.5 + 0.5;
  vec3 base = mix(uColour, uColour2, vTint);
  vec3 c = mix(shadeOf(base), base, smoothstep(0.3, 0.65, ndl));
  c += base * pow(1.0 - abs(n.z), 3.0) * 0.35;
  gl_FragColor = vec4(c, 1.0);
  gBloom = vec4(0.0, 0.0, 0.0, 1.0);
}`;

/** A body pointing along +z, about one unit long: fish (flat sides, a tail fin) or bird (two wings). */
function bodyGeometry(kind) {
  const v = [];
  const tri = (a, b, c) => v.push(...a, ...b, ...c);
  // A body is a run of four-cornered rings (top, right, bottom, left) from nose to tail stem.
  const body = (nose, rings, stem) => {
    const corners = rings.map(([z, up, down, side]) => [[0, up, z], [side, 0, z], [0, -down, z], [-side, 0, z]]);
    for (let k = 0; k < 4; k++) tri(nose, corners[0][k], corners[0][(k + 1) % 4]);
    for (let r = 0; r < corners.length - 1; r++) {
      for (let k = 0; k < 4; k++) {
        const a = corners[r][k], b = corners[r][(k + 1) % 4], c = corners[r + 1][k], d = corners[r + 1][(k + 1) % 4];
        tri(a, c, b); tri(b, c, d);
      }
    }
    const last = corners[corners.length - 1];
    for (let k = 0; k < 4; k++) tri(last[k], stem, last[(k + 1) % 4]);
  };
  if (kind === 'bird') {
    body([0, 0, 0.5], [[0.28, 0.07, 0.06, 0.07], [-0.05, 0.08, 0.07, 0.09]], [0, 0, -0.5]);
    // two wings, swept back, and a flat tail
    tri([0.06, 0.03, 0.2], [0.85, 0.03, -0.22], [0.08, 0.03, -0.12]);
    tri([-0.06, 0.03, 0.2], [-0.08, 0.03, -0.12], [-0.85, 0.03, -0.22]);
    tri([0, 0.01, -0.38], [0.13, 0.01, -0.62], [-0.13, 0.01, -0.62]);
  } else {
    body([0, 0, 0.52], [[0.3, 0.13, 0.11, 0.07], [0.02, 0.17, 0.14, 0.085], [-0.22, 0.09, 0.08, 0.05]], [0, 0, -0.4]);
    // a forked tail and a back fin: flat, drawn from both sides
    tri([0, 0, -0.36], [0, 0.2, -0.64], [0, 0.02, -0.52]);
    tri([0, 0, -0.36], [0, -0.02, -0.52], [0, -0.18, -0.62]);
    tri([0, 0.15, 0.12], [0, 0.27, -0.1], [0, 0.1, -0.16]);
  }
  const position = new Float32Array(v), normal = new Float32Array(v.length);
  const a = new Vector3(), b = new Vector3(), c = new Vector3();
  for (let i = 0; i < position.length; i += 9) {
    a.fromArray(position, i); b.fromArray(position, i + 3); c.fromArray(position, i + 6);
    b.sub(a); c.sub(a); b.cross(c).normalize();
    for (let k = 0; k < 3; k++) b.toArray(normal, i + k * 3);
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(position, 3));
  g.setAttribute('normal', new BufferAttribute(normal, 3));
  return g;
}

/** particles.swarm(stage?, options): see the top of this file. */
export function swarm(a, b) {
  const [stage, given] = resolve(a, b);
  const o = { count: 60, speed: 0.04, spread: 0.8, pull: 0.006, friction: 0.93, avoid: 1.8, fear: 0.16, apart: 0.45, top: 0.14, shape: 'fish', size: 0.34, colour: 'ink', colour2: 'shade', wiggle: 1, ...given };
  if (!o.path) throw new Error('Stage particles: swarm needs a `path` (points of a closed loop, or a function of t).');
  const count = countFor(stage, o.count, 0.5);
  const random = rng(o.seed || 61);
  let along;
  if (typeof o.path === 'function') along = o.path;
  else {
    const curve = new CatmullRomCurve3(o.path.map((p) => (p.isVector3 ? p : new Vector3(...p))), true, 'centripetal');
    along = (t, target) => curve.getPoint(((t % 1) + 1) % 1, target);
  }
  const room = o.room ? stage.chapters.rooms.get(o.room) : null;

  const geometry = bodyGeometry(o.shape);
  const body = new Float32Array(count * 2);
  const agents = [];
  const ahead = new Vector3();
  for (let i = 0; i < count; i++) {
    const u = i / count + random() * 0.6 / count;
    const offset = new Vector3(random() - 0.5, random() - 0.5, random() - 0.5).multiplyScalar(2);
    const pos = along(u, new Vector3()).addScaledVector(offset, o.spread);
    const dir = along(u + 0.01, ahead).sub(along(u, new Vector3())).normalize().clone();
    agents.push({ u, pace: 0.8 + random() * 0.45, offset, pos, vel: dir.clone().multiplyScalar(0.01), dir, phase: random() * 10, scale: o.size * (0.75 + random() * 0.5) });
    body[i * 2] = random(); body[i * 2 + 1] = random();
  }
  geometry.setAttribute('aBody', new InstancedBufferAttribute(body, 2));
  const uniforms = {
    uSwarm: { value: new Vector4(o.wiggle * (stage.quality.reduced ? 0 : 1), o.shape === 'bird' ? 9 : 7, o.shape === 'bird' ? 1 : 0, 0) },
    uColour: colour(stage, o.colour, 'ink'), uColour2: colour(stage, o.colour2, 'shade'),
  };
  const material = stage.signals.bind(new ShaderMaterial({ vertexShader: VERTEX, fragmentShader: FRAGMENT, side: DoubleSide }), uniforms);
  material.name = 'particles:swarm';
  const object = new InstancedMesh(geometry, material, count);
  object.frustumCulled = false;
  object.name = material.name;
  keepDrawing(stage, object);

  const matrix = new Matrix4(), quat = new Quaternion(), scale = new Vector3(), forward = new Vector3(0, 0, 1);
  const target = new Vector3(), away = new Vector3(), at = new Vector3(), want = new Vector3();
  const place = () => {
    for (let i = 0; i < count; i++) {
      const g = agents[i];
      quat.setFromUnitVectors(forward, g.dir);
      scale.setScalar(g.scale);
      matrix.compose(g.pos, quat, scale);
      object.setMatrixAt(i, matrix);
    }
    object.instanceMatrix.needsUpdate = true;
  };
  place();

  let seen = -10;
  const mark = object.onBeforeRender;
  object.onBeforeRender = (...args) => { seen = stage.clock.frame; mark(...args); };

  const update = (dt, time) => {
    if (dt <= 0) return;
    if (!room && stage.clock.frame - seen > 3) return;         // not on screen: rest
    const s = Math.min(dt * 60, 3);
    const ptr = stage.pointer;
    const sight = o.camera && ptr.presence > 0.02 ? pointerRay(stage, o.camera) : null;
    const fr = Math.pow(o.friction, s);
    for (let i = 0; i < count; i++) {
      const g = agents[i];
      g.u += o.speed * g.pace * dt;
      along(g.u, target).addScaledVector(g.offset, o.spread);
      // Follow the path, with a wander of its own.
      g.vel.addScaledVector(want.subVectors(target, g.pos), o.pull * s);
      g.vel.x += Math.sin(time * 1.3 + g.phase) * 0.0016 * s;
      g.vel.y += Math.sin(time * 1.7 + g.phase * 2.1) * 0.0012 * s;
      g.vel.z += Math.cos(time * 1.1 + g.phase * 1.3) * 0.0016 * s;
      // Keep clear of the pointer.
      if (sight) {
        away.subVectors(g.pos, sight.closestPointToPoint(g.pos, at));
        const d = away.length();
        if (d < o.avoid && d > 1e-4) { const k = 1 - d / o.avoid; g.vel.addScaledVector(away, k * k * o.fear * ptr.presence * s / d); }
      }
      // Keep clear of each other.
      for (let j = i + 1; j < count; j++) {
        const h = agents[j];
        away.subVectors(g.pos, h.pos);
        const d2 = away.lengthSq();
        if (d2 < o.apart * o.apart && d2 > 1e-8) {
          const d = Math.sqrt(d2), k = (1 - d / o.apart) * 0.006 * s / d;
          g.vel.addScaledVector(away, k); h.vel.addScaledVector(away, -k);
        }
      }
      g.vel.multiplyScalar(fr);
      let speed = g.vel.length();
      if (speed > o.top) { g.vel.multiplyScalar(o.top / speed); speed = o.top; }     // a fright, not a teleport
      g.pos.addScaledVector(g.vel, s);
      if (speed > 1e-5) g.dir.lerp(want.copy(g.vel).multiplyScalar(1 / speed), 1 - Math.pow(0.85, s)).normalize();
    }
    place();
  };
  const off = stage.onFrame(update, room ? { room: o.room } : {});

  object.agents = agents;
  object.count = count;
  object.dispose = () => {
    off();
    unregister(stage, object);
    geometry.dispose();
    material.dispose();
    object.dispose = () => {};
    if (object.parent) object.parent.remove(object);
  };
  return register(stage, object);
}
