// The DMX Moving Head Adv (src/core/dmx/movinghead-adv-draw.ts,
// src/core/geometry/dmx.ts buildDmxMovingHeadAdv): what it reads from its
// element, the legacy DmxMovingHead3D migration, the built-in meshes the
// viewer ships, and draws that stay bounded on absurd layout values. What it
// draws, frame by frame, is checked against xLights in
// test/xlights-oracle.test.ts (layouts/dmx-moving-head-adv*.xml).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildShow, loadShowLayout } from '../src/core/show.ts';
import { modelXml, rgbeffectsXml, dmxMovingHeadAdvShape } from '../src/core/show-writer.ts';
import type { Shape } from '../src/core/show-writer.ts';
import { DMX_LINES, DMX_MESH, DMX_TRIANGLES, DmxGeometry } from '../src/core/dmx/draw.ts';
import type { DmxMeshLookup } from '../src/core/dmx/draw.ts';
import type { DmxMovingHeadAdvSpec } from '../src/core/dmx/model.ts';
import { DmxColorAbilityRGB } from '../src/core/dmx/abilities.ts';
import { advMinChannels, wrap360 } from '../src/core/dmx/movinghead.ts';
import { advRenderSize } from '../src/core/dmx/movinghead-adv-draw.ts';
import { BUILTIN_MESH_FILES, builtinMeshByName, builtinMeshByPath, meshPlaces } from '../src/core/dmx/mesh-files.ts';
import { fixed4 } from '../src/core/geometry/dmx.ts';
import { fetchBuiltinMesh, siteMeshes } from '../src/web/builtin-meshes.ts';
import { findDmxMesh, readDmxMeshes } from '../src/web/dmx-meshes.ts';
import { parseObj } from '../src/web/mesh.ts';
import { modelInfo } from '../src/web/player.ts';
import { transformPoint } from '../src/core/math.ts';

const ROOT = path.join(import.meta.dirname, '..');
const MESHES = path.join(ROOT, 'src', 'web', 'meshobjects');

function layoutWith(shape: Shape, is3d = true) {
  let xml = rgbeffectsXml({ models: modelXml({ shape, name: 'Head', xlId: 'h', pixelSize: 2, startChannel: '1' }) });
  xml = xml.replace('<xrgb>', `<xrgb><settings><LayoutMode3D value="${is3d ? 1 : 0}"/></settings>`);
  return loadShowLayout(xml, undefined);
}

function adv(attrs: [string, string][] = [], children: string[] = [], displayAs = 'DmxMovingHeadAdv'): Shape {
  const s = dmxMovingHeadAdvShape([0, 0, 0], 1);
  const keep = s.attrs.filter(([k]) => !attrs.some(([a]) => a === k));
  return { ...s, displayAs, attrs: [...keep, ...attrs], children: children.length > 0 ? children : s.children };
}

function specOf(shape: Shape): DmxMovingHeadAdvSpec {
  const layout = layoutWith(shape);
  assert.deepEqual(layout.skipped, []);
  const spec = layout.models[0].built.dmx;
  assert.ok(spec && spec.kind === 'movingHeadAdv');
  return spec;
}

// Every built-in mesh's bounds, read from the shipped file.
const bounds = new Map<string, ReturnType<typeof parseObj>['bounds']>();
const builtinLookup: DmxMeshLookup = (file) => {
  const rel = builtinMeshByPath(file) ?? builtinMeshByName(file);
  if (rel === null) return null;
  let b = bounds.get(rel);
  if (b === undefined) {
    b = parseObj(fs.readFileSync(path.join(MESHES, rel), 'utf8')).bounds;
    bounds.set(rel, b);
  }
  return b;
};

