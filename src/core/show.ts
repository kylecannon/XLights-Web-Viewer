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
import type { ModelSurface } from './geometry/types.ts';
import type { Vec3 } from './math.ts';
import { transformPoint } from './math.ts';
import type { NodeColourPipeline, NodeDecoder } from './color.ts';
import { buildReverseCurve, makeNodeColourPipeline, makeNodeDecoder, strobeLitStandIn } from './color.ts';
import type { FseqFile } from './fseq.ts';
import { msOf } from './timing.ts';
import { discAxes, drawsTransparent } from './draw-order.ts';
import { outputTableRow } from './controller-output.ts';
import type { ControllerOutput } from './controller-output.ts';
import type { DmxDrawModel, DmxMeshLookup } from './dmx/draw.ts';
import { DmxGeometry, drawDmxModel } from './dmx/draw.ts';
import { dmxImageFiles, dmxMeshFiles, dmxServos } from './dmx/model.ts';
import { PanTiltState } from './dmx/movinghead.ts';
import { advHitBox, advMeshReach } from './dmx/movinghead-adv-draw.ts';
import { meshCallsReach } from './dmx/mesh-draw.ts';
import { servo3dHitBox } from './dmx/servo3d-draw.ts';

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
  // Per drawn model (src/core/draw-order.ts): its centre, xyz, which orders
  // the models (before a 2D layout's z is dropped); its place in the
  // preview's list of models, which orders models with the same key; 1 when
  // the transparent program draws it; and its circle-style lights' disc
  // axes, u then v.
  modelCentre: Float32Array;
  modelRank: Uint32Array;
  modelTransparent: Uint8Array;
  modelDisc: Float32Array;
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

// model: the drawn model's index in models (and the batch), or -1 for an
// inactive model, whose lights are not drawn but whose background is;
// centre and rank: where an inactive model's background goes in the
// preview's model order (ShowPixels modelCentre and modelRank); vertices:
// six of x, y, z, u, v in world space, z dropped in a 2D layout.
export interface ShowBackground {
  model: number;
  centre: [number, number, number];
  rank: number;
  name: string;
  file: string;
  vertices: Float32Array;
  brightness: number;
  alpha: number;
}

// A drawn model xLights draws as a picture or as text (Image, Label): it has
// its node but no light. Its node's colour in fillColours is the colour the
// node decodes to, with no dimming curve, strobe or transparency, which is
// what ImageModel reads (Nodes[0]->GetColor, ImageModel.cpp:444).
export interface ShowSurface {
  model: number; // index into Show.models
  node: number; // its node, in the node colour buffer
  // surface.matrix is flattened to z = 0 in a 2D layout, as the lights are
  // (ImageModel.cpp:347 and LabelModel.cpp:166 ScaleViewMatrix(1, 1, 0)).
  surface: ModelSurface;
  stringType: string;
  transparency: number;
  // The world box of the model's square (-0.5..0.5 in x and y at z = 0),
  // for framing and picking it.
  boxMin: Vec3;
  boxMax: Vec3;
}

// The square's corners through the matrix, as a box.
function surfaceBox(matrix: ModelSurface['matrix']): { boxMin: Vec3; boxMax: Vec3 } {
  const boxMin: Vec3 = [Infinity, Infinity, Infinity];
  const boxMax: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const [x, y] of [[-0.5, -0.5], [0.5, -0.5], [-0.5, 0.5], [0.5, 0.5]]) {
    const p = transformPoint(matrix, [x, y, 0]);
    for (let k = 0; k < 3; k++) {
      boxMin[k] = Math.min(boxMin[k], p[k]);
      boxMax[k] = Math.max(boxMax[k], p[k]);
    }
  }
  return { boxMin, boxMax };
}

