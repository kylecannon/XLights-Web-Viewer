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
import type { ControllerInfo, Layout, LayoutModel } from './layout.ts';
import { loadLayout, reworkedControllers } from './layout.ts';
import { BUILDERS } from './geometry/index.ts';
import { nodeChannel } from './geometry/types.ts';
import type { ModelSurface } from './geometry/types.ts';
import type { Mat4, Vec3 } from './math.ts';
import { mat4Identity, mat4Multiply, transformPoint } from './math.ts';
import type { MotionLink } from './motion.ts';
import { composeMotion, resolveMotionChains } from './motion.ts';
import { dmxMotionParts, dmxPartMotion } from './dmx/motion-parts.ts';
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
import type { DmxSpec } from './dmx/model.ts';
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
  // the transparent program draws it; its circle-style lights' disc axes, u
  // then v; and its matrix, model to world.
  modelCentre: Float32Array;
  modelRank: Uint32Array;
  modelTransparent: Uint8Array;
  modelDisc: Float32Array;
  modelMatrix: Mat4[];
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
  // the lowest and the highest of them, 0-based: more apart than channels when
  // its strings start on channels of their own
  channelRange: [number, number];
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

// "channels 1–24", or "24 of channels 1–312" for a model with channels
// between its strings that are not its own.
export function formatChannels({ channels, channelRange: [first, last] }: Pick<ShowModel, 'channels' | 'channelRange'>): string {
  return `${last - first < channels ? '' : `${channels} of `}channels ${first + 1}–${last + 1}`;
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

// Where the models that follow a moving part of another model (MotionParent,
// src/core/motion.ts) are drawn on the frame Show.fillDmx drew last: each
// array as the renderer's own for the same thing, for the followers only.
// A follower whose part is still gets its saved place. The layout of the
// arrays is fixed for the show; fillDmx writes their values, and only for a
// follower whose motion changed.
export interface ShowMotion {
  // Goes up whenever fillDmx moves a follower from where the last fill left
  // it; lightVersion and modelVersion say which, so a frame that moves
  // nothing costs the renderer nothing.
  version: number;
  // Light ranges of ShowPixels (first light, light count, in pairs) and
  // their positions, xyz each in range order, z 0 in a 2D layout; per
  // range, the version it last moved at.
  lightRanges: Uint32Array;
  lights: Float32Array;
  lightVersion: Uint32Array;
  // Drawn models (Show.models index) and their circle lights' disc axes,
  // six each, as ShowPixels.modelDisc holds them.
  discModels: Uint32Array;
  disc: Float32Array;
  // Image and Label models (Show.models index) and the matrix each is drawn
  // through, 16 each, as ShowSurface.surface.matrix (z row zeroed in 2D).
  surfaceModels: Uint32Array;
  surfaceMatrices: Float64Array;
  // Custom backgrounds (ShowBackground.rank) and their six vertices' x, y, z,
  // 18 each, as ShowBackground.vertices places them.
  backgroundRanks: Uint32Array;
  backgroundPositions: Float32Array;
  // Drawn followers (Show.models index) that are lights, a picture, text or
  // a DMX shape, with the motion each is drawn through, 16 each column by
  // column (the identity where its part is still; world space, z not
  // dropped), and the version each last moved at: what picking, the
  // outline and fly-to move a saved box by (src/web/player.ts).
  models: Uint32Array;
  matrices: Float64Array;
  modelVersion: Uint32Array;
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
  // The layout's notes on start channels (Layout.notes), then builder and
  // dimming-curve warnings, prefixed with the model name.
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
  // before left it, as in xLights. It also moves the models that follow a
  // moving part of another model (motion).
  fillDmx(frame: Uint8Array, g: DmxGeometry, imageReady: (file: string) => boolean, ms: number, meshes?: DmxMeshLookup | null): void;
  // Where the models that follow a moving part are drawn on the frame
  // fillDmx drew last; null when no model follows one, and fillDmx need not
  // run for it.
  motion: ShowMotion | null;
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

// The controllers a show's sequence goes to, with the sizes and start
// channels xLights gives them once the show is open (reworkedControllers),
// from the two layout files.
export function showControllers(rgbeffectsXml: string, networksXml: string): ControllerInfo[] {
  return reworkedControllers(parseXml(rgbeffectsXml), parseXml(networksXml), BUILDERS);
}

// A style xLights has no name for draws as a square: Model::DisplayModelOnWindow
// asks only whether it is one of the circles, then whether it is smooth.
function clampStyle(s: number): number {
  return s >= 0 && s <= 3 ? s | 0 : 0;
}

// Builds the light batch and the colour function for a layout against the
// channels a sequence stores.
export function buildShow(layout: Layout, stored: StoredChannels): Show {
  const drawn: LayoutModel[] = [];
  const drawnRank: number[] = [];
  const inactive: string[] = [];
  const backgrounds: ShowBackground[] = [];
  // A 2D layout's lights all go on z = 0. xLights draws it through an
  // orthographic projection (glm::ortho) that does not move anything
  // sideways by z, and only boxed and poly-point models zero it themselves:
  // two- and three-point models (lines, arches) keep their WorldPosZ and z2.
  // The viewer's perspective camera would draw those nearer or further than
  // the rest, so z goes here, and a camera looking straight down -z then
  // places every light where xLights' 2D preview does, up to scale. The
  // projection does keep depth, though (ModelPreview::RequiresDepthBuffer,
  // LEQUAL): the DMX shapes that park on the 0.5 plane keep that z
  // (src/core/dmx/pen.ts) and draw in front of these lights, and the
  // renderer tightens its depth range in 2D so the 0.5 is resolved.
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

  // Per node: where its bytes start in a stored frame. When the bytes the
  // decoder reads are not one contiguous stored run it is a slow node, read as
  // if it were at 0 and then again on its own: slow node k's node, its run,
  // and from slowStart[k] its readSpan stored offsets in slowChannels (-1: not
  // stored).
  const srcOffset = new Int32Array(nodeCount);
  const slowChannels: number[] = [];
  const slowStart: number[] = [];
  const slowNode: number[] = [];
  const slowRun: number[] = [];
  let maxSpan = 1;

  // One colour pipeline per run of nodes that decode alike: a model is one
  // run, and a model with its own colour per node (Channel Block) is one run
  // per change of colour. runNodeStart[r] is run r's first node, and the
  // last entry is the node count; runEnd[r] is where the last byte the run
  // reads ends in a stored frame.
  const pipelines: NodeColourPipeline[] = [];
  const runNodeStart: number[] = [];
  const runEnd: number[] = [];
  // Models that decode alike share one: making its tables takes about 20 µs,
  // 13 ms over a show of 700 models.
  const pipelineOf = new Map<string, NodeColourPipeline>();
  const models: ShowModel[] = [];
  const surfaces: ShowSurface[] = [];
  const warnings: string[] = [...layout.notes];
  // The DMX models: what each draws with, how a node reads its bytes, and per
  // node where each of those bytes is in a stored frame (-1: not stored, read
  // as 0).
  interface DmxEntry {
    model: DmxDrawModel;
    decoder: NodeDecoder;
    at: Int32Array; // node k's byte j at at[k * decoder.readSpan + j]
    red: Uint8Array;
    rgb: Uint8Array;
    drawn: boolean; // false: an inactive model only read for the parts it moves
    motion: Mat4 | null; // its preview motion on the frame (followers only)
  }
  // The drawn DMX models, and every DMX model whose channels a frame sets
  // (the drawn ones, and an inactive one another model follows), by its
  // place in the layout's model list.
  const dmx: DmxEntry[] = [];
  const dmxOfRank = new Map<number, DmxEntry>();
  const dmxEntry = (m: LayoutModel, mi: number, spec: DmxSpec, drawnModel: boolean): DmxEntry => {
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
    return {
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
      drawn: drawnModel,
      motion: null,
    };
  };
  // Where each drawn model's surface is in surfaces.
  const surfaceOf = new Map<number, number>();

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
        oneByOne: m.displayAs === 'Custom',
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
      const like = JSON.stringify([spec, surface !== undefined || [curveKey, m.transparency, m.blackTransparency]]);
      let pipeline = pipelineOf.get(like);
      if (pipeline === undefined) {
        pipeline =
          surface !== undefined
            ? { ...makeNodeColourPipeline(spec, null, 0, 0), strobe: false }
            : makeNodeColourPipeline(spec, curve, m.transparency, m.blackTransparency);
        pipelineOf.set(like, pipeline);
      }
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
        runNodeStart.push(node);
        runEnd.push(0);
      }
      const run = pipelines.length - 1;
      const span = kind.span;
      const row = kind.row;
      const abs = nodeChannel(m.startChannel, n);
      for (let k = 0; k < m.channelsPerNode; k++) covered.add(abs + k);

      const base = stored.storedOffset(abs);
      let contiguous = base >= 0;
      for (let k = 1; contiguous && k < span; k++) {
        if (stored.storedOffset(abs + k) !== base + k) contiguous = false;
      }
      if (contiguous) srcOffset[node] = base;
      runEnd[run] = Math.max(runEnd[run], srcOffset[node] + span);
      if (!contiguous) {
        slowNode.push(node);
        slowRun.push(run);
        slowStart.push(slowChannels.length);
        // a node under channel 0 reads none of its channels (SequenceData.h:65)
        for (let k = 0; k < span; k++) slowChannels.push(abs < 0 ? -1 : stored.storedOffset(abs + k));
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
      const entry = dmxEntry(m, mi, spec, true);
      dmx.push(entry);
      dmxOfRank.set(drawnRank[mi], entry);
    }
    let unstored = 0;
    const channelRange: [number, number] = [Infinity, -Infinity];
    for (const c of covered) {
      if (stored.storedOffset(c) < 0) unstored++;
      if (c < channelRange[0]) channelRange[0] = c;
      if (c > channelRange[1]) channelRange[1] = c;
    }
    models.push({
      name: m.name,
      xlId: m.xlId,
      displayAs: m.displayAs,
      startChannel: m.startChannel,
      channels: covered.size,
      channelRange,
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
      surfaceOf.set(models.length - 1, surfaces.length);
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

  slowStart.push(slowChannels.length);
  const slowTable = Int32Array.from(slowChannels);
  const slowAt = Int32Array.from(slowStart);
  const scratch = new Uint8Array(maxSpan);

  function fillColours(frame: Uint8Array, frameIndex: number, out: Uint8Array): void {
    for (let r = 0; r < pipelines.length; r++) pipelines[r].fill(frame, srcOffset, runStart[r], runStart[r + 1], runEnd[r], out, frameIndex);
    for (let k = 0; k < slowNode.length; k++) {
      const n = slowNode[k];
      const p = pipelines[slowRun[k]];
      const at = slowAt[k];
      for (let j = at; j < slowAt[k + 1]; j++) {
        const o = slowTable[j];
        scratch[j - at] = o >= 0 && o < frame.length ? frame[o] : 0;
      }
      p.colour(scratch, 0, out, n * 4, !p.strobe || strobeLitStandIn(frameIndex, n));
    }
  }

  // The models that follow a moving part of another (src/core/motion.ts),
  // over the whole preview list: an inactive model can be followed, and an
  // inactive Custom model's background follows too
  // (CustomModel::DisplayModelOnWindow moves it before it returns). A chain
  // can pass through models outside the preview (layout.motionParents),
  // which are numbered after the preview's.
  const linked = [...layout.models, ...layout.motionParents];
  const resolved = resolveMotionChains(
    linked.map((m) => ({ name: m.name, motionParent: m.motionParent, motionParentPart: m.motionParentPart, written: m.element.attrs.MotionParent ?? '' })),
    (r) => {
      const spec = linked[r].built.dmx;
      return spec === undefined ? [] : dmxMotionParts(spec);
    },
    layout.models.length,
  );
  for (const w of resolved.warnings) warnings.push(w);
  // A parent of the preview no one draws still has its channels set on every
  // frame. One outside the preview never has: ModelPreview::Render sets the
  // channels of its own models only, so its nodes keep the 0 they were
  // built with, and its part moves as every channel at 0 moves it.
  const sources = [...dmxOfRank.values()];
  for (const links of resolved.chains) {
    for (const { parent } of links ?? []) {
      const pm = linked[parent];
      const spec = pm.built.dmx;
      if (spec === undefined || dmxOfRank.has(parent) || dmxMotionParts(spec).length === 0) continue;
      const entry = dmxEntry(pm, -1, spec, false);
      dmxOfRank.set(parent, entry);
      if (parent < layout.models.length) sources.push(entry);
    }
  }
  const motion = buildFollowers(layout, resolved.chains, drawnRank, models, surfaceOf, backgrounds, dmxOfRank);

  // port of src-ui-wx/layout/ModelPreview.cpp:1302 ModelPreview::Render (frame
  // data): every model's nodes set from the frame (SetNodeChannelValues)
  // first, then each model's DisplayModelOnWindow with no override colour,
  // a follower moved by its parent's part (Model::PreparePreviewMotion,
  // Model.cpp:4747).
  const dmxBytes = new Uint8Array(Math.max(1, ...sources.map((d) => d.decoder.readSpan)));
  const dmxColour = new Uint8Array(3);
  function fillDmx(frame: Uint8Array, g: DmxGeometry, imageReady: (file: string) => boolean, ms: number, meshes: DmxMeshLookup | null = null): void {
    g.reset();
    for (const d of sources) {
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
    }
    if (motion !== null) motion.fill(layout.is3d, meshes);
    for (const d of dmx) drawDmxModel(g, d.model, d.red, d.rgb, layout.is3d, imageReady, ms, meshes, d.motion);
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
    pixels: { positions, nodeIndex, sizePx, style, nodeCount, modelStart, outputRow, outputTable, modelCentre, modelRank, modelTransparent, modelDisc, modelMatrix: drawn.map((m) => m.built.placement.matrix) },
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
    motion: motion === null ? null : motion.out,
    dmxMeshReach,
    dmxHitBoxes,
  };
}

// A DMX model as a follower's chain reads it (buildShow's DmxEntry): its
// nodes on the frame, its servos, whether the preview draws it, and the
// preview motion fillDmx draws it with.
interface FollowedDmx {
  model: DmxDrawModel;
  red: Uint8Array;
  drawn: boolean;
  motion: Mat4 | null;
}

// What one follower moves, each with its place in ShowMotion's arrays (as
// a count of entries) and where it rests before the motion: world space,
// z kept in a 2D layout, as xLights moves it before the 2D view drops z.
// slots are its links' places in the frame's part motions, and last the
// motion it was last written with.
interface Follower {
  links: MotionLink[];
  slots: Int32Array;
  last: Mat4 | null;
  model?: number; // its place in ShowMotion.models
  lights?: { at: number; range: number; rest: Float64Array };
  disc?: { at: number; matrix: Mat4; span: number };
  surface?: { at: number; rest: Mat4 };
  background?: { at: number; rest: Float64Array };
  dmx?: FollowedDmx;
}

const IDENTITY = mat4Identity();

function sameMotion(a: Mat4 | null, b: Mat4 | null): boolean {
  if (a === null || b === null) return a === b;
  for (let k = 0; k < 16; k++) if (a[k] !== b[k]) return false;
  return true;
}

// The followers among the preview's models (chains, by place in
// layout.models), and the ShowMotion fill writes for a frame; null when no
// drawn thing follows anything.
function buildFollowers(
  layout: Layout,
  chains: readonly (MotionLink[] | null)[],
  drawnRank: readonly number[],
  models: readonly ShowModel[],
  surfaceOf: ReadonlyMap<number, number>,
  backgrounds: readonly ShowBackground[],
  dmxOfRank: ReadonlyMap<number, FollowedDmx>,
): { out: ShowMotion; fill: (is3d: boolean, meshes: DmxMeshLookup | null) => void } | null {
  const flat = !layout.is3d;
  const drawnOf = new Map<number, number>();
  drawnRank.forEach((r, mi) => drawnOf.set(r, mi));
  const backgroundOf = new Map<number, ShowBackground>();
  for (const b of backgrounds) backgroundOf.set(b.rank, b);
  const followers: Follower[] = [];
  const lightRanges: number[] = [];
  const discModels: number[] = [];
  const surfaceModels: number[] = [];
  const backgroundRanks: number[] = [];
  const followerModels: number[] = [];
  // Each (parent, part) followed, once: its motion is worked out once a frame.
  const slotOf = new Map<string, number>();
  const slotLinks: MotionLink[] = [];
  let lightFloats = 0;
  chains.forEach((links, r) => {
    if (links === null || links.length === 0) return;
    const m = layout.models[r];
    const mi = drawnOf.get(r) ?? -1;
    const slots = Int32Array.from(links, (link) => {
      const key = `${link.parent}|${link.part}`;
      let s = slotOf.get(key);
      if (s === undefined) {
        s = slotLinks.length;
        slotOf.set(key, s);
        slotLinks.push(link);
      }
      return s;
    });
    const f: Follower = { links, slots, last: null };
    if (mi >= 0) {
      const sm = models[mi];
      if (m.built.dmx === undefined && m.built.surface === undefined && sm.lightCount > 0) {
        const rest = new Float64Array(sm.lightCount * 3);
        let k = 0;
        for (const n of m.built.nodes) {
          for (const c of n.coords) {
            if (k + 3 > rest.length) break;
            rest.set(c, k);
            k += 3;
          }
        }
        f.lights = { at: lightFloats, range: lightRanges.length / 2, rest };
        lightFloats += rest.length;
        lightRanges.push(sm.firstLight, sm.lightCount);
        f.disc = { at: discModels.length, matrix: m.built.placement.matrix, span: m.built.placement.span };
        discModels.push(mi);
      }
      if (surfaceOf.has(mi) && m.built.surface !== undefined) {
        f.surface = { at: surfaceModels.length, rest: m.built.surface.matrix };
        surfaceModels.push(mi);
      }
      const d = dmxOfRank.get(r);
      if (d !== undefined && d.drawn) f.dmx = d;
      if (f.lights || f.surface || f.dmx) {
        f.model = followerModels.length;
        followerModels.push(mi);
      }
    }
    if (backgroundOf.has(r) && m.built.background !== undefined) {
      f.background = { at: backgroundRanks.length, rest: Float64Array.from(m.built.background.vertices) };
      backgroundRanks.push(r);
    }
    if (f.lights || f.surface || f.background || f.dmx) followers.push(f);
  });
  if (followers.length === 0) return null;
  const out: ShowMotion = {
    version: 0,
    lightRanges: Uint32Array.from(lightRanges),
    lights: new Float32Array(lightFloats),
    lightVersion: new Uint32Array(lightRanges.length / 2),
    discModels: Uint32Array.from(discModels),
    disc: new Float32Array(discModels.length * 6),
    surfaceModels: Uint32Array.from(surfaceModels),
    surfaceMatrices: new Float64Array(surfaceModels.length * 16),
    backgroundRanks: Uint32Array.from(backgroundRanks),
    backgroundPositions: new Float32Array(backgroundRanks.length * 18),
    models: Uint32Array.from(followerModels),
    matrices: new Float64Array(followerModels.length * 16),
    modelVersion: new Uint32Array(followerModels.length),
  };
  // p moved by motion (none: where it rests) into out at at, z 0 in 2D.
  const place = (motion: Mat4 | null, x: number, y: number, z: number, into: Float32Array, at: number): void => {
    if (motion !== null) {
      const m = motion;
      const mx = m[0] * x + m[4] * y + m[8] * z + m[12];
      const my = m[1] * x + m[5] * y + m[9] * z + m[13];
      const mz = m[2] * x + m[6] * y + m[10] * z + m[14];
      x = mx;
      y = my;
      z = mz;
    }
    into[at] = x;
    into[at + 1] = y;
    into[at + 2] = flat ? 0 : z;
  };
  // Each part's motion on the frame being filled (by slot), undefined until
  // asked for: once a frame, however many follow it.
  const parts: (Mat4 | null | undefined)[] = slotLinks.map(() => undefined);
  let slots: Int32Array = new Int32Array(0);
  let frame3d = true;
  let frameMeshes: DmxMeshLookup | null = null;
  const partMotion = (_: MotionLink, k: number): Mat4 | null => {
    const slot = slots[k];
    let m = parts[slot];
    if (m === undefined) {
      const link = slotLinks[slot];
      const d = dmxOfRank.get(link.parent);
      m = d === undefined ? null : dmxPartMotion({ spec: d.model.spec, servos: d.model.servos, nodes: d.red, drawn: d.drawn, meshes: frameMeshes }, link.part, frame3d);
      parts[slot] = m;
    }
    return m;
  };
  const fill = (is3d: boolean, meshes: DmxMeshLookup | null): void => {
    parts.fill(undefined);
    frame3d = is3d;
    frameMeshes = meshes;
    for (const f of followers) {
      slots = f.slots;
      const motion = composeMotion(f.links, partMotion);
      // Where it already is: nothing to write, nothing for the renderer.
      if (!sameMotion(motion, f.last)) write(f, motion);
    }
  };
  // Writes where follower f is drawn moved by motion, or where it rests,
  // and marks what moved with a new version.
  const write = (f: Follower, motion: Mat4 | null): void => {
    f.last = motion;
    out.version++;
    if (f.dmx) f.dmx.motion = motion;
    if (f.model !== undefined) {
      out.matrices.set(motion ?? IDENTITY, f.model * 16);
      out.modelVersion[f.model] = out.version;
    }
    if (f.lights) {
      out.lightVersion[f.lights.range] = out.version;
      const { at, rest } = f.lights;
      for (let k = 0; k < rest.length; k += 3) place(motion, rest[k], rest[k + 1], rest[k + 2], out.lights, at + k);
    }
    if (f.disc) {
      const { at, matrix, span } = f.disc;
      discAxes(motion === null ? matrix : mat4Multiply(motion, matrix), span, flat, out.disc, at * 6);
    }
    if (f.surface) {
      const m = motion === null ? f.surface.rest : mat4Multiply(motion, f.surface.rest);
      const at = f.surface.at * 16;
      out.surfaceMatrices.set(m, at);
      if (flat) for (const k of [2, 6, 10, 14]) out.surfaceMatrices[at + k] = 0; // ScaleViewMatrix(1, 1, 0)
    }
    if (f.background) {
      const { at, rest } = f.background;
      for (let v = 0; v < 6; v++) place(motion, rest[v * 5], rest[v * 5 + 1], rest[v * 5 + 2], out.backgroundPositions, at * 18 + v * 3);
    }
  };
  for (const f of followers) write(f, null);
  return { out, fill };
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
