// The demo show (src/web/demo): its files load through the viewer's own
// readers with nothing skipped, warned about or missing; about 60,000 lights
// on models the viewer builds, their channels tiled once; the sequence an
// fseq 2.2 of zlib blocks laid out as xLights lays them, inside the memory
// budget; the song and the lights follow one score; the lights never go dark
// before the end; and the generator gives the same frames every time. Made
// here in this thread (workers: 0); the page makes the same blocks in web
// workers (index.ts), which test/demo-workers.test.ts covers. Math.sin and Math.tanh
// may differ between JS engines, so the song is pinned by its structure, not
// its bytes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { browserFileAccess, openFseq } from '../src/core/fseq.ts';
import { BUILDERS } from '../src/core/geometry/index.ts';
import { buildShow, loadShowLayout } from '../src/core/show.ts';
import { fseqBlockLayout, fseqBlockPlan } from '../src/core/show-writer.ts';
import { mat4MulVec4, mat4Multiply } from '../src/core/math.ts';
import { parseTimingTracks, pickBeatTrack, pickSectionsTrack } from '../src/core/timing.ts';
import { parseXml } from '../src/core/xml.ts';
import { projectionMatrix, viewMatrix } from '../src/web/camera.ts';
import { parseMtl, parseObj } from '../src/web/mesh.ts';
import { DEMO_TITLE, demoFiles, demoShow, SONG_FILE } from '../src/web/demo/index.ts';
import { blockRenderer, FSEQ_PLAN } from '../src/web/demo/build.ts';
import { catalogueShow, memoryFolder, openSequence, readSettingsText, settingsTarget } from '../src/web/sources/index.ts';
import { FADE_FROM_S, FADE_TO_S } from '../src/web/demo/effects.ts';
import { DROP_S, FRAMES, HITS, SECONDS, SECTIONS, STEP_MS } from '../src/web/demo/score.ts';
import { SONG_RATE, synthSong } from '../src/web/demo/song.ts';
import { cameraFor, CHANNEL_COUNT, NODE_COUNT, PROPS, yardFiles, yardLayoutText } from '../src/web/demo/yard.ts';

const FSEQ = `${DEMO_TITLE}.fseq`;
const XSQ = `${DEMO_TITLE}.xsq`;
const MB = 1024 * 1024;

const progress: number[] = [];
let made: Promise<Map<string, Blob>> | undefined;
function files(): Promise<Map<string, Blob>> {
  made ??= demoFiles({ aspect: 16 / 9, workers: 0, onProgress: (f) => progress.push(f) });
  return made;
}

async function text(name: string): Promise<string> {
  const b = (await files()).get(name);
  assert.ok(b, `${name} is in the folder`);
  return b.text();
}

async function bytes(name: string): Promise<Uint8Array> {
  const b = (await files()).get(name);
  assert.ok(b, `${name} is in the folder`);
  return new Uint8Array(await b.arrayBuffer());
}

test('demo folder: the files a show folder holds, and nothing else', async () => {
  assert.deepEqual([...(await files()).keys()].sort(), [
    'Demo show.fseq',
    'Demo show.xsq',
    'demo-beat.wav',
    'demo-house.mtl',
    'demo-house.obj',
    'xlights-web-viewer.json',
    'xlights_networks.xml',
    'xlights_rgbeffects.xml',
  ]);
  for (const p of PROPS) assert.match(p.name, /^Demo /, 'every name starts with "Demo"');
  assert.equal(new Set(PROPS.map((p) => p.name)).size, PROPS.length, 'names are unique');
});

test('demo layout: about 60,000 lights, every model built by a builder the viewer has, nothing skipped or warned about', async () => {
  const layout = loadShowLayout(await text('xlights_rgbeffects.xml'), await text('xlights_networks.xml'));
  assert.deepEqual(layout.skipped, []);
  const show = buildShow(layout, { storedOffset: (a) => (a < CHANNEL_COUNT ? a : -1) });
  assert.deepEqual(show.warnings, []);
  assert.deepEqual(show.notStored, []);
  assert.deepEqual(show.partlyStored, []);
  assert.equal(layout.models.length, PROPS.length);
  for (const p of PROPS) {
    const m = layout.models.find((x) => x.name === p.name);
    assert.ok(m, `${p.name} is in the layout`);
    assert.ok(Object.hasOwn(BUILDERS, m.displayAs), `${p.name}: ${m.displayAs} has a builder`);
    assert.equal(m.built.nodes.length, p.shape.nodes, `${p.name} builds the nodes its shape counts`);
    assert.deepEqual(m.built.warnings, [], p.name);
  }
  assert.equal(show.nodeCount, NODE_COUNT);
  assert.ok(NODE_COUNT >= 59000 && NODE_COUNT <= 61000, `${NODE_COUNT} lights`);
  assert.equal(layout.viewObjects.filter((v) => v.displayAs === 'Mesh').length, 1);
});

