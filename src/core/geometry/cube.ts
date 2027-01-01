// Cube model: a width x height x depth grid of nodes (or rings round a
// cylinder), wired from one of eight corners in one of six styles, placed by
// a boxed location. Line numbers are of the xLights commit
// tools/xlights-oracle/XLIGHTS_COMMIT pins.

import type { XmlElement } from '../xml.ts';
import type { BuildContext, BuiltModel, ModelBuilder } from './types.ts';
import { checkLights } from './limits.ts';
import type { CommonModel, LocalNode } from './boxed.ts';
import {
  commonWarnings,
  finishBoxedModel,
  newCoord,
  pugiInt,
  pugiStr,
  readCommonModel,
  readPositiveAttrWithParmFallback,
  stringStartChannels,
} from './boxed.ts';

const f32 = Math.fround;

// port of src-core/models/CubeModel.cpp:31 transformations
// Per start corner and style: rotations about x, y and z in quarter turns,
// then whether to flip x.
const TRANSFORMATIONS: readonly (readonly [number, number, number, number])[] = [
  [1, 0, -1, 0], // FBL V FB          ok
  [0, 0, -1, 1], //     V LR          ok
  [0, -1, 0, 1], //     H FB          ok
  [0, 0, 0, 0], //     H LR          ok
  [-1, 2, 0, 1], //     S FB          ok
  [-1, -1, 0, 0], //     S LR          ok
  [1, 0, -1, 1], // FBR V FB          ok
  [0, 0, -1, 0], //     V LR          ok
  [0, -1, 0, 0], //     H FB          ok
  [0, 0, 0, 1], //     H LR          ok
  [-1, 2, 0, 0], //     S FB          ok
  [-1, -1, 0, 1], //     S LR          ok
  [1, 0, 1, 1], // FTL V FB          ok
  [0, 0, 1, 0], //     V LR          ok
  [0, -1, 2, 0], //     H FB          ok
  [0, 0, 2, 1], //     H LR          ok
  [-1, 2, 2, 0], //     S FB          ok
  [-1, -1, 2, 1], //     S LR          ok
  [1, 0, 1, 0], // FTR V FB          ok
  [0, 0, 1, 1], //     V LR          ok
  [0, -1, 2, 1], //     H FB          ok
  [0, 0, 2, 0], //     H LR          ok
  [-1, 2, 2, 1], //     S FB          ok
  [-1, -1, 2, 0], //     S LR          ok
  [-1, 0, -1, 1], // BBL V FB          ok
  [0, 2, 1, 0], //     V LR          ok
  [0, 1, 0, 0], //     H FB          ok
  [0, 2, 0, 1], //     H LR          ok
  [-1, 0, 0, 0], //     S FB          ok
  [-1, 1, 0, 1], //     S LR          ok
  [-1, 0, -1, 0], // BBR V FB          ok
  [0, 2, 1, 1], //     V LR          ok
  [0, 1, 0, 1], //     H FB          ok
  [0, 2, 0, 0], //     H LR          ok
  [-1, 0, 0, 1], //     S FB          ok
  [-1, 1, 0, 0], //     S LR          ok
  [-1, 0, 1, 0], // BTL V FB          ok
  [0, 2, -1, 1], //     V LR          ok
  [0, -1, 2, 0], //     H FB          ok
  [2, 0, 0, 0], //     H LR          ok
  [-1, 2, 2, 0], //     S FB          ok
  [1, -1, 0, 0], //     S LR          ok
  [-1, 0, 1, 1], // BTR V FB          ok
  [0, 2, -1, 0], //     V LR          ok
  [0, -1, 2, 1], //     H FB          ok
  [2, 0, 0, 1], //     H LR          ok
  [-1, 2, 2, 1], //     S FB          ok
  [1, -1, 0, 1], //     S LR          ok
];

// port of src-core/models/CubeModel.cpp:83 TOP_BOT_LEFT_RIGHT_VALUES
const TOP_BOT_LEFT_RIGHT_VALUES = [
  'Front Bottom Left',
  'Front Bottom Right',
  'Front Top Left',
  'Front Top Right',
  'Back Bottom Left',
  'Back Bottom Right',
  'Back Top Left',
  'Back Top Right',
];

