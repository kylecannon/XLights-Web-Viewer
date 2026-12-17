// What xLights' house preview draws for a DMX model on one frame, as world-space
// geometry: coloured triangles, coloured lines (the red cross of
// DmxModel::DrawInvalid) and textured quads (a servo's images), each in the
// program xLights draws it in, solid or transparent.
//
// The house preview (ModelPreview::Render with frame data, src-ui-wx/layout/
// ModelPreview.cpp:1302) sets every node from the frame and calls
// DisplayModelOnWindow(preview, ctx, solid, transparent, is_3d): no override
// colour, allowSelected false. That is the call ported here. Each model's draw
// pushes matrices on xLights' graphics context; the Pen below keeps the same
// stack and applies it to each vertex as it is added, which is the matrix in
// force when xLights' draw step runs. ctx->Rotate takes degrees and turns them
// with 3.14159f (xlMetalGraphicsContext.mm:1900), so that is used here.
//
// A 2D layout's geometry goes to z = 0, as show.ts puts every light there:
// xLights draws 2D through an orthographic projection that drops z.
//
// Browser-safe: no node: imports.

import type { Mat4, Vec3 } from '../math.ts';
import { mat4Identity, mat4Multiply, mat4Rotate, mat4Scale, mat4Translate } from '../math.ts';
import type { BoxedLocation } from '../geometry/boxed.ts';
import { getChannelValue, isShutterOpen, presetsValid, withTransparency } from './abilities.ts';
import type { Rgba } from './abilities.ts';
import type { DmxFloodSpec, DmxGeneralSpec, DmxServoSpec, DmxSpec } from './model.ts';
import { dmxImageBaseMatrix } from './servo.ts';
import type { Servo } from './servo.ts';

const f32 = Math.fround;

export const DMX_TRIANGLES = 0;
export const DMX_LINES = 1;
export const DMX_TEXTURE = 2;

// One draw call: vertices [first, first + count) of the geometry's arrays.
// A texture call is 6 vertices (two triangles) carrying uv, drawn with the
// image's texels times (bright / 100, bright / 100, bright / 100, alpha / 255)
// (xlMetalGraphicsContext.mm:1669 drawTexture).
export interface DmxCall {
  kind: number; // DMX_TRIANGLES, DMX_LINES or DMX_TEXTURE
  first: number;
  count: number;
  image: string; // DMX_TEXTURE: the Image attribute as written
  bright: number; // DMX_TEXTURE: percent, 0..100
  alpha: number; // DMX_TEXTURE: 0..255
}

// One model's calls, in each program's order. model is the model's index in
// the show's drawn models (Show.models), which the renderer draws it in the
// preview's model order by (src/core/draw-order.ts).
export interface DmxModelDraw {
  name: string;
  model: number;
  solid: DmxCall[];
  transparent: DmxCall[];
}

// Every DMX model's geometry for one frame. The arrays grow and are reused.
export class DmxGeometry {
  pos = new Float32Array(3 * 256); // xyz per vertex, world space
  col = new Uint8Array(4 * 256); // rgba per vertex (textures: unused)
  uv = new Float32Array(2 * 256); // per vertex (textures only)
  count = 0;
  models: DmxModelDraw[] = [];

  reset(): void {
    this.count = 0;
    this.models = [];
  }

  vertex(p: Vec3, c: Rgba, u = 0, v = 0): void {
    if (this.count * 3 + 3 > this.pos.length) {
      const grow = this.pos.length / 3;
      const pos = new Float32Array((grow * 2) * 3);
      pos.set(this.pos);
      const col = new Uint8Array(grow * 2 * 4);
      col.set(this.col);
      const uv = new Float32Array(grow * 2 * 2);
      uv.set(this.uv);
      this.pos = pos;
      this.col = col;
      this.uv = uv;
    }
    const i = this.count++;
    this.pos[i * 3] = p[0];
    this.pos[i * 3 + 1] = p[1];
    this.pos[i * 3 + 2] = p[2];
    this.col[i * 4] = c[0];
    this.col[i * 4 + 1] = c[1];
    this.col[i * 4 + 2] = c[2];
    this.col[i * 4 + 3] = c[3];
    this.uv[i * 2] = u;
    this.uv[i * 2 + 1] = v;
  }
}