test('demo layout: every channel belongs to exactly one model, in one run from the first', () => {
  const layout = loadShowLayout(yardLayoutText());
  const spans = layout.models.map((m) => [m.startChannel, m.startChannel + m.built.nodes.length * m.channelsPerNode] as const).sort((a, b) => a[0] - b[0]);
  let at = 0;
  for (const [a, z] of spans) {
    assert.equal(a, at, `a model starts at channel ${a}, where the last ended (${at})`);
    at = z;
  }
  assert.equal(at, NODE_COUNT * 3);
  assert.equal(CHANNEL_COUNT, Math.ceil(at / 4) * 4, 'the frame holds them, rounded up to 4');
});

test('demo .fseq: v2.2, zlib blocks as xLights lays them out, the song named, 2240 frames of 25 ms', async () => {
  const fseq = await openFseq(browserFileAccess((await files()).get(FSEQ)!));
  assert.equal(fseq.info.version, '2.2');
  assert.equal(fseq.info.compression, 'zlib');
  assert.equal(fseq.info.mediaFile, SONG_FILE);
  assert.equal(fseq.info.frameCount, 2240);
  assert.equal(fseq.info.stepMs, 25);
  assert.equal(fseq.info.channelCount, CHANNEL_COUNT);
  assert.equal(FRAMES * STEP_MS, SECONDS * 1000);
  assert.deepEqual(fseq.info.framesPerBlock, FSEQ_PLAN.blocks.map(([, n]) => n));
  assert.equal(fseq.info.framesPerBlock.reduce((s, n) => s + n, 0), FRAMES);
});

test('fseqBlockPlan: the blocks the writer closes, the first at min(10, framesPerBlock), within the table', () => {
  for (const [channels, frames] of [
    [CHANNEL_COUNT, FRAMES],
    [8364, 1280],
    [300, 100],
    [3, 7],
  ]) {
    const { maxBlocks, framesPerBlock } = fseqBlockLayout(channels, frames);
    const plan = fseqBlockPlan(channels, frames);
    assert.equal(plan.maxBlocks, maxBlocks);
    assert.ok(plan.blocks.length <= maxBlocks);
    assert.equal(plan.blocks[0][0], 0);
    assert.equal(plan.blocks[0][1], Math.min(10, framesPerBlock, frames));
    let next = 0;
    for (const [first, n] of plan.blocks) {
      assert.equal(first, next);
      next += n;
    }
    assert.equal(next, frames);
  }
});

test('demo budget: the folder is under 80 MB in memory, and progress runs up to 1', async () => {
  let total = 0;
  for (const b of (await files()).values()) total += b.size;
  assert.ok(total < 80 * MB, `${(total / MB).toFixed(1)} MB`);
  assert.ok(progress.length > 100);
  for (let i = 1; i < progress.length; i++) assert.ok(progress[i] > progress[i - 1], 'progress only rises');
  assert.ok(Math.abs(progress[progress.length - 1] - 1) < 1e-9);
});

test('demoFiles: an aborted signal stops it, with an AbortError', async () => {
  const ac = new AbortController();
  const run = demoFiles({
    aspect: 1,
    workers: 0,
    signal: ac.signal,
    onProgress: (f) => {
      if (f > 0.01) ac.abort();
    },
  });
  await assert.rejects(run, (err: Error) => err.name === 'AbortError');
});

test('demo .xsq: the timeline picks "Sections" (9 labelled) and "Beats" (112 quarter notes)', async () => {
  const tracks = parseTimingTracks(parseXml(await text(XSQ)));
  const sections = pickSectionsTrack(tracks, SECONDS * 1000);
  assert.equal(sections?.name, 'Sections');
  assert.deepEqual(
    sections.layers[0].map((m) => m.label),
    ['Intro', 'Verse', 'Build', 'Drop', 'Break', 'Verse 2', 'Build 2', 'Drop 2', 'Outro'],
  );
  const beats = pickBeatTrack(tracks, SECONDS * 1000, sections);
  assert.equal(beats?.name, 'Beats');
  assert.equal(beats.layers[0].length, 112);
  assert.match(await text(XSQ), /<mediaFile>demo-beat\.wav<\/mediaFile>/);
});

