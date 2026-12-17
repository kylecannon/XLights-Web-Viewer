// What xLights' house preview draws for a DmxMovingHeadAdv on one frame: its
// base, its yoke turned by the pan and its head turned by the pan and tilt,
// each a mesh (Mesh::Draw: in the solid program, then in the transparent one
// unless it is drawn as a wireframe), and a four-sided beam in the
// transparent program after them.
//
// A mesh's file loads on the model's first draw; until it has (or when it
// cannot), the mesh draws nothing, with no red cross. The mesh that controls
// the model's size gives it its render size once loaded, and the beam is
// DmxBeamLength times the largest of that size times the model's scale, so
// a head whose size mesh never loads has no beam.
//
// Browser-safe: no node: imports.

import { isShutterOpen, withTransparency } from './abilities.ts';
import type { Rgba } from './abilities.ts';
import { advMinChannels, movePanTilt, movingHeadBeamColor, movingHeadValid, wrap360 } from './movinghead.ts';
import type { PanTiltState } from './movinghead.ts';
import type { DmxMesh, DmxMovingHeadAdvSpec, PositionZone } from './model.ts';
import { applyModelView, DMX_TRIANGLES, drawInvalid } from './pen.ts';
import type { DmxModelDraw, Pen } from './pen.ts';
import type { Mat4, Vec3 } from '../math.ts';
import { mat4Identity, mat4Multiply, mat4Rotate, mat4Scale, mat4Translate, transformPoint } from '../math.ts';
import { boxedMatrix } from '../geometry/boxed.ts';

const f32 = Math.fround;

// UtilFunctions.h:88 PI, as ToRadians uses it (in double).
const PI = 3.141592653589793238463;
const toRadians = (deg: number): number => (deg * PI) / 180.0;
// glm::radians on a float
const GLM_RADIANS = f32(0.01745329251994329576923690768489);
const glmRadians = (deg: number): number => f32(f32(deg) * GLM_RADIANS);

// A mesh file's extent once loaded (xlMesh's bounds of its v records), or
// null while it is not (not yet fetched, missing, or not an OBJ).
export interface DmxMeshBounds {
  min: Vec3;
  max: Vec3;
}
export type DmxMeshLookup = (file: string) => DmxMeshBounds | null;

type P3 = [number, number, number];

// port of src-core/models/DMX/DmxMovingHeadAdv.cpp:47 dmxPoint3: the point
// as a row vector times the tilt then the pan rotation, which turns it by
// -tilt about z, then by -pan about y, in float.
function dmxPoint3(x: number, y: number, z: number, pan: number, tilt: number): P3 {
  const ct = f32(Math.cos(glmRadians(tilt)));
  const st = f32(Math.sin(glmRadians(tilt)));
  const cp = f32(Math.cos(glmRadians(pan)));
  const sp = f32(Math.sin(glmRadians(pan)));
  // position * rotationMatrixTilt
  const tx = f32(f32(x * ct) + f32(y * st));
  const ty = f32(f32(-x * st) + f32(y * ct));
  const tz = f32(z);
  // * rotationMatrixPan
  return [f32(f32(tx * cp) - f32(tz * sp)), ty, f32(f32(tx * sp) + f32(tz * cp))];
}

// port of src-core/models/DMX/Mesh.cpp:136 the matrix Mesh::Draw applies (no
// pivot, no rotation link): offset, then z, y and x rotation, then scale.
function meshMatrix(mesh: DmxMesh, xrot: number, yrot: number): Mat4 {
  let m = mat4Translate(mat4Identity(), mesh.offset);
  m = mat4Rotate(m, glmRadians(f32(mesh.rotate[2])), [0, 0, 1]);
  m = mat4Rotate(m, glmRadians(f32(mesh.rotate[1] + yrot)), [0, 1, 0]);
  m = mat4Rotate(m, glmRadians(f32(mesh.rotate[0] + xrot)), [1, 0, 0]);
  return mat4Scale(m, mesh.scale);
}

