// A DMX model's mesh as xLights' Mesh::Draw draws it (src-core/models/DMX/
// Mesh.cpp), shared by every DMX model that draws meshes: the Moving Head
// Adv, the Servo 3D and the Skull. Mesh::Draw puts the mesh in the model's
// own programs, drawMeshSolids (or drawMeshWireframe) in the solid one and,
// unless it is a wireframe, drawMeshTransparents in the transparent one, at
// the matrix in force times the mesh's own: the base matrix the model hands
// it, the mesh's offset, the motion it is given (about a pivot when it
// turns), then its rotation and its scale.
//
// A mesh's file loads on the model's first draw; until it has (or when it
// cannot), the mesh draws nothing, or xLights' red cross where the model
// asks for one in its place.
//
// Browser-safe: no node: imports.

import type { DmxMesh } from './model.ts';
import { DMX_MESH, drawInvalid } from './pen.ts';
import type { DmxCall, DmxModelDraw, MeshColor, Pen } from './pen.ts';
import type { Mat4, Vec3 } from '../math.ts';
import { mat4Identity, mat4Multiply, mat4Rotate, mat4Scale, mat4Translate, transformPoint } from '../math.ts';
import { boxedMatrix } from '../geometry/boxed.ts';
import type { BoxedLocation } from '../geometry/boxed.ts';

const f32 = Math.fround;

// glm::radians on a float
const GLM_RADIANS = f32(0.01745329251994329576923690768489);
export const glmRadians = (deg: number): number => f32(f32(deg) * GLM_RADIANS);

// A mesh file's extent once loaded (xlMesh's bounds of its v records), or
// null while it is not (not yet fetched, missing, or not an OBJ).
export interface DmxMeshBounds {
  min: Vec3;
  max: Vec3;
}
export type DmxMeshLookup = (file: string) => DmxMeshBounds | null;

// Whether a mesh file's bounds are a box. A file with no v records, or whose
// faces xLights refuses, keeps the ones xlMesh starts from (min 9999999, max
// -9999999: src-core/graphics/xlMesh.h:73), and a vertex past the range of a
// float makes them infinite.
export function hasExtent(b: DmxMeshBounds): boolean {
  return [0, 1, 2].every((k) => b.min[k] <= b.max[k] && Number.isFinite(b.max[k] - b.min[k]));
}

// Not a port: the lookup for what the viewer frames and clicks a model by,
// where a mesh with no extent counts as one that has not loaded. What is
// drawn goes by the bounds as they are, as in xLights: the Adv's beam, a
// Servo 3D's scale and a Skull's.
export function meshExtents(meshes: DmxMeshLookup): DmxMeshLookup {
  return (file) => {
    const b = meshes(file);
    return b !== null && hasExtent(b) ? b : null;
  };
}

// Whether a mesh has loaded: it names a file and that file loaded.
export function meshLoaded(mesh: DmxMesh, meshes: DmxMeshLookup | null): boolean {
  return mesh.file !== '' && (meshes?.(mesh.file) ?? null) !== null;
}

// How a model draws one mesh (Mesh::Draw's arguments).
export interface MeshMotion {
  base?: Mat4; // base_matrix: what the mesh hangs from (identity when absent)
  motion?: Mat4; // trans_matrix: the motion its servo or motor gives it (identity when absent)
  xrot?: number; // degrees added to the mesh's own RotateX
  yrot?: number; // and RotateY
  pivot?: Vec3 | null; // with rotation set: the point the motion turns about
  rscale?: number; // SetRenderScaling: multiplies the mesh's own scale
}

// port of src-core/models/DMX/Mesh.cpp:132-147 the matrix Mesh::Draw applies:
// base * offset * (pivot * motion * pivot^-1, or motion) * rz * ry * rx * scale.
export function meshDrawMatrix(mesh: DmxMesh, how: MeshMotion = {}): Mat4 {
  const rscale = how.rscale ?? 1;
  let m = how.base ?? mat4Identity();
  m = mat4Translate(m, mesh.offset);
  if (how.pivot) {
    const p = how.pivot;
    m = mat4Translate(m, p);
    if (how.motion) m = mat4Multiply(m, how.motion);
    m = mat4Translate(m, [-p[0], -p[1], -p[2]]);
  } else if (how.motion) {
    m = mat4Multiply(m, how.motion);
  }
  m = mat4Rotate(m, glmRadians(f32(mesh.rotate[2])), [0, 0, 1]);
  m = mat4Rotate(m, glmRadians(f32(mesh.rotate[1] + (how.yrot ?? 0))), [0, 1, 0]);
  m = mat4Rotate(m, glmRadians(f32(mesh.rotate[0] + (how.xrot ?? 0))), [1, 0, 0]);
  return mat4Scale(m, [f32(mesh.scale[0] * rscale), f32(mesh.scale[1] * rscale), f32(mesh.scale[2] * rscale)]);
}

