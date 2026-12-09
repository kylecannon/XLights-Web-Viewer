// Look test page: the cinematic and faithful looks side by side on one canvas.
//
//   ?mode=synthetic  (default) a few thousand lights in arches, lines and a
//                    cone, with animated colours, around a textured cube built
//                    from an in-memory OBJ and MTL and a generated texture
//   ?mode=show       pick an uncompressed .fseq, its layout XMLs, the .obj, its
//                    .mtl and texture images; the page plays it through Player
//                    with the textured mesh
//   ?mode=perf       a synthetic show of 300,000 lights (&lights=N to change)
//
// window.__look, for browser checks:
//   setLook(look)          switch looks
//   info()                 renderer.lookInfo() plus mode, light count, canvas size
//   measure(sizes?)        ms/frame per look and size, EXT_disjoint_timer_query_webgl2
//                          when the browser has it, else CPU time to a readPixels sync
//   leakCheck()            faithful frame bytes before and after a cinematic frame
//   player (show mode)     the Player
//   loseContext() / restoreContext()

import { Renderer } from '../renderer.ts';
import type { MeshBatch, PixelBatch } from '../renderer.ts';
import { Player, showPathCandidates } from '../player.ts';
import { OrbitController, projectionMatrix, viewMatrix } from '../camera.ts';
import type { LayoutCamera } from '../../core/layout.ts';
import { loadObjMaterials, meshBatch, meshModelMatrix, parseObj } from '../mesh.ts';
import { GpuTimer } from '../render/timer.ts';
import { boxedWorldMatrix, pugiFloat, pugiInt, pugiStr } from '../../core/geometry/boxed.ts';
import { parseXml } from '../../core/xml.ts';
import type { FileResolver, Look, ShowInputs } from '../types.ts';

function $(id: string): HTMLElement {
  const el = document.getElementById(id);
  if (!el) throw new Error(`missing #${id}`);
  return el;
}

const canvas = $('view') as HTMLCanvasElement;
const statusEl = $('status');
const lookBtn = $('look') as HTMLButtonElement;
const params = new URLSearchParams(location.search);
const mode = params.get('mode') ?? 'synthetic';
let look: Look = (params.get('look') as Look | null) ?? 'cinematic';
const notes: string[] = [];

function status(extra = ''): void {
  const lines = [`mode ${mode}  look ${look}  canvas ${canvas.width}x${canvas.height}`];
  const info = renderer().lookInfo();
  if (look === 'cinematic') lines.push(`HDR ${info.hdrFormat}, MSAA ${info.samples}x`);
  lines.push(...info.notes, ...notes);
  if (extra) lines.push(extra);
  statusEl.textContent = lines.join('\n');
}

// ------------------------------------------------------------------ synthetic scene

interface Synthetic {
  batch: PixelBatch;
  models: { from: number; to: number; kind: number }[];
}

// Lights in arches, lines and a cone, about 3 units apart, around a 300 x 150 x
// 200 box centred on the origin.
function syntheticLights(): Synthetic {
  const pos: number[] = [];
  const models: { from: number; to: number; kind: number }[] = [];
  const add = (kind: number, pts: [number, number, number][]): void => {
    const from = pos.length / 3;
    for (const p of pts) pos.push(p[0], p[1], p[2]);
    models.push({ from, to: pos.length / 3, kind });
  };
  // A row of arches in front of the box.
  for (let a = 0; a < 8; a++) {
    const cx = -280 + a * 80;
    const pts: [number, number, number][] = [];
    for (let i = 0; i < 80; i++) {
      const t = (i / 79) * Math.PI;
      pts.push([cx - 30 * Math.cos(t), 45 * Math.sin(t), 230]);
    }
    add(0, pts);
  }
  // Roof outline and corner verticals of the box.
  const edges: [number, number, number, number, number, number][] = [
    [-150, 150, 100, 150, 150, 100],
    [150, 150, 100, 150, 150, -100],
    [150, 150, -100, -150, 150, -100],
    [-150, 150, -100, -150, 150, 100],
    [-150, 0, 100, -150, 150, 100],
    [150, 0, 100, 150, 150, 100],
  ];
  for (const [x0, y0, z0, x1, y1, z1] of edges) {
    const len = Math.hypot(x1 - x0, y1 - y0, z1 - z0);
    const n = Math.round(len / 3);
    const pts: [number, number, number][] = [];
    for (let i = 0; i < n; i++) {
      const t = i / (n - 1);
      pts.push([x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, z0 + (z1 - z0) * t + 1.5]);
    }
    add(1, pts);
  }
  // Path lines along the drive.
  for (let l = 0; l < 4; l++) {
    const pts: [number, number, number][] = [];
    for (let i = 0; i < 200; i++) pts.push([-300 + i * 3, 2, 130 + l * 40]);
    add(2, pts);
  }
  // A cone tree to the right.
  for (let s = 0; s < 16; s++) {
    const ang = (s / 16) * Math.PI * 2;
    const pts: [number, number, number][] = [];
    for (let i = 0; i < 60; i++) {
      const t = i / 59;
      const r = 50 * (1 - t);
      pts.push([300 + r * Math.cos(ang), 2 + 180 * t, 60 + r * Math.sin(ang)]);
    }
    add(3, pts);
  }
  const n = pos.length / 3;
  const batch: PixelBatch = {
    positions: new Float32Array(pos),
    nodeIndex: Uint32Array.from({ length: n }, (_, i) => i),
    sizePx: new Float32Array(n).fill(10),
    style: new Uint8Array(n).fill(1),
    nodeCount: n,
    modelStart: Uint32Array.from(models.map((m) => m.from)),
  };
  return { batch, models };
}

