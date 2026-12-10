// Shadow maps for the cinematic look (src/web/render/shadow.ts): the sun's
// frame covers what casts and where its shadows land, and a map is drawn once
// per frame version, not once per rendered frame.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LIFT_TEXELS, ShadowDepthPass, ShadowMap, SUN_SHADOW_SIZE, shadowLift, spotShadowFrame, sunShadowFrame } from '../src/web/render/shadow.ts';
import type { Box, ShadowFrame } from '../src/web/render/shadow.ts';
import { sunDirection } from '../src/web/render/daylight.ts';
import { mat4Identity, mat4Inverse, mat4MulVec4 } from '../src/core/math.ts';
import type { Mat4, Vec3 } from '../src/core/math.ts';
import type { MeshGpu } from '../src/web/render/meshgpu.ts';

// A made-up house with its yard, a shed beside it, and the ground just under.
const house: Box = { min: [-300, 0, -250], max: [350, 120, 400] };
const shed: Box = { min: [450, 0, -50], max: [520, 60, 10] };
const groundY = -1.5;

function clip(m: Mat4, p: Vec3): [number, number, number] {
  const c = mat4MulVec4(m, [p[0], p[1], p[2], 1]);
  return [c[0] / c[3], c[1] / c[3], c[2] / c[3]];
}

function corners(b: Box): Vec3[] {
  const out: Vec3[] = [];
  for (let c = 0; c < 8; c++) out.push([c & 1 ? b.max[0] : b.min[0], c & 2 ? b.max[1] : b.min[1], c & 4 ? b.max[2] : b.min[2]]);
  return out;
}

// Where the sun's ray through p meets the ground.
function onGround(p: Vec3, d: Vec3): Vec3 {
  const t = (p[1] - groundY) / d[1];
  return [p[0] - d[0] * t, groundY, p[2] - d[2] * t];
}

for (const [name, t] of [['dusk', 0.5], ['day', 1]] as const) {
  test(`the sun's frame at ${name} holds every caster and the ground its shadows reach`, () => {
    const d = sunDirection(t, 325);
    const f = sunShadowFrame(d, [house, null, shed], groundY);
    assert.ok(f);
    const edge = 1 - (2 * 3) / SUN_SHADOW_SIZE; // the padding keeps three texels clear, at least
    for (const b of [house, shed]) {
      for (const p of corners(b)) {
        const c = clip(f.viewProj, p);
        assert.ok(Math.abs(c[0]) <= edge && Math.abs(c[1]) <= edge, `corner ${p} inside the padded footprint: ${c}`);
        assert.ok(c[2] > -1 && c[2] < 1, `corner ${p} inside the depth range: ${c[2]}`);
        // Its shadow on the ground lands on the same texel, deeper.
        const g = clip(f.viewProj, onGround(p, d));
        assert.ok(Math.abs(g[0] - c[0]) < 1e-9 && Math.abs(g[1] - c[1]) < 1e-9, 'a shadow lands where its caster is, in x and y');
        assert.ok(g[2] >= c[2] - 1e-12 && g[2] < 1, `ground under ${p} is behind it and before the far plane: ${g[2]}`);
      }
    }
    // The ground under each corner of the map, the deepest a receiver can be
    // and still be shadowed, is inside the depth range.
    const inv = mat4Inverse(f.viewProj);
    let deepest = -1;
    for (const [x, y] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
      const near = clip(inv, [x, y, -1]);
      const g = clip(f.viewProj, onGround(near, d));
      assert.ok(Math.abs(g[0] - x) < 1e-9 && Math.abs(g[1] - y) < 1e-9);
      assert.ok(g[2] < 1, `ground under map corner ${x},${y} is before the far plane: ${g[2]}`);
      deepest = Math.max(deepest, g[2]);
    }
    assert.ok(deepest > 0.95, `the deepest of them sets the far plane, margin aside: ${deepest}`);
  });
}

test('a lower sun makes the frame deeper while its footprint stays the casters', () => {
  const dusk = sunShadowFrame(sunDirection(0.5, 0), [house], groundY);
  const day = sunShadowFrame(sunDirection(1, 0), [house], groundY);
  assert.ok(dusk && day);
  // The footprint is the casters seen from the sun: no wider than the house's
  // diagonal and height together, nowhere near the ground plane's size.
  const span = Math.hypot(650, 120, 650);
  for (const f of [dusk, day]) {
    assert.ok(f.extent[0] > 100 && f.extent[0] < span * 1.05, `extent ${f.extent}`);
    assert.ok(f.extent[1] > 100 && f.extent[1] < span * 1.05, `extent ${f.extent}`);
  }
  // The far plane (clip z 1, depth scale 2 / (far - near)) is farther at dusk.
  assert.ok(Math.abs(dusk.viewProj[10]) < Math.abs(day.viewProj[10]));
});

