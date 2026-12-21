// Poly Line model: nodes along a PolyPointScreenLocation, either spread evenly
// over the whole line (auto distribute) or a set count per segment (Seg1..N),
// with optional icicle drop patterns, lights per node and several strings.
//
// Positions are computed the xLights way: InitModel places every light in a
// 0..1 space normalised over the model's points, then PrepareToDraw's
// main_matrix maps that space to world coordinates.

import type { XmlElement } from '../xml.ts';
import type { Mat4, Vec3 } from '../math.ts';
import {
  mat4Identity,
  mat4Multiply,
  mat4Scale,
  mat4Translate,
  rotationMatrixFromXAxisToVector,
  transformPoint,
  vec3Length,
} from '../math.ts';
import type { BuildContext, BuiltModel, BuiltNode, ModelBuilder } from './types.ts';
import { UnsupportedModelError, matrixSpan } from './types.ts';
import type { MinMax, PolyPointScreenLocation } from './polypoint.ts';
import {
  BezierCurveCubic3D,
  prepareToDraw,
  pugiFloat,
  pugiInt,
  pugiString,
  readPolyPointScreenLocation,
  strtol,
  translatePoint,
} from './polypoint.ts';

const f = Math.fround;

// NodeBaseClass::CoordStruct (src-core/models/Node.h:40): bufX/bufY are int,
// screen coordinates float.
interface Coord {
  bufX: number;
  bufY: number;
  screenX: number;
  screenY: number;
  screenZ: number;
}

interface Node {
  stringNum: number;
  actChan: number;
  coords: Coord[];
}

// PolyLineModel::xlPolyPoint (src-core/models/PolyLineModel.h:96)
interface PPos {
  x: number;
  y: number;
  z: number;
  length: number;
  curve: BezierCurveCubic3D | null;
  matrix: Mat4 | null;
}

// The PolyLineModel members InitModel reads and writes, plus the Model members
// it uses.
interface PolyLineState {
  name: string;
  loc: PolyPointScreenLocation;
  stringType: string;
  singleNode: boolean;
  singleChannel: boolean;
  ncc: number;
  isLtoR: boolean;
  smartTs: number;
  hasIndivChans: boolean;
  hasIndivNodes: boolean;
  indivStartNodes: number[];
  stringStartChan: number[];
  nodes: Node[];
  renderHt: number;
  warnings: string[];

  totalLength: number;
  numSegments: number;
  polyLineSizes: number[];
  polyLeadOffset: number[];
  polyTrailOffset: number[];
  autoDistributeLights: boolean;
  polyLineSegDropSizes: number[];
  dropSizes: number[];
  dropPatternString: string;
  numDropPoints: number;
  height: number;
  alternateNodes: boolean;
  lightsPerNode: number;
  totalLightCount: number;
  strings: number;
  maxH: number;
}

function resize<T>(a: T[], n: number, value: T): void {
  if (a.length > n) a.length = n;
  while (a.length < n) a.push(value);
}

// port of src-core/models/Model.h:663 Model::HasSingleNode
function hasSingleNode(strType: string): boolean {
  if (strType === 'Node Single Color') return false;
  if (strType === 'Superstring') return true;
  const nodes = ' Nodes';
  if (nodes.length > strType.length) return false;
  return strType.indexOf(nodes) === -1;
}

// port of src-core/models/PolyLineModel.cpp:913 PolyLineModel::ParseDropSizes
function parseDropSizes(s: PolyLineState): void {
  s.dropSizes = [];
  s.maxH = 0;
  for (const p of s.dropPatternString.split(',')) {
    let patSize = strtol(p);
    if (patSize === 0) patSize = 1;
    s.dropSizes.push(patSize);
    s.maxH = Math.max(s.maxH, Math.abs(patSize));
  }
  if (s.dropSizes.length === 0) s.dropSizes.push(5);
}

// port of src-core/XmlSerializer/XmlDeserializingModelFactory.cpp:86 ReadAttrWithParmFallback
function readAttrWithParmFallback(el: XmlElement, newAttr: string, parmAttr: string, def: string): number {
  if (Object.hasOwn(el.attrs, newAttr)) return strtol(el.attrs[newAttr]);
  return strtol(pugiString(el, parmAttr, def));
}

