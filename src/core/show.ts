// From a rendered sequence (.fseq) and the layout it was rendered for to what
// the page draws: the Layout, one PixelBatch for the renderer, and a per-frame
// function that turns a stored frame into one RGBA colour per node.
//
// The colour of a node follows the per-node loop of
// src-core/models/Model.cpp:3137 Model::DisplayModelOnWindow (colour loop at
// :3389): the node's channels are read from the frame, decoded by its node
// class, reversed through the model's dimming curve, blacked out when a strobe
// is unlit, and given the model's transparency (src/core/color.ts
// makeNodeColourPipeline does those steps). xLights reads the node's channels
// from the full channel buffer of the open sequence. That buffer is calloc'd
// (src-core/render/SequenceData.cpp:301) and src-core/render/FSEQFile.cpp:782
// UncompressedFrameData::readFrame memcpys only the stored ranges into it, so a
// channel the .fseq does not store stays 0 unless xLights renders it again.
// Here such a channel reads as 0, and a model with no stored channels shows
// black, with its black transparency.
//
// Browser-safe: no node: imports.

import type { XmlElement } from './xml.ts';
import { parseXml } from './xml.ts';
import type { Layout, LayoutModel } from './layout.ts';
import { loadLayout } from './layout.ts';
import { BUILDERS } from './geometry/index.ts';
import type { NodeColourPipeline } from './color.ts';
import { buildReverseCurve, makeNodeColourPipeline, makeNodeDecoder, strobeLitStandIn } from './color.ts';
import type { FseqFile } from './fseq.ts';
import { msOf } from './timing.ts';
import { outputLightRow, outputTableRow } from './controller-output.ts';
import type { ControllerOutput } from './controller-output.ts';

// The renderer's light batch (src/web/renderer.ts PixelBatch). Repeated here so
// that src/core does not import from src/web; the shapes are identical.
export interface ShowPixels {
  positions: Float32Array; // xyz per light, world space
  nodeIndex: Uint32Array; // per light, index into the node colour buffer
  sizePx: Float32Array; // per light, the model's PixelSize
  style: Uint8Array; // per light, the model's pixel style (Antialias)
  nodeCount: number;
  modelStart: Uint32Array; // index of the first light of each drawn model
  // Cinematic look: per light, its row in outputTable (src/core/controller-output.ts
  // outputTableRow); rows are shared by models with the same brightness, gamma,
  // bulb colour and dimming curve.
  outputRow: Uint32Array;
  outputTable: Float32Array; // 256 * 4 floats per row
}

// The part of an FseqFile a show needs to map channels to stored bytes.
export interface StoredChannels {
  storedOffset(absChannel: number): number; // index into a stored frame, -1 when not stored
}

export interface ShowModel {
  name: string;
  xlId: string; // LayoutModel.xlId: '' when the layout has none
  displayAs: string;
  startChannel: number; // 0-based absolute
  channels: number; // distinct channels the model's nodes cover
  unstoredChannels: number; // of those, how many this sequence does not store
  firstNode: number;
  nodeCount: number;
  firstLight: number;
  lightCount: number;
  output: ControllerOutput; // the brightness and gamma its controller applies
}

export interface Show {
  layout: Layout;
  pixels: ShowPixels;
  nodeCount: number;
  // Drawn models, in draw order (the house preview's model order).
  models: ShowModel[];
  // Models with Active="0": xLights keeps them in the preview list but does not draw them.
  inactive: string[];
  // Drawn models none of whose channels are stored in this sequence (drawn black).
  notStored: ShowModel[];
  // Drawn models some, but not all, of whose channels are stored.
  partlyStored: ShowModel[];
  // Builder and dimming-curve warnings, prefixed with the model name.
  warnings: string[];
  // Fills out[node * 4 .. +3] with r, g, b, alpha for every node from one stored
  // frame. frameIndex drives the strobe stand-in. Synchronous and allocation-free.
  fillColours(frame: Uint8Array, frameIndex: number, out: Uint8Array): void;
  // How many of the nodes drawn (nodeCount) are on in one stored frame: a node
  // is on when any of its channels in the frame is above 0. This reads the raw
  // sequence bytes, before the dimming curve, the strobe stand-in and
  // transparency, so it matches what the sequence sends, not what is drawn.
  // Channels the sequence does not store read as 0. Allocation-free.
  countOn(frame: Uint8Array): number;
  // The light the colour buffer fillColours filled gives, as the controllers
  // drive it, as a share (0..1) of the display's full light: every channel the
  // sequence can send at 255, through the same pipeline (white for RGB nodes,
  // the bulb colour for custom-colour ones). Per node the light is what the
  // cinematic look draws with controller brightness on: each displayed byte back
  // through the model's dimming curve, then the controller's brightness and
  // gamma (outputTableRow), times the node's alpha (Transparency and the strobe
  // stand-in, as drawn), the channels weighted by LUMA. Every node counts
  // alike, whatever its size on screen. Table lookups only, allocation-free.
  lightOutput(colours: Uint8Array): number;
  // The display's full light as above, as a share of the same with every
  // controller at 100% and gamma 1.0: how far controller brightness holds the
  // display below what its pixels can give (0..1; 1 with no light).
  lightCeiling: number;
}