// port of src-core/models/DMX/Mesh.cpp:125 Mesh::Draw. The brightness goes
// to the int the graphics context takes.
function drawMesh(pen: Pen, d: DmxModelDraw, mesh: DmxMesh, loaded: boolean, xrot: number, yrot: number): void {
  if (!loaded) return;
  const m = meshMatrix(mesh, xrot, yrot);
  const bright = Number.isFinite(mesh.brightness) ? Math.trunc(mesh.brightness) : 0;
  pen.mesh(d.solid, mesh.file, bright, mesh.meshOnly, m);
  if (!mesh.meshOnly) pen.mesh(d.transparent, mesh.file, bright, false, m);
}

// The model's render size (ModelScreenLocation RenderWi, RenderHt,
// RenderDp): the size of the loaded mesh that controls it, times that
// mesh's own scale (Mesh::Draw's AdjustRenderSize), else 0.
export function advRenderSize(spec: DmxMovingHeadAdvSpec, meshes: DmxMeshLookup | null): Vec3 {
  let size: Vec3 = [0, 0, 0];
  for (const mesh of [spec.base, spec.yoke, spec.head]) {
    if (!mesh.controlsSize || mesh.file === '') continue;
    const b = meshes?.(mesh.file) ?? null;
    if (b === null) continue;
    size = [
      f32(f32(f32(b.max[0]) - f32(b.min[0])) * f32(mesh.scale[0])),
      f32(f32(f32(b.max[1]) - f32(b.min[1])) * f32(mesh.scale[1])),
      f32(f32(f32(b.max[2]) - f32(b.min[2])) * f32(mesh.scale[2])),
    ];
  }
  return size;
}

// The box xLights selects the head by once its size mesh has drawn, as a
// world-axis-aligned box: Mesh::Draw replaces the model's selection box with
// that mesh's own size (without the mesh's scale) times the model's scale,
// centred on the model, on every draw. The 3D preview turns it with the
// model (HitTest3D, ModelMatrix: translate and rotate); the 2D one only
// moves it there (HitTest, TranslateMatrix). The minimum size
// UpdateBoundingBox gives a box under 4 across is the picker's to add
// (src/web/pick.ts padBox), as it adds it to every box. Null, so the fixed
// -0.5..0.5 box stays, when no size mesh has loaded, when the model draws
// its red cross instead of its meshes, or for a value that is not finite.
// port of src-core/models/DMX/Mesh.cpp:156 (UpdateBoundingBox for the mesh
// that controls the size) and src-core/models/ModelScreenLocation.cpp:825
// ModelScreenLocation::UpdateBoundingBox, read by
// src-core/models/ModelScreenLocation.cpp:811 HitTest3D and
// src-core/models/BoxedScreenLocation.cpp:188 HitTest
export function advHitBox(spec: DmxMovingHeadAdvSpec, meshes: DmxMeshLookup, nodeCount: number, is3d: boolean): { min: Vec3; max: Vec3 } | null {
  if (advMinChannels(spec) > nodeCount || !movingHeadValid(spec, nodeCount)) return null;
  let size: Vec3 | null = null;
  for (const mesh of [spec.base, spec.yoke, spec.head]) {
    if (!mesh.controlsSize || mesh.file === '') continue;
    const b = meshes(mesh.file);
    if (b === null) continue;
    size = [0, 1, 2].map((k) => f32(f32(b.max[k]) - f32(b.min[k]))) as Vec3;
  }
  if (size === null) return null;
  const loc = spec.loc;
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

// Not a port: the world box the head's loaded meshes stay inside at any pan
// and tilt, for the viewer's framing and its Cinematic ground, which would
// otherwise go by the box it is clicked by (advHitBox), which the meshes
// reach far past as the head turns. Each mesh is turned about its offset,
// so it stays within the sphere of its farthest scaled corner around that
// offset; the cube round that sphere goes through the model's matrix. Null
// with no mesh loaded or a value that is not finite.
export function advMeshReach(spec: DmxMovingHeadAdvSpec, meshes: DmxMeshLookup, is3d: boolean): { min: Vec3; max: Vec3 } | null {
  const model = boxedMatrix(spec.loc, is3d, 0);
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const mesh of [spec.base, spec.yoke, spec.head]) {
    if (mesh.file === '') continue;
    const b = meshes(mesh.file);
    if (b === null) continue;
    let r = 0;
    for (let k = 0; k < 3; k++) r += Math.max(Math.abs(b.min[k]), Math.abs(b.max[k])) ** 2 * mesh.scale[k] ** 2;
    r = Math.sqrt(r);
    for (let i = 0; i < 8; i++) {
      const w = transformPoint(model, [0, 1, 2].map((k) => mesh.offset[k] + ((i >> k) & 1 ? r : -r)) as Vec3);
      if (!w.every(Number.isFinite)) return null;
      for (let k = 0; k < 3; k++) {
        min[k] = Math.min(min[k], w[k]);
        max[k] = Math.max(max[k], w[k]);
      }
    }
  }
  return min[0] <= max[0] ? { min, max } : null;
}

