// Ringset demo: the WebGL world. Supporting code for the Ringset website prompt.
// Creates the Sitepeel Engine stage (palette, motion, ring join, torch light) and its five rooms:
// face (rock face and cutterhead), bore (concrete-lined tunnel), drives (six parallel drives and the
// round button), cab (the empty driver's cab with the phone) and portal (breakthrough into daylight).
// Words painted inside the scenes come from ./scene-words.js. The page (js/page.js) imports this
// module, registers the chapters and calls stage.start().
import { Vector3, Vector4, Mesh, PlaneGeometry, ShaderMaterial, CanvasTexture, Color, Vector2, BoxGeometry, CapsuleGeometry, MeshBasicMaterial, DoubleSide, LinearFilter, ClampToEdgeWrapping, RepeatWrapping, IcosahedronGeometry } from '../vendor/stage/lib/three.module.min.js';
import { Stage, joins, materials, pictures, text, particles, field, CHUNK } from '../vendor/stage/stage.js';
import { WORDS, FONT } from './scene-words.js';
// --- world/1-stage.js



// The concrete ring: joints and bolt pockets, used as the edge of every room change.
function segmentEdge(ctx, size) {
  const c = size / 2;
  ctx.fillStyle = '#808080'; ctx.fillRect(0, 0, size, size);
  for (let i = 0; i < 1400; i++) {
    const v = 90 + Math.random() * 90 | 0;
    ctx.fillStyle = `rgb(${v},${v},${v})`;
    ctx.fillRect(Math.random() * size, Math.random() * size, 1 + Math.random() * 3, 1 + Math.random() * 3);
  }
  ctx.strokeStyle = '#111'; ctx.lineWidth = size * 0.012;
  for (let i = 0; i < 6; i++) {
    const a = i / 6 * Math.PI * 2 + 0.2;
    ctx.beginPath(); ctx.moveTo(c, c); ctx.lineTo(c + Math.cos(a) * size, c + Math.sin(a) * size); ctx.stroke();
    for (let k = 0; k < 3; k++) {
      const r = size * (0.2 + k * 0.13), b = a + 0.26;
      ctx.fillStyle = '#1a1a1a';
      ctx.beginPath(); ctx.arc(c + Math.cos(b) * r, c + Math.sin(b) * r, size * 0.016, 0, 7); ctx.fill();
    }
  }
}

const stage = new Stage({
  palette: { paper: '#0e0d0b', ink: '#e9e2d2', accent: '#f2c77e', shade: '#2b2823', fog: '#14120f' },
  motion: { curve: [0.16, 1, 0.3, 1], wipe: [0.76, 0, 0.24, 1], durations: [0.3, 0.8, 1.2], stagger: 0.08 },
  join: joins.ringBurst({ centre: [0.5, 0.5], colours: ['shade', '#413d36', 'paper', 'fog'], gap: 0.1, shadow: 0.5, zoom: 0.14, edge: { material: 'noise', texture: segmentEdge, amount: 0.8, rim: 4, rimColour: 'accent' } }),
  lens: pictures.lens({ mode: 'engraving', hover: false }),
  field: 'paint',
  pointer: { ghostAfter: 0.4 },
  finish: { grain: 0.04, vignette: 0.18, fringe: 0.003, bloom: 0.55, bend: 0.006, exposure: 1 },
});

// The torch: the one light on the site, a mask at the pointer laid over painted rooms.
const torchState = new Vector4(0.5, 0.52, 1, 0);
const torchAspect = new Vector3(1.6, 0, 0);
const addTorch = () => stage.pipeline.addEffect({
  name: 'torch',
  slot: 'hdr',
  uniforms: {
    uTorchState: { value: torchState },
    uTorchAspect: { value: torchAspect },
    uTorchField: stage.signals.uniforms.uField,
  },
  glsl: /* glsl */`
    uniform vec4 uTorchState;
    uniform vec3 uTorchAspect;
    uniform sampler2D uTorchField;
    vec3 torch(vec3 colour, vec2 uv) {
      float aspect = uTorchAspect.x;
      vec2 d = (uv - uTorchState.xy) * vec2(aspect, 1.0);
      float radius = (0.42 + uTorchAspect.y * 0.1) * (aspect < 0.8 ? 0.7 : 1.0);
      float r = length(d);
      float pool = smoothstep(radius, radius * 0.18, r);
      float core = smoothstep(radius * 0.42, 0.0, r);
      float flick = uTorchState.w;
      vec4 f = texture(uTorchField, uv);
      float warmTrail = clamp(f.b, 0.0, 1.0);
      vec3 warm = vec3(1.0, 0.86, 0.62);
      vec3 lit = colour * (0.16 + pool * pool * warm * (1.5 + flick) + core * warm * 0.5 + warmTrail * warm * 0.42);
      return mix(colour, lit, uTorchState.z);
    }
  `,
});
stage._fieldEffects = (stage._fieldEffects || []).concat(addTorch);

let torchOpen = 1;
function setTorch(v) { torchOpen = v; }

stage.onFrame((dt, t) => {
  const p = stage.pointer;
  torchState.x = p.uv.x;
  torchState.y = p.uv.y;
  torchState.z = torchOpen;
  const a = stage.amplitude;
  torchState.w = (Math.sin(t * 13.1) * 0.5 + Math.sin(t * 29.7) * 0.3 + Math.sin(t * 5.3) * 0.4) * 0.06 * a;
  torchAspect.x = stage.size.width / stage.size.height;
  torchAspect.y = p.speed;
}, { order: 50 });


const smoothstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const fontsReady = Promise.race([
  Promise.all([document.fonts.load(`700 80px "${FONT.display}"`), document.fonts.load(`400 40px "${FONT.body}"`)]),
  new Promise((r) => setTimeout(r, 1800)),
]).catch(() => {});
stage.wait(fontsReady);

// A painted room is one fullscreen picture computed from the rig's camera.
const QUAD_VERT = /* glsl */`
varying vec2 vUv;
varying vec3 vRay;
void main() {
  vUv = uv;
  vec4 r = inverse(projectionMatrix) * vec4(position.xy, 1.0, 1.0);
  vRay = (inverse(viewMatrix) * vec4(r.xyz / r.w, 0.0)).xyz;
  gl_Position = vec4(position.xy, 0.9998, 1.0);
}`;

function fullscreen(scene, signals, frag, uniforms) {
  const mat = signals.bind(new ShaderMaterial({ vertexShader: QUAD_VERT, fragmentShader: frag, depthWrite: false, depthTest: false }), uniforms);
  const quad = new Mesh(new PlaneGeometry(2, 2), mat);
  quad.frustumCulled = false; quad.renderOrder = -10;
  scene.add(quad);
  return mat;
}

const ROCK_GLSL = /* glsl */`
float rockH(vec2 p) {
  float large = 1.0 - abs(fbm(p * 2.3 + 2.0) * 2.0 - 1.0);
  float fine = 1.0 - abs(fbm(p * 7.5 + 8.0) * 2.0 - 1.0);
  return large * 0.6 + fine * 0.4;
}
vec4 plates(vec2 x) {
  vec2 n = floor(x), f = fract(x);
  vec2 mg = vec2(0.0), mr = vec2(0.0);
  float md = 8.0;
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
    vec2 g = vec2(float(i), float(j));
    vec2 r = g + hash22(n + g) - f;
    float d = dot(r, r);
    if (d < md) { md = d; mr = r; mg = g; }
  }
  float edgeD = 8.0;
  for (int j = -2; j <= 2; j++) for (int i = -2; i <= 2; i++) {
    vec2 g = mg + vec2(float(i), float(j));
    vec2 r = g + hash22(n + g) - f;
    if (dot(mr - r, mr - r) > 0.00001) edgeD = min(edgeD, dot(0.5 * (mr + r), normalize(r - mr)));
  }
  return vec4(hash12(n + mg), edgeD, n + mg + hash22(n + mg));
}
float specks(vec2 p, float scale, float drift) {
  vec2 g = p * scale + vec2(uTime * 0.03, -uTime * drift);
  vec2 i = floor(g), f = fract(g);
  vec2 h = hash22(i);
  float d = length(f - 0.5 - (h - 0.5) * 0.7);
  return smoothstep(0.075, 0.0, d) * step(0.62, h.x);
}`;