const RED: Rgba = [255, 0, 0, 255];
const WHITE: Rgba = [255, 255, 255, 255];

// The graphics context's matrix stack, writing vertices into a DmxGeometry.
class Pen {
  private m: Mat4 = mat4Identity();
  private readonly stack: Mat4[] = [];
  private calls: DmxCall[] = [];
  private call: DmxCall | null = null;

  private readonly g: DmxGeometry;
  private readonly flat: boolean;

  constructor(g: DmxGeometry, flat: boolean) {
    this.g = g;
    this.flat = flat;
  }

  push(): void {
    this.stack.push(this.m);
  }
  pop(): void {
    this.m = this.stack.pop() ?? mat4Identity();
  }
  translate(x: number, y: number, z: number): void {
    this.m = mat4Translate(this.m, [x, y, z]);
  }
  // xlMetalGraphicsContext::Rotate: angle * 3.14159f / 180.0f, in float.
  rotate(deg: number, axis: Vec3): void {
    this.m = mat4Rotate(this.m, f32(f32(f32(deg) * f32(3.14159)) / 180), axis);
  }
  scale(x: number, y: number, z: number): void {
    this.m = mat4Scale(this.m, [x, y, z]);
  }
  apply(m: Mat4): void {
    this.m = mat4Multiply(this.m, m);
  }

  // Starts a call in a program's list.
  begin(list: DmxCall[], kind: number): void {
    this.calls = list;
    this.call = { kind, first: this.g.count, count: 0, image: '', bright: 0, alpha: 0 };
  }
  end(): DmxCall | null {
    const c = this.call;
    this.call = null;
    if (c && c.count > 0) {
      this.calls.push(c);
      return c;
    }
    return null;
  }
  vertex(x: number, y: number, z: number, c: Rgba, u = 0, v = 0): void {
    const m = this.m;
    const fx = f32(x);
    const fy = f32(y);
    const fz = f32(z);
    const wx = m[0] * fx + m[4] * fy + m[8] * fz + m[12];
    const wy = m[1] * fx + m[5] * fy + m[9] * fz + m[13];
    const wz = this.flat ? 0 : m[2] * fx + m[6] * fy + m[10] * fz + m[14];
    this.g.vertex([wx, wy, wz], c, u, v);
    if (this.call) this.call.count++;
  }

  // port of src-core/graphics/xlGraphicsAccumulators.cpp:66 xlVertexColorAccumulator::AddRectAsTriangles
  rectAsTriangles(x1: number, y1: number, x2: number, y2: number, z: number, c: Rgba): void {
    this.vertex(x1, y1, z, c);
    this.vertex(x1, y2, z, c);
    this.vertex(x2, y2, z, c);
    this.vertex(x2, y2, z, c);
    this.vertex(x2, y1, z, c);
    this.vertex(x1, y1, z, c);
  }

  // port of src-core/graphics/xlGraphicsAccumulators.cpp:179 xlVertexColorAccumulator::AddCircleAsTriangles
  // (numSegments -1: the radius, at least 16). The rim is stepped in float.
  circleAsTriangles(cx: number, cy: number, cz: number, radius: number, centre: Rgba, edge: Rgba, depthRatio: number): void {
    let segments = Math.trunc(radius);
    if (segments < 16) segments = 16;
    const theta = f32((2 * 3.1415926) / segments);
    const tangential = f32(Math.tan(theta));
    const radial = f32(Math.cos(theta));
    let x = f32(radius);
    let y = 0;
    const z = f32(depthRatio * radius);
    for (let i = 0; i < segments; i++) {
      this.vertex(f32(x + cx), f32(y + cy), f32(cz + z), edge);
      const tx = -y;
      const ty = x;
      x = f32(x + f32(tx * tangential));
      y = f32(y + f32(ty * tangential));
      x = f32(x * radial);
      y = f32(y * radial);
      this.vertex(f32(x + cx), f32(y + cy), f32(cz + z), edge);
      this.vertex(cx, cy, cz, centre);
    }
  }