// port of src-core/models/DMX/DmxMovingHeadAdv.cpp:597-616: each position
// zone the pan and tilt channels are both in puts its value on its channel
// for the shutter, colour and dimmer reads. The node arrays, with the zones'
// values in place; the same arrays when no zone applies.
function zoned(zones: PositionZone[], spec: DmxMovingHeadAdvSpec, nodes: Uint8Array, rgb: Uint8Array): { nodes: Uint8Array; rgb: Uint8Array } {
  if (zones.length === 0) return { nodes, rgb };
  const n = nodes.length;
  const pc = spec.pan.channelCoarse;
  const tc = spec.tilt.channelCoarse;
  const panVal = pc > 0 && pc <= n ? nodes[pc - 1] : -1;
  const tiltVal = tc > 0 && tc <= n ? nodes[tc - 1] : -1;
  let outNodes = nodes;
  let outRgb = rgb;
  for (const z of zones) {
    if (z.channel < 1 || z.channel > n) continue;
    if (panVal >= z.panMin && panVal <= z.panMax && tiltVal >= z.tiltMin && tiltVal <= z.tiltMax) {
      if (outNodes === nodes) {
        outNodes = nodes.slice();
        outRgb = rgb.slice();
      }
      const i = z.channel - 1;
      outNodes[i] = z.value;
      outRgb.fill(z.value, i * 3, i * 3 + 3);
    }
  }
  return { nodes: outNodes, rgb: outRgb };
}

