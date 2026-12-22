// Exact-colour gate. Draws a synthetic show with the real renderer in the
// faithful look and reads every light back with gl.readPixels: the byte on
// screen at a light's centre must equal the colour the node pipeline
// (src/core/color.ts makeNodeColourPipeline, no dimming curve) gives for that
// node. The frame is cleared to opaque black, so an opaque node must come back
// unchanged.
//
// The show: rows of Single Line models, 18 PixelSize-20 lights each. Rows 0-11
// hold every (r, g, b) with each channel in 0, 1, 127, 128, 200, 255, as RGB
// nodes; rows 12 and 13 hold mixed values as GRB and BGR nodes, so the channel
// order is decoded too. It is drawn and read back once in each pixel style
// (Antialias) whose lights have the plain colour at their centre: 0 square, 1
// smooth, 2 solid circle. A blended circle (3) fades from the centre out, so no
// pixel of it is sure to have the plain colour.
//
// Result: window.__gate and the #result text. window.__gateRun() runs it again
// (after a resize, say). Open at /dev/gate.html under `pnpm dev`.

import { Renderer } from '../renderer.ts';
import { projectionMatrix, viewMatrix } from '../camera.ts';
import type { LayoutCamera } from '../../core/layout.ts';
import { buildShow, loadShowLayout } from '../../core/show.ts';
import { buildReverseCurve, makeNodeColourPipeline } from '../../core/color.ts';
import { mat4Multiply, mat4MulVec4, radians } from '../../core/math.ts';
import type { Look, LookRenderer } from '../types.ts';

const LEVELS = [0, 1, 127, 128, 200, 255];
const COLS = 18;
const SPACING = 100; // world units between lights
const PIXEL_SIZE = 20;
const STYLES = [0, 1, 2]; // Antialias
const MIXED: [number, number, number][] = [
  [3, 64, 99], [254, 2, 130], [17, 200, 33], [90, 91, 92], [250, 128, 4], [6, 7, 8],
  [129, 126, 1], [255, 254, 253], [100, 0, 50], [12, 240, 180], [64, 64, 192], [33, 77, 155],
  [201, 199, 202], [1, 255, 0], [128, 1, 254], [77, 33, 11], [160, 161, 32], [2, 4, 8],
];

interface Row {
  stringType: string;
  rgb: [number, number, number][]; // the colour wanted per light
}

function rows(): Row[] {
  const all: [number, number, number][] = [];
  for (const r of LEVELS) for (const g of LEVELS) for (const b of LEVELS) all.push([r, g, b]);
  const out: Row[] = [];
  for (let i = 0; i < all.length; i += COLS) out.push({ stringType: 'RGB Nodes', rgb: all.slice(i, i + COLS) });
  out.push({ stringType: 'GRB Nodes', rgb: MIXED });
  out.push({ stringType: 'BGR Nodes', rgb: MIXED.map(([r, g, b]) => [b, r, g]) });
  return out;
}

// The channel bytes a node of this string type stores for the colour.
function channelBytes(stringType: string, [r, g, b]: [number, number, number]): number[] {
  if (stringType === 'GRB Nodes') return [g, r, b];
  if (stringType === 'BGR Nodes') return [b, g, r];
  return [r, g, b];
}

function layoutXml(rs: Row[], style: number): string {
  const models = rs
    .map(
      (row, i) =>
        `<model name="Gate row ${i}" DisplayAs="Single Line" StringType="${row.stringType}" LayoutGroup="Default" ` +
        `StartChannel="${i * COLS * 3 + 1}" NumStrings="1" NodesPerString="${COLS}" Dir="L" ` +
        `WorldPosX="0" WorldPosY="${-i * SPACING}" WorldPosZ="0" X2="${(COLS - 1) * SPACING}" Y2="0" Z2="0" ` +
        `PixelSize="${PIXEL_SIZE}" Antialias="${style}" Transparency="0"/>`,
    )
    .join('\n');
  return `<xrgb><settings><LayoutMode3D value="1"/></settings><models type="rgb_effects">\n${models}\n</models></xrgb>`;
}

export interface GateMismatch {
  style: number; // Antialias
  row: number;
  col: number;
  stringType: string;
  expected: [number, number, number];
  got: [number, number, number];
}

export interface GateResult {
  pass: boolean;
  lights: number; // over every style, as the counts below
  exact: number; // centre pixel equals the pipeline colour
  neighbourhoodExact: number; // all 9 pixels of the centre 3x3 equal it
  pipelineIdentity: { checked: number; exact: number }; // RGB rows: pipeline output == stored bytes, alpha 255
  mismatches: GateMismatch[]; // at most 20
  canvas: [number, number];
  devicePixelRatio: number;
  minSpacingPx: number; // between neighbouring light centres, drawing-buffer pixels
  pointPx: number; // the largest square side xLights would use here: PixelSize * dpr + 1
  look: Look | 'renderer has no looks';
  error?: string;
}