test('the viewer ships each built-in mesh the core names, and each is fetched, unpacked and read cleanly', async () => {
  const shipped = (fs.readdirSync(MESHES, { recursive: true }) as string[])
    .filter((f) => fs.statSync(path.join(MESHES, f)).isFile())
    .map((f) => f.split(path.sep).join('/'))
    .sort();
  assert.deepEqual([...BUILTIN_MESH_FILES].sort(), shipped);
  // Byte for byte as xLights ships them, which the packs the page fetches
  // are made from (test/mesh-pack.test.ts): test/xlights-oracle.test.ts compares
  // each file's sha256 with the one the oracle dump took of xLights' copy at
  // the pinned commit, so no xLights checkout is needed for that. Whether
  // every mesh of the four folders is shipped needs one, when it is there.
  const xl = path.join(ROOT, '..', '..', 'xLights', 'resources', 'meshobjects');
  if (fs.existsSync(xl)) {
    const theirs = ['SimpleMovingHead', 'MovingHead3D', 'Skull', 'controller'].flatMap((d) => fs.readdirSync(path.join(xl, d)).filter((f) => /\.(obj|mtl)$/.test(f)).map((f) => `${d}/${f}`));
    assert.deepEqual(theirs.sort(), shipped.filter((f) => /\.(obj|mtl)$/.test(f)));
  }
  const fetcher = (async (url: URL) => new Response(fs.readFileSync(url))) as unknown as typeof fetch;
  // Their edges are l records of two vertices each, which xLights draws as
  // black lines (src/web/mesh.ts ParsedObj.lines).
  const edges: Record<string, number> = {
    'SimpleMovingHead/MovingHeadBase.obj': 659,
    'SimpleMovingHead/MovingHeadYoke.obj': 40,
    'SimpleMovingHead/MovingHead.obj': 152,
    'MovingHead3D/MovingHead3D_Base.obj': 37,
    'MovingHead3D/MovingHead3D_Head.obj': 196,
    'MovingHead3D/MovingHead3DX_Head.obj': 0,
    'Skull/SkullHead.obj': 0,
    'Skull/SkullJaw.obj': 0,
    'Skull/Eyeball.obj': 0,
    'controller/controller.obj': 0,
  };
  const objs = BUILTIN_MESH_FILES.filter((f) => f.endsWith('.obj'));
  const read = await readDmxMeshes(objs.map((rel) => `/meshobjects/${rel}`), async () => undefined, async () => siteMeshes(undefined, fetcher));
  objs.forEach((rel, i) => {
    const r = read[i];
    assert.ok('read' in r && r.read !== null, `${rel}: ${'err' in r ? String(r.err) : 'not found'}`);
    const { batch, warnings } = r.read;
    assert.equal((batch.lines?.length ?? 0) / 6, edges[rel], `${rel}: its lines`);
    assert.ok(batch.positions.length > 0, rel);
    assert.ok(batch.groups?.every((g) => g.material >= 0), `${rel}: a material for every part`);
    // A texture is found beside its .mtl; Node cannot decode it (the
    // browser does: e2e/preview.spec.ts), which is the only warning allowed.
    assert.deepEqual(
      warnings.filter((w) => !/could not be read \(createImageBitmap is not defined\)/.test(w)),
      [],
      `${rel}: its materials`,
    );
  });
  await assert.rejects(fetchBuiltinMesh('SimpleMovingHead/Other.obj', fetcher), /not a mesh the viewer ships/);
});

test('a mesh path names a built-in by its "/meshobjects/" part, else by file name (.obj and .mtl only)', () => {
  assert.equal(builtinMeshByPath('/opt/x/resources/meshobjects/SimpleMovingHead/MovingHead.obj'), 'SimpleMovingHead/MovingHead.obj');
  assert.equal(builtinMeshByPath('/meshobjects/MovingHead3D/MovingHead3DX_Head.obj'), 'MovingHead3D/MovingHead3DX_Head.obj');
  // FixFile looks for "/meshobjects/" with forward slashes only.
  assert.equal(builtinMeshByPath('C:\\xLights\\resources\\meshobjects\\SimpleMovingHead\\MovingHead.obj'), null);
  assert.equal(builtinMeshByPath('/x/meshobjects/Other/Thing.obj'), null);
  assert.equal(builtinMeshByName('C:\\Shows\\meshobjects\\SimpleMovingHead\\MovingHeadYoke.obj'), 'SimpleMovingHead/MovingHeadYoke.obj');
  // The head a person can pick, not the one a legacy model is given.
  assert.equal(builtinMeshByPath('/Applications/xLights.app/Contents/Resources/meshobjects/MovingHead3D/MovingHead3D_Head.obj'), 'MovingHead3D/MovingHead3D_Head.obj');
  assert.equal(builtinMeshByName('D:\\xLights\\meshobjects\\MovingHead3D\\MovingHead3D_Head.obj'), 'MovingHead3D/MovingHead3D_Head.obj');
  assert.equal(builtinMeshByName('MovingHead3D_Head.mtl'), 'MovingHead3D/MovingHead3D_Head.mtl');
  assert.equal(builtinMeshByName('MovingHead.png'), null);
  assert.equal(builtinMeshByName('missing.obj'), null);
});