// Parses the two layout files and loads them through the registered builders.
export function loadShowLayout(rgbeffectsXml: string, networksXml?: string): Layout {
  const rgb = parseXml(rgbeffectsXml);
  const net: XmlElement | undefined = networksXml === undefined ? undefined : parseXml(networksXml);
  return loadLayout(rgb, net, BUILDERS);
}

function clampStyle(s: number): number {
  return s >= 0 && s <= 3 ? s | 0 : 1;
}

// Builds the light batch and the colour function for a layout against the
// channels a sequence stores.
export function buildShow(layout: Layout, stored: StoredChannels): Show {
  const drawn: LayoutModel[] = [];
  const inactive: string[] = [];
  for (const m of layout.models) {
    // Model::DisplayModelOnWindow returns at once for an inactive model.
    if (m.active) drawn.push(m);
    else inactive.push(m.name);
  }

  let nodeCount = 0;
  let lightCount = 0;
  for (const m of drawn) {
    nodeCount += m.built.nodes.length;
    for (const n of m.built.nodes) lightCount += n.coords.length;
  }

  const positions = new Float32Array(lightCount * 3);
  const nodeIndex = new Uint32Array(lightCount);
  const sizePx = new Float32Array(lightCount);
  const style = new Uint8Array(lightCount);
  const modelStart = new Uint32Array(drawn.length);
  const outputRow = new Uint32Array(lightCount);
  const rowKeys = new Map<string, number>();
  const rowFill: ((out: Float32Array) => void)[] = [];
  const lightRows: Float64Array[] = []; // per output row, the lightOutput table
  const modelLightRow: number[] = []; // per drawn model, its row
  // lightOutput's 100%, and the same at 100% and gamma 1.0 for lightCeiling.
  const openRows = new Map<string, Float64Array>();
  const open = { brightness: 100, gamma: 1 };
  const fullColour = new Uint8Array(4);
  let lightFull = 0;
  let lightOpen = 0;
  // One node's light from its lightOutput table and its r, g, b, alpha.
  const nodeLight = (t: Float64Array, c: Uint8Array, i = 0): number => ((t[c[i]] + t[256 + c[i + 1]] + t[512 + c[i + 2]]) * c[i + 3]) / 255;

  // Per node: where its bytes start in a stored frame, or -(1 + slow index)
  // when the bytes the decoder reads are not one contiguous stored run.
  const srcOffset = new Int32Array(nodeCount);
  const slowChannels: number[] = []; // per slow node, readSpan stored offsets (-1 = not stored)
  const slowStart: number[] = [];
  let maxSpan = 1;

  // For countOn: per node, where the stored bytes of all its channels start
  // (every channel the model gives a node, not only those the colour reads),
  // or -(1 + n) when they are not one run, n indexing onSlowStart.
  const onAt = new Int32Array(nodeCount);
  const onSlowChannels: number[] = [];
  const onSlowStart: number[] = [];
  const onSpans: number[] = [];

  const pipelines: NodeColourPipeline[] = [];
  const spans: number[] = [];
  const modelNodeStart = new Uint32Array(drawn.length + 1);
  const models: ShowModel[] = [];
  const warnings: string[] = [];

  let node = 0;
  let light = 0;
  for (let mi = 0; mi < drawn.length; mi++) {
    const m = drawn[mi];
    for (const w of m.built.warnings) warnings.push(`${m.name}: ${w}`);
    const curveWarnings: string[] = [];
    const curve = buildReverseCurve(m.dimmingCurve, m.modelBrightness, undefined, curveWarnings);
    for (const w of curveWarnings) warnings.push(`${m.name}: ${w}`);
    const spec = {
      stringType: m.stringType,
      rgbwHandling: m.rgbwHandling,
      customColor: m.customColor,
      superStringColours: m.superStringColours,
    };
    const decoder = makeNodeDecoder(spec);
    const span = decoder.readSpan;
    const bulb = decoder.bulbColour;
    if (span > maxSpan) maxSpan = span;
    pipelines.push(makeNodeColourPipeline(spec, curve, m.transparency, m.blackTransparency));
    spans.push(span);
    const cpn = Math.max(1, m.channelsPerNode);
    onSpans.push(cpn);
    modelNodeStart[mi] = node;
    modelStart[mi] = light;

    const o = m.output;
    const curveKey = curve === null ? '' : `${curve.forward.r.join(',')}|${curve.forward.g.join(',')}|${curve.forward.b.join(',')}`;
    const bulbKey = bulb === null ? '' : bulb.join(',');
    const key = `${o.brightness}|${o.gamma}|${bulbKey}|${curveKey}`;
    let row = rowKeys.get(key);
    if (row === undefined) {
      row = rowFill.length;
      rowKeys.set(key, row);
      const r = row;
      rowFill.push((out) => outputTableRow(out, r, o, curve, bulb));
      lightRows.push(outputLightRow(o, curve, bulb));
    }
    modelLightRow.push(row);
    let openRow = openRows.get(`${bulbKey}|${curveKey}`);
    if (openRow === undefined) {
      openRow = outputLightRow(open, curve, bulb);
      openRows.set(`${bulbKey}|${curveKey}`, openRow);
    }
    const fullTable = lightRows[row];
    const fullBytes = new Uint8Array(Math.max(span, 1));

    const covered = new Set<number>();
    const firstNode = node;
    const firstLight = light;
    const ps = m.pixelSize;
    const st = clampStyle(m.pixelStyle);
    for (const n of m.built.nodes) {
      const abs = m.startChannel + n.offset;
      for (let k = 0; k < m.channelsPerNode; k++) covered.add(abs + k);

      const base = stored.storedOffset(abs);
      let contiguous = base >= 0;
      for (let k = 1; contiguous && k < span; k++) {
        if (stored.storedOffset(abs + k) !== base + k) contiguous = false;
      }
      // lightOutput's 100% for this node: every channel the sequence stores at
      // 255 (one it does not store stays 0, as fillColours reads it), shown as
      // fillColours shows it.
      for (let k = 0; k < span; k++) fullBytes[k] = stored.storedOffset(abs + k) >= 0 ? 255 : 0;
      pipelines[mi].colour(fullBytes, 0, fullColour, 0, true);
      lightFull += nodeLight(fullTable, fullColour);
      lightOpen += nodeLight(openRow, fullColour);
      const onBase = stored.storedOffset(abs);
      let onRun = onBase >= 0;
      for (let k = 1; onRun && k < cpn; k++) {
        if (stored.storedOffset(abs + k) !== onBase + k) onRun = false;
      }
      if (onRun) {
        onAt[node] = onBase;
      } else {
        onAt[node] = -1 - onSlowStart.length;
        onSlowStart.push(onSlowChannels.length);
        for (let k = 0; k < cpn; k++) onSlowChannels.push(stored.storedOffset(abs + k));
      }

      if (contiguous) {
        srcOffset[node] = base;
      } else {
        srcOffset[node] = -1 - slowStart.length;
        slowStart.push(slowChannels.length);
        for (let k = 0; k < span; k++) slowChannels.push(stored.storedOffset(abs + k));
      }

      for (const c of n.coords) {
        positions[light * 3] = c[0];
        positions[light * 3 + 1] = c[1];
        positions[light * 3 + 2] = c[2];
        nodeIndex[light] = node;
        sizePx[light] = ps;
        style[light] = st;
        outputRow[light] = row;
        light++;
      }
      node++;
    }
    let unstored = 0;
    for (const c of covered) if (stored.storedOffset(c) < 0) unstored++;
    models.push({
      name: m.name,
      xlId: m.xlId,
      displayAs: m.displayAs,
      startChannel: m.startChannel,
      channels: covered.size,
      unstoredChannels: unstored,
      firstNode,
      nodeCount: node - firstNode,
      firstLight,
      lightCount: light - firstLight,
      output: o,
    });
  }
  modelNodeStart[drawn.length] = node;
  const outputTable = new Float32Array(Math.max(1, rowFill.length) * 256 * 4);
  for (const fill of rowFill) fill(outputTable);

  const slowTable = Int32Array.from(slowChannels);
  const slowAt = Int32Array.from(slowStart);
  const scratch = new Uint8Array(maxSpan);

  function fillColours(frame: Uint8Array, frameIndex: number, out: Uint8Array): void {
    for (let mi = 0; mi < pipelines.length; mi++) {
      const p = pipelines[mi];
      const span = spans[mi];
      const end = modelNodeStart[mi + 1];
      for (let n = modelNodeStart[mi]; n < end; n++) {
        const lit = p.strobe ? strobeLitStandIn(frameIndex, n) : true;
        const src = srcOffset[n];
        if (src >= 0) {
          p.colour(frame, src, out, n * 4, lit);
        } else {
          const at = slowAt[-1 - src];
          for (let k = 0; k < span; k++) {
            const o = slowTable[at + k];
            scratch[k] = o >= 0 && o < frame.length ? frame[o] : 0;
          }
          p.colour(scratch, 0, out, n * 4, lit);
        }
      }
    }
  }

  const onSlowTable = Int32Array.from(onSlowChannels);
  const onSlowAt = Int32Array.from(onSlowStart);

  function countOn(frame: Uint8Array): number {
    let on = 0;
    const len = frame.length;
    for (let mi = 0; mi < onSpans.length; mi++) {
      const cpn = onSpans[mi];
      const end = modelNodeStart[mi + 1];
      for (let n = modelNodeStart[mi]; n < end; n++) {
        const at = onAt[n];
        if (at >= 0) {
          const stop = Math.min(at + cpn, len);
          for (let o = at; o < stop; o++) {
            if (frame[o] > 0) {
              on++;
              break;
            }
          }
        } else {
          const from = onSlowAt[-1 - at];
          for (let k = 0; k < cpn; k++) {
            const o = onSlowTable[from + k];
            if (o >= 0 && o < len && frame[o] > 0) {
              on++;
              break;
            }
          }
        }
      }
    }
    return on;
  }

  function lightOutput(colours: Uint8Array): number {
    if (!(lightFull > 0)) return 0;
    let sum = 0;
    for (let mi = 0; mi < modelLightRow.length; mi++) {
      const t = lightRows[modelLightRow[mi]];
      const end = modelNodeStart[mi + 1];
      for (let n = modelNodeStart[mi]; n < end; n++) sum += nodeLight(t, colours, n * 4);
    }
    // Above 1 only when a byte below full gives more light than full does.
    return Math.min(1, sum / lightFull);
  }

  return {
    layout,
    pixels: { positions, nodeIndex, sizePx, style, nodeCount, modelStart, outputRow, outputTable },
    nodeCount,
    models,
    inactive,
    notStored: models.filter((s) => s.channels > 0 && s.unstoredChannels === s.channels),
    partlyStored: models.filter((s) => s.unstoredChannels > 0 && s.unstoredChannels < s.channels),
    warnings,
    fillColours,
    countOn,
    lightOutput,
    lightCeiling: lightOpen > 0 ? Math.min(1, lightFull / lightOpen) : 1,
  };
}

