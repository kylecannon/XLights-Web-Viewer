// The moving parts a DMX model offers for another model to follow
// (MotionParent and MotionParentPart), and where each part has moved on one
// frame: a DMX Servo's Servo N (its motion image), a Servo 3D's Mesh N (its
// motion mesh, carried by the meshes it is linked to) and a Skull's Head and
// Jaw. No other model has a moving part: a moving head's does not count.
//
// A part's motion is world space: the matrix that takes a point drawn where
// the part rests to where the part has moved it, so a follower drawn over
// the part at rest is drawn over it as it moves. It is worked out from the
// same servo positions, scales and offsets the part is drawn with
// (src/core/dmx/draw.ts, servo3d-draw.ts, skull-draw.ts), reading each servo
// without moving it: a channel at 0 holds the value the parent's last draw
// held, whichever of the two is drawn first.
//
// Browser-safe: no node: imports.

import type { Mat4, Vec3 } from '../math.ts';
import { mat4Determinant, mat4Identity, mat4Inverse, mat4Multiply, mat4Scale, mat4Translate } from '../math.ts';
import { boxedMatrix } from '../geometry/boxed.ts';
import type { BoxedLocation } from '../geometry/boxed.ts';
import { getChannelValue } from './abilities.ts';
import type { DmxServo3dSpec, DmxServoSpec, DmxSkullSpec, DmxSpec } from './model.ts';
import { servoSetupValid } from './draw.ts';
import type { DmxMeshLookup } from './mesh-draw.ts';
import { dmxImageBaseMatrix } from './servo.ts';
import type { Servo } from './servo.ts';
import { carriedMotions, meshMotion, ownMotions, servo3dScale, servo3dValid } from './servo3d-draw.ts';
import { skullHeadSize, skullServoMatrices } from './skull-draw.ts';

const f32 = Math.fround;

// glm's 1e-12f: a matrix this close to singular moves nothing.
const SINGULAR = f32(1e-12);

// The names of a model's moving parts, in xLights' order.
// port of src-core/models/DMX/DmxServo.cpp:288, DmxServo3D.cpp:442 and
// DmxSkull.cpp:325 GetMotionParts
export function dmxMotionParts(spec: DmxSpec): string[] {
  if (spec.kind === 'servo') return spec.servos.map((_, i) => `Servo ${i + 1}`);
  if (spec.kind === 'servo3d') {
    const n = Math.min(spec.motions.length, spec.servos.length);
    return Array.from({ length: n }, (_, i) => `Mesh ${i + 1}`);
  }
  if (spec.kind === 'skull') return ['Head', 'Jaw'];
  return [];
}

// What a part's motion is worked out from beyond the spec: the show's copies
// of the model's servos (read, never moved), its nodes' values on the frame
// (abilities.ts), whether the house preview draws the model (a model it
// draws has its meshes' sizes applied: the Servo 3D's scale, the Skull's
// render scaling; one it never draws keeps the file's), and the meshes loaded.
export interface PartSource {
  spec: DmxSpec;
  servos: readonly Servo[];
  nodes: Uint8Array;
  drawn: boolean;
  meshes: DmxMeshLookup | null;
}

// port of src-core/models/DMX/DmxServo.cpp:297 DmxServo::GetPartLocalMotion
function servoLocal(spec: DmxServoSpec, servos: readonly Servo[], nodes: Uint8Array, index: number): Mat4 | null {
  if (index < 0 || index >= servos.length || !servoSetupValid(spec, servos as Servo[], nodes.length)) return null;
  const s = servos[index];
  let pos = 0;
  if (s.channel > 0) pos = s.getPositionConst(getChannelValue(nodes, s.channel - 1, s.is16Bit));
  let m = s.motionMatrix(pos, spec.loc.scale);
  // DmxImage::Draw applies the motion inside the image's own transform,
  // around the pivot when rotating.
  const image = dmxImageBaseMatrix(spec.motions[index]);
  if (Math.abs(mat4Determinant(image)) < SINGULAR) return null;
  if (s.isRotate()) {
    const id = mat4Identity();
    const toZero = mat4Translate(id, [-s.pivotOffsetX, -s.pivotOffsetY, 0]);
    const back = mat4Translate(id, [s.pivotOffsetX, s.pivotOffsetY, 0]);
    m = mat4Multiply(mat4Multiply(back, m), toZero);
  }
  return mat4Multiply(mat4Multiply(image, m), mat4Inverse(image));
}

// The scale a Servo 3D is placed and its servos move at: the meshes' once
// the house preview has drawn it (servo3dScale), the file's otherwise.
function servo3dPlacedScale(spec: DmxServo3dSpec, drawn: boolean, meshes: DmxMeshLookup | null): Vec3 {
  return drawn ? servo3dScale(spec, meshes) : spec.loc.scale;
}