test('the player finds a mesh by its "/meshobjects/" path, then in the show folder, then by name, its .mtl beside it', async () => {
  // A show folder holding a vendor's MovingHead.obj and .mtl, and the built-ins.
  const asked: string[] = [];
  const shown = new Map([
    ['C:\\Shows\\Fixtures\\MovingHead.obj', 'o vendor\nmtllib MovingHead.mtl\n'],
    ['C:\\Shows\\Fixtures\\MovingHead.mtl', 'newmtl Vendor\n'],
    ['/x/meshobjects/SimpleMovingHead/MovingHead.obj', 'o shadowed\n'],
  ]);
  const inShow = async (p: string) => {
    asked.push(`show ${p}`);
    const text = shown.get(p);
    return text === undefined ? undefined : new Blob([text]);
  };
  const builtin = async (p: string) => {
    asked.push(`builtin ${p}`);
    return BUILTIN_MESH_FILES.includes(p) ? new Blob([`o builtin ${p}\n`]) : undefined;
  };
  const vendor = await findDmxMesh('C:\\Shows\\Fixtures\\MovingHead.obj', inShow, builtin);
  assert.ok(vendor);
  assert.equal(await vendor.blob.text(), 'o vendor\nmtllib MovingHead.mtl\n');
  assert.equal(vendor.path, 'C:\\Shows\\Fixtures\\MovingHead.obj');
  assert.deepEqual(asked, ['show C:\\Shows\\Fixtures\\MovingHead.obj']);
  assert.equal(await (await vendor.resolve('C:\\Shows\\Fixtures\\MovingHead.mtl'))?.text(), 'newmtl Vendor\n');

  // A "/meshobjects/" path is the built-in, whatever the show folder holds there.
  asked.length = 0;
  const byPath = await findDmxMesh('/x/meshobjects/SimpleMovingHead/MovingHead.obj', inShow, builtin);
  assert.equal(await byPath?.blob.text(), 'o builtin SimpleMovingHead/MovingHead.obj\n');
  assert.deepEqual(asked, ['builtin SimpleMovingHead/MovingHead.obj']);

  // Not in the show folder: the built-in of that name; a name the viewer does not ship: none.
  asked.length = 0;
  const byName = await findDmxMesh('D:\\Elsewhere\\MovingHeadYoke.obj', inShow, builtin);
  assert.equal(byName?.path, 'SimpleMovingHead/MovingHeadYoke.obj');
  assert.deepEqual(asked, ['show D:\\Elsewhere\\MovingHeadYoke.obj', 'builtin SimpleMovingHead/MovingHeadYoke.obj']);
  assert.equal(await findDmxMesh('D:\\Elsewhere\\Custom.obj', inShow, builtin), null);
  assert.deepEqual(meshPlaces('Custom.obj'), [{ show: 'Custom.obj' }]);
});