// port of src-core/models/PolyLineModel.cpp:28 PolyLineModel::PolyLineModel
// port of src-core/XmlSerializer/XmlDeserializingModelFactory.cpp:874 XmlDeserializingModelFactory::DeserializePolyLine
// port of src-core/XmlSerializer/XmlDeserializingModelFactory.cpp:354 XmlDeserializingModelFactory::DeserializeCommonModelAttributes
// Only the parts of DeserializeCommonModelAttributes that the geometry and
// channel layout use (Dir, StringType, Advanced).
function deserializePolyLine(model: XmlElement, ctx: BuildContext): PolyLineState {
  const name = pugiString(model, 'name', '');
  const stringType = pugiString(model, 'StringType', 'RGB Nodes');
  const ncc = ctx.channelsPerNode;
  const s: PolyLineState = {
    name,
    loc: readPolyPointScreenLocation(model, 2),
    stringType,
    singleNode: hasSingleNode(stringType),
    singleChannel: ncc === 1 && stringType !== 'Node Single Color',
    ncc,
    isLtoR: pugiString(model, 'Dir', 'L') !== 'R',
    smartTs: 0,
    hasIndivChans: pugiInt(model, 'Advanced', 0) !== 0,
    hasIndivNodes: false,
    indivStartNodes: [],
    stringStartChan: [],
    nodes: [],
    renderHt: 0,
    warnings: [],
    totalLength: 0,
    numSegments: 0,
    // constructor sizes: one segment, two corners
    polyLineSizes: [0],
    polyLeadOffset: [0],
    polyTrailOffset: [0],
    autoDistributeLights: true,
    polyLineSegDropSizes: [0],
    dropSizes: [],
    dropPatternString: '1',
    numDropPoints: 0,
    height: 1,
    alternateNodes: false,
    lightsPerNode: 1,
    totalLightCount: 0,
    strings: 1,
    maxH: 0,
  };
  parseDropSizes(s);

  for (const c of model.children) {
    if (c.name === 'ControllerConnection') s.smartTs = pugiInt(c, 'ts', 0);
  }

  // ReadLightsPerNodeAttr
  s.lightsPerNode = Math.min(1000, Math.max(1, readAttrWithParmFallback(model, 'LightsPerNode', 'parm3', '1')));
  s.totalLightCount = readAttrWithParmFallback(model, 'NodesPerString', 'parm2', '0');
  // SetNumStrings
  s.strings = Math.max(1, pugiInt(model, 'PolyStrings', 1));
  // SetDropPattern
  s.dropPatternString = pugiString(model, 'DropPattern', '1');
  parseDropSizes(s);
  s.alternateNodes = pugiString(model, 'AlternateNodes', 'false') === 'true';
  s.height = pugiFloat(model, 'ModelHeight', 1);

  if (s.hasIndivChans) {
    // Individual start channels are absolute channel strings ("!Controller:N",
    // ">Model:N", ...) that need the network and model list to resolve.
    if (s.strings > 1) {
      throw new UnsupportedModelError(`Poly Line "${name}": Advanced="1" (individual start channels) with PolyStrings=${s.strings} is not supported`);
    }
    s.warnings.push(`Poly Line "${name}": Advanced="1" with one string; offsets are relative to String1, which xLights uses as the model start instead of StartChannel`);
  }

  // Individual Start Nodes
  if (s.strings > 1 && Object.hasOwn(model.attrs, 'PolyNode1')) {
    s.hasIndivNodes = true;
    s.indivStartNodes = [];
    for (let i = 0; i < s.strings; i++) {
      s.indivStartNodes.push(pugiInt(model, `PolyNode${i + 1}`, 0));
    }
  }

  // Individual Segments (SetNumSegments: new elements are value-initialised)
  const numSegments = s.loc.numPoints - 1;
  resize(s.polyLineSizes, numSegments, 0);
  resize(s.polyLeadOffset, numSegments, 0);
  resize(s.polyTrailOffset, numSegments, 0);
  resize(s.polyLineSegDropSizes, numSegments, 0);
  if (Object.hasOwn(model.attrs, 'Seg1')) {
    s.autoDistributeLights = false;
    for (let i = 0; i < numSegments; i++) {
      s.polyLineSizes[i] = pugiInt(model, `Seg${i + 1}`, 0);
    }
  }

  // Corner Settings
  for (let x = 0; x <= numSegments; x++) {
    const corner = pugiString(model, `Corner${x + 1}`, 'Neither');
    const lead = corner === 'Leading Segment' ? 1.0 : corner === 'Trailing Segment' ? 0.0 : 0.5;
    const trail = corner === 'Leading Segment' ? 0.0 : corner === 'Trailing Segment' ? 1.0 : 0.5;
    if (x === 0) {
      s.polyLeadOffset[x] = lead;
    } else if (x === numSegments) {
      s.polyTrailOffset[x - 1] = trail;
    } else {
      s.polyTrailOffset[x - 1] = trail;
      s.polyLeadOffset[x] = lead;
    }
  }
  return s;
}

// port of src-core/models/PolyLineModel.cpp:831 PolyLineModel::GetNumPhysicalStrings
function getNumPhysicalStrings(s: PolyLineState): number {
  const ts = s.smartTs;
  if (ts <= 1) return s.strings;
  let strings = Math.trunc(s.strings / ts);
  if (strings === 0) strings = 1;
  return strings;
}