// 300k lights (or ?lights=N): strings of 500 draped in rows over a wide yard.
function perfLights(total: number): Synthetic {
  const per = 500;
  const strings = Math.ceil(total / per);
  const n = strings * per;
  const pos = new Float32Array(n * 3);
  const models: { from: number; to: number; kind: number }[] = [];
  const cols = Math.ceil(Math.sqrt(strings));
  for (let s = 0; s < strings; s++) {
    const cx = ((s % cols) - cols / 2) * 40;
    const cz = (Math.floor(s / cols) - cols / 2) * 40;
    for (let i = 0; i < per; i++) {
      const k = (s * per + i) * 3;
      const t = i / per;
      pos[k] = cx + 15 * Math.cos(t * 20);
      pos[k + 1] = 2 + t * 150;
      pos[k + 2] = cz + 15 * Math.sin(t * 20);
    }
    models.push({ from: s * per, to: (s + 1) * per, kind: s % 4 });
  }
  return {
    batch: {
      positions: pos,
      nodeIndex: Uint32Array.from({ length: n }, (_, i) => i),
      sizePx: new Float32Array(n).fill(10),
      style: new Uint8Array(n).fill(1),
      nodeCount: n,
      modelStart: Uint32Array.from(models.map((m) => m.from)),
    },
    models,
  };
}

function hsv(h: number, s: number, v: number): [number, number, number] {
  const i = Math.floor(h * 6);
  const f = h * 6 - i;
  const p = v * (1 - s);
  const q = v * (1 - f * s);
  const t = v * (1 - (1 - f) * s);
  const m = [
    [v, t, p],
    [q, v, p],
    [p, v, t],
    [p, q, v],
    [t, p, v],
    [v, p, q],
  ][((i % 6) + 6) % 6];
  return [Math.round(m[0] * 255), Math.round(m[1] * 255), Math.round(m[2] * 255)];
}

// Animated colours: arches chase in rainbow, outlines twinkle warm white with
// half their bulbs off, path lines pulse red and green, the cone spirals.
function fillSynthetic(s: Synthetic, t: number, out: Uint8Array): void {
  for (const m of s.models) {
    const len = m.to - m.from;
    for (let i = m.from; i < m.to; i++) {
      const j = i - m.from;
      let c: [number, number, number];
      if (m.kind === 0) c = hsv((j / len + t * 0.2) % 1, 1, ((j + Math.floor(t * 30)) % 10) < 6 ? 1 : 0.05);
      else if (m.kind === 1) {
        const on = (j * 7919 + Math.floor(t * 4) * 104729) % 5 > 1;
        c = on ? [255, 190, 120] : [0, 0, 0];
      } else if (m.kind === 2) {
        const v = 0.5 + 0.5 * Math.sin(t * 3 + j * 0.15);
        c = j % 2 ? [Math.round(255 * v), 0, 0] : [0, Math.round(255 * v), 0];
      } else c = hsv((j / 30 + t * 0.5) % 1, 0.8, 1);
      out[i * 4] = c[0];
      out[i * 4 + 1] = c[1];
      out[i * 4 + 2] = c[2];
      out[i * 4 + 3] = 255;
    }
  }
}

