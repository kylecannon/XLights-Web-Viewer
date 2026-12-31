// Custom model: a grid of cells (layers x rows x columns) where each cell holds
// the 1-based node number lit there, or nothing.

import type { XmlElement } from '../xml.ts';
import type { Mat4 } from '../math.ts';
import { transformPoint } from '../math.ts';
import type { BuildContext, BuiltModel, ModelBackground, ModelBuilder } from './types.ts';
import type { CommonModel, LocalNode } from './boxed.ts';
import {
  calcChannelsPerString,
  checkIndividualStartChannels,
  commonWarnings,
  finishBoxedModel,
  newCoord,
  pugiInt,
  pugiStr,
  readAttrWithParmFallback,
  readCommonModel,
  strtol,
} from './boxed.ts';

export type CustomData = number[][][]; // [layer][row][col], -1 = empty

// port of src-core/XmlSerializer/XmlSerializeFunctions.cpp:79 ParseCustomModel
// The "CustomModel" attribute: layers split by '|', rows by ';', columns by ','.
export function parseCustomModel(customModel: string): CustomData {
  const locations: CustomData = [];
  let width = 1;
  let height = 1;
  const layers = customModel.split('|');
  let layer = 0;
  for (const lv of layers) {
    locations.push([]);
    const rows = lv.split(';');
    height = rows.length;
    const cur = locations[locations.length - 1];
    cur.length = 0;
    for (let i = 0; i < height; i++) cur.push([]);
    let row = 0;
    for (const rv of rows) {
      const cols = rv.split(',');
      if (cols.length > width) width = cols.length;
      let col = 0;
      const r = cur[row];
      while (r.length < width) r.push(-1);
      for (let value of cols) {
        while (value.length > 0 && value[0] === ' ') value = value.substring(1);
        if (value !== '') {
          locations[layer][row][col] = strtol(value);
        }
        col++;
      }
      row++;
    }
    layer++;
  }
  for (const lyr of locations) {
    lyr.length = Math.min(lyr.length, height);
    while (lyr.length < height) lyr.push([]);
    for (const rw of lyr) {
      if (rw.length > width) rw.length = width;
      while (rw.length < width) rw.push(-1);
    }
  }
  return locations;
}

// port of src-core/XmlSerializer/XmlSerializeFunctions.cpp:137 ParseCompressed
// The "CustomModelCompressed" attribute: "node,row,col[,layer]" entries split by ';'.
export function parseCompressed(compressed: string): CustomData {
  const nodes: [number, number, number, number][] = [];
  for (const n of compressed.split(';')) {
    const d = n.split(',');
    if (d.length === 3) {
      nodes.push([strtol(d[0]), strtol(d[1]), strtol(d[2]), 0]);
    } else if (d.length === 4) {
      nodes.push([strtol(d[0]), strtol(d[1]), strtol(d[2]), strtol(d[3])]);
    }
  }
  const kept = nodes.filter((n) => !(n[1] < 0 || n[2] < 0 || n[3] < 0));
  let layers = 0;
  let rows = 0;
  let cols = 0;
  for (const n of kept) {
    layers = Math.max(layers, n[3]);
    rows = Math.max(rows, n[1]);
    cols = Math.max(cols, n[2]);
  }
  const locations: CustomData = [];
  for (let l = 0; l <= layers; l++) {
    const lyr: number[][] = [];
    for (let r = 0; r <= rows; r++) lyr.push(new Array<number>(cols + 1).fill(-1));
    locations.push(lyr);
  }
  for (const n of kept) {
    locations[n[3]][n[1]][n[2]] = n[0];
  }
  return locations;
}

// port of src-core/XmlSerializer/XmlSerializeFunctions.cpp:194 ParseCustomModelDataFromXml
export function parseCustomModelDataFromXml(el: XmlElement): CustomData {
  const compressed = pugiStr(el, 'CustomModelCompressed', '');
  if (compressed !== '') return parseCompressed(compressed);
  return parseCustomModel(pugiStr(el, 'CustomModel', ''));
}

// port of src-core/models/CustomModel.cpp:577 CustomModel::GetCustomMaxChannel
function getCustomMaxChannel(locations: CustomData): number {
  let maxval = 0;
  for (const l of locations) for (const r of l) for (const c of r) if (c > maxval) maxval = c;
  return maxval;
}

function countGridNodes(locations: CustomData): number {
  const seen = new Set<number>();
  for (const l of locations) for (const r of l) for (const c of r) if (c > 0) seen.add(c);
  return seen.size;
}

// port of src-core/models/CustomModel.cpp:1303 CustomModel::GetNumPhysicalStrings
function customPhysicalStrings(strings: number, ts: number): number {
  if (ts <= 1) return strings;
  const s = Math.trunc(strings / ts);
  return s === 0 ? 1 : s;
}

