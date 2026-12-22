// The view objects xLights' preview draws besides the house mesh:
// Gridlines, Image, Terrain, Ruler and Controller, as the draw calls each
// queues.
//
// ModelPreview::Render (src-ui-wx/layout/ModelPreview.cpp:1268) calls every
// view object's Draw in name order with two programs, solidViewObjectProgram
// and transparentViewObjectProgram; each Draw adds steps to them, and
// ModelPreview::EndDrawing (:1912) runs in 3D: the solid view-object steps,
// the models' solid steps, the transparent view-object steps, the models'
// transparent steps; in 2D the models' solid steps, the solid view-object
// steps, the models' transparent steps, the transparent view-object steps.
// A SceneObject here is one object's steps, per program, in the order it
// adds them, with every vertex in world space.
//
// All but Controller objects are 3D-only (src-core/models/ViewObject.h:54
// only_3d), and ModelPreview::ShouldDrawViewObject (:1280) skips those in 2D.
// Meshes are built elsewhere (src/web/mesh.ts); a Mesh is listed here with no
// steps so the caller can slot its own in by name. A Controller object is
// drawn in either layout when its Visibility is Always, it is active and its
// controller is in the networks file: in 3D xLights' enclosure mesh (a
// MeshDraw, the caller's to load) with its status LED and label, in 2D its
// flat footprint.
//
// The geometry is checked against xLights' own Draw calls by
// test/xlights-oracle.test.ts (tools/xlights-oracle/dump.cpp records them).

import type { Layout } from './layout.ts';
import { hasController } from './layout.ts';
import type { LabelFont } from './label-text.ts';
import { labelBytes, labelTextWidth, populate } from './label-text.ts';
import type { Mat4, Vec3 } from './math.ts';
import { mat4Identity, mat4Rotate, mat4Scale, mat4Translate, radians, transformPoint } from './math.ts';
import { parseXlColor } from './color.ts';
import { initBoxedLocation, pugiInt, pugiStr, readBoxedLocationAttrs } from './geometry/boxed.ts';
import type { BoxedLocation } from './geometry/boxed.ts';
import { readTwoPointLocation, twoPointEnds } from './geometry/twopoint.ts';
import type { XmlElement } from './xml.ts';

const f32 = Math.fround;

// Lines, two vertices each, coloured per vertex.
export interface LineDraw {
  kind: 'lines';
  positions: Float32Array; // xyz per vertex, world space
  colours: Uint8Array; // rgba per vertex
}

// Triangles of a textured surface, drawn by xLights' texture program: the
// image's colour times brightness / 100, its alpha times alpha / 255.
export interface TextureDraw {
  kind: 'texture';
  positions: Float32Array; // xyz per vertex, world space, three per triangle
  uvs: Float32Array; // uv per vertex; v = 0 is the image's top row
  brightness: number; // percent, as xLights passes it to drawTexture
  alpha: number; // 0..255
  image: string; // the image's path as the layout names it
}

// Triangles, three vertices each, coloured per vertex (drawTriangles).
export interface TriangleDraw {
  kind: 'triangles';
  positions: Float32Array; // xyz per vertex, world space
  colours: Uint8Array; // rgba per vertex
}

// A controller object's enclosure: xLights' resources/meshobjects/controller/
// controller.obj (the caller's to load) through drawMeshSolids at brightness
// 100, its solids only, under this matrix.
export interface MeshDraw {
  kind: 'mesh';
  matrix: Mat4; // the mesh's local space to world
}

// Text through the font atlas, tinted (drawTexture with a colour): the
// atlas's alpha times the colour's, in the colour.
export interface TextDraw {
  kind: 'text';
  positions: Float32Array; // xyz per vertex, world space, three per triangle
  uvs: Float32Array; // uv per vertex into the font's atlas, v = 0 its top row
  colour: [number, number, number, number];
  fontSize: number; // the font whose atlas the uvs index
}

export type ViewDraw = LineDraw | TextureDraw | TriangleDraw | MeshDraw | TextDraw;

export interface SceneObject {
  name: string;
  displayAs: string; // as xLights resolves it: Terrian reads as Terrain
  solid: ViewDraw[];
  transparent: ViewDraw[];
}

// What became of an image the layout names: decoded at its size in pixels;
// 'none' when xLights has no image either (no path, or a file that does not
// decode); 'unknown' when the file is not among the files given, so whether
// xLights finds one cannot be told.
export type ImageState = { kind: 'image'; width: number; height: number } | { kind: 'none' } | { kind: 'unknown' };

export interface SceneOptions {
  image?: (path: string) => ImageState;
  // Whether the controller enclosure mesh loaded (default true); without it
  // a controller object in 3D draws xLights' fallback box.
  controllerMesh?: boolean;
  // The font a controller object's label is drawn in (CONTROLLER_LABEL_FONT);
  // without it the labels are left out, with a note.
  labelFont?: LabelFont;
}

export interface SceneObjects {
  objects: SceneObject[]; // name order
  notes: string[];
}

// Past this many vertices one object is not drawn: a hand-edited spacing of 1
// on a large grid would hold the page up building lines no one can see.
export const MAX_OBJECT_VERTICES = 4_000_000;