// An asymmetric texture: brick courses with an arrow and an "F" that read
// upright only when V is flipped the way xLights flips it.
async function brickTexture(): Promise<Blob> {
  const c = new OffscreenCanvas(256, 256);
  const g = c.getContext('2d');
  if (!g) throw new Error('2d context');
  g.fillStyle = '#7a3b2a';
  g.fillRect(0, 0, 256, 256);
  g.strokeStyle = '#c8b8a0';
  g.lineWidth = 3;
  for (let y = 0; y < 256; y += 32) {
    g.beginPath();
    g.moveTo(0, y);
    g.lineTo(256, y);
    g.stroke();
    for (let x = (y / 32) % 2 ? 0 : 32; x < 256; x += 64) {
      g.beginPath();
      g.moveTo(x, y);
      g.lineTo(x, y + 32);
      g.stroke();
    }
  }
  g.fillStyle = '#f2e6a0';
  g.font = 'bold 120px sans-serif';
  g.fillText('F', 30, 150);
  g.beginPath();
  g.moveTo(190, 40);
  g.lineTo(230, 110);
  g.lineTo(150, 110);
  g.closePath();
  g.fill();
  return c.convertToBlob({ type: 'image/png' });
}

const CUBE_OBJ = [
  'mtllib cube.mtl',
  'v -150 0 100', 'v 150 0 100', 'v 150 150 100', 'v -150 150 100',
  'v -150 0 -100', 'v 150 0 -100', 'v 150 150 -100', 'v -150 150 -100',
  'vt 0 0', 'vt 3 0', 'vt 3 1.5', 'vt 0 1.5',
  'vn 0 0 1', 'vn 1 0 0', 'vn 0 0 -1', 'vn -1 0 0', 'vn 0 1 0',
  'usemtl brick',
  'f 1/1/1 2/2/1 3/3/1 4/4/1',
  'f 2/1/2 6/2/2 7/3/2 3/4/2',
  'f 6/1/3 5/2/3 8/3/3 7/4/3',
  'f 5/1/4 1/2/4 4/3/4 8/4/4',
  'usemtl roof',
  'f 4/1/5 3/2/5 7/3/5 8/4/5',
].join('\n');

const CUBE_MTL = ['newmtl brick', 'Kd 0.6 0.3 0.2', 'map_Kd tex/brick.png', '', 'newmtl roof', 'Kd 0.25 0.25 0.28'].join('\n');

async function syntheticMesh(): Promise<MeshBatch> {
  const obj = parseObj(CUBE_OBJ);
  const tex = await brickTexture();
  const files: Record<string, Blob> = { 'cube.mtl': new Blob([CUBE_MTL]), 'tex/brick.png': tex };
  const mats = await loadObjMaterials(obj, 'cube.obj', async (p) => files[p]);
  notes.push(...mats.warnings);
  return meshBatch(obj, meshModelMatrix([0, 0, 0], [0, 0, 0], [1, 1, 1]), 100, false, mats);
}

// ------------------------------------------------------------------ show mode

interface Picked {
  fseq?: File;
  rgbeffects?: File;
  networks?: File;
  others: File[];
}

function baseName(p: string): string {
  const parts = p.split(/[\\/]/);
  return parts[parts.length - 1];
}

function ext(name: string): string {
  const i = name.lastIndexOf('.');
  return i < 0 ? '' : name.slice(i).toLowerCase();
}

// Picked files have no folders: match by file name, ignoring case; a layout's
// .obj that matches no name falls back to the only .obj picked.
function pickedResolver(p: Picked): FileResolver {
  return async (rel) => {
    const want = baseName(rel).toLowerCase();
    const hit = p.others.find((f) => f.name.toLowerCase() === want);
    if (hit) return hit;
    if (ext(want) === '.obj') {
      const objs = p.others.filter((f) => ext(f.name) === '.obj');
      if (objs.length === 1) return objs[0];
    }
    return undefined;
  };
}