// port of src-core/models/Model.cpp:1396 Model::ComputeStringStartNode
function computeStringStartNode(x: number, nodes: number, physicalStrings: number): number {
  if (x === 0) return 1;
  const nodesPerString = Math.fround(Math.fround(nodes) / Math.fround(physicalStrings));
  return Math.trunc(Math.fround(x * nodesPerString + 1));
}

// port of src-core/models/CustomModel.cpp:305 CustomModel::SetStringStartChannels
// With StartChannel taken as 1, so values are relative to the model start.
function customStringStartChannels(
  locations: CustomData,
  strings: number,
  indivStartNodes: number[],
  cm: CommonModel,
): number[] {
  const maxval = getCustomMaxChannel(locations);
  // Model::UpdateChannels passes CalcChannelsPerString(); Custom's
  // NodesPerString only matters there for SingleNode, where it is unused.
  let channelsPerString = calcChannelsPerString(0, cm);
  let numberOfStrings = strings;
  if (cm.singleNode) {
    numberOfStrings = maxval;
  } else {
    channelsPerString = Math.trunc((maxval * cm.ncc) / strings);
  }
  const out: number[] = [];
  if (strings === 1) {
    for (let i = 0; i < numberOfStrings; ++i) out.push(i * channelsPerString);
    return out;
  }
  for (let i = 0; i < strings; i++) {
    let node = i < indivStartNodes.length ? indivStartNodes[i] : 0;
    if (node === 0) {
      node = Math.trunc((channelsPerString * i) / cm.ncc) + 1;
    }
    if (node > maxval) node = maxval;
    out.push((node - 1) * cm.ncc);
  }
  return out;
}

// port of src-core/models/CustomModel.cpp:670 CustomModel::InitCustomMatrix
// Screen positions are centred on the occupied cells (the 2026.11+ rule from
// xLights commit 0a5456bc6), not on the declared grid size.
// chanCnt: the channels a node reads (cpn, GetChanCountPerNode), which here is
// also the step from one node to the next.
export function initCustomMatrix(locations: CustomData, stringStartChan: number[], chanCnt: number): LocalNode[] {
  const depth = locations.length;
  const height = locations[0].length;
  const width = locations[0][0].length;

  let maxval = 0;
  let minRow = height - 1;
  let maxRow = 0;
  let minCol = width - 1;
  let maxCol = 0;
  let minLayer = depth - 1;
  let maxLayer = 0;
  for (let l = 0; l < locations.length; ++l) {
    for (let r = 0; r < locations[l].length; ++r) {
      for (let c = 0; c < locations[l][r].length; ++c) {
        const val = locations[l][r][c];
        if (val > 0) {
          maxval = Math.max(maxval, val);
          if (r < minRow) minRow = r;
          if (r > maxRow) maxRow = r;
          if (c < minCol) minCol = c;
          if (c > maxCol) maxCol = c;
          if (l < minLayer) minLayer = l;
          if (l > maxLayer) maxLayer = l;
        }
      }
    }
  }
  if (maxval === 0) {
    minRow = 0;
    maxRow = height - 1;
    minCol = 0;
    maxCol = width - 1;
    minLayer = 0;
    maxLayer = depth - 1;
  }
  const centerRow = (minRow + maxRow) / 2;
  const centerCol = (minCol + maxCol) / 2;
  const centerLayer = (minLayer + maxLayer) / 2;

  const nodemap = new Array<number>(maxval + 1).fill(-1);
  let firstStartChan = 999999999;
  for (const it of stringStartChan) firstStartChan = Math.min(it, firstStartChan);

  const nodes: (LocalNode & { stringNum: number })[] = [];
  for (let layer = 0; layer < locations.length; layer++) {
    const l = locations[layer];
    for (let row = 0; row < l.length; row++) {
      const r = l[row];
      for (let col = 0; col < r.length; col++) {
        const c = r[col];
        if (c > 0) {
          const idx = c - 1;
          if (nodemap[idx] < 0) {
            nodemap[idx] = nodes.length;
            nodes.push({ actChan: firstStartChan + idx * chanCnt, coords: [], stringNum: idx });
          }
          const cc = newCoord();
          cc.bufX = layer * width + col;
          cc.bufY = height - row - 1;
          cc.x = col - centerCol;
          cc.y = centerRow - row;
          cc.z = centerLayer - layer;
          nodes[nodemap[idx]].coords.push(cc);
        }
      }
    }
  }

  // The C++ swap loop leaves the nodes in ascending node-number order; numbers are unique.
  for (let x = 0; x < nodes.length; x++) {
    for (let y = x + 1; y < nodes.length; y++) {
      if (nodes[y].stringNum < nodes[x].stringNum) {
        const t = nodes[x];
        nodes[x] = nodes[y];
        nodes[y] = t;
      }
    }
  }
  return nodes.map((n) => ({ actChan: n.actChan, coords: n.coords }));
}

