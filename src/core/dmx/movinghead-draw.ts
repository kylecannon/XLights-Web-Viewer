// What xLights' house preview draws for a DmxMovingHead on one frame: per
// DmxStyle a head seen from above (Top) or the side (Side) with its beam, the
// channel bars (Bars), both (TopBars, SideBars), or a small head in 3D with
// a four-sided beam (3D). Coloured triangles only: the body and bars in the
// solid program, the beam in the transparent one.
//
// The angles follow the pan and tilt motors from frame to frame, slew limited
// (src/core/dmx/movinghead.ts movePanTilt), at the frame's time.
//
// Browser-safe: no node: imports.

import { isShutterOpen, withTransparency } from './abilities.ts';
import type { Rgba } from './abilities.ts';
import { movePanTilt, movingHeadBeamColor, movingHeadValid } from './movinghead.ts';
import type { PanTiltState } from './movinghead.ts';
import { MH_3D, MH_BARS, MH_SIDE, MH_SIDE_BARS, MH_TOP, MH_TOP_BARS } from './model.ts';
import type { DmxMovingHeadSpec } from './model.ts';
import { applyModelView, DMX_TRIANGLES, drawInvalid } from './pen.ts';
import type { DmxModelDraw, Pen } from './pen.ts';

const f32 = Math.fround;

// UtilFunctions.h:88 PI, as ToRadians uses it (in double).
const PI = 3.141592653589793238463;
const toRadians = (deg: number): number => (deg * PI) / 180.0;
// glm::radians on a float
const GLM_RADIANS = f32(0.01745329251994329576923690768489);

const BLACK: Rgba = [0, 0, 0, 255];

type P2 = [number, number];
type P3 = [number, number, number];

// port of src-core/models/DMX/DmxMovingHead.cpp:71 dmxPoint: (x, y) turned
// by angle degrees, in float.
function dmxPoint(x: number, y: number, angle: number): P2 {
  const s = f32(Math.sin(toRadians(angle)));
  const c = f32(Math.cos(toRadians(angle)));
  const fx = f32(x);
  const fy = f32(y);
  return [f32(f32(fx * c) - f32(fy * s)), f32(f32(fx * s) + f32(fy * c))];
}

// port of src-core/models/DMX/DmxMovingHead.cpp:95 dmxPoint3: the point
// turned by nod about x, then tilt about z, then pan about y
// (rotationMatrixPan * rotationMatrixTilt * rotationMatrixNod * position).
function dmxPoint3(x: number, y: number, z: number, pan: number, tilt = 0, nod = 0): P3 {
  const cs = (deg: number): [number, number] => {
    const a = f32(f32(deg) * GLM_RADIANS);
    return [f32(Math.cos(a)), f32(Math.sin(a))];
  };
  const [cn, sn] = cs(nod);
  const [ct, st] = cs(tilt);
  const [cp, sp] = cs(pan);
  // about x
  let px = x;
  let py = cn * y - sn * z;
  let pz = sn * y + cn * z;
  // about z
  const qx = ct * px - st * py;
  py = st * px + ct * py;
  px = qx;
  // about y
  const rx = cp * px + sp * pz;
  pz = -sp * px + cp * pz;
  return [f32(rx), f32(py), f32(pz)];
}

const SCALE_FACTOR = 15;
const s15 = (v: number): number => f32(f32(v) / SCALE_FACTOR);

// The yoke side's outline, as (x, y) over the scale factor (p10..p16).
const BASE_XY: P2[] = [[-3, -1], [3, -1], [-3, -5], [3, -5], [0, -1], [-1, 1], [1, 1]];
// Vertices of one side: o<n> on the outer face, i<n> on the inner.
const BASE_TRIS: string[] = [
  'o0', 'o1', 'o2', 'o1', 'o2', 'o3', 'o0', 'o4', 'o5', 'o1', 'o4', 'o6', 'o5', 'o4', 'o6',
  'i0', 'i1', 'i2', 'i1', 'i2', 'i3', 'i0', 'i4', 'i5', 'i1', 'i4', 'i6', 'i5', 'i4', 'i6',
  'o0', 'i0', 'i2', 'o0', 'o2', 'i2', 'o0', 'i0', 'i5', 'o0', 'o5', 'i5', 'o5', 'o6', 'i5',
  'o6', 'i6', 'i5', 'o6', 'o1', 'i1', 'o6', 'i1', 'i6', 'o3', 'i1', 'i3', 'o3', 'i1', 'o1',
];