// Past this many in all, the grids and terrains that do not fit are not
// drawn. The largest single terrain, 1000 x 1000 points with its picture, is
// 9,984,006 vertices.
export const MAX_SCENE_VERTICES = 10_000_000;

// The images the layout's drawn Image and Terrain objects name, for the
// caller to find and decode before calling sceneObjects.
export function sceneImagePaths(layout: Pick<Layout, 'viewObjects' | 'is3d'>): string[] {
  if (!layout.is3d) return [];
  const out = new Set<string>();
  for (const vo of layout.viewObjects) {
    if (!isActive(vo.element)) continue;
    const path = pugiStr(vo.element, 'Image', '');
    if (path === '') continue;
    if (vo.displayAs === 'Image') out.add(path);
    else if ((vo.displayAs === 'Terrain' || vo.displayAs === 'Terrian') && pugiStr(vo.element, 'HideImage', '0') !== '1') out.add(path);
  }
  return [...out];
}

// How each 3D-only kind is drawn: into the object's lists, returning why it is
// not, or null.
type DrawObject = (el: XmlElement, o: SceneObject, image: (path: string) => ImageState, room: Room) => string | null;
const DRAWN_IN_3D: Readonly<Record<string, DrawObject>> = {
  Gridlines: (el, o, _image, room) => gridlinesObject(el, o, room),
  Image: (el, o, image) => imageObject(el, o, image),
  Terrain: (el, o, image, room) => terrainObject(el, o, image, room),
  Ruler: (el, o) => {
    rulerObject(el, o);
    return null;
  },
};
// Every kind of view object the viewer draws, as SceneObject.displayAs has it.
export const VIEW_OBJECT_KINDS: readonly string[] = ['Mesh', 'Controller', ...Object.keys(DRAWN_IN_3D)];

export function sceneObjects(layout: Pick<Layout, 'viewObjects' | 'is3d' | 'controllerNames'>, options: SceneOptions = {}): SceneObjects {
  const objects: SceneObject[] = [];
  const notes: string[] = [];
  const image = options.image ?? ((): ImageState => ({ kind: 'unknown' }));
  const room = new Room();
  for (const vo of layout.viewObjects) {
    const el = vo.element;
    const o: SceneObject = { name: vo.name, displayAs: vo.displayAs === 'Terrian' ? 'Terrain' : vo.displayAs, solid: [], transparent: [] };
    if (vo.displayAs === 'Controller') {
      // Not 3D-only (ControllerObject.cpp:66): drawn in a 2D layout too.
      if (!controllerShown(layout, el)) continue;
      const why = controllerObject(el, o, layout.is3d, options);
      if (why !== null) notes.push(`The controller object for "${pugiStr(el, 'Controller', '').trim()}" ${why}`);
      objects.push(o);
      continue;
    }
    if (!layout.is3d) continue;
    if (!isActive(el)) continue;
    const why = Object.hasOwn(DRAWN_IN_3D, o.displayAs) ? DRAWN_IN_3D[o.displayAs](el, o, image, room) : null;
    if (why !== null) {
      notes.push(`${o.displayAs} "${vo.name}" ${why}`);
      if (o.solid.length === 0 && o.transparent.length === 0) continue;
    }
    objects.push(o);
  }
  return { objects, notes };
}

// What the grids and terrains drawn so far take of MAX_SCENE_VERTICES.
class Room {
  private used = 0;
  // Takes room for one more object, asked before it is built. Returns why
  // there is none, or null.
  take(vertices: number): string | null {
    const total = this.used + vertices;
    if (total > MAX_SCENE_VERTICES) {
      return `is not drawn: with the grids and terrains before it that would be ${total.toLocaleString('en-US')} vertices, and the viewer draws at most ${MAX_SCENE_VERTICES.toLocaleString('en-US')}.`;
    }
    this.used = total;
    return null;
  }
}

// port of src-core/XmlSerializer/XmlDeserializingObjectFactory.cpp:72 (Active, as_int(1))
function isActive(el: XmlElement): boolean {
  return pugiInt(el, 'Active', 1) !== 0;
}

// Whether xLights' house preview draws a controller object:
// port of src-ui-wx/layout/ModelPreview.cpp:1280 ShouldDrawViewObject (the
// house preview shows Visibility Always only, ControllerObject.cpp:100
// ShouldDraw; an orphan, whose controller the networks do not hold, is
// skipped) and ControllerObject.cpp:131 Draw (nothing for an inactive one).
function controllerShown(layout: Pick<Layout, 'controllerNames'>, el: XmlElement): boolean {
  return pugiStr(el, 'Visibility', '') === 'Always' && hasController(layout, pugiStr(el, 'Controller', '')) && isActive(el);
}

// Whether the layout draws a controller object's enclosure mesh (one shown
// in a 3D layout), for the caller to load it before sceneObjects.
export function controllerMeshWanted(layout: Pick<Layout, 'viewObjects' | 'is3d' | 'controllerNames'>): boolean {
  return layout.is3d && layout.viewObjects.some((vo) => vo.displayAs === 'Controller' && controllerShown(layout, vo.element));
}