// port of src-core/models/PolyLineModel.cpp:844 PolyLineModel::NodesPerString
function nodesPerString(s: PolyLineState): number {
  if (s.strings <= 1) return s.totalLightCount;
  if (s.autoDistributeLights || s.dropSizes.length === 0) {
    return Math.trunc(s.totalLightCount / s.strings);
  }
  let totalNodes = 0;
  let dropIndex = 0;
  for (let i = 0; i < s.numDropPoints; ++i) {
    totalNodes += Math.abs(s.dropSizes[dropIndex++]);
    dropIndex %= s.dropSizes.length;
  }
  return Math.trunc(totalNodes / s.strings);
}

// port of src-core/models/PolyLineModel.cpp:869 PolyLineModel::NodesPerString(int)
function nodesPerStringN(s: PolyLineState, string: number): number {
  if (s.strings <= 1) return nodesPerString(s);
  if (s.hasIndivNodes && string < s.indivStartNodes.length) {
    const startNode = s.indivStartNodes[string];
    let endNode: number;
    if (string === s.strings - 1) {
      let totalNodes = 0;
      if (s.dropSizes.length === 0) {
        totalNodes = s.totalLightCount;
      } else {
        let dropIndex = 0;
        for (let i = 0; i < s.numDropPoints; ++i) {
          totalNodes += Math.abs(s.dropSizes[dropIndex++]);
          dropIndex %= s.dropSizes.length;
        }
      }
      endNode = totalNodes + 1;
    } else {
      endNode = s.indivStartNodes[string + 1];
    }
    return endNode - startNode;
  }
  return nodesPerString(s);
}

// port of src-core/models/Model.cpp:1364 Model::CalcChannelsPerString
function calcChannelsPerString(s: PolyLineState): number {
  let cps = nodesPerString(s) * s.ncc;
  if (s.singleChannel) cps = 1;
  else if (s.singleNode) cps = s.ncc;
  return cps;
}

// port of src-core/models/PolyLineModel.cpp:133 PolyLineModel::SetStringStartChannels
// port of src-core/models/Model.cpp:1375 Model::SetStringStartChannels
// Individual start channels never reach here with more than one string (see
// deserializePolyLine); with one string the model's own start stands in for
// String1.
function setStringStartChannels(s: PolyLineState, numberOfStrings: number, startChannel: number, channelsPerString: number): void {
  const n = s.strings === 1 ? numberOfStrings : s.strings;
  s.stringStartChan = [];
  for (let i = 0; i < n; ++i) {
    if (s.hasIndivNodes && i < s.indivStartNodes.length) {
      let node = s.indivStartNodes[i];
      if (node < 1) node = 1;
      s.stringStartChan.push(startChannel - 1 + (node - 1) * s.ncc);
    } else {
      s.stringStartChan.push(startChannel - 1 + i * channelsPerString);
    }
  }
}

// port of src-core/models/Model.cpp:1396 Model::ComputeStringStartNode
function computeStringStartNode(s: PolyLineState, x: number): number {
  if (x === 0) return 1;
  const strings = getNumPhysicalStrings(s);
  const nodes = s.nodes.length;
  const nps = f(f(nodes) / f(strings));
  return Math.trunc(f(f(x * nps) + 1));
}

// port of src-core/models/Model.cpp:2355 Model::SetNodeCount
// Only what positions and channels need: the string number and the coord count.
function setNodeCount(s: PolyLineState, numStrings: number, nps: number): void {
  const blank = (): Coord => ({ bufX: 0, bufY: 0, screenX: 0, screenY: 0, screenZ: 0 });
  const make = (stringNum: number, coords: number): Node => ({
    stringNum,
    actChan: 0,
    coords: Array.from({ length: coords }, blank),
  });
  if (s.singleNode) {
    for (let n = 0; n < numStrings; ++n) s.nodes.push(make(n, nps));
  } else if (nps === 0) {
    s.nodes.push(make(0, 0));
  } else {
    const numnodes = numStrings * nps;
    for (let n = 0; n < numnodes; ++n) s.nodes.push(make(Math.trunc(n / nps), 1));
  }
}

// port of src-core/models/Model.cpp:1407 Model::FindNodeAtXY
// The first node whose first coord has that buffer position, as the C++ linear
// search returns; looked up in a map built once the buffer positions are final.
function buildNodeLookup(s: PolyLineState): (bufx: number, bufy: number) => number {
  const map = new Map<string, number>();
  for (let i = 0; i < s.nodes.length; ++i) {
    const c = s.nodes[i].coords[0];
    if (c === undefined) continue;
    const key = `${c.bufX},${c.bufY}`;
    if (!map.has(key)) map.set(key, i);
  }
  return (bufx, bufy) => map.get(`${bufx},${bufy}`) ?? -1;
}