// port of src-core/models/DMX/DmxMovingHead.cpp:727 Draw3DDMXBaseLeft (outer
// face at z -5, inner at -3) and :810 Draw3DDMXBaseRight (5 and 3).
function draw3DBase(pen: Pen, c: Rgba, pan: number, outerZ: number, innerZ: number): void {
  const outer = BASE_XY.map(([x, y]) => dmxPoint3(s15(x), s15(y), s15(outerZ), pan));
  const inner = BASE_XY.map(([x, y]) => dmxPoint3(s15(x), s15(y), s15(innerZ), pan));
  for (const v of BASE_TRIS) {
    const p = (v[0] === 'o' ? outer : inner)[Number(v.slice(1))];
    pen.vertex(p[0], p[1], p[2], c);
  }
}

// The head's back (p31..p36, z -4) and front (p41..p46, z 4) hexagons.
const HEAD_BACK: P2[] = [[-2, 3.45], [2, 3.45], [4, 0], [2, -3.45], [-2, -3.45], [-4, 0]];
const HEAD_FRONT: P2[] = [[-1, 1.72], [1, 1.72], [2, 0], [1, -1.72], [-1, -1.72], [-2, 0]];
// b<n> is p3<n>, f<n> p4<n>.
const HEAD_TRIS: string[] = [
  'b1', 'b2', 'b5', 'b4', 'b2', 'b5', 'b2', 'b3', 'b4', 'b1', 'b6', 'b5',
  'f1', 'f2', 'f5', 'f4', 'f2', 'f5', 'f2', 'f3', 'f4', 'f1', 'f6', 'f5',
  'b1', 'f1', 'f2', 'b1', 'b2', 'f2', 'b2', 'f2', 'f3', 'b2', 'b3', 'f3',
  'b3', 'f3', 'f4', 'b3', 'b4', 'f4', 'b4', 'f4', 'f5', 'b4', 'b5', 'f5',
  'b5', 'f5', 'f6', 'b5', 'b6', 'f6', 'b6', 'f6', 'f1', 'b6', 'b1', 'f1',
];

// port of src-core/models/DMX/DmxMovingHead.cpp:893 Draw3DDMXHead
function draw3DHead(pen: Pen, c: Rgba, pan: number, tilt: number): void {
  const pan1 = f32(pan + 270); // needs to be rotated from reference we drew it
  const back = HEAD_BACK.map(([x, y]) => dmxPoint3(s15(x), s15(y), s15(-4), pan1, 0, tilt));
  const front = HEAD_FRONT.map(([x, y]) => dmxPoint3(s15(x), s15(y), s15(4), pan1, 0, tilt));
  for (const v of HEAD_TRIS) {
    const p = (v[0] === 'b' ? back : front)[Number(v.slice(1)) - 1];
    pen.vertex(p[0], p[1], p[2], c);
  }
}

