// Ray hits against made-up meshes and the ground plane (src/web/surface.ts),
// and the Picker's use of them (pickPoint, spotAt). Screen positions are worked
// out through cameraMatrices and a plain matrix multiply.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SurfaceHits, rayGround, rayTriangle } from '../src/web/surface.ts';
import type { GroundPlane, SurfaceMesh } from '../src/web/surface.ts';
import { Picker } from '../src/web/pick.ts';
import { cameraMatrices } from '../src/web/camera.ts';
import { mat4Identity, mat4Translate } from '../src/core/math.ts';
import type { LayoutCamera } from '../src/core/layout.ts';

type V3 = [number, number, number];

const TRI = [0, 0, 0, 100, 0, 0, 0, 100, 0]; // in the z = 0 plane

test('rayTriangle: a hit in front, from either face', () => {
  assert.equal(rayTriangle(10, 10, 50, 0, 0, -1, TRI, 0), 50);
  assert.equal(rayTriangle(10, 10, -30, 0, 0, 1, TRI, 0), 30, 'the back face counts');
  const s = Math.SQRT1_2;
  const t = rayTriangle(10, 10 - 40, 40, 0, s, -s, TRI, 0);
  assert.ok(Math.abs(t - 40 * Math.SQRT2) < 1e-9, `slanted ${t}`);
});

test('rayTriangle: behind the origin, beside the triangle and parallel to it all miss', () => {
  assert.equal(rayTriangle(10, 10, -50, 0, 0, -1, TRI, 0), -1, 'triangle behind');
  assert.equal(rayTriangle(80, 80, 50, 0, 0, -1, TRI, 0), -1, 'past the hypotenuse');
  assert.equal(rayTriangle(-5, 10, 50, 0, 0, -1, TRI, 0), -1, 'left of it');
  assert.equal(rayTriangle(-50, 10, 0, 1, 0, 0, TRI, 0), -1, 'in its plane');
  assert.equal(rayTriangle(-50, 10, 5, 1, 0, 0, TRI, 0), -1, 'parallel above it');
  assert.equal(rayTriangle(10, 10, 0, 0, 0, -1, TRI, 0), -1, 'starting on it');
});

const GROUND: GroundPlane = { y: -100, cx: 0, cz: 0, reach: 5000 };

test('rayGround: hit from above in front; behind, above the horizon, level, from under and beyond reach miss', () => {
  const s = Math.SQRT1_2;
  const t = rayGround(0, 100, 0, 0, -s, -s, GROUND);
  assert.ok(Math.abs(t - 200 * Math.SQRT2) < 1e-9, `front ${t}`);
  assert.equal(rayGround(0, 100, 0, 0, s, -s, GROUND), -1, 'above the horizon (the plane is behind)');
  assert.equal(rayGround(0, 100, 0, 0, 0, -1 * 1, { ...GROUND, y: 200 }), -1, 'plane above the camera, ray down');
  assert.equal(rayGround(0, 100, 0, 1, 0, 0, GROUND), -1, 'level: parallel');
  assert.equal(rayGround(0, -200, 0, 0, s, -s, GROUND), -1, 'from under the ground');
  assert.equal(rayGround(0, -100, 0, 0, -1, 0, GROUND), -1, 'from on the ground');
  assert.equal(rayGround(0, 100, 0, 0, -0.001, -1, GROUND), -1, 'near the horizon, beyond reach');
});

// A quad (two triangles) at z = 0 spanning x0..x1, y0..y1.
function wall(x0: number, x1: number, y0: number, y1: number): Float32Array {
  return new Float32Array([x0, y0, 0, x1, y0, 0, x1, y1, 0, x0, y0, 0, x1, y1, 0, x0, y1, 0]);
}

function moved(positions: Float32Array, d: V3): SurfaceMesh {
  return { positions, model: mat4Translate(mat4Identity(), d) };
}

test('SurfaceHits: built on the first query; model matrices applied; the nearest of two meshes wins', () => {
  const s = new SurfaceHits([moved(wall(-100, 100, -100, 100), [0, 0, -50]), moved(wall(-100, 100, -100, 100), [0, 0, 20])], null);
  assert.equal(s.built, false);
  assert.equal(s.meshRay(0, 0, 500, 0, 0, -1), 480);
  assert.equal(s.built, true);
  assert.equal(s.triangleCount, 4);
  assert.equal(s.meshRay(0, 0, 0, 0, 0, -1), 50, 'from between them, only the one in front');
  assert.equal(s.meshRay(0, 300, 500, 0, 0, -1), -1, 'above both');
  assert.equal(s.meshRay(0, 0, 500, 0, 0, -1, 400), -1, 'beyond maxT');
});

