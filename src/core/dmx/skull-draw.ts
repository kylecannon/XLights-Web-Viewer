// What xLights' house preview draws for a DmxSkull on one frame: its head
// turned by the pan, tilt and nod servos, its jaw turned with the head and
// about its hinge by the jaw servo, and its two eyes turned with the head
// and by the eye servos, each a mesh in the model's solid program and,
// unless it is a wireframe, in its transparent one (src/core/dmx/
// mesh-draw.ts). The eyes' EyeColor material takes the colour of the RGB
// channels (black when the skull has no colour), with the model's
// transparency. Once the head has loaded every mesh is scaled so the head
// is 1 wide, and the eyes sit at fixed places on it.
//
// A skull whose servos or colour channels are past its channel count draws
// the red cross instead.
//
// Browser-safe: no node: imports.

import { getChannelValue, withTransparency } from './abilities.ts';
import type { DmxSkullSpec } from './model.ts';
import { SKULL_EYE_LR, SKULL_EYE_UD, SKULL_JAW, SKULL_NOD, SKULL_PAN, SKULL_TILT } from './model.ts';
import { applyModelView, drawInvalid } from './pen.ts';
import type { DmxModelDraw, MeshColor, Pen } from './pen.ts';
import { drawDmxMesh, meshLoaded, meshSize } from './mesh-draw.ts';
import type { DmxMeshLookup } from './mesh-draw.ts';
import type { Servo } from './servo.ts';
import type { Mat4, Vec3 } from '../math.ts';
import { mat4Identity, mat4Multiply } from '../math.ts';

const f32 = Math.fround;

// The z the Skull's 2D flattening moves its drawing to: none (its
// Translate(0, -0.7, 0.5) is under the 0.001 z scale, so it stays in the
// matrix).
const SKULL_PLANE = 0;

// port of src-core/models/DMX/DmxSkull.cpp:279 DmxSkull::HasValidServoChannels
// and the colour checks of :511 DrawModel's crash protection.
export function skullValid(spec: DmxSkullSpec, nodeCount: number): boolean {
  if (spec.hasColor && (spec.eyeBrightnessChannel > nodeCount || !spec.color.isValid(nodeCount))) return false;
  return spec.servos.every((s, k) => !spec.has[k] || s.channel <= nodeCount);
}

// port of src-core/models/DMX/DmxSkull.cpp:290 ComputeServoMatrices (active)
// with :253 GetServoPos or :266 GetServoPosConst, as position reads a servo:
// each servo the skull has, turned or moved by its channel plus its orient
// angle, and the head (pan, tilt, nod) and eyes (left-right, up-down) they make.
export function skullServoMatrices(
  spec: DmxSkullSpec,
  servos: readonly Servo[],
  nodes: Uint8Array,
  position: (s: Servo, value: number) => number,
): { motion: Mat4[]; head: Mat4; eyes: Mat4 } {
  const motion: Mat4[] = servos.map((s, k) => {
    let pos = 0;
    if (spec.has[k] && s.channel > 0) {
      pos = position(s, getChannelValue(nodes, s.channel - 1, s.is16Bit));
      if (!s.isRotate()) pos = f32(pos / f32(spec.loc.scale[0]));
    }
    pos = f32(pos + spec.orient[k]);
    return spec.has[k] ? s.motionMatrix(pos, spec.loc.scale) : mat4Identity();
  });
  const head = mat4Multiply(mat4Multiply(motion[SKULL_PAN], motion[SKULL_TILT]), motion[SKULL_NOD]);
  const eyes = mat4Multiply(motion[SKULL_EYE_LR], motion[SKULL_EYE_UD]);
  return { motion, head, eyes };
}

// The size of the skull's head mesh once it has loaded, which scales every
// mesh of the skull (DrawModel's SetRenderScaling(1 / width)); null before.
export function skullHeadSize(spec: DmxSkullSpec, meshes: DmxMeshLookup | null): Vec3 | null {
  return meshLoaded(spec.head, meshes) ? meshSize(spec.head, meshes) : null;
}

// port of src-core/models/DMX/DmxSkull.cpp:358 DisplayModelOnWindow with :511
// DrawModel (active, c == nullptr), :253 GetServoPos and :290
// ComputeServoMatrices. servos are this show's copies of spec.servos, whose
// channel at 0 holds the value before. meshes says which mesh files have
// loaded, and their size.
export function drawSkull(
  pen: Pen,
  d: DmxModelDraw,
  spec: DmxSkullSpec,
  servos: readonly Servo[],
  transparency: number,
  blackTransparency: number,
  nodes: Uint8Array,
  rgb: Uint8Array,
  is3d: boolean,
  meshes: DmxMeshLookup | null,
): void {
  pen.push();
  if (!is3d) pen.scale(1, 1, 0.001); // not 3d, flatten to the 0 plane
  applyModelView(pen, spec.loc, is3d);
  pen.scale(f32(0.7), f32(0.7), f32(0.7));
  pen.translate(0, f32(-0.7), is3d ? 0 : 0.5);
  // crash protection
  if (!skullValid(spec, nodes.length)) {
    drawInvalid(pen, d.solid, null, false, false);
    pen.pop();
    return;
  }

  const eye = spec.hasColor ? spec.color.getColor(nodes, rgb, transparency, blackTransparency) : withTransparency([0, 0, 0], blackTransparency, blackTransparency);

  const { motion, head, eyes } = skullServoMatrices(spec, servos, nodes, (s, v) => s.getPosition(v));

  // Adjust scaling to render size of 1
  let rscale = 1;
  let pivotY = f32(3.3);
  let pivotZ = f32(0.4);
  let eyeL = spec.eyeL;
  let eyeR = spec.eyeR;
  const headSize = skullHeadSize(spec, meshes);
  if (headSize !== null) {
    rscale = f32(1 / headSize[0]);
    const at = (x: number): Vec3 => [f32(x * rscale), f32(f32(4.5) * rscale), f32(f32(3.2) * rscale)];
    eyeL = { ...eyeL, offset: at(-1) };
    eyeR = { ...eyeR, offset: at(1) };
    pivotY = f32(pivotY * rscale);
    pivotZ = f32(pivotZ * rscale);
  }

  const colors: MeshColor[] = [{ material: 'EyeColor', rgba: eye }];
  drawDmxMesh(pen, d, spec.head, meshLoaded(spec.head, meshes), { motion: head, rscale }, SKULL_PLANE);
  drawDmxMesh(pen, d, spec.jaw, meshLoaded(spec.jaw, meshes), { base: head, motion: motion[SKULL_JAW], pivot: [0, pivotY, pivotZ], rscale }, SKULL_PLANE);
  drawDmxMesh(pen, d, eyeL, meshLoaded(eyeL, meshes), { base: head, motion: eyes, rscale }, SKULL_PLANE, false, colors);
  drawDmxMesh(pen, d, eyeR, meshLoaded(eyeR, meshes), { base: head, motion: eyes, rscale }, SKULL_PLANE, false, colors);
  pen.pop();
}