// port of src-core/models/DMX/DmxServo3D.cpp:451 DmxServo3d::GetPartLocalMotion
function servo3dLocal(src: PartSource, spec: DmxServo3dSpec, index: number): Mat4 | null {
  const { servos, nodes } = src;
  if (index < 0 || index >= spec.motions.length || index >= servos.length || !servo3dValid(spec, servos, nodes.length)) return null;
  const scale = servo3dPlacedScale(spec, src.drawn, src.meshes);
  const servoMatrix = servos.map((s) => {
    let pos = 0;
    if (s.channel > 0) {
      pos = s.getPositionConst(getChannelValue(nodes, s.channel - 1, s.is16Bit));
      if (!s.isRotate()) pos = f32(pos / f32(scale[0]));
    }
    return s.motionMatrix(pos, scale);
  });
  const own = ownMotions(spec, servoMatrix);
  const carried = carriedMotions(spec, servos, own);
  return mat4Multiply(carried[index], meshMotion(spec, servos, index, own[index]));
}

// port of src-core/models/DMX/DmxSkull.cpp:279 DmxSkull::HasValidServoChannels
function skullServosValid(spec: DmxSkullSpec, servos: readonly Servo[], nodeCount: number): boolean {
  return servos.every((s, k) => !spec.has[k] || s.channel <= nodeCount);
}

// port of src-core/models/DMX/DmxSkull.cpp:330 DmxSkull::GetPartLocalMotion
function skullLocal(src: PartSource, spec: DmxSkullSpec, index: number, is3d: boolean): Mat4 | null {
  const { servos, nodes } = src;
  if (index < 0 || index > 1 || !skullServosValid(spec, servos, nodes.length)) return null;
  const { motion, head } = skullServoMatrices(spec, servos, nodes, (s, v) => s.getPositionConst(v));
  const id = mat4Identity();
  // Same composition Mesh::Draw uses for the head and the jaw in DrawModel.
  let local: Mat4;
  if (index === 0) {
    const o = spec.head.offset;
    local = mat4Multiply(mat4Multiply(mat4Translate(id, o), head), mat4Translate(id, [-o[0], -o[1], -o[2]]));
  } else {
    const o = spec.jaw.offset;
    // jaw_mesh->GetRenderScaling(): 1 / the head's width once a draw has loaded it.
    const size = src.drawn ? skullHeadSize(spec, src.meshes) : null;
    const rs = size !== null ? f32(1 / size[0]) : 1;
    const pivot: Vec3 = [0, f32(f32(3.3) * rs), f32(f32(0.4) * rs)];
    local = mat4Multiply(head, mat4Translate(id, o));
    local = mat4Multiply(local, mat4Translate(id, pivot));
    local = mat4Multiply(local, motion[0]); // the jaw servo's (SKULL_JAW)
    local = mat4Multiply(local, mat4Translate(id, [-pivot[0], -pivot[1], -pivot[2]]));
    local = mat4Multiply(local, mat4Translate(id, [-o[0], -o[1], -o[2]]));
  }
  // DisplayModelOnWindow scales and shifts the skull meshes inside the model box.
  const place = mat4Translate(mat4Scale(id, [f32(0.7), f32(0.7), f32(0.7)]), [0, f32(-0.7), is3d ? 0 : 0.5]);
  return mat4Multiply(mat4Multiply(place, local), mat4Inverse(place));
}

// Where part has moved on this frame, in world space; null when the model
// has no such part or it cannot move (a servo setup the model draws its red
// cross for, a singular matrix).
// port of src-core/models/DMX/DmxModel.cpp:112 DmxModel::GetPartMotion
export function dmxPartMotion(src: PartSource, part: string, is3d: boolean): Mat4 | null {
  const spec = src.spec;
  const index = dmxMotionParts(spec).indexOf(part);
  if (index < 0) return null;
  let local: Mat4 | null = null;
  let loc: BoxedLocation = spec.loc;
  if (spec.kind === 'servo') local = servoLocal(spec, src.servos, src.nodes, index);
  else if (spec.kind === 'servo3d') {
    local = servo3dLocal(src, spec, index);
    loc = { ...spec.loc, scale: servo3dPlacedScale(spec, src.drawn, src.meshes) };
  } else if (spec.kind === 'skull') local = skullLocal(src, spec, index, is3d);
  if (local === null) return null;
  const world = boxedMatrix(loc, is3d, 0);
  if (Math.abs(mat4Determinant(world)) < SINGULAR) return null;
  const motion = mat4Multiply(mat4Multiply(world, local), mat4Inverse(world));
  return motion.every(Number.isFinite) ? motion : null;
}
