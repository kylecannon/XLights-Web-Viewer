// The demo show (src/web/demo): its files load through the viewer's own
// readers with nothing skipped, warned about or missing; the song and the
// lights follow one score; the lights never go dark before the end; and two
// runs make the same files. Math.sin and Math.tanh may differ between JS
// engines, so the song is pinned by its structure, not its bytes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { browserFileAccess, openFseq } from '../src/core/fseq.ts';
import { buildShow, loadShowLayout } from '../src/core/show.ts';
import { mat4MulVec4, mat4Multiply } from '../src/core/math.ts';
import { parseTimingTracks, pickBeatTrack, pickSectionsTrack } from '../src/core/timing.ts';
import { parseXml } from '../src/core/xml.ts';
import { projectionMatrix, viewMatrix } from '../src/web/camera.ts';
import { parseMtl, parseObj } from '../src/web/mesh.ts';
import { DEMO_TITLE, demoFiles, demoFolder, SONG_FILE } from '../src/web/demo/index.ts';
import { catalogueShow, memoryFolder, openSequence, readSettingsText, settingsTarget } from '../src/web/sources/index.ts';
import { FADE_TO_S } from '../src/web/demo/effects.ts';
import { DROP_S, FRAMES, HITS, SECONDS, SECTIONS, STEP_MS } from '../src/web/demo/score.ts';
import { SONG_RATE } from '../src/web/demo/song.ts';
import { cameraFor, CHANNEL_COUNT, NODE_COUNT, PROPS, yardFiles } from '../src/web/demo/yard.ts';

const FSEQ = `${DEMO_TITLE}.fseq`;
const XSQ = `${DEMO_TITLE}.xsq`;

let made: Promise<Map<string, Blob>> | undefined;
function files(): Promise<Map<string, Blob>> {
  made ??= demoFiles({ aspect: 16 / 9, yieldEvery: 0 });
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
});

test('demo layout: loads with nothing skipped, unstored or warned about', async () => {
  const layout = loadShowLayout(await text('xlights_rgbeffects.xml'), await text('xlights_networks.xml'));
  assert.deepEqual(layout.skipped, []);
  const show = buildShow(layout, { storedOffset: (a) => (a < CHANNEL_COUNT ? a : -1) });
  assert.deepEqual(show.warnings, []);
  assert.deepEqual(show.notStored, []);
  assert.deepEqual(show.partlyStored, []);
  assert.equal(show.nodeCount, 2788);
  assert.equal(NODE_COUNT, 2788);
  assert.equal(CHANNEL_COUNT, 8364);
  assert.equal(layout.viewObjects.filter((v) => v.displayAs === 'Mesh').length, 1);
});

test('demo .fseq: v2.0, uncompressed, the song named, 1280 frames of 25 ms', async () => {
  const fseq = await openFseq(browserFileAccess((await files()).get(FSEQ)!));
  assert.equal(fseq.info.version, '2.0');
  assert.equal(fseq.info.compression, 'none');
  assert.equal(fseq.info.mediaFile, SONG_FILE);
  assert.equal(fseq.info.frameCount, 1280);
  assert.equal(fseq.info.stepMs, 25);
  assert.equal(fseq.info.channelCount, CHANNEL_COUNT);
  assert.equal(FRAMES * STEP_MS, SECONDS * 1000);
});

test('demo .xsq: the timeline picks "Sections" (5 labelled) and "Beats" (128 eighth notes)', async () => {
  const tracks = parseTimingTracks(parseXml(await text(XSQ)));
  const sections = pickSectionsTrack(tracks, SECONDS * 1000);
  assert.equal(sections?.name, 'Sections');
  assert.deepEqual(
    sections.layers[0].map((m) => m.label),
    ['Intro', 'Verse', 'Build', 'Drop', 'Outro'],
  );
  const beats = pickBeatTrack(tracks, SECONDS * 1000, sections);
  assert.equal(beats?.name, 'Beats');
  assert.equal(beats.layers[0].length, 128);
  assert.match(await text(XSQ), /<mediaFile>demo-beat\.wav<\/mediaFile>/);
});