// The sequence frame shown at a clock time: floor(time in ms / stepMs),
// clamped to the sequence. msOf keeps a time made from integer ms on its frame.
export function frameAt(timeSeconds: number, stepMs: number, frameCount: number): number {
  if (frameCount <= 0) return 0;
  const f = Math.floor(msOf(timeSeconds) / stepMs);
  if (!(f > 0)) return 0;
  return f >= frameCount ? frameCount - 1 : f;
}

export type EmbeddedText =
  | { kind: 'absent' }
  | { kind: 'text'; text: string }
  | { kind: 'compressed' }; // zstd and no decompressor was given

const ZSTD_MAGIC = [0x28, 0xb5, 0x2f, 0xfd];

function isZstd(b: Uint8Array): boolean {
  return b.length >= 4 && b[0] === ZSTD_MAGIC[0] && b[1] === ZSTD_MAGIC[1] && b[2] === ZSTD_MAGIC[2] && b[3] === ZSTD_MAGIC[3];
}

// Reads an embedded file (XR = xlights_rgbeffects.xml, XN = xlights_networks.xml,
// XS = the .xsq) from the .fseq. xLights writes these zstd-compressed
// (FSEQFileIO zstdCompress); the browser has no zstd, so without a
// decompressor (Node passes src/node/decoder.ts decompressEmbedded) a
// compressed blob reports 'compressed'.
export async function embeddedText(
  fseq: FseqFile,
  code: string,
  decompress?: (blob: Uint8Array) => Uint8Array,
): Promise<EmbeddedText> {
  const blob = await fseq.readEmbedded(code);
  if (blob === undefined || blob.length === 0) return { kind: 'absent' };
  let bytes = blob;
  if (isZstd(blob)) {
    if (decompress === undefined) return { kind: 'compressed' };
    bytes = decompress(blob);
  }
  let end = bytes.indexOf(0);
  if (end < 0) end = bytes.length;
  return { kind: 'text', text: new TextDecoder().decode(bytes.subarray(0, end)) };
}