// port of src-core/models/DMX/DmxMovingHeadAdv.cpp:268 DisplayModelOnWindow
// with :437 DrawModel (active, c == nullptr: the colour is black, so the beam
// takes the black transparency), at frame time ms. meshes says which mesh
// files have loaded, and their size.
export function drawMovingHeadAdv(
  pen: Pen,
  d: DmxModelDraw,
  spec: DmxMovingHeadAdvSpec,
  st: PanTiltState,
  blackTransparency: number,
  nodes: Uint8Array,
  rgb: Uint8Array,
  is3d: boolean,
  ms: number,
  meshes: DmxMeshLookup | null,
): void {
  pen.push();
  if (!is3d) {
    // not 3d, flatten to the 0.5 plane
    pen.translate(0, 0, 0.5);
    pen.scale(1, 1, 0.001);
  }
  applyModelView(pen, spec.loc, is3d);
  // crash protection
  if (advMinChannels(spec) > nodes.length || !movingHeadValid(spec, nodes.length)) {
    drawInvalid(pen, d.solid, null, false, false);
    pen.pop();
    return;
  }

  let pan = 0;
  if (spec.pan.channelCoarse > 0) pan = spec.pan.getPosition(spec.pan.channelValue(nodes));
  pan = f32(pan + spec.pan.orientZero);
  let tilt = 0;
  if (spec.tilt.channelCoarse > 0) tilt = spec.tilt.getPosition(spec.tilt.channelValue(nodes));
  tilt = f32(tilt + spec.tilt.orientZero);
  ({ pan, tilt } = movePanTilt(st, spec, nodes, ms, pan, tilt));
  // The beam flip xLights works out next (:554-561) changes only an angle
  // nothing reads after it.
  let panRaw = pan;

  const loaded = (m: DmxMesh): boolean => m.file !== '' && (meshes?.(m.file) ?? null) !== null;
  drawMesh(pen, d, spec.base, loaded(spec.base), 0, 0);
  drawMesh(pen, d, spec.yoke, loaded(spec.yoke), 0, panRaw);
  drawMesh(pen, d, spec.head, loaded(spec.head), tilt, panRaw);

  const [rw, rh, rd] = advRenderSize(spec, meshes);
  const scw = f32(rw * spec.loc.scale[0]);
  const sch = f32(rh * spec.loc.scale[1]);
  const scd = f32(rd * spec.loc.scale[2]);
  const length = f32(spec.beam.length * Math.max(scw, Math.max(sch, scd)));

  const z = zoned(spec.zones, spec, nodes, rgb);
  const shutterOpen = isShutterOpen(spec.shutter, z.nodes);
  const raw = movingHeadBeamColor(spec, z.nodes, z.rgb);
  const beam = withTransparency([raw[0], raw[1], raw[2]], blackTransparency, blackTransparency);

  panRaw = f32(360 - wrap360(f32(panRaw + spec.beam.orient)));
  pen.begin(d.transparent, DMX_TRIANGLES);
  draw3DBeam(pen, beam, spec.beam.width, length, panRaw, tilt, shutterOpen, spec.beam.yOffset);
  pen.end();
  pen.pop();
}

// port of src-core/models/DMX/DmxMovingHeadAdv.cpp:725 Draw3DBeam: four
// triangles from the head out to a square, the far side first, beamOffset up.
function draw3DBeam(pen: Pen, beam: Rgba, width: number, length: number, pan: number, tilt: number, shutterOpen: boolean, beamOffset: number): void {
  if ((beam[0] === 0 && beam[1] === 0 && beam[2] === 0) || !shutterOpen) return;
  const end: Rgba = [beam[0], beam[1], beam[2], 0];
  const facingRight = pan <= 90 || pan >= 270;
  let angle1 = f32(f32(width) / 2);
  if (angle1 < 0) angle1 = f32(angle1 + 360);
  const x1 = f32(Math.cos(toRadians(angle1)) * length);
  const y1 = f32(Math.sin(toRadians(angle1)) * length);
  const up = (p: P3): P3 => [p[0], f32(p[1] + f32(beamOffset)), p[2]];
  const p1 = up(dmxPoint3(x1, -y1, -y1, pan, tilt));
  const p2 = up(dmxPoint3(x1, -y1, y1, pan, tilt));
  const p3 = up(dmxPoint3(x1, y1, -y1, pan, tilt));
  const p4 = up(dmxPoint3(x1, y1, y1, pan, tilt));
  const p0 = up(dmxPoint3(0, 0, 0, pan, tilt));
  const tri = (a: P3, b: P3): void => {
    pen.vertex(a[0], a[1], a[2], end);
    pen.vertex(b[0], b[1], b[2], end);
    pen.vertex(p0[0], p0[1], p0[2], beam);
  };
  if (!facingRight) tri(p2, p4);
  else tri(p1, p3);
  tri(p1, p2);
  tri(p3, p4);
  if (facingRight) tri(p2, p4);
  else tri(p1, p3);
}