// port of src-core/XmlSerializer/XmlDeserializingModelFactory.cpp:718 XmlDeserializingModelFactory::DeserializeCustom
// and src-core/models/CustomModel.cpp:95 CustomModel::InitModel
// LowDefinition does not apply: Custom does not support low definition render.
export const buildCustom: ModelBuilder = (el: XmlElement, ctx: BuildContext): BuiltModel => {
  const cm = readCommonModel(el, ctx);
  const warnings = commonWarnings(el);
  // CustomWidth/CustomHeight (parm1/parm2) only size the render buffer; node
  // positions come from the grid itself.
  const width = readAttrWithParmFallback(el, 'CustomWidth', 'parm1', '1');
  const height = readAttrWithParmFallback(el, 'CustomHeight', 'parm2', '1');
  const depth = Math.max(1, pugiInt(el, 'Depth', 1));
  const strings = Math.max(1, pugiInt(el, 'CustomStrings', 1));
  checkIndividualStartChannels(el, cm, strings);

  const locations = parseCustomModelDataFromXml(el);

  // Individual start nodes, read as DeserializeCustom does; a 0 is replaced by
  // ComputeStringStartNode after the first Setup.
  const indivStartNodes: number[] = [];
  if (strings > 1) {
    for (let i = 0; i < strings; i++) {
      let nodeVal = pugiStr(el, `NodeStart${i + 1}`, '');
      if (nodeVal === '') {
        nodeVal = cm.hasIndivChans ? '0' : pugiStr(el, `String${i + 1}`, '0');
      }
      indivStartNodes.push(strtol(nodeVal));
    }
    const nodeCount = countGridNodes(locations);
    const physical = customPhysicalStrings(strings, cm.smartTs);
    for (let i = 0; i < strings; i++) {
      if (indivStartNodes[i] === 0) indivStartNodes[i] = computeStringStartNode(i, nodeCount, physical);
    }
  }

  const stringStartChan = customStringStartChannels(locations, strings, indivStartNodes, cm);
  const nodes = initCustomMatrix(locations, stringStartChan, ctx.nodeChannels);
  // CustomModel::InitModel sets a 2D-only perspective for deep models.
  const perspective = depth > 1 ? Math.fround(0.1) : 0;
  const built = finishBoxedModel(el, ctx, nodes, perspective, warnings);
  const file = pugiStr(el, 'CustomBkgImage', '');
  if (file === '') return built;
  return { ...built, background: customBackground(el, file, width, height, depth, built.placement.matrix) };
};

// The background image's quad: RenderWi by RenderHt (CustomWidth and
// CustomHeight) times CustomBkgScale percent, centred where the grid's
// cells are (half a cell down and left of the origin), half a layer behind
// the back layer, through the model's drawn matrix.
// port of src-core/models/CustomModel.cpp:148 CustomModel::DisplayModelOnWindow (the background)
// with src-core/XmlSerializer/XmlDeserializingModelFactory.cpp:717 DeserializeCustom (the CustomBkg attributes)
function customBackground(el: XmlElement, file: string, width: number, height: number, depth: number, matrix: Mat4): ModelBackground {
  const f = Math.fround;
  const scale = pugiInt(el, 'CustomBkgScale', 100);
  const brightness = pugiInt(el, 'CustomBkgBrightness', 20);
  const transparency = pugiInt(el, 'CustomBkgTransparency', 0);
  const hw = f(f(f(f(width) / 2) * scale) / 100);
  const hh = f(f(f(f(height) / 2) * scale) / 100);
  const c = -0.5;
  const z = f(-f(f(depth - 1) / 2) - 0.5);
  const corners: [number, number, number, number][] = [
    [c - hw, c - hh, 0, 1],
    [c + hw, c - hh, 1, 1],
    [c - hw, c + hh, 0, 0],
    [c - hw, c + hh, 0, 0],
    [c + hw, c - hh, 1, 1],
    [c + hw, c + hh, 1, 0],
  ];
  const vertices: number[] = [];
  for (const [x, y, u, v] of corners) vertices.push(...transformPoint(matrix, [f(x), f(y), z]), u, v);
  // (uint8_t)std::lround((100 - transparency) * 255.0 / 100.0)
  const a = ((100 - transparency) * 255) / 100;
  const alpha = (a < 0 ? -Math.round(-a) : Math.round(a)) & 0xff;
  return { file, vertices, brightness, alpha };
}