// port of src-core/models/CubeModel.cpp:93 CUBE_STYLES_VALUES
const CUBE_STYLES_VALUES = [
  'Vertical Front/Back',
  'Vertical Left/Right',
  'Horizontal Front/Back',
  'Horizontal Left/Right',
  'Stacked Front/Back',
  'Stacked Left/Right',
];

// port of src-core/models/CubeModel.cpp:102 STRAND_STYLES_VALUES ("Aternate" as xLights spells it)
const STRAND_STYLES_VALUES = ['Zig Zag', 'No Zig Zag', 'Aternate Pixel'];

// port of src-core/models/CubeModel.cpp:136 CubeModel::SetCubeStart (and :155
// SetCubeStyle, :174 SetStrandStyle): the index of an exact match, else 0.
function valueIndex(values: readonly string[], s: string): number {
  const i = values.indexOf(s);
  return i < 0 ? 0 : i;
}

export interface CubeParams {
  width: number; // _cubeWidth
  height: number; // _cubeHeight
  depth: number; // _cubeDepth
  start: number; // _cubeStart
  style: number; // _cubeStyle
  strandStyle: number; // _strandStyle
  strandPerLayer: boolean; // _strandPerLayer
  cylinder: boolean; // _cubeShape == CubeShape::Cylinder
  hollowPct: number; // _hollowPct
  rowOffset: number; // _rowOffset: 0 none, 1 positive, 2 negative
}

// port of src-core/XmlSerializer/XmlDeserializingModelFactory.cpp:698 XmlDeserializingModelFactory::DeserializeCube
// Strings is not read here: GetNumStrings() is 1 and every node's ActChan
// counts from the first string's start channel (CubeModel.cpp:861), so the
// string count moves no light and no channel.
export function readCubeParams(el: XmlElement): CubeParams {
  const width = readPositiveAttrWithParmFallback(el, 'CubeWidth', 'parm1', '1');
  const height = readPositiveAttrWithParmFallback(el, 'CubeHeight', 'parm2', '1');
  const depth = readPositiveAttrWithParmFallback(el, 'CubeDepth', 'parm3', '1');
  // port of src-core/models/CubeModel.h:74 SetHollowPct and :80 SetRowOffset
  const hollow = pugiInt(el, 'CubeHollow', 0);
  const row = pugiInt(el, 'CubeRowOffset', 0);
  return {
    width,
    height,
    depth,
    start: valueIndex(TOP_BOT_LEFT_RIGHT_VALUES, pugiStr(el, 'Start', '')),
    style: valueIndex(CUBE_STYLES_VALUES, pugiStr(el, 'Style', '')),
    strandStyle: valueIndex(STRAND_STYLES_VALUES, pugiStr(el, 'StrandPerLine', '')),
    strandPerLayer: pugiStr(el, 'StrandPerLayer', 'FALSE') === 'TRUE',
    cylinder: pugiInt(el, 'CubeShape', 0) === 1,
    hollowPct: hollow < 0 ? 0 : hollow > 99 ? 99 : hollow,
    rowOffset: row === 1 || row === 2 ? row : 0,
  };
}

// port of src-core/models/CubeModel.cpp:119 CubeModel::CalcTransformationIndex
function calcTransformationIndex(p: CubeParams): number {
  const style = CUBE_STYLES_VALUES[p.style];
  const leftright = style.includes('Left') ? 1 : 0;
  const horizontal = style.includes('Horizontal') ? 1 : 0;
  const stacked = style.includes('Stacked') ? 1 : 0;
  return p.start * CUBE_STYLES_VALUES.length + (horizontal << 1) + (stacked << 2) + leftright;
}

type Pt = [number, number, number];

// port of src-core/models/CubeModel.cpp:185 CubeModel::FlipX
function flipX(pt: Pt, width: number): void {
  pt[0] = width - pt[0] - 1;
}

// port of src-core/models/CubeModel.cpp:192 CubeModel::RotateY90Degrees
// +ve is clockwise assumes looking down on cube from top
function rotateY90Degrees(pt: Pt, by: number, width: number, depth: number): void {
  for (let i = 0; i < Math.abs(by); i++) {
    if (by > 0) {
      const temp = pt[2];
      pt[2] = width - pt[0] - 1;
      pt[0] = temp;
    } else {
      const temp = pt[0];
      pt[0] = depth - pt[2] - 1;
      pt[2] = temp;
    }
    [width, depth] = [depth, width];
  }
}

