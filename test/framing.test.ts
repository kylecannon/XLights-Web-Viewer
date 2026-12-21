// What the opening camera and the cinematic ground are framed on: the models
// xLights places somewhere, and not the two it places nowhere near the show.
// The positions themselves stay xLights'; the ones here are what its own code
// (tools/xlights-oracle) gave for these models.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import type { DmxMeshBounds, DmxMeshLookup } from '../src/core/dmx/draw.ts';
import { builtinMeshByPath } from '../src/core/dmx/mesh-files.ts';
import { buildShow, loadShowLayout } from '../src/core/show.ts';
import type { Show } from '../src/core/show.ts';
import { dmxMovingHeadAdvShape, dmxServo3dShape, dmxSkullShape, modelXml } from '../src/core/show-writer.ts';
import type { Shape } from '../src/core/show-writer.ts';
import { cameraChoices } from '../src/web/camera.ts';
import { CameraFlight } from '../src/web/flyto.ts';
import { parseObj } from '../src/web/mesh.ts';
import { lightsBox, modelInfo, modelsBox, startCameras } from '../src/web/player.ts';
import { buildClusters } from '../src/web/render/bulbs.ts';
import { Renderer } from '../src/web/renderer.ts';

const HOUSE = `<model name="House" DisplayAs="Horiz Matrix" StringType="RGB Nodes" LayoutGroup="Default" StartChannel="1" NumStrings="16" NodesPerString="50" StrandsPerString="1" WorldPosX="600" WorldPosY="300" ScaleX="4" ScaleY="4"/>`;
// One point: PolyPointScreenLocation.cpp:139 PrepareToDraw never visits it, so
// its light lands about 50,000 units out.
const ONE_POINT = `<model name="One Point" DisplayAs="MultiPoint" StringType="RGB Nodes" LayoutGroup="Default" StartChannel="5993" NumPoints="1" PointData="0,0,0" WorldPosX="600" WorldPosY="500"/>`;
// One node per strand: SphereModel.cpp:72 divides by BufferHt - 1, 0 here, so
// every light is NaN.
const PIN_BALL = `<model name="Pin Ball" DisplayAs="Sphere" StringType="RGB Nodes" LayoutGroup="Default" StartChannel="6211" NumStrings="10" NodesPerString="1" StrandsPerString="1" versionNumber="8" WorldPosX="600" WorldPosY="500"/>`;
// One node, but three points: xLights stacks its lights on the first one,
// which is on the show, so it counts.
const DUMB_POINTS = `<model name="Dumb Points" DisplayAs="MultiPoint" StringType="Single Color Red" LayoutGroup="Default" StartChannel="6101" NumPoints="3" PointData="0,0,0,5,5,0,10,0,0" WorldPosX="600" WorldPosY="700"/>`;
const FLOODLIGHT = `<model name="Wash" DisplayAs="DmxFloodlight" StringType="Single Color White" LayoutGroup="Default" StartChannel="6307" DmxChannelCount="1" WorldPosX="600" WorldPosY="300" ScaleX="900" ScaleY="900" ScaleZ="900"/>`;

const VP = { width: 1400, height: 900 };

function load(is3d: boolean, ...models: string[]): Show {
  const text = `<xrgb><settings><LayoutMode3D value="${is3d ? 1 : 0}"/></settings><models>${models.join('')}</models></xrgb>`;
  const show = buildShow(loadShowLayout(text), { storedOffset: (c) => c });
  assert.deepEqual(show.layout.skipped, []);
  assert.equal(show.models.length, models.length);
  return show;
}

function firstLight(s: Show, name: string): number[] {
  const m = s.models.find((x) => x.name === name)!;
  return Array.from(s.pixels.positions.slice(m.firstLight * 3, m.firstLight * 3 + 3));
}