// Whether the layout draws a controller object's label, for the caller to
// load CONTROLLER_LABEL_FONT before sceneObjects.
export function controllerLabelWanted(layout: Pick<Layout, 'viewObjects' | 'controllerNames'>): boolean {
  return layout.viewObjects.some((vo) => vo.displayAs === 'Controller' && controllerShown(layout, vo.element) && controllerLabelShown(vo.element));
}

// port of src-core/models/ControllerObject.cpp:337 (a label is drawn when
// ShowLabel is set, XmlDeserializingObjectFactory.cpp:132, and the
// controller's name, as written, is not empty)
function controllerLabelShown(el: XmlElement): boolean {
  return pugiStr(el, 'ShowLabel', '0') === '1' && pugiStr(el, 'Controller', '') !== '';
}

// The font a controller object's label is drawn in
// (ControllerObject.cpp:340 xlFontInfo::FindFont(20)).
export const CONTROLLER_LABEL_FONT = 20;

// port of src-core/models/ControllerObject.cpp:27 (the enclosure's nominal size)
const BOX_WIDTH = 100;
const BOX_HEIGHT = 60;
const BOX_DEPTH = 25;
// port of src-core/models/ControllerObject.cpp:35 (FRONT_SURFACE_Z + FRONT_DECAL_OFFSET)
const FRONT_DECAL_Z = f32(f32(BOX_DEPTH * 0.5 + 1.2) + 0.8);
// port of src-core/models/ControllerObject.h:76 (MIN_LABEL_SIZE, MAX_LABEL_SIZE)
const MIN_LABEL_SIZE = 25;
const MAX_LABEL_SIZE = 400;
// The body's tint, ControllerObject.h:118 _statusColor: the colour of a
// controller whose ping state is not known. xLights' layout tab tints it green
// or red as its controllers answer pings (ControllerListPanel.cpp:686); the
// viewer pings nothing.
const STATUS_COLOUR = [96, 96, 104, 255];
// The degree-to-radian factor xlMetalGraphicsContext::Rotate uses (3.14159f / 180).
const METAL_DEG = f32(3.14159) / 180;

// port of src-core/models/ControllerObject.cpp:44 shade
function shade(c: readonly number[], factor: number): number[] {
  const ch = (v: number): number => {
    let r = f32(v * factor);
    if (r < 0) r = 0;
    if (r > 255) r = 255;
    return Math.trunc(f32(r + 0.5));
  };
  return [ch(c[0]), ch(c[1]), ch(c[2]), 255];
}

// Coloured triangles through a point mapping.
function triangles(points: readonly Vec3[], order: readonly number[], colour: (i: number) => readonly number[]): TriangleDraw {
  const positions = new Float32Array(order.length * 3);
  const colours = new Uint8Array(order.length * 4);
  order.forEach((k, i) => {
    positions.set(points[k], i * 3);
    colours.set(colour(i).slice(0, 4), i * 4);
  });
  return { kind: 'triangles', positions, colours };
}

// port of src-core/models/ControllerObject.cpp:129 ControllerObject::Draw
// with src-core/XmlSerializer/XmlDeserializingObjectFactory.cpp:127
// DeserializeController, as the house preview draws it: never highlighted
// (IsControllerHighlighted is false outside the layout tab), never selected.
// Every draw goes into the solid program. Returns what the caller should note,
// or null.
function controllerObject(el: XmlElement, o: SceneObject, is3d: boolean, options: SceneOptions): string | null {
  const raw = readBoxedLocationAttrs(el);
  const init = initBoxedLocation(raw);
  // TranslatePoint (BoxedScreenLocation.cpp:104): the location after Init,
  // turned by rotate_quat, which holds the angles as read. In 2D draw_3d is
  // false and the perspective tilt is 0, so it adds nothing.
  const tp = translateMatrix({ worldPos: init.worldPos, scale: init.scale, rotate: raw.rotate });
  const translatePoint = (x: number, y: number, z: number, flat: boolean): Vec3 => {
    const p = transformPoint(tp, [f32(x), f32(y), f32(z)]);
    return [p[0], p[1], flat ? 0 : p[2]];
  };
  let why: string | null = null;
  if (!is3d) {
    flatBody(o, translatePoint);
  } else if (options.controllerMesh ?? true) {
    // The mesh, as MeshObject's: the H/V/D centre (the position after
    // Init), the angles after Init through xlMetalGraphicsContext::Rotate,
    // the scale after Init.
    let m = mat4Translate(mat4Identity(), init.worldPos);
    m = mat4Rotate(m, init.rotate[2] * METAL_DEG, [0, 0, 1]);
    m = mat4Rotate(m, init.rotate[1] * METAL_DEG, [0, 1, 0]);
    m = mat4Rotate(m, init.rotate[0] * METAL_DEG, [1, 0, 0]);
    o.solid.push({ kind: 'mesh', matrix: mat4Scale(m, init.scale) });
  } else {
    fallbackBox(o, translatePoint);
    why = 'is drawn as a plain box: the enclosure mesh could not be loaded.';
  }
  statusLed(o, translatePoint, !is3d);
  const label = controllerLabel(el, o, translatePoint, !is3d, options.labelFont);
  return why ?? label;
}

type PointMap = (x: number, y: number, z: number, flat: boolean) => Vec3;