test('demo song: mono 44.1 kHz WAV, 56 s, peak under 0.9, sound in every section', async () => {
  const b = await bytes(SONG_FILE);
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  assert.equal(String.fromCharCode(...b.subarray(0, 4)), 'RIFF');
  assert.equal(dv.getUint16(22, true), 1, 'mono');
  assert.equal(dv.getUint32(24, true), SONG_RATE);
  assert.equal(dv.getUint16(34, true), 16);
  const samples = new Int16Array(b.buffer.slice(b.byteOffset + 44, b.byteOffset + b.byteLength));
  assert.equal(samples.length, SECONDS * SONG_RATE);
  let peak = 0;
  for (const s of samples) peak = Math.max(peak, Math.abs(s) / 32768);
  assert.ok(peak <= 0.9 && peak > 0.8, `peak ${peak}`);
  for (const s of SECTIONS) {
    let sum = 0;
    const a = Math.round(s.start * SONG_RATE);
    const z = Math.round(s.end * SONG_RATE);
    for (let i = a; i < z; i++) sum += (samples[i] / 32768) ** 2;
    const rms = Math.sqrt(sum / (z - a));
    assert.ok(rms > 0.02, `${s.label} RMS ${rms.toFixed(4)}`);
  }
});

test('demo house: the .obj parses with no warnings, every material is in the .mtl, two floors under flat roofs', async () => {
  const obj = parseObj(await text('demo-house.obj'));
  assert.deepEqual(obj.warnings, []);
  assert.deepEqual(obj.mtllibs, [['demo-house.mtl']]);
  const mtl = parseMtl(await text('demo-house.mtl'));
  assert.deepEqual(mtl.warnings, []);
  const names = new Set(mtl.materials.map((m) => m.name));
  const used = new Set(obj.groups.map((g) => g.material));
  assert.deepEqual([...used].sort(), ['batten', 'cladding', 'door', 'fascia', 'frame', 'glass', 'handle', 'paving', 'render', 'roof', 'timber']);
  for (const u of used) assert.ok(names.has(u!), `material ${u}`);
  assert.equal(obj.bounds.max[1], 626, 'the upper roof');
  assert.ok(obj.bounds.max[0] - obj.bounds.min[0] > 1800, 'about 19 m across');
});

// Every frame's channels, read back through the viewer's reader, one at a
// time (the whole sequence is about 400 MB).
async function eachFrame(visit: (f: number, b: Uint8Array) => void): Promise<void> {
  const fseq = await openFseq(browserFileAccess((await files()).get(FSEQ)!));
  for (let f = 0; f < FRAMES; f++) visit(f, await fseq.readFrame(f));
}

test('demo lights: every frame before the fade lights at least 20% of the nodes (a channel at 30 or more), and the last is black', async () => {
  let darkest = 1;
  let at = -1;
  let last: Uint8Array | undefined;
  await eachFrame((f, b) => {
    last = b;
    if (f * STEP_MS >= FADE_FROM_S * 1000) return;
    let lit = 0;
    for (let n = 0; n < NODE_COUNT; n++) if (b[n * 3] >= 30 || b[n * 3 + 1] >= 30 || b[n * 3 + 2] >= 30) lit++;
    if (lit / NODE_COUNT < darkest) {
      darkest = lit / NODE_COUNT;
      at = f;
    }
  });
  assert.ok(darkest >= 0.2, `frame ${at} (${((at * STEP_MS) / 1000).toFixed(3)} s) lights ${(darkest * 100).toFixed(1)}%`);
  assert.ok(FADE_TO_S < SECONDS);
  assert.ok(last!.every((v) => v === 0), 'the last frame is black');
});

test('demo lights: at every kick of the first Drop the floods and the lawn arches are brighter than 200 ms later', async () => {
  const layout = loadShowLayout(await text('xlights_rgbeffects.xml'));
  const span = (name: string): [number, number] => {
    const m = layout.models.find((x) => x.name === name)!;
    return [m.startChannel, m.startChannel + m.built.nodes.length * 3];
  };
  const kicks = HITS.filter((h) => h.kind === 'kick' && h.t >= DROP_S && h.t < SECTIONS[3].end);
  assert.equal(kicks.length, 16);
  const want = new Set(kicks.flatMap((k) => [Math.round((k.t * 1000) / STEP_MS), Math.round((k.t * 1000) / STEP_MS) + 8]));
  const got = new Map<number, Uint8Array>();
  await eachFrame((f, b) => {
    if (want.has(f)) got.set(f, b);
  });
  const sum = (b: Uint8Array, [a, z]: [number, number]): number => b.subarray(a, z).reduce((s, v) => s + v, 0);
  for (const k of kicks) {
    const f = Math.round((k.t * 1000) / STEP_MS);
    for (const name of ['Demo Floods', 'Demo Lawn Arches']) {
      const s = span(name);
      assert.ok(sum(got.get(f)!, s) > sum(got.get(f + 8)!, s), `${name} at ${k.t} s`);
    }
  }
});

