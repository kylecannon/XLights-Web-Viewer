// What xLights' house preview draws for a DMX model on one frame, as world-space
// geometry (src/core/dmx/pen.ts): coloured triangles, coloured lines (the red
// cross of DmxModel::DrawInvalid), textured quads (a servo's images) and lit
// meshes (a Moving Head Adv's, a Servo 3D's and a Skull's), each in the
// program xLights draws it in, solid or transparent.
//
// The house preview (ModelPreview::Render with frame data, src-ui-wx/layout/
// ModelPreview.cpp:1302) sets every node from the frame and calls
// DisplayModelOnWindow(preview, ctx, solid, transparent, is_3d): no override
// colour, allowSelected false, at the frame's time. That is the call ported
// here.
//
// Browser-safe: no node: imports.

import type { Mat4 } from '../math.ts';
import { mat4Identity, mat4Multiply, mat4Translate } from '../math.ts';
import { getChannelValue, isShutterOpen, presetsValid, withTransparency } from './abilities.ts';
import type { Rgba } from './abilities.ts';
import type { DmxFloodSpec, DmxGeneralSpec, DmxServoSpec, DmxSpec } from './model.ts';
import { dmxImageBaseMatrix } from './servo.ts';
import type { Servo } from './servo.ts';
import type { PanTiltState } from './movinghead.ts';
import { drawMovingHead } from './movinghead-draw.ts';
import { drawMovingHeadAdv } from './movinghead-adv-draw.ts';
import type { DmxMeshLookup } from './mesh-draw.ts';
import { drawServo3d } from './servo3d-draw.ts';
import { drawSkull } from './skull-draw.ts';
import { applyModelView, DMX_TRIANGLES, drawInvalid, Pen } from './pen.ts';
import type { DmxCall, DmxGeometry, DmxModelDraw } from './pen.ts';

export { DMX_LINES, DMX_MESH, DMX_TEXTURE, DMX_TRIANGLES, DmxGeometry } from './pen.ts';
export type { DmxMeshBounds, DmxMeshLookup } from './mesh-draw.ts';
export type { DmxCall, DmxModelDraw, MeshColor } from './pen.ts';

const f32 = Math.fround;

const WHITE: Rgba = [255, 255, 255, 255];

// What a DMX model draws with beyond its spec: the model's own settings, and
// what this show keeps of it between frames.
export interface DmxDrawModel {
  name: string;
  model: number; // its index in Show.models
  spec: DmxSpec;
  transparency: number;
  blackTransparency: number;
  pixelStyle: number; // Antialias: 2 is the solid circle
  servos: Servo[]; // this show's copies of spec.servos (Servo, Servo 3D and Skull specs: dmxServos)
  panTilt: PanTiltState | null; // where this show last drew the head (moving heads only)
}

// port of src-core/models/DMX/DmxFloodlight.cpp:57 DmxFloodlight::DisplayModelOnWindow
// with :40 GetColors, :49 DrawModel and src-core/models/DMX/DmxFloodArea.cpp:33 DmxFloodArea::DrawModel.
function drawFlood(pen: Pen, d: DmxModelDraw, m: DmxDrawModel, spec: DmxFloodSpec, nodes: Uint8Array, rgb: Uint8Array, is3d: boolean): void {
  const shutterOpen = isShutterOpen(spec.shutter, nodes);
  if (!spec.color.isValid(nodes.length) || !presetsValid(spec.presets, nodes.length)) {
    drawInvalid(pen, d.solid, spec.loc, is3d, true);
    return;
  }
  const centre = spec.color.getColor(nodes, rgb, m.transparency, m.blackTransparency);
  const edge: Rgba = [centre[0], centre[1], centre[2], m.pixelStyle === 2 ? centre[3] : 0];
  // The beam leaves the bounding box, so its length is a share of the
  // model's smaller side: GetMWidth and GetMHeight are RenderWi/Ht (1) times the scale.
  const minSize = Math.min(spec.loc.scale[0], spec.loc.scale[1]);
  if (!shutterOpen) return;
  const beam = is3d ? f32(spec.beamLength * minSize) : 0;
  pen.push();
  if (!is3d) pen.scale(1, 1, 0); // not 3d, flatten to the 0 plane
  applyModelView(pen, spec.loc, is3d);
  pen.begin(d.transparent, DMX_TRIANGLES);
  if (spec.kind === 'floodlight') {
    pen.circleAsTriangles(0, 0, 0, 0.5, centre, edge, beam);
  } else {
    const z = f32(beam / 2);
    const corners: [number, number][] = [[-0.5, -0.5], [-0.5, 0.5], [0.5, 0.5], [0.5, -0.5], [-0.5, -0.5]];
    for (let k = 0; k < 4; k++) {
      pen.vertex(0, 0, 0, centre);
      pen.vertex(corners[k][0], corners[k][1], z, edge);
      pen.vertex(corners[k + 1][0], corners[k + 1][1], z, edge);
    }
  }
  pen.end();
  pen.pop();
}

