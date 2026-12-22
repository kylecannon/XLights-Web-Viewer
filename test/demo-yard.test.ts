// What stands in the demo's yard (src/web/demo/yard.ts) and what moves in it
// (machines.ts). The yard has one of everything the viewer draws, so a type
// added to the viewer and not to the demo fails here; its pictures and meshes
// are the ones its layout names; its moving heads never jump, its servos never
// read "stay", and the singer's mouth follows the tune.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MH_3D } from '../src/core/dmx/model.ts';
import { DmxGeometry } from '../src/core/dmx/draw.ts';
import { BUILDERS } from '../src/core/geometry/index.ts';
import type { LayoutModel } from '../src/core/layout.ts';
import { buildShow, loadShowLayout } from '../src/core/show.ts';
import { sceneObjects, VIEW_OBJECT_KINDS } from '../src/core/view-objects.ts';
import type { LabelFont } from '../src/core/label-text.ts';
import { pictureFiles } from '../src/web/demo/build.ts';
import { kindOf, Kind } from '../src/web/demo/effects.ts';
import { demoMachines, HEAD_NAMES, headPoses, mouth } from '../src/web/demo/machines.ts';
import { PICTURES } from '../src/web/demo/pictures.ts';
import { BEAT_S, beatTime, CHORUS_SYLLABLES, FRAMES, SECTIONS, SPANS, STEP_MS, VERSE_SYLLABLES } from '../src/web/demo/song.ts';
import { CHANNEL_COUNT } from '../src/web/demo/plan.ts';
import { LAMPS, PROPS, yardFiles } from '../src/web/demo/yard.ts';
import { parseMtl, parseObj } from '../src/web/mesh.ts';
import { MAX_FLOODS } from '../src/web/render/floods.ts';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const files = yardFiles(16 / 9);
const layout = loadShowLayout(files.rgbeffects, files.networks);
const named = (name: string): LayoutModel => {
  const m = layout.models.find((x) => x.name === name);
  assert.ok(m, `${name} is in the layout`);
  return m;
};

// Model types drawn by the same builder as one the yard has: an old name for it,
// or a part or a flat drawing of a tree, which would look out of place among
// solid ones.
const STANDS_FOR: Readonly<Record<string, string>> = {
  Matrix: 'Vert Matrix',
  Tree: 'Tree 360',
  'Tree 270': 'Tree 180',
  'Tree 90': 'Tree 180',
  'Tree Flat': 'Tree 360',
  'Tree Ribbon': 'Tree 360',
};

test('demo yard: one of every model type the viewer builds, every DMX type among them', () => {
  const used = new Set(layout.models.map((m) => m.displayAs));
  const missing = Object.keys(BUILDERS).filter((type) => !used.has(type) && !(type in STANDS_FOR));
  assert.deepEqual(missing, [], 'add one of each to src/web/demo/yard.ts');
  for (const [type, instead] of Object.entries(STANDS_FOR)) {
    assert.ok(!used.has(type), `the yard has a ${type}: take it out of STANDS_FOR`);
    assert.ok(used.has(instead), `the yard has a ${instead} in place of a ${type}`);
    assert.equal(BUILDERS[type], BUILDERS[instead], `one builder draws ${type} and ${instead}`);
  }
  assert.equal([...used].filter((t) => t.startsWith('Dmx')).length, 8);
});

test('demo yard: one of every kind of view object the viewer draws, each of them drawn, nothing noted', async () => {
  const metrics = path.join(import.meta.dirname, '..', 'src', 'web', 'label-fonts', 'label-font-metrics.json');
  const labelFont = (JSON.parse(fs.readFileSync(metrics, 'utf8')) as { fonts: LabelFont[] }).fonts.find((f) => f.size === 20);
  const pictures = new Map(PICTURES.map((paint) => paint()).map((p) => [p.file, p]));
  const scene = sceneObjects(layout, {
    labelFont,
    image: (file) => {
      const p = pictures.get(file);
      return p ? { kind: 'image', width: p.width, height: p.height } : { kind: 'unknown' };
    },
  });
  assert.deepEqual(scene.notes, []);
  assert.deepEqual([...new Set(scene.objects.map((o) => o.displayAs))].sort(), [...VIEW_OBJECT_KINDS].sort(), 'add one of each to src/web/demo/yard.ts');
  for (const o of scene.objects) assert.ok(o.displayAs === 'Mesh' || o.solid.length + o.transparent.length > 0, `${o.name} draws something`);
});

