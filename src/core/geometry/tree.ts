// Tree model: a matrix whose strands are wrapped round a cone (or laid flat,
// or as a ribbon).

import type { XmlElement } from '../xml.ts';
import type { BuildContext, BuiltModel, ExportStrand, ModelBuilder } from './types.ts';
import { channelSpan, countFromStrand } from './types.ts';
import type { LocalCoord } from './boxed.ts';
import type { MatrixLayout, MatrixParams } from './matrix.ts';
import { commonWarnings, finishBoxedModel, pugiFloat, pugiInt, pugiStr, readCommonModel, strtol } from './boxed.ts';
import { initHMatrix, initVMatrix, matrixStringStartChannels, readMatrixAttrs } from './matrix.ts';

const f = Math.fround;

export interface TreeParams {
  degrees: number; // long; > 0 round, 0 flat, -1 ribbon
  rotation: number; // float degrees
  spiralRotations: number; // float
  botTopRatio: number; // float
}

// src-core/utils/UtilFunctions.h:153 toRadians(float)
function toRadians(degrees: number): number {
  return (2.0 * Math.PI * f(degrees)) / 360.0;
}

// port of src-core/models/TreeModel.cpp:56 TreeModel::SetTreeCoord
// Mutates the coordinates of layout.nodes in place. The C++ float vectors and
// locals are kept in float32 with Math.fround; the double maths stays double.
export function setTreeCoord(layout: MatrixLayout, t: TreeParams): void {
  const BufferWi = layout.bufferWi;
  const BufferHt = layout.bufferHt;
  const _degrees = t.degrees;
  const _botTopRatio = f(t.botTopRatio);
  const _spiralRotations = f(t.spiralRotations);
  if (BufferWi < 1) return;
  if (BufferHt < 1) return;
  let RenderHt: number;
  let RenderWi: number;
  if (_degrees > 0) {
    RenderHt = BufferHt * 3;
    RenderWi = RenderHt / 1.8;

    const rad = toRadians(_degrees);
    let radius = RenderWi / 2.0;
    let topradius = radius;
    if (_botTopRatio !== 0) {
      topradius = radius / Math.abs(_botTopRatio);
    }
    if (_botTopRatio < 0) {
      const tmp = topradius;
      topradius = radius;
      radius = tmp;
    }

    let StartAngle = -rad / 2.0;
    let AngleIncr = rad / BufferWi;
    if (_degrees < 350 && BufferWi > 1) {
      AngleIncr = rad / (BufferWi - 1);
    }
    // shift a tiny bit to make the strands in back not line up exactly with the strands in front
    StartAngle += toRadians(t.rotation);

    const yPos: number[] = new Array<number>(BufferHt);
    const xInc: number[] = new Array<number>(BufferHt);
    for (let x = 0; x < BufferHt; ++x) {
      yPos[x] = x;
      xInc[x] = 0;
    }
    if (_spiralRotations !== 0) {
      const lengths: number[] = new Array<number>(10).fill(0);
      const rgap = f((radius - topradius) / 10.0);
      let total = 0;
      for (let x = 0; x < 10; ++x) {
        lengths[x] = f(2.0 * Math.PI * (radius - f(rgap * x)) - rgap / 2.0);
        lengths[x] = f(lengths[x] * (_spiralRotations / 10.0));
        lengths[x] = f(Math.sqrt(f(lengths[x] * lengths[x]) + ((f(BufferHt) / 10.0) * f(BufferHt)) / 10.0));
        total = f(total + lengths[x]);
      }
      for (let x = 0; x < 10; x++) {
        lengths[x] = f(lengths[x] / total);
      }
      let curSeg = 0;
      let lightsInSeg = f(Math.round(f(lengths[0] * BufferHt)));
      let curLightInSeg = 0;
      for (let x = 1; x < BufferHt; x++) {
        if (curLightInSeg >= lightsInSeg) {
          curSeg++;
          curLightInSeg = 0;
          if (curSeg === 9) {
            lightsInSeg = BufferHt - x;
          } else {
            lightsInSeg = f(Math.round(f(lengths[curSeg] * BufferHt)));
          }
        }
        let ang = f((_spiralRotations * 2.0 * Math.PI) / 10.0);
        ang = f(ang / lightsInSeg);
        yPos[x] = f(yPos[x - 1] + BufferHt / 10.0 / lightsInSeg);
        xInc[x] = f(xInc[x - 1] + ang);
        curLightInSeg++;
      }
    }

    const topYoffset = 0.0;
    const ytop = RenderHt - topYoffset;
    const ybot = 0.0;

    for (const n of layout.nodes) {
      for (const c of n.coords) {
        const bufferX = c.bufX;
        const bufferY = c.bufY;
        const angle = StartAngle + bufferX * AngleIncr + xInc[bufferY];
        const xb = radius * Math.sin(angle);
        const xt = topradius * Math.sin(angle);
        const zb = radius * Math.cos(angle);
        const zt = topradius * Math.cos(angle);
        const yb = ybot;
        const yt = ytop;
        let posOnString = 0.5;
        if (BufferHt > 1) {
          posOnString = yPos[bufferY] / (BufferHt - 1.0);
        }
        c.x = f(xb + (xt - xb) * posOnString);
        c.y = f(yb + (yt - yb) * posOnString - RenderHt / 2.0);
        c.z = f(zb + (zt - zb) * posOnString);
      }
    }
  } else {
    const treeScale = _degrees === -1 ? 5.0 : 4.0;
    RenderHt = BufferHt * 2.0;
    const offset = 0.5;
    for (const n of layout.nodes) {
      const CoordCount = n.coords.length;
      if (_degrees === -1) {
        for (let ci = 0; ci < CoordCount; ci++) {
          const c = n.coords[ci];
          const bufferX = c.bufX;
          const bufferY = c.bufY;

          const xt = (bufferX + offset - BufferWi / 2.0) * 0.9;
          const xb = (bufferX + offset - BufferWi / 2.0) * treeScale;
          const h = Math.sqrt(RenderHt * RenderHt + (xt - xb) * (xt - xb));

          let posOnString = 0.5;
          if (BufferHt > 1) {
            posOnString = bufferY / (BufferHt - 1.0);
          }
          let newh = RenderHt * posOnString;
          c.x = f(xb + (xt - xb) * posOnString);
          c.y = f((RenderHt * newh) / h - RenderHt / 2.0);

          posOnString = 0;
          if (BufferHt > 1) {
            posOnString = (bufferY - 0.33) / (BufferHt - 1.0);
          }
          newh = RenderHt * posOnString;
          const cs1: LocalCoord = { ...c };
          cs1.x = f(xb + (xt - xb) * posOnString);
          cs1.y = f((RenderHt * newh) / h - RenderHt / 2.0);
          n.coords.push(cs1);

          posOnString = 1;
          if (BufferHt > 1) {
            posOnString = (bufferY + 0.33) / (BufferHt - 1.0);
          }
          newh = RenderHt * posOnString;
          const cs2: LocalCoord = { ...c };
          cs2.x = f(xb + (xt - xb) * posOnString);
          cs2.y = f((RenderHt * newh) / h - RenderHt / 2.0);
          n.coords.push(cs2);
        }
      } else {
        for (let ci = 0; ci < CoordCount; ci++) {
          const c = n.coords[ci];
          const bufferX = c.bufX;
          const bufferY = c.bufY;
          const xt = (bufferX + offset - BufferWi / 2.0) * 0.9;
          const xb = (bufferX + offset - BufferWi / 2.0) * treeScale;
          let posOnString = 0.5;
          if (BufferHt > 1) {
            posOnString = bufferY / (BufferHt - 1.0);
          }
          c.x = f(xb + (xt - xb) * posOnString);
          c.y = f(RenderHt * posOnString - RenderHt / 2.0);
        }
      }
    }
  }
}