test('SurfaceHits.ray: the nearer of a mesh and the ground; the ground only when asked', () => {
  const s = new SurfaceHits([moved(wall(-100, 100, -100, 100), [0, 0, 0])], GROUND);
  const d: V3 = [0, -0.1, -1];
  const l = Math.hypot(...d);
  const hitWall = s.ray(0, 0, 500, d[0] / l, d[1] / l, d[2] / l);
  assert.equal(hitWall?.kind, 'mesh');
  // Aimed under the wall: the ground in front of it.
  const e: V3 = [0, -0.5, -1];
  const m = Math.hypot(...e);
  const hitGround = s.ray(0, 0, 500, e[0] / m, e[1] / m, e[2] / m);
  assert.equal(hitGround?.kind, 'ground');
  assert.ok(Math.abs((hitGround?.t ?? 0) - 200 * m) < 1e-6);
  assert.equal(s.ray(0, 0, 500, e[0] / m, e[1] / m, e[2] / m, false), null, 'no ground: nothing');
  assert.equal(s.ray(0, 0, 500, 0, 0.5, -0.866), null, 'the sky');
});

test('SurfaceHits.clear: a wall between, or an eye at or under the ground, blocks the view', () => {
  const s = new SurfaceHits([moved(wall(-100, 100, -100, 100), [0, 0, 0])], GROUND);
  assert.equal(s.clear([0, 0, 300], [0, 0, 0]), true, 'the wall point itself is seen');
  assert.equal(s.clear([0, 0, 300], [0, 0, -100]), false, 'behind the wall');
  assert.equal(s.clear([0, 600, 300], [0, 0, -100]), true, 'over the wall (y 150 where it crosses z = 0)');
  assert.equal(s.clear([0, -100.5, 300], [0, -100, 0]), false, 'under the ground');
  assert.equal(s.clear([0, -99.5, 300], [0, -100, 0]), false, 'within the near plane of it');
});

test('SurfaceHits.clear with the picking eye: a camera across the face the spot is on does not see it', () => {
  const s = new SurfaceHits([moved(wall(-100, 100, -100, 100), [0, 0, 0])], GROUND);
  const eye: V3 = [0, 0, 300];
  assert.equal(s.clear([0, 0, -50], [0, 0, 0], eye), false, 'the far side of the wall');
  assert.equal(s.clear([0, 0, -50], [0, 0, 0]), true, 'without the eye the segment test alone passes it');
  assert.equal(s.clear([40, 10, 50], [0, 0, 0], eye), true, "the eye's side");
  assert.equal(s.clear([0, 0, 0.5], [0, 0, 0], eye), false, 'within a unit of the face');
  assert.equal(s.clear([0, 0, 50], [0, 0, 0], [0, 0, -300]), false, 'picked from behind, the front is the far side');
  // A spot on the ground has no face; the ground rule and the segment test still apply.
  assert.equal(s.clear([0, 50, 400], [0, -100, 200], [0, 100, 600]), true, 'the ground in front');
  assert.equal(s.clear([0, -100.5, 400], [0, -100, 200], [0, 100, 600]), false, 'under the ground');
});

test('SurfaceHits: a Mesh Only (wireframe) mesh is left out', () => {
  const s = new SurfaceHits([{ ...moved(wall(-100, 100, -100, 100), [0, 0, 0]), meshOnly: true }, moved(wall(-100, 100, -100, 100), [0, 0, -50])], GROUND);
  assert.equal(s.triangleCount, 2);
  assert.equal(s.meshRay(0, 0, 500, 0, 0, -1), 550, 'through the wireframe to the solid wall behind');
  const open = new SurfaceHits([{ ...moved(wall(-100, 100, -100, 100), [0, 0, 0]), meshOnly: true }], GROUND);
  // Aimed at the wireframe (y -50 at z = 0), the ray reaches the ground behind it.
  const l = Math.hypot(0.1, 1);
  const hit = open.ray(0, 0, 500, 0, -0.1 / l, -1 / l);
  assert.equal(hit?.kind, 'ground', 'through it to the ground');
  assert.ok(Math.abs((hit?.t ?? 0) - 1000 * l) < 1e-6);
});

