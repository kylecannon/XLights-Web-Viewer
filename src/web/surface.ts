// What a ray through the scene hits that is not a prop: the mesh view objects
// (house, lawn, driveway), the pictures of the Image and Terrain view objects
// (src/core/view-objects.ts; grid and ruler lines are not surfaces) and the
// ground plane under the scene. Used by a double-click glide (src/web/flyto.ts
// glideCamera) and by Picker.pickPoint, so a drag that presses on the house
// turns around the house.
//
// Cost: nothing runs per animation frame. The first query builds the world
// triangles (each mesh's model matrix applied once) and a box per run of
// CHUNK_TRIANGLES consecutive triangles; queries then test only the triangles
// of runs whose box the ray enters nearer than the best hit so far.
// test/surface.test.ts times a query against a large made-up mesh.

import { rayBoxDistance } from './pick.ts';

type V3 = [number, number, number];

// The mesh fields a surface test needs (src/web/render/meshgpu.ts MeshBatch).
// A meshOnly mesh is drawn as wireframe edges (xLights' Mesh Only), so its
// faces are open and it is left out.
export interface SurfaceMesh {
  positions: Float32Array; // xyz per vertex, three vertices per triangle (not indexed)
  model: ArrayLike<number>; // Mat4, column-major
  meshOnly?: boolean;
}

// The ground plane: horizontal at height y, and hit only within `reach` of
// (cx, cz), measured across the ground.
export interface GroundPlane {
  y: number;
  cx: number;
  cz: number;
  reach: number;
}

export type SurfaceKind = 'mesh' | 'ground';

export interface SurfaceHit {
  t: number; // distance along the (unit) ray
  kind: SurfaceKind;
}

// Triangles per culling run: consecutive triangles of an .obj are usually
// neighbours, so a run's box is tight.
const CHUNK_TRIANGLES = 64;

// Möller–Trumbore, both faces (the meshes are drawn without culling). Returns
// the distance along the ray to the hit, or -1 for a miss, a hit at or behind
// the origin, or a ray in the triangle's plane.
export function rayTriangle(
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  p: ArrayLike<number>,
  at: number,
): number {
  const ax = p[at];
  const ay = p[at + 1];
  const az = p[at + 2];
  const e1x = p[at + 3] - ax;
  const e1y = p[at + 4] - ay;
  const e1z = p[at + 5] - az;
  const e2x = p[at + 6] - ax;
  const e2y = p[at + 7] - ay;
  const e2z = p[at + 8] - az;
  // pv = d x e2
  const px = dy * e2z - dz * e2y;
  const py = dz * e2x - dx * e2z;
  const pz = dx * e2y - dy * e2x;
  const det = e1x * px + e1y * py + e1z * pz;
  if (!(Math.abs(det) > 1e-12)) return -1;
  const inv = 1 / det;
  const sx = ox - ax;
  const sy = oy - ay;
  const sz = oz - az;
  const u = (sx * px + sy * py + sz * pz) * inv;
  if (u < 0 || u > 1) return -1;
  // qv = s x e1
  const qx = sy * e1z - sz * e1y;
  const qy = sz * e1x - sx * e1z;
  const qz = sx * e1y - sy * e1x;
  const v = (dx * qx + dy * qy + dz * qz) * inv;
  if (v < 0 || u + v > 1) return -1;
  const t = (e2x * qx + e2y * qy + e2z * qz) * inv;
  return t > 0 ? t : -1;
}

// The ground is seen from above only: a ray from at or under it, a level ray
// and one going up (the plane behind the camera, or above the horizon) miss,
// and so does a hit further than reach from the centre.
export function rayGround(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, g: GroundPlane): number {
  if (!(oy > g.y) || !(dy < -1e-9)) return -1;
  const t = (g.y - oy) / dy;
  const x = ox + dx * t - g.cx;
  const z = oz + dz * t - g.cz;
  if (!(x * x + z * z <= g.reach * g.reach)) return -1;
  return t;
}

export class SurfaceHits {
  readonly ground: GroundPlane | null;
  private readonly meshes: readonly SurfaceMesh[];
  // Built by the first query (build()).
  private tri: Float32Array | null = null;
  private chunkMin = new Float64Array(0);
  private chunkMax = new Float64Array(0);
  private chunks = 0;
  private triangles = 0;

  // The triangle of meshRay's last hit (an index into tri), or -1.
  private lastTriangle = -1;

  constructor(meshes: readonly SurfaceMesh[], ground: GroundPlane | null) {
    this.meshes = meshes.filter((m) => m.meshOnly !== true);
    this.ground = ground;
  }

  // Whether the world triangles have been built (they are on the first query).
  get built(): boolean {
    return this.tri !== null;
  }

  get triangleCount(): number {
    this.build();
    return this.triangles;
  }

  private build(): void {
    if (this.tri) return;
    let n = 0;
    for (const m of this.meshes) n += Math.floor(m.positions.length / 9);
    const tri = new Float32Array(n * 9);
    let at = 0;
    for (const mesh of this.meshes) {
      const p = mesh.positions;
      const m = mesh.model;
      const count = Math.floor(p.length / 9) * 9;
      for (let i = 0; i < count; i += 3) {
        const x = p[i];
        const y = p[i + 1];
        const z = p[i + 2];
        tri[at++] = m[0] * x + m[4] * y + m[8] * z + m[12];
        tri[at++] = m[1] * x + m[5] * y + m[9] * z + m[13];
        tri[at++] = m[2] * x + m[6] * y + m[10] * z + m[14];
      }
    }
    const chunks = Math.ceil(n / CHUNK_TRIANGLES);
    const lo = new Float64Array(chunks * 3).fill(Infinity);
    const hi = new Float64Array(chunks * 3).fill(-Infinity);
    for (let i = 0; i < n * 3; i++) {
      const c = Math.floor(i / (3 * CHUNK_TRIANGLES)) * 3;
      for (let k = 0; k < 3; k++) {
        const v = tri[i * 3 + k];
        if (v < lo[c + k]) lo[c + k] = v;
        if (v > hi[c + k]) hi[c + k] = v;
      }
    }
    this.tri = tri;
    this.chunkMin = lo;
    this.chunkMax = hi;
    this.chunks = chunks;
    this.triangles = n;
  }

