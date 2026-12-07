// Picking helpers. The pointer is read from the one pointer service; nothing
// here adds a listener, and nothing runs while the pointer is asleep.
//
//   pick.catcher(stage, { camera, normal: [0, 0, 1], at: [0, 0, 0] })   an invisible endless plane
//       .point(target?)        the world point under the pointer (null when the ray misses)
//   pick.uv(stage, mesh, { camera, pad: 0.1 })                          hit on a flat mesh (PlaneGeometry)
//       -> { hit, uv: {x, y} (0..1, may leave that range inside the pad), point }
//   pick.watch(stage, targets, { camera, room, pad, enter, leave, move })
//       enter(target, hit) fires once when the pointer comes onto a target and never while it rests there.
//
// `pad` grows the hit area beyond what is drawn (share of the plane's size), so thin things are easy to hit.
// The pointer used is the unsmoothed one: a tool should not ease. While the ghost pointer drives, it is the ghost.

import { Vector2, Vector3, Raycaster, Plane, Matrix4, Ray } from '../lib/three.module.min.js';

const raycaster = new Raycaster();
const ndc = new Vector2();
const inverse = new Matrix4();
const local = new Ray();
const hitPoint = new Vector3();

/** The pointer as NDC: the real one, or the ghost while it drives. */
export function pointerNdc(stage, target = ndc) {
  const p = stage.pointer;
  const g = p.ghost > 0.01;
  return target.set((g ? p.uv.x : p.raw.x) * 2 - 1, (g ? p.uv.y : p.raw.y) * 2 - 1);
}

/** A world ray through the pointer for a room camera (its rig has already been posed this frame). */
export function pointerRay(stage, camera) {
  let top = camera;
  while (top.parent) top = top.parent;
  top.updateMatrixWorld(true);
  raycaster.setFromCamera(pointerNdc(stage), camera);
  return raycaster.ray;
}

/** An endless invisible plane: the simplest way to turn the pointer into a point in the room. */
export function catcher(stage, options = {}) {
  const normal = new Vector3(...(options.normal || [0, 0, 1])).normalize();
  const at = new Vector3(...(options.at || [0, 0, 0]));
  const plane = new Plane().setFromNormalAndCoplanarPoint(normal, at);
  return {
    plane,
    camera: options.camera,
    /** Move the plane: catcher.set({ at, normal }). */
    set(next = {}) {
      if (next.normal) normal.set(...next.normal).normalize();
      if (next.at) at.set(...next.at);
      plane.setFromNormalAndCoplanarPoint(normal, at);
      return this;
    },
    point(target = new Vector3(), camera = this.camera) {
      return pointerRay(stage, camera).intersectPlane(plane, target);
    },
  };
}

/**
 * Where the pointer meets a flat mesh, in the mesh's own uv. Works for any
 * mesh whose geometry is a PlaneGeometry (width and height are read from it);
 * other meshes fall back to a triangle test.
 */
export function uv(stage, mesh, options = {}, out = { hit: false, uv: { x: 0, y: 0 }, point: new Vector3() }) {
  const ray = pointerRay(stage, options.camera);
  const params = mesh.geometry && mesh.geometry.parameters;
  out.hit = false;
  if (params && params.width != null && params.height != null && params.depth == null) {
    mesh.updateWorldMatrix(true, false);
    inverse.copy(mesh.matrixWorld).invert();
    local.copy(ray).applyMatrix4(inverse);
    if (Math.abs(local.direction.z) < 1e-6) return out;
    const t = -local.origin.z / local.direction.z;
    if (t <= 0) return out;
    hitPoint.copy(local.direction).multiplyScalar(t).add(local.origin);
    const u = hitPoint.x / params.width + 0.5, v = hitPoint.y / params.height + 0.5;
    const pad = options.pad || 0;
    out.uv.x = u; out.uv.y = v;
    out.hit = u >= -pad && u <= 1 + pad && v >= -pad && v <= 1 + pad;
    if (out.hit) out.point.copy(hitPoint).applyMatrix4(mesh.matrixWorld);
    return out;
  }
  raycaster.ray.copy(ray);
  const hits = raycaster.intersectObject(mesh, false);
  if (hits.length && hits[0].uv) {
    out.hit = true;
    out.uv.x = hits[0].uv.x; out.uv.y = hits[0].uv.y;
    out.point.copy(hits[0].point);
  }
  return out;
}

/**
 * Watch a list of meshes. Events fire on entering and leaving, never while the
 * pointer rests on a target; `move` fires while it travels over one. Checked
 * only on frames where the pointer moved or the page scrolled.
 * Returns { current, check(), dispose() }.
 */
export function watch(stage, targets, options = {}) {
  const list = Array.isArray(targets) ? targets : [targets];
  const state = { current: null, hit: { hit: false, uv: { x: 0, y: 0 }, point: new Vector3() } };
  const best = new Vector3(), eye = new Vector3();
  const check = () => {
    const camera = options.camera;
    camera.getWorldPosition(eye);
    let found = null, near = Infinity;
    for (const mesh of list) {
      if (!mesh.visible) continue;
      const h = uv(stage, mesh, options, state.hit);
      if (!h.hit) continue;
      const d = h.point.distanceToSquared(eye);
      if (d < near) { near = d; found = mesh; best.copy(h.point); state.uvx = h.uv.x; state.uvy = h.uv.y; }
    }
    const hit = found ? { uv: { x: state.uvx, y: state.uvy }, point: best } : null;
    if (found !== state.current) {
      if (state.current && options.leave) options.leave(state.current);
      state.current = found;
      if (found && options.enter) options.enter(found, hit);
    } else if (found && options.move) options.move(found, hit);
  };
  const off = stage.onFrame(() => {
    const p = stage.pointer;
    if (!p.active && !stage.scroll.moving) return;          // asleep: nothing can have changed
    if (p.presence <= 0 && !state.current) return;
    if (p.presence <= 0) { if (options.leave) options.leave(state.current); state.current = null; return; }
    check();
  }, { room: options.room, chapter: options.chapter });
  return {
    get current() { return state.current; },
    check,
    dispose() { off(); state.current = null; },
  };
}

export const pick = { catcher, uv, watch, pointerNdc, pointerRay };