// The grid in every style, as one result.
function run(renderer: Renderer, canvas: HTMLCanvasElement, gl: WebGL2RenderingContext): GateResult {
  const runs = STYLES.map((style) => runStyle(renderer, canvas, gl, style));
  const sum = (count: (r: GateResult) => number): number => runs.reduce((n, r) => n + count(r), 0);
  return {
    ...runs[0],
    pass: runs.every((r) => r.pass),
    lights: sum((r) => r.lights),
    exact: sum((r) => r.exact),
    neighbourhoodExact: sum((r) => r.neighbourhoodExact),
    pipelineIdentity: { checked: sum((r) => r.pipelineIdentity.checked), exact: sum((r) => r.pipelineIdentity.exact) },
    mismatches: runs.flatMap((r) => r.mismatches).slice(0, 20),
    error: runs.find((r) => r.error !== undefined)?.error,
  };
}

function runStyle(renderer: Renderer, canvas: HTMLCanvasElement, gl: WebGL2RenderingContext, style: number): GateResult {
  const rs = rows();
  const lights = rs.length * COLS;
  const channels = lights * 3;
  const frame = new Uint8Array(channels);
  rs.forEach((row, i) =>
    row.rgb.forEach((c, j) => {
      frame.set(channelBytes(row.stringType, c), (i * COLS + j) * 3);
    }),
  );

  const layout = loadShowLayout(layoutXml(rs, style));
  const show = buildShow(layout, { storedOffset: (c) => (c >= 0 && c < channels ? c : -1) });
  if (layout.skipped.length || show.nodeCount !== lights) {
    throw new Error(`synthetic layout built ${show.nodeCount} nodes, wanted ${lights}; skipped: ${JSON.stringify(layout.skipped)}`);
  }

  // The show orders models by name, so row i is not the i-th model: find each
  // grid cell's node and light. A Single Line node has one light.
  const nodeAt: number[] = new Array(lights).fill(-1); // grid cell (row * COLS + col) -> show node
  const lightAt: number[] = new Array(lights).fill(-1); // grid cell -> show light
  for (const m of show.models) {
    const i = Number(m.name.slice('Gate row '.length));
    if (m.nodeCount !== COLS || m.lightCount !== COLS) throw new Error(`${m.name}: ${m.nodeCount} nodes, ${m.lightCount} lights`);
    for (let j = 0; j < COLS; j++) {
      nodeAt[i * COLS + j] = m.firstNode + j;
      lightAt[i * COLS + j] = m.firstLight + j;
    }
  }
  if (nodeAt.includes(-1)) throw new Error('a grid cell has no node');

  // Expected bytes straight from the pipeline, independently of show.fillColours.
  const expected = new Uint8Array(lights * 4); // per grid cell
  let identityChecked = 0;
  let identityExact = 0;
  rs.forEach((row, i) => {
    const pipe = makeNodeColourPipeline(
      { stringType: row.stringType, rgbwHandling: '', customColor: '', superStringColours: [] },
      buildReverseCurve(undefined, undefined), // no curve: identity
      0,
      0,
    );
    for (let j = 0; j < COLS; j++) {
      const cell = i * COLS + j;
      pipe.colour(frame, cell * 3, expected, cell * 4);
      if (row.stringType === 'RGB Nodes') {
        identityChecked++;
        const [r, g, b] = row.rgb[j];
        if (expected[cell * 4] === r && expected[cell * 4 + 1] === g && expected[cell * 4 + 2] === b && expected[cell * 4 + 3] === 255) identityExact++;
      }
    }
  });

  const colours = new Uint8Array(lights * 4);
  show.fillColours(frame, 0, colours);

  let look: GateResult['look'] = 'renderer has no looks';
  const lr = renderer as Renderer & Partial<LookRenderer>;
  if (typeof lr.setLook === 'function') {
    lr.setLook('faithful');
    look = 'faithful';
  }
  renderer.resize();
  renderer.setPixels(show.pixels);
  renderer.setMeshes([]);
  renderer.setColours(colours);

  // A straight-on camera far enough back that the grid fills about 80% of the view.
  const w = canvas.width;
  const h = canvas.height;
  const gridW = (COLS - 1) * SPACING;
  const gridH = (rs.length - 1) * SPACING;
  const tanHalf = Math.tan(radians(22.5));
  const aspect = w / h;
  const dist = Math.max(gridH / 2 / (0.8 * tanHalf), gridW / 2 / (0.8 * tanHalf * aspect));
  const cam: LayoutCamera = {
    name: 'gate',
    is3d: true,
    posX: 0,
    posY: 0,
    posZ: 0,
    angleX: 0,
    angleY: 0,
    angleZ: 0,
    distance: -dist,
    zoom: 1,
    panX: -gridW / 2 - 1, // viewMatrix also translates x and y by 1
    panY: gridH / 2 - 1,
    panZ: 0,
    zoomCorrX: 0,
    zoomCorrY: 0,
  };
  const view = viewMatrix(cam);
  const proj = projectionMatrix(w, h);
  const pv = mat4Multiply(proj, view);
  const centres: [number, number][] = [];
  const p = show.pixels.positions;
  for (let cell = 0; cell < lights; cell++) {
    const l = lightAt[cell];
    if (show.pixels.nodeIndex[l] !== nodeAt[cell]) throw new Error(`light ${l} draws node ${show.pixels.nodeIndex[l]}, wanted ${nodeAt[cell]}`);
    const c = mat4MulVec4(pv, [p[l * 3], p[l * 3 + 1], p[l * 3 + 2], 1]);
    centres.push([((c[0] / c[3]) * 0.5 + 0.5) * w, ((c[1] / c[3]) * 0.5 + 0.5) * h]);
  }
  let minSpacing = Infinity;
  for (let i = 0; i < rs.length; i++) {
    for (let j = 0; j < COLS; j++) {
      const n = i * COLS + j;
      if (j + 1 < COLS) minSpacing = Math.min(minSpacing, Math.abs(centres[n + 1][0] - centres[n][0]));
      if (i + 1 < rs.length) minSpacing = Math.min(minSpacing, Math.abs(centres[n + COLS][1] - centres[n][1]));
    }
  }
  const dpr = typeof devicePixelRatio === 'number' && devicePixelRatio > 0 ? devicePixelRatio : 1;
  const pointPx = PIXEL_SIZE * dpr + 1;
  const base: GateResult = {
    pass: false,
    lights,
    exact: 0,
    neighbourhoodExact: 0,
    pipelineIdentity: { checked: identityChecked, exact: identityExact },
    mismatches: [],
    canvas: [w, h],
    devicePixelRatio: dpr,
    minSpacingPx: minSpacing,
    pointPx,
    look,
  };
  if (minSpacing < pointPx + 4) {
    return { ...base, error: `lights ${minSpacing.toFixed(1)} px apart, squares up to ${pointPx} px: the canvas is too small for the gate` };
  }

  // Draw and read in the same task: the drawing buffer is not preserved.
  renderer.render(view, proj);
  const buf = new Uint8Array(w * h * 4);
  gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, buf);

  const at = (x: number, y: number): number => (y * w + x) * 4;
  let exact = 0;
  let hood = 0;
  const mismatches: GateMismatch[] = [];
  for (let n = 0; n < lights; n++) {
    const x = Math.floor(centres[n][0]);
    const y = Math.floor(centres[n][1]);
    const e0 = expected[n * 4];
    const e1 = expected[n * 4 + 1];
    const e2 = expected[n * 4 + 2];
    const k = at(x, y);
    if (buf[k] === e0 && buf[k + 1] === e1 && buf[k + 2] === e2) {
      exact++;
    } else if (mismatches.length < 20) {
      const row = Math.floor(n / COLS);
      mismatches.push({ style, row, col: n % COLS, stringType: rs[row].stringType, expected: [e0, e1, e2], got: [buf[k], buf[k + 1], buf[k + 2]] });
    }
    let all = true;
    for (let dy = -1; dy <= 1 && all; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const q = at(x + dx, y + dy);
        if (buf[q] !== e0 || buf[q + 1] !== e1 || buf[q + 2] !== e2) {
          all = false;
          break;
        }
      }
    }
    if (all) hood++;
  }
  return {
    ...base,
    pass: exact === lights && hood === lights && identityExact === identityChecked,
    exact,
    neighbourhoodExact: hood,
    mismatches,
  };
}