test('demo song: mono 44.1 kHz WAV, 32 s, peak under 0.9, sound in every section', async () => {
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

test('demo house: the .obj parses with no warnings and every material is in the .mtl', async () => {
  const obj = parseObj(await text('demo-house.obj'));
  assert.deepEqual(obj.warnings, []);
  assert.deepEqual(obj.mtllibs, [['demo-house.mtl']]);
  const mtl = parseMtl(await text('demo-house.mtl'));
  assert.deepEqual(mtl.warnings, []);
  const names = new Set(mtl.materials.map((m) => m.name));
  const used = new Set(obj.groups.map((g) => g.material));
  assert.deepEqual([...used].sort(), ['door', 'glass', 'roof', 'wall']);
  for (const u of used) assert.ok(names.has(u!), `material ${u}`);
  assert.equal(obj.bounds.max[1], 424, 'the roof peak');
});

// Every frame's channels, read back through the viewer's reader.
async function frames(): Promise<Uint8Array[]> {
  const fseq = await openFseq(browserFileAccess((await files()).get(FSEQ)!));
  const out: Uint8Array[] = [];
  for (let f = 0; f < FRAMES; f++) out.push(await fseq.readFrame(f));
  return out;
}

let read: Promise<Uint8Array[]> | undefined;
const allFrames = (): Promise<Uint8Array[]> => (read ??= frames());

test('demo lights: every frame before 31 s lights at least 20% of the nodes (a channel at 30 or more)', async () => {
  const fr = await allFrames();
  let darkest = 1;
  let at = -1;
  for (let f = 0; f * STEP_MS < 31000; f++) {
    const b = fr[f];
    let lit = 0;
    for (let n = 0; n < NODE_COUNT; n++) if (b[n * 3] >= 30 || b[n * 3 + 1] >= 30 || b[n * 3 + 2] >= 30) lit++;
    if (lit / NODE_COUNT < darkest) {
      darkest = lit / NODE_COUNT;
      at = f;
    }
  }
  assert.ok(darkest >= 0.2, `frame ${at} (${((at * STEP_MS) / 1000).toFixed(3)} s) lights ${(darkest * 100).toFixed(1)}%`);
  assert.ok(FADE_TO_S < SECONDS);
  assert.ok(fr[FRAMES - 1].every((v) => v === 0), 'the last frame is black');
});

test('demo lights: at every kick of the Drop the floods and the arches are brighter than 200 ms later', async () => {
  const layout = loadShowLayout(await text('xlights_rgbeffects.xml'));
  const span = (name: string): [number, number] => {
    const m = layout.models.find((x) => x.name === name)!;
    return [m.startChannel, m.startChannel + m.built.nodes.length * 3];
  };
  const fr = await allFrames();
  const sum = (b: Uint8Array, [a, z]: [number, number]): number => b.subarray(a, z).reduce((s, v) => s + v, 0);
  const kicks = HITS.filter((h) => h.kind === 'kick' && h.t >= DROP_S && h.t < SECTIONS[3].end);
  assert.equal(kicks.length, 16);
  for (const k of kicks) {
    const f = Math.round((k.t * 1000) / STEP_MS);
    for (const name of ['Demo Floods', 'Demo Arches']) {
      const s = span(name);
      assert.ok(sum(fr[f], s) > sum(fr[f + 8], s), `${name} at ${k.t} s`);
    }
  }
});

test('demo camera: every light inside the view from a phone upright to 21:9, above the controls on an upright window', () => {
  assert.equal(cameraFor(0), null);
  assert.equal(cameraFor(Number.NaN), null);
  for (const [w, h] of [
    [1280, 720],
    [1440, 900],
    [1920, 1080],
    [2560, 1080],
    [1100, 1000],
    [800, 800],
    [768, 1024],
    [640, 800],
    [390, 844],
    [360, 740],
  ]) {
    // An upright window's controls take up to its lower half (y -0.1 on a
    // phone): the lights stay above that.
    const bottom = w >= h ? -0.55 : -0.05;
    const layout = loadShowLayout(yardFiles(w / h).rgbeffects);
    assert.equal(layout.cameras.length, 1);
    const cam = layout.cameras[0];
    assert.equal(cam.name, 'Yard');
    const mvp = mat4Multiply(projectionMatrix(w, h), viewMatrix(cam));
    for (const m of layout.models) {
      for (const node of m.built.nodes) {
        for (const c of node.coords) {
          const v = mat4MulVec4(mvp, [c[0], c[1], c[2], 1]);
          const x = v[0] / v[3];
          const y = v[1] / v[3];
          assert.ok(Math.abs(x) <= 0.92 && y >= bottom && y <= 0.9, `${w}x${h}: ${m.name} at ${x.toFixed(2)}, ${y.toFixed(2)}`);
        }
      }
    }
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
  const settings = JSON.parse((await readSettingsText(folder)) ?? '{}') as { props: Record<string, { lamp?: string }> };
  assert.deepEqual(
    Object.values(settings.props).map((p) => p.lamp),
    ['flood'],
  );
  assert.equal(settingsTarget(folder).kind, 'visit');
});

test('demoFolder: a new folder each call, kept by nothing here, with nowhere to save', async () => {
  const a = await demoFolder({ aspect: 16 / 9 });
  const b = await demoFolder({ aspect: 16 / 9 });
  assert.notEqual(a, b);
  assert.equal(a.kind, 'files');
  assert.equal(a.name, DEMO_TITLE);
  assert.equal(a.inMemory, true);
  assert.equal(a.writable, undefined);
});

test('demo: two runs make the same files', async () => {
  const a = await files();
  const b = await demoFiles({ aspect: 16 / 9, yieldEvery: 0 });
  for (const [name, blob] of a) {
    const x = new Uint8Array(await blob.arrayBuffer());
    const y = new Uint8Array(await b.get(name)!.arrayBuffer());
    assert.equal(x.length, y.length, name);
    assert.ok(x.every((v, i) => v === y[i]), `${name} differs`);
  }
});