// port of src-core/XmlSerializer/XmlDeserializingModelFactory.cpp:1023 XmlDeserializingModelFactory::DeserializeTree
// and src-core/models/TreeModel.cpp:34 TreeModel::InitModel
// Tree does not support low definition render, so LowDefinition never applies.
export const buildTree: ModelBuilder = (el: XmlElement, ctx: BuildContext): BuiltModel => {
  const cm = readCommonModel(el, ctx);
  const warnings = commonWarnings(el);
  const vMatrix = pugiStr(el, 'StrandDir', 'Vertical') === 'Vertical';
  const p: MatrixParams = { ...readMatrixAttrs(el, cm), vMatrix };
  const firstStrand = pugiInt(el, 'exportFirstStrand', 0) - 1;
  const rotation = pugiFloat(el, 'TreeRotation', 3.0);
  const spiralRotations = pugiFloat(el, 'TreeSpiralRotations', 0.0);
  const botTopRatio = pugiFloat(el, 'TreeBottomTopRatio', 6.0);
  const perspective = pugiFloat(el, 'TreePerspective', 0.2);

  let treeType = 0;
  let degrees = 360;
  const type = pugiStr(el, 'DisplayAs', 'Tree');
  if (type !== 'Tree') {
    // old DisplayAs format: "Tree Flat", "Tree Ribbon", "Tree 360", ...
    const spacePos = type.indexOf(' ');
    if (spacePos >= 0) {
      const token = type.substring(spacePos + 1);
      if (token === 'Flat') {
        treeType = 1;
        degrees = 0;
      } else if (token === 'Ribbon') {
        treeType = 2;
        degrees = -1;
      } else {
        degrees = strtol(token);
      }
    }
  } else {
    treeType = pugiInt(el, 'TreeType', 0);
    degrees = pugiInt(el, 'TreeDegrees', 360);
  }

  const ssc = matrixStringStartChannels(ctx, p);
  const layout = (vMatrix ? initVMatrix : initHMatrix)(p, ssc);

  let coordDegrees = degrees;
  if (treeType === 1) coordDegrees = 0; // Flat
  else if (treeType === 2) coordDegrees = -1; // Ribbon
  setTreeCoord(layout, { degrees: coordDegrees, rotation, spiralRotations, botTopRatio });
  // InitSingleChannelModel only rewrites buffer coordinates afterwards.
  const built = finishBoxedModel(el, ctx, layout.nodes, perspective, warnings);
  // bufferWi strands of bufferHt nodes, up the tree only
  if (vMatrix && !cm.singleNode && firstStrand > 0 && firstStrand < layout.bufferWi) {
    const strand: ExportStrand = [firstStrand * layout.bufferHt, layout.bufferHt, cm.ncc];
    if (cm.hasIndivChans) {
      built.exportStrand = strand;
    } else {
      countFromStrand(built.nodes, strand);
      built.channelCount = channelSpan(built.nodes, ctx.nodeChannels);
    }
  }
  return built;
};