function main(): void {
  const canvas = document.getElementById('view') as HTMLCanvasElement;
  const out = document.getElementById('result') as HTMLElement;
  const renderer = new Renderer(canvas);
  const gl = canvas.getContext('webgl2') as WebGL2RenderingContext;
  const go = (): GateResult => {
    let r: GateResult;
    try {
      r = run(renderer, canvas, gl);
    } catch (err) {
      r = {
        pass: false,
        lights: 0,
        exact: 0,
        neighbourhoodExact: 0,
        pipelineIdentity: { checked: 0, exact: 0 },
        mismatches: [],
        canvas: [canvas.width, canvas.height],
        devicePixelRatio: devicePixelRatio,
        minSpacingPx: 0,
        pointPx: 0,
        look: 'renderer has no looks',
        error: err instanceof Error ? err.message : String(err),
      };
    }
    (window as unknown as { __gate: GateResult }).__gate = r;
    out.className = r.pass ? 'pass' : 'fail';
    out.textContent =
      `${r.pass ? 'PASS' : 'FAIL'}  exact ${r.exact}/${r.lights}  3x3 ${r.neighbourhoodExact}/${r.lights}  ` +
      `pipeline identity ${r.pipelineIdentity.exact}/${r.pipelineIdentity.checked}  look ${r.look}  ` +
      `${r.canvas[0]}x${r.canvas[1]} dpr ${r.devicePixelRatio}  spacing ${r.minSpacingPx.toFixed(1)}px` +
      (r.error ? `\n${r.error}` : '') +
      r.mismatches
        .slice(0, 5)
        .map((m) => `\nAntialias ${m.style} row ${m.row} col ${m.col} ${m.stringType}: want ${m.expected.join(',')} got ${m.got.join(',')}`)
        .join('');
    return r;
  };
  (window as unknown as { __gateRun: () => GateResult }).__gateRun = go;
  // After layout, so the canvas has its size.
  requestAnimationFrame(() => {
    go();
  });
}

main();
