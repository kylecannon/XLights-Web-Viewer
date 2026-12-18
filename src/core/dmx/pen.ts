// The geometry a DMX model draws on one frame and the pen that writes it:
// coloured triangles, coloured lines (the red cross of DmxModel::DrawInvalid),
// textured quads (a servo's images) and lit meshes (the Moving Head Adv's,
// the Servo 3D's and the Skull's),
// each call in the program xLights draws it in, solid or transparent.
//
// Each model's draw pushes matrices on xLights' graphics context; the Pen
// keeps the same stack and applies it to each vertex as it is added, which is
// the matrix in force when xLights' draw step runs. ctx->Rotate takes degrees
// and turns them with 3.14159f (xlMetalGraphicsContext.mm:1900), so that is
// used here. A 2D layout's geometry keeps the z its matrices give it: xLights
// draws 2D through glm::ortho with a LEQUAL depth test, which does not drop z
// (ModelPreview::RequiresDepthBuffer, src-ui-wx/layout/ModelPreview.h:223), so the shapes that
// move to the 0.5 plane (translate, then z scaled by 0.001) draw in front of
// the lights at z = 0 whatever the draw order.
//
// A mesh call carries no vertices: it names the mesh file and the matrix in
// force (Mesh::Draw's ApplyMatrix on top of the stack), and the renderer
// draws the mesh's own triangles through it (src/web/render/dmxgpu.ts), with
// the view objects' mesh program (src/web/render/meshgpu.ts).
//
// A model that follows a moving part of another (MotionParent) draws with
// that part's motion ahead of its placement (Pen.motion, applyModelView).
//
// Browser-safe: no node: imports.

import type { Mat4, Vec3 } from '../math.ts';
import { mat4Identity, mat4Multiply, mat4Rotate, mat4Scale, mat4Translate } from '../math.ts';
import type { BoxedLocation } from '../geometry/boxed.ts';
import type { Rgba } from './abilities.ts';

const f32 = Math.fround;

export const DMX_TRIANGLES = 0;
export const DMX_LINES = 1;
export const DMX_TEXTURE = 2;
export const DMX_MESH = 3;

// One draw call: vertices [first, first + count) of the geometry's arrays.
// A texture call is 6 vertices (two triangles) carrying uv, drawn with the
// image's texels times (bright / 100, bright / 100, bright / 100, alpha / 255)
// (xlMetalGraphicsContext.mm:1669 drawTexture). A mesh call has no vertices
// (count 0): in the solid program it is drawMeshSolids, or drawMeshWireframe
// when wire is set; in the transparent program drawMeshTransparents.
export interface DmxCall {
  kind: number; // DMX_TRIANGLES, DMX_LINES, DMX_TEXTURE or DMX_MESH
  first: number;
  count: number;
  image: string; // DMX_TEXTURE: the Image attribute as written; DMX_MESH: the ObjFile
  bright: number; // DMX_TEXTURE, DMX_MESH: percent, 0..100
  alpha: number; // DMX_TEXTURE: 0..255
  // DMX_MESH: the mesh's model-to-world matrix; the matrix its normals turn
  // by when that is not the camera's view times it (a 2D layout's
  // drawMeshSolids(..., useViewMatrix false) turns them by the model's
  // alone); and whether it is drawn as a wireframe.
  matrix?: Mat4;
  normal?: Mat4 | null;
  wire?: boolean;
  // DMX_MESH: the materials whose colour the model forces, by name
  // (xlMesh::SetMaterialColor), when there are any.
  colors?: MeshColor[];
}

// A material colour a model forces on its mesh (xlMesh::SetMaterialColor:
// the Skull's eye colour on the eyeball's EyeColor material). In the solid
// pass the material draws this colour even over a texture; its alpha says
// which pass it is drawn in (255: solid).
export interface MeshColor {
  material: string;
  rgba: Rgba;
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
export class Pen {
  private m: Mat4 = mat4Identity();
  private readonly stack: Mat4[] = [];
  private calls: DmxCall[] = [];
  private call: DmxCall | null = null;

  private readonly g: DmxGeometry;
  private readonly flat: boolean;
  // The model's preview motion (ModelScreenLocation::SetPreviewMotion): the
  // world-space move of the part it follows (src/core/motion.ts), which
  // applyModelView applies ahead of the model's own placement; null when
  // it follows none, or its part has not moved.
  readonly motion: Mat4 | null;

  constructor(g: DmxGeometry, flat: boolean, motion: Mat4 | null = null) {
    this.g = g;
    this.flat = flat;
    this.motion = motion;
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
    // z stays what the matrices make it in 2D too: the models that flatten
    // translate to the 0.5 plane and scale z by 0.001, and the 2D preview's
    // depth test then draws them in front of the z = 0 lights.
    const wz = m[2] * fx + m[6] * fy + m[10] * fz + m[14];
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
  // numSegments -1 takes the radius; at least 16 either way. The rim is stepped in float.
  circleAsTriangles(cx: number, cy: number, cz: number, radius: number, centre: Rgba, edge: Rgba, depthRatio: number, numSegments = -1): void {
    let segments = numSegments === -1 ? Math.trunc(f32(radius)) : numSegments;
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

  // A mesh drawn through the matrix in force times local (Mesh::Draw's
  // PushMatrix, ApplyMatrix(m), drawMeshSolids/Wireframe/Transparents). In
  // 2D the matrix keeps its 0.001 z scale, so the mesh's own faces still
  // hide one another, and the plane the model's flattening moves z to (the
  // Adv's 0.5; 0 for a model that moves it nowhere), so the mesh draws in
  // front of z = 0 lights as xLights' depth test puts it. Its normals turn
  // by the model's matrix alone (drawMeshSolids(..., is3d false)), without
  // the 0.001 and without that plane (a translation, which they ignore).
  // colors are the material colours the model forces on it, if any.
  mesh(list: DmxCall[], file: string, bright: number, wire: boolean, local: Mat4, plane: number, colors: MeshColor[] | null = null): void {
    const matrix = mat4Multiply(this.m, local);
    let normal: Mat4 | null = null;
    if (this.flat) {
      const level = plane !== 0 ? mat4Multiply(mat4Translate(mat4Identity(), [0, 0, -plane]), matrix) : matrix;
      normal = mat4Multiply(mat4Scale(mat4Identity(), [1, 1, 1000]), level);
    }
    const call: DmxCall = { kind: DMX_MESH, first: this.g.count, count: 0, image: file, bright, alpha: 255, matrix, normal, wire };
    if (colors !== null && colors.length > 0) call.colors = colors;
    list.push(call);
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
// (the pen's preview motion first; no 2D perspective).
export function applyModelView(pen: Pen, loc: BoxedLocation, is3d: boolean): void {
  if (pen.motion !== null) pen.apply(pen.motion);
  pen.translate(loc.worldPos[0], loc.worldPos[1], is3d ? loc.worldPos[2] : 0);
  pen.rotate(loc.rotate[2], [0, 0, 1]);
  pen.rotate(loc.rotate[1], [0, 1, 0]);
  pen.rotate(loc.rotate[0], [1, 0, 0]);
  pen.scale(loc.scale[0], loc.scale[1], loc.scale[2]);
}

// port of src-core/models/DMX/DmxModel.cpp:222 DmxModel::DrawInvalid
// A red square with its diagonals, as lines.
export function drawInvalid(pen: Pen, list: DmxCall[], loc: BoxedLocation | null, is3d: boolean, applyTransform: boolean): void {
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
