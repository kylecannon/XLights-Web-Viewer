// What stands in the demo's yard (src/web/demo/yard.ts) and what moves in it
// (machines.ts). The yard has one of everything the viewer draws, so a type
// added to the viewer and not to the demo fails here; its pictures and meshes
// are the ones its layout names; from the street nothing stands in front of
// what it should not, the bells swing clear and the singer wears his hat; its
// moving heads never jump, its servos never read "stay", and the singer's
// mouth follows the tune.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MH_3D } from '../src/core/dmx/model.ts';
import { DmxGeometry } from '../src/core/dmx/draw.ts';
import { BUILDERS } from '../src/core/geometry/index.ts';
import type { LayoutModel } from '../src/core/layout.ts';
import { buildShow, loadShowLayout } from '../src/core/show.ts';
import { sceneObjects, VIEW_OBJECT_KINDS } from '../src/core/view-objects.ts';
import { labelQuads } from '../src/core/label-text.ts';
import type { LabelFont } from '../src/core/label-text.ts';
import { mat4MulVec4, mat4Multiply } from '../src/core/math.ts';
import { projectionMatrix, viewMatrix } from '../src/web/camera.ts';
import { pictureFiles } from '../src/web/demo/build.ts';
import { kindOf, Kind } from '../src/web/demo/effects.ts';
import { demoMachines, HEAD_NAMES, headPoses, mouth } from '../src/web/demo/machines.ts';
import { PICTURES } from '../src/web/demo/pictures.ts';
import { BELL_OUTSIDE, BELLS, GANTRY_POST, HAT_BAND, HAT_RINGS, SINGER, SNOWMAN, TOWER_TOP, TOWERS } from '../src/web/demo/places.ts';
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
  assert.deepEqual(show.backgrounds.map((b) => b.name), ['Demo House Candles']);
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
    'Demo Singer Hat Band > Demo Singer Head',
    'Demo Singer Hat Bobble > Demo Singer Hat Mesh 1', // which follows the singer in its turn
    'Demo Singer Hat Cone > Demo Singer Head',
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
  // The heads are xLights' meshes, but for one drawn from boxes, which reads as
  // a heap of rocks and stands behind the sign with only its beam in sight.
  const boxes = layout.models.flatMap((m) => (m.built.dmx?.kind === 'movingHead' ? [[m.name, m.built.dmx.style]] : []));
  assert.deepEqual(boxes, [['Demo Roof Sign Head', MH_3D]]);
  assert.equal(layout.models.filter((m) => m.built.dmx?.kind === 'movingHeadAdv').length, 8);
});

// ------------------------------------------------------------------ what stands where

// A point as the Yard camera has it in a window: across and up in pixels from
// its top left.
type Seen = readonly [number, number];
function fromTheStreet(w: number, h: number): (p: ArrayLike<number>) => Seen {
  const cam = loadShowLayout(yardFiles(w / h).rgbeffects).cameras.find((c) => c.name === 'Yard');
  assert.ok(cam);
  const mvp = mat4Multiply(projectionMatrix(w, h), viewMatrix(cam));
  return (p) => {
    const v = mat4MulVec4(mvp, [p[0], p[1], p[2], 1]);
    return [((v[0] / v[3] + 1) / 2) * w, ((1 - v[1] / v[3]) / 2) * h];
  };
}
const nodesOf = (name: string): ArrayLike<number>[] => named(name).built.nodes.flatMap((n) => n.coords);
const boxOf = (pts: readonly Seen[]): { x0: number; x1: number; y0: number; y1: number } => ({
  x0: Math.min(...pts.map((p) => p[0])),
  x1: Math.max(...pts.map((p) => p[0])),
  y0: Math.min(...pts.map((p) => p[1])),
  y1: Math.max(...pts.map((p) => p[1])),
});
const WINDOWS = [[1920, 1080], [1280, 720], [844, 390], [820, 1180], [390, 844]] as const;

test('demo yard, from the street: no star or pole of the drive stands in front of the snowman, nor a lollipop beside him', () => {
  const s = SNOWMAN;
  const near = layout.models.filter((m) => /^Demo (Drive (Star|Pole)|Garden (Lollipop|Stick))/.test(m.name));
  assert.equal(near.length, 14 * 2 + 3 * 2);
  for (const [w, h] of WINDOWS) {
    const seen = fromTheStreet(w, h);
    // His three balls and his hat; his arms may cross what is behind them.
    const him = boxOf([-0.21, 0.21].flatMap((x) => [-0.5, 0.48].map((y) => seen([s.x + x * s.size, s.y + y * s.size, s.z]))));
    for (const m of near) {
      const it = boxOf(m.built.nodes.flatMap((n) => n.coords.map(seen)));
      assert.ok(it.x1 < him.x0 || it.x0 > him.x1 || it.y1 < him.y0 || it.y0 > him.y1, `${w}x${h}: ${m.name} at ${it.x0.toFixed(0)}..${it.x1.toFixed(0)}, him at ${him.x0.toFixed(0)}..${him.x1.toFixed(0)}`);
    }
  }
});