test('demo: the same blocks from a fresh renderer, and they are what the .fseq holds', async () => {
  const fseq = await openFseq(browserFileAccess((await files()).get(FSEQ)!));
  const render = blockRenderer();
  for (const k of [0, 1, 200, 450, 700, 900, FSEQ_PLAN.blocks.length - 1]) {
    const raw = render(k);
    const again = blockRenderer()(k);
    assert.deepEqual(again, raw, `block ${k} renders the same twice`);
    const [first, count] = FSEQ_PLAN.blocks[k];
    for (let j = 0; j < count; j++) {
      const frame = await fseq.readFrame(first + j);
      assert.ok(
        frame.every((v, i) => v === raw[j * CHANNEL_COUNT + i]),
        `frame ${first + j} reads back as rendered`,
      );
    }
  }
});

test('demo: the other files are the same from run to run, and so is the song on one engine', async () => {
  const again = yardFiles(16 / 9);
  assert.equal(again.rgbeffects, await text('xlights_rgbeffects.xml'));
  assert.equal(again.obj, await text('demo-house.obj'));
  assert.equal(again.mtl, await text('demo-house.mtl'));
  assert.equal(again.settings, await text('xlights-web-viewer.json'));
  const [a, b] = [await synthSong(), await synthSong()];
  assert.ok(
    a.every((v, i) => v === b[i]),
    'the song',
  );
});

test('demo camera: every light and the house inside the view from a phone upright to 21:9, above the controls on an upright window', () => {
  assert.equal(cameraFor(0), null);
  assert.equal(cameraFor(Number.NaN), null);
  for (const [w, h] of [
    [1280, 720],
    [1400, 900],
    [1440, 900],
    [1920, 1080],
    [2560, 1080],
    [844, 390],
    [1100, 1000],
    [800, 800],
    [768, 1024],
    [640, 800],
    [390, 844],
    [360, 740],
  ]) {
    // An upright window's controls take up to its lower half: the yard
    // stays above that.
    const bottom = w >= h ? -0.55 : -0.05;
    const layout = loadShowLayout(yardFiles(w / h).rgbeffects);
    assert.equal(layout.cameras.length, 1);
    const cam = layout.cameras[0];
    assert.equal(cam.name, 'Yard');
    const mvp = mat4Multiply(projectionMatrix(w, h), viewMatrix(cam));
    let widest = 0;
    for (const m of layout.models) {
      for (const node of m.built.nodes) {
        for (const c of node.coords) {
          const v = mat4MulVec4(mvp, [c[0], c[1], c[2], 1]);
          const x = v[0] / v[3];
          const y = v[1] / v[3];
          widest = Math.max(widest, Math.abs(x));
          assert.ok(Math.abs(x) <= 0.92 && y >= bottom && y <= 0.9, `${w}x${h}: ${m.name} at ${x.toFixed(2)}, ${y.toFixed(2)}`);
        }
      }
    }
    // The nearest camera that fits: the yard fills the width, or the height.
    assert.ok(widest > 0.85 || w < h || w / h > 2, `${w}x${h}: the yard spans ${widest.toFixed(2)} of the width`);
  }
});

test('demo folder: opens through the normal loader with its song, its house and no problems; settings save into it', async () => {
  const folder = memoryFolder(DEMO_TITLE, new Map(await files()));
  const cat = await catalogueShow(folder);
  assert.deepEqual(
    cat.sequences.map((s) => [s.path, s.title, s.song.status]),
    [['Demo show.fseq', 'Demo show', 'found']],
  );
  const o = await openSequence(cat, cat.sequences[0]);
  assert.equal(o.layoutFrom, 'folder');
  assert.equal(o.networksFrom, 'folder');
  assert.equal(o.xsqFrom, 'folder');
  assert.equal(o.song.status, 'found');
  assert.deepEqual(
    o.meshes.map((m) => [m.name, m.path]),
    [['Demo House', 'demo-house.obj']],
  );
  assert.deepEqual(o.problems, []);
  assert.ok(await o.inputs.resolve?.('demo-house.mtl'), 'the .mtl resolves');
  const settings = JSON.parse((await readSettingsText(folder)) ?? '{}') as { props: Record<string, { lamp?: string; aim?: unknown[] }> };
  assert.deepEqual(
    Object.values(settings.props).map((p) => [p.lamp, p.aim?.length]),
    [['flood', 8]],
  );
  assert.equal(settingsTarget(folder).kind, 'visit');
});

test('demoShow: an in-memory folder with nowhere to save', async () => {
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(demoShow({ aspect: 1, workers: 0, signal: ac.signal }), (err: Error) => err.name === 'AbortError');
  const a = memoryFolder(DEMO_TITLE, await files());
  assert.equal(a.kind, 'files');
  assert.equal(a.name, DEMO_TITLE);
  assert.equal(a.inMemory, true);
  assert.equal(a.writable, undefined);
});