test('the player reads a built-in named by three paths once: one fetch of each file, one batch for every name', async () => {
  const fetched: string[] = [];
  const fetcher = (async (url: URL) => {
    fetched.push(path.basename(url.pathname));
    return new Response(fs.readFileSync(url));
  }) as unknown as typeof fetch;
  // Saved on a Mac, on Linux, and by name only (a Windows path: not in the show folder).
  const files = ['/Applications/xLights.app/Contents/Resources/meshobjects/Skull/Eyeball.obj', '/opt/xLights/resources/meshobjects/Skull/Eyeball.obj', 'C:\\Program Files\\xLights\\Eyeball.obj', 'missing.obj'];
  const read = await readDmxMeshes(files, async () => undefined, async () => siteMeshes(undefined, fetcher));
  assert.deepEqual(fetched, ['Eyeball.mesh'], 'its .mtl is in the script');
  const batches = read.slice(0, 3).map((r) => ('read' in r && r.read !== null ? r.read.batch : null));
  assert.ok(batches[0] !== null && batches.every((b) => b === batches[0]));
  assert.deepEqual(read[3], { read: null });
  // A file that cannot be read is that file's error, and the others still read.
  const broken = (async () => {
    throw new Error('offline');
  }) as unknown as typeof fetch;
  const failed = await readDmxMeshes(['/meshobjects/Skull/Eyeball.obj', 'missing.obj'], async () => undefined, async () => siteMeshes(undefined, broken));
  assert.ok('err' in failed[0] && /offline/.test(String(failed[0].err)));
  assert.deepEqual(failed[1], { read: null });
});

test('the show folder\'s own files are read when nothing of the site\'s can be, and only xLights\' own fail', async () => {
  const own = 'v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n';
  const read = await readDmxMeshes(
    ['C:\\Show\\Bracket.obj', '/meshobjects/Skull/Eyeball.obj', 'C:\\Show\\MovingHead.obj'],
    async (p) => (p.startsWith('C:') ? new Blob([own]) : undefined),
    async () => Promise.reject(new Error('no script')),
  );
  assert.deepEqual(read.map((r) => ('err' in r ? String(r.err) : r.read?.batch.positions.length)), [9, 'Error: no script', 9]);
});

test('a mesh file with nothing to draw, or a size that is not finite, is read with a note saying so', async () => {
  const files: [string, string, string[]][] = [
    ['empty.obj', '', ['it has no faces or lines, so nothing of it is drawn']],
    ['points.obj', 'v 0 0 0\nv 1 0 0\n', ['it has no faces or lines, so nothing of it is drawn']],
    ['missing.obj', 'v 0 0 0\nf 1 2 9\n', ['faces reference missing vertices; xLights does not load this mesh']],
    ['infinite.obj', 'v 0 0 0\nv 1e39 0 0\nv 0 1 0\nvn 0 0 1\nf 1//1 2//1 3//1\n', ['a vertex is past the range of a float, so the view is not framed by this mesh']],
    ['no normals.obj', 'v 0 0 0\nv 1e39 0 0\nv 0 1 0\nf 1 2 3\n', ['3 vertex(es) had no normal; flat face normals used', 'a vertex is past the range of a float, so the view is not framed by this mesh']],
    ['line.obj', 'v 0 0 0\nv 1 0 0\nl 1 2\n', []],
  ];
  const read = await readDmxMeshes(files.map(([f]) => f), async (p) => new Blob([files.find(([f]) => f === p)![1]]), async () => assert.fail('the site is asked for nothing'));
  assert.deepEqual(read.map((r) => ('read' in r ? r.read?.warnings : r.err)), files.map(([, , notes]) => notes));
});

test('an Adv head with no mesh elements gets xLights\' SimpleMovingHead meshes, the head setting the size; red on 5 when it would share the pan\'s 1', () => {
  const spec = specOf(adv([], ['<PanMotor ChannelCoarse="1"/>'].concat(['<TiltMotor ChannelCoarse="3"/>'])));
  assert.deepEqual(
    [spec.base, spec.yoke, spec.head].map((m) => [m.file, m.brightness, m.rotate, m.offset, m.controlsSize]),
    [
      ['/meshobjects/SimpleMovingHead/MovingHeadBase.obj', 40, [0, 0, 0], [0, 0, 0], false],
      ['/meshobjects/SimpleMovingHead/MovingHeadYoke.obj', 50, [0, 90, 0], [0, 0, 0], false],
      ['/meshobjects/SimpleMovingHead/MovingHead.obj', 80, [90, 90, 0], [0, 17, 0], true],
    ],
  );
  assert.deepEqual([spec.beam.width, spec.beam.yOffset], [4, 17]);
  // The shape names red on 7; with none named, red is on 1 (the deserializer's) and moves to 5.
  const plain = specOf(adv([], [], 'DmxMovingHeadAdv'));
  assert.ok(plain.color instanceof DmxColorAbilityRGB && plain.color.red === 7);
  const bare = specOf({ ...adv(), attrs: adv().attrs.filter(([k]) => !/^Dmx(Red|Green|Blue|White)Channel$/.test(k)) });
  assert.ok(bare.color instanceof DmxColorAbilityRGB);
  assert.deepEqual([bare.color.red, bare.color.green, bare.color.blue, bare.color.white], [5, 6, 7, 0]);
});

