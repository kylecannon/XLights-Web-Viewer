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
import { nodeChannel } from './geometry/types.ts';
import type { NodeColourPipeline, NodeDecoder } from './color.ts';
import { buildReverseCurve, makeNodeColourPipeline, makeNodeDecoder, strobeLitStandIn } from './color.ts';
import type { FseqFile } from './fseq.ts';
import { msOf } from './timing.ts';
import { outputTableRow } from './controller-output.ts';
import type { ControllerOutput } from './controller-output.ts';
import type { DmxDrawModel, DmxGeometry } from './dmx/draw.ts';
import { drawDmxModel } from './dmx/draw.ts';
import { dmxImageFiles } from './dmx/model.ts';
import type { Vec3 } from './math.ts';

// A model's box as its lights are placed: z 0 in a 2D layout.
function flatBox(b: { min: Vec3; max: Vec3 }, flat: boolean): { min: Vec3; max: Vec3 } {
  const z = (v: Vec3): Vec3 => [v[0], v[1], flat ? 0 : v[2]];
  return { min: z(b.min), max: z(b.max) };
}

// The renderer's light batch (src/web/renderer.ts PixelBatch). Repeated here so
// that src/core does not import from src/web; the shapes are identical.
export interface ShowPixels {
  positions: Float32Array; // xyz per light, world space
  nodeIndex: Uint32Array; // per light, index into the node colour buffer
  sizePx: Float32Array; // per light, the model's PixelSize
  style: Uint8Array; // per light, the model's pixel style (Antialias), or LIGHT_SHAPE
  nodeCount: number;
  modelStart: Uint32Array; // index of the first light of each drawn model
  // Cinematic look: per light, its row in outputTable (src/core/controller-output.ts
  // outputTableRow); rows are shared by models with the same brightness, gamma,
  // bulb colour and dimming curve.
  outputRow: Uint32Array;
  outputTable: Float32Array; // 256 * 4 floats per row
}