test('SurfaceHits: a 100,000-triangle mesh answers a ray in milliseconds, after one lazy build', () => {
  // A wavy 250 x 200 grid of quads, as an .obj's triangles come: in rows.
  const nx = 250;
  const nz = 200;
  const p = new Float32Array(nx * nz * 18);
  const h = (x: number, z: number): number => 20 * Math.sin(x / 40) * Math.cos(z / 50);
  let at = 0;
  const put = (x: number, z: number): void => {
    p[at++] = x;
    p[at++] = h(x, z);
    p[at++] = z;
  };
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) {
      const x0 = i * 10;
      const z0 = j * 10;
      put(x0, z0);
      put(x0 + 10, z0);
      put(x0 + 10, z0 + 10);
      put(x0, z0);
      put(x0 + 10, z0 + 10);
      put(x0, z0 + 10);
    }
  }
  const s = new SurfaceHits([{ positions: p, model: mat4Identity() }], null);
  const t0 = performance.now();
  assert.equal(s.triangleCount, nx * nz * 2);
  const build = performance.now() - t0;
  const t1 = performance.now();
  let hits = 0;
  for (let k = 0; k < 100; k++) {
    // From above the middle of the grid, slanting down toward a spread of points.
    const tx = 200 + ((k * 37) % 2100);
    const tz = 200 + ((k * 53) % 1600);
    const o: V3 = [1250, 600, -400];
    const d: V3 = [tx - o[0], h(tx, tz) - o[1], tz - o[2]];
    const l = Math.hypot(...d);
    const t = s.meshRay(o[0], o[1], o[2], d[0] / l, d[1] / l, d[2] / l);
    if (t > 0) hits++;
  }
  const each = (performance.now() - t1) / 100;
  console.log(`surface: ${nx * nz * 2} triangles built in ${build.toFixed(1)} ms, ${each.toFixed(2)} ms a ray`);
  assert.equal(hits, 100);
  assert.ok(each < 30, `${each} ms a ray`);
});

// ------------------------------------------------------------------ Picker

function camera(over: Partial<LayoutCamera>): LayoutCamera {
  return {
    name: 'test',
    is3d: true,
    posX: 0,
    posY: 0,
    posZ: 0,
    angleX: 20,
    angleY: 0,
    angleZ: 0,
    distance: -1000,
    zoom: 1,
    panX: 0,
    panY: 0,
    panZ: 0,
    zoomCorrX: 0,
    zoomCorrY: 0,
    ...over,
  };
}

const W = 800;
const H = 600;
const VP = { width: W, height: H, pixelRatio: 1 };

function toScreen(cam: LayoutCamera, p: V3): [number, number] {
  const { view, proj } = cameraMatrices(cam, W, H);
  const e = [0, 1, 2, 3].map((r) => view[r] * p[0] + view[4 + r] * p[1] + view[8 + r] * p[2] + view[12 + r]);
  const c = [0, 1, 3].map((r) => proj[r] * e[0] + proj[4 + r] * e[1] + proj[8 + r] * e[2] + proj[12 + r] * e[3]);
  return [((c[0] / c[2] + 1) * W) / 2, ((1 - c[1] / c[2]) * H) / 2];
}

// One prop of two lights well off to the left, a house wall, and the ground.
function scene(): Picker {
  const lights = {
    positions: new Float32Array([-600, 0, 0, -560, 0, 0]),
    sizePx: new Float32Array([2, 2]),
    style: new Uint8Array([0, 0]),
    modelStart: Uint32Array.of(0),
  };
  return new Picker(lights, new SurfaceHits([moved(wall(-200, 200, -100, 150), [0, 0, 0])], GROUND));
}

function near(a: V3 | null, b: V3, tol: number, what: string): void {
  assert.ok(a, `${what}: a point`);
  assert.ok(Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) <= tol, `${what}: ${a} vs ${b}`);
}

test('Picker.pickPoint: props first, then the house; the open ground and the sky are null', () => {
  const p = scene();
  const cam = camera({});
  const { view, proj } = cameraMatrices(cam, W, H);
  const [lx, ly] = toScreen(cam, [-600, 0, 0]);
  assert.deepEqual(p.pickPoint(lx, ly, view, proj, VP), [-600, 0, 0], 'a light');
  const [wx, wy] = toScreen(cam, [50, 20, 0]);
  near(p.pickPoint(wx, wy, view, proj, VP), [50, 20, 0], 0.01, 'the wall');
  const [gx, gy] = toScreen(cam, [0, -100, 300]);
  assert.equal(p.pickPoint(gx, gy, view, proj, VP), null, 'the ground is not a pivot');
  assert.equal(p.pickPoint(W / 2, 2, view, proj, VP), null, 'the sky');
});

test('Picker.spotAt: the house or the ground under the point, null for the sky', () => {
  const p = scene();
  const cam = camera({});
  const { view, proj } = cameraMatrices(cam, W, H);
  const [wx, wy] = toScreen(cam, [50, 20, 0]);
  const wallHit = p.spotAt(wx, wy, view, proj, VP);
  assert.equal(wallHit?.kind, 'mesh');
  near(wallHit?.point ?? null, [50, 20, 0], 0.01, 'the wall');
  const [gx, gy] = toScreen(cam, [-100, -100, 300]);
  const groundHit = p.spotAt(gx, gy, view, proj, VP);
  assert.equal(groundHit?.kind, 'ground');
  near(groundHit?.point ?? null, [-100, -100, 300], 0.01, 'the ground');
  assert.equal(p.spotAt(W / 2, 2, view, proj, VP), null, 'the sky');
  // Looking up, the ground is all behind the camera.
  const up = cameraMatrices(camera({ angleX: 340 }), W, H);
  assert.equal(p.spotAt(W - 2, 2, up.view, up.proj, VP), null, 'the sky looking up');
});