// port of src-core/models/PolyLineModel.cpp:224 PolyLineModel::InitModel
function initModel(s: PolyLineState): void {
  const loc = s.loc;
  let numLights = 0;

  s.numSegments = loc.numPoints - 1;
  s.numDropPoints = 0;

  if (s.numSegments < 1) {
    s.nodes = [];
    return;
  }

  if (s.polyLineSizes.length !== s.numSegments) {
    resize(s.polyLineSizes, s.numSegments, 50);
    resize(s.polyLineSegDropSizes, s.numSegments, 1);
    resize(s.polyLeadOffset, s.numSegments, 0.5);
    resize(s.polyTrailOffset, s.numSegments, 0.5);
  }

  if (s.dropSizes.length === 0) s.dropSizes.push(1);

  // setup number of lights per line segment
  let dropIndex = 0;
  if (!s.autoDistributeLights) {
    for (let x = 0; x < s.numSegments; x++) {
      let dropLightsThisSegment = 0;
      for (let z = 0; z < s.polyLineSizes[x]; z++) {
        dropLightsThisSegment += Math.abs(s.dropSizes[dropIndex++]);
        dropIndex %= s.dropSizes.length;
      }
      numLights += dropLightsThisSegment;
      s.numDropPoints += s.polyLineSizes[x];
      s.polyLineSegDropSizes[x] = dropLightsThisSegment;
    }
  } else {
    let lights = s.totalLightCount;
    while (lights > 0) {
      const lightsThisDrop = Math.abs(s.dropSizes[dropIndex++]);
      numLights += lightsThisDrop;
      dropIndex %= s.dropSizes.length;
      s.numDropPoints++;
      lights -= lightsThisDrop;
    }
  }
  s.totalLightCount = numLights;

  // reset node information
  s.nodes = [];
  setNodeCount(s, 1, numLights);

  if (!s.singleNode && s.lightsPerNode > 1) {
    for (const n of s.nodes) {
      while (n.coords.length < s.lightsPerNode) n.coords.push({ bufX: 0, bufY: 0, screenX: 0, screenY: 0, screenZ: 0 });
    }
  }

  // Copy point data from the screen location; curves are rebuilt at scale 100
  // and world position 0, so their sub-segment lengths are in local units.
  const pPos: PPos[] = loc.points.map((p) => ({ x: p.x, y: p.y, z: p.z, length: 0, curve: null, matrix: null }));
  for (let i = 0; i < loc.numPoints - 1; ++i) {
    const src = loc.points[i].curve;
    if (src !== null) {
      const c = new BezierCurveCubic3D();
      c.p0 = [pPos[i].x, pPos[i].y, pPos[i].z];
      c.p1 = [pPos[i + 1].x, pPos[i + 1].y, pPos[i + 1].z];
      c.cp0 = [src.cp0[0], src.cp0[1], src.cp0[2]];
      c.cp1 = [src.cp1[0], src.cp1[1], src.cp1[2]];
      c.setPositioning([100, 100, 100], [0, 0, 0]);
      c.updatePoints();
      c.updateMatrices();
      pPos[i].curve = c;
    }
  }

  // calculate segment lengths if we need to auto-distribute lights
  s.totalLength = 0;
  if (s.autoDistributeLights) {
    for (let i = 0; i < loc.numPoints - 1; ++i) {
      const c = pPos[i].curve;
      if (c !== null) {
        s.totalLength = f(s.totalLength + c.getLength());
      } else {
        const dz = f(pPos[i + 1].z - pPos[i].z);
        const dy = f(pPos[i + 1].y - pPos[i].y);
        const dx = f(pPos[i + 1].x - pPos[i].x);
        const length = f(Math.sqrt(f(f(f(dz * dz) + f(dy * dy)) + f(dx * dx))));
        pPos[i].length = length;
        s.totalLength = f(s.totalLength + length);
      }
    }
  }

  // calculate min/max for the model (max starts at 0, as in C++)
  const mm: MinMax = { minX: 100000, minY: 100000, minZ: 100000, maxX: 0, maxY: 0, maxZ: 0 };
  for (let i = 0; i < loc.numPoints; ++i) {
    const p = pPos[i];
    if (p.x < mm.minX) mm.minX = p.x;
    if (p.y < mm.minY) mm.minY = p.y;
    if (p.z < mm.minZ) mm.minZ = p.z;
    if (p.x > mm.maxX) mm.maxX = p.x;
    if (p.y > mm.maxY) mm.maxY = p.y;
    if (p.z > mm.maxZ) mm.maxZ = p.z;
    if (p.curve !== null) p.curve.checkMinMax(mm);
  }
  const deltax = f(mm.maxX - mm.minX);
  const deltay = f(mm.maxY - mm.minY);
  const deltaz = f(mm.maxZ - mm.minZ);

  // normalize all points from 0.0 to 1.0 and create a matrix for each line segment
  for (let i = 0; i < loc.numPoints - 1; ++i) {
    let x1p: number, y1p: number, z1p: number, x2p: number, y2p: number, z2p: number;
    if (deltax === 0) {
      x1p = 0;
      x2p = 0;
    } else {
      x1p = f(f(pPos[i].x - mm.minX) / deltax);
      x2p = f(f(pPos[i + 1].x - mm.minX) / deltax);
    }
    if (Math.abs(deltay) < f(0.1)) {
      y1p = 0;
      y2p = 0;
    } else {
      y1p = f(f(pPos[i].y - mm.minY) / deltay);
      y2p = f(f(pPos[i + 1].y - mm.minY) / deltay);
    }
    if (deltaz === 0) {
      z1p = 0;
      z2p = 0;
    } else {
      z1p = f(f(pPos[i].z - mm.minZ) / deltaz);
      z2p = f(f(pPos[i + 1].z - mm.minZ) / deltaz);
    }

    // a two-point line with no curve is drawn along its own direction
    let scaley = 1;
    let scalez = 1;
    if (loc.numPoints === 2 && pPos[i].curve === null) {
      scaley = 0;
      scalez = 0;
    }

    const a: Vec3 = [x2p - x1p, y2p - y1p, z2p - z1p];
    const scale = f(vec3Length(a));
    const rotationMatrix = scale > 0 ? rotationMatrixFromXAxisToVector(a) : mat4Identity();
    const scalingMatrix = mat4Scale(mat4Identity(), [scale, scaley, scalez]);
    const translateMatrix = mat4Translate(mat4Identity(), [x1p, y1p, z1p]);
    pPos[i].matrix = mat4Multiply(mat4Multiply(translateMatrix, rotationMatrix), scalingMatrix);

    // update any curves
    if (pPos[i].curve !== null) pPos[i].curve!.createNormalizedMatrix(mm);
  }

  // define the buffer positions
  const nodes = s.nodes;
  let chan = 0;
  let lastStringNum = -1;
  const chanIncr = s.ncc;
  let lights = numLights * (s.singleNode ? 1 : s.lightsPerNode);
  let y = 0;
  dropIndex = 0;
  let width = 0;
  let curNode = 0;
  let curCoord = 0;
  let up = s.dropSizes[dropIndex] < 0;
  let nodesInDrop = Math.abs(s.dropSizes[dropIndex]);
  let nodesInDropLast = nodesInDrop;

  // multi-string: sorted (startNode0based, stringIndex)
  const stringStartNodes: [number, number][] = [];
  let sortedIdx = 0;
  let nextStringStartNode = numLights;
  if (s.strings > 1) {
    for (let i = 0; i < s.strings; i++) {
      const startNode1based = s.hasIndivNodes ? (s.indivStartNodes[i] ?? 0) : computeStringStartNode(s, i);
      stringStartNodes.push([startNode1based - 1, i]);
    }
    stringStartNodes.sort((p, q) => p[0] - q[0] || p[1] - q[1]);
    sortedIdx = 1;
    nextStringStartNode = stringStartNodes.length > 1 ? stringStartNodes[1][0] : numLights;
  }

  while (lights > 0) {
    if (curCoord >= nodes[curNode].coords.length) {
      curNode++;
      curCoord = 0;
      if (!s.singleNode) chan += chanIncr;
    }
    while (y >= Math.abs(s.dropSizes[dropIndex])) {
      width++;
      y = 0;
      dropIndex++;
      if (dropIndex >= s.dropSizes.length) dropIndex = 0;
      nodesInDrop = Math.abs(s.dropSizes[dropIndex]);
      if (!s.isLtoR && !s.singleNode && curCoord === 0) {
        chan -= (nodesInDropLast + nodesInDrop) * s.ncc;
      }
      nodesInDropLast = nodesInDrop;
      up = s.dropSizes[dropIndex] < 0;
    }
    if (s.strings > 1 && curNode >= nextStringStartNode) {
      // Crossed into the next string - reset channel to that string's start
      const curString = stringStartNodes[sortedIdx][1];
      chan = s.stringStartChan[curString];
      if (!s.isLtoR && !s.singleNode && curCoord === 0) {
        chan += (nodesPerStringN(s, curString) - nodesInDrop) * s.ncc;
      }
      sortedIdx++;
      nextStringStartNode = sortedIdx < s.strings ? stringStartNodes[sortedIdx][0] : numLights;
    } else if (nodes[curNode].stringNum !== lastStringNum) {
      lastStringNum = nodes[curNode].stringNum;
      if (s.strings > 1 && stringStartNodes.length > 0) {
        chan = s.stringStartChan[stringStartNodes[0][1]];
      } else {
        chan = s.stringStartChan[lastStringNum];
      }
      if (!s.isLtoR && !s.singleNode && curCoord === 0) {
        const sn = s.strings > 1 && stringStartNodes.length > 0 ? stringStartNodes[0][1] : lastStringNum;
        chan += (nodesPerStringN(s, sn) - nodesInDrop) * s.ncc;
      }
    }
    const node = nodes[curNode];
    const co = node.coords[curCoord];
    node.actChan = chan;
    co.bufX = s.singleNode ? 0 : width;
    const maxH = s.maxH;
    if (s.alternateNodes) {
      if (y + 1 <= Math.trunc((nodesInDrop + 1) / 2)) {
        if (up) {
          co.bufY = 2 * y;
          co.screenY = -1 * (maxH - 1) + 2 * y;
        } else {
          co.bufY = maxH - 1 - 2 * y;
          co.screenY = maxH - 1 - 2 * y;
        }
      } else {
        if (up) {
          co.bufY = (nodesInDrop - (y + 1)) * 2 + 1;
          co.screenY = -1 * (maxH - 1) + ((nodesInDrop - (y + 1)) * 2 + 1);
        } else {
          co.bufY = maxH - 1 - ((nodesInDrop - (y + 1)) * 2 + 1);
          co.screenY = maxH - 1 - ((nodesInDrop - (y + 1)) * 2 + 1);
        }
      }
    } else if (up) {
      co.bufY = y;
      co.screenY = y;
    } else {
      co.bufY = maxH - y - 1;
      co.screenY = maxH - y - 1;
    }
    co.screenX = width;
    lights--;
    curCoord++;
    if (s.singleNode || curCoord === s.lightsPerNode) y++;
  }

  // SetBufferSize(_maxH, ...) is buffer-only; SetRenderSize(1.0, _maxH):
  s.renderHt = s.maxH;

  let modelHeight = deltay;
  if (modelHeight < s.renderHt) modelHeight = s.renderHt;
  const mheight = f(f(s.height * 10) / modelHeight);

  if (s.autoDistributeLights) {
    distributeLightsEvenly(s, pPos, mheight, s.maxH, numLights);
  } else {
    distributeLightsAcrossIndivSegments(s, pPos, mheight, s.maxH);
  }
}