// The style of a light that is not drawn as a light: a DMX model's node,
// which its model's shape stands in for (Show.fillDmx). It still places the
// model for picking, framing and its outline.
export const LIGHT_SHAPE = 4;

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
  // BuiltModel.box (a DMX model's fixed selection box), z 0 in a 2D layout as
  // its lights are: picking, outlining and flying to the model use it with
  // its lights.
  box?: { min: Vec3; max: Vec3 };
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
  // The drawn DMX models, in draw order: what they draw comes from fillDmx.
  dmxModels: string[];
  // The image files the DMX models draw, as the layout writes them.
  dmxImages: string[];
  // Draws every DMX model for one stored frame into g (emptied first).
  // imageReady says whether an image file was found and decoded. A servo's
  // channel at 0 holds the position of the frame drawn before, as in xLights.
  fillDmx(frame: Uint8Array, g: DmxGeometry, imageReady: (file: string) => boolean): void;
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

  // Per node: where its bytes start in a stored frame, or -(1 + slow index)
  // when the bytes the decoder reads are not one contiguous stored run.
  const srcOffset = new Int32Array(nodeCount);
  const slowChannels: number[] = []; // per slow node, readSpan stored offsets (-1 = not stored)
  const slowStart: number[] = [];
  let maxSpan = 1;

  // One colour pipeline per run of nodes that decode alike: a model is one
  // run, and a model with its own colour per node (Channel Block) is one run
  // per change of colour. runNodeStart[r] is run r's first node, and the
  // last entry is the node count.
  const pipelines: NodeColourPipeline[] = [];
  const spans: number[] = [];
  const runNodeStart: number[] = [];
  const models: ShowModel[] = [];
  const warnings: string[] = [];
  // The DMX models: what each draws with, how a node reads its bytes, and per
  // node where each of those bytes is in a stored frame (-1: not stored, read
  // as 0).
  interface DmxEntry {
    model: DmxDrawModel;
    decoder: NodeDecoder;
    at: Int32Array; // node k's byte j at at[k * decoder.readSpan + j]
    red: Uint8Array;
    rgb: Uint8Array;
  }
  const dmx: DmxEntry[] = [];

  // A 2D layout's lights all go on z = 0. xLights draws it through an
  // orthographic projection, which drops z, and only boxed and poly-point
  // models zero it themselves: two- and three-point models (lines, arches)
  // keep their WorldPosZ and z2. The viewer's perspective camera would draw
  // those nearer or further than the rest, so z goes here, and a camera
  // looking straight down -z then places every light where xLights' 2D
  // preview does, up to scale.
  // port of src-ui-wx/layout/ModelPreview.cpp:1764 StartDrawing (2D ProjMatrix glm::ortho, at :1823)
  // and src-core/models/PolyPointScreenLocation.cpp:139 PrepareToDraw (z zeroed when !is_3d, at :160)
  const flat = !layout.is3d;

  let node = 0;
  let light = 0;
  for (let mi = 0; mi < drawn.length; mi++) {
    const m = drawn[mi];
    for (const w of m.built.warnings) warnings.push(`${m.name}: ${w}`);
    const curveWarnings: string[] = [];
    const curve = buildReverseCurve(m.dimmingCurve, m.modelBrightness, undefined, curveWarnings);
    for (const w of curveWarnings) warnings.push(`${m.name}: ${w}`);
    modelStart[mi] = light;
    const o = m.output;
    const curveKey = curve === null ? '' : `${curve.forward.r.join(',')}|${curve.forward.g.join(',')}|${curve.forward.b.join(',')}`;

    // The pipeline, read span and output row for nodes of one custom colour.
    interface NodeKind {
      pipeline: NodeColourPipeline;
      span: number;
      row: number;
    }
    const kinds = new Map<string, NodeKind>();
    const kindFor = (customColor: string): NodeKind => {
      const known = kinds.get(customColor);
      if (known !== undefined) return known;
      const spec = {
        stringType: m.stringType,
        rgbwHandling: m.rgbwHandling,
        customColor,
        superStringColours: m.superStringColours,
      };
      const decoder = makeNodeDecoder(spec);
      const span = decoder.readSpan;
      const bulb = decoder.bulbColour;
      if (span > maxSpan) maxSpan = span;
      const bulbKey = bulb === null ? '' : bulb.join(',');
      const key = `${o.brightness}|${o.gamma}|${bulbKey}|${curveKey}`;
      let row = rowKeys.get(key);
      if (row === undefined) {
        row = rowFill.length;
        rowKeys.set(key, row);
        const r = row;
        rowFill.push((out) => outputTableRow(out, r, o, curve, bulb));
      }
      const kind = { pipeline: makeNodeColourPipeline(spec, curve, m.transparency, m.blackTransparency), span, row };
      kinds.set(customColor, kind);
      return kind;
    };

    const covered = new Set<number>();
    const firstNode = node;
    const firstLight = light;
    const ps = m.pixelSize;
    const st = m.built.dmx !== undefined ? LIGHT_SHAPE : clampStyle(m.pixelStyle);
    let runKind: NodeKind | undefined;
    for (let ni = 0; ni < m.built.nodes.length; ni++) {
      const n = m.built.nodes[ni];
      const kind = kindFor(m.nodeColours?.[ni] ?? m.customColor);
      if (kind !== runKind) {
        runKind = kind;
        pipelines.push(kind.pipeline);
        spans.push(kind.span);
        runNodeStart.push(node);
      }
      const span = kind.span;
      const row = kind.row;
      const abs = nodeChannel(m.startChannel, n);
      for (let k = 0; k < m.channelsPerNode; k++) covered.add(abs + k);

      const base = stored.storedOffset(abs);
      let contiguous = base >= 0;
      for (let k = 1; contiguous && k < span; k++) {
        if (stored.storedOffset(abs + k) !== base + k) contiguous = false;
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
        positions[light * 3 + 2] = flat ? 0 : c[2];
        nodeIndex[light] = node;
        sizePx[light] = ps;
        style[light] = st;
        outputRow[light] = row;
        light++;
      }
      node++;
    }
    const spec = m.built.dmx;
    if (spec !== undefined) {
      const decoder = makeNodeDecoder(
        { stringType: spec.stringType, rgbwHandling: m.rgbwHandling, customColor: m.customColor, superStringColours: [] },
        true,
      );
      const count = m.built.nodes.length;
      const span = decoder.readSpan;
      const at = new Int32Array(count * span);
      for (let ni = 0; ni < count; ni++) {
        const abs = nodeChannel(m.startChannel, m.built.nodes[ni]);
        for (let j = 0; j < span; j++) at[ni * span + j] = stored.storedOffset(abs + j);
      }
      dmx.push({
        model: {
          name: m.name,
          spec,
          transparency: m.transparency,
          blackTransparency: m.blackTransparency,
          pixelStyle: m.pixelStyle,
          servos: spec.kind === 'servo' ? spec.servos.map((sv) => sv.fresh()) : [],
        },
        decoder,
        at,
        red: new Uint8Array(count),
        rgb: new Uint8Array(count * 3),
      });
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
      ...(m.built.box === undefined ? {} : { box: flatBox(m.built.box, flat) }),
    });
  }
  runNodeStart.push(node);
  const runStart = Uint32Array.from(runNodeStart);
  const outputTable = new Float32Array(Math.max(1, rowFill.length) * 256 * 4);
  for (const fill of rowFill) fill(outputTable);

  const slowTable = Int32Array.from(slowChannels);
  const slowAt = Int32Array.from(slowStart);
  const scratch = new Uint8Array(maxSpan);

  function fillColours(frame: Uint8Array, frameIndex: number, out: Uint8Array): void {
    for (let r = 0; r < pipelines.length; r++) {
      const p = pipelines[r];
      const span = spans[r];
      const end = runStart[r + 1];
      for (let n = runStart[r]; n < end; n++) {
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

  // port of src-ui-wx/layout/ModelPreview.cpp:1302 ModelPreview::Render (frame
  // data): each node set from the frame (SetNodeChannelValues), then
  // DisplayModelOnWindow with no override colour.
  const dmxBytes = new Uint8Array(Math.max(1, ...dmx.map((d) => d.decoder.readSpan)));
  const dmxColour = new Uint8Array(3);
  function fillDmx(frame: Uint8Array, g: DmxGeometry, imageReady: (file: string) => boolean): void {
    g.reset();
    for (const d of dmx) {
      const span = d.decoder.readSpan;
      for (let k = 0; k < d.red.length; k++) {
        for (let j = 0; j < span; j++) {
          const o = d.at[k * span + j];
          dmxBytes[j] = o >= 0 && o < frame.length ? frame[o] : 0;
        }
        d.decoder.decode(dmxBytes, 0, dmxColour);
        d.rgb[k * 3] = dmxColour[0];
        d.rgb[k * 3 + 1] = dmxColour[1];
        d.rgb[k * 3 + 2] = dmxColour[2];
        d.red[k] = dmxColour[0];
      }
      drawDmxModel(g, d.model, d.red, d.rgb, layout.is3d, imageReady);
    }
  }
  const dmxImages = [...new Set(dmx.flatMap((d) => dmxImageFiles(d.model.spec)))];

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
    dmxModels: dmx.map((d) => d.model.name),
    dmxImages,
    fillDmx,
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