for (const is3d of [false, true]) {
  const mode = is3d ? '3D' : '2D';

  test(`startCameras: a one-point MultiPoint and a one-node-per-strand Sphere do not move the opening view (${mode})`, () => {
    const want = startCameras([], modelInfo(load(is3d, HOUSE)), VP, is3d);
    assert.equal(want.list[want.index].name, 'All models');
    for (const [what, extra] of [
      ['the MultiPoint', [ONE_POINT]],
      ['the Sphere', [PIN_BALL]],
      ['both', [ONE_POINT, PIN_BALL]],
    ] as const) {
      assert.deepEqual(startCameras([], modelInfo(load(is3d, HOUSE, ...extra)), VP, is3d), want, what);
    }
  });

  test(`their lights stay where xLights puts them, and a MultiPoint on one point of several is framed (${mode})`, () => {
    const show = load(is3d, HOUSE, ONE_POINT, PIN_BALL, DUMB_POINTS);
    assert.deepEqual(firstLight(show, 'One Point'), [50600, 100500, is3d ? 100000 : 0]);
    assert.deepEqual(firstLight(show, 'Pin Ball').slice(0, 2), [NaN, NaN]);
    assert.deepEqual(firstLight(show, 'Dumb Points'), [600, 700, 0]);
    assert.equal(modelsBox(modelInfo(show))?.max[1], 700);
  });
}

test('with nothing else to frame there is no box, and the view is the default one', () => {
  const infos = modelInfo(load(true, ONE_POINT, PIN_BALL));
  assert.equal(modelsBox(infos), null);
  const cams = startCameras([], infos, VP, true);
  assert.equal(cams.list[cams.index].name, 'Default');
});

// A renderer whose WebGL context is lost keeps its CPU side, which is all the
// ground needs.
function lostRenderer(): Renderer {
  const gl = { isContextLost: () => true };
  const canvas = { clientWidth: VP.width, clientHeight: VP.height, width: 0, height: 0, getContext: () => gl, addEventListener: () => {} };
  return new Renderer(canvas as unknown as HTMLCanvasElement);
}

test('the cinematic ground lies under the framed models only', () => {
  const ground = (s: Show): ReturnType<Renderer['groundPlane']> => {
    const r = lostRenderer();
    r.setPixels(s.pixels, lightsBox(s));
    return r.groundPlane();
  };
  // A DMX model's selection box, much larger than its one node here, does not
  // move the ground: the box of every light, as with no box given.
  const dmx = load(true, HOUSE, FLOODLIGHT);
  const every = lostRenderer();
  every.setPixels(dmx.pixels);
  assert.deepEqual(ground(dmx), every.groundPlane());
  assert.notDeepEqual(modelsBox(modelInfo(dmx)), lightsBox(dmx));
  const want = ground(load(true, HOUSE));
  assert.ok(want !== null && want.radius < 200, `radius ${want?.radius}`);
  assert.deepEqual(ground(load(true, HOUSE, ONE_POINT, PIN_BALL)), want);
});

// A DMX model's .obj with nothing to frame, as its file reads: no vertex, or
// faces xLights refuses, either of which leaves the bounds xlMesh starts from
// (min 9999999, max -9999999), and a vertex past the range of a float.
const BROKEN_OBJ: [string, string][] = [
  ['an empty file', ''],
  ['faces naming missing vertices', 'v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 9\n'],
  ['an infinite vertex', 'v 0 0 0\nv 1e39 0 0\nv 0 1 0\nf 1 2 3\n'],
];
const builtinBounds = new Map<string, DmxMeshBounds>();
const builtinMesh = (file: string): DmxMeshBounds => {
  const rel = builtinMeshByPath(file)!;
  let b = builtinBounds.get(rel);
  if (!b) builtinBounds.set(rel, (b = parseObj(fs.readFileSync(path.join(import.meta.dirname, '..', 'src', 'web', 'meshobjects', rel), 'utf8')).bounds));
  return b;
};
const MESH_MODELS: [string, Shape][] = [
  ['Moving Head Adv', dmxMovingHeadAdvShape([600, 500, 0], 2)],
  ['Servo 3D', dmxServo3dShape([600, 500, 0], 2)],
  ['Skull', dmxSkullShape([600, 500, 0], 100)],
];