test('which mesh sets the size, as DmxMovingHeadAdv::InitModel decides it', () => {
  const sized = (els: string[]): boolean[] => {
    const s = specOf(adv([], ['<PanMotor ChannelCoarse="1"/>', '<TiltMotor ChannelCoarse="3"/>', ...els]));
    return [s.base, s.yoke, s.head].map((m) => m.controlsSize);
  };
  const none = (name: string): string => `<${name} ObjFile=""/>`;
  // A mesh with no file never loads, so it never sets the size, whatever its flag.
  assert.deepEqual(sized([]), [false, false, true]);
  assert.deepEqual(sized([none('HeadMesh')]), [false, true, true]);
  assert.deepEqual(sized([none('HeadMesh'), none('YokeMesh')]), [true, false, false]);
  assert.deepEqual(sized([none('HeadMesh'), none('YokeMesh'), none('BaseMesh')]), [true, true, false]);
  assert.deepEqual(sized([none('HeadMesh'), none('BaseMesh')]), [false, true, true]);
});

test('a mesh element\'s values as Mesh::Init leaves them, the last element of a name winning', () => {
  const s = specOf(
    adv([], [
      '<HeadMesh ObjFile="first.obj"/>',
      '<HeadMesh ObjFile="b.obj" Brightness="250" ScaleX="-3" ScaleY="2" RotateX="181" RotateY="-180" RotateZ="-500" OffsetZ="4" MeshOnly="1"/>',
      '<BaseMesh ObjFile="c.obj" Brightness="-7"/>',
    ]),
  );
  assert.deepEqual([s.head.file, s.head.brightness, s.head.scale, s.head.rotate, s.head.offset, s.head.meshOnly], ['b.obj', 100, [1, 2, 1], [0, -180, 0], [0, 0, 4], true]);
  assert.deepEqual([s.base.brightness, s.base.meshOnly, s.base.rotate], [0, false, [0, 0, 0]]);
});

test('a legacy DmxMovingHead3D: its base becomes the yoke, the head xLights\' MovingHead3DX head, the beam 1.275 times as long from the centre, the flat motors migrated', () => {
  const s = specOf(
    adv(
      [['DmxBeamLength', '3'], ['DmxPanChannel', '2'], ['DmxPanOrient', '90'], ['DmxTiltChannel', '4'], ['DmxStyle', 'Moving Head 3D']],
      ['<BaseMesh ObjFile="D:/xl/resources/meshobjects/MovingHead3D/MovingHead3D_Base.obj" Brightness="60"/>', '<HeadMesh ObjFile="old.obj" RotateX="10"/>'],
      'DmxMovingHead3D',
    ),
  );
  assert.equal(s.beam.length, Math.fround(3.825));
  assert.equal(s.beam.yOffset, 0);
  assert.deepEqual([s.base.file, s.yoke.file, s.yoke.brightness, s.head.file, s.head.rotate], [
    '',
    'D:/xl/resources/meshobjects/MovingHead3D/MovingHead3D_Base.obj',
    60,
    '/meshobjects/MovingHead3D/MovingHead3DX_Head.obj',
    [10, 90, 0],
  ]);
  assert.deepEqual([s.pan.channelCoarse, s.pan.orientZero, s.tilt.channelCoarse], [2, 270, 4]);
  // No mesh elements: the SimpleMovingHead ones, as a new Adv head gets.
  const bare = specOf(adv([], [], 'DmxMovingHead3D'));
  assert.equal(bare.head.file, '/meshobjects/SimpleMovingHead/MovingHead.obj');
  // 4 * 1.275f is 5.0999999 as a float, written "5.1000".
  assert.equal(bare.beam.length, Math.fround(5.1));
});