// Sets one light's normalised position; the shared body of the Distribute
// functions' innermost loops.
function placeCoord(co: Coord, v: Vec3, up: boolean, z: number, c: number, coordOffset: number, mheight: number): void {
  co.screenX = v[0];
  const drop = f(f(z + f(c * coordOffset)) * mheight);
  co.screenY = up ? f(v[1] + drop) : f(v[1] - drop);
  co.screenZ = v[2];
}

function segmentPoint(p: PPos, subSegment: number, pos: number): Vec3 {
  if (p.curve !== null) {
    const cm = p.curve.getMatrix(subSegment);
    return cm !== null ? transformPoint(cm, [pos, 0, 0]) : [p.x, p.y, p.z];
  }
  return p.matrix !== null ? transformPoint(p.matrix, [pos, 0, 0]) : [p.x, p.y, p.z];
}

// port of src-core/models/PolyLineModel.cpp:574 PolyLineModel::DistributeLightsEvenly
function distributeLightsEvenly(s: PolyLineState, pPos: PPos[], mheight: number, maxH: number, numLights: number): void {
  const nodes = s.nodes;
  const dropSizes = s.dropSizes;
  const usingIcicles = maxH > 1;
  let dropIndex = 0;
  let dropPosCount = 0;
  let lastDropPosCount = 0;
  const coordsPerNode = nodes[0].coords.length;
  const coordOffset = usingIcicles ? f(1 / coordsPerNode) : 0;
  const lightsToDistribute = s.singleNode ? numLights : numLights * coordsPerNode;
  const divisor = f(s.numDropPoints * (!s.singleNode && !usingIcicles ? coordsPerNode : 1));
  const offset = divisor > 0 ? f(s.totalLength / divisor) : 0;
  let currentPos = f(offset / 2);
  let c = 0;
  let segment = 0;
  let subSegment = 0;
  let segStart = 0;
  let segmentLength = pPos[segment].curve !== null ? pPos[segment].curve!.getSegLength(subSegment) : pPos[segment].length;
  let segEnd = f(segStart + segmentLength);
  let xpos = 0;
  for (let x = 0; x < s.polyLineSizes.length; x++) {
    s.polyLineSizes[x] = 0;
    s.polyLineSegDropSizes[x] = 0;
  }
  const findNodeAtXY = buildNodeLookup(s);
  // Guard against the C++ spinning forever when a buffer cell has no node.
  let stalls = 0;
  for (let m = 0; m < lightsToDistribute; ) {
    while (currentPos > segEnd) {
      subSegment++;
      const curve = pPos[segment].curve;
      if (curve !== null && subSegment < curve.getNumSegments()) {
        segStart = segEnd;
        segmentLength = curve.getSegLength(subSegment);
        segEnd = f(segStart + segmentLength);
      } else if (segment === s.polyLineSizes.length - 1) {
        // cant increase segment ... so just fudge the segment end
        segEnd = f(segEnd + f(0.0001));
      } else {
        subSegment = 0;
        s.polyLineSizes[segment] = dropPosCount - lastDropPosCount;
        lastDropPosCount = dropPosCount;
        segment++;
        segStart = segEnd;
        segmentLength = pPos[segment].curve !== null ? pPos[segment].curve!.getSegLength(subSegment) : pPos[segment].length;
        segEnd = f(segStart + segmentLength);
      }
    }
    const pos = segmentLength > 0 ? f(f(currentPos - segStart) / segmentLength) : 0;
    if (pPos[segment].curve !== null && pPos[segment].curve!.getMatrix(subSegment) === null) {
      s.warnings.push(`Poly Line "${s.name}": light ${m} ran past the end of curve segment ${segment} (sub-segment ${subSegment}); placed at the segment's start point as xLights does`);
    }
    const v = segmentPoint(pPos[segment], subSegment, pos);
    const up = dropSizes[dropIndex] < 0;
    const dropsThisNode = Math.abs(dropSizes[dropIndex++]);
    const mBefore = m;
    for (let z = 0; z < dropsThisNode; z++) {
      if (s.singleNode) {
        placeCoord(nodes[0].coords[c], v, up, z, c, coordOffset, mheight);
        m++;
        c++;
      } else {
        const node = up ? findNodeAtXY(xpos, z) : findNodeAtXY(xpos, maxH - z - 1);
        if (node === -1) {
          s.warnings.push(`Poly Line "${s.name}": buffer x,y ${xpos}, ${maxH - z - 1} not found`);
        } else {
          const currentCoord = c;
          if (usingIcicles) c = 0;
          for (; usingIcicles ? c < coordsPerNode : c === currentCoord; ++c) {
            placeCoord(nodes[node].coords[c], v, up, z, c, coordOffset, mheight);
            m++;
          }
        }
      }
      if (!s.singleNode && c === coordsPerNode) {
        c = 0;
      }
    }
    s.polyLineSegDropSizes[segment] += dropsThisNode;
    dropIndex %= dropSizes.length;
    currentPos = f(currentPos + offset);
    if (c === 0) xpos++;
    dropPosCount++;
    if (m === mBefore && ++stalls > 1000) {
      s.warnings.push(`Poly Line "${s.name}": stopped placing lights after ${m} of ${lightsToDistribute}`);
      break;
    }
  }
  s.polyLineSizes[segment] = dropPosCount - lastDropPosCount;
}