// port of src-core/models/ControllerObject.cpp:204 ControllerObject::DrawFlatBody
// (2D): the footprint flat at z = 0, then its outline.
function flatBody(o: SceneObject, tp: PointMap): void {
  const hw = BOX_WIDTH * 0.5;
  const hh = BOX_HEIGHT * 0.5;
  const c: Vec3[] = [tp(-hw, -hh, 0, true), tp(hw, -hh, 0, true), tp(hw, hh, 0, true), tp(-hw, hh, 0, true)];
  const body = shade(STATUS_COLOUR, 0.9);
  o.solid.push(triangles(c, [0, 1, 2, 2, 3, 0], () => body));
  const edge = shade(STATUS_COLOUR, 1.6);
  const g = new LineBuilder(mat4Identity());
  for (let i = 0; i < 4; i++) {
    const a = c[i];
    const b = c[(i + 1) % 4];
    g.add(a[0], a[1], a[2], edge);
    g.add(b[0], b[1], b[2], edge);
  }
  o.solid.push(g.build());
}

// port of src-core/models/ControllerObject.cpp:254 ControllerObject::DrawFallbackBox
function fallbackBox(o: SceneObject, tp: PointMap): void {
  const hw = BOX_WIDTH * 0.5;
  const hh = BOX_HEIGHT * 0.5;
  const hd = BOX_DEPTH * 0.5;
  const cx = [-hw, hw, hw, -hw, -hw, hw, hw, -hw];
  const cy = [-hh, -hh, hh, hh, -hh, -hh, hh, hh];
  const cz = [hd, hd, hd, hd, -hd, -hd, -hd, -hd];
  const corners = cx.map((x, i) => tp(x, cy[i], cz[i], false));
  const faces: [number, number, number, number, number][] = [
    [0, 1, 2, 3, 1.0], // front
    [5, 4, 7, 6, 0.55], // back
    [4, 0, 3, 7, 0.75], // left
    [1, 5, 6, 2, 0.75], // right
    [3, 2, 6, 7, 0.9], // top
    [4, 5, 1, 0, 0.45], // bottom
  ];
  const order: number[] = [];
  const colours: number[][] = [];
  for (const [a, b, c, d, s] of faces) {
    order.push(a, b, c, c, d, a);
    const fc = shade(STATUS_COLOUR, f32(s));
    for (let k = 0; k < 6; k++) colours.push(fc);
  }
  o.solid.push(triangles(corners, order, (i) => colours[i]));
}

// port of src-core/models/ControllerObject.cpp:300 ControllerObject::DrawStatusLed
function statusLed(o: SceneObject, tp: PointMap, flat: boolean): void {
  const cx0 = BOX_WIDTH * 0.5 - 12;
  const cy0 = BOX_HEIGHT * 0.5 - 8;
  const r = 3.5;
  const z = flat ? 0 : FRONT_DECAL_Z;
  const p: Vec3[] = [tp(cx0 - r, cy0 - r, z, flat), tp(cx0 + r, cy0 - r, z, flat), tp(cx0 + r, cy0 + r, z, flat), tp(cx0 - r, cy0 + r, z, flat)];
  o.solid.push(triangles(p, [0, 1, 2, 2, 3, 0], () => STATUS_COLOUR));
}

// port of src-core/models/ControllerObject.cpp:335 ControllerObject::DrawLabel:
// the controller's name on the front face, white, fitted to the face and then
// sized by LabelSize. Returns what the caller should note, or null.
function controllerLabel(el: XmlElement, o: SceneObject, tp: PointMap, flat: boolean, font: LabelFont | undefined): string | null {
  if (!controllerLabelShown(el)) return null;
  const name = pugiStr(el, 'Controller', '');
  if (font === undefined) return 'is drawn without its label: the font could not be loaded.';
  const bytes = labelBytes(name);
  if (bytes.length * 6 > MAX_OBJECT_VERTICES) return `is drawn without its label: its name is ${bytes.length.toLocaleString('en-US')} characters long.`;
  // LabelSize as int, clamped (ControllerObject.h:78 SetLabelSize).
  const labelSize = Math.min(MAX_LABEL_SIZE, Math.max(MIN_LABEL_SIZE, pugiInt(el, 'LabelSize', 100)));
  const size = font.size;
  let charH = f32(BOX_HEIGHT * f32(0.16));
  let factor = f32(size / charH);
  let textW = labelTextWidth(font, bytes, factor);
  const maxW = f32(BOX_WIDTH * f32(0.86));
  if (textW > maxW && textW > 0) charH = f32(charH * f32(maxW / textW));
  charH = f32(charH * f32(labelSize / 100));
  factor = f32(size / charH);
  textW = labelTextWidth(font, bytes, factor);

  // The text-space to world transform from three probe points.
  const faceZ = flat ? 0 : FRONT_DECAL_Z;
  const origin = tp(f32(-textW * 0.5), f32(charH * 0.5), faceZ, flat);
  const base = tp(0, 0, faceZ, flat);
  const ax = tp(1, 0, faceZ, flat);
  const ay = tp(0, 1, faceZ, flat);
  const axisX = [f32(ax[0] - base[0]), f32(ax[1] - base[1]), f32(ax[2] - base[2])];
  const axisY = [f32(ay[0] - base[0]), f32(ay[1] - base[1]), f32(ay[2] - base[2])];

  const glyphs: number[] = [];
  populate(font, 0, charH, bytes, factor, glyphs);
  const n = glyphs.length / 4;
  if (n === 0) return null;
  const positions = new Float32Array(n * 3);
  const uvs = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) {
    const x = glyphs[i * 4];
    const y = glyphs[i * 4 + 1];
    // toWorld's columns: axisX, -axisY, 0, origin.
    for (let k = 0; k < 3; k++) positions[i * 3 + k] = origin[k] + x * axisX[k] - y * axisY[k];
    uvs[i * 2] = glyphs[i * 4 + 2];
    uvs[i * 2 + 1] = glyphs[i * 4 + 3];
  }
  o.solid.push({ kind: 'text', positions, uvs, colour: [255, 255, 255, 255], fontSize: size });
  return null;
}