test('demo yard, from the street: the heads by the tree stand clear of the tree and over the bells\' beam', () => {
  for (const [w, h] of WINDOWS) {
    const seen = fromTheStreet(w, h);
    const tree = nodesOf('Demo Tree').map(seen);
    const gantry = boxOf(nodesOf('Demo Bells Gantry').map(seen));
    for (const [x, z] of TOWERS) {
      // A head on its base is about 64 wide and 90 high.
      const head = boxOf([-32, 32].flatMap((dx) => [0, 90].map((y) => seen([x + dx, TOWER_TOP + y, z]))));
      const beside = tree.filter(([, y]) => y >= head.y0 && y <= head.y1);
      assert.ok(beside.length > 0);
      for (const [tx] of beside) assert.ok(tx < head.x0 || tx > head.x1, `${w}x${h}: the head at ${x} and the tree`);
      assert.ok(head.y1 < gantry.y0 || head.x1 < gantry.x0 || head.x0 > gantry.x1, `${w}x${h}: the head at ${x} and the gantry`);
    }
  }
});

test('demo bells: on every frame they swing inside the posts and never into each other', () => {
  const render = demoMachines(layout);
  const frame = new Uint8Array(CHANNEL_COUNT);
  const o = named('Demo Bells').startChannel;
  const LIGHT = 5; // how far the lights stand off a bell, with the light's own size
  let widest = 0;
  for (let f = 0; f < FRAMES; f++) {
    render(f, frame);
    const [left, right] = [-1, 1].map((side, k) => {
      // A servo turns from 0 to the whole swing, the mesh starting half of it
      // the other way (yard.ts swinging).
      const v = (frame[o + 2 * k] << 8) | frame[o + 2 * k + 1];
      const a = ((BELLS.swing / 2 - ((v - 1) / 65534) * BELLS.swing) * Math.PI) / 180;
      return BELL_OUTSIDE.flatMap(([r, depth]) =>
        [-1, 1].map((s) => {
          const x = s * (r + LIGHT);
          return [side * BELLS.dx + x * Math.cos(a) + depth * Math.sin(a), BELLS.hang + x * Math.sin(a) - depth * Math.cos(a)] as const;
        }),
      );
    });
    for (const [x, y] of [...left, ...right]) {
      const post = BELLS.foot - ((BELLS.foot - BELLS.head) * y) / (BELLS.beam + 6) - GANTRY_POST;
      widest = Math.max(widest, Math.abs(x) / post);
      assert.ok(Math.abs(x) < post, `frame ${f}: a bell at ${x.toFixed(0)}, ${y.toFixed(0)} and the post at ${post.toFixed(0)}`);
    }
    const gap = Math.min(...right.map((p) => p[0])) - Math.max(...left.map((p) => p[0]));
    assert.ok(gap > 0, `frame ${f}: ${gap.toFixed(1)} between them`);
  }
  assert.ok(widest > 0.8, 'and they do swing wide');
});

test('demo singer: his hat is on his head: all of his crown is inside it, and its lights lie on it', () => {
  const head = parseObj(fs.readFileSync(path.join(import.meta.dirname, '..', 'src', 'web', 'meshobjects', 'Skull', 'SkullHead.obj'), 'utf8'));
  const { min, max } = head.bounds;
  // Where xLights puts it (src/core/dmx/skull-draw.ts): 1 wide, times 0.7 of
  // his size, 0.7 of that down.
  const scale = (0.7 * SINGER.size) / (max[0] - min[0]);
  // The hat's width and depth at a height, up to where it begins to fold.
  const hatAt = (y: number): { x: number; z: number; wide: number; deep: number } => {
    const k = HAT_RINGS.findIndex((r) => r.at[1] >= y);
    const [a, b] = [HAT_RINGS[k - 1], HAT_RINGS[k]];
    const t = (y - a.at[1]) / (b.at[1] - a.at[1]);
    const mix = (p: number, q: number): number => p + (q - p) * t;
    return { x: mix(a.at[0], b.at[0]), z: mix(a.at[2], b.at[2]), wide: mix(a.wide, b.wide), deep: mix(a.deep, b.deep) };
  };
  let above = 0;
  for (let i = 0; i < head.positions.length; i += 3) {
    const y = head.positions[i + 1] * scale - 0.49 * SINGER.size;
    if (y < HAT_BAND.y) continue;
    above++;
    const h = hatAt(y);
    const out = Math.hypot((head.positions[i] * scale - h.x) / h.wide, (head.positions[i + 2] * scale - h.z) / h.deep);
    assert.ok(out < 0.97, `his head at ${y.toFixed(0)} up reaches ${out.toFixed(2)} of the way out`);
  }
  assert.ok(above > 1000, `${above} points of his crown`);
  // Each light within a few units of the cloth, none 90 in front as they were.
  const hat = parseObj(new Map(files.meshes).get('demo-hat.obj')!).positions;
  for (const name of ['Demo Singer Hat Cone', 'Demo Singer Hat Band']) {
    for (const p of nodesOf(name)) {
      const [x, y, z] = [p[0] - SINGER.x, p[1] - SINGER.y, p[2] - SINGER.z];
      let nearest = Infinity;
      for (let i = 0; i < hat.length; i += 3) nearest = Math.min(nearest, Math.hypot(hat[i] - x, hat[i + 1] - y, hat[i + 2] - z));
      assert.ok(nearest < 20, `${name}: a light ${nearest.toFixed(0)} from the hat`);
    }
  }
});