// The resolver tried over xLights-style path candidates (player.ts showPathCandidates).
function candidatesResolver(resolve: FileResolver): FileResolver {
  return async (p) => {
    for (const c of showPathCandidates(p)) {
      const b = await resolve(c);
      if (b) return b;
    }
    return undefined;
  };
}

// The textured meshes for a loaded show: what Player.meshBatches does, plus materials.
async function texturedMeshes(player: Player, resolve: FileResolver): Promise<MeshBatch[]> {
  const show = player.show;
  if (!show) return [];
  const out: MeshBatch[] = [];
  const res = candidatesResolver(resolve);
  for (const vo of show.layout.viewObjects) {
    if (vo.displayAs !== 'Mesh' || pugiInt(vo.element, 'Active', 1) === 0) continue;
    const objPath = pugiStr(vo.element, 'ObjFile', '');
    const file = await res(objPath);
    if (!file) continue;
    const obj = parseObj(await file.text());
    const mats = await loadObjMaterials(obj, objPath, res);
    notes.push(...mats.warnings.map((w) => `mesh: ${w}`));
    out.push(meshBatch(obj, boxedWorldMatrix(vo.element, show.layout.is3d), pugiFloat(vo.element, 'Brightness', 100), pugiStr(vo.element, 'MeshOnly', '0') === '1', mats));
  }
  return out;
}

// ------------------------------------------------------------------ page

let syntheticRenderer: Renderer | null = null;
let player: Player | null = null;
function renderer(): Renderer {
  if (player) return player.renderer;
  if (syntheticRenderer) return syntheticRenderer;
  throw new Error('no renderer');
}

let controller: OrbitController | null = null;
let dirty = true;
const gl = (): WebGL2RenderingContext => canvas.getContext('webgl2') as WebGL2RenderingContext;

function currentMatrices(): { view: Float64Array; proj: Float64Array } {
  if (player) return { view: player.matrices().view, proj: projectionMatrix(canvas.width, canvas.height) };
  const cam = controller ? controller.current() : null;
  if (!cam) throw new Error('no camera');
  return { view: viewMatrix(cam), proj: projectionMatrix(canvas.width, canvas.height) };
}

function setLook(l: Look): void {
  look = l;
  if (player) player.setLook(l);
  else renderer().setLook(l);
  lookBtn.textContent = `look: ${l}`;
  dirty = true;
  if (player) player.requestRender();
  status();
}

lookBtn.addEventListener('click', () => {
  setLook(look === 'cinematic' ? 'faithful' : 'cinematic');
  lookBtn.blur();
});
$('hide').addEventListener('click', () => {
  $('panel').hidden = true;
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'h') $('panel').hidden = !$('panel').hidden;
  if (e.key === 'l') setLook(look === 'cinematic' ? 'faithful' : 'cinematic');
});

interface Measure {
  look: Look;
  size: [number, number];
  frames: number;
  medianMs: number;
  p90Ms: number;
  method: string;
}

function nextFrame(): Promise<number> {
  return new Promise((r) => requestAnimationFrame(r));
}

let measuring = false;