// --- world/room-bore.js
// The concrete-lined bore. A ray meets a cylinder, so every ring is exact and costs nothing.
const RING_L = 1.5, BORE_R = 3;
const STENCIL_START = 19, STENCIL_LEN = 5;
const RACK_START = 15.5, RACK_N = WORDS.rackSize;

const BORE_FRAG = CHUNK.frag + CHUNK.noise + CHUNK.common + CHUNK.field + /* glsl */`
uniform float uBuildRing, uBuildCount, uRackSel;
uniform sampler2D tDigits, tStencil;
varying vec3 vRay;
varying vec2 vUv;
const float L = ${RING_L.toFixed(2)};
const float R = ${BORE_R.toFixed(2)};

float digitAt(float ring, vec2 uv) {
  float cell = floor(uv.x * 4.0);
  if (cell < 0.0 || cell > 3.0 || uv.y < 0.0 || uv.y > 1.0) return 0.0;
  float d = mod(floor(ring / pow(10.0, 3.0 - cell)), 10.0);
  vec2 g = vec2((d + fract(uv.x * 4.0)) / 10.0, uv.y);
  return texture(tDigits, g).r;
}

void main() {
  vec3 ro = cameraPosition;
  vec3 rd = normalize(vRay);
  float a = dot(rd.xy, rd.xy), b = dot(ro.xy, rd.xy), c = dot(ro.xy, ro.xy) - R * R;
  float tc = (-b + sqrt(max(b * b - a * c, 0.0))) / max(a, 1e-5);
  float tf = rd.y < 0.0 ? (-2.05 - ro.y) / rd.y : 1e5;
  bool hitFloor = tf < tc;
  float t = hitFloor ? tf : tc;
  vec3 h = ro + rd * t;
  float zr = -h.z;
  vec2 s = gl_FragCoord.xy / uResolution;

  vec3 col;
  float id = floor(zr / L), fz = fract(zr / L);

  if (hitFloor) {
    float sleepers = smoothstep(0.08, 0.05, abs(fract(zr / 0.75) - 0.5));
    float grit = fbm(h.xz * 6.0);
    col = uShade * (5.0 + grit * 6.0) * (1.0 - sleepers * 0.5);
    float rail = smoothstep(0.08, 0.05, abs(abs(h.x) - 0.72));
    col = mix(col, vec3(0.42, 0.4, 0.36) * (0.7 + grit * 0.3), rail);
  } else {
    float theta = atan(h.y, h.x);
    float stagger = mod(id, 2.0) * 0.5236;
    float segW = 6.2831853 / 6.0;
    float th = theta + 3.1415926 + stagger;
    float sIdx = mod(floor(th / segW), 6.0), sf = fract(th / segW);
    float bc = floor(uBuildCount), bf = fract(uBuildCount);
    float built = id > uBuildRing ? 0.0 : (id == uBuildRing ? (sIdx < bc ? 1.0 : (sIdx == bc ? step(sf, bf) : 0.0)) : 1.0);
    float setting = (id == uBuildRing && sIdx == bc) ? smoothstep(0.05, 0.0, abs(sf - bf)) : 0.0;

    float arcW = segW * R;
    vec2 c1 = vec2(sf * arcW, fz * L);
    float ringJoint = smoothstep(0.04, 0.018, min(fz, 1.0 - fz) * L);
    float segJoint = smoothstep(0.035, 0.016, min(sf, 1.0 - sf) * arcW);
    float boards = fbm(vec2(theta * R * 0.6, zr * 6.0));
    float n = fbm(vec2(theta * R * 2.0, zr * 2.0));
    float pits = smoothstep(0.62, 0.72, fbm(vec2(theta * R * 14.0, zr * 14.0)));
    vec3 concrete = uShade * (8.5 + n * 3.5 + boards * 1.5) * (1.0 - pits * 0.3);

    // Bolt pockets set in from each ring joint.
    float px = abs(mod(sf * 2.0 + 0.5, 1.0) - 0.5) / 2.0 * arcW;
    float pz = min(fz, 1.0 - fz) * L - 0.2;
    float pocket = smoothstep(0.09, 0.06, length(vec2(px, pz)));
    concrete *= 1.0 - pocket * 0.65;

    vec3 surface = concrete;
    surface *= 1.0 - max(ringJoint, segJoint) * 0.9;
    if (id == uBuildRing) surface += uAccent * (0.1 + max(ringJoint, segJoint) * 0.9);
    surface += uAccent * setting * 1.4;

    // Ring number cast into the upper left shoulder.
    float phi = theta < 0.0 ? theta + 6.2831853 : theta;
    vec2 numUv = vec2((fz - 0.2) / 0.6, (phi - 2.25) / 0.36);
    float dig = digitAt(id, numUv), digShift = digitAt(id, numUv + vec2(0.012, -0.018));
    surface *= 1.0 - dig * 0.5;
    surface += uInk * max(digShift - dig, 0.0) * 0.3;

    // Spare cutters on a rack on the right wall.
    float side = h.x > 0.0 ? 1.0 : -1.0;
    float spanZ = ${(RACK_START).toFixed(1)}, cSpace = 1.1;
    float rackU = (zr - spanZ) / cSpace;
    if (side > 0.0 && rackU > -0.5 && rackU < ${(RACK_N - 0.5).toFixed(1)}) {
      float k = floor(rackU + 0.5);
      vec2 local = vec2((rackU - k) * cSpace, theta * R * 1.0);
      local.y = (theta) * R;
      float selT = 1.0 - smoothstep(0.0, 0.7, abs(k - uRackSel));
      float rad = 0.44 + selT * 0.05;
      float rr = length(local);
      float disc = smoothstep(rad, rad - 0.015, rr);
      float bevel = smoothstep(rad - 0.015, rad - 0.05, rr);
      float brushed = fbm(vec2(rr * 40.0, atan(local.y, local.x) * 2.0));
      vec3 steelc = mix(vec3(0.2, 0.19, 0.17), vec3(0.62, 0.58, 0.5), brushed) * (0.55 + selT * 1.05);
      steelc += vec3(1.0, 0.96, 0.85) * (1.0 - bevel) * disc * 0.7 * smoothstep(-0.3, 0.3, local.x - local.y);
      surface = mix(surface, steelc, disc);
      surface *= 1.0 - (1.0 - disc) * smoothstep(rad + 0.07, rad, rr) * 0.5;
    }

    // Stencilled warnings, sprayed along the wall.
    float win = (zr - ${(STENCIL_START).toFixed(1)}) / ${(STENCIL_LEN).toFixed(1)};
    if (win > 0.0 && win < 4.0) {
      float row = floor(win), wf = fract(win);
      float wantSide = mod(row, 2.0) < 0.5 ? -1.0 : 1.0;
      float psi = wantSide < 0.0 ? (phi - 3.1415926) : theta;
      if (side == wantSide && abs(psi) < 0.6) {
        float v = wantSide < 0.0 ? psi / 1.2 + 0.5 : 0.5 - psi / 1.2;
        float u = wantSide < 0.0 ? 0.04 + wf * 0.92 : 0.96 - wf * 0.92;
        float paint = texture(tStencil, vec2(u, (row + v) / 4.0)).r;
        float over = smoothstep(0.3, 0.7, fbm(vec2(u * 40.0, v * 20.0)));
        paint *= 0.72 + over * 0.28;
        surface = mix(surface, uInk * 0.86, paint);
      }
    }

    // Bare rock ahead of the last built ring.
    float rockN = fbm(vec2(theta * R * 3.0, zr * 3.0));
    vec3 bare = uPaper + uShade * (2.6 + rockN * 5.0);
    col = mix(bare, surface, built);

    float over = 0.5 + 0.5 * h.y / R;
    col *= 0.7 + over * 0.45;
    float weight = fieldWeight(s);
    col *= 1.0 + weight * (n - 0.3) * 0.7;
  }

  float fogAmt = 1.0 - exp(-t * 0.06);
  col = mix(col, uFog, fogAmt);
  gl_FragColor = vec4(col, 1.0);
  gBloom = vec4(0.0, 0.0, 0.0, 1.0);
}`;