export interface Show {
  layout: Layout;
  pixels: ShowPixels;
  nodeCount: number;
  // Drawn models, in the layout's order, which is the light batch's and the
  // house preview's model list order; the renderer draws them in the
  // preview's order, sorted again whenever the camera moves
  // (src/core/draw-order.ts).
  models: ShowModel[];
  // Custom models' background images, for the renderer to draw before the
  // model's lights once the image is found (src/web/player.ts).
  backgrounds: ShowBackground[];
  // The drawn models that are a picture or text, in model order.
  surfaces: ShowSurface[];
  // Models with Active="0" whose lights xLights does not draw, though it
  // keeps them in the preview list. A Custom one's background image is still
  // drawn. An inactive Image or Label is not listed: it is drawn as an
  // active one is, and is in models and surfaces.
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
  // The mesh files the DMX models draw (a Moving Head Adv's), as the layout
  // writes them.
  dmxMeshes: string[];
  // Draws every DMX model for one stored frame into g (emptied first).
  // imageReady says whether an image file was found and decoded; ms is the
  // frame's time, as the house preview is given it; meshes gives each mesh
  // file's size once it has loaded. A servo's channel at 0 holds the position
  // of the frame drawn before, and a moving head turns from where the draw
  // before left it, as in xLights.
  fillDmx(frame: Uint8Array, g: DmxGeometry, imageReady: (file: string) => boolean, ms: number, meshes?: DmxMeshLookup | null): void;
  // Per model (as models), the world box a Moving Head Adv's loaded meshes
  // stay inside at any pan and tilt (advMeshReach); undefined for the rest.
  dmxMeshReach(meshes: DmxMeshLookup): ({ min: Vec3; max: Vec3 } | undefined)[];
  // Per model (as models), the world box a Moving Head Adv is clicked by
  // once its size mesh has loaded (advHitBox), which xLights puts in place
  // of its fixed box (ShowModel.box); undefined for the rest.
  dmxHitBoxes(meshes: DmxMeshLookup): ({ min: Vec3; max: Vec3 } | undefined)[];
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
  const drawnRank: number[] = [];
  const inactive: string[] = [];
  const backgrounds: ShowBackground[] = [];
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
  const background = (m: LayoutModel, model: number, rank: number): void => {
    const bg = m.built.background;
    if (bg === undefined) return;
    const vertices = Float32Array.from(bg.vertices);
    if (flat) for (let k = 2; k < vertices.length; k += 5) vertices[k] = 0;
    const c = m.built.placement.centre;
    backgrounds.push({ model, centre: [c[0], c[1], c[2]], rank, name: m.name, file: bg.file, vertices, brightness: bg.brightness, alpha: bg.alpha });
  };
  layout.models.forEach((m, rank) => {
    // ImageModel::DisplayModelOnWindow (ImageModel.cpp:256) and
    // LabelModel::DisplayModelOnWindow (LabelModel.cpp:125) never ask whether
    // the model is active, and ModelPreview::Render (ModelPreview.cpp:1302)
    // sets every listed model's channels and draws it: an inactive Image or
    // Label draws as an active one does.
    if (m.active || m.built.surface !== undefined) {
      drawn.push(m);
      drawnRank.push(rank);
    } else {
      // Model::DisplayModelOnWindow (Model.cpp:3141) returns at once for an
      // inactive model, but CustomModel::DisplayModelOnWindow
      // (CustomModel.cpp:148) has added its background before that.
      inactive.push(m.name);
      background(m, -1, rank);
    }
  });

  let nodeCount = 0;
  let lightCount = 0;
  for (const m of drawn) {
    nodeCount += m.built.nodes.length;
    if (m.built.surface !== undefined) continue; // a picture or text: no lights
    for (const n of m.built.nodes) lightCount += n.coords.length;
  }

  const positions = new Float32Array(lightCount * 3);
  const nodeIndex = new Uint32Array(lightCount);
  const sizePx = new Float32Array(lightCount);
  const style = new Uint8Array(lightCount);
  const modelStart = new Uint32Array(drawn.length);
  const modelCentre = new Float32Array(drawn.length * 3);
  const modelRank = Uint32Array.from(drawnRank);
  const modelTransparent = new Uint8Array(drawn.length);
  const modelDisc = new Float32Array(drawn.length * 6);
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
  const surfaces: ShowSurface[] = [];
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

