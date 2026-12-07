// The material gate: plain-words failures for the things that make a scene read as plastic.
//
//   materials.gate(stage)                       every room of the stage
//   materials.gate(stage, { scene, background }) one scene only (a test scene, a scene not yet in a room)
// Returns a list of sentences; an empty list is a pass. gate.detail(...) returns { code, room, object, message }.
//
// It fails on:
//   lights    any light object beyond one shadow caster
//   sparkle   a lit material without the anti-sparkle roughness rule
//   black     a shadow or shade colour at pure black
//   fog       a fog colour different from the room's backdrop
//   glass     screen or dispersion glass with nothing behind it
//   flat      a hero surface with one flat colour and one roughness value

import { BackSide } from '../lib/three.module.min.js';
import { resolve, colour } from './shared.js';

const STOCK_LIT = ['isMeshStandardMaterial', 'isMeshPhysicalMaterial', 'isMeshPhongMaterial', 'isMeshLambertMaterial', 'isMeshToonMaterial'];
const stockName = (m) => m.type || 'a stock lit material';
const isBlack = (c) => !!c && Math.max(c.r, c.g, c.b) < 0.0012;
const apart = (a, b) => Math.max(Math.abs(a.r - b.r), Math.abs(a.g - b.g), Math.abs(a.b - b.b));
const label = (o) => (o.name ? `"${o.name}"` : o.geometry && o.geometry.type ? `a ${o.geometry.type.replace('Geometry', '').toLowerCase()} mesh` : 'a mesh');

function shown(o) { for (let p = o; p; p = p.parent) if (p.visible === false) return false; return true; }

function size(mesh) {
  const g = mesh.geometry;
  if (!g) return 0;
  if (!g.boundingSphere) g.computeBoundingSphere();
  const e = mesh.matrixWorld.elements;
  return (g.boundingSphere ? g.boundingSphere.radius : 0) * Math.max(Math.hypot(e[0], e[1], e[2]), Math.hypot(e[4], e[5], e[6]), Math.hypot(e[8], e[9], e[10]));
}