test('fmt {:6.4f}: four decimals, a tie to even on the float\'s exact value', () => {
  assert.equal(fixed4(Math.fround(5.1)), 5.1);
  assert.equal(fixed4(0.03125), 0.0312); // exactly half way: to even
  assert.equal(fixed4(0.03135), 0.0314); // not a tie in binary
  assert.equal(fixed4(-0.03125), -0.0312);
  assert.equal(fixed4(Infinity), Infinity);
});

test('GetMinChannels: one or two per motor, the colour\'s set channels, the shutter; more than the model has draws the red cross', () => {
  const s = specOf(adv());
  assert.equal(advMinChannels(s), 2 + 2 + 4 + 1);
  const layout = layoutWith(adv([['DmxChannelCount', '8']]));
  const show = buildShow(layout, { storedOffset: (c) => c });
  const g = new DmxGeometry();
  show.fillDmx(new Uint8Array(16), g, () => true, 0, builtinLookup);
  assert.deepEqual(g.models[0].solid.map((c) => c.kind), [DMX_LINES]);
});

test('a head draws its meshes once they have loaded, then its beam; with none loaded, no meshes and a beam of no length', () => {
  const show = buildShow(layoutWith(adv()), { storedOffset: (c) => c });
  assert.deepEqual(show.dmxMeshes, [
    '/meshobjects/SimpleMovingHead/MovingHeadBase.obj',
    '/meshobjects/SimpleMovingHead/MovingHeadYoke.obj',
    '/meshobjects/SimpleMovingHead/MovingHead.obj',
  ]);
  const g = new DmxGeometry();
  const frame = Uint8Array.of(40, 0, 70, 0, 255, 255, 255, 140, 0, 0);
  show.fillDmx(frame, g, () => true, 0, builtinLookup);
  const d = g.models[0];
  assert.deepEqual(d.solid.map((c) => [c.kind, c.image, c.bright]), [
    [DMX_MESH, '/meshobjects/SimpleMovingHead/MovingHeadBase.obj', 40],
    [DMX_MESH, '/meshobjects/SimpleMovingHead/MovingHeadYoke.obj', 50],
    [DMX_MESH, '/meshobjects/SimpleMovingHead/MovingHead.obj', 80],
  ]);
  assert.deepEqual(d.transparent.map((c) => c.kind), [DMX_MESH, DMX_MESH, DMX_MESH, DMX_TRIANGLES]);
  const beam = d.transparent[3];
  const spread = (): number => {
    let lo = Infinity;
    let hi = -Infinity;
    for (let v = beam.first; v < beam.first + beam.count; v++) {
      lo = Math.min(lo, g.pos[v * 3]);
      hi = Math.max(hi, g.pos[v * 3]);
    }
    return hi - lo;
  };
  assert.ok(spread() > 10);
  show.fillDmx(frame, g, () => true, 25, null);
  assert.deepEqual(g.models[0].solid, []);
  assert.equal(g.models[0].transparent.length, 1);
  assert.ok(spread() < 1e-3, 'the beam has no length without its size mesh');
  // An empty size mesh has loaded, at the bounds xlMesh starts from: xLights
  // draws the beam 4 times that long, and so does the viewer, which only
  // frames and clicks as if the file were not there (test/framing.test.ts).
  const empty = parseObj('').bounds;
  show.fillDmx(frame, g, () => true, 50, (f) => (f.endsWith('/MovingHead.obj') ? empty : builtinLookup(f)));
  assert.equal(g.models[0].solid.length, 3);
  assert.equal(advRenderSize(specOf(adv()), () => empty)[0], Math.fround(-9999999 - 9999999));
  assert.ok(spread() > 1e6, `${spread()}`);
});