// port of src-core/models/DMX/DmxGeneral.cpp:140 DmxGeneral::DisplayModelOnWindow
// with :40 DmxGeneral::DrawModel (c == nullptr: the colour is black, so every
// bar takes the black transparency; the white bar takes none).
function drawGeneral(pen: Pen, d: DmxModelDraw, m: DmxDrawModel, spec: DmxGeneralSpec, nodes: Uint8Array, is3d: boolean): void {
  pen.push();
  if (!is3d) {
    // not 3d, flatten to the 0.5 plane
    pen.translate(0, 0, 0.5);
    pen.scale(1, 1, 0.001);
  }
  applyModelView(pen, spec.loc, is3d);
  const nodeCount = nodes.length;
  if (!spec.color.isValid(nodeCount) || !presetsValid(spec.presets, nodeCount)) {
    drawInvalid(pen, d.solid, null, false, false);
    pen.pop();
    return;
  }
  const trans = m.blackTransparency;
  const ccolor = withTransparency([255, 255, 255], trans, trans);
  const red = withTransparency([255, 0, 0], trans, trans);
  const green = withTransparency([0, 255, 0], trans, trans);
  const blue = withTransparency([0, 0, 255], trans, trans);
  pen.translate(-0.25, 0, 0);
  pen.scale(0.5, 0.5, 1);
  pen.begin(d.solid, DMX_TRIANGLES);
  pen.rectAsTriangles(-0.5, 0.9, -0.45, -0.9, 0, ccolor); // left side
  pen.rectAsTriangles(1.5, 0.9, 1.45, -0.9, 0, ccolor); // right side
  pen.rectAsTriangles(-0.5, 0.9, 1.5, 0.85, 0, ccolor); // top side
  pen.rectAsTriangles(-0.5, -0.9, 1.5, -0.85, 0, ccolor); // bottom side
  const lineSize = f32(1.7 / nodeCount);
  const barSize = f32(lineSize * f32(0.8));
  let lineStart = f32(0.825);
  for (let i = 1; i <= nodeCount; ++i) {
    const val = nodes[i - 1];
    const offsetx = f32(f32(val / 255) * f32(1.8));
    let proxy: Rgba;
    if (i === spec.red) proxy = red;
    else if (i === spec.green) proxy = green;
    else if (i === spec.blue) proxy = blue;
    else if (i === spec.white) proxy = WHITE;
    else proxy = ccolor;
    pen.rectAsTriangles(-0.4, lineStart, f32(f32(-0.4) + offsetx), f32(lineStart - barSize), 0.3, proxy);
    lineStart = f32(lineStart - lineSize);
  }
  pen.end();
  pen.pop();
}

// port of src-core/models/DMX/DmxServo.cpp:271 DmxServo::HasValidServoSetup
export function servoSetupValid(spec: DmxServoSpec, servos: Servo[], nodeCount: number): boolean {
  if (servos.length * (spec.is16Bit ? 2 : 1) > nodeCount) return false;
  return servos.every((s) => s.channel <= nodeCount);
}

// port of src-core/models/DMX/DmxImage.cpp:74 DmxImage::Draw (house preview:
// use_pivot is false, so no pivot marker). exists says whether the image
// file was found and decoded; otherImage, whether the other image of the pair
// was (only_image: with neither, the red cross stands in).
function drawImage(
  pen: Pen,
  list: DmxCall[],
  img: DmxServoSpec['statics'][number],
  motion: Mat4,
  exists: boolean,
  otherExists: boolean,
  transparency: number,
  brightness: number,
  pivot: [number, number] | null,
): void {
  if (exists) {
    let m = dmxImageBaseMatrix(img);
    if (pivot) {
      const id = mat4Identity();
      const toZero = mat4Translate(id, [-pivot[0], -pivot[1], 0]);
      const back = mat4Translate(id, [pivot[0], pivot[1], 0]);
      m = mat4Multiply(mat4Multiply(mat4Multiply(m, back), motion), toZero);
    } else {
      m = mat4Multiply(m, motion);
    }
    // int alpha = (100.0 - transparency) * 255.0 / 100.0; bright clamped to 0..100
    const alpha = Math.trunc(((100 - transparency) * 255) / 100);
    const bright = Math.trunc(Math.min(100, Math.max(0, brightness)));
    pen.push();
    pen.apply(m);
    pen.texture(list, img.file, bright, alpha);
    pen.pop();
  } else if (!otherExists) {
    drawInvalid(pen, list, null, false, false);
  }
}