// port of src-core/models/CubeModel.cpp:215 CubeModel::RotateZ90Degrees
// +ve is clockwise assumes looking at cube from front
function rotateZ90Degrees(pt: Pt, by: number, width: number, height: number): void {
  for (let i = 0; i < Math.abs(by); i++) {
    if (by > 0) {
      const temp = pt[0];
      pt[0] = pt[1];
      pt[1] = width - temp - 1;
    } else {
      const temp = pt[0];
      pt[0] = height - pt[1] - 1;
      pt[1] = temp;
    }
    [width, height] = [height, width];
  }
}

// port of src-core/models/CubeModel.cpp:238 CubeModel::RotateX90Degrees
// +ve is up assumes looking at cube from front
function rotateX90Degrees(pt: Pt, by: number, height: number, depth: number): void {
  for (let i = 0; i < Math.abs(by); i++) {
    if (by > 0) {
      // up
      const temp = pt[1];
      pt[1] = depth - pt[2] - 1;
      pt[2] = temp;
    } else {
      // down
      const temp = pt[2];
      pt[2] = height - pt[1] - 1;
      pt[1] = temp;
    }
    [height, depth] = [depth, height];
  }
}

// port of src-core/models/CubeModel.cpp:267 CubeModel::BuildCube
// Each node's (x, y, z) grid cell, in node order.
export function cubeLocations(p: CubeParams): Pt[] {
  let width = p.width;
  let height = p.height;
  let depth = p.depth;

  const nodes: Pt[] = [];

  const [xr, yr, zr, xf] = TRANSFORMATIONS[calcTransformationIndex(p)];

  // pre-rotate the dimensions to compensate for the latter rotation
  // need to pre-rotate dimensions before we build the model
  if (Math.abs(zr) === 1) [width, height] = [height, width];
  if (Math.abs(yr) === 1) [width, depth] = [depth, width];
  if (Math.abs(xr) === 1) [height, depth] = [depth, height];

  for (let i = 0; i < width * height * depth; i++) {
    const z = Math.trunc(i / (width * height));
    const baselayer = i % (width * height);
    let y = Math.trunc(baselayer / width);
    let x: number;
    if ((p.strandStyle === 1 || y % 2 === 0) && p.strandStyle !== 2) {
      x = baselayer % width;
    } else if (p.strandStyle === 2) {
      const pos = (baselayer % width) + 1;
      if (pos <= Math.trunc((width + 1) / 2)) {
        x = 2 * (pos - 1);
      } else {
        x = (width - pos) * 2 + 1;
      }
    } else {
      x = width - (baselayer % width) - 1;
    }

    if (!p.strandPerLayer) {
      // every 2nd layer starts at the top
      if (z % 2 !== 0) {
        y = height - y - 1;
        if (height % 2 !== 0 && p.strandStyle === 0) {
          x = width - x - 1;
        }
      }
    }

    const node: Pt = [x, y, z];
    let w = width;
    let h = height;
    let d = depth;
    rotateX90Degrees(node, xr, h, d);
    if (Math.abs(xr) === 1) [h, d] = [d, h];
    rotateY90Degrees(node, yr, w, d);
    if (Math.abs(yr) === 1) [w, d] = [d, w];
    rotateZ90Degrees(node, zr, w, h);
    if (Math.abs(zr) === 1) [w, h] = [h, w];

    if (xf > 0) flipX(node, w);

    nodes.push(node);
  }
  return nodes;
}