test('demo yard: every pixel style, both matrix directions, a Custom picture, submodels, a prop wired to one, and props that follow a moving part', () => {
  const show = buildShow(layout, { storedOffset: (c) => c });
  const attr = (m: LayoutModel, k: string): string => m.element.attrs[k] ?? '';
  assert.deepEqual([...new Set(layout.models.map((m) => attr(m, 'Antialias')))].sort(), ['0', '1', '2', '3']);
  assert.deepEqual(show.backgrounds.map((b) => b.name), ['Demo Singer Hat']);
  assert.ok(layout.models.some((m) => m.element.children.some((c) => c.name === 'subModel')));
  // Wired to its spinner by the submodel's name, and still where the channels run on.
  for (const k of [1, 2]) {
    const spinner = named(`Demo Lawn Spinner ${k}`);
    assert.equal(attr(named(`Demo Lawn Ring ${k}`), 'StartChannel'), `>Demo Lawn Spinner ${k}/Arms:1`);
    assert.equal(named(`Demo Lawn Ring ${k}`).startChannel, spinner.startChannel + 3 * spinner.built.nodes.length);
  }
  const followers = layout.models.filter((m) => m.motionParent !== '').map((m) => `${m.name} > ${m.motionParent} ${m.motionParentPart}`);
  assert.deepEqual(followers.sort(), [
    ...['Band', 'Ribs', 'Rim'].flatMap((w) => [1, 2].map((k) => `Demo Bells ${w} ${k} > Demo Bells Mesh ${k}`)),
    'Demo Garden Snowman Arm > Demo Garden Snowman Servo 1',
    'Demo Singer Hat > Demo Singer Head',
  ]);
  // A DMX model and its followers move together from frame to frame.
  const render = demoMachines(layout);
  const g = new DmxGeometry();
  const frame = new Uint8Array(CHANNEL_COUNT);
  assert.ok(show.motion);
  const moved = (t: number): Float64Array => {
    render(Math.round((t * 1000) / STEP_MS), frame);
    show.fillDmx(frame, g, () => true, t * 1000, () => ({ min: [-60, -140, -60], max: [60, 0, 60] }));
    return show.motion!.matrices.slice();
  };
  const [a, b] = [moved(30), moved(30.5)];
  assert.equal(show.motion.models.length, followers.length);
  show.motion.models.forEach((model, i) => {
    const change = Math.max(...a.slice(i * 16, i * 16 + 16).map((v, k) => Math.abs(v - b[i * 16 + k])));
    assert.ok(change > 0.01, `${show.models[model].name} moves`);
  });
});

