// xLights' own model code as the oracle for light positions.
//
// test/fixtures/xlights-oracle/<layout>.json is what xLights draws for
// layouts/<layout>.xml (with networks/<layout>.xml as its
// xlights_networks.xml when there is one): tools/xlights-oracle/run.sh loads
// the layout with xLights' ModelManager in a container and dumps every node's
// channel and every coord's world position (docs/development.md "The xLights
// oracle"). This test loads the same files with loadShowLayout, builds the
// light batch the renderer draws with buildShow, and compares, model by model
// and node by node: whether the model is drawn, the start channel of each node,
// and each light's position in the batch; and per model the centre the preview
// sorts models by. Then the view objects: the draw calls each one's Draw
// queues in xLights (lines with their colours, textured triangles with their
// uvs, brightness and alpha) against src/core/view-objects.ts sceneObjects.
//
// Ordinary lights are compared too: the point size and smooth flag every
// model's lights are drawn with, in every layout, and, for light-colours.xml,
// the colour of every node frame by frame against show.fillColours, byte for
// byte (the few fast-math ties are named in LIGHT_TIES), and an Image's
// brightness and alpha. The sha256 of the mesh files xLights loads is
// compared with the files the viewer ships.
//
// A position matches within 1e-4 of the model's size (its largest extent in
// the oracle, at least 1); a view object's vertex within 1e-4 of its size.
//
// A DMX model draws a shape in place of its nodes. For a layout with an
// <oracleFrames> element the dump also holds, per DMX model and frame, the
// draw calls xLights' house preview makes (tools/xlights-oracle/dump.cpp):
// the test draws the same frames, in the same order, with show.fillDmx and
// compares call by call: kind, vertex count, colours and texture settings
// exactly, positions within 1e-4 of the call's own extent.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { inflateSync } from 'node:zlib';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';

import type { LayoutModel } from '../src/core/layout.ts';
import { buildShow, loadShowLayout } from '../src/core/show.ts';
import type { Show, ShowModel } from '../src/core/show.ts';
import { nodeChannel } from '../src/core/geometry/types.ts';
import { capsRows, controllerCaps, resolveControllerVendor, runsFpp } from '../src/core/controller-caps.ts';
import { circleTriangles } from '../src/core/draw-order.ts';
import { transformPoint } from '../src/core/math.ts';
import type { Vec3 } from '../src/core/math.ts';
import { surfaceItems } from '../src/web/image-label.ts';
import { drawnRadiusPx } from '../src/web/pick.ts';
import { loadLabelFonts } from '../src/web/label-fonts.ts';
import type { LoadedLabelFont } from '../src/web/label-fonts.ts';
import { IMAGE_QUAD, MISSING_LINES } from '../src/web/render/surfaces.ts';
import { imageAlpha, imageBrightness, imageChannelValue, imageColourMode, imageTextures } from '../src/core/image-model.ts';
import type { SurfaceItem } from '../src/web/render/surfaces.ts';
import { CONTROLLER_LABEL_FONT, sceneObjects } from '../src/core/view-objects.ts';
import type { ImageState, ViewDraw } from '../src/core/view-objects.ts';
import type { LabelFont } from '../src/core/label-text.ts';
import { BUILTIN_MESH_FILES, CONTROLLER_MESH } from '../src/core/dmx/mesh-files.ts';
import { LIGHT_SHAPE } from '../src/core/show.ts';
import { DMX_LINES, DMX_MESH, DMX_TEXTURE, DMX_TRIANGLES, DmxGeometry } from '../src/core/dmx/draw.ts';
import type { DmxCall, DmxMeshLookup } from '../src/core/dmx/draw.ts';
import { meshPlaces } from '../src/core/dmx/mesh-files.ts';
import { parseObj } from '../src/web/mesh.ts';
import type { ParsedObj } from '../src/web/mesh.ts';
import { child, children, parseXml } from '../src/core/xml.ts';

// Another set of layouts and dumps than the committed one, laid out as it is:
// the demo's, which tools/xlights-oracle/demo.ts makes and throws away.
const OTHER_DIR = process.env.XLWV_ORACLE_DIR;
const DIR = OTHER_DIR ?? join(import.meta.dirname, 'fixtures', 'xlights-oracle');
const ORACLE_TOOL_DIR = join(import.meta.dirname, '..', 'tools', 'xlights-oracle');
const PIN_FILE = join(ORACLE_TOOL_DIR, 'XLIGHTS_COMMIT');
const REGENERATE = 'regenerate with tools/xlights-oracle/run.sh';
const REL_TOLERANCE = 1e-4;

// [x, y, z]
type OracleCoord = [number, number, number];

interface OracleCall {
  kind: 'lines' | 'triangles' | 'texture' | 'meshSolids' | 'meshWireframe' | 'meshTransparents';
  v: number[][]; // [x, y, z, r, g, b, a], or [x, y, z, u, v] for a texture; none for a mesh
  image?: string; // a texture's name; a mesh's file
  bright?: number;
  alpha?: number;
  // A mesh's: the matrix in force (16 floats, column by column), the vertex
  // count of its triangles and its bounds (min x, y, z, max x, y, z).
  matrix?: number[];
  corners?: number;
  bounds?: number[];
  forced?: [string, number, number, number, number][]; // a mesh's materials whose colour the model forces
}

// A DMX model's draw calls for one <oracleFrames> frame.
interface OracleDmxFrame {
  solid: OracleCall[];
  transparent: OracleCall[];
}

interface OracleModel {
  name: string;
  displayAs: string;
  type: string;
  active: boolean;
  startChannel: number;
  // GetHcenterPos, GetVcenterPos, GetDcenterPos: what ModelPreview sorts by
  centre: [number, number, number];
  nodes: { ch: number; coords: OracleCoord[] }[];
  // the program DisplayModelOnWindow drew into ('none' for no lights)
  program: 'solid' | 'transparent' | 'none';
  // Circle styles only: per node, every vertex of its triangles (xyz, three
  // per triangle) in world space, and the rim vertices' colour index less the
  // centre's (0 solid, the node count blended: alpha 0).
  rimColour?: number;
  circles?: number[][];
  // A Custom model whose background image loaded: its quad's six vertices
  // (x, y, z, u, v), brightness and alpha, the program that drew it and
  // whether any of the model's lights came first.
  background?: { brightness: number; alpha: number; program: string; afterLights: boolean; vertices: number[] };
  // Image and Label: what DisplayModelOnWindow draws, each vertex
  // [x, y, z, u, v] in world units (tools/xlights-oracle/dump.cpp). A DMX
  // model: its draws per <oracleFrames> frame (OracleDmxFrame).
  draws?: OracleDraw[] | OracleDmxFrame[];
  // A model with a MotionParent, per <oracleFrames> frame: its preview
  // motion (16 floats column by column, null when it does not move); where
  // its lights are drawn ([x, y, z] per light, node by node), a Custom
  // background's six vertices (x, y, z each) and an Image's or Label's
  // draws, each moved by that motion.
  motion?: (number[] | null)[];
  moved?: [number, number, number][][];
  movedBackground?: number[][];
  frameDraws?: OracleDraw[][];
  // What the layout's attributes became in xLights' model: a misspelt one
  // loads as its default, so the test compares these with what it wrote.
  look: OracleLook;
  // A model drawn as lights: the call that draws them with every channel 0
  // (its size and smooth flag), then, per <oracleFrames> frame, the same call
  // with the colour of every node as xLights hands it to the graphics context
  // ([r, g, b, a], one per node; a blended circle style has the node count
  // again after them, alpha 0).
  lights?: OracleLightCall[];
  lightFrames?: OracleLightCall[][];
  // An Image, per frame: its picture's brightness and alpha (null when the
  // picture did not load) and the colour overlay of a node with colour
  // channels (null when there is none).
  // An Image whose picture loaded: its size and the sha256 of the RGBA bytes
  // ImageModel hands createTexture for the picture and for the colour overlay.
  textures?: { width: number; height: number; base: string; overlay: string | null };
  imageFrames?: { picture: { brightness: number; alpha: number } | null; overlay: [number, number, number, number] | null }[];
}

interface OracleLook {
  stringType: string;
  rgbwHandling: string;
  pixelSize: number;
  pixelStyle: number;
  transparency: number;
  blackTransparency: number;
  dimming: boolean;
  strobe: boolean;
  channelsPerNode: number;
  offBrightness?: number; // an Image's
}

interface OracleLightCall {
  kind: 'points' | 'triangles';
  size: number;
  smooth: boolean;
  colours?: [number, number, number, number][];
}

interface OracleDraw {
  program: 'solid' | 'transparent';
  call: 'texture' | 'lines';
  colour?: [number, number, number, number];
  brightness?: number;
  alpha?: number;
  verts: [number, number, number, number, number][];
}

// One draw call a view object queued: lines as [x, y, z, r, g, b, a] per
// vertex, textures as [x, y, z, u, v].
interface OracleViewDraw {
  kind: string;
  verts: number[][];
  brightness?: number;
  alpha?: number;
  imageWidth?: number;
  imageHeight?: number;
  colour?: number[]; // a colorTexture's
  file?: string; // a mesh call's
  matrix?: number[];
  corners?: number;
  bounds?: number[];
}

interface OracleViewObject {
  name: string;
  displayAs: string;
  active: boolean;
  drawn: boolean;
  solid: OracleViewDraw[];
  transparent: OracleViewDraw[];
}

interface Oracle {
  dumpSources?: string;
  xlightsCommit: string;
  layoutSha256: string;
  networksSha256: string; // '' when the layout has no networks file
  is3d: boolean;
  models: OracleModel[];
  viewObjects: OracleViewObject[];
  notLoaded: string[];
  // sha256 of every mesh, material and texture file under xLights'
  // resources/meshobjects that a model or view object of the layout loaded,
  // keyed by its path under meshobjects/.
  meshFiles: Record<string, string>;
  // Models loaded but outside the house preview (another LayoutGroup): not
  // in models, never drawn or given a channel; absent when there are none.
  outsidePreview?: string[];
}