// port of src-core/models/PolyLineModel.cpp:705 PolyLineModel::DistributeLightsAcrossIndivSegments
function distributeLightsAcrossIndivSegments(s: PolyLineState, pPos: PPos[], mheight: number, maxH: number): void {
  const st = { idx: 0, dropIndex: 0, xpos: 0 };
  const findNodeAtXY = buildNodeLookup(s);
  for (let m = 0; m < s.numSegments; m++) {
    distributeLightsAcrossSegment(s, m, st, pPos, mheight, maxH, pPos[m].curve !== null, findNodeAtXY);
  }
}

// port of src-core/models/PolyLineModel.cpp:718 PolyLineModel::DistributeLightsAcrossSegment
// st carries the C++ reference parameters idx, drop_index and xpos.
function distributeLightsAcrossSegment(
  s: PolyLineState,
  segment: number,
  st: { idx: number; dropIndex: number; xpos: number },
  pPos: PPos[],
  mheight: number,
  maxH: number,
  isCurve: boolean,
  findNodeAtXY: (bufx: number, bufy: number) => number,
): void {
  const nodes = s.nodes;
  const dropSizes = s.dropSizes;
  const usingIcicles = maxH > 1;
  const coordsPerNode = nodes[0].coords.length;
  const coordOffset = usingIcicles ? f(1 / coordsPerNode) : 0;
  let lights = 0;

  // get the total number of nodes including icicle drops for this segment
  let idrop = st.dropIndex;
  for (let i = 0; i < s.polyLineSizes[segment]; ++i) {
    lights += Math.abs(dropSizes[idrop]);
    idrop++;
    idrop %= dropSizes.length;
  }

  const curve = pPos[segment].curve;
  const lightsToDistribute = s.singleNode ? lights : lights * coordsPerNode;
  const totalLength = isCurve ? curve!.getLength() : s.polyLineSizes[segment];

  let numGaps: number;
  if (usingIcicles) {
    numGaps = f(f(f(s.polyLeadOffset[segment] + s.polyTrailOffset[segment]) + s.polyLineSizes[segment]) - 1);
  } else {
    numGaps = f(f(f(s.polyLeadOffset[segment] + s.polyTrailOffset[segment]) + lightsToDistribute) - 1);
  }
  const offset = numGaps > 0 ? f(totalLength / numGaps) : 0;
  let currentPos = f(s.polyLeadOffset[segment] * offset);
  let c = 0;
  let subSegment = 0;
  let segStart = 0;
  let segmentLength = isCurve ? curve!.getSegLength(subSegment) : s.polyLineSizes[segment];
  let segEnd = f(segStart + segmentLength);
  let stalls = 0;
  for (let m = 0; m < lightsToDistribute; ) {
    const up = dropSizes[st.dropIndex] < 0;
    const dropsThisNode = Math.abs(dropSizes[st.dropIndex]);
    while (currentPos > segEnd) {
      const nextLength = isCurve ? curve!.getSegLength(subSegment + 1) : 1;
      if (nextLength <= 0) break; // no more sub-segments; stay on current one
      subSegment++;
      segStart = segEnd;
      segmentLength = nextLength;
      segEnd = f(segStart + segmentLength);
    }
    let v: Vec3;
    if (isCurve) {
      const t = segmentLength > 0 ? f(f(currentPos - segStart) / segmentLength) : 0;
      v = segmentPoint(pPos[segment], subSegment, t);
    } else {
      const t = s.polyLineSizes[segment] > 0 ? f(currentPos / s.polyLineSizes[segment]) : 0;
      v = segmentPoint(pPos[segment], 0, t);
    }
    const mBefore = m;
    if (s.singleNode) {
      for (let z = 0; z < dropsThisNode; z++) {
        placeCoord(nodes[0].coords[st.idx], v, up, z, c, coordOffset, mheight);
        st.idx++;
        m++;
      }
      st.dropIndex++;
      st.dropIndex %= dropSizes.length;
    } else {
      for (let z = 0; z < dropsThisNode; z++) {
        const node = findNodeAtXY(st.xpos, maxH - z - 1);
        if (node === -1) {
          s.warnings.push(`Poly Line "${s.name}": buffer x,y ${st.xpos}, ${maxH - z - 1} not found`);
        } else {
          const currentCoord = c;
          if (usingIcicles) c = 0;
          for (; usingIcicles ? c < coordsPerNode : c === currentCoord; ++c) {
            placeCoord(nodes[node].coords[c], v, up, z, c, coordOffset, mheight);
            m++;
          }
        }
        if (c === coordsPerNode) c = 0;
      }
      st.dropIndex++;
      st.dropIndex %= dropSizes.length;
    }
    currentPos = f(currentPos + offset);
    if (c === 0) st.xpos++;
    if (m === mBefore && ++stalls > 1000) {
      s.warnings.push(`Poly Line "${s.name}": stopped placing lights on segment ${segment} after ${m} of ${lightsToDistribute}`);
      break;
    }
  }
}