function paintDigits() {
  const w = 1000, h = 140, c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d');
  g.fillStyle = '#000'; g.fillRect(0, 0, w, h);
  g.fillStyle = '#fff'; g.font = `700 110px "${FONT.display}", Arial Narrow, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
  for (let i = 0; i < 10; i++) g.fillText(String(i), i * 100 + 50, h / 2 + 4);
  const t = new CanvasTexture(c);
  t.flipY = false; t.wrapS = t.wrapT = ClampToEdgeWrapping; t.minFilter = LinearFilter; t.generateMipmaps = false;
  return t;
}

const STENCIL_TEXT = WORDS.stencils;

function paintStencils() {
  const w = 1024, rowH = 680, c = document.createElement('canvas');
  c.width = w; c.height = rowH * STENCIL_TEXT.length;
  const g = c.getContext('2d');
  g.fillStyle = '#000'; g.fillRect(0, 0, c.width, c.height);
  STENCIL_TEXT.forEach((lines, r) => {
    const top = r * rowH;
    const size = lines.length === 1 ? 190 : lines.length === 2 ? 170 : 120;
    g.font = `700 ${size}px "${FONT.display}", Arial Narrow, sans-serif`;
    g.textAlign = 'center'; g.textBaseline = 'middle';
    lines.forEach((line, i) => {
      const y = top + rowH / 2 + (i - (lines.length - 1) / 2) * size * 1.08;
      const width = Math.min(g.measureText(line).width, w - 80);
      g.fillStyle = '#fff'; g.fillText(line, w / 2, y, w - 80);
      // The bridges a real stencil has to keep: vertical ties cut across the letters.
      g.fillStyle = '#000';
      for (let x = (w - width) / 2; x < (w + width) / 2; x += size * 0.62) g.fillRect(x, y - size * 0.7, Math.max(5, size * 0.05), size * 1.4);
      g.fillRect((w - width) / 2 - 10, y - 2, width + 20, 4);
    });
  });
  const t = new CanvasTexture(c);
  t.wrapS = t.wrapT = ClampToEdgeWrapping; t.anisotropy = 4; t.flipY = false;
  return t;
}

let rackSelTarget = 0;

stage.room('bore', async ({ scene, rig, signals }) => {
  await fontsReady;
  const u = { uBuildRing: 1e4, uBuildCount: 6, uRackSel: 0, tDigits: { value: paintDigits() }, tStencil: { value: paintStencils() } };
  const m = fullscreen(scene, signals, BORE_FRAG, u);
  const place = (z, yaw) => rig.pose([0, -0.9, -z], [-Math.sin(yaw) * 5, -0.9, -z - Math.cos(yaw) * 5], 0);
  place(0, 0);
  const state = { x: 0, v: 0 };
  return {
    scrub(p, phases, ctx) {
      setTorch(1);
      const un = m.uniforms;
      un.uBuildRing.value = 1e4; un.uBuildCount.value = 6;
      if (ctx.id === 'one-stroke-one-ring') {
        const stroke = p * 5, whole = Math.floor(stroke), f = stroke - whole;
        const eased = whole + smoothstep(0, 0.4, f);
        const z = 1.5 + eased * RING_L;
        place(z, 0);
        un.uBuildRing.value = whole + 4;
        un.uBuildCount.value = p >= 1 ? 6 : smoothstep(0.42, 1, f) * 5.999;
      } else if (ctx.id === 'picture-in-the-wall') {
        place(9 + p * 3.5, Math.sin(p * Math.PI) * 0.62);
        setTorch(0.72);
      } else if (ctx.id === 'cutter-change') {
        place(12.5 + p * 2.5, -Math.sin(p * Math.PI) * 0.78);
      } else if (ctx.id === 'sprayed-on-the-wall') {
        const z = 15 + p * 23;
        place(z, Math.sin(p * Math.PI * 4 + 0.6) * 0.52);
      }
    },
    update(dt) {
      if (Math.abs(rackSelTarget - state.x) > 0.001 || Math.abs(state.v) > 0.001) {
        state.v += (rackSelTarget - state.x) * dt * 42;
        state.v *= Math.exp(-dt * 12);
        state.x += state.v * dt;
        m.uniforms.uRackSel.value = state.x;
      }
    },
  };
}, { background: 'paper' });


// --- world/room-cab.js
// The operator's cab, drawn the same way as the rest of the machine: one painted picture.
// A side view: the seat faces the console, and the cab's front wall is the back of the cutterhead.
const CAB_FRAG = CHUNK.frag + CHUNK.noise + CHUNK.common + CHUNK.field + /* glsl */`
uniform vec3 uCam;
uniform float uWake, uCrack;
uniform vec2 uHand;
uniform sampler2D tPlate, tScreen;
varying vec2 vUv;

float sdBox(vec2 p, vec2 b, float r) { vec2 q = abs(p) - b + r; return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r; }

vec3 rubber(vec2 p, float d, vec2 centre) {
  float n = fbm(p * 42.0);
  vec3 c = uShade * (2.6 + n * 2.4);
  float edge = smoothstep(0.02, 0.0, -d) * (0.5 + 0.5 * dot(normalize(p - centre + 1e-4), vec2(-0.55, 0.83)));
  return c + uInk * edge * 0.2;
}

void main() {
  float aspect = uResolution.x / uResolution.y;
  vec2 v = (vUv - 0.5) * 2.0;
  v.x *= aspect;
  float fit = max(0.56, min(1.0, aspect / 1.35));
  vec2 p = uCam.xy + v / (uCam.z * fit);
  vec2 s = gl_FragCoord.xy / uResolution;

  // Back wall: riveted steel panels.
  float seams = smoothstep(0.012, 0.004, abs(mod(p.x + 2.4, 0.8) - 0.4)) * smoothstep(-0.8, 1.2, p.y + 0.8);
  float streak = fbm(vec2(p.x * 30.0, p.y * 2.2));
  vec3 wall = uShade * (2.1 + streak * 1.8) * (1.0 - seams * 0.6);
  float rivet = smoothstep(0.012, 0.009, length(vec2(mod(p.x + 2.0, 0.4) - 0.2, mod(p.y + 2.0, 0.4) - 0.2)));
  wall += uInk * rivet * 0.12;
  float floorD = p.y + 0.8;
  float onFloor = 1.0 - step(0.0, floorD);
  vec3 col = wall;
  if (onFloor > 0.5) col = uShade * (1.5 + fbm(p * 8.0) * 1.8) * (0.55 + exp(floorD * 2.2) * 0.5);

  // Shadow where things meet the floor, so nothing floats.
  float shSeat = exp(-pow((p.x + 0.75) * 2.6, 2.0) - pow((p.y + 0.82) * 18.0, 2.0));
  float shCon = exp(-pow((p.x - 0.95) * 1.9, 2.0) - pow((p.y + 0.82) * 18.0, 2.0));
  col *= 1.0 - max(shSeat, shCon) * 0.75;

  // The builder's plate.
  vec2 pl = (p - vec2(-0.82, 0.74)) / vec2(0.74, 0.345);
  if (abs(pl.x) < 1.0 && abs(pl.y) < 1.0) {
    col = texture(tPlate, pl * 0.5 + 0.5).rgb;
    float bevel = max(smoothstep(0.985, 1.0, abs(pl.x)), smoothstep(0.965, 1.0, abs(pl.y)));
    col *= 1.0 - bevel * 0.4;
  }

  // Console.
  vec2 cc = p - vec2(0.95, -0.56);
  float dc = sdBox(cc, vec2(0.56, 0.26), 0.02);
  if (dc < 0.0) {
    float b = fbm(vec2(p.x * 26.0, p.y * 3.0));
    vec3 steel = uShade * (1.7 + b * 1.8);
    float top = smoothstep(0.03, 0.0, abs(cc.y - 0.26));
    steel += uInk * top * 0.3;
    float pnl = smoothstep(0.008, 0.002, abs(cc.y + 0.02)) + smoothstep(0.008, 0.002, abs(cc.x + 0.22));
    steel *= 1.0 - pnl * 0.55;
    for (float i = 0.0; i < 3.0; i += 1.0) {
      float k = length(cc - vec2(0.12 + i * 0.13, 0.12));
      steel = mix(steel, uPaper * 1.2, smoothstep(0.038, 0.032, k));
      steel += uInk * smoothstep(0.04, 0.034, k) * smoothstep(0.03, 0.036, k) * 0.35;
    }
    col = steel;
  }

  // The phone, left in a cradle on the console.
  vec2 phoneP = p - vec2(0.84, -0.17);
  phoneP = rot2(0.14) * phoneP;
  float dpOuter = sdBox(phoneP, vec2(0.075, 0.135), 0.018);
  float dpInner = sdBox(phoneP, vec2(0.064, 0.122), 0.012);
  float cradle = sdBox(p - vec2(0.84, -0.3), vec2(0.1, 0.012), 0.004);
  if (cradle < 0.0) col = uShade * 1.2 + uInk * 0.1;
  if (dpOuter < 0.0) col = uShade * 0.42;
  if (dpInner < 0.0) {
    vec2 uvS = vec2(phoneP.x / 0.128 + 0.5, phoneP.y / 0.244 + 0.5);
    vec3 glow = texture(tScreen, uvS).rgb;
    col = mix(vec3(0.012), uInk * glow + uAccent * 0.08, uWake);
  }
  float phoneGlow = exp(-max(dpOuter, 0.0) * 14.0) * uWake;

  // The seat.
  vec2 seatC = vec2(-0.75, -0.42);
  float dCush = sdBox(p - seatC, vec2(0.36, 0.085), 0.05);
  vec2 backP = rot2(0.12) * (p - vec2(-1.04, -0.02));
  float dBack = sdBox(backP, vec2(0.085, 0.41), 0.055);
  float dHead = sdBox(rot2(0.12) * (p - vec2(-1.1, 0.53)), vec2(0.07, 0.11), 0.05);
  float dArm = sdBox(p - vec2(-0.62, -0.2), vec2(0.3, 0.03), 0.025);
  float dPed = sdBox(p - vec2(-0.75, -0.66), vec2(0.05, 0.16), 0.01);
  float dFoot = sdBox(p - vec2(-0.75, -0.79), vec2(0.24, 0.022), 0.01);
  if (dPed < 0.0 || dFoot < 0.0) col = uShade * (1.5 + fbm(p * 20.0) * 1.5);
  if (dArm < 0.0) col = rubber(p, dArm, vec2(-0.62, -0.2));
  if (dBack < 0.0) col = rubber(p, dBack, vec2(-1.04, -0.02));
  if (dHead < 0.0) col = rubber(p, dHead, vec2(-1.1, 0.53));
  if (dCush < 0.0) {
    col = rubber(p, dCush, seatC);
    float worn = smoothstep(0.015, 0.0, abs(p.x - 0.0) * 0.0 + abs(p.y + 0.34)) * smoothstep(-0.35, -0.05, p.x - seatC.x);
    col += uInk * worn * 0.08;
  }

  // The front wall: the back of the cutterhead, with a line of daylight round its edge.
  float crack = smoothstep(0.03 * uCrack + 0.002, 0.0, abs(p.x - 1.62 - fbm(vec2(p.y * 6.0, 1.0)) * 0.01));
  vec3 daylight = vec3(0.68, 0.79, 0.83);
  col = mix(col, uPaper * 0.8, smoothstep(1.6, 1.62, p.x));
  col += daylight * crack * uCrack * 3.2;

  col *= 1.0 + fieldWeight(s) * 0.28;
  gl_FragColor = vec4(col, 1.0);
  gBloom = vec4(daylight * crack * uCrack * 0.8 + uAccent * phoneGlow * 0.18, 1.0);
}`;

function paintPlate() {
  const c = document.createElement('canvas');
  c.width = 900; c.height = 420;
  const g = c.getContext('2d');
  g.fillStyle = '#756f64'; g.fillRect(0, 0, 900, 420);
  for (let i = 0; i < 300; i++) { g.fillStyle = `rgba(250,240,220,${Math.random() * 0.05})`; g.fillRect(0, Math.random() * 420, 900, 1); }
  g.strokeStyle = 'rgba(25,22,18,.9)'; g.lineWidth = 6; g.strokeRect(20, 20, 860, 380);
  g.fillStyle = '#1a1712'; g.textAlign = 'center';
  g.font = `700 52px "${FONT.display}", Arial Narrow, sans-serif`; WORDS.plate.forEach((line, i) => g.fillText(line, 450, 130 + i * 65));
  g.font = `400 30px "${FONT.body}", Georgia, serif`; g.fillText(WORDS.plateSource, 450, 335);
  [[42, 42], [858, 42], [42, 378], [858, 378]].forEach(([x, y]) => { g.fillStyle = '#26221d'; g.beginPath(); g.arc(x, y, 14, 0, 7); g.fill(); g.fillStyle = 'rgba(255,245,225,.5)'; g.beginPath(); g.arc(x - 3, y - 3, 5, 0, 7); g.fill(); });
  const t = new CanvasTexture(c);
  t.wrapS = t.wrapT = ClampToEdgeWrapping; t.anisotropy = 4;
  return t;
}

function paintScreen() {
  const c = document.createElement('canvas');
  c.width = 256; c.height = 480;
  const g = c.getContext('2d');
  g.fillStyle = '#000'; g.fillRect(0, 0, 256, 480);
  g.fillStyle = '#fff'; g.textAlign = 'center';
  g.font = `700 58px "${FONT.display}", Arial Narrow, sans-serif`; g.fillText(WORDS.phone, 128, 250);
  const t = new CanvasTexture(c);
  t.wrapS = t.wrapT = ClampToEdgeWrapping;
  return t;
}

stage.room('cab', async ({ scene, rig, signals }) => {
  await fontsReady;
  const hand = new Vector2();
  const wake = { value: stage.quality.reduced ? 1 : 0 };
  const m = fullscreen(scene, signals, CAB_FRAG, { uCam: new Vector3(0, 0, 1), uWake: wake, uCrack: 0, uHand: hand, tPlate: { value: paintPlate() }, tScreen: { value: paintScreen() } });
  rig.pose([0, 0, 6], [0, 0, 0], 0);
  const cam = m.uniforms.uCam.value;
  const shot = (p) => {
    const keys = [[0, -0.1, 0.02, 1], [0.4, 0.52, -0.25, 2.3], [0.72, -0.72, 0.62, 2.0], [1, -0.82, 0.74, 2.5]];
    let k = 0;
    while (k < keys.length - 2 && p > keys[k + 1][0]) k++;
    const [a, ax, ay, az] = keys[k], [b, bx, by, bz] = keys[k + 1];
    const t = smoothstep(a, b, p);
    cam.set(ax + (bx - ax) * t, ay + (by - ay) * t, az + (bz - az) * t);
  };
  return {
    scrub(p) {
      setTorch(1);
      shot(p);
      m.uniforms.uCrack.value = smoothstep(0.78, 1, p);
    },
    update(dt) {
      const n = stage.pointer.ndc, a = stage.size.width / stage.size.height;
      hand.set(n.x * a, n.y);
      if (stage.quality.reduced) return;
      const fit = Math.max(0.56, Math.min(1, a / 1.35));
      const phoneX = (0.84 - cam.x) * cam.z * fit, phoneY = (-0.17 - cam.y) * cam.z * fit;
      const near = Math.hypot(hand.x - phoneX, hand.y - phoneY) < 0.28;
      const target = near ? 1 : 0;
      wake.value += (target - wake.value) * (1 - Math.exp(-dt * (target ? 7 : 1.1)));
    },
  };
}, { background: 'shade' });


// --- world/room-drives.js
// Six parallel drives in one rock wall, then the inside of one of them.
const DRIVES_FRAG = CHUNK.frag + CHUNK.noise + CHUNK.common + CHUNK.field + /* glsl */`
uniform float uDolly, uButton, uPress;
uniform vec2 uHand;
varying vec2 vUv;
${ROCK_GLSL}
void main() {
  float aspect = uResolution.x / uResolution.y;
  vec2 p = (vUv - 0.5) * 2.0;
  p.x *= aspect;

  bool tall = aspect < 0.85;
  float col1 = tall ? 2.0 : 3.0, rows = tall ? 3.0 : 2.0;
  vec2 cell = tall ? vec2(aspect * 0.86, 0.66) : vec2(min(aspect * 0.62, 1.05), 0.84);
  float rad = tall ? min(aspect * 0.34, 0.2) : min(aspect * 0.21, 0.36);

  // The dolly heads for the lower middle bore.
  vec2 focus = tall ? vec2(-cell.x * 0.5, -cell.y) * 0.0 + vec2(cell.x * 0.5, 0.0) : vec2(0.0, -cell.y * 0.5);
  float zoom = 1.0 + uDolly * uDolly * 9.0;
  vec2 q = focus + (p - focus * uDolly) / zoom;

  vec3 col;
  vec2 e = vec2(0.008, 0.0);
  float h0 = rockH(q), hx = rockH(q + e.xy), hy = rockH(q + e.yx);
  vec3 n = normalize(vec3((h0 - hx) / e.x * 0.05, (h0 - hy) / e.x * 0.05, 1.0));
  float rake = pow(max(dot(n, normalize(vec3(-0.5, 0.6, 0.62))), 0.0), 1.6);
  col = uShade * (3.0 + h0 * 5.0) * (0.4 + rake * 1.75);

  // The six openings. Nearest the hand reads deepest.
  float bestHole = 1e3; vec2 holeC = vec2(0.0); float hot = 0.0;
  for (float j = 0.0; j < rows; j += 1.0) for (float i = 0.0; i < col1; i += 1.0) {
    vec2 c = vec2((i - (col1 - 1.0) / 2.0) * cell.x, ((rows - 1.0) / 2.0 - j) * cell.y);
    float d = length(q - c);
    if (d < bestHole) { bestHole = d; holeC = c; }
  }
  hot = exp(-dot(holeC - uHand, holeC - uHand) / (rad * rad * 7.0));
  vec2 rel = q - holeC;
  float rr = length(rel) / rad;

  float collar = smoothstep(1.14, 1.11, rr) * smoothstep(1.0, 1.02, rr);
  float inside = smoothstep(1.02, 0.99, rr);
  float ang = atan(rel.y, rel.x);
  float brushed = fbm(vec2(rr * 40.0, ang * 2.0));
  vec3 steelc = uShade * (0.6 + brushed * 1.6) + uInk * 0.16 * smoothstep(-0.2, 0.7, sin(ang + 0.8));
  steelc *= 1.0 + hot * 1.2;
  col = mix(col, steelc, collar);

  // Inside: rings receding toward black.
  vec2 off = rel / rad + vec2(0.0, 0.32);
  float v = max(length(off), 0.02);
  float depth = 1.0 / (v + 0.1);
  float jointed = smoothstep(0.05, 0.02, abs(fract(depth * 0.4 + uDolly * 2.0) - 0.5)) * 0.55;
  float insideRad = max(0.0, 1.0 - v);
  vec3 tube = uShade * (1.0 - jointed * 0.75) * (5.0 + (fbm(vec2(ang * 3.0, depth * 2.0))) * 1.1);
  tube *= exp(-insideRad * mix(2.4, 1.3, uDolly)) * (1.2 + hot * 1.1);
  float trackX = abs(off.x) / max(-off.y, 0.02);
  float track = step(off.y, -0.02) * smoothstep(0.05, 0.02, abs(trackX - 0.42));
  tube += uInk * track * 0.3 * smoothstep(0.02, 0.5, v) * (1.0 + hot);
  col = mix(col, tube, inside);

  // At the end of the drive: the button.
  float bR = 0.36 * max(uButton, 0.0001);
  float bd = length(p) / max(min(aspect, 1.0) * 0.5, 0.2) ;
  float plate = smoothstep(bR + 0.012, bR, length(p)) * uButton;
  if (uButton > 0.001) {
    float inner = length(p) / bR;
    float sh = fbm(vec2(inner * 30.0, atan(p.y, p.x) * 2.0));
    float thumb = exp(-dot(p / bR - vec2(0.0, 0.1), p / bR - vec2(0.0, 0.1)) / 0.3);
    vec3 btn = mix(vec3(0.3, 0.29, 0.25), vec3(0.86, 0.82, 0.73), sh) * (1.0 + thumb * 0.8);
    float ringB = smoothstep(0.9, 0.97, inner) * smoothstep(1.03, 0.97, inner);
    btn += vec3(1.0, 0.95, 0.85) * ringB * 0.7;
    btn *= 1.0 - uPress * 0.3;
    col = mix(col, btn, plate);
  }

  vec2 s = gl_FragCoord.xy / uResolution;
  col *= 1.0 + fieldWeight(s) * 0.3;

  gl_FragColor = vec4(col, 1.0);
  gBloom = vec4(0.0, 0.0, 0.0, 1.0);
}`;

stage.room('drives', ({ scene, rig, signals }) => {
  const hand = new Vector2();
  const press = { value: 0 };
  const m = fullscreen(scene, signals, DRIVES_FRAG, { uDolly: 0, uButton: 0, uPress: press, uHand: hand });
  rig.pose([0, 0, 6], [0, 0, 0], 0);
  const spring = { x: 0, v: 0 };
  drivesPress.get = () => spring;
  return {
    scrub(p, phases, ctx) {
      setTorch(1);
      const u = m.uniforms;
      if (ctx.id === 'six-drives') { u.uDolly.value = smoothstep(0.6, 1, p) * 0.4; u.uButton.value = 0; }
      else { u.uDolly.value = 0.4 + smoothstep(0, 0.65, p) * 0.6; u.uButton.value = smoothstep(0.08, 0.5, p); }
    },
    update(dt) {
      const n = stage.pointer.ndc, a = stage.size.width / stage.size.height;
      hand.set(n.x * a, n.y);
      if (Math.abs(drivesPress.target - spring.x) > 0.001 || Math.abs(spring.v) > 0.001) {
        spring.v += (drivesPress.target - spring.x) * dt * 80;
        spring.v *= Math.exp(-dt * 14);
        spring.x += spring.v * dt;
      }
      press.value = spring.x;
    },
  };
}, { background: 'fog' });

const drivesPress = { target: 0, get: () => ({ x: 0 }) };


// --- world/room-face.js
// The rock face and the cutterhead that comes through it. One painted picture.
const FACE_FRAG = CHUNK.frag + CHUNK.noise + CHUNK.common + CHUNK.field + /* glsl */`
uniform float uFront, uAdvance, uRot, uTremor;
uniform sampler2D tHead;
varying vec2 vUv;
${ROCK_GLSL}
void main() {
  float aspect = uResolution.x / uResolution.y;
  vec2 p = (vUv - 0.5) * 2.0;
  p.x *= aspect;
  p += vec2(sin(uTime * 41.0), cos(uTime * 37.0)) * uTremor * (1.0 - uReduced);

  // The cutterhead, far behind the rock and then filling everything.
  float Rh = mix(0.22, 4.6, pow(uAdvance, 2.1)) * max(min(aspect, 1.0), 0.72);
  vec2 hd = rot2(uRot) * (p / Rh);
  float rr = length(hd);
  vec3 head = texture(tHead, hd * 0.5 + 0.5).rgb;
  float brushed = fbm(vec2(rr * 40.0, atan(hd.y, hd.x) * 2.0));
  head *= 0.8 + brushed * 0.4;
  head *= 1.0 + smoothstep(1.0, 0.9, rr) * 0.1;
  float inDisc = smoothstep(1.0, 0.985, rr);
  vec3 col = mix(uPaper * 0.6, head * 1.5, inDisc);

  // Rock in plates. It starts as a surveyed fracture and goes plate by plate.
  vec2 warp = vec2(fbm(p * 1.5 + 13.0), fbm(p * 1.5 + 29.0)) - 0.5;
  vec4 pl = plates((p + warp * 0.3) * 3.6 + 3.0);
  vec2 centre = (pl.zw - 3.0) / 3.6;
  float cR = length(centre);
  float keep = smoothstep(uFront - 0.02, uFront, cR + (pl.x - 0.5) * 0.25 * uFront);
  vec2 e = vec2(0.008, 0.0);
  float h0 = rockH(p), hx = rockH(p + e.xy), hy = rockH(p + e.yx);
  vec2 tilt = (hash22(vec2(pl.x * 91.0, 3.0)) - 0.5) * 0.7;
  vec3 n = normalize(vec3((h0 - hx) / e.x * 0.05 + tilt.x, (h0 - hy) / e.x * 0.05 + tilt.y, 1.0));
  float rake = pow(max(dot(n, normalize(vec3(-0.5, 0.6, 0.62))), 0.0), 1.6);
  float crack = smoothstep(0.012 + fbm(p * 7.0 + 17.0) * 0.05, 0.0, pl.y);
  vec3 rock = uShade * (0.85 + h0 * 2.0) * (0.4 + rake * 1.75);
  rock *= 1.0 - crack * (0.5 + 0.5 * smoothstep(0.0, 0.35, uFront));

  vec2 s = gl_FragCoord.xy / uResolution;
  rock *= 1.0 + fieldWeight(s) * 0.35;
  col = mix(col, rock, keep);

  // Rock dust sifting down through the air.
  float dustA = specks(p + vec2(0.0, -uTime * 0.05), 7.0, 0.14) + specks(p + 3.0, 12.0, 0.22) * 0.7;
  col += uAccent * dustA * 0.45;

  gl_FragColor = vec4(col, 1.0);
  gBloom = vec4(uAccent * dustA * 0.25, 1.0);
}`;

function paintHead(names) {
  const size = 1024, c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  const mid = size / 2, R = size / 2 - 4;
  // The face shader samples this texture mirrored, so draw it mirrored to read the right way round.
  g.translate(size, 0); g.scale(-1, 1);
  g.fillStyle = '#000'; g.fillRect(0, 0, size, size);
  g.fillStyle = '#58544c'; g.beginPath(); g.arc(mid, mid, R, 0, 7); g.fill();
  for (let i = 0; i < 700; i++) {
    g.strokeStyle = `rgba(${200 + Math.random() * 55 | 0},${195 + Math.random() * 50 | 0},${180 + Math.random() * 40 | 0},${Math.random() * 0.05})`;
    g.lineWidth = 1 + Math.random() * 2;
    g.beginPath(); g.arc(mid, mid, 40 + Math.random() * R, 0, 7); g.stroke();
  }
  const spokes = names.length;
  for (let i = 0; i < spokes; i++) {
    const a = i / spokes * Math.PI * 2 - Math.PI / 2;
    g.save(); g.translate(mid, mid); g.rotate(a);
    g.fillStyle = '#7a756a'; g.fillRect(70, -42, R - 72, 84);
    g.strokeStyle = 'rgba(255,245,225,.55)'; g.lineWidth = 3; g.strokeRect(70, -42, R - 72, 84);
    for (let k = 0; k < 7; k++) {
      const x = 130 + k * ((R - 150) / 6);
      g.fillStyle = '#35322c'; g.beginPath(); g.arc(x, 0, 25, 0, 7); g.fill();
      g.strokeStyle = 'rgba(255,245,225,.8)'; g.lineWidth = 2.5; g.beginPath(); g.arc(x, 0, 25, 0, 7); g.stroke();
    }
    // Stamped name, kept upright on the lower half of the head.
    const flip = Math.cos(a) < 0;
    g.fillStyle = '#e9e2d2'; g.font = `700 48px "${FONT.display}", Arial Narrow, sans-serif`;
    g.textBaseline = 'middle';
    if (flip) { g.translate(R - 16, 0); g.rotate(Math.PI); g.textAlign = 'left'; g.fillText(names[i], 12, 0); }
    else { g.textAlign = 'right'; g.fillText(names[i], R - 30, 0); }
    g.restore();
  }
  g.fillStyle = '#2b2823'; g.beginPath(); g.arc(mid, mid, 120, 0, 7); g.fill();
  g.strokeStyle = 'rgba(255,245,225,.75)'; g.lineWidth = 4; g.beginPath(); g.arc(mid, mid, 120, 0, 7); g.stroke();
  g.fillStyle = '#e9e2d2'; g.font = `700 74px "${FONT.display}", Arial Narrow, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(WORDS.headMark, mid, mid);
  const t = new CanvasTexture(c);
  t.wrapS = t.wrapT = ClampToEdgeWrapping; t.anisotropy = 4;
  return t;
}

