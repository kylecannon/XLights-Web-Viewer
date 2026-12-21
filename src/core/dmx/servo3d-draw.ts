// What xLights' house preview draws for a DmxServo3d on one frame: its static
// meshes where they sit, then each motion mesh moved by its servo (or by the
// servos linked to it) and carried by the motion of the meshes it is linked
// to, each a mesh in the model's solid program and, unless it is a
// wireframe, in its transparent one (src/core/dmx/mesh-draw.ts).
//
// A static mesh and the motion mesh of its number that have both not
// loaded each draw the red cross in their place (Mesh::Draw draws it only
// for a mesh that has not loaded, when its pair has not either); so does a
// model whose servos need more channels than it has, instead of anything.
//
// Browser-safe: no node: imports.

import { getChannelValue } from './abilities.ts';
import type { DmxServo3dSpec } from './model.ts';
import { applyModelView, drawInvalid } from './pen.ts';
import type { DmxModelDraw, Pen } from './pen.ts';
import { drawDmxMesh, meshExtents, meshLoaded, meshSize, sizeHitBox } from './mesh-draw.ts';
import type { DmxMeshLookup } from './mesh-draw.ts';
import type { Servo } from './servo.ts';
import type { Mat4, Vec3 } from '../math.ts';
import { mat4Identity, mat4Multiply, mat4Translate } from '../math.ts';

const f32 = Math.fround;

// DmxServo3D.h SUPPORTED_SERVOS: the length of its link and matrix arrays.
const SUPPORTED_SERVOS = 24;

// port of src-core/models/DMX/DmxServo3D.cpp:358 DmxServo3d::HasValidServoSetup
export function servo3dValid(spec: DmxServo3dSpec, servos: readonly Servo[], nodeCount: number): boolean {
  if (spec.servos.length * (spec.is16Bit ? 2 : 1) > nodeCount) return false;
  return servos.every((s) => s.channel <= nodeCount);
}

// The model's scale as xLights draws it once its meshes have loaded. Each
// loaded mesh that controls the size sets the model's render size as it
// draws (Mesh::Draw's AdjustRenderSize, on every draw), and a size other
// than the one before, and other than 1 wide, after the first resets the
// model's scale to 1 x 1 x 1: so two such meshes of different sizes leave
// the model at scale 1. The sizes repeat each draw in the same order, so
// from the second draw on each size is compared with the same one before
// it: a reset that ever happens has happened by the end of the second
// draw, and the scale only ever changes to 1 x 1 x 1, so once it has it
// stays. This is the scale of a steady frame, the one xLights draws on
// every frame after it has reset (the first frames after the show loads
// can draw at the file's scale). The scale the static meshes leave, what a
// translate servo's position is divided by, is the same one: on a steady
// frame nothing changes it.
// port of src-core/models/ModelScreenLocation.cpp:192 AdjustRenderSize as
// src-core/models/DMX/Mesh.cpp:152 calls it
export function servo3dScale(spec: DmxServo3dSpec, meshes: DmxMeshLookup | null): Vec3 {
  let render: Vec3 = [0, 0, 0];
  let scale: Vec3 = [spec.loc.scale[0], spec.loc.scale[1], spec.loc.scale[2]];
  const sized = [...spec.statics, ...spec.motions];
  for (let round = 0; round < 2; round++) {
    for (const mesh of sized) {
      if (!mesh.controlsSize) continue;
      const size = meshSize(mesh, meshes);
      if (size === null) continue;
      const next: Vec3 = [f32(size[0] * mesh.scale[0]), f32(size[1] * mesh.scale[1]), f32(size[2] * mesh.scale[2])];
      const first = render[0] === 0 && render[1] === 0 && render[2] === 0;
      const differs = next[0] !== render[0] || next[1] !== render[1] || next[2] !== render[2];
      if (!first && differs && next[0] !== 1) scale = [1, 1, 1];
      render = next;
    }
  }
  return scale;
}

// port of src-core/models/DMX/DmxServo3D.cpp:385 the part of
// ComputeMotionMatrices that gives each motion mesh its own motion: its
// servo's, unless Servo Linkage sends that elsewhere, times each servo linked
// to it, its own first.
export function ownMotions(spec: DmxServo3dSpec, servoMatrix: Mat4[]): Mat4[] {
  const n = servoMatrix.length;
  const own: Mat4[] = [];
  for (let i = 0; i < n; i++) {
    let m = mat4Identity();
    if (spec.servoLinks[i] === -1) m = mat4Multiply(m, servoMatrix[i]);
    for (let j = 0; j < n; j++) {
      if (j !== i && spec.servoLinks[j] === i) m = mat4Multiply(m, servoMatrix[j]);
    }
    own.push(m);
  }
  return own;
}

// port of src-core/models/DMX/DmxServo3D.cpp:432 DmxServo3d::MeshMotion: the
// motion one mesh gives the meshes linked to it, about its servo's pivot
// when that servo turns, about the mesh's offset.
export function meshMotion(spec: DmxServo3dSpec, servos: readonly Servo[], mesh: number, own: Mat4): Mat4 {
  if (mesh < 0 || mesh >= spec.motions.length) return mat4Identity();
  const m = spec.motions[mesh];
  let motion = own;
  if (mesh < servos.length && servos[mesh].isRotate()) {
    const s = servos[mesh];
    const p: Vec3 = [s.pivotOffsetX, s.pivotOffsetY, s.pivotOffsetZ];
    motion = mat4Multiply(mat4Multiply(mat4Translate(mat4Identity(), p), motion), mat4Translate(mat4Identity(), [-p[0], -p[1], -p[2]]));
  }
  return mat4Multiply(mat4Multiply(mat4Translate(mat4Identity(), m.offset), motion), mat4Translate(mat4Identity(), [-m.offset[0], -m.offset[1], -m.offset[2]]));
}