test('framing takes in the head\'s meshes at any pan and tilt, its model turned or not', () => {
  const turned = (s: Shape): Shape => ({ ...s, attrs: [...s.attrs, ['RotateX', '30'], ['RotateY', '-50'], ['RotateZ', '20']] });
  for (const shape of [dmxMovingHeadAdvShape([0, 60, 0], 8), turned(dmxMovingHeadAdvShape([40, 60, -20], 8))]) {
    const show = buildShow(layoutWith(shape), { storedOffset: (c) => c });
    assert.deepEqual(show.dmxMeshReach(() => null), [undefined]);
    const [reach] = show.dmxMeshReach(builtinLookup);
    assert.ok(reach);
    // Every vertex any pose draws is inside: sweep pan and tilt.
    const g = new DmxGeometry();
    const meshes = new Map(show.dmxMeshes.map((f) => [f, parseObj(fs.readFileSync(path.join(MESHES, builtinMeshByPath(f) ?? ''), 'utf8')).positions]));
    for (let pan = 0; pan < 256; pan += 51) {
      for (let tilt = 0; tilt < 256; tilt += 51) {
        show.fillDmx(Uint8Array.of(pan, 0, tilt, 0, 0, 0, 0, 0, 0, 0), g, () => true, 0, builtinLookup);
        for (const c of g.models[0].solid) {
          const pos = meshes.get(c.image ?? '');
          assert.ok(pos && c.matrix);
          for (let v = 0; v < pos.length; v += 3) {
            const w = transformPoint(c.matrix, [pos[v], pos[v + 1], pos[v + 2]]);
            for (let k = 0; k < 3; k++) assert.ok(w[k] >= reach.min[k] - 1e-6 && w[k] <= reach.max[k] + 1e-6, `pan ${pan} tilt ${tilt} ${c.image}`);
          }
        }
      }
    }
    const [info] = modelInfo(show, [reach]);
    assert.deepEqual([info.bboxMin, info.bboxMax], [reach.min, reach.max]);
  }
});

test('a click goes by the size mesh\'s box times the model\'s scale, as xLights selects the head', () => {
  // MovingHead.obj, the default head, sets the size: 22.07 x 24.28 x 11.37.
  const b = builtinLookup('/meshobjects/SimpleMovingHead/MovingHead.obj');
  assert.ok(b);
  const half = [0, 1, 2].map((k) => (Math.fround(b.max[k]) - Math.fround(b.min[k])) / 2);
  const near = (got: number[], want: number[]): void => {
    for (let k = 0; k < 3; k++) assert.ok(Math.abs(got[k] - want[k]) < 1e-3, `${got} against ${want}`);
  };

  const show = buildShow(layoutWith(dmxMovingHeadAdvShape([0, 60, 0], 8)), { storedOffset: (c) => c });
  // Before the mesh has loaded: the fixed box, 8 units across.
  assert.deepEqual(show.dmxHitBoxes(() => null), [undefined]);
  assert.deepEqual([show.models[0].box?.min[1], show.models[0].box?.max[1]], [56, 64]);
  const [hit] = show.dmxHitBoxes(builtinLookup);
  assert.ok(hit);
  // About +-88 x +-97 x +-45 round (0, 60, 0): a click on the yoke 50 above
  // the centre selects it.
  near(hit.min, [-half[0] * 8, 60 - half[1] * 8, -half[2] * 8]);
  near(hit.max, [half[0] * 8, 60 + half[1] * 8, half[2] * 8]);
  assert.ok(hit.max[1] > 110 && hit.min[1] < 10);

  // The mesh's own scale does not count, the model's turn does in 3D.
  const turned = adv([['RotateY', '90'], ['ScaleX', '2']], ['<HeadMesh ObjFile="/meshobjects/SimpleMovingHead/MovingHead.obj" ScaleX="5" ScaleY="5" ScaleZ="5"/>']);
  const [t3] = buildShow(layoutWith(turned), { storedOffset: (c) => c }).dmxHitBoxes(builtinLookup);
  assert.ok(t3);
  near(t3.max, [half[2], half[1], half[0] * 2]);
  // In 2D the box is only moved to the model, never turned.
  const [t2] = buildShow(layoutWith(turned, false), { storedOffset: (c) => c }).dmxHitBoxes(builtinLookup);
  assert.ok(t2);
  near(t2.max, [half[0] * 2, half[1], 0]);

  // A head drawn as a red cross keeps the fixed box.
  const [cross] = buildShow(layoutWith(adv([['DmxChannelCount', '2']])), { storedOffset: (c) => c }).dmxHitBoxes(builtinLookup);
  assert.equal(cross, undefined);
});