// port of src-core/models/DMX/Mesh.cpp:125 Mesh::Draw (use_pivot false: the
// house preview never draws the pivot axes). plane is the z the model's 2D
// flattening moves its drawing to (Pen.mesh). showEmpty draws the red cross
// where a mesh that has not loaded would be. colors are the material
// colours the model forces on the mesh (xlMesh::SetMaterialColor). The
// brightness goes to the int the graphics context takes.
export function drawDmxMesh(
  pen: Pen,
  d: DmxModelDraw,
  mesh: DmxMesh,
  loaded: boolean,
  how: MeshMotion,
  plane: number,
  showEmpty = false,
  colors: MeshColor[] | null = null,
): void {
  if (!loaded) {
    if (showEmpty) drawInvalid(pen, d.solid, null, false, false);
    return;
  }
  const m = meshDrawMatrix(mesh, how);
  const bright = Number.isFinite(mesh.brightness) ? Math.trunc(mesh.brightness) : 0;
  pen.mesh(d.solid, mesh.file, bright, mesh.meshOnly, m, plane, colors);
  if (!mesh.meshOnly) pen.mesh(d.transparent, mesh.file, bright, false, m, plane, colors);
}

// Not a port: the world box round the meshes of a list of calls, each mesh's
// bounds through its call's matrix. A mesh with no extent (meshExtents) is
// left out, and one with a corner that is not finite (the GPU draws nothing
// of it, nor does xLights); null with no mesh call left whose file has loaded.
export function meshCallsReach(calls: readonly DmxCall[], meshes: DmxMeshLookup): { min: Vec3; max: Vec3 } | null {
  const extents = meshExtents(meshes);
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const c of calls) {
    if (c.kind !== DMX_MESH || c.matrix === undefined) continue;
    const b = extents(c.image);
    if (b === null) continue;
    const corners: Vec3[] = [];
    for (let i = 0; i < 8; i++) corners.push(transformPoint(c.matrix, [0, 1, 2].map((k) => ((i >> k) & 1 ? b.max[k] : b.min[k])) as Vec3));
    if (!corners.every((w) => w.every(Number.isFinite))) continue;
    for (const w of corners) {
      for (let k = 0; k < 3; k++) {
        min[k] = Math.min(min[k], w[k]);
        max[k] = Math.max(max[k], w[k]);
      }
    }
  }
  return min[0] <= max[0] ? { min, max } : null;
}

// The mesh's own size from its loaded file, as Mesh::loadObject keeps it
// (width, height, depth: the extent of its v records), or null.
export function meshSize(mesh: DmxMesh, meshes: DmxMeshLookup | null): Vec3 | null {
  if (mesh.file === '') return null;
  const b = meshes?.(mesh.file) ?? null;
  if (b === null) return null;
  return [0, 1, 2].map((k) => f32(f32(b.max[k]) - f32(b.min[k]))) as Vec3;
}

// The box xLights selects a DMX model by once a mesh that controls its size
// has drawn, as a world-axis-aligned box: Mesh::Draw replaces the model's
// selection box with that mesh's own size times the model's scale, centred
// on the model, on every draw. The 3D preview turns it with the model
// (HitTest3D, ModelMatrix: translate and rotate); the 2D one only moves it
// there (HitTest, TranslateMatrix). The minimum size UpdateBoundingBox gives
// a box under 4 across is the picker's to add (src/web/pick.ts padBox), as
// it adds it to every box. Null for a value that is not finite.
// port of src-core/models/DMX/Mesh.cpp:156 (UpdateBoundingBox for the mesh
// that controls the size) and src-core/models/ModelScreenLocation.cpp:825
// ModelScreenLocation::UpdateBoundingBox, read by
// src-core/models/ModelScreenLocation.cpp:811 HitTest3D and
// src-core/models/BoxedScreenLocation.cpp:188 HitTest
export function sizeHitBox(loc: BoxedLocation, size: Vec3, is3d: boolean): { min: Vec3; max: Vec3 } | null {
  const half = [0, 1, 2].map((k) => f32(f32(size[k] * f32(loc.scale[k])) / 2));
  const m = boxedMatrix({ worldPos: loc.worldPos, scale: [1, 1, 1], rotate: is3d ? loc.rotate : [0, 0, 0] }, is3d, 0);
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < 8; i++) {
    const w = transformPoint(m, [0, 1, 2].map((k) => ((i >> k) & 1 ? half[k] : -half[k])) as Vec3);
    if (!w.every(Number.isFinite)) return null;
    for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k], w[k]);
      max[k] = Math.max(max[k], w[k]);
    }
  }
  return { min, max };
}