// port of src-core/models/DMX/DmxServo.cpp:154 DmxServo::DisplayModelOnWindow
// with :320 DmxServo::DrawModel (active: the channels move the images).
function drawServo(
  pen: Pen,
  d: DmxModelDraw,
  spec: DmxServoSpec,
  servos: Servo[],
  nodes: Uint8Array,
  is3d: boolean,
  imageReady: (file: string) => boolean,
): void {
  pen.push();
  if (!is3d) pen.scale(1, 1, 0); // not 3d, flatten to the 0 plane
  applyModelView(pen, spec.loc, is3d);
  if (!servoSetupValid(spec, servos, nodes.length)) {
    drawInvalid(pen, d.transparent, null, false, false);
    pen.pop();
    return;
  }
  const ready = (f: string): boolean => f !== '' && imageReady(f);
  for (let i = 0; i < servos.length; i++) {
    const s = servos[i];
    const stat = spec.statics[i];
    const mot = spec.motions[i];
    // layer the images by small z offsets, or they blend together
    let motion = mat4Translate(mat4Identity(), [0, 0, f32(0.2 * i)]);
    drawImage(pen, d.transparent, stat, motion, ready(stat.file), ready(mot.file), spec.transparency, spec.brightness, null);
    let pos = 0;
    if (s.channel > 0) pos = s.getPosition(getChannelValue(nodes, s.channel - 1, s.is16Bit));
    // FillMotionMatrix replaces the matrix, dropping the static image's z offset.
    motion = s.motionMatrix(pos, spec.loc.scale);
    motion = mat4Translate(motion, [0, 0, f32(f32(0.2 * i) + 0.1)]);
    drawImage(
      pen,
      d.transparent,
      mot,
      motion,
      ready(mot.file),
      ready(stat.file),
      spec.transparency,
      spec.brightness,
      s.isRotate() ? [s.pivotOffsetX, s.pivotOffsetY] : null,
    );
  }
  pen.pop();
}

// Draws one DMX model for one frame into g. nodes holds each node's red and
// rgb each node's r, g, b (abilities.ts). imageReady says whether an image
// file was found and decoded; ms is the frame's time (a moving head's slew
// runs on it); meshes gives the size of each mesh file loaded (a Moving Head
// Adv's, a Servo 3D's or a Skull's; with none, its meshes draw nothing, or
// the red cross a Servo 3D draws for one missing). An inactive model draws nothing
// (DisplayModelOnWindow returns). motion is the model's preview motion when
// it follows a moving part of another model (src/core/motion.ts), null when not.
export function drawDmxModel(
  g: DmxGeometry,
  m: DmxDrawModel,
  nodes: Uint8Array,
  rgb: Uint8Array,
  is3d: boolean,
  imageReady: (file: string) => boolean,
  ms: number,
  meshes: DmxMeshLookup | null = null,
  motion: Mat4 | null = null,
): DmxModelDraw {
  const spec = m.spec;
  const d: DmxModelDraw = { name: m.name, model: m.model, solid: [], transparent: [] };
  const pen = new Pen(g, !is3d, motion);
  if (spec.kind === 'general') drawGeneral(pen, d, m, spec, nodes, is3d);
  else if (spec.kind === 'servo') drawServo(pen, d, spec, m.servos, nodes, is3d, imageReady);
  else if (spec.kind === 'servo3d') drawServo3d(pen, d, spec, m.servos, nodes, is3d, meshes);
  else if (spec.kind === 'skull') drawSkull(pen, d, spec, m.servos, m.transparency, m.blackTransparency, nodes, rgb, is3d, meshes);
  else if (spec.kind === 'movingHead' || spec.kind === 'movingHeadAdv') {
    if (m.panTilt === null) throw new Error(`${m.name}: a moving head drawn without its pan and tilt state`);
    if (spec.kind === 'movingHead') drawMovingHead(pen, d, spec, m.panTilt, m.blackTransparency, nodes, rgb, is3d, ms);
    else drawMovingHeadAdv(pen, d, spec, m.panTilt, m.blackTransparency, nodes, rgb, is3d, ms, meshes);
  } else drawFlood(pen, d, m, spec, nodes, rgb, is3d);
  g.models.push(d);
  return d;
}
