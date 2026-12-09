// Standalone test page for the renderer: a few thousand synthetic lights in each
// pixel style with changing colours, a cube mesh, and an invented oblique
// camera. Open at /dev/pixels.html under `pnpm dev`.
//
// window.__xlwv exposes hooks for checking the page from a browser driver.

import { Renderer } from '../renderer.ts';
import type { PixelBatch } from '../renderer.ts';
import { cameraMatrices, OrbitController, viewMatrix } from '../camera.ts';
import { parseObj, meshModelMatrix, meshBatch } from '../mesh.ts';
import { TimerClock } from '../audio.ts';
import type { LayoutCamera } from '../../core/layout.ts';
import type { Vec3 } from '../../core/math.ts';
import { mat4Multiply, mat4MulVec4 } from '../../core/math.ts';

// Looks a little down from the front-left, 1000 units from its target.
const DEV_CAMERA: LayoutCamera = {
  name: 'Dev oblique',
  is3d: true,
  posX: 0,
  posY: 0,
  posZ: 0,
  angleX: 15,
  angleY: 330,
  angleZ: 0,
  distance: -2500,
  zoom: 0.4,
  panX: -100,
  panY: 25,
  panZ: -150,
  zoomCorrX: 0,
  zoomCorrY: 0,
};

// The scene is laid out around the point the camera looks at, -(pos + pan),
// using the camera's own axes read from its view matrix (rows 0 and 2 of the
// rotation part).
const DEV_VIEW = viewMatrix(DEV_CAMERA);
const TARGET: Vec3 = [-(DEV_CAMERA.posX + DEV_CAMERA.panX), -(DEV_CAMERA.posY + DEV_CAMERA.panY), -(DEV_CAMERA.posZ + DEV_CAMERA.panZ)];
const RIGHT: Vec3 = [DEV_VIEW[0], DEV_VIEW[4], DEV_VIEW[8]]; // camera right in world space
const UP: Vec3 = [0, 1, 0];
const FORWARD: Vec3 = [-DEV_VIEW[2], -DEV_VIEW[6], -DEV_VIEW[10]]; // away from the camera

const GRID = 32; // lights per side per panel
const SPACING = 5;
const STYLE_SIZES = [3, 4, 4, 4]; // PixelSize per style: square/smooth in pixels, circles in world units
const BIG_POINT_SIZE = 60;

function add(a: Vec3, b: Vec3, s: number): Vec3 {
  return [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];
}

const CLUSTER = 8; // large smooth points staggered in depth, nearest first in batch order
const CLUSTER_SIZE = 40;

function buildPixels(): { batch: PixelBatch; bigPoint: Vec3; bigNode: number; clusterFirst: number } {
  const perPanel = GRID * GRID;
  const total = perPanel * 4 + 1 + CLUSTER;
  const modelStart: number[] = [];
  const positions = new Float32Array(total * 3);
  const nodeIndex = new Uint32Array(total);
  const sizePx = new Float32Array(total);
  const style = new Uint8Array(total);
  const panelWidth = (GRID - 1) * SPACING;
  const gap = 40;
  let i = 0;
  for (let s = 0; s < 4; s++) {
    modelStart.push(i);
    const panelCentre = add(TARGET, RIGHT, (s - 1.5) * (panelWidth + gap));
    for (let gy = 0; gy < GRID; gy++) {
      for (let gx = 0; gx < GRID; gx++) {
        let p = add(panelCentre, RIGHT, (gx - (GRID - 1) / 2) * SPACING);
        p = add(p, UP, (gy - (GRID - 1) / 2) * SPACING);
        positions.set(p, i * 3);
        nodeIndex[i] = i;
        sizePx[i] = STYLE_SIZES[s];
        style[i] = s;
        i++;
      }
    }
  }
  modelStart.push(i);
  const bigPoint = add(TARGET, UP, 170);
  positions.set(bigPoint, i * 3);
  nodeIndex[i] = i;
  sizePx[i] = BIG_POINT_SIZE;
  style[i] = 1;
  const bigNode = i;
  i++;
  // A row of big smooth points running away from the camera, listed nearest
  // first, so an unsorted draw would notch the farther ones.
  modelStart.push(i);
  const clusterFirst = i;
  const clusterBase = add(add(TARGET, UP, 150), RIGHT, -330);
  for (let k = 0; k < CLUSTER; k++) {
    const p = add(add(clusterBase, FORWARD, k * 40), RIGHT, k * 12);
    positions.set(p, i * 3);
    nodeIndex[i] = i;
    sizePx[i] = CLUSTER_SIZE;
    style[i] = 1;
    i++;
  }
  return {
    batch: { positions, nodeIndex, sizePx, style, nodeCount: total, modelStart: new Uint32Array(modelStart) },
    bigPoint,
    bigNode,
    clusterFirst,
  };
}

const CUBE_OBJ = `# unit cube, quads, no normals
v -1 -1 -1
v  1 -1 -1
v  1  1 -1
v -1  1 -1
v -1 -1  1
v  1 -1  1
v  1  1  1
v -1  1  1
f 1 2 3 4
f 5 8 7 6
f 1 5 6 2
f 2 6 7 3
f 3 7 8 4
f 5 1 4 8
`;