// port of src-core/models/Model.cpp:1085 Model::UpdateChannels
// The start channel is taken as 1, so every ActChan is the offset from the
// model's first channel. The lowest one need not be 0: a node can start after
// it (start nodes that begin after 1) or before it (strings run right to left
// that end inside a drop).
function updateChannels(s: PolyLineState): void {
  setStringStartChannels(s, s.strings, 1, calcChannelsPerString(s));
  s.nodes = [];
  initModel(s);
}

// port of src-core/models/Model.cpp:1148 Model::Setup
// Builds a Poly Line model: Model::Setup, then a second UpdateChannels as ModelManager::RecalcStartChannels runs on every
// model after a layout loads. The second pass matters when channels per string
// depend on counts the first InitModel computes (several strings with Seg1..N).
// World positions are PrepareToDraw(is_3d)'s main_matrix applied to each
// light's normalised screen coordinates, which is what the preview draws.
export const buildPolyLine: ModelBuilder = (model: XmlElement, ctx: BuildContext): BuiltModel => {
  const s = deserializePolyLine(model, ctx);
  updateChannels(s);
  updateChannels(s);

  const warnings = s.warnings.filter((w, i, a) => a.indexOf(w) === i);
  const { mainMatrix, centre } = prepareToDraw(s.loc, ctx.is3d, s.renderHt);
  const placement = { matrix: mainMatrix, centre, span: matrixSpan(mainMatrix) };
  if (s.nodes.length === 0) {
    warnings.push(`Poly Line "${s.name}": no lights`);
    return { nodes: [], channelCount: 0, warnings, placement };
  }
  if (s.totalLightCount === 0) {
    // Model::SetNodeCount still makes a node, with no light, that keeps ActChan 0.
    warnings.push(`Poly Line "${s.name}": no lights`);
    return { nodes: [{ offset: 0, coords: [], absolute: true }], channelCount: s.ncc, warnings, placement };
  }

  let channelCount = 0;
  for (const n of s.nodes) channelCount = Math.max(channelCount, n.actChan + s.ncc);
  const nodes: BuiltNode[] = s.nodes.map((n) => ({
    offset: n.actChan,
    coords: n.coords.map((c) => translatePoint(mainMatrix, [c.screenX, c.screenY, c.screenZ])),
  }));
  return { nodes, channelCount, warnings, placement };
};