// port of src-core/models/DMX/DmxMovingHead.cpp:673 Draw3DBeam: four
// triangles from the head out to a square, the far side first.
function draw3DBeam(pen: Pen, beam: Rgba, width: number, length: number, pan: number, tilt: number, shutterOpen: boolean): void {
  if ((beam[0] === 0 && beam[1] === 0 && beam[2] === 0) || !shutterOpen) return;
  const end: Rgba = [beam[0], beam[1], beam[2], 0];
  const facingRight = pan <= 90 || pan >= 270;
  let angle1 = f32(f32(width) / 2);
  if (angle1 < 0) angle1 = f32(angle1 + 360);
  const x1 = f32(Math.cos(toRadians(angle1)) * length);
  const y1 = f32(Math.sin(toRadians(angle1)) * length);
  const p1 = dmxPoint3(x1, -y1, -y1, pan, tilt);
  const p2 = dmxPoint3(x1, -y1, y1, pan, tilt);
  const p3 = dmxPoint3(x1, y1, -y1, pan, tilt);
  const p4 = dmxPoint3(x1, y1, y1, pan, tilt);
  const p0 = dmxPoint3(0, 0, 0, pan, tilt);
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

// port of src-core/models/DMX/DmxMovingHead.cpp:166 DmxMovingHead::DisplayModelOnWindow
// with :316 DrawModel (active, c == nullptr: the colour is black, so every
// colour takes the black transparency), at frame time ms.
export function drawMovingHead(
  pen: Pen,
  d: DmxModelDraw,
  spec: DmxMovingHeadSpec,
  st: PanTiltState,
  blackTransparency: number,
  nodes: Uint8Array,
  rgb: Uint8Array,
  is3d: boolean,
  ms: number,
): void {
  pen.push();
  if (!is3d) {
    // not 3d, flatten to the 0.5 plane
    pen.translate(0, 0, 0.5);
    pen.scale(1, 1, 0.001);
  }
  applyModelView(pen, spec.loc, is3d);
  if (!movingHeadValid(spec, nodes.length)) {
    drawInvalid(pen, d.solid, null, false, false);
    pen.pop();
    return;
  }
  drawModel(pen, d, spec, st, blackTransparency, nodes, rgb, ms);
  pen.pop();
}

function drawModel(
  pen: Pen,
  d: DmxModelDraw,
  spec: DmxMovingHeadSpec,
  st: PanTiltState,
  trans: number,
  nodes: Uint8Array,
  rgb: Uint8Array,
  ms: number,
): void {
  const style = spec.style;
  const tt = (c: [number, number, number]): Rgba => withTransparency(c, trans, trans);
  const beamRaw = movingHeadBeamColor(spec, nodes, rgb);
  const marker: Rgba = beamRaw; // the beam colour before transparency, its alpha kept
  const beam = tt([beamRaw[0], beamRaw[1], beamRaw[2]]);
  const ccolor = tt([255, 255, 255]);
  const base = tt([200, 200, 200]);
  const base2 = tt([150, 150, 150]);
  const pnt = tt([255, 0, 0]);

  let pan = 0;
  if (spec.pan.channelCoarse > 0) pan = f32(-spec.pan.getPosition(spec.pan.channelValue(nodes)));
  pan = f32(pan - spec.pan.orientZero);
  let tilt = 0;
  if (spec.tilt.channelCoarse > 0) tilt = f32(-spec.tilt.getPosition(spec.tilt.channelValue(nodes)));
  tilt = f32(tilt - spec.tilt.orientZero);
  ({ pan, tilt } = movePanTilt(st, spec, nodes, ms, pan, tilt));
  let panRaw = pan;

  // Determine if we need to flip the beam
  let tiltPos = f32(Math.cos(toRadians(tilt)));
  if (tiltPos < 0) {
    pan = pan >= 180 ? f32(pan - 180) : f32(pan + 180);
    tiltPos = -tiltPos;
  }
  const angle = style === MH_TOP || style === MH_TOP_BARS ? pan : tilt;
  const shutterOpen = isShutterOpen(spec.shutter, nodes);

  const bars = style === MH_BARS || style === MH_TOP_BARS || style === MH_SIDE_BARS;
  let length = f32(f32(spec.beam.length) / 2);
  if (bars) {
    pen.translate(-0.25, 0, 0);
    pen.scale(0.5, 0.5, 1);
    length = f32(length * 2);
  }
  const halfWidth = f32(f32(spec.beam.width) / 2);
  let angle1 = f32(angle - halfWidth);
  let angle2 = f32(angle + halfWidth);
  if (angle1 < 0) angle1 = f32(angle1 + 360);
  if (angle2 > 360) angle2 = f32(angle2 - 360);
  const x1 = f32(Math.cos(toRadians(angle1)) * length);
  const y1 = f32(Math.sin(toRadians(angle1)) * length);
  const x2 = f32(Math.cos(toRadians(angle2)) * length);
  const y2 = f32(Math.sin(toRadians(angle2)) * length);

  // The transparent program: the beam.
  pen.begin(d.transparent, DMX_TRIANGLES);
  if (style !== MH_BARS && style !== MH_3D && shutterOpen) {
    const end: Rgba = [beam[0], beam[1], beam[2], 0];
    pen.vertex(0, 0, 0, beam);
    pen.vertex(x1, y1, 0, end);
    pen.vertex(x2, y2, 0, end);
  }
  let facingRight = true;
  if (style === MH_3D) {
    // xLights subtracts 360 in a loop while panRaw > 360. One remainder gives
    // the same angle (each float subtraction of 360 there is exact) without
    // looping forever on a huge or infinite pan from the layout's range of
    // motion; a pan that is not a number draws at 0.
    if (!Number.isFinite(panRaw)) panRaw = 0;
    else if (panRaw > 360) panRaw = f32(panRaw % 360 || 360);
    panRaw = f32(360 - panRaw);
    facingRight = panRaw <= 90 || panRaw >= 270;
    draw3DBeam(pen, beam, spec.beam.width, length, panRaw, tilt, shutterOpen);
  }
  pen.end();

  // The solid program: the body and the bars.
  pen.begin(d.solid, DMX_TRIANGLES);
  if (!spec.hideBody) {
    if (style === MH_TOP || style === MH_TOP_BARS) {
      pen.circleAsTriangles(0, 0, 0, 0.5, ccolor, ccolor, 0, 48);
      // draw angle line
      const p1 = dmxPoint(0, -0.05, angle);
      const p2 = dmxPoint(0.5, -0.05, angle);
      const p3 = dmxPoint(0.5, 0.05, angle);
      const p4 = dmxPoint(0, 0.05, angle);
      for (const p of [p1, p2, p3, p1, p3, p4]) pen.vertex(p[0], p[1], 0.1, pnt);
      // draw tilt marker
      const m = dmxPoint(f32(tiltPos / 2), 0, angle);
      pen.circleAsTriangles(m[0], m[1], 0.2, 0.07, BLACK, BLACK, 0);
      pen.circleAsTriangles(m[0], m[1], 0.3, 0.06, marker, marker, 0);
    } else if (style === MH_SIDE || style === MH_SIDE_BARS) {
      // draw head
      const p1 = dmxPoint(0.5, -0.5, angle);
      const p2 = dmxPoint(0.5, 0.5, angle);
      const p3 = dmxPoint(-0.4, 0.4, angle);
      const p4 = dmxPoint(-0.5, 0.2, angle);
      const p5 = dmxPoint(-0.5, -0.2, angle);
      const p6 = dmxPoint(-0.4, -0.4, angle);
      for (const p of [p1, p2, p6, p2, p3, p6, p3, p5, p6, p3, p4, p5]) pen.vertex(p[0], p[1], 0.1, ccolor);
      // draw base
      pen.circleAsTriangles(0, 0, 0.2, 0.2, base, base, 0, 32);
      pen.rectAsTriangles(-0.2, 0, 0.2, -0.7, 0.2, base);
      // draw pan marker
      const p7 = dmxPoint(0.2, 0.05, pan);
      const p8 = dmxPoint(0.2, -0.05, pan);
      pen.vertex(0, 0, 0.3, marker);
      pen.vertex(p7[0], p7[1], 0.3, marker);
      pen.vertex(p8[0], p8[1], 0.3, marker);
    }
  }
  if (bars) {
    const pink = tt([255, 51, 255]);
    const turquoise = tt([64, 224, 208]);
    pen.rectAsTriangles(0.6, 0.9, 0.65, -0.9, 0, ccolor);
    pen.rectAsTriangles(1.5, 0.9, 1.45, -0.9, 0, ccolor);
    pen.rectAsTriangles(0.6, 0.9, 1.5, 0.85, 0, ccolor);
    pen.rectAsTriangles(0.6, -0.9, 1.5, -0.85, 0, ccolor);
    const n = nodes.length;
    const lineSize = f32(f32(1.7) / n);
    const barSize = f32(lineSize * f32(0.8));
    let lineStart = f32(0.825);
    for (let i = 1; i <= n; ++i) {
      const offsetx = f32(f32(nodes[i - 1] / 255) * f32(0.8));
      // xLights dereferences the colour ability here; with none (DmxColorType 3) it has no colour of its own to give
      let proxy = spec.color === null ? null : spec.color.channelBarColor(i, trans);
      if (proxy === null) proxy = i === spec.pan.channelCoarse ? pink : i === spec.tilt.channelCoarse ? turquoise : ccolor;
      pen.rectAsTriangles(0.65, lineStart, f32(f32(0.65) + offsetx), f32(lineStart - barSize), 0.3, proxy);
      lineStart = f32(lineStart - lineSize);
    }
  }
  if (style === MH_3D && !spec.hideBody) {
    if (!facingRight) {
      draw3DBase(pen, base, panRaw, 5, 3);
      draw3DHead(pen, base2, panRaw, tilt);
      draw3DBase(pen, base, panRaw, -5, -3);
    } else {
      draw3DBase(pen, base, panRaw, -5, -3);
      draw3DHead(pen, base2, panRaw, tilt);
      draw3DBase(pen, base, panRaw, 5, 3);
    }
  }
  pen.end();
}