// port of src-core/models/DMX/DmxServo3D.cpp:405 the mesh linkage part of
// ComputeMotionMatrices: each motion mesh is carried by the motion of each
// mesh up its chain of links, the top of the chain outermost. A chain stops
// at a mesh with no link, after as many links as there are motion meshes (a
// loop), or, where xLights would read past its arrays, at a link past the
// 24 it keeps.
export function carriedMotions(spec: DmxServo3dSpec, servos: readonly Servo[], own: Mat4[]): Mat4[] {
  const out: Mat4[] = [];
  const ownOf = (k: number): Mat4 => own[k] ?? mat4Identity();
  for (let i = 0; i < spec.motions.length; i++) {
    let carried = mat4Identity();
    let link = spec.meshLinks[i];
    if (link !== i) {
      const chain: number[] = [];
      for (let nesting = spec.motions.length; link !== -1 && nesting > 0; nesting--) {
        if (link < 0 || link >= SUPPORTED_SERVOS) break;
        chain.push(link);
        link = spec.meshLinks[link];
      }
      while (chain.length > 0) {
        const k = chain.pop() as number;
        carried = mat4Multiply(carried, meshMotion(spec, servos, k, ownOf(k)));
      }
    }
    out.push(carried);
  }
  return out;
}

// The z the 2D flattening moves the Servo 3D's drawing to: none
// (DisplayModelOnWindow only scales z by 0.001).
const SERVO3D_PLANE = 0;

// port of src-core/models/DMX/DmxServo3D.cpp:224 DisplayModelOnWindow with
// :473 DrawModel (active). servos are this show's copies of spec.servos,
// whose channel at 0 holds the value before. meshes says which mesh files
// have loaded, and their size.
export function drawServo3d(pen: Pen, d: DmxModelDraw, spec: DmxServo3dSpec, servos: readonly Servo[], nodes: Uint8Array, is3d: boolean, meshes: DmxMeshLookup | null): void {
  // A model that draws its red cross draws no mesh, so nothing resets its scale.
  const valid = servo3dValid(spec, servos, nodes.length);
  const scale = valid ? servo3dScale(spec, meshes) : spec.loc.scale;
  pen.push();
  if (!is3d) pen.scale(1, 1, 0.001); // not 3d, flatten to the 0 plane
  applyModelView(pen, { ...spec.loc, scale }, is3d);
  // crash protection
  if (!valid) {
    drawInvalid(pen, d.solid, null, false, false);
    pen.pop();
    return;
  }
  const loaded = (k: 'statics' | 'motions', i: number): boolean => meshLoaded(spec[k][i], meshes);
  for (let i = 0; i < spec.statics.length; i++) {
    const showEmpty = i < spec.motions.length ? !loaded('motions', i) : false;
    drawDmxMesh(pen, d, spec.statics[i], loaded('statics', i), {}, SERVO3D_PLANE, showEmpty);
  }
  const servoMatrix = servos.map((s) => {
    let pos = 0;
    if (s.channel > 0) {
      pos = s.getPosition(getChannelValue(nodes, s.channel - 1, s.is16Bit));
      if (!s.isRotate()) pos = f32(pos / f32(scale[0]));
    }
    return s.motionMatrix(pos, scale);
  });
  const own = ownMotions(spec, servoMatrix);
  const carried = carriedMotions(spec, servos, own);
  for (let i = 0; i < spec.motions.length; i++) {
    const s = servos[i];
    const showEmpty = i < spec.statics.length ? !loaded('statics', i) : false;
    drawDmxMesh(
      pen,
      d,
      spec.motions[i],
      loaded('motions', i),
      { base: carried[i], motion: own[i], pivot: s.isRotate() ? [s.pivotOffsetX, s.pivotOffsetY, s.pivotOffsetZ] : null },
      SERVO3D_PLANE,
      showEmpty,
    );
  }
  pen.pop();
}

// The box xLights selects a Servo 3D by (sizeHitBox): the size of the last
// mesh that controls the size and has loaded with an extent (meshExtents),
// at the scale the model is drawn at. Null, so the fixed -0.5..0.5 box
// stays, when there is none, when the model draws its red cross instead of
// its meshes, or for a value that is not finite.
export function servo3dHitBox(spec: DmxServo3dSpec, meshes: DmxMeshLookup, nodeCount: number, is3d: boolean): { min: Vec3; max: Vec3 } | null {
  if (!servo3dValid(spec, spec.servos, nodeCount)) return null;
  const extents = meshExtents(meshes);
  let size: Vec3 | null = null;
  for (const mesh of [...spec.statics, ...spec.motions]) {
    if (mesh.controlsSize) size = meshSize(mesh, extents) ?? size;
  }
  if (size === null) return null;
  return sizeHitBox({ ...spec.loc, scale: servo3dScale(spec, meshes) }, size, is3d);
}