function checkScene(stage, room, out) {
  const { name, scene, background } = room;
  const fail = (code, object, message) => out.push({ code, room: name, object: object ? object.name || object.type : null, message: `Room "${name}": ${message}` });
  scene.updateMatrixWorld(true);

  // 1. Light objects.
  const lights = [];
  scene.traverse((o) => { if (o.isLight) lights.push(o); });
  const extra = lights.filter((l) => !l.castShadow).length + Math.max(lights.filter((l) => l.castShadow).length - 1, 0);
  if (extra > 0) {
    fail('lights', lights[0], `${lights.length} light object${lights.length > 1 ? 's' : ''} found (${lights.map((l) => l.type).join(', ')}). `
      + 'The stage is lit by pictures and formulas, not lamps: use a sphere picture, an environment or the studio material. One light is allowed only to cast a shadow (castShadow = true).');
  }

  // Scene fog must be the backdrop colour too.
  if (scene.fog && scene.fog.color && background && apart(scene.fog.color, background) > 0.02) {
    fail('fog', null, 'the scene fog colour is not the backdrop colour, so far objects end at a visible wall of a different colour. Set both from one palette token.');
  }

  const meshes = [];
  scene.traverse((o) => { if ((o.isMesh || o.isPoints || o.isLine) && o.material && shown(o)) meshes.push(o); });
  const metaOf = (m) => (m.userData && m.userData.stage) || null;
  const materialsOf = (o) => (Array.isArray(o.material) ? o.material : [o.material]);
  const notGlass = meshes.filter((o) => !materialsOf(o).some((m) => metaOf(m) && metaOf(m).glass)).length;
  const seen = new Set();

  for (const o of meshes) {
    for (const m of materialsOf(o)) {
      if (!m || seen.has(m)) continue;
      seen.add(m);
      const meta = metaOf(m);
      const stock = STOCK_LIT.find((k) => m[k]);
      // 2. Anti-sparkle on lit materials.
      if (stock) {
        fail('sparkle', o, `${label(o)} uses ${stockName(m)}, a lit material without the anti-sparkle rule (roughness raised where the normal turns fast), so small or finely curved parts will shimmer. Use materials.lit or materials.sphere.`);
      } else if (meta ? meta.lit && !meta.antiSparkle : m.isShaderMaterial && /STAGE_LIT/.test(m.fragmentShader || '') && !/STAGE_ANTISPARKLE/.test(m.fragmentShader || '')) {
        fail('sparkle', o, `${label(o)} has a lit material without the anti-sparkle rule (roughness = min(max(r, 0.0525) + the largest screen-space change of the normal, 1)).`);
      }
      if (!meta) continue;
      // 3. Shade and shadow colours.
      if ((meta.shades || []).some((u) => isBlack(u.value))) {
        fail('black', o, `${label(o)} (${meta.kind}) has a shadow or shade colour at pure black. Shade is a colour: use the palette's shade, or the base with hue - 0.02 and half the value.`);
      }
      // 4. Fog colour against the backdrop.
      if (meta.fog && background && apart(meta.fog.value, background) > 0.02) {
        fail('fog', o, `${label(o)} fogs toward a colour that is not this room's backdrop, so it will not dissolve into it. Give the fog patch the room's background token (colour: '${room.token || 'paper'}').`);
      }
      // 5. Glass needs something to bend.
      if (meta.glass && meta.glass.level !== 'bubble') {
        const kit = meta.glass.behind;
        const empty = !kit || (kit.frames > 0 && kit.room && kit.room.scene === scene ? kit.drawnBehind === 0 : notGlass === 0);
        if (empty) fail('glass', o, `${label(o)} is ${meta.glass.level} glass with nothing behind it: there is no picture for it to bend, so it would show as a flat patch. Put something in the room behind the glass, or use level: 'bubble'.`);
      }
    }
  }

  // 6. The hero surface.
  const role = (o) => { const m = materialsOf(o)[0]; const meta = m && metaOf(m); return o.userData.hero ? 'hero' : meta ? meta.role : 'object'; };
  let heroes = meshes.filter((o) => role(o) === 'hero');
  if (!heroes.length) {
    const pool = meshes.filter((o) => o.isMesh && role(o) === 'object' && materialsOf(o)[0].side !== BackSide && !(metaOf(materialsOf(o)[0]) || {}).glass);
    let best = null, bestSize = 0;
    for (const o of pool) { const s = size(o); if (s > bestSize) { best = o; bestSize = s; } }
    if (best) heroes = [best];
  }
  for (const o of heroes) {
    for (const m of materialsOf(o)) {
      const meta = metaOf(m);
      let flat = false, what = '';
      if (STOCK_LIT.some((k) => m[k]) || m.isMeshBasicMaterial || m.isMeshMatcapMaterial) {
        flat = !m.map && !m.roughnessMap && !m.normalMap && !m.bumpMap && !m.metalnessMap && !m.matcap && !m.vertexColors;
        what = `${stockName(m)} with no maps`;
      } else if (meta) {
        flat = !!meta.flat;
        what = `${meta.kind} with no surface and variation 0`;
      }
      if (flat) fail('flat', o, `the main object, ${label(o)}, has one flat colour and one roughness value (${what}). That is the plastic look. Give it a sphere picture, a surface from materials.surfaces, a map, or leave the small colour variation on.`);
    }
  }
}

function detail(a, b) {
  const [stage, o] = resolve(a, b);
  const out = [];
  if (o.scene) {
    checkScene(stage, { name: o.name || 'test scene', scene: o.scene, background: o.background != null ? colour(stage, o.background).value : null, token: typeof o.background === 'string' ? o.background : null }, out);
    return out;
  }
  if (isBlack(stage.signals.uniforms.uShade.value)) out.push({ code: 'black', room: null, object: null, message: 'The palette shade is pure black. Shade is a colour: leave `shade: \'auto\'` or choose a dark tone of the paper.' });
  for (const room of stage.chapters.rooms.values()) {
    if (!room.built) continue;
    checkScene(stage, { name: room.name, scene: room.scene, background: room.background, token: typeof room.backgroundSource === 'string' ? room.backgroundSource : null }, out);
  }
  return out;
}

/** materials.gate(stage?, { scene, background, name }): a list of plain-words failures; empty means pass. */
export function gate(a, b) { return detail(a, b).map((f) => f.message); }
gate.detail = detail;