// xlColor::SetFromString (src-core/utils/Color.cpp:115) with its alpha: 255,
// except "#rrggbbaa", whose alpha is the top byte strtoul reads.
function xlColour(s: string): [number, number, number, number] {
  const c = parseXlColor(s);
  let a = 255;
  if (s.length === 9 && s[0] === '#') {
    const hex = /^[0-9a-fA-F]*/.exec(s.slice(1))?.[0] ?? '';
    a = Math.floor(parseInt(hex === '' ? '0' : hex, 16) / 2 ** 24) & 0xff;
  }
  return [c.r, c.g, c.b, a];
}

// A boxed view object's TranslatePoint (src-core/models/BoxedScreenLocation.cpp:104)
// with draw_3d true: scale, rotate_quat, then the world position. rotate_quat is
// built by ModelScreenLocation::SetRotation (ModelScreenLocation.h:390) as the
// deserializer reads RotateX/Y/Z, before Init, so Init's zeroing of an angle
// outside -180..180 does not reach it.
function translateMatrix(loc: BoxedLocation): Mat4 {
  let m = mat4Translate(mat4Identity(), loc.worldPos);
  m = mat4Rotate(m, radians(loc.rotate[2]), [0, 0, 1]);
  m = mat4Rotate(m, radians(loc.rotate[1]), [0, 1, 0]);
  m = mat4Rotate(m, radians(loc.rotate[0]), [1, 0, 0]);
  return mat4Scale(m, loc.scale);
}

// Gridlines and Image: BoxedScreenLocation::Init (BoxedScreenLocation.cpp:61)
// cleans the position and scale; the rotation stays as read.
function boxedObjectMatrix(el: XmlElement, rotate?: Vec3): Mat4 {
  const raw = readBoxedLocationAttrs(el);
  const init = initBoxedLocation(raw);
  return translateMatrix({ worldPos: init.worldPos, scale: init.scale, rotate: rotate ?? raw.rotate });
}

// Line vertices through a matrix (identity for points already in world space).
class LineBuilder {
  private pos: number[] = [];
  private col: number[] = [];
  private m: Mat4;
  constructor(m: Mat4) {
    this.m = m;
  }
  add(x: number, y: number, z: number, c: readonly number[]): void {
    const p = transformPoint(this.m, [x, y, z]);
    this.pos.push(p[0], p[1], p[2]);
    this.col.push(c[0], c[1], c[2], c[3]);
  }
  setMatrix(m: Mat4): void {
    this.m = m;
  }
  get count(): number {
    return this.pos.length / 3;
  }
  build(): LineDraw {
    return { kind: 'lines', positions: new Float32Array(this.pos), colours: new Uint8Array(this.col) };
  }
}

// port of src-core/models/GridlinesObject.cpp:23 contrastColour
export function contrastColour(inp: readonly number[]): [number, number, number, number] {
  const r = inp[0] / 255;
  const g = inp[1] / 255;
  const b = inp[2] / 255;
  const mn = Math.min(r, Math.min(g, b));
  const mx = Math.max(r, Math.max(g, b));
  const delta = mx - mn;
  let hue = 0;
  let sat = 0;
  let light = (mx + mn) / 2;
  if (delta !== 0) {
    sat = light <= 0.5 ? delta / (mx + mn) : delta / (2 - mx - mn);
    const dr = ((mx - r) / 6 + delta / 2) / delta;
    const dg = ((mx - g) / 6 + delta / 2) / delta;
    const db = ((mx - b) / 6 + delta / 2) / delta;
    if (r === mx) hue = db - dg;
    else if (g === mx) hue = 1 / 3 + dr - db;
    else hue = 2 / 3 + dg - dr;
    if (hue < 0) hue += 1;
    if (hue > 1) hue -= 1;
  }
  hue += 0.5;
  if (hue > 1) hue -= 1;
  if (light > 0.8 || light < 0.2) light = 0.5;
  if (sat === 0) {
    const v = Math.trunc(light * 255);
    return [v, v, v, 255];
  }
  const v2 = light < 0.5 ? light * (1 + sat) : light + sat - sat * light;
  const v1 = 2 * light - v2;
  const hue2rgb = (H: number): number => {
    if (H < 0) H += 1;
    if (H > 1) H -= 1;
    if (6 * H < 1) return v1 + (v2 - v1) * 6 * H;
    if (2 * H < 1) return v2;
    if (3 * H < 2) return v1 + (v2 - v1) * (2 / 3 - H) * 6;
    return v1;
  };
  return [Math.trunc(255 * hue2rgb(hue + 1 / 3) + 0.5), Math.trunc(255 * hue2rgb(hue) + 0.5), Math.trunc(255 * hue2rgb(hue - 1 / 3) + 0.5), 255];
}