stage.room('face', async ({ scene, rig, signals }) => {
  await fontsReady;
  const tHead = paintHead(WORDS.cutters);
  const m = fullscreen(scene, signals, FACE_FRAG, { uFront: 0, uAdvance: 0, uRot: 0, uTremor: 0.001, tHead: { value: tHead } });
  rig.pose([0, 0, 6], [0, 0, 0], 0);
  return {
    scrub(p, phases, ctx) {
      setTorch(1);
      const u = m.uniforms;
      if (ctx.id === 'the-rock-face') {
        u.uFront.value = p * 0.42;
        u.uAdvance.value = p * 0.1;
        u.uRot.value = p * 0.5;
        u.uTremor.value = 0.001 + p * 0.004;
      } else {
        const a = 0.1 + p * 0.9;
        u.uFront.value = 0.42 + p * 2.1;
        u.uAdvance.value = a;
        u.uRot.value = 0.5 + p * 3.6;
        u.uTremor.value = 0.005 * (1 - p);
      }
    },
    update() {},
  };
}, { background: 'paper' });


// --- world/room-portal.js


const PORTAL_VERT = `
varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.9998, 1.0); }`;

// One painted picture: a rock wall that shatters along its own cells around a cutterhead
// that turns and grows, with daylight forced through the breaks. The pointer steers the shafts.
const PORTAL_FRAG = CHUNK.frag + CHUNK.noise + CHUNK.common + CHUNK.field + /* glsl */`
uniform float uFront, uGlow, uScale, uRot, uSlide, uRidge;
uniform vec2 uLean;
uniform vec3 uSky;
varying vec2 vUv;
${ROCK_GLSL}
void main() {
  float aspect = uResolution.x / uResolution.y;
  vec2 p = (vUv - 0.5) * 2.0;
  p.x *= aspect;

  float R = min(0.62, aspect * 0.72) * uScale;
  vec2 c = vec2(uSlide * aspect * 1.75, -uSlide * 0.1) + uLean * 0.012;
  vec2 q = p - c;
  float rc = length(q), ac = atan(q.y, q.x) + uRot;
  float rh = length(p), a = atan(p.y, p.x);
  vec2 dirH = vec2(cos(a), sin(a));

  vec2 s = gl_FragCoord.xy / uResolution;
  vec2 flow = fieldFlow(s);
  float weight = fieldWeight(s);

  // Overcast sky and a far ridge, seen only once the wall has gone.
  float shimmerAmt = exp(-max(length(p) - R, 0.0) * 5.0) * uGlow * 0.02;
  vec2 shimmer = vec2(fbm(p * 8.0 + uTime * 0.7), fbm(p * 8.0 - uTime * 0.6)) - 0.5;
  vec2 ps = p + shimmer * shimmerAmt * 3.0;
  float cloud = fbm(ps * vec2(0.8, 1.5) + vec2(uTime * 0.01, 3.0));
  vec3 sky = uSky * (1.0 + (cloud - 0.5) * 0.34 + (0.5 - vUv.y) * 0.16) * (0.55 + uGlow * 0.75);
  float ridgeLine = -0.62 + (fbm(vec2(ps.x * 1.1 + 4.0, 1.0)) - 0.5) * 0.4;
  float ridge = (1.0 - smoothstep(ridgeLine, ridgeLine + 0.008, p.y)) * uRidge;
  sky = mix(sky, mix(uShade * 1.4, uSky, 0.46), ridge);

  // The wall is plates. A plate goes when its centre is reached by the front.
  vec2 warp = vec2(fbm(p * 1.5 + 13.0), fbm(p * 1.5 + 29.0)) - 0.5;
  vec4 pl = plates((p + warp * 0.3) * 4.2 + 7.0);
  vec2 centre = (pl.zw - 7.0) / 4.2;
  float cR = length(centre);
  vec2 hand = uLean * vec2(aspect, 1.0);
  float nearHand = exp(-dot(centre - hand, centre - hand) / 0.16);
  float localFront = uFront + nearHand * 0.3 * smoothstep(0.2, 0.7, uGlow);
  float released = 1.0 - smoothstep(0.0, 0.016, localFront - 0.1 + (pl.x - 0.5) * 0.3 * uFront - cR);
  float hair = R + 0.011 + (fbm(dirH * 11.0 + 3.0) - 0.5) * 0.012;
  float inner = smoothstep(hair, hair + 0.005, rh);
  float rockMask = min(inner, released);

  // Each plate is its own tilted slab, raked by the light from the ring.
  vec2 e = vec2(0.006, 0.0);
  float h0 = rockH(p), hx = rockH(p + e.xy), hy = rockH(p + e.yx);
  vec2 tilt = (hash22(vec2(pl.x * 91.0, 3.0)) - 0.5) * 0.9;
  vec3 nRock = normalize(vec3((h0 - hx) / e.x * 0.03 + tilt.x, (h0 - hy) / e.x * 0.03 + tilt.y, 1.0));
  vec2 toRing = -normalize(p + 1e-4);
  float rake = max(dot(nRock, normalize(vec3(toRing * 0.92, 0.42))), 0.0);
  float falloff = exp(-max(rh - R, 0.0) * 1.7);
  float crack = smoothstep(0.012 + fbm(p * 7.0 + 17.0) * 0.05, 0.0, pl.y);
  vec3 rock = uShade * (0.1 + h0 * 0.4) * (1.0 - crack * 0.85);
  rock += uSky * min(pow(rake, 3.0), 0.42) * falloff * (0.08 + uGlow * 1.1) * (1.0 - crack);
  // Daylight leaks through the cracks nearest the front before the plates let go.
  float leak = exp(-max(cR - localFront, 0.0) * 7.5) * smoothstep(0.03, 0.2, uGlow);
  float seam = (fbm(p * 9.0 + 31.0) * 0.022 + 0.005);
  rock += uSky * smoothstep(seam, 0.0, pl.y) * leak * (0.4 + uGlow * 1.2);
  float frontD = max(rh - hair, 0.0);
  float heat = exp(-max(cR - localFront, 0.0) * 18.0) * exp(-frontD * 2.0);
  vec3 ember = mix(uAccent, uShade, 0.4);
  rock += ember * heat * (0.15 + pow(rake, 2.0) * 0.8) * smoothstep(0.1, 0.7, uGlow) * (0.5 + h0 * 0.7);
  rock += ember * exp(-dot(p - hand, p - hand) / 0.05) * (0.05 + pow(rake, 2.0) * 0.38);
  float thick = smoothstep(0.05, 0.0, released) * (1.0 - smoothstep(0.015, 0.05, released));
  rock += uSky * smoothstep(0.03, 0.0, pl.y) * 0.5 * heat * uGlow;
  rock += uSky * weight * 0.2 * uGlow;
  float lip = exp(-max(rh - hair, 0.0) * 22.0) * inner;
  rock += uSky * lip * uGlow * 0.9;

  // Shafts through the breaks. They lean toward the hand.
  float s1 = fbm(vec2(a * 5.0, 3.5));
  float s2 = fbm(vec2(a * 19.0, 9.0 + uTime * 0.03));
  float s3 = fbm(vec2(a * 46.0, 2.0));
  float shafts = pow(clamp(s1 * 0.6 + s2 * 0.42 + s3 * 0.3, 0.0, 1.0), 6.0) * 7.5;
  float leanAmt = length(uLean);
  float toHand = leanAmt > 0.001 ? max(0.0, dot(dirH, uLean / leanAmt)) : 0.5;
  float lean = mix(1.0, mix(0.35, 1.9, toHand), smoothstep(0.02, 0.5, leanAmt));
  float rays = shafts * lean * exp(-max(rh - R, 0.0) * 1.15) * smoothstep(R - 0.02, R + 0.02, rh) * uGlow;

  vec3 col = mix(sky, rock, rockMask);
  col += uSky * rays * (rockMask * 0.62 + (1.0 - rockMask) * 0.26);

  // Dust stirred by the pointer: dark against sky, bright where a shaft catches it.
  vec2 dp = p + flow * 0.9;
  float d1 = specks(dp, 9.0, 0.05) + specks(dp + 4.0, 17.0, 0.09) * 0.7;
  col *= 1.0 - (1.0 - rockMask) * d1 * 0.3;
  col += uSky * rockMask * d1 * min(rays, 0.22) * 0.55;

  // The cutterhead from behind, turning: plate, spokes, bolts and a toothed rim of disc cutters.
  float sectT = mod(ac, 6.2831853 / 42.0) - 3.1415926 / 42.0;
  float t = abs(sectT) / (3.1415926 / 42.0);
  float tooth = smoothstep(0.66, 0.42, t);
  float Rt = R + tooth * 0.03 * uScale * (0.8 + hash11(floor(mod(ac + 3.1416, 6.2831853) / 6.2831853 * 42.0)) * 0.5);
  float disc = 1.0 - smoothstep(Rt, Rt + 0.004, rc);
  float sp = mod(ac + 0.26, 6.2831853 / 6.0) - 3.1415926 / 6.0;
  float spoke = (1.0 - smoothstep(0.038, 0.043, abs(sp) * rc / max(uScale, 0.1))) * smoothstep(0.14 * R, 0.2 * R, rc);
  float ringLine = 1.0 - smoothstep(0.0, 0.006, abs(rc - 0.77 * R));
  float bSect = mod(ac, 6.2831853 / 24.0) - 3.1415926 / 24.0;
  float bolt = 1.0 - smoothstep(0.009, 0.013, length(vec2(bSect * rc, rc - 0.88 * R)) / max(uScale, 0.1));
  float brushed = fbm(vec2(rc * 46.0, ac * 2.0));
  float rimBand = exp(-max(Rt - rc, 0.0) * 42.0);
  float rimWide = exp(-max(Rt - rc, 0.0) * 6.0);
  float hotRim = 0.5 + 0.5 * sin(ac * 1.0 + 1.2);
  vec3 steel = uShade * (0.05 + brushed * 0.16);
  float graze = rimWide * uGlow;
  steel += uSky * rimWide * rimWide * brushed * uGlow * 0.14;
  steel += uSky * graze * (spoke * smoothstep(0.42 * R, 0.8 * R, rc) * 0.2 + ringLine * 0.14 + bolt * 0.55 + brushed * 0.05);
  steel += uSky * rimBand * (0.12 + uGlow * 2.6) * mix(0.7, 1.25, hotRim);
  col = mix(col, steel, disc);

  gl_FragColor = vec4(col, 1.0);
  float glow = (1.0 - disc) * (1.0 - rockMask) * exp(-max(rc - Rt, 0.0) * 9.0) + rimBand * disc + smoothstep(0.02, 0.0, pl.y) * leak * rockMask * 0.5;
  gBloom = vec4(uSky * glow * uGlow * 0.75, 1.0);
}`;