  let node = 0;
  let light = 0;
  for (let mi = 0; mi < drawn.length; mi++) {
    const m = drawn[mi];
    const surface = m.built.surface;
    for (const w of m.built.warnings) warnings.push(`${m.name}: ${w}`);
    const curveWarnings: string[] = [];
    // A picture reads its node's colour as decoded: no curve (ImageModel.cpp:444).
    const curve = surface !== undefined ? null : buildReverseCurve(m.dimmingCurve, m.modelBrightness, undefined, curveWarnings);
    for (const w of curveWarnings) warnings.push(`${m.name}: ${w}`);
    modelStart[mi] = light;
    const place = m.built.placement;
    modelCentre.set(place.centre, mi * 3);
    modelTransparent[mi] = drawsTransparent(m) ? 1 : 0;
    discAxes(place.matrix, place.span, flat, modelDisc, mi * 6);
    background(m, mi, drawnRank[mi]);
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
      // A picture's node: no strobe and no transparency either; the model's
      // transparency becomes the picture's alpha instead (ShowSurface).
      const pipeline =
        surface !== undefined
          ? { ...makeNodeColourPipeline(spec, null, 0, 0), strobe: false }
          : makeNodeColourPipeline(spec, curve, m.transparency, m.blackTransparency);
      const kind = { pipeline, span, row };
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

      for (const c of surface === undefined ? n.coords : []) {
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
          model: mi,
          spec,
          transparency: m.transparency,
          blackTransparency: m.blackTransparency,
          pixelStyle: m.pixelStyle,
          servos: dmxServos(spec).map((sv) => sv.fresh()),
          panTilt: spec.kind === 'movingHead' || spec.kind === 'movingHeadAdv' ? new PanTiltState() : null,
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
    if (surface !== undefined) {
      const matrix = Float64Array.from(surface.matrix);
      if (flat) for (const k of [2, 6, 10, 14]) matrix[k] = 0; // zero the z row: ScaleViewMatrix(1, 1, 0)
      surfaces.push({
        model: models.length - 1,
        node: firstNode,
        surface: { ...surface, matrix },
        stringType: m.stringType,
        transparency: m.transparency,
        ...surfaceBox(matrix),
      });
    }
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
  function fillDmx(frame: Uint8Array, g: DmxGeometry, imageReady: (file: string) => boolean, ms: number, meshes: DmxMeshLookup | null = null): void {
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
      drawDmxModel(g, d.model, d.red, d.rgb, layout.is3d, imageReady, ms, meshes);
    }
  }
  const dmxImages = [...new Set(dmx.flatMap((d) => dmxImageFiles(d.model.spec)))];
  const dmxMeshes = [...new Set(dmx.flatMap((d) => dmxMeshFiles(d.model.spec)))];
  const dmxMeshReach = (meshes: DmxMeshLookup): ({ min: Vec3; max: Vec3 } | undefined)[] => {
    const out: ({ min: Vec3; max: Vec3 } | undefined)[] = models.map(() => undefined);
    for (const d of dmx) {
      const spec = d.model.spec;
      let reach: { min: Vec3; max: Vec3 } | null = null;
      if (spec.kind === 'movingHeadAdv') reach = advMeshReach(spec, meshes, layout.is3d);
      else if (spec.kind === 'servo3d' || spec.kind === 'skull') {
        // Where its meshes sit with every channel at 0 and with every
        // channel at 255 (each servo at either end of its travel), drawn
        // with servos of its own so the show's are not moved. A servo
        // between the ends can reach past both.
        for (const value of [0, 255]) {
          const own: DmxDrawModel = { ...d.model, servos: dmxServos(spec).map((sv) => sv.fresh()) };
          const nodes = new Uint8Array(d.red.length).fill(value);
          const drawn = drawDmxModel(new DmxGeometry(), own, nodes, new Uint8Array(d.rgb.length).fill(value), layout.is3d, () => false, 0, meshes);
          const r = meshCallsReach(drawn.solid, meshes);
          if (r === null) continue;
          reach = reach === null ? r : { min: r.min.map((v, k) => Math.min(v, (reach as { min: Vec3 }).min[k])) as Vec3, max: r.max.map((v, k) => Math.max(v, (reach as { max: Vec3 }).max[k])) as Vec3 };
        }
      }
      if (reach !== null) out[d.model.model] = flatBox(reach, !layout.is3d);
    }
    return out;
  };
  const dmxHitBoxes = (meshes: DmxMeshLookup): ({ min: Vec3; max: Vec3 } | undefined)[] => {
    const out: ({ min: Vec3; max: Vec3 } | undefined)[] = models.map(() => undefined);
    for (const d of dmx) {
      const spec = d.model.spec;
      let hit: { min: Vec3; max: Vec3 } | null = null;
      if (spec.kind === 'movingHeadAdv') hit = advHitBox(spec, meshes, d.red.length, layout.is3d);
      else if (spec.kind === 'servo3d') hit = servo3dHitBox(spec, meshes, d.red.length, layout.is3d);
      if (hit !== null) out[d.model.model] = flatBox(hit, !layout.is3d);
    }
    return out;
  };

  return {
    layout,
    pixels: { positions, nodeIndex, sizePx, style, nodeCount, modelStart, outputRow, outputTable, modelCentre, modelRank, modelTransparent, modelDisc },
    nodeCount,
    models,
    backgrounds,
    surfaces,
    inactive,
    notStored: models.filter((s) => s.channels > 0 && s.unstoredChannels === s.channels),
    partlyStored: models.filter((s) => s.unstoredChannels > 0 && s.unstoredChannels < s.channels),
    warnings,
    fillColours,
    dmxModels: dmx.map((d) => d.model.name),
    dmxImages,
    dmxMeshes,
    fillDmx,
    dmxMeshReach,
    dmxHitBoxes,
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