test('demo yard: the pictures and meshes in the folder are the ones the layout names, and each is whole', async () => {
  const show = buildShow(layout, { storedOffset: (c) => c });
  const attrs = (k: string): string[] => [...layout.models.map((m) => m.element), ...layout.viewObjects.map((v) => v.element)].flatMap((e) => (e.attrs[k] ? [e.attrs[k]] : []));
  const pictures = [...attrs('Image'), ...attrs('CustomBkgImage'), ...show.dmxImages];
  const made = await pictureFiles();
  assert.deepEqual(made.map(([n]) => n).sort(), [...new Set(pictures)].sort());
  const painted = new Map(PICTURES.map((paint) => paint()).map((p) => [p.file, p]));
  for (const [name, png] of made) {
    const p = painted.get(name)!;
    const bytes = Buffer.from(png);
    assert.equal(bytes.subarray(0, 8).toString('latin1'), '\x89PNG\r\n\x1a\n', name);
    // Chunk by chunk, each with its checksum, to the pixels painted.
    const chunks: [string, Buffer][] = [];
    for (let at = 8; at < bytes.length; ) {
      const n = bytes.readUInt32BE(at);
      const body = bytes.subarray(at + 4, at + 8 + n);
      assert.equal(bytes.readUInt32BE(at + 8 + n), zlib.crc32(body), `${name}: ${body.toString('latin1', 0, 4)}`);
      chunks.push([body.toString('latin1', 0, 4), body.subarray(4)]);
      at += 12 + n;
    }
    assert.deepEqual(chunks.map(([t]) => t), ['IHDR', 'IDAT', 'IEND'], name);
    assert.deepEqual([chunks[0][1].readUInt32BE(0), chunks[0][1].readUInt32BE(4), ...chunks[0][1].subarray(8)], [p.width, p.height, 8, 6, 0, 0, 0], name);
    const raw = zlib.inflateSync(chunks[1][1]);
    const stride = p.width * 4 + 1;
    const rgba = new Uint8Array(p.rgba.length);
    for (let i = 0; i < rgba.length; i++) {
      const x = i % (stride - 1);
      rgba[i] = raw[Math.floor(i / (stride - 1)) * stride + 1 + x] + (x >= 4 ? rgba[i - 4] : 0);
    }
    assert.deepEqual(rgba, p.rgba, name);
  }

  const texts = new Map(files.meshes);
  const objs = [...attrs('ObjFile'), ...show.dmxMeshes].filter((f) => f.startsWith('demo-'));
  assert.deepEqual([...texts.keys()].filter((f) => f.endsWith('.obj')).sort(), [...new Set(objs)].sort());
  for (const [name, text] of texts) {
    if (!name.endsWith('.obj')) continue;
    const obj = parseObj(text);
    assert.deepEqual(obj.warnings, [], name);
    assert.ok(obj.positions.length > 0 && obj.positions.every(Number.isFinite), name);
    const materials = new Set(parseMtl(texts.get(obj.mtllibs[0][0])!).materials.map((m) => m.name));
    for (const g of obj.groups) assert.ok(materials.has(g.material!), `${name}: ${g.material}`);
  }
});

test('demo yard: the lights know every prop, the flood lamps are all the house can take, and each has its aim', () => {
  for (const p of PROPS) if (p.shape.channels === 3 * p.shape.nodes) assert.notEqual(kindOf(p.name), Kind.Other, `${p.name} has a pattern in effects.ts`);
  assert.equal(LAMPS.reduce((s, l) => s + l.aim.length, 0), MAX_FLOODS);
  const settings = JSON.parse(files.settings) as { props: Record<string, { name: string; aim: number[][] }> };
  for (const [id, p] of Object.entries(settings.props)) {
    const m = named(p.name);
    assert.equal(m.xlId, id);
    assert.equal(p.aim.length, m.built.nodes.length, p.name);
  }
  // Drawn as solid heads and not xLights' flat diagrams.
  const styles = layout.models.flatMap((m) => (m.built.dmx?.kind === 'movingHead' ? [m.built.dmx.style] : []));
  assert.deepEqual(styles, [MH_3D, MH_3D, MH_3D, MH_3D]);
});

const frameTime = (f: number): number => ((f + 0.5) * STEP_MS) / 1000;