test('no frame without a caster or with the sun at the horizon', () => {
  assert.equal(sunShadowFrame([0, 1, 0], [], groundY), null);
  assert.equal(sunShadowFrame([0, 1, 0], [null, null], groundY), null);
  assert.equal(sunShadowFrame([1, 0, 0], [house], groundY), null);
  assert.equal(sunShadowFrame([0.7, -0.7, 0], [house], groundY), null);
  // Straight overhead still works (the light's up axis switches).
  assert.ok(sunShadowFrame([0, 1, 0], [house], groundY));
  assert.ok(sunShadowFrame([0, 1, 0], [house], null));
});

test("a spot light's frame looks down its direction", () => {
  const f = spotShadowFrame([0, 300, 800], [0, -0.5, -1], 60, 10, 3000);
  const ahead: Vec3 = [0, 300 - 250, 800 - 500];
  const c = clip(f.viewProj, ahead);
  assert.ok(Math.abs(c[0]) < 1e-9 && Math.abs(c[1]) < 1e-9, `on the axis: ${c}`);
  assert.ok(c[2] > -1 && c[2] < 1);
  const behind = mat4MulVec4(f.viewProj, [0, 400, 1000, 1]);
  assert.ok(behind[3] < 0, 'behind the lamp is outside its frustum');
  assert.ok(Math.abs(f.extent[0] - 2 * Math.tan(Math.PI / 6)) < 1e-12);
});

// What the lookup in GLSL_SHADOW does with shadowLift: the world distance the
// lookup point is lifted at p, and how many map texels that is there.
function liftAt(f: ShadowFrame, size: number, p: Vec3): { world: number; texels: number } {
  const w = mat4MulVec4(f.viewProj, [p[0], p[1], p[2], 1])[3];
  const world = shadowLift(f, size) * w;
  // One texel at p, measured: step sideways in the light's x until the clip x
  // moves by one texel (2 / size of the -1..1 range).
  const c0 = clip(f.viewProj, p);
  const inv = mat4Inverse(f.viewProj);
  const q = clip(inv, [c0[0] + 2 / size, c0[1], c0[2]]);
  const texel = Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]);
  return { world, texels: world / texel };
}

test('the lookup lift is the same number of texels near and far, sun or spot', () => {
  const sun = sunShadowFrame(sunDirection(1, 0), [house], groundY);
  assert.ok(sun);
  for (const p of [[0, 0, 0], [300, 120, 400], [-300, 0, -250]] as Vec3[]) {
    const l = liftAt(sun, SUN_SHADOW_SIZE, p);
    assert.ok(Math.abs(l.texels - LIFT_TEXELS) < 1e-6, `sun at ${p}: ${l.texels} texels`);
  }
  // A flood lamp 60 degrees across: a texel 500 units out is about 0.28 wide,
  // so the lift there is about 0.42, and 2000 units out four times that.
  const spot = spotShadowFrame([0, 300, 800], [0, -0.5, -1], 60, 10, 3000);
  const dir = [0, -0.5, -1].map((v) => v / Math.hypot(0.5, 1));
  const out = (t: number): Vec3 => [dir[0] * t, 300 + dir[1] * t, 800 + dir[2] * t];
  const near = liftAt(spot, SUN_SHADOW_SIZE, out(500));
  const far = liftAt(spot, SUN_SHADOW_SIZE, out(2000));
  assert.ok(Math.abs(near.texels - LIFT_TEXELS) < 1e-6, `spot at 500: ${near.texels} texels`);
  assert.ok(Math.abs(far.texels - LIFT_TEXELS) < 1e-6, `spot at 2000: ${far.texels} texels`);
  assert.ok(Math.abs(near.world - (500 * 2 * Math.tan(Math.PI / 6) * LIFT_TEXELS) / SUN_SHADOW_SIZE) < 1e-9, `${near.world}`);
  assert.ok(Math.abs(far.world / near.world - 4) < 1e-9);
});

// A WebGL2 stand-in: constants are their own names, objects are fresh {}, and
// every call is logged. A depth target larger than renderable texels across is
// an incomplete framebuffer.
function stubGl(renderable = Infinity): { gl: WebGL2RenderingContext; calls: string[] } {
  const calls: string[] = [];
  let stored = 0;
  const gl = new Proxy({} as Record<string, unknown>, {
    get(_t, prop) {
      if (typeof prop !== 'string') return undefined;
      if (/^[A-Z0-9_]+$/.test(prop)) return prop;
      return (...args: unknown[]) => {
        calls.push(prop);
        if (prop === 'texStorage2D') stored = args[3] as number;
        if (prop === 'checkFramebufferStatus') return stored <= renderable ? 'FRAMEBUFFER_COMPLETE' : 'FRAMEBUFFER_INCOMPLETE_ATTACHMENT';
        if (prop === 'getParameter') return args[0] === 'MAX_TEXTURE_SIZE' ? 16384 : 0;
        if (prop === 'getShaderParameter' || prop === 'getProgramParameter') return true;
        if (prop === 'isContextLost') return false;
        if (prop.startsWith('create') || prop === 'getUniformLocation') return {};
        return undefined;
      };
    },
  });
  return { gl: gl as unknown as WebGL2RenderingContext, calls };
}