function hsv(h: number, s: number, v: number): [number, number, number] {
  const i = Math.floor(h * 6);
  const f = h * 6 - i;
  const p = v * (1 - s);
  const q = v * (1 - f * s);
  const t = v * (1 - (1 - f) * s);
  const m = ((i % 6) + 6) % 6;
  const rgb = [
    [v, t, p],
    [q, v, p],
    [p, v, t],
    [p, q, v],
    [t, p, v],
    [v, p, q],
  ][m];
  return [Math.round(rgb[0] * 255), Math.round(rgb[1] * 255), Math.round(rgb[2] * 255)];
}

function main(): void {
  const canvas = document.getElementById('view') as HTMLCanvasElement;
  const status = document.getElementById('status') as HTMLElement;
  const renderer = new Renderer(canvas);
  const { batch, bigPoint, bigNode, clusterFirst } = buildPixels();
  renderer.setPixels(batch);

  const cube = parseObj(CUBE_OBJ);
  const cubeCentre = add(TARGET, FORWARD, 260);
  const model = meshModelMatrix(cubeCentre, [0, 30, 0], [150, 150, 150]);
  renderer.setMeshes([meshBatch(cube, model, 100)]);

  const colours = new Uint8Array(batch.nodeCount * 4);
  const clock = new TimerClock();
  clock.play();

  const orbit = new OrbitController(DEV_CAMERA);
  orbit.attach(canvas);

  let frames = 0;
  let paused = false;
  let frozenTime = 0;

  const fillColours = (t: number): void => {
    for (let n = 0; n < batch.nodeCount; n++) {
      let rgb: [number, number, number];
      if (n === bigNode) {
        rgb = [255, 255, 255];
      } else if (n >= clusterFirst) {
        rgb = hsv((n - clusterFirst) / CLUSTER, 1, 1);
      } else {
        const local = n % (GRID * GRID);
        const gx = local % GRID;
        const gy = Math.floor(local / GRID);
        const h = (gx / GRID + gy / (GRID * 2) + t * 0.15) % 1;
        // a dark band sweeps across so black lights show too
        const band = Math.sin((gx - t * 8) * 0.4) > 0.85 ? 0 : 1;
        rgb = hsv(h, 1, band);
      }
      colours[n * 4] = rgb[0];
      colours[n * 4 + 1] = rgb[1];
      colours[n * 4 + 2] = rgb[2];
      colours[n * 4 + 3] = 255;
    }
    renderer.setColours(colours);
  };

  const draw = (): void => {
    renderer.resize();
    const cam = orbit.current();
    const { view, proj } = cameraMatrices(cam, canvas.width, canvas.height);
    fillColours(paused ? frozenTime : clock.time);
    renderer.render(view, proj);
  };

  const loop = (): void => {
    draw();
    frames++;
    if (frames % 30 === 0) {
      const c = orbit.current();
      status.textContent = `t=${clock.time.toFixed(1)}s lights=${batch.nodeCount} angleX=${c.angleX} angleY=${c.angleY} zoom=${c.zoom.toFixed(4)} ${canvas.width}x${canvas.height}`;
    }
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);

  // Pixel coordinates (drawing buffer, origin bottom-left) of a world point.
  const project = (p: Vec3): [number, number] => {
    const { view, proj } = cameraMatrices(orbit.current(), canvas.width, canvas.height);
    const c = mat4MulVec4(mat4Multiply(proj, view), [p[0], p[1], p[2], 1]);
    return [((c[0] / c[3]) * 0.5 + 0.5) * canvas.width, ((c[1] / c[3]) * 0.5 + 0.5) * canvas.height];
  };

  const gl = canvas.getContext('webgl2') as WebGL2RenderingContext;

  (window as unknown as { __xlwv: unknown }).__xlwv = {
    renderer,
    orbit,
    frames: (): number => frames,
    pause: (t: number): void => {
      paused = true;
      frozenTime = t;
    },
    resume: (): void => {
      paused = false;
    },
    // Red channel across the big smooth point (white on black), drawn and read
    // in the same task so the drawing buffer is still valid.
    profile: (): { centre: [number, number]; row: number[] } => {
      draw();
      const [cx, cy] = project(bigPoint);
      const x0 = Math.round(cx) - 40;
      const y = Math.floor(cy);
      const out = new Uint8Array(81 * 4);
      gl.readPixels(x0, y, 81, 1, gl.RGBA, gl.UNSIGNED_BYTE, out);
      const row: number[] = [];
      for (let k = 0; k < 81; k++) row.push(out[k * 4]);
      return { centre: [cx, cy], row };
    },
    // Loses and restores the context once; resolves when frames resume.
    loseAndRestore: async (): Promise<boolean> => {
      const ext = gl.getExtension('WEBGL_lose_context');
      if (!ext) return false;
      ext.loseContext();
      await new Promise((r) => setTimeout(r, 200));
      ext.restoreContext();
      await new Promise((r) => setTimeout(r, 300));
      return !gl.isContextLost();
    },
    // Non-black pixel count of the current frame.
    litPixels: (): number => {
      draw();
      const w = canvas.width;
      const h = canvas.height;
      const buf = new Uint8Array(w * h * 4);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, buf);
      let n = 0;
      for (let k = 0; k < buf.length; k += 4) if (buf[k] | buf[k + 1] | buf[k + 2]) n++;
      return n;
    },
  };
}

main();