const CHUNK_VERT = CHUNK.vert + `
varying vec3 vN;
void main() { vN = normalize(normalMatrix * normal); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
const CHUNK_FRAG = CHUNK.frag + /* glsl */`
uniform vec3 uSky; uniform float uGlow;
varying vec3 vN;
void main() {
  vec3 n = normalize(vN);
  float rim = pow(1.0 - max(n.z, 0.0), 2.6);
  vec3 c = uShade * (0.1 + max(n.y, 0.0) * 0.12) + uSky * rim * (0.06 + uGlow * 0.36);
  gl_FragColor = vec4(c, 1.0);
  gBloom = vec4(uSky * rim * rim * uGlow * 0.3, 1.0);
}`;

function broken(seed) {
  const g = new IcosahedronGeometry(0.22, 2);
  const pos = g.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const k = 1 + (Math.sin(x * 21 + seed) * Math.cos(y * 26 + seed * 2) * 0.32 + Math.sin(z * 31 + seed * 3) * 0.2 + Math.sin((x + z) * 60 + seed) * 0.06);
    pos.setXYZ(i, x * k, y * k * 0.75, z * k);
  }
  g.computeVertexNormals();
  return g;
}

const SKY = '#d8e6ea';

stage.room('portal', ({ scene, rig, signals }) => {
  const sky = new Color(SKY).convertSRGBToLinear();
  const glow = { value: 0 };
  const lean = new Vector2();
  const portalMat = signals.bind(new ShaderMaterial({ vertexShader: PORTAL_VERT, fragmentShader: PORTAL_FRAG, depthWrite: false, depthTest: false }), {
    uFront: 0, uGlow: glow, uScale: 1, uRot: 0, uSlide: 0, uRidge: 0, uLean: lean, uSky: sky,
  });
  const portal = new Mesh(new PlaneGeometry(2, 2), portalMat);
  portal.frustumCulled = false; portal.renderOrder = -10;
  scene.add(portal);

  const rockMat = signals.bind(new ShaderMaterial({ vertexShader: CHUNK_VERT, fragmentShader: CHUNK_FRAG }), { uSky: sky, uGlow: glow });
  const shapes = [broken(1.3), broken(4.1), broken(7.7), broken(9.2), broken(2.6)];
  const count = stage.quality.phone ? 30 : 64;
  const chunks = [];
  for (let i = 0; i < count; i++) {
    const m = new Mesh(shapes[i % shapes.length], rockMat);
    const s = (0.26 + Math.random() * Math.random() * 1.7) * (stage.quality.phone ? 0.55 : 1);
    m.scale.set(s, s * (0.6 + Math.random() * 0.6), s);
    m.visible = false;
    chunks.push({ m, a: Math.random() * 6.283, d: Math.random(), sp: 0.5 + Math.random(), sz: Math.random(), spin: [Math.random() * 8 - 4, Math.random() * 8 - 4, Math.random() * 8 - 4] });
    scene.add(m);
  }

  const halfH = Math.tan(40 * Math.PI / 360) * 6;
  const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

  function scrubBreak(p) {
    const aspect = stage.size.width / stage.size.height;
    const scale = 0.66 + smooth(0, 0.55, p) * 0.42 + Math.max(0, (p - 0.55) / 0.45) * 0.17;
    const R0 = Math.min(0.62, aspect * 0.72);
    const R = R0 * scale;
    const finalReach = Math.min(1.02, aspect * 0.42) + R0 * 1.24;
    const front = R + 0.04 + smooth(0.14, 0.42, p) * 0.1 + Math.pow(Math.min(1, Math.max(0, (p - 0.42) / 0.58)), 1.5) * Math.max(0, finalReach - R0 * 1.24 + (1.24 - scale) * R0);
    glow.value = 0.3 + smooth(0, 0.3, p) * 0.52 + smooth(0.55, 1, p) * 0.28;
    const u = portalMat.uniforms;
    u.uFront.value = front;
    u.uScale.value = scale;
    u.uRot.value = p * 1.8 + p * p * 2.2;
    u.uSlide.value = 0;
    u.uRidge.value = smooth(0.74, 0.98, p);
    setTorch(0.55 * (1 - smooth(0, 0.14, p)));
    rig.pose([0, 0, 6 - p * 0.45], [0, 0, 0], 0);
    for (const c of chunks) {
      const t = Math.min(1, Math.max(0, (p - 0.2 - c.d * 0.62) / 0.32));
      c.m.visible = t > 0 && t < 1;
      const out = front * halfH + t * c.sp * 2.4;
      c.m.position.set(Math.cos(c.a) * out, Math.sin(c.a) * out - t * t * 3.2 * c.sp, 0.6 + c.sz * 2.4 + t * 1.5);
      c.m.rotation.set(c.spin[0] * t, c.spin[1] * t, c.spin[2] * t);
    }
    document.documentElement.classList.toggle('is-daylight', p > 0.86);
  }

  return {
    scrub(p, phases, ctx) {
      if (ctx.id === 'breakthrough') { scrubBreak(p); return; }
      scrubBreak(1);
      document.documentElement.classList.add('is-daylight');
      const u = portalMat.uniforms;
      if (ctx.id === 'every-way-out') { u.uSlide.value = smooth(0, 0.42, p); rig.pose([0, p * 0.25, 5.55], [0, p * 0.25, 0], 0); }
      else { u.uSlide.value = 1; rig.pose([0, 0.25 + p * 0.25, 5.55 - p * 0.3], [0, 0.25 + p * 0.25, 0], 0); }
    },
    update() {
      const n = stage.pointer.ndc;
      lean.set(n.x * stage.pointer.presence, n.y * stage.pointer.presence);
    },
  };
}, { background: '#d8e6ea' });



// Hooks for the page: the cutter rack selection (Switch models tabs) and the round button press.
function setRackSelection(i) { rackSelTarget = i; stage.invalidate(6); }
function pressDrives() {
  drivesPress.target = 1;
  stage.invalidate(10);
  setTimeout(() => { drivesPress.target = 0; stage.invalidate(20); }, 180);
}

export { stage, joins, setRackSelection, pressDrives };