// port of src-core/models/GridlinesObject.cpp:80 GridlinesObject::Draw
// with src-core/XmlSerializer/XmlDeserializingObjectFactory.cpp:104 DeserializeGridlines.
// Returns why it is not drawn, or null.
function gridlinesObject(el: XmlElement, o: SceneObject, room: Room): string | null {
  const spacing = pugiInt(el, 'GridLineSpacing', 50);
  const width = pugiInt(el, 'GridWidth', 1000);
  const height = pugiInt(el, 'GridHeight', 1000);
  const gridColor = xlColour(pugiStr(el, 'GridColor', '#008000'));
  const hasAxis = pugiStr(el, 'GridAxis', '0') === '1';
  const pointToFront = pugiStr(el, 'PointToFront', '0') === '1';
  // xLights loops for ever on a spacing of 0 or less.
  if (spacing <= 0) return `is not drawn: its line spacing is ${spacing}.`;
  const halfW = f32(width / 2);
  const halfH = f32(height / 2);
  const vertices = (halfH >= 0 ? Math.floor(halfH / spacing) + 1 : 0) * 4 + (halfW >= 0 ? Math.floor(halfW / spacing) + 1 : 0) * 4;
  if (vertices > MAX_OBJECT_VERTICES) return `is not drawn: at line spacing ${spacing} it would be ${(vertices / 2).toLocaleString('en-US')} lines.`;
  const full = room.take(vertices);
  if (full !== null) return full;
  const xaxis = [128, 0, 0, 255];
  const yaxis = [0, 0, 128, 255];
  const g =new LineBuilder(boxedObjectMatrix(el));
  for (let i = 0; i <= halfH; i = f32(i + spacing)) {
    if (hasAxis && i === 0) {
      g.add(-halfW, 0, 0, xaxis);
      g.add(halfW, 0, 0, xaxis);
    } else {
      g.add(-halfW, i, 0, gridColor);
      g.add(halfW, i, 0, gridColor);
      g.add(-halfW, -i, 0, gridColor);
      g.add(halfW, -i, 0, gridColor);
    }
  }
  for (let i = 0; i <= halfW; i = f32(i + spacing)) {
    if (hasAxis && i === 0) {
      g.add(0, -halfH, 0, yaxis);
      g.add(0, halfH, 0, yaxis);
    } else {
      g.add(i, -halfH, 0, gridColor);
      g.add(i, halfH, 0, gridColor);
      g.add(-i, -halfH, 0, gridColor);
      g.add(-i, halfH, 0, gridColor);
    }
  }
  if (pointToFront) {
    // An arrow in the middle pointing to the front, drawn with the rotation
    // set to (-90, -90, -90) for the while.
    g.setMatrix(boxedObjectMatrix(el, [-90, -90, -90]));
    const arrow = contrastColour(gridColor);
    const s = spacing;
    g.add(0, 0, 0, arrow);
    g.add(2 * s, 0, 0, arrow);
    g.add(2 * s, 0, 0, arrow);
    g.add(1.5 * s, 0, 0.5 * s, arrow);
    g.add(2 * s, 0, 0, arrow);
    g.add(1.5 * s, 0, -0.5 * s, arrow);
  }
  if (g.count > 0) o.solid.push(g.build());
  return null;
}

// port of src-core/models/ImageObject.cpp:55 ImageObject::Draw
// with src-core/XmlSerializer/XmlDeserializingObjectFactory.cpp:117 DeserializeImage.
function imageObject(el: XmlElement, o: SceneObject, image: (path: string) => ImageState): string | null {
  const path = pugiStr(el, 'Image', '');
  const transparency = pugiInt(el, 'Transparency', 0);
  const brightness = pugiInt(el, 'Brightness', 100);
  const state: ImageState = path === '' ? { kind: 'none' } : image(path);
  if (state.kind === 'unknown') return `is not drawn: its picture ${baseName(path)} is not among the show's files.`;
  // Before an image loads, xLights' width and height are 1 (ImageObject.h:58).
  const width = state.kind === 'image' ? state.width : 1;
  const height = state.kind === 'image' ? state.height : 1;
  const m = boxedObjectMatrix(el);
  const corner = (x: number, y: number): Vec3 => transformPoint(m, [f32(x), f32(y), 0]);
  const p1 = corner(-0.5 * width, -0.5 * height);
  const p2 = corner(-0.5 * width, 0.5 * height);
  const p3 = corner(0.5 * width, 0.5 * height);
  const p4 = corner(0.5 * width, -0.5 * height);
  if (state.kind === 'image') {
    const verts: [Vec3, number, number][] = [
      [p1, 0, 1],
      [p4, 1, 1],
      [p2, 0, 0],
      [p2, 0, 0],
      [p4, 1, 1],
      [p3, 1, 0],
    ];
    // float a = (100.0 - transparency) * 255.0 / 100.0; uint8_t alpha = a;
    // (a value outside 0..255, from a transparency outside 0..100, is clamped
    // here; the C++ conversion has no defined result).
    const alpha = Math.min(255, Math.max(0, Math.trunc(f32(((100 - transparency) * 255) / 100))));
    const draw = textureDraw(verts, brightness, alpha, path);
    if (transparency === 0) o.solid.push(draw);
    else o.transparent.push(draw);
    return null;
  }
  // No image: a red box with its diagonals, in the solid program.
  const red = [255, 0, 0, 255];
  const g = new LineBuilder(mat4Identity());
  for (const p of [p1, p2, p2, p3, p3, p4, p4, p1, p1, p3, p2, p4]) g.add(p[0], p[1], p[2], red);
  o.solid.push(g.build());
  return path === '' ? null : `is drawn as a red box: its picture ${baseName(path)} could not be read.`;
}