// Pairs of models that xLights draws the same on purpose: the same grid or
// tree shape written two ways, string counts and start nodes, which move no
// light and no channel on a Poly Line or a Cube, and Cube start corners whose
// rows of CubeModel.cpp:31 transformations wire the same at every size (four
// rows repeat the Front Top ones; two Stacked Left/Right pairs differ only by
// rotations that give the same order). Any other two models with the same
// lights mean an attribute that did nothing (usually a misspelt one), which
// would let the test pass without testing it.
const SAME_ON_PURPOSE = new Set([
  'cube: Cube BTL H FB = Cube FTL H FB',
  'cube: Cube BTL S FB = Cube FTL S FB',
  'cube: Cube BTR S LR = Cube FTL S LR',
  'cube: Cube BTR H FB = Cube FTR H FB',
  'cube: Cube BTR S FB = Cube FTR S FB',
  'cube: Cube BTL S LR = Cube FTR S LR',
  'cube: Cube FBL V FB = Cube Strings',
  'custom: Grid Base = Grid Compressed',
  // Shapes with no lights at all.
  'no-lights: Bare Frame Dim = Bare Frame Mixed',
  'no-lights: Bare Frame Mixed = Bare Path Warm',
  'no-lights: Bare Path Warm = Port Frame',
  'no-lights: Port Frame = Port Path',
  'odd-values: Frame Empty = Poly Empty Single',
  'poly-line: Poly String Starts = Poly Strings',
  'tree: Tree 270 Legacy = Tree Typed 270',
  'tree: Tree Flat Legacy = Tree Typed Flat',
  'tree: Tree Ribbon Legacy = Tree Typed Ribbon',
]);

// "<layout>: <model>" -> why the viewer does not match yet.
const TODO: Record<string, string> = {};

// "<layout>: <model>" -> why the viewer does not build the model as lights.
// Each one must be in the viewer's layout.skipped; its comparison is skipped.
const NOT_BUILT: Record<string, string> = {
  'submodel-chains: Chain Half':
    'chained to a subbuffer submodel, whose nodes come from the parent buffer coordinates the builders do not keep (SubModel::initSubbufferRange)',
  'rework-unbuilt: Bay Fence': 'its second string starts from a subbuffer submodel, as Chain Half does',
};

function sha256(data: string | Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}

// Bytes of a light's colour that differ from the oracle's on purpose. The
// shipped macOS build of xLights is compiled with -O3 -ffast-math
// (xLights AGENTS.md "-ffast-math release builds"), which src/core/color.ts
// follows (customLut), and the oracle is a plain Linux Release build. Both
// ties are Custom colours going through NodeClassCustom::GetColor and
// xlColor's HSV conversion, where the one-ulp difference lands on a rounding
// boundary. Measured by compiling those two functions from the pinned source
// with Apple clang: -O3 gives 23 for #3070c0 at value 90 and 2 for #0019b4 at
// value 18; -O3 -ffast-math gives 22 and 3, the viewer's values. Each entry is
// one (layout, model, frame, node, channel) with the colour the oracle draws
// and the colour the viewer draws; the test fails for a difference that is
// not here and for an entry that no longer differs. Listed in the order the
// test finds them: by frame, then model name, then node.
const RAMP_REASON = 'Custom #0019b4 (Ramp Custom, one node per channel value): the green of value 18 + 36 k is on a rounding boundary of the HSV conversion; fast-math gives 3, plain float32 2';
const SINGLE_REASON = 'Node Single Color #3070c0 at value 90 gives red 48 * 90 / 192 = 22.5; fast-math gives 22, plain float32 23';
const rampTie = (node: number, green: number) => ({
  layout: 'light-colours',
  model: 'Ramp Custom',
  frame: 1,
  node,
  channel: node + 1,
  xlights: [0, green, node, 255],
  viewer: [0, green + 1, node, 255],
  reason: RAMP_REASON,
});
const LIGHT_TIES: { layout: string; model: string; frame: number; node: number; channel: number; xlights: number[]; viewer: number[]; reason: string }[] = [
  rampTie(18, 2),
  rampTie(54, 7),
  rampTie(90, 12),
  rampTie(126, 17),
  rampTie(162, 22),
  rampTie(198, 27),
  rampTie(234, 32),
  { layout: 'light-colours', model: 'Col Node Single', frame: 2, node: 2, channel: 625, xlights: [23, 53, 90, 255], viewer: [22, 53, 90, 255], reason: SINGLE_REASON },
  { layout: 'light-colours', model: 'Col Node Single', frame: 2, node: 3, channel: 626, xlights: [23, 53, 90, 255], viewer: [22, 53, 90, 255], reason: SINGLE_REASON },
];

// Whether xLights draws the model's DMX shapes in place of lights, by the
// class it loaded.
function isDmx(om: OracleModel): boolean {
  return om.type.startsWith('Dmx');
}