for (const is3d of [false, true]) {
  test(`a DMX model's broken .obj moves neither the opening view nor the ground, nor where the model is clicked (${is3d ? '3D' : '2D'})`, () => {
    for (const [kind, shape] of MESH_MODELS) {
      const show = load(is3d, HOUSE, modelXml({ shape, name: 'Prop', xlId: 'p', pixelSize: 2, startChannel: '5993' }).join('\n'));
      const seen = (meshes: DmxMeshLookup) => {
        const reach = show.dmxMeshReach(meshes);
        const infos = modelInfo(show, reach);
        const cams = startCameras([], infos, VP, is3d);
        const r = lostRenderer();
        r.setPixels(show.pixels, lightsBox(show));
        r.setDmxMeshes(new Map(), reach);
        r.setFlat(!is3d); // a 2D layout has no ground
        return { cam: cams.list[cams.index], box: modelsBox(infos)!, ground: r.groundPlane(), hit: show.dmxHitBoxes(meshes)[1] };
      };
      const good = seen(builtinMesh);
      assert.equal(good.cam.name, 'All models', kind);
      assert.ok(is3d ? good.ground && good.ground.radius < 300 : good.ground === null, kind);
      for (const file of show.dmxMeshes) {
        for (const [what, text] of BROKEN_OBJ) {
          const bounds = parseObj(text).bounds;
          const got = seen((f) => (f === file ? bounds : builtinMesh(f)));
          const label = `${kind}, ${file.split('/').pop()}: ${what}`;
          if (file.endsWith('SkullHead.obj')) {
            // The head's width scales every other mesh, here to a point, as in xLights.
            for (let k = 0; k < 3; k++) assert.ok(got.box.min[k] >= good.box.min[k] && got.box.max[k] <= good.box.max[k], `${label}: ${JSON.stringify(got.box)}`);
            assert.ok(got.cam.zoom <= good.cam.zoom, label);
            if (good.ground) assert.ok(got.ground && got.ground.radius <= good.ground.radius && got.ground.y >= good.ground.y, label);
            continue;
          }
          // As with that one file not there: the other meshes still count.
          assert.deepEqual(got, seen((f) => (f === file ? null : builtinMesh(f))), label);
        }
      }
    }
  });
}

test('a Servo 3D whose last size mesh is broken is clicked by the one before it', () => {
  // With no first static mesh, the second one and the first motion mesh both set the size.
  const servo = dmxServo3dShape([600, 500, 0], 1);
  const shape: Shape = {
    ...servo,
    attrs: servo.attrs.map(([k, v]) => [k, k === 'NumStatic' ? '2' : v]),
    children: ['<StaticMesh1 ObjFile=""/>', '<StaticMesh2 ObjFile="/meshobjects/SimpleMovingHead/MovingHeadBase.obj"/>', '<MotionMesh1 ObjFile="vendor.obj"/>'],
  };
  const show = load(true, modelXml({ shape, name: 'Prop', xlId: 'p', pixelSize: 2, startChannel: '5993' }).join('\n'));
  const { min, max } = builtinMesh('/meshobjects/SimpleMovingHead/MovingHeadBase.obj');
  for (const [what, text] of BROKEN_OBJ) {
    const [hit] = show.dmxHitBoxes((f) => (f === 'vendor.obj' ? parseObj(text).bounds : builtinMesh(f)));
    for (let k = 0; k < 3; k++) assert.ok(hit && Math.abs(hit.max[k] - hit.min[k] - (max[k] - min[k])) < 1e-3, `${what}: ${JSON.stringify(hit)}`);
  }
});

test('lights with no finite position are in no light cluster, whose NaN centre would draw the house and ground black', () => {
  const clusters = (s: Show): ReturnType<typeof buildClusters> =>
    buildClusters(s.pixels.positions, s.pixels.nodeIndex.length, s.pixels.modelStart, 4);
  const want = clusters(load(true, HOUSE));
  const got = clusters(load(true, HOUSE, PIN_BALL));
  assert.ok(want.count > 0);
  assert.deepEqual(got.centre, want.centre);
  assert.deepEqual(got.ranges, want.ranges);
  assert.equal(clusters(load(true, PIN_BALL)).count, 0);
});

test('flying to a model with no finite position leaves the view where it is', () => {
  const start = { ...cameraChoices([])[0], name: 'start' };
  const controller = { current: () => start, setAnimated: () => assert.fail('the view moved'), addInterruptListener: () => () => {}, busy: false };
  const flight = new CameraFlight(controller);
  const infos = modelInfo(load(true, HOUSE, PIN_BALL));
  const ball = infos.find((m) => m.name === 'Pin Ball')!;
  flight.flyToBox(ball.bboxMin, ball.bboxMax, VP);
  assert.equal(flight.active, false);
  const house = infos.find((m) => m.name === 'House')!;
  flight.flyToBox(house.bboxMin, house.bboxMax, VP);
  assert.equal(flight.active, true);
});