test('demo heads: eight, lit in every verse and chorus, and none turns more than 12 degrees in a frame, at a section\'s start too', () => {
  assert.equal(HEAD_NAMES.length, 8);
  let before = headPoses(frameTime(0));
  let fastest = 0;
  for (let f = 1; f < FRAMES; f++) {
    const t = frameTime(f);
    const now = headPoses(t);
    now.forEach((h, k) => {
      assert.ok(h.level >= 0 && h.level <= 1.0001 && Math.abs(h.lean) < 90, `${HEAD_NAMES[k]} at ${t} s: ${JSON.stringify(h)}`);
      fastest = Math.max(fastest, Math.abs(h.lean - before[k].lean));
      assert.ok(Math.abs(h.lean - before[k].lean) <= 12, `${HEAD_NAMES[k]} turns ${(h.lean - before[k].lean).toFixed(1)} degrees at ${t.toFixed(3)} s`);
    });
    before = now;
  }
  assert.ok(fastest > 2, 'and they do move');
  for (const s of SPANS) if (s.part !== 'intro' && s.part !== 'ending') assert.ok(headPoses(s.start + 1.2).filter((h) => h.level > 0.1).length >= 4, s.part);
  // The last chord: every head white and at full.
  for (const h of headPoses(beatTime(198) + 0.01)) assert.deepEqual([h.colour, h.level], [[255, 255, 255], 1]);
});

// xLights reads a servo channel of 0 as "stay where you are" (docs/
// compatibility.md): after a seek such a frame would show the frame before it.
test('demo servos: no servo of the singer, the bells or the snowman is ever sent 0', () => {
  const render = demoMachines(layout);
  const frame = new Uint8Array(CHANNEL_COUNT);
  const words = [['Demo Singer', 6], ['Demo Bells', 2], ['Demo Garden Snowman', 1]].flatMap(([name, n]) => Array.from({ length: Number(n) }, (_, k) => [name, named(String(name)).startChannel + 2 * k] as const));
  assert.equal(words.length, 9);
  const seen = new Map<number, Set<number>>(words.map(([, o]) => [o, new Set()]));
  for (let f = 0; f < FRAMES; f++) {
    render(f, frame);
    for (const [name, o] of words) {
      const v = (frame[o] << 8) | frame[o + 1];
      assert.ok(v > 0, `${name} at frame ${f}`);
      seen.get(o)!.add(v);
    }
  }
  // All but the singer's eyes up and down, which stay level.
  assert.deepEqual([...seen.values()].map((s) => s.size > 20), [true, true, true, true, false, true, true, true, true]);
});

test('demo singer: his mouth opens within 75 ms of every syllable, closes by the end of a long one, and stays shut outside the verses and choruses', () => {
  for (const tune of [VERSE_SYLLABLES, CHORUS_SYLLABLES]) {
    assert.deepEqual([...tune].sort((a, b) => a - b), tune);
    assert.ok(tune[0] === 0 && tune[tune.length - 1] < 64, 'within its 16 bars of eighths');
    for (const at of tune) assert.ok(mouth(tune, at + 0.3) > 0.7, `the syllable at eighth ${at}`);
    for (let e = 0; e < 64; e += 0.1) assert.ok(mouth(tune, e) >= 0 && mouth(tune, e) <= 1);
  }
  // The long notes at eighth 4 and at the end close by the next one, or the bar's.
  assert.ok(mouth(VERSE_SYLLABLES, 6.9) < 0.1 && mouth(CHORUS_SYLLABLES, 63.99) < 0.01);
  assert.equal(mouth(VERSE_SYLLABLES, -1), 0);
  // His jaw's servo on the frames: 500 is shut.
  const render = demoMachines(layout);
  const frame = new Uint8Array(CHANNEL_COUNT);
  const o = named('Demo Singer').startChannel;
  const jaw = (t: number): number => {
    render(Math.floor((t * 1000) / STEP_MS), frame);
    return (frame[o] << 8) | frame[o + 1];
  };
  for (const s of SECTIONS) {
    const sung = /Verse|Chorus|chorus/.test(s.label);
    const widest = Math.max(...Array.from({ length: 40 }, (_, k) => jaw(s.start + k * 0.04)));
    if (sung) assert.ok(jaw(s.start + 0.1) > 650, `${s.label}: ${jaw(s.start + 0.1)}`);
    else assert.equal(widest, 500, s.label);
  }
  assert.equal(BEAT_S / 2, 0.25);
});