function modelSize(om: OracleModel): number {
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (const n of om.nodes) {
    for (const c of n.coords) {
      for (let k = 0; k < 3; k++) {
        lo[k] = Math.min(lo[k], c[k]);
        hi[k] = Math.max(hi[k], c[k]);
      }
    }
  }
  return Math.max(1, hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
}

// The model's lights relative to its own start channel, for spotting two
// models that came out the same.
function signature(om: OracleModel): string {
  return JSON.stringify(om.nodes.map((n) => [n.ch - om.startChannel, n.coords.map((c) => c.slice(0, 3).map((v) => v.toFixed(3)))]));
}

// An Image or Label (src/core/show.ts ShowSurface): no light, and its node's
// two coords, the corners of its square, where the matrix the renderer draws
// the picture or text with puts them (ImageModel::InitModel,
// LabelModel::InitModel: -0.5 and +0.5 on each axis).
function compareSurface(om: OracleModel, vm: LayoutModel, sm: ShowModel, show: Show, tol: number): void {
  const where = `${om.name} (${om.displayAs})`;
  assert.equal(sm.lightCount, 0, `${where}: ${sm.lightCount} lights drawn; xLights draws a picture or text`);
  assert.equal(om.nodes.length, 1, `${where}: xLights has ${om.nodes.length} nodes`);
  const s = show.surfaces.find((x) => show.models[x.model] === sm);
  assert.ok(s !== undefined, `${where}: no picture or text drawn`);
  assert.equal(s.node, sm.firstNode, `${where}: drawn with node ${s.node}`);
  const want = om.nodes[0];
  assert.equal(want.coords.length, 2, `${where}: xLights has ${want.coords.length} coords`);
  const corners: Vec3[] = [
    [-0.5, -0.5, -0.5],
    [0.5, 0.5, 0.5],
  ];
  // The matrix is the draw's, flattened in 2D (z = 0 there, as in the dump);
  // the built node's coords are the layout's, which the oracle flattens too.
  for (let c = 0; c < 2; c++) {
    const w = want.coords[c];
    const drawn = transformPoint(s.surface.matrix, corners[c]);
    const built = vm.built.nodes[0].coords[c];
    for (const [label, g] of [
      ['drawn', drawn],
      ['built', [built[0], built[1], show.layout.is3d ? built[2] : 0]],
    ] as const) {
      const off = Math.max(Math.abs(g[0] - w[0]), Math.abs(g[1] - w[1]), Math.abs(g[2] - w[2]));
      assert.ok(
        off <= tol,
        `${where} corner ${c} (${label}): [${g[0].toFixed(5)}, ${g[1].toFixed(5)}, ${g[2].toFixed(5)}], ` +
          `xLights [${w[0]}, ${w[1]}, ${w[2]}] (off by ${off.toExponential(2)}, allowed ${tol.toExponential(2)})`,
      );
    }
  }
}

// The draw calls of an Image or Label against the renderer's item for it
// (src/web/image-label.ts surfaceItems, given the pictures the dump's
// container holds): its program, its colour (or brightness and alpha), and
// each vertex through the item's matrix, with its texture coordinates.
// Positions within the model's tolerance, texture coordinates within 1e-6.
// The node is unlit, as in the dump: its colour is black.
//
// One known difference: in a 2D layout xLights draws the red box and cross
// of a missing picture without flattening it (ImageModel.cpp:381, no
// ScaleViewMatrix), and the viewer flattens it as it does the picture
// (src/core/show.ts). Its z is checked in 3D only (docs/compatibility.md).
function compareDraws(om: OracleModel, item: SurfaceItem | undefined, tol: number, is3d: boolean): void {
  const where = `${om.name} (${om.displayAs})`;
  const draws = (om.draws ?? []) as OracleDraw[];
  if (item === undefined) {
    assert.deepEqual(draws, [], `${where}: the viewer draws nothing, xLights draws ${draws.length} calls`);
    return;
  }
  // [draw, local vertices x y u v, whether to compare uv and z]
  const calls: [OracleDraw, Float32Array, boolean, boolean][] = [];
  const program = item.transparent ? 'transparent' : 'solid';
  if (item.label) {
    assert.equal(draws.length, 1, `${where}: xLights makes ${draws.length} draw calls`);
    assert.equal(draws[0].call, 'texture');
    assert.deepEqual(draws[0].colour, item.label.colour, `${where}: text colour`);
    calls.push([draws[0], item.label.quads, true, true]);
  } else if (item.image?.pixels) {
    // ImageModel.cpp:343: the picture, then in colour mode the overlay in
    // the node's colour (src/web/render/surfaces.ts SurfacePass.draw).
    const overlay = item.image.pixels.overlay !== null;
    assert.equal(draws.length, overlay ? 2 : 1, `${where}: xLights makes ${draws.length} draw calls, the viewer ${overlay ? 2 : 1}`);
    const d = draws[0];
    assert.equal(d.call, 'texture', `${where}: xLights draws the red cross, the viewer the picture`);
    assert.equal(d.brightness, imageBrightness(item.image.offBrightness, imageChannelValue(0, 0, 0)), `${where}: brightness`);
    assert.equal(d.alpha, item.image.alpha, `${where}: alpha`);
    calls.push([d, IMAGE_QUAD, true, true]);
    if (overlay) {
      assert.equal(draws[1].call, 'texture');
      assert.deepEqual(draws[1].colour, [0, 0, 0, 255], `${where}: the overlay's colour, the node's with alpha 255`);
      calls.push([draws[1], IMAGE_QUAD, true, true]);
    }
  } else {
    assert.equal(draws.length, 1, `${where}: xLights makes ${draws.length} draw calls`);
    assert.equal(draws[0].call, 'lines', `${where}: xLights draws the picture, the viewer the red cross`);
    assert.deepEqual(draws[0].colour, [255, 0, 0, 255], `${where}: the cross's colour`);
    calls.push([draws[0], MISSING_LINES, false, is3d]);
  }
  for (const [d, local, uv, z] of calls) {
    assert.equal(d.program, program, `${where}: drawn in the wrong program`);
    assert.equal(local.length / 4, d.verts.length, `${where}: ${local.length / 4} vertices, xLights ${d.verts.length}`);
    for (let i = 0; i < d.verts.length; i++) {
      const w = d.verts[i];
      const g = transformPoint(item.matrix, [local[i * 4], local[i * 4 + 1], 0]);
      const off = Math.max(Math.abs(g[0] - w[0]), Math.abs(g[1] - w[1]), z ? Math.abs(g[2] - w[2]) : 0);
      assert.ok(off <= tol, `${where} vertex ${i}: [${g.map((v) => v.toFixed(5)).join(', ')}], xLights [${w.slice(0, 3).join(', ')}] (off by ${off.toExponential(2)})`);
      if (uv) {
        const du = Math.max(Math.abs(local[i * 4 + 2] - w[3]), Math.abs(local[i * 4 + 3] - w[4]));
        assert.ok(du <= 1e-6, `${where} vertex ${i}: uv [${local[i * 4 + 2]}, ${local[i * 4 + 3]}], xLights [${w[3]}, ${w[4]}]`);
      }
    }
  }
}

// The pictures the dump's container holds: files beside the layouts, named
// by the path the container mounts them at (tools/xlights-oracle/run.sh).
async function containerFile(path: string): Promise<Blob | undefined> {
  if (!path.startsWith('/layouts/')) return undefined;
  const file = join(DIR, 'layouts', basename(path));
  return existsSync(file) ? new Blob([readFileSync(file)]) : undefined;
}

// The Label fonts from src/web/label-fonts, read from disk.
async function diskFonts(sizes: number[]): Promise<Map<number, LoadedLabelFont>> {
  const dir = join(import.meta.dirname, '..', 'src', 'web', 'label-fonts');
  return loadLabelFonts(sizes, (async (input: URL | RequestInfo) =>
    new Response(readFileSync(join(dir, basename(new URL(String(input)).pathname))))) as typeof fetch);
}

// Channels come from the layout's nodes, which is where buildShow reads them;
// positions come from the light batch the renderer draws.
function compareModel(om: OracleModel, vm: LayoutModel, sm: ShowModel, show: Show): void {
  const where = `${om.name} (${om.displayAs})`;
  const nodes = vm.built.nodes;
  const dmx = isDmx(om);
  assert.equal(vm.built.dmx !== undefined, dmx, `${where}: xLights ${dmx ? 'draws it as a DMX model' : 'draws its lights'}, the viewer does not`);
  assert.equal(sm.nodeCount, om.nodes.length, `${where}: ${sm.nodeCount} nodes drawn, xLights has ${om.nodes.length}`);
  // The centre both looks sort the models on (src/core/draw-order.ts),
  // within 1e-4 of the model's size, never flattened.
  const mi = show.models.indexOf(sm);
  const centre = Array.from(show.pixels.modelCentre.subarray(mi * 3, mi * 3 + 3));
  const centreOff = Math.max(...centre.map((v, k) => Math.abs(v - om.centre[k])));
  assert.ok(
    centreOff <= REL_TOLERANCE * Math.max(modelSize(om), ...om.centre.map(Math.abs)),
    `${where}: centre [${centre.join(', ')}], xLights [${om.centre.join(', ')}]`,
  );
  if (vm.built.surface !== undefined) {
    assert.equal(nodeChannel(vm.startChannel, nodes[0]), om.nodes[0]?.ch, `${where}: starts at the wrong channel`);
    compareSurface(om, vm, sm, show, REL_TOLERANCE * modelSize(om));
    return;
  }
  const { positions, nodeIndex } = show.pixels;
  const tol = REL_TOLERANCE * modelSize(om);
  let light = sm.firstLight;
  for (let i = 0; i < om.nodes.length; i++) {
    const want = om.nodes[i];
    const ch = nodeChannel(vm.startChannel, nodes[i]);
    assert.equal(ch, want.ch, `${where} node ${i}: starts at channel ${ch}, xLights ${want.ch}`);
    const lights = nodes[i].coords.length;
    if (dmx) {
      for (let c = 0; c < lights; c++) {
        assert.equal(show.pixels.style[sm.firstLight + i + c], LIGHT_SHAPE, `${where} node ${i}: a DMX node is not drawn as a light`);
      }
    }
    assert.equal(lights, want.coords.length, `${where} node ${i}: ${lights} lights, xLights has ${want.coords.length}`);
    for (let c = 0; c < want.coords.length; c++, light++) {
      assert.equal(nodeIndex[light], sm.firstNode + i, `${where} node ${i} light ${c}: drawn with node ${nodeIndex[light] - sm.firstNode}`);
      const w = want.coords[c];
      const g = [positions[light * 3], positions[light * 3 + 1], positions[light * 3 + 2]];
      const off = Math.max(Math.abs(g[0] - w[0]), Math.abs(g[1] - w[1]), Math.abs(g[2] - w[2]));
      assert.ok(
        off <= tol,
        `${where} node ${i} light ${c}: drawn at [${g[0].toFixed(5)}, ${g[1].toFixed(5)}, ${g[2].toFixed(5)}], ` +
          `xLights [${w[0]}, ${w[1]}, ${w[2]}] (off by ${off.toExponential(2)}, allowed ${tol.toExponential(2)})`,
      );
    }
  }
  assert.equal(sm.lightCount, light - sm.firstLight, `${where}: ${sm.lightCount} lights drawn, xLights has ${light - sm.firstLight}`);

  compareBackground(om, vm, mi, show, tol);
  const px = show.pixels;
  // A DMX model draws shapes, not lights: the dump's program is its shapes'
  // (counted as triangles), and those are compared per program, frame by
  // frame, below.
  if (om.program !== 'none' && !dmx) {
    const transparent = px.modelTransparent[mi] === 1;
    assert.equal(transparent ? 'transparent' : 'solid', om.program, `${where}: drawn by the wrong program`);
  }
  const style = sm.lightCount > 0 ? px.style[sm.firstLight] : -1;
  assert.equal(om.circles !== undefined, style === 2 || style === 3, `${where}: circle style ${style}, xLights drew ${om.circles ? 'circles' : 'none'}`);
  if (om.circles === undefined) return;
  assert.equal(om.rimColour !== 0, style === 3, `${where}: the rim is ${style === 3 ? 'see-through' : 'solid'}, xLights rim colour ${om.rimColour}`);
  const u: [number, number, number] = [px.modelDisc[mi * 6], px.modelDisc[mi * 6 + 1], px.modelDisc[mi * 6 + 2]];
  const v: [number, number, number] = [px.modelDisc[mi * 6 + 3], px.modelDisc[mi * 6 + 4], px.modelDisc[mi * 6 + 5]];
  light = sm.firstLight;
  for (let i = 0; i < om.nodes.length; i++) {
    const got: number[] = [];
    for (let c = 0; c < om.nodes[i].coords.length; c++, light++) {
      const pos: [number, number, number] = [px.positions[light * 3], px.positions[light * 3 + 1], px.positions[light * 3 + 2]];
      got.push(...circleTriangles(pos, px.sizePx[light], u, v));
    }
    const want = om.circles[i];
    assert.equal(got.length, want.length, `${where} node ${i}: ${got.length / 9} circle triangles, xLights ${want.length / 9}`);
    for (let k = 0; k < want.length; k++) {
      const off = Math.abs(got[k] - want[k]);
      assert.ok(
        off <= tol,
        `${where} node ${i}: circle vertex ${Math.floor(k / 3)} ${'xyz'[k % 3]} is ${got[k]}, xLights ${want[k]} (off by ${off.toExponential(2)})`,
      );
    }
  }
}

// The layouts name their background images as /layouts/<file>, where the
// dump's container mounts the layouts folder. The renderer draws a
// background in the solid program before the model's lights; the dump must
// agree, and the quad, brightness and alpha must match.
// mi is the drawn model's index, or -1 for an inactive model: its lights are
// not drawn, but a Custom model's background is.
function compareBackground(om: OracleModel, vm: LayoutModel, mi: number, show: Show, tol: number): void {
  const where = `${om.name} (${om.displayAs})`;
  const mine = vm.built.background;
  const drawn = show.backgrounds.find((b) => b.name === om.name);
  if (drawn !== undefined) assert.equal(drawn.model, mi, `${where}: the background goes with model ${drawn.model}, not ${mi}`);
  if (om.background === undefined) {
    const there = mine !== undefined && mine.file.startsWith('/layouts/') && existsSync(join(DIR, 'layouts', basename(mine.file)));
    assert.ok(!there, `${where}: xLights draws no background, the viewer would draw ${mine?.file}`);
    return;
  }
  assert.ok(mine !== undefined && drawn !== undefined, `${where}: xLights draws a background, the viewer has none`);
  const want = om.background;
  assert.equal(want.program, 'solid', `${where}: xLights drew the background in the ${want.program} program`);
  assert.equal(want.afterLights, false, `${where}: xLights drew lights before the background`);
  assert.equal(mine.brightness, want.brightness, `${where}: background brightness`);
  assert.equal(mine.alpha, want.alpha, `${where}: background alpha`);
  assert.equal(drawn.vertices.length, want.vertices.length, `${where}: background vertices`);
  for (let k = 0; k < want.vertices.length; k++) {
    const off = Math.abs(drawn.vertices[k] - want.vertices[k]);
    assert.ok(off <= tol, `${where}: background vertex ${Math.floor(k / 5)} value ${k % 5} is ${drawn.vertices[k]}, xLights ${want.vertices[k]}`);
  }
}

// A PNG's width and height, from its IHDR chunk.
function pngSize(bytes: Buffer): { width: number; height: number } {
  assert.equal(bytes.toString('latin1', 12, 16), 'IHDR');
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

// The RGBA pixels of an 8-bit, non-interlaced, truecolour PNG (colour type 2
// or 6), row 0 at the top, with every pixel opaque for type 2: what
// xlImage::LoadFromFile gives for the oracle's pictures.
function decodePng(bytes: Buffer): { width: number; height: number; rgba: Uint8Array } {
  const { width, height } = pngSize(bytes);
  const depth = bytes[24];
  const colour = bytes[25];
  assert.ok(depth === 8 && (colour === 2 || colour === 6) && bytes[28] === 0, 'an 8-bit truecolour PNG without interlace');
  const idat: Buffer[] = [];
  for (let at = 8; at + 8 <= bytes.length; ) {
    const len = bytes.readUInt32BE(at);
    if (bytes.toString('latin1', at + 4, at + 8) === 'IDAT') idat.push(bytes.subarray(at + 8, at + 8 + len));
    at += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const bpp = colour === 6 ? 4 : 3;
  const stride = width * bpp;
  const rgba = new Uint8Array(width * height * 4);
  const prev = new Uint8Array(stride);
  const row = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const v = raw[y * (stride + 1) + 1 + x];
      const a = x >= bpp ? row[x - bpp] : 0;
      const b = prev[x];
      const c = x >= bpp ? prev[x - bpp] : 0;
      const p = a + b - c;
      const pa = Math.abs(p - a);
      const pb = Math.abs(p - b);
      const pc = Math.abs(p - c);
      const paeth = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      row[x] = (v + (filter === 0 ? 0 : filter === 1 ? a : filter === 2 ? b : filter === 3 ? (a + b) >> 1 : paeth)) & 255;
    }
    for (let x = 0; x < width; x++) {
      for (let k = 0; k < 3; k++) rgba[(y * width + x) * 4 + k] = row[x * bpp + k];
      rgba[(y * width + x) * 4 + 3] = bpp === 4 ? row[x * 4 + 3] : 255;
    }
    prev.set(row);
  }
  return { width, height, rgba };
}

// The images a layout names, as the oracle's container saw them: run.sh mounts
// the layouts folder at /layouts, and any other path is missing there too.
function oracleImage(path: string): ImageState {
  const m = /^\/layouts\/([^/]+\.png)$/.exec(path);
  const file = m ? join(DIR, 'layouts', m[1]) : '';
  if (file === '' || !existsSync(file)) return { kind: 'none' };
  return { kind: 'image', ...pngSize(readFileSync(file)) };
}

function viewObjectSize(vo: OracleViewObject): number {
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (const d of [...vo.solid, ...vo.transparent]) {
    for (const v of d.verts) {
      for (let k = 0; k < 3; k++) {
        lo[k] = Math.min(lo[k], v[k]);
        hi[k] = Math.max(hi[k], v[k]);
      }
    }
  }
  return Math.max(1, hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
}

// The font a controller object's label is drawn in, its metrics read from
// disk (its atlas is not needed for the draws' geometry).
const CONTROLLER_FONT = (
  JSON.parse(readFileSync(join(import.meta.dirname, '..', 'src', 'web', 'label-fonts', 'label-font-metrics.json'), 'utf8')) as { fonts: LabelFont[] }
).fonts.find((f) => f.size === CONTROLLER_LABEL_FONT);

// The viewer's name for each draw call the dump records.
const VIEW_DRAW_KIND: Record<string, ViewDraw['kind']> = { lines: 'lines', texture: 'texture', triangles: 'triangles', meshSolids: 'mesh', colorTexture: 'text' };

// The controller enclosure as the viewer ships it, parsed as xLights' xlMesh
// reads it (its triangles' vertex count and bounds, which the dump records).
const CONTROLLER_OBJ = parseObj(readFileSync(join(import.meta.dirname, '..', 'src', 'web', 'meshobjects', CONTROLLER_MESH), 'utf8'));

function compareViewDraws(where: string, want: OracleViewDraw[], got: ViewDraw[], tol: number): void {
  assert.deepEqual(
    got.map((d) => d.kind),
    want.map((d) => VIEW_DRAW_KIND[d.kind] ?? d.kind),
    `${where}: draw calls`,
  );
  for (let i = 0; i < want.length; i++) {
    const w = want[i];
    const g = got[i];
    const at = `${where} call ${i} (${w.kind})`;
    if (g.kind === 'mesh') {
      // drawMeshSolids at brightness 100, of xLights' own enclosure, under
      // the same matrix.
      assert.ok(w.file?.endsWith(`/meshobjects/${CONTROLLER_MESH}`), `${at}: the mesh is ${w.file}`);
      assert.equal(w.brightness, 100, `${at}: brightness`);
      assert.equal(CONTROLLER_OBJ.positions.length / 3, w.corners, `${at}: the enclosure's vertex count`);
      const b = CONTROLLER_OBJ.bounds;
      const bounds = [...b.min, ...b.max];
      assert.ok(bounds.every((v, k) => Math.abs(v - (w.bounds ?? [])[k]) <= 1e-5), `${at}: bounds [${bounds.join(', ')}], xLights [${w.bounds?.join(', ')}]`);
      // The turn and scale to a part in 1e4 of the largest of them, the
      // translation to the object's tolerance.
      const m = w.matrix ?? [];
      assert.equal(m.length, 16, `${at}: no matrix`);
      const lin = Math.max(1, ...m.slice(0, 12).map(Math.abs));
      for (let k = 0; k < 16; k++) {
        const lim = k >= 12 && k < 15 ? tol : REL_TOLERANCE * lin;
        assert.ok(Math.abs(g.matrix[k] - m[k]) <= lim, `${at}: matrix [${Array.from(g.matrix).join(', ')}], xLights [${m.join(', ')}] (element ${k})`);
      }
      continue;
    }
    const n = g.positions.length / 3;
    assert.equal(n, w.verts.length, `${at}: ${n} vertices, xLights ${w.verts.length}`);
    if (g.kind === 'text') assert.deepEqual(g.colour, w.colour, `${at}: colour`);
    if (g.kind === 'texture') {
      assert.equal(g.brightness, w.brightness, `${at}: brightness`);
      assert.equal(g.alpha, w.alpha, `${at}: alpha`);
      assert.deepEqual(oracleImage(g.image), { kind: 'image', width: w.imageWidth, height: w.imageHeight }, `${at}: image`);
    }
    for (let k = 0; k < n; k++) {
      const v = w.verts[k];
      const p = [g.positions[k * 3], g.positions[k * 3 + 1], g.positions[k * 3 + 2]];
      const off = Math.max(Math.abs(p[0] - v[0]), Math.abs(p[1] - v[1]), Math.abs(p[2] - v[2]));
      assert.ok(off <= tol, `${at} vertex ${k}: at [${p.map((x) => x.toFixed(5)).join(', ')}], xLights [${v.slice(0, 3).join(', ')}] (off ${off.toExponential(2)})`);
      if (g.kind === 'lines' || g.kind === 'triangles') {
        assert.deepEqual([...g.colours.subarray(k * 4, k * 4 + 4)], v.slice(3, 7), `${at} vertex ${k}: colour`);
      } else {
        assert.ok(Math.abs(g.uvs[k * 2] - v[3]) <= 1e-6 && Math.abs(g.uvs[k * 2 + 1] - v[4]) <= 1e-6, `${at} vertex ${k}: uv [${g.uvs[k * 2]}, ${g.uvs[k * 2 + 1]}], xLights [${v[3]}, ${v[4]}]`);
      }
    }
  }
}

// The frames of a layout's <oracleFrames>: per frame, every channel from 0,
// as tools/xlights-oracle/dump.cpp builds them.
// Each <frame>'s channel bytes and the frame time it is drawn at (ms, 0 when absent).
function oracleFrames(xml: string): { data: Uint8Array; ms: number }[] {
  const frames = child(parseXml(xml), 'oracleFrames');
  if (frames === undefined) return [];
  return children(frames, 'frame').map((f) => {
    const data = new Uint8Array(1 << 16);
    for (const set of children(f, 'set')) {
      let ch = Number(set.attrs.ch) - 1;
      for (const v of (set.attrs.values ?? '').split(',')) data[ch++] = Number(v);
    }
    return { data, ms: Number(f.attrs.ms ?? '0') };
  });
}

const IMAGES = join(DIR, 'images');
// The dump sees test/fixtures/xlights-oracle/images/ at /images.
function imageReady(file: string): boolean {
  return file.startsWith('/images/') && existsSync(join(IMAGES, file.slice('/images/'.length)));
}

const KIND: Record<string, number> = { triangles: DMX_TRIANGLES, lines: DMX_LINES, texture: DMX_TEXTURE };

// A mesh file as the viewer finds it, in the dump's terms: a built-in as its
// path from meshobjects/ (the dump's is under the container's resources),
// the dump's /images as itself; null when there is none.
const BUILTIN_MESHES = join(import.meta.dirname, '..', 'src', 'web', 'meshobjects');
// The places are the player's (meshPlaces), with the dump's /images as the show folder.
function meshKey(file: string): string | null {
  for (const place of meshPlaces(file)) {
    if ('builtin' in place) return `meshobjects/${place.builtin}`;
    if (imageReady(place.show)) return place.show;
  }
  return null;
}
const parsedMeshes = new Map<string, ParsedObj | null>();
function meshObj(file: string): ParsedObj | null {
  const key = meshKey(file);
  if (key === null) return null;
  let obj = parsedMeshes.get(key);
  if (obj === undefined) {
    const path = key.startsWith('meshobjects/') ? join(BUILTIN_MESHES, key.slice('meshobjects/'.length)) : join(IMAGES, key.slice('/images/'.length));
    obj = parseObj(readFileSync(path, 'utf8'));
    parsedMeshes.set(key, obj);
  }
  return obj;
}
const meshLookup: DmxMeshLookup = (file) => meshObj(file)?.bounds ?? null;

function dumpMeshKey(file: string): string {
  const at = file.indexOf('/meshobjects/');
  return at < 0 ? file : file.slice(at + 1);
}

// The eight corners of a box through a column-major matrix.
function corners(m: ArrayLike<number>, b: number[]): Vec3[] {
  const out: Vec3[] = [];
  for (let i = 0; i < 8; i++) {
    const p: Vec3 = [i & 1 ? b[3] : b[0], i & 2 ? b[4] : b[1], i & 4 ? b[5] : b[2]];
    out.push([0, 1, 2].map((r) => m[r] * p[0] + m[4 + r] * p[1] + m[8 + r] * p[2] + m[12 + r]) as Vec3);
  }
  return out;
}

// A mesh call: the file, brightness, the file's triangles and bounds as
// xLights loads them, the colours forced on its materials (those of the
// call's that the file uses), and its bounding box's corners through the
// matrix. In 2D the viewer's matrix is xLights' (the plane the model's
// flattening moves z to included: the Adv's 0.5; 0 for the Servo 3D and
// Skull), and its normal matrix is xLights' without the flattening (z times
// 1000 back, the plane out).
function compareMesh(where: string, w: OracleCall, c: DmxCall, is3d: boolean, plane: number): void {
  assert.deepEqual([meshKey(c.image), c.bright], [dumpMeshKey(w.image ?? ''), w.bright], `${where}: mesh file and brightness`);
  const obj = meshObj(c.image);
  assert.ok(obj !== null && c.matrix !== undefined, `${where}: no mesh`);
  const used = new Set(obj.groups.map((g) => g.material));
  assert.deepEqual(
    (c.colors ?? []).filter((f) => used.has(f.material)).map((f) => [f.material, ...f.rgba]),
    w.forced ?? [],
    `${where}: forced material colours`,
  );
  assert.equal(obj.positions.length / 3, w.corners, `${where}: vertices of the file's triangles`);
  const b = w.bounds as number[];
  // The dump writes each float to 9 significant digits, which reads back as that float.
  assert.deepEqual([...obj.bounds.min, ...obj.bounds.max].map(Math.fround), b.map(Math.fround), `${where}: the file's bounds`);
  const want = corners(w.matrix as number[], b);
  let lo = Infinity;
  let hi = -Infinity;
  for (const p of want) for (const x of p) {
    lo = Math.min(lo, x);
    hi = Math.max(hi, x);
  }
  const tol = REL_TOLERANCE * Math.max(1, hi - lo);
  const close = (got: Vec3[], exp: Vec3[], what: string): void => {
    for (let i = 0; i < 8; i++) {
      const off = Math.max(...[0, 1, 2].map((a) => Math.abs(got[i][a] - exp[i][a])));
      assert.ok(off <= tol * (what === 'normal' ? 1000 : 1), `${where}: ${what} corner ${i} at [${got[i].map((x) => x.toFixed(5))}], xLights [${exp[i]}]`);
    }
  };
  if (is3d) {
    assert.equal(c.normal ?? null, null, `${where}: normals turn with the view`);
    close(corners(c.matrix, b), want, 'matrix');
  } else {
    close(corners(c.matrix, b), want, 'matrix');
    assert.ok(c.normal, `${where}: a 2D mesh's normal matrix`);
    close(
      corners(c.normal, b),
      want.map((p) => [p[0], p[1], (p[2] - plane) * 1000]),
      'normal',
    );
  }
}

function compareCalls(where: string, want: OracleCall[], got: DmxCall[], g: DmxGeometry, is3d: boolean, plane: number): void {
  const label = (kind: string, n: number): string => (kind === 'meshWireframe' ? 'wire' : kind.startsWith('mesh') ? 'mesh' : `${KIND[kind]}x${n}`);
  assert.deepEqual(
    got.map((c) => (c.kind === DMX_MESH ? (c.wire === true ? 'wire' : 'mesh') : `${c.kind}x${c.count}`)),
    want.map((c) => label(c.kind, c.v.length)),
    `${where}: draw calls (kind x vertices; 0 triangles, 1 lines, 2 texture; mesh, wire)`,
  );
  for (let k = 0; k < want.length; k++) {
    const w = want[k];
    const c = got[k];
    if (c.kind === DMX_MESH) {
      compareMesh(`${where} call ${k}`, w, c, is3d, plane);
      continue;
    }
    let lo = Infinity;
    let hi = -Infinity;
    for (const v of w.v) for (let a = 0; a < 3; a++) {
      lo = Math.min(lo, v[a]);
      hi = Math.max(hi, v[a]);
    }
    const tol = REL_TOLERANCE * Math.max(1, hi - lo);
    if (w.kind === 'texture') {
      assert.deepEqual([c.image, c.bright, c.alpha], [w.image, w.bright, w.alpha], `${where} call ${k}: texture`);
    }
    for (let i = 0; i < w.v.length; i++) {
      const at = c.first + i;
      const p = [g.pos[at * 3], g.pos[at * 3 + 1], g.pos[at * 3 + 2]];
      const off = Math.max(...[0, 1, 2].map((a) => Math.abs(p[a] - w.v[i][a])));
      assert.ok(off <= tol, `${where} call ${k} vertex ${i}: at [${p.map((x) => x.toFixed(5))}], xLights [${w.v[i].slice(0, 3)}]`);
      if (w.kind === 'texture') {
        assert.deepEqual([g.uv[at * 2], g.uv[at * 2 + 1]], w.v[i].slice(3), `${where} call ${k} vertex ${i}: uv`);
      } else {
        assert.deepEqual([...g.col.subarray(at * 4, at * 4 + 4)], w.v[i].slice(3), `${where} call ${k} vertex ${i}: colour`);
      }
    }
  }
}

const pin = readFileSync(PIN_FILE, 'utf8').trim();
// run.sh's "sources": the first 12 hex digits of the sha256 of one line per
// file, "<sha256 of the file> <name>\n", in this order.
const dumpSources = sha256(
  ['Dockerfile', 'CMakeLists.txt', 'dump.cpp']
    .map((f) => `${sha256(readFileSync(join(ORACLE_TOOL_DIR, f), 'utf8'))} ${f}\n`)
    .join(''),
).slice(0, 12);
const layouts = readdirSync(join(DIR, 'layouts'))
  .filter((f) => f.endsWith('.xml'))
  .sort();

test('the oracle fixtures are one set: a pinned commit, and a layout for every dump and networks file', () => {
  assert.match(pin, /^[0-9a-f]{40}$/, 'tools/xlights-oracle/XLIGHTS_COMMIT');
  assert.ok(layouts.length > 0);
  const orphans = [
    ...readdirSync(DIR).filter((f) => f.endsWith('.json')),
    ...readdirSync(join(DIR, 'networks')).map((f) => `networks/${f}`),
  ].filter((f) => !layouts.includes(`${basename(basename(f, '.json'), '.xml')}.xml`));
  assert.deepEqual(orphans, [], `files with no layouts/<name>.xml; ${REGENERATE}, which deletes stale dumps`);
  const notBuiltLayouts = Object.keys(NOT_BUILT).filter((k) => !layouts.includes(`${k.slice(0, k.indexOf(': '))}.xml`));
  if (OTHER_DIR === undefined) assert.deepEqual(notBuiltLayouts, [], 'NOT_BUILT keys with no layout');
});

for (const file of layouts) {
  const name = basename(file, '.xml');
  const jsonPath = join(DIR, `${name}.json`);
  if (!existsSync(jsonPath)) {
    test(`${name}: has its xLights dump`, () => {
      assert.fail(`test/fixtures/xlights-oracle/${name}.json is missing; ${REGENERATE}`);
    });
    continue;
  }
  const oracle = JSON.parse(readFileSync(jsonPath, 'utf8')) as Oracle;
  const xml = readFileSync(join(DIR, 'layouts', file), 'utf8');
  const networksPath = join(DIR, 'networks', file);
  const networks = existsSync(networksPath) ? readFileSync(networksPath, 'utf8') : undefined;
  // The dump of a layout with no networks file ran with an empty
  // OutputManager: no controllers at all, which is <Networks/>. To the
  // viewer, no networks file means the controllers are not known.
  const layout = loadShowLayout(xml, networks ?? '<Networks/>');
  const show = buildShow(layout, { storedOffset: (c) => c });
  const notBuilt = Object.keys(NOT_BUILT)
    .filter((k) => k.startsWith(`${name}: `))
    .map((k) => k.slice(name.length + 2))
    .sort();

  test(`${name}: the dump is of this layout, from the pinned xLights commit`, () => {
    assert.equal(
      oracle.dumpSources,
      dumpSources,
      `${name}.json was made by ${oracle.dumpSources ?? 'a dump that did not record its sources'}, the oracle sources are ${dumpSources}; ${REGENERATE}`,
    );
    assert.equal(oracle.xlightsCommit, pin, `${name}.json is from xLights ${oracle.xlightsCommit}, the pin is ${pin}; ${REGENERATE}`);
    assert.equal(oracle.layoutSha256, sha256(xml), `layouts/${file} changed since ${name}.json was made; ${REGENERATE}`);
    assert.equal(
      oracle.networksSha256,
      networks === undefined ? '' : sha256(networks),
      `networks/${file} changed, appeared or went since ${name}.json was made; ${REGENERATE}`,
    );
  });

  test(`${name}: the viewer loads the models xLights loads`, () => {
    assert.equal(layout.is3d, oracle.is3d, '3D mode');
    assert.deepEqual(oracle.notLoaded, [], 'models xLights did not load');
    assert.deepEqual(
      layout.skipped.map((s) => s.name).sort(),
      notBuilt,
      `models the viewer skipped: ${layout.skipped.map((s) => `${s.name} (${s.reason})`).join('; ')}`,
    );
    assert.deepEqual(
      layout.models.map((m) => m.name).sort(),
      oracle.models
        .map((m) => m.name)
        .filter((n) => !notBuilt.includes(n))
        .sort(),
    );
    // A model outside the preview is not drawn; the viewer keeps the ones
    // a model of the preview follows, as links of its chain.
    for (const n of oracle.outsidePreview ?? []) {
      assert.ok(!layout.models.some((m) => m.name === n), `${n} is outside xLights' house preview, but the viewer draws it`);
      const followed = layout.models.some((m) => m.motionParent.trim() === n) || layout.motionParents.some((m) => m.motionParent.trim() === n);
      assert.equal(layout.motionParents.some((m) => m.name === n), followed, `${n}: followed ${followed}, in motionParents ${!followed}`);
    }
  });

  if (OTHER_DIR === undefined) test(`${name}: no two models came out the same by accident`, () => {
    const seen = new Map<string, string>();
    const unexpected: string[] = [];
    for (const om of oracle.models) {
      const sig = signature(om);
      const earlier = seen.get(sig);
      if (earlier !== undefined && !SAME_ON_PURPOSE.has(`${name}: ${earlier} = ${om.name}`)) {
        unexpected.push(`${earlier} = ${om.name}`);
      }
      seen.set(sig, om.name);
    }
    assert.deepEqual(unexpected, [], 'models with the same lights in xLights');
  });

  const frames = oracleFrames(xml);
  // The DMX models with draws: an Image's or Label's draws are its calls.
  // Keyed on the dump's types, not on what the viewer built: a model xLights
  // draws as DMX must be compared, whatever the viewer makes of it.
  const dmxOracle = oracle.models.filter((om) => om.draws !== undefined && isDmx(om));
  if (oracle.models.some(isDmx) && (frames.length > 0 || dmxOracle.length > 0)) {
    test(`${name}: every DMX model draws what xLights draws, frame by frame`, () => {
      assert.ok(dmxOracle.length > 0, 'the dump has no draws: regenerate it');
      // Each model is drawn once with every channel 0 first, at time 0, as the dump does.
      const g = new DmxGeometry();
      show.fillDmx(new Uint8Array(1 << 16), g, imageReady, 0, meshLookup);
      for (let f = 0; f < frames.length; f++) {
        show.fillDmx(frames[f].data, g, imageReady, frames[f].ms, meshLookup);
        for (const om of dmxOracle) {
          const want = (om.draws as OracleDmxFrame[])[f];
          const d = g.models.find((m) => m.name === om.name);
          const where = `${om.name} frame ${f}`;
          if (d === undefined) {
            assert.deepEqual(want, { solid: [], transparent: [] }, `${where}: not drawn, xLights draws it`);
            continue;
          }
          // The Adv flattens a 2D layout to the 0.5 plane, the Servo 3D and Skull to 0.
          const plane = layout.models.find((m) => m.name === om.name)?.built.dmx?.kind === 'movingHeadAdv' ? 0.5 : 0;
          compareCalls(`${where} solid`, want.solid, d.solid, g, layout.is3d, plane);
          compareCalls(`${where} transparent`, want.transparent, d.transparent, g, layout.is3d, plane);
        }
      }
    });
  }

  // A 2D layout's DMX shapes on the 0.5 plane draw in front of the lights at
  // z = 0, though the line is listed, and so drawn, after them: xLights'
  // 2D preview has a LEQUAL depth buffer (ModelPreview::RequiresDepthBuffer).
  // With glm::ortho a higher z is nearer, so "in front" is a greater z.
  if (name === 'dmx-over-lights-2d') {
    test(`${name}: the DMX shapes are in front of the lights they overlap, in xLights and in the viewer`, () => {
      const order = layout.models.map((m) => m.name);
      assert.ok(order.indexOf('Overlap Line') > order.indexOf('Overlap Head'), 'the line is listed after the head');
      assert.ok(order.indexOf('Overlap Line') > order.indexOf('Overlap General'), 'the line is listed after the General');
      const line = oracle.models.find((m) => m.name === 'Overlap Line');
      assert.ok(line !== undefined);
      const lightZ = line.nodes.flatMap((n) => n.coords.map((c) => c[2]));
      assert.ok(lightZ.length > 0 && Math.max(...lightZ) === 0, 'xLights puts the line at z 0');
      const g = new DmxGeometry();
      show.fillDmx(frames[0].data, g, imageReady, 0, meshLookup);
      let lit = 0;
      for (const model of ['Overlap Head', 'Overlap General']) {
        const om = oracle.models.find((m) => m.name === model);
        const d = g.models.find((m) => m.name === model);
        assert.ok(om !== undefined && d !== undefined, `${model} draws`);
        const oracleZ = (om.draws as OracleDmxFrame[])[0].solid.flatMap((c) => c.v.map((v) => v[2]));
        assert.ok(oracleZ.length > 0 && Math.min(...oracleZ) > Math.max(...lightZ), `${model}: xLights draws it in front of the line`);
        for (const call of [...d.solid, ...d.transparent]) {
          if (call.kind === DMX_MESH) continue;
          for (let i = 0; i < call.count; i++) {
            lit++;
            const z = g.pos[(call.first + i) * 3 + 2];
            assert.ok(z > 0.4 && z < 0.6, `${model}: the viewer's vertex ${i} is on the 0.5 plane, z ${z}`);
          }
        }
      }
      assert.ok(lit > 0);
      const lights = show.pixels.positions;
      for (let i = 0; i < lights.length / 3; i++) assert.equal(lights[i * 3 + 2], 0, `light ${i} at z 0`);
    });
  }

  const followers = oracle.models.filter((om) => om.motion !== undefined);
  if (followers.length > 0) {
    test(`${name}: every model that follows a moving part moves as xLights moves it, frame by frame`, async () => {
      const notes: string[] = [];
      const pixels = async (): Promise<{ width: number; height: number; rgba: Uint8Array }> => ({ width: 1, height: 1, rgba: Uint8Array.of(200, 100, 50, 255) });
      const items = await surfaceItems(show, { resolve: containerFile, pixels, fonts: diskFonts }, notes);
      const motion = show.motion;
      assert.ok(motion !== null, 'the show moves nothing');
      const g = new DmxGeometry();
      show.fillDmx(new Uint8Array(1 << 16), g, imageReady, 0, meshLookup);
      let moving = 0;
      for (let f = 0; f < frames.length; f++) {
        show.fillDmx(frames[f].data, g, imageReady, frames[f].ms, meshLookup);
        for (const om of followers) {
          const where = `${om.name} frame ${f}`;
          const want = (om.motion as (number[] | null)[])[f];
          if (want !== null) moving++;
          const tol = REL_TOLERANCE * Math.max(modelSize(om), ...(om.moved?.[f] ?? []).flatMap((p) => p.map(Math.abs)));
          const mi = show.models.findIndex((m) => m.name === om.name);
          const sm = show.models[mi];
          // Lights: the follower's range of the batch, as moved, or where
          // the batch puts it when nothing moves it.
          if (om.moved !== undefined && om.active) {
            assert.ok(sm !== undefined, `${where}: not drawn`);
            let at = 0;
            let found = -1;
            for (let r = 0; r + 1 < motion.lightRanges.length; r += 2) {
              if (motion.lightRanges[r] === sm.firstLight) found = at;
              at += motion.lightRanges[r + 1] * 3;
            }
            const xyz = found >= 0 ? motion.lights.subarray(found) : show.pixels.positions.subarray(sm.firstLight * 3);
            const lights = om.moved[f];
            assert.equal(lights.length, sm.lightCount, `${where}: ${sm.lightCount} lights, xLights ${lights.length}`);
            lights.forEach((w, i) => {
              const off = Math.max(...w.map((v, k) => Math.abs(xyz[i * 3 + k] - v)));
              assert.ok(off <= tol, `${where} light ${i}: [${[...xyz.subarray(i * 3, i * 3 + 3)].join(', ')}], xLights [${w.join(', ')}] (off by ${off.toExponential(2)})`);
            });
          }
          if (om.movedBackground !== undefined) {
            const bg = show.backgrounds.find((b) => b.name === om.name);
            assert.ok(bg !== undefined, `${where}: xLights draws a background, the viewer has none`);
            const k = motion.backgroundRanks.indexOf(bg.rank);
            assert.ok(k >= 0, `${where}: the background does not follow`);
            const xyz = motion.backgroundPositions.subarray(k * 18, k * 18 + 18);
            const verts = om.movedBackground[f];
            assert.equal(verts.length, 18, `${where}: background vertices`);
            const btol = REL_TOLERANCE * Math.max(1, ...verts.map(Math.abs));
            verts.forEach((v, i) => assert.ok(Math.abs(xyz[i] - v) <= btol, `${where}: background vertex ${Math.floor(i / 3)} value ${i % 3} is ${xyz[i]}, xLights ${v}`));
          }
          if (om.frameDraws !== undefined) {
            const item = items.find((it) => it.node === sm?.firstNode);
            const k = motion.surfaceModels.indexOf(mi);
            assert.ok(item !== undefined && k >= 0, `${where}: the ${om.displayAs} does not follow`);
            const moved = { ...item, matrix: motion.surfaceMatrices.slice(k * 16, k * 16 + 16) };
            const dtol = REL_TOLERANCE * Math.max(modelSize(om), ...om.frameDraws[f].flatMap((d) => d.verts.flatMap((v) => v.slice(0, 3).map(Math.abs))));
            compareDraws({ ...om, name: where, draws: om.frameDraws[f] }, moved, dtol, layout.is3d);
          }
        }
      }
      assert.ok(moving > 0, 'xLights moved nothing: the layout tests nothing');
    });
  }

  for (const om of oracle.models) {
    const key = `${name}: ${om.name}`;
    if (NOT_BUILT[key] !== undefined) {
      test(`${key} matches xLights`, { skip: NOT_BUILT[key] }, () => {});
      continue;
    }
    test(`${key} matches xLights`, { todo: TODO[key] }, async () => {
      const vm = layout.models.find((m) => m.name === om.name);
      assert.ok(vm !== undefined, `${om.name} is not in the viewer's layout`);
      assert.equal(vm.active, om.active, `${om.name}: active is ${vm.active}, xLights ${om.active}`);
      const sm = show.models.find((m) => m.name === om.name);
      // An inactive Image or Label is drawn as an active one
      // (ImageModel.cpp:256 and LabelModel.cpp:125 never ask IsActive), so
      // it is checked as one below and is not in show.inactive.
      if (!om.active && vm.built.surface !== undefined) {
        assert.ok(!show.inactive.includes(om.name), `${om.name} is in show.inactive, but xLights draws an inactive ${om.type}`);
      }
      if (!om.active && vm.built.surface === undefined) {
        // Model::DisplayModelOnWindow (Model.cpp:3141) draws none of its
        // lights; CustomModel::DisplayModelOnWindow (CustomModel.cpp:148) has
        // added its background before that, in the model order its centre gives.
        assert.equal(sm, undefined, `${om.name} is drawn, but xLights does not draw an inactive model's lights`);
        assert.ok(show.inactive.includes(om.name), `${om.name} is not in show.inactive`);
        assert.equal(om.program, 'none', `${om.name}: xLights drew its lights`);
        const tol = REL_TOLERANCE * modelSize(om);
        const centre = vm.built.placement.centre;
        const centreOff = Math.max(...centre.map((v, k) => Math.abs(v - om.centre[k])));
        assert.ok(centreOff <= tol, `${om.name}: centre [${centre.join(', ')}], xLights [${om.centre.join(', ')}]`);
        compareBackground(om, vm, -1, show, tol);
        return;
      }
      assert.ok(sm !== undefined, `${om.name} is not drawn`);
      compareModel(om, vm, sm, show);
      // A follower's draws before any frame are moved by its parent's part
      // as the dump left it; its draws frame by frame are checked below.
      if (vm.built.surface !== undefined && om.motion === undefined) {
        assert.ok(om.draws !== undefined, `${name}.json has no draws for ${om.name}; ${REGENERATE}`);
        const notes: string[] = [];
        // Any picture that loads will do: the draws do not depend on its pixels.
        const pixels = async (): Promise<{ width: number; height: number; rgba: Uint8Array }> => ({ width: 1, height: 1, rgba: Uint8Array.of(200, 100, 50, 255) });
        const items = await surfaceItems(show, { resolve: containerFile, pixels, fonts: diskFonts }, notes);
        compareDraws(
          om,
          items.find((it) => it.node === sm.firstNode),
          REL_TOLERANCE * modelSize(om),
          show.layout.is3d,
        );
      }
    });
  }

  // The size and smoothing each light is drawn with, in every layout. xLights
  // passes drawPoints the model's PixelSize (at least 1, ModelPreview::
  // calcPixelSize) and whether the style is smooth; the circle styles draw
  // triangles instead, whose geometry the "circles" comparison covers.
  test(`${name}: every light is drawn at the size and smoothing xLights draws it`, () => {
    let checked = 0;
    for (const om of oracle.models) {
      if (om.lights === undefined || NOT_BUILT[`${name}: ${om.name}`] !== undefined) continue;
      const sm = show.models.find((m) => m.name === om.name);
      if (om.lights.length === 0 || om.nodes.length === 0) {
        assert.ok(sm === undefined || sm.lightCount === 0, `${om.name}: xLights draws no lights, the viewer draws ${sm?.lightCount}`);
        continue;
      }
      assert.ok(sm !== undefined, `${om.name} is not drawn`);
      assert.equal(om.lights.length, 1, `${om.name}: one call draws the lights`);
      const call = om.lights[0];
      for (let i = sm.firstLight; i < sm.firstLight + sm.lightCount; i++) {
        const style = show.pixels.style[i];
        const where = `${om.name} light ${i - sm.firstLight}`;
        if (call.kind === 'points') {
          // The shader's and the picker's size: max(PixelSize, 1).
          assert.equal(Math.max(show.pixels.sizePx[i], 1), call.size, `${where}: size in px`);
          // The radius the picker and the outline draw a point with is half
          // of setPointSize's size + 1 (src/web/pick.ts drawnRadiusPx).
          assert.equal(drawnRadiusPx(show.pixels.sizePx[i], style, 1, 1, 1000), (call.size + 1) / 2, `${where}: drawn radius`);
          assert.equal(style === 1, call.smooth, `${where}: smooth`);
          assert.ok(style === 0 || style === 1, `${where}: style ${style} is a circle, xLights draws a point`);
        } else {
          assert.equal(style, om.look.pixelStyle, `${where}: style`);
          assert.ok(style === 2 || style === 3, `${where}: style ${style} is a point, xLights draws a circle`);
        }
      }
      checked++;
    }
    assert.ok(checked > 0 || oracle.models.every((om) => om.lights === undefined || om.lights.length === 0), 'no model was compared');
  });

  const lightOracle = oracle.models.filter((om) => om.lightFrames !== undefined && NOT_BUILT[`${name}: ${om.name}`] === undefined);
  if (lightOracle.length > 0) {
    // What xLights hands the graphics context as each node's colour, frame
    // by frame, byte for byte against the viewer's show.fillColours, which
    // draws the light. The shipped macOS xLights is built with -ffast-math,
    // src/core/color.ts follows it, and the oracle is a plain Release build,
    // so a few bytes differ by 1 on purpose: LIGHT_TIES names each (layout,
    // model, frame, node) with both values, and the test fails both for a
    // difference not listed and for a listed one that went away.
    test(`${name}: every light is drawn with the colour xLights draws it with, frame by frame`, () => {
      const out = new Uint8Array(show.nodeCount * 4);
      const found: string[] = [];
      let compared = 0;
      for (let f = 0; f < frames.length; f++) {
        show.fillColours(frames[f].data, f, out);
        for (const om of lightOracle) {
          if (om.look.strobe) continue; // random in xLights (rand() % 5): not comparable
          const sm = show.models.find((m) => m.name === om.name);
          const calls = (om.lightFrames as OracleLightCall[][])[f];
          if (calls.length === 0) {
            assert.ok(sm === undefined || sm.lightCount === 0, `${om.name} frame ${f}: xLights draws no lights`);
            continue;
          }
          assert.ok(sm !== undefined, `${om.name} is not drawn`);
          const want = calls[0].colours as [number, number, number, number][];
          for (let n = 0; n < sm.nodeCount; n++) {
            const got = [...out.subarray((sm.firstNode + n) * 4, (sm.firstNode + n) * 4 + 4)];
            compared++;
            if (got.some((v, k) => v !== want[n][k])) found.push(`${name}: ${om.name} frame ${f} node ${n}: xLights [${want[n]}], viewer [${got}]`);
          }
        }
      }
      assert.ok(compared > 0, 'no node was compared');
      const known = LIGHT_TIES.filter((t) => t.layout === name).map((t) => `${name}: ${t.model} frame ${t.frame} node ${t.node}: xLights [${t.xlights}], viewer [${t.viewer}]`);
      assert.deepEqual(found, known, 'colours that differ from xLights, and the known ties (LIGHT_TIES)');
    });

    // Each attribute reached xLights' model as the layout wrote it (one it
    // does not know loads as its default), and changed what is drawn: a
    // control model with the same channels draws differently.
    if (name === 'light-colours') test(`${name}: the colour attributes took effect in xLights`, () => {
      for (const om of oracle.models) {
        const vm = layout.models.find((m) => m.name === om.name);
        if (vm === undefined || isDmx(om)) continue;
        const a = vm.element.attrs;
        const where = om.name;
        assert.equal(om.look.stringType, a.StringType ?? 'RGB Nodes', `${where}: StringType`);
        // Model::Setup forces RGB Only on a node of 3 or fewer channels.
        assert.equal(om.look.rgbwHandling, om.look.channelsPerNode <= 3 ? 'RGB Only' : (a.RGBWHandling ?? 'R=G=B -> W'), `${where}: RGBWHandling`);
        assert.equal(om.look.pixelSize, Number(a.PixelSize ?? 2), `${where}: PixelSize`);
        assert.equal(om.look.pixelStyle, Number(a.Antialias ?? 1), `${where}: Antialias`);
        assert.equal(om.look.transparency, Number(a.Transparency ?? 0), `${where}: Transparency`);
        assert.equal(om.look.blackTransparency, Number(a.BlackTransparency ?? 0), `${where}: BlackTransparency`);
        assert.equal(om.look.dimming, vm.dimmingCurve !== undefined || vm.modelBrightness !== undefined, `${where}: a dimming curve or ModelBrightness`);
        if (vm.built.surface?.kind === 'image') assert.equal(om.look.offBrightness, Number(a.OffBrightness ?? 80), `${where}: OffBrightness`);
      }
      const colours = (model: string): string => {
        const om = oracle.models.find((m) => m.name === model);
        assert.ok(om?.lightFrames !== undefined, `${model} has no frames`);
        // Frame 2 gives each of these models the same channels.
        return JSON.stringify(om.lightFrames[2][0].colours);
      };
      // Same channels, one attribute each: every variant differs from its control.
      for (const model of ['Col RGBW RgbOnly', 'Col RGBW WhiteOnly', 'Col RGBW Advanced', 'Col RGBW WhiteAll']) {
        assert.notEqual(colours(model), colours('Col RGBW'), `${model} draws as the unset RGBWHandling`);
      }
      assert.equal(colours('Col RGBW Same'), colours('Col RGBW'), 'R=G=B -> W is the default');
      for (const model of ['Col Gamma', 'Col Dim', 'Col Channels', 'Col Brightness Down', 'Col Brightness Up', 'Col Trans', 'Col BlackTrans', 'Col Both']) {
        assert.notEqual(colours(model), colours('Col RGB'), `${model} draws as a plain RGB string`);
      }
      assert.notEqual(colours('Col Style3'), colours('Col Style2'), 'Transparency changes the circle style');
    });
  }

  // The picture an Image draws, byte for byte: xLights' ImageModel turns the
  // file's pixels into the base texture (White As Alpha, in colour mode the
  // grey conversion) and the colour overlay (its alpha scaled so the
  // brightest pixel is opaque); imageTextures does the same for the viewer.
  const texturedOracle = oracle.models.filter((om) => om.textures !== undefined && NOT_BUILT[`${name}: ${om.name}`] === undefined);
  if (texturedOracle.length > 0) {
    test(`${name}: every Image's textures are the bytes xLights makes of its picture`, () => {
      for (const om of texturedOracle) {
        const want = om.textures as NonNullable<OracleModel['textures']>;
        const surface = show.surfaces.find((s) => show.models[s.model].name === om.name);
        assert.ok(surface !== undefined && surface.surface.kind === 'image', `${om.name} is not an Image`);
        const m = /^\/layouts\/([^/]+\.png)$/.exec(surface.surface.file);
        assert.ok(m !== null, `${om.name}: ${surface.surface.file} is not a picture of the oracle's container`);
        const pic = decodePng(readFileSync(join(DIR, 'layouts', m[1])));
        assert.deepEqual([pic.width, pic.height], [want.width, want.height], `${om.name}: picture size`);
        const colour = imageColourMode(surface.stringType);
        const got = imageTextures(pic.rgba.slice(), pic.width, pic.height, surface.surface.whiteAsAlpha, colour);
        assert.equal(sha256(got.base), want.base, `${om.name}: base texture`);
        // Outside colour mode xLights creates the overlay from the same bytes.
        assert.equal(sha256(got.overlay ?? got.base), want.overlay, `${om.name}: colour overlay texture`);
      }
    });
  }

  // An Image's textured draw: its brightness is OffBrightness plus the rest
  // of the 100 by the node's brightest byte over 255, and its alpha comes
  // from Transparency; an RGB node's colour overlay is the node's colour.
  const imageOracle = oracle.models.filter((om) => om.imageFrames !== undefined && NOT_BUILT[`${name}: ${om.name}`] === undefined);
  if (imageOracle.length > 0) {
    test(`${name}: every Image is drawn with the brightness and alpha xLights draws it with, frame by frame`, () => {
      const out = new Uint8Array(show.nodeCount * 4);
      let pictures = 0;
      for (let f = 0; f < frames.length; f++) {
        show.fillColours(frames[f].data, f, out);
        for (const om of imageOracle) {
          const want = (om.imageFrames ?? [])[f];
          const sm = show.models.find((m) => m.name === om.name);
          assert.ok(sm !== undefined, `${om.name} is not drawn`);
          const surface = show.surfaces.find((s) => s.model === show.models.indexOf(sm));
          assert.ok(surface !== undefined && surface.surface.kind === 'image', `${om.name} is not an Image`);
          const [r, g, b] = out.subarray(surface.node * 4, surface.node * 4 + 3);
          const where = `${om.name} frame ${f}`;
          if (want.picture !== null) {
            pictures++;
            assert.equal(imageBrightness(surface.surface.offBrightness, imageChannelValue(r, g, b)), want.picture.brightness, `${where}: brightness`);
            assert.equal(imageAlpha(surface.transparency), want.picture.alpha, `${where}: alpha`);
          }
          if (want.overlay !== null) assert.deepEqual([r, g, b, 255], want.overlay, `${where}: colour overlay`);
        }
      }
      assert.ok(pictures > 0, 'no picture was drawn');
      // A model whose picture is missing is drawn as the red box in both.
      for (const om of imageOracle) {
        const lit = (om.imageFrames ?? []).some((i) => i.picture !== null);
        assert.equal(lit, om.name !== 'Img Missing' || name !== 'light-colours', `${om.name}: xLights draws its picture`);
      }
    });
  }

  // The view objects, Terrain flat in both (terrainObject in
  // src/core/view-objects.ts).
  const scene = sceneObjects(layout, { image: oracleImage, labelFont: CONTROLLER_FONT });
  test(`${name}: the viewer draws the view objects xLights draws`, () => {
    assert.deepEqual(
      layout.viewObjects.map((v) => v.name),
      oracle.viewObjects.map((v) => v.name),
      'view objects, in name order',
    );
    const drawing = oracle.viewObjects.filter((v) => v.solid.length + v.transparent.length > 0).map((v) => v.name);
    assert.deepEqual(
      scene.objects.filter((o) => o.solid.length + o.transparent.length > 0).map((o) => o.name),
      drawing,
    );
  });
  for (const ov of oracle.viewObjects) {
    const so = scene.objects.find((o) => o.name === ov.name);
    if (so === undefined) continue;
    test(`${name}: view object ${ov.name} matches xLights`, () => {
      const tol = REL_TOLERANCE * viewObjectSize(ov);
      compareViewDraws(`${ov.name} solid`, ov.solid, so.solid, tol);
      compareViewDraws(`${ov.name} transparent`, ov.transparent, so.transparent, tol);
    });
  }
}

// The controller capabilities ReworkStartChannel reads
// (src/core/controller-caps.ts), against what xLights' ControllerCaps gives
// every variant in the pinned commit's resources/controllers (the dump's --caps).
interface CapsVariant {
  vendor: string;
  model: string;
  variant: string;
  altVariants: string[];
  altNames: string[];
  dmxAfterPixels: boolean;
  needsFullUniverseForDMX: boolean;
  supportsUniversePerString: boolean;
  configDriver: string;
  maxPixelPort: number;
  maxSerialPort: number;
  maxLEDPanelMatrixPort: number;
  maxVirtualMatrixPort: number;
}
{
  const caps = JSON.parse(readFileSync(join(DIR, 'caps', 'controller-caps.json'), 'utf8')) as {
    dumpSources: string;
    xlightsCommit: string;
    variants: CapsVariant[];
    resolutions: { vendor: string; model: string; variant: string; to: [string, string, string] }[];
  };
  const flagsOf = (v: CapsVariant): number =>
    (v.dmxAfterPixels ? 1 : 0) |
    (v.needsFullUniverseForDMX ? 2 : 0) |
    (v.supportsUniversePerString ? 4 : 0) |
    (v.maxPixelPort === 0 && v.maxSerialPort === 0 && v.maxLEDPanelMatrixPort === 0 && v.maxVirtualMatrixPort === 0 ? 8 : 0);

  test('caps/controller-caps.json is from the pinned xLights commit and these oracle sources', () => {
    assert.equal(caps.dumpSources, dumpSources, `controller-caps.json was made by ${caps.dumpSources}, the oracle sources are ${dumpSources}; ${REGENERATE}`);
    assert.equal(caps.xlightsCommit, pin, `controller-caps.json is from xLights ${caps.xlightsCommit}, the pin is ${pin}; ${REGENERATE}`);
    assert.ok(caps.variants.length > 100);
  });

  test('CONTROLLER_CAPS lists every variant, its old names and its capabilities, in order', () => {
    assert.deepEqual(
      capsRows(),
      caps.variants.map((v) => ({ vendor: v.vendor, model: v.model, variant: v.variant, altVariants: v.altVariants, altNames: v.altNames, flags: flagsOf(v) })),
    );
  });

  test('resolveControllerVendor gives every old name, vendor and variant what xLights gives it', () => {
    assert.ok(caps.resolutions.length > caps.variants.length);
    // the old names are all there: each AltName, and a model under a vendor that is not its own
    for (const v of caps.variants) {
      for (const a of v.altNames) assert.ok(caps.resolutions.some((r) => r.vendor === v.vendor && r.model === a && r.variant === v.variant));
    }
    assert.ok(caps.resolutions.some((r) => r.vendor === 'Holiday Coro' && r.to[0] === 'HolidayCoro'));
    for (const r of caps.resolutions) {
      assert.deepEqual(resolveControllerVendor(r.vendor, r.model, r.variant), r.to, `${r.vendor} / ${r.model} / ${r.variant}`);
    }
  });

  test('runsFpp names the boards xLights configures through FPP, and no other', () => {
    for (const v of caps.variants) assert.equal(runsFpp(v.vendor, v.model), v.configDriver === 'FPP', `${v.vendor} / ${v.model} / ${v.variant}`);
    assert.ok(caps.variants.some((v) => v.vendor === 'Falcon' && v.configDriver === 'FPP'));
  });

  test('controllerCaps gives each variant the capabilities xLights gives it', () => {
    for (const v of caps.variants) {
      const f = flagsOf(v);
      const got = controllerCaps(v.vendor, v.model, v.variant);
      assert.deepEqual(
        got ?? { dmxAfterPixels: false, needsFullUniverseForDMX: false, supportsUniversePerString: false, noPorts: false },
        {
          dmxAfterPixels: (f & 1) !== 0,
          needsFullUniverseForDMX: (f & 2) !== 0,
          supportsUniversePerString: (f & 4) !== 0,
          noPorts: (f & 8) !== 0,
        },
        `${v.vendor} / ${v.model} / ${v.variant}`,
      );
    }
  });
}

// The meshes, materials and textures the DMX models and the controller object
// load, as xLights has them at the pin (meshFiles in each dump), against the
// files the viewer ships: no xLights checkout needed.
test('the viewer ships the same bytes as the mesh, material and texture files xLights loads', () => {
  const seen = new Map<string, string>();
  for (const file of layouts) {
    const json = join(DIR, `${basename(file, '.xml')}.json`);
    if (!existsSync(json)) continue;
    const o = JSON.parse(readFileSync(json, 'utf8')) as Oracle;
    for (const [rel, sha] of Object.entries(o.meshFiles)) {
      assert.equal(seen.get(rel) ?? sha, sha, `${rel}: two dumps hold different bytes`);
      seen.set(rel, sha);
    }
  }
  assert.ok(seen.size > 0, 'no dump loaded a mesh');
  for (const [rel, sha] of seen) {
    const shipped = join(BUILTIN_MESHES, rel);
    assert.ok(existsSync(shipped), `${rel} is loaded by xLights and not shipped (src/web/meshobjects)`);
    assert.equal(sha256(readFileSync(shipped)), sha, `${rel}: not the bytes xLights ships`);
  }
  // Every file the viewer ships has been loaded by a fixture, so its bytes are checked.
  if (OTHER_DIR === undefined) assert.deepEqual([...seen.keys()].sort(), [...BUILTIN_MESH_FILES].sort());
});