test('a 2D head\'s meshes draw on the 0.5 plane with the 0.001 depth, their normals by the model\'s matrix alone', () => {
  const show = buildShow(layoutWith(adv(), false), { storedOffset: (c) => c });
  const g = new DmxGeometry();
  show.fillDmx(new Uint8Array(10), g, () => true, 0, builtinLookup);
  const c = g.models[0].solid[0];
  assert.ok(c.matrix && c.normal);
  assert.ok(Math.abs(c.matrix[14] - 0.5) < 1e-9 && Math.abs(c.matrix[10] - 0.001) < 1e-9, `z row ${c.matrix[10]} ${c.matrix[14]}`);
  assert.ok(Math.abs(c.normal[10] - 1) < 1e-6);
});

test('absurd layout values draw in bounded time: huge, infinite and negative ranges, orientations, beams and mesh values', () => {
  assert.equal(wrap360(Infinity), 0);
  assert.equal(wrap360(NaN), 0);
  assert.equal(wrap360(1e30), Math.fround(1e30 % 360 || 360));
  assert.equal(wrap360(720), 360);
  assert.equal(wrap360(-5000), -5000);
  const shape = adv(
    [['DmxBeamLength', '1e39'], ['DmxBeamWidth', '-1e30'], ['DmxBeamOrient', '2147483647'], ['DmxBeamYOffset', 'Infinity'], ['ScaleX', '1e38'], ['DmxChannelCount', '12']],
    [
      '<PanMotor ChannelCoarse="1" ChannelFine="2" RangeOfMotion="3e38" OrientZero="2147483647" SlewLimit="1e39" SpeedChannel="11"/>',
      '<TiltMotor ChannelCoarse="3" RangeOfMotion="-1e39" OrientZero="-2147483648" SlewLimit="-5"/>',
      '<HeadMesh ObjFile="/meshobjects/SimpleMovingHead/MovingHead.obj" ScaleX="1e39" ScaleY="0" ScaleZ="-1" OffsetX="-1e39" Brightness="1e39"/>',
      '<YokeMesh ObjFile="MovingHeadYoke.obj" RotateY="1e39"/>',
      ...Array.from({ length: 200 }, (_, i) => `<PositionZone PanMin="-2147483648" PanMax="2147483647" TiltMin="0" TiltMax="1e10" Channel="${i % 2 === 0 ? 2147483647 : 7}" Value="-1"/>`),
    ],
  );
  const show = buildShow(layoutWith(shape), { storedOffset: (c) => c });
  const g = new DmxGeometry();
  const started = Date.now();
  for (let f = 0; f < 50; f++) {
    const frame = new Uint8Array(12).map((_, i) => (f * 37 + i * 91) & 255);
    show.fillDmx(frame, g, () => true, f * 20, builtinLookup);
  }
  assert.ok(Date.now() - started < 2000, 'drawing took too long');
  assert.equal(g.models.length, 1);
  // A mesh with a NaN or infinite matrix is drawn as xLights hands it on; the
  // beam's vertices are whatever the float sums give, and nothing loops.
  assert.ok(g.models[0].solid.every((c) => c.kind === DMX_MESH));
  // A box the framing cannot use is none at all, never an infinite one.
  const [reach] = show.dmxMeshReach(builtinLookup);
  assert.ok(reach === undefined || [...reach.min, ...reach.max].every(Number.isFinite));
  // Nor a click box: ScaleX 1e38 times the head's width is not finite as a float.
  const [hit] = show.dmxHitBoxes(builtinLookup);
  assert.ok(hit === undefined || [...hit.min, ...hit.max].every(Number.isFinite));
});