  // port of src-core/graphics/metal/xlMetalGraphicsContext.mm:1669 drawTexture
  // (x, y, x2, y2) = (-0.5, 0.5, 0.5, -0.5), texture (0, 0)-(1, 1): the image's
  // first row at the top.
  texture(list: DmxCall[], image: string, bright: number, alpha: number): void {
    this.begin(list, DMX_TEXTURE);
    const [x, y, x2, y2] = [-0.5, 0.5, 0.5, -0.5];
    this.vertex(x, y, 0, WHITE, 0, 0);
    this.vertex(x2, y, 0, WHITE, 1, 0);
    this.vertex(x2, y2, 0, WHITE, 1, 1);
    this.vertex(x, y, 0, WHITE, 0, 0);
    this.vertex(x, y2, 0, WHITE, 0, 1);
    this.vertex(x2, y2, 0, WHITE, 1, 1);
    const c = this.end();
    if (c) {
      c.image = image;
      c.bright = bright;
      c.alpha = alpha;
    }
  }
}

// port of src-core/models/BoxedScreenLocation.cpp:126 BoxedScreenLocation::ApplyModelViewMatrices
// (no preview motion: a MotionParent is warned about and ignored; no 2D perspective).
function applyModelView(pen: Pen, loc: BoxedLocation, is3d: boolean): void {
  pen.translate(loc.worldPos[0], loc.worldPos[1], is3d ? loc.worldPos[2] : 0);
  pen.rotate(loc.rotate[2], [0, 0, 1]);
  pen.rotate(loc.rotate[1], [0, 1, 0]);
  pen.rotate(loc.rotate[0], [1, 0, 0]);
  pen.scale(loc.scale[0], loc.scale[1], loc.scale[2]);
}

// port of src-core/models/DMX/DmxModel.cpp:222 DmxModel::DrawInvalid
// A red square with its diagonals, as lines.
function drawInvalid(pen: Pen, list: DmxCall[], loc: BoxedLocation | null, is3d: boolean, applyTransform: boolean): void {
  if (applyTransform && loc) {
    pen.push();
    if (!is3d) {
      // not 3d, flatten to the 0.5 plane
      pen.translate(0, 0, 0.5);
      pen.scale(1, 1, 0.001); // ScaleViewMatrix: multiplied in the same place for every vertex after it
    }
    applyModelView(pen, loc, is3d);
  }
  pen.begin(list, DMX_LINES);
  const v: [number, number][] = [
    [-0.5, -0.5], [-0.5, 0.5], [-0.5, 0.5], [0.5, 0.5], [0.5, 0.5], [0.5, -0.5],
    [0.5, -0.5], [-0.5, -0.5], [-0.5, -0.5], [0.5, 0.5], [-0.5, 0.5], [0.5, -0.5],
  ];
  for (const [x, y] of v) pen.vertex(x, y, 0, RED);
  pen.end();
  if (applyTransform && loc) pen.pop();
}

// What a DMX model draws with beyond its spec: the model's own settings.
export interface DmxDrawModel {
  name: string;
  model: number; // its index in Show.models
  spec: DmxSpec;
  transparency: number;
  blackTransparency: number;
  pixelStyle: number; // Antialias: 2 is the solid circle
  servos: Servo[]; // this show's copies of spec.servos (servo specs only)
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
function servoSetupValid(spec: DmxServoSpec, servos: Servo[], nodeCount: number): boolean {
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
// file was found and decoded. An inactive model draws nothing (DisplayModelOnWindow returns).
export function drawDmxModel(
  g: DmxGeometry,
  m: DmxDrawModel,
  nodes: Uint8Array,
  rgb: Uint8Array,
  is3d: boolean,
  imageReady: (file: string) => boolean,
): DmxModelDraw {
  const spec = m.spec;
  const d: DmxModelDraw = { name: m.name, model: m.model, solid: [], transparent: [] };
  const pen = new Pen(g, !is3d);
  if (spec.kind === 'general') drawGeneral(pen, d, m, spec, nodes, is3d);
  else if (spec.kind === 'servo') drawServo(pen, d, spec, m.servos, nodes, is3d, imageReady);
  else drawFlood(pen, d, m, spec, nodes, rgb, is3d);
  g.models.push(d);
  return d;
}