function textureDraw(verts: [Vec3, number, number][], brightness: number, alpha: number, image: string): TextureDraw {
  const positions = new Float32Array(verts.length * 3);
  const uvs = new Float32Array(verts.length * 2);
  verts.forEach(([p, u, v], i) => {
    positions.set(p, i * 3);
    uvs[i * 2] = u;
    uvs[i * 2 + 1] = v;
  });
  return { kind: 'texture', positions, uvs, brightness, alpha, image };
}

// port of src-core/models/TerrainObject.cpp:74 TerrainObject::Draw
// with src-core/XmlSerializer/XmlDeserializingObjectFactory.cpp:154 DeserializeTerrain
// and :79 DeserializeTerrainScreenLocationAttributes.
//
// Heights: xLights reads PointData (TerrainScreenLocation::SetDataFromString)
// and then Setup() calls TerrainScreenLocation::Init
// (TerrainScreenLocation.cpp:302), which sets every height back to 0, so at
// the pinned commit a loaded terrain is flat. The viewer draws it flat too and
// does not read PointData.
//
// Terrain's screen location replaces BoxedScreenLocation::Init with its own,
// so its position and scale are used as read, without the boxed clean-up.
function terrainObject(el: XmlElement, o: SceneObject, image: (path: string) => ImageState, room: Room): string | null {
  // The drawing spaces the points by the spacing as read (TerrainObject::SetSpacing);
  // the point counts come from clamped copies (DeserializeTerrainScreenLocationAttributes).
  const spacing = pugiInt(el, 'TerrianLineSpacing', 50);
  const countSpacing = Math.max(1, spacing);
  let wide = Math.max(1, Math.trunc(Math.max(0, pugiInt(el, 'TerrianWidth', 1000)) / countSpacing) + 1);
  let deep = Math.max(1, Math.trunc(Math.max(0, pugiInt(el, 'TerrianDepth', 1000)) / countSpacing) + 1);
  if (wide * deep > 1_000_000) {
    wide = 41;
    deep = 21;
  }
  const numPoints = wide * deep;
  const hideGrid = pugiStr(el, 'HideGrid', '0') === '1';
  const path = pugiStr(el, 'Image', '');
  const picture = pugiStr(el, 'HideImage', '0') === '1' || path === '' ? null : image(path);
  const lines = hideGrid ? 0 : 2 * (deep * (wide - 1) + wide * (deep - 1));
  const full = room.take(lines + (picture?.kind === 'image' ? 6 * (wide - 1) * (deep - 1) : 0));
  if (full !== null) return full;
  const m = translateMatrix(readBoxedLocationAttrs(el));
  // Integer arithmetic, then a float, as written.
  const xOffset = Math.trunc(((wide - 1) * spacing) / 2);
  const zOffset = Math.trunc(((deep - 1) * spacing) / 2);
  const pos = new Float64Array(numPoints * 3);
  for (let j = 0; j < deep; ++j) {
    for (let i = 0; i < wide; ++i) {
      const k = j * wide + i;
      const p = transformPoint(m, [f32(i * spacing - xOffset), 0, f32(j * spacing - zOffset)]);
      pos.set(p, k * 3);
    }
  }
  const at = (k: number): Vec3 => [pos[k * 3], pos[k * 3 + 1], pos[k * 3 + 2]];

  const gridColor = xlColour(pugiStr(el, 'gridColor', '#008000'));
  const transparency = pugiInt(el, 'Transparency', 0);
  const brightness = pugiInt(el, 'Brightness', 100);

  if (!hideGrid) {
    const g = new LineBuilder(mat4Identity());
    const addAt = (k: number): void => {
      const p = at(k);
      g.add(p[0], p[1], p[2], gridColor);
    };
    for (let j = 0; j < deep; ++j) {
      for (let i = 0; i < wide - 1; ++i) {
        addAt(j * wide + i);
        addAt(j * wide + i + 1);
      }
    }
    for (let i = 0; i < wide; ++i) {
      for (let j = 0; j < deep - 1; ++j) {
        addAt(j * wide + i);
        addAt(j * wide + i + wide);
      }
    }
    if (g.count > 0) o.solid.push(g.build());
  }

  let why: string | null = null;
  if (picture !== null) {
    if (picture.kind === 'image') {
      const dx = f32(1 / (wide - 1));
      const dy = f32(1 / (deep - 1));
      const verts: [Vec3, number, number][] = [];
      for (let j = 0; j < deep - 1; ++j) {
        for (let i = 0; i < wide - 1; ++i) {
          const k = j * wide + i;
          const tx1 = f32(i * dx);
          const tx2 = f32((i + 1) * dx);
          const ty1 = f32(j * dy);
          const ty2 = f32((j + 1) * dy);
          verts.push([at(k), tx1, ty1], [at(k + 1), tx2, ty1], [at(k + wide), tx1, ty2]);
          verts.push([at(k + wide), tx1, ty2], [at(k + 1), tx2, ty1], [at(k + wide + 1), tx2, ty2]);
        }
      }
      if (verts.length > 0) {
        if (transparency === 0) {
          o.solid.push(textureDraw(verts, brightness, 255, path));
        } else {
          // int alpha = (100.0 - transparency) * 255.0 / 100.0; passed on as uint8_t
          const alpha = Math.min(255, Math.max(0, Math.trunc(((100 - transparency) * 255) / 100)));
          o.transparent.push(textureDraw(verts, brightness, alpha, path));
        }
      }
    } else if (picture.kind === 'unknown') {
      why = `is drawn without its picture: ${baseName(path)} is not among the show's files.`;
    } else {
      why = `is drawn without its picture: ${baseName(path)} could not be read.`;
    }
  }
  return why;
}