// Renders `frames` frames per look and size and times them.
async function measure(sizes: [number, number][] = [[1280, 720], [2560, 1440]], frames = 60): Promise<Measure[]> {
  measuring = true;
  const g = gl();
  const timer = new GpuTimer(g);
  const dpr = devicePixelRatio || 1;
  const keep = { w: canvas.style.width, h: canvas.style.height, look };
  const out: Measure[] = [];
  const px = new Uint8Array(4);
  try {
    for (const [w, h] of sizes) {
      canvas.style.width = `${w / dpr}px`;
      canvas.style.height = `${h / dpr}px`;
      renderer().resize();
      await nextFrame();
      renderer().resize();
      for (const l of ['faithful', 'cinematic'] as Look[]) {
        renderer().setLook(l);
        const { view, proj } = currentMatrices();
        // Warm up: targets, programs, first uploads.
        for (let i = 0; i < 5; i++) {
          renderer().render(view, proj);
          await nextFrame();
        }
        const ms: number[] = [];
        let method = '';
        if (timer.available) {
          method = 'EXT_disjoint_timer_query_webgl2 (GPU time)';
          for (let i = 0; i < frames; i++) {
            timer.begin();
            renderer().render(view, proj);
            timer.end();
            await nextFrame();
            ms.push(...timer.poll());
          }
          for (let i = 0; i < 60 && timer.waiting; i++) {
            await nextFrame();
            ms.push(...timer.poll());
          }
        } else {
          method = 'CPU time of render() plus a 1-pixel readPixels sync (no timer query extension)';
          for (let i = 0; i < frames; i++) {
            g.readPixels(0, 0, 1, 1, g.RGBA, g.UNSIGNED_BYTE, px);
            const t0 = performance.now();
            renderer().render(view, proj);
            g.readPixels(0, 0, 1, 1, g.RGBA, g.UNSIGNED_BYTE, px);
            ms.push(performance.now() - t0);
            await nextFrame();
          }
        }
        ms.sort((a, b) => a - b);
        out.push({
          look: l,
          size: [canvas.width, canvas.height],
          frames: ms.length,
          medianMs: ms.length ? ms[Math.floor(ms.length / 2)] : NaN,
          p90Ms: ms.length ? ms[Math.floor(ms.length * 0.9)] : NaN,
          method,
        });
      }
    }
  } finally {
    timer.dispose();
    canvas.style.width = keep.w;
    canvas.style.height = keep.h;
    renderer().resize();
    renderer().setLook(keep.look);
    measuring = false;
    dirty = true;
    if (player) player.requestRender();
  }
  status(out.map((m) => `${m.look} ${m.size[0]}x${m.size[1]}: median ${m.medianMs.toFixed(2)} ms, p90 ${m.p90Ms.toFixed(2)} ms (${m.frames})`).join('\n'));
  return out;
}

// Faithful bytes must not depend on whether a cinematic frame came before.
function leakCheck(): { pixels: number; differing: number } {
  const g = gl();
  const r = renderer();
  const { view, proj } = currentMatrices();
  const w = g.drawingBufferWidth;
  const h = g.drawingBufferHeight;
  const a = new Uint8Array(w * h * 4);
  const b = new Uint8Array(w * h * 4);
  const keep = r.look;
  r.setLook('faithful');
  r.render(view, proj);
  g.readPixels(0, 0, w, h, g.RGBA, g.UNSIGNED_BYTE, a);
  r.setLook('cinematic');
  r.render(view, proj);
  r.setLook('faithful');
  r.render(view, proj);
  g.readPixels(0, 0, w, h, g.RGBA, g.UNSIGNED_BYTE, b);
  r.setLook(keep);
  let differing = 0;
  for (let i = 0; i < a.length; i += 4) {
    if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2] || a[i + 3] !== b[i + 3]) differing++;
  }
  dirty = true;
  const res = { pixels: w * h, differing };
  status(`faithful state check: ${differing} of ${w * h} pixels differ`);
  return res;
}

$('measure').addEventListener('click', () => {
  void measure();
});
$('leak').addEventListener('click', () => {
  leakCheck();
});

let loseExt: WEBGL_lose_context | null = null;
const api: Record<string, unknown> = {
  setLook,
  measure,
  leakCheck,
  info: () => ({ mode, ...renderer().lookInfo(), canvas: [canvas.width, canvas.height], dpr: devicePixelRatio, lights: lightCount, notes }),
  renderer: () => renderer(),
  // getExtension returns null while the context is lost, so the object is kept.
  loseContext: () => {
    loseExt = loseExt ?? gl().getExtension('WEBGL_lose_context');
    loseExt?.loseContext();
  },
  restoreContext: () => loseExt?.restoreContext(),
  glInfo: () => {
    const g = gl();
    const dbg = g.getExtension('WEBGL_debug_renderer_info');
    return {
      renderer: dbg ? g.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : g.getParameter(g.RENDERER),
      vendor: dbg ? g.getParameter(dbg.UNMASKED_VENDOR_WEBGL) : g.getParameter(g.VENDOR),
      timerQuery: g.getExtension('EXT_disjoint_timer_query_webgl2') !== null,
      colorBufferFloat: g.getExtension('EXT_color_buffer_float') !== null,
    };
  },
};
(window as unknown as { __look: unknown }).__look = api;
let lightCount = 0;