function mesh(groups: { first: number; count: number; material: number }[], opaque: boolean[], wireframe = false): MeshGpu {
  return {
    vao: {} as WebGLVertexArrayObject,
    buffers: [],
    count: 0,
    wireframe,
    model: mat4Identity(),
    brightness: 100,
    groups,
    materials: opaque.map((o) => ({ color: [1, 1, 1, o ? 1 : 0.5], texture: null, opaque: o })),
    textures: [],
    hasTransparent: opaque.some((o) => !o),
  };
}

test('a shadow map is drawn once per version, with only opaque, solid triangles', () => {
  const { gl, calls } = stubGl();
  const map = new ShadowMap(gl, new ShadowDepthPass(gl), SUN_SHADOW_SIZE);
  assert.equal(map.size, 1, 'an empty 1 x 1 map until the first draw');
  assert.equal(map.failed, null);
  assert.equal(map.builds, 0);
  const frame = sunShadowFrame(sunDirection(1, 0), [house], groundY);
  assert.ok(frame);
  const casters = [
    mesh([{ first: 0, count: 30, material: 0 }, { first: 30, count: 6, material: 1 }, { first: 36, count: 3, material: -1 }], [true, false]),
    mesh([{ first: 0, count: 12, material: -1 }], [], true),
  ];
  const draws = (): number => calls.filter((c) => c === 'drawArrays').length;

  assert.equal(map.update(gl, 1, frame.viewProj, casters), true);
  assert.equal(map.builds, 1);
  assert.equal(map.size, SUN_SHADOW_SIZE);
  assert.equal(draws(), 2, 'the opaque group and the group with no material; not the glass, not the wireframe');

  for (let i = 0; i < 100; i++) assert.equal(map.update(gl, 1, frame.viewProj, casters), false);
  assert.equal(map.builds, 1, 'a hundred frames at one version draw nothing');
  assert.equal(draws(), 2);

  assert.equal(map.update(gl, 2, frame.viewProj, casters), true);
  assert.equal(map.builds, 2);
  assert.equal(calls.filter((c) => c === 'texStorage2D').length, 2, 'the full-size texture is allocated once');
  assert.ok(calls.includes('polygonOffset'), 'the depth pass is slope-biased');
});

test('a shadow map is never larger than the GPU allows', () => {
  const { gl } = stubGl();
  const small = new Proxy(gl as unknown as Record<string, unknown>, {
    get(t, prop) {
      if (prop === 'getParameter') return () => 1024;
      return t[prop as string];
    },
  }) as unknown as WebGL2RenderingContext;
  const map = new ShadowMap(small, new ShadowDepthPass(small), SUN_SHADOW_SIZE);
  const frame = sunShadowFrame([0, 1, 0], [house], groundY);
  assert.ok(frame);
  map.update(small, 1, frame.viewProj, []);
  assert.equal(map.size, 1024);
});

test('maps share one depth program and framebuffer', () => {
  const { gl, calls } = stubGl();
  const pass = new ShadowDepthPass(gl);
  const maps = Array.from({ length: 12 }, () => new ShadowMap(gl, pass, 512));
  const frame = sunShadowFrame([0, 1, 0], [house], groundY);
  assert.ok(frame);
  maps.forEach((m, i) => assert.equal(m.update(gl, i, frame.viewProj, []), true));
  assert.equal(calls.filter((c) => c === 'createProgram').length, 1);
  assert.equal(calls.filter((c) => c === 'createFramebuffer').length, 1);
});

test('a map the GPU cannot render at full size fails alone, once, and keeps its 1 x 1 texture', () => {
  const { gl, calls } = stubGl(1024);
  const map = new ShadowMap(gl, new ShadowDepthPass(gl), SUN_SHADOW_SIZE);
  assert.equal(map.failed, null, 'the 1 x 1 map is fine');
  const first = map.texture;
  const frame = sunShadowFrame([0, 1, 0], [house], groundY);
  assert.ok(frame);
  const casters = [mesh([{ first: 0, count: 3, material: -1 }], [])];
  assert.equal(map.update(gl, 1, frame.viewProj, casters), false);
  assert.match(map.failed ?? '', /2048 x 2048/);
  assert.equal(map.texture, first, 'the 1 x 1 texture stays bound');
  assert.equal(map.size, 1);
  for (let v = 2; v < 50; v++) assert.equal(map.update(gl, v, frame.viewProj, casters), false);
  assert.equal(calls.filter((c) => c === 'texStorage2D').length, 2, 'no retry per frame');
  assert.equal(calls.filter((c) => c === 'drawArrays').length, 0);
  assert.equal(map.builds, 0);

  // A GPU with no renderable depth texture at all: failed from the start.
  const none = stubGl(0);
  const dead = new ShadowMap(none.gl, new ShadowDepthPass(none.gl), SUN_SHADOW_SIZE);
  assert.ok(dead.failed);
  assert.equal(dead.update(none.gl, 1, frame.viewProj, casters), false);
  assert.ok(!none.calls.includes('clear'), 'an incomplete target is never cleared');
});