// port of src-core/models/RulerObject.cpp:44 RulerObject::Draw
// with src-core/XmlSerializer/XmlDeserializingObjectFactory.cpp:171 DeserializeRuler:
// one magenta line between its two points, in the transparent program.
function rulerObject(el: XmlElement, o: SceneObject): void {
  const { origin, point2 } = twoPointEnds(readTwoPointLocation(el));
  const g = new LineBuilder(mat4Identity());
  const magenta = [255, 0, 255, 255];
  g.add(origin[0], origin[1], origin[2], magenta);
  g.add(point2[0], point2[1], point2[2], magenta);
  o.transparent.push(g.build());
}

function baseName(p: string): string {
  const parts = p.split(/[\\/]/);
  return parts[parts.length - 1];
}

// A Mesh's place in the programs: its draws, the caller's mesh number `mesh`.
export interface MeshSlot {
  kind: 'mesh';
  mesh: number;
}

// The two view-object programs as the caller draws them: every object's
// draws in name order (sceneObjects' order, as ModelPreview::Render calls
// each Draw), each Mesh slotted in where its name falls, in both programs
// (MeshObject::Draw adds its solids to one and its translucent submeshes to
// the other).
export interface ProgramSteps<S> {
  solid: (S | MeshSlot)[];
  transparent: (S | MeshSlot)[];
  others: number; // objects other than meshes with at least one draw
}

// meshIndex gives the caller's number for a mesh it built, or -1 for one it
// did not (that mesh is left out): a Mesh object's, or the one a MeshDraw
// asks for, by the object's name (a controller object's enclosure, which the
// caller builds at the draw's matrix). step turns any other draw into the
// caller's step, or null to leave the draw out.
export function programSteps<S>(
  objects: readonly SceneObject[],
  meshIndex: (name: string) => number,
  step: (d: Exclude<ViewDraw, MeshDraw>) => S | null,
): ProgramSteps<S> {
  const out: ProgramSteps<S> = { solid: [], transparent: [], others: 0 };
  for (const o of objects) {
    if (o.displayAs === 'Mesh') {
      const mesh = meshIndex(o.name);
      if (mesh >= 0) {
        out.solid.push({ kind: 'mesh', mesh });
        out.transparent.push({ kind: 'mesh', mesh });
      }
      continue;
    }
    if (o.solid.length + o.transparent.length > 0) out.others++;
    const add = (list: (S | MeshSlot)[], d: ViewDraw): void => {
      if (d.kind === 'mesh') {
        const mesh = meshIndex(o.name);
        if (mesh >= 0) list.push({ kind: 'mesh', mesh });
        return;
      }
      const s = step(d);
      if (s !== null) list.push(s);
    };
    for (const d of o.solid) add(out.solid, d);
    for (const d of o.transparent) add(out.transparent, d);
  }
  return out;
}

// The controller objects' enclosures a scene draws: each object's name and
// the matrix its mesh is drawn at, for the caller to build the meshes
// programSteps slots in.
export function sceneMeshDraws(objects: readonly SceneObject[]): { name: string; matrix: Mat4 }[] {
  const out: { name: string; matrix: Mat4 }[] = [];
  for (const o of objects) for (const d of o.solid) if (d.kind === 'mesh') out.push({ name: o.name, matrix: d.matrix });
  return out;
}

// The textured surfaces (Image and Terrain pictures) of a scene, in draw order.
export function surfaceDraws(objects: readonly SceneObject[]): TextureDraw[] {
  const out: TextureDraw[] = [];
  for (const o of objects) for (const d of [...o.solid, ...o.transparent]) if (d.kind === 'texture') out.push(d);
  return out;
}