async function startSynthetic(perf: boolean): Promise<void> {
  const r = new Renderer(canvas, { look });
  syntheticRenderer = r;
  const total = Number(params.get('lights') ?? 300000);
  const s = perf ? perfLights(total) : syntheticLights();
  lightCount = s.batch.nodeIndex.length;
  r.setPixels(s.batch);
  if (!perf) r.setMeshes([await syntheticMesh()]);
  const colours = new Uint8Array(s.batch.nodeCount * 4);
  const cam: LayoutCamera = {
    name: 'look',
    is3d: true,
    posX: 0,
    posY: 0,
    posZ: 0,
    angleX: perf ? 25 : 8,
    angleY: perf ? 20 : -12,
    angleZ: 0,
    distance: perf ? -2600 : -820,
    zoom: 1,
    panX: perf ? 0 : -20,
    panY: perf ? -80 : -70,
    panZ: 0,
    zoomCorrX: 0,
    zoomCorrY: 0,
  };
  controller = new OrbitController(cam);
  controller.attach(canvas);
  controller.onChange = () => {
    dirty = true;
  };
  new ResizeObserver(() => {
    r.resize();
    dirty = true;
  }).observe(canvas);
  canvas.addEventListener('webglcontextrestored', () => {
    dirty = true;
  });
  const t0 = performance.now();
  const frozen = params.get('t');
  let first = true;
  const tick = (now: number): void => {
    requestAnimationFrame(tick);
    if (measuring) return;
    const t = frozen !== null ? Number(frozen) : (now - t0) / 1000;
    fillSynthetic(s, t, colours);
    r.setColours(colours);
    if (dirty || frozen === null) {
      const { view, proj } = currentMatrices();
      r.render(view, proj);
      dirty = false;
      if (first) status(`${lightCount} lights`);
      first = false;
    }
  };
  requestAnimationFrame(tick);
  lookBtn.textContent = `look: ${look}`;
  status(`${lightCount} lights`);
}

function startShow(): void {
  $('show-row').hidden = false;
  const p = new Player(canvas);
  player = p;
  api.player = p;
  p.setLook(look);
  lookBtn.textContent = `look: ${look}`;
  const picked: Picked = { others: [] };
  const fileInput = $('files') as HTMLInputElement;
  const cameraSelect = $('camera') as HTMLSelectElement;
  p.subscribe((s) => {
    if (cameraSelect.options.length !== s.cameras.length) {
      cameraSelect.replaceChildren(
        ...s.cameras.map((n) => {
          const o = document.createElement('option');
          o.value = n;
          o.textContent = n;
          return o;
        }),
      );
    }
    cameraSelect.value = s.cameraName;
    if (s.status !== 'ready') status(`${s.status}${s.message ? `: ${s.message}` : ''}`);
  });
  cameraSelect.addEventListener('change', () => p.setCamera(cameraSelect.value));
  $('seek').addEventListener('click', () => p.seek(Number(($('time') as HTMLInputElement).value)));
  $('play').addEventListener('click', () => p.toggle());
  fileInput.addEventListener('change', async () => {
    for (const f of Array.from(fileInput.files ?? [])) {
      const e = ext(f.name);
      if (e === '.fseq') picked.fseq = f;
      else if (e === '.xml') {
        const root = parseXml(await f.text()).name;
        if (root === 'xrgb') picked.rgbeffects = f;
        else if (root === 'Networks') picked.networks = f;
      } else picked.others.push(f);
    }
    fileInput.value = '';
    if (!picked.fseq) {
      status('pick the .fseq too');
      return;
    }
    const resolve = pickedResolver(picked);
    const inputs: ShowInputs = {
      sequence: picked.fseq,
      rgbeffects: picked.rgbeffects,
      networks: picked.networks,
      resolve,
      label: picked.fseq.name,
    };
    await p.load(inputs);
    if (p.getState().status !== 'ready') return;
    lightCount = p.show ? p.show.pixels.nodeIndex.length : 0;
    // Player draws the mesh untextured; replace it with the textured batches.
    const meshes = await texturedMeshes(p, resolve);
    if (meshes.length) p.renderer.setMeshes(meshes);
    p.setLook(look);
    p.requestRender();
    status(`${lightCount} lights, ${meshes.length} textured mesh(es)`);
  });
  status('pick the .fseq, both layout XMLs, the .obj, its .mtl and textures');
}

if (mode === 'show') startShow();
else void startSynthetic(mode === 'perf');