// port of src-core/models/CubeModel.cpp:798 CubeModel::InitModel
// ActChan counts from the first string's start channel, 0 here.
export function initCubeModel(p: CubeParams, cm: CommonModel): LocalNode[] {
  const width = p.width;
  const height = p.height;
  const depth = p.depth;

  // SetNodeCount(1, 1) or SetNodeCount(1, width*height*depth): one string,
  // so every node has one light whatever the string type.
  const count = cm.singleNode || cm.singleChannel ? 1 : width * height * depth;
  const Nodes: LocalNode[] = [];
  for (let n = 0; n < count; n++) Nodes.push({ actChan: 0, coords: [newCoord()] });

  const chanPerNode = cm.ncc;

  const locations = cubeLocations(p);

  const cosTable: number[] = [];
  const sinTable: number[] = [];
  const ringRadTable: number[] = [];
  if (p.cylinder) {
    const twoPi = f32(2.0 * f32(Math.PI));
    const outerRadius = f32(width / twoPi);
    const innerFraction = f32(p.hollowPct / 100.0);
    for (let i = 0; i < width; ++i) {
      const angle = f32(f32(twoPi * i) / width);
      cosTable.push(f32(Math.cos(angle)));
      sinTable.push(f32(Math.sin(angle)));
    }
    if (depth <= 1) {
      ringRadTable.push(outerRadius);
    } else {
      for (let i = 0; i < depth; ++i) {
        const along = f32(f32(i) / (depth - 1));
        ringRadTable.push(f32(outerRadius * f32(1.0 - f32(along * f32(1.0 - innerFraction)))));
      }
    }
  }

  const calcScreen = (lx: number, ly: number, lz: number): Pt => {
    if (p.cylinder) {
      return [f32(ringRadTable[lz] * cosTable[lx]), ly - Math.trunc(height / 2), f32(ringRadTable[lz] * sinTable[lx])];
    }
    let sx = lx - Math.trunc(width / 2);
    const sy = ly - Math.trunc(height / 2);
    const sz = depth - lz - 1 - Math.trunc(depth / 2);
    if (p.rowOffset !== 0 && lz % 2 === 1) {
      sx += p.rowOffset === 1 ? 0.5 : -0.5;
    }
    return [sx, sy, sz];
  };

  for (let n = 0; n < Nodes.length; n++) {
    Nodes[n].actChan = n * chanPerNode;
    const [lx, ly, lz] = locations[n];
    const [sx, sy, sz] = calcScreen(lx, ly, lz);
    const c = Nodes[n].coords[0];
    if (cm.singleNode) {
      c.bufX = 0;
      c.bufY = 0;
    } else {
      c.bufX = lx + lz * width;
      c.bufY = ly;
    }
    c.x = sx;
    c.y = sy;
    c.z = sz;
  }

  if (Nodes.length === 1 && width * height * depth > 1) {
    const coords = Nodes[0].coords;
    while (coords.length < width * height * depth) coords.push(newCoord());
    for (let n = 0; n < width * height * depth; n++) {
      coords[n].bufX = 0;
      coords[n].bufY = 0;
      const [lx, ly, lz] = locations[n];
      const [sx, sy, sz] = calcScreen(lx, ly, lz);
      coords[n].x = sx;
      coords[n].y = sy;
      coords[n].z = sz;
    }
  }
  return Nodes;
}

// Model::Setup -> UpdateChannels -> CubeModel::InitModel, then the boxed
// transform the preview draws with, tilted by SetPerspective2D(0.1f) in a 2D
// layout (CubeModel.cpp:918).
// port of src-core/models/Model.cpp:1085 Model::UpdateChannels
export const buildCube: ModelBuilder = (el: XmlElement, ctx: BuildContext): BuiltModel => {
  const cm = readCommonModel(el, ctx);
  const warnings = commonWarnings(el);
  const p = readCubeParams(el);
  // Every node counts from the first string's start. InitModel works the starts
  // out again from that one (CubeModel.cpp:817), so the other strings do too.
  // There are no more strings than nodes (XmlDeserializingModelFactory.cpp:706).
  // port of src-core/models/CubeModel.cpp:1051 CubeModel::NodesPerString
  const all = p.width * p.height * p.depth;
  checkLights(all);
  const strings = Math.max(1, Math.min(pugiInt(el, 'Strings', 1), all));
  const perString = Math.trunc(all / strings) * Math.max(1, cm.smartTs);
  stringStartChannels(ctx, strings, perString * cm.ncc, { nodesOn: () => perString, fromFirst: true });
  const nodes = initCubeModel(p, cm);
  return finishBoxedModel(el, ctx, nodes, f32(0.1), warnings);
};