  // The nearest mesh hit along a unit ray nearer than maxT, or -1.
  meshRay(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, maxT = Infinity): number {
    this.build();
    const tri = this.tri as Float32Array;
    let best = maxT;
    let hit = -1;
    for (let c = 0; c < this.chunks; c++) {
      const enter = rayBoxDistance(ox, oy, oz, dx, dy, dz, this.chunkMin, this.chunkMax, c * 3);
      if (enter < 0 || enter >= best) continue;
      const end = Math.min(this.triangles, (c + 1) * CHUNK_TRIANGLES);
      for (let i = c * CHUNK_TRIANGLES; i < end; i++) {
        const t = rayTriangle(ox, oy, oz, dx, dy, dz, tri, i * 9);
        if (t > 0 && t < best) {
          best = t;
          hit = i;
        }
      }
    }
    this.lastTriangle = hit;
    return hit >= 0 ? best : -1;
  }

  // The unit normal of the triangle meshRay hit last, either way round, or
  // null after a miss (or a triangle with no area).
  lastNormal(): V3 | null {
    if (this.lastTriangle < 0 || !this.tri) return null;
    const p = this.tri;
    const at = this.lastTriangle * 9;
    const e1x = p[at + 3] - p[at];
    const e1y = p[at + 4] - p[at + 1];
    const e1z = p[at + 5] - p[at + 2];
    const e2x = p[at + 6] - p[at];
    const e2y = p[at + 7] - p[at + 1];
    const e2z = p[at + 8] - p[at + 2];
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    const n = Math.hypot(nx, ny, nz);
    return n > 0 ? [nx / n, ny / n, nz / n] : null;
  }

  // The world box of every mesh triangle, or null with none.
  box(): { min: V3; max: V3 } | null {
    this.build();
    if (this.chunks === 0) return null;
    const min: V3 = [Infinity, Infinity, Infinity];
    const max: V3 = [-Infinity, -Infinity, -Infinity];
    for (let c = 0; c < this.chunks; c++) {
      for (let k = 0; k < 3; k++) {
        min[k] = Math.min(min[k], this.chunkMin[c * 3 + k]);
        max[k] = Math.max(max[k], this.chunkMax[c * 3 + k]);
      }
    }
    return { min, max };
  }

  // The nearest surface along a unit ray: a mesh or (withGround) the ground
  // plane, whichever is nearer.
  ray(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, withGround = true): SurfaceHit | null {
    const g = withGround && this.ground ? rayGround(ox, oy, oz, dx, dy, dz, this.ground) : -1;
    const m = this.meshRay(ox, oy, oz, dx, dy, dz, g > 0 ? g : Infinity);
    if (m > 0) return { t: m, kind: 'mesh' };
    if (g > 0) return { t: g, kind: 'ground' };
    return null;
  }

  // Whether a camera at `from` sees `to` (a point on a surface) with nothing in
  // between: no mesh crosses the segment short of `to`, and `from` is more than
  // a unit (the near plane) above the ground. With `eye`, the camera `to` was
  // picked from, `from` must also be on eye's side of the mesh face `to` lies
  // on, more than a unit off it: the segment test passes over that face, so
  // without this an eye that crossed it (a wall seen at an angle) would count.
  clear(from: V3, to: V3, eye?: V3): boolean {
    if (this.ground && !(from[1] > this.ground.y + 1)) return false;
    if (eye && !this.sameSide(eye, from, to)) return false;
    const dx = to[0] - from[0];
    const dy = to[1] - from[1];
    const dz = to[2] - from[2];
    const len = Math.hypot(dx, dy, dz);
    if (!(len > 0)) return true;
    // The surface `to` lies on is hit at len; a little short of it still counts.
    const maxT = len * (1 - 1e-3) - 1e-3;
    if (!(maxT > 0)) return true;
    return this.meshRay(from[0], from[1], from[2], dx / len, dy / len, dz / len, maxT) < 0;
  }

  // Whether `from` is on eye's side of the mesh face hit at `to` along the ray
  // from eye, and more than a unit from its plane. True when no face is hit
  // at `to` (a spot on the ground).
  private sameSide(eye: V3, from: V3, to: V3): boolean {
    const dx = to[0] - eye[0];
    const dy = to[1] - eye[1];
    const dz = to[2] - eye[2];
    const len = Math.hypot(dx, dy, dz);
    if (!(len > 0)) return true;
    const t = this.meshRay(eye[0], eye[1], eye[2], dx / len, dy / len, dz / len, len * (1 + 1e-3) + 1e-3);
    if (t < 0 || t < len * (1 - 1e-3) - 1e-3) return true;
    const n = this.lastNormal();
    if (!n) return true;
    const [nx, ny, nz] = n;
    const sideEye = nx * (eye[0] - to[0]) + ny * (eye[1] - to[1]) + nz * (eye[2] - to[2]);
    const sideFrom = nx * (from[0] - to[0]) + ny * (from[1] - to[1]) + nz * (from[2] - to[2]);
    return sideEye > 0 ? sideFrom > 1 : sideFrom < -1;
  }
}