test('demo sign: its words end before the holly', () => {
  const metrics = path.join(import.meta.dirname, '..', 'src', 'web', 'label-fonts', 'label-font-metrics.json');
  const font = (JSON.parse(fs.readFileSync(metrics, 'utf8')) as { fonts: LabelFont[] }).fonts.find((f) => f.size === 40)!;
  const text = named('Demo Roof Sign Text').element.attrs;
  const board = named('Demo Roof Sign Board').element.attrs;
  const quads = labelQuads(font, text.LabelText);
  const xs = Array.from({ length: quads.length / 4 }, (_, k) => quads[k * 4] * Number(text.ScaleX) + Number(text.WorldPosX));
  // The board between its two sprigs, from the picture: the green and red that
  // is not the board's, below its snow.
  const p = PICTURES.map((paint) => paint()).find((x) => x.file === 'demo-sign.png')!;
  const holly: number[] = [];
  for (let y = 70; y < 150; y++) for (let x = 0; x < p.width; x++) if (p.rgba[(y * p.width + x) * 4 + 1] > 90 && p.rgba[(y * p.width + x) * 4] < 100) holly.push((x + 0.5) / p.width - 0.5);
  const inner = Math.min(...holly.map(Math.abs)) * Number(board.ScaleX);
  assert.ok(holly.some((x) => x < 0) && holly.some((x) => x > 0));
  const reach = Math.max(...xs.map((x) => Math.abs(x - Number(board.WorldPosX))));
  assert.ok(reach < inner - 4, `the words reach ${reach.toFixed(0)} from the middle, the holly comes to ${inner.toFixed(0)}`);
});

const frameTime = (f: number): number => ((f + 0.5) * STEP_MS) / 1000;

test('demo heads: nine, lit in every verse and chorus, and none turns more than 12 degrees in a frame, at a section\'s start too', () => {
  assert.equal(HEAD_NAMES.length, 9);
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
  // The last chord: every head white and at the most white is run at.
  for (const h of headPoses(beatTime(198) + 0.01)) assert.deepEqual([h.colour, h.level], [[255, 255, 255], 1]);
  // On the channels: a white beam never past half, a coloured one never past 80%.
  const render = demoMachines(layout);
  const frame = new Uint8Array(CHANNEL_COUNT);
  for (let f = 0; f < FRAMES; f++) {
    render(f, frame);
    for (const name of HEAD_NAMES) {
      const o = named(name).startChannel;
      const white = frame[o + 6] === 255 && frame[o + 7] === 255 && frame[o + 8] === 255;
      assert.ok(frame[o + 4] <= (white ? 128 : 204), `${name} at frame ${f}: ${frame[o + 4]}`);
    }
  }
});

// xLights reads a servo channel of 0 as "stay where you are" (docs/
// compatibility.md): after a seek such a frame would show the frame before it.
test('demo servos: no servo of the singer, his hat, the bells or the snowman is ever sent 0', () => {
  const render = demoMachines(layout);
  const frame = new Uint8Array(CHANNEL_COUNT);
  const words = [['Demo Singer', 6], ['Demo Singer Hat', 1], ['Demo Bells', 2], ['Demo Garden Snowman', 1]].flatMap(([name, n]) => Array.from({ length: Number(n) }, (_, k) => [name, named(String(name)).startChannel + 2 * k] as const));
  assert.equal(words.length, 10);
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
  assert.deepEqual([...seen.values()].map((s) => s.size > 20), [true, true, true, true, false, true, true, true, true, true]);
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
