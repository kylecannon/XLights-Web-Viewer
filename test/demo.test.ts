// The demo show (src/web/demo): its files load through the viewer's own
// readers with nothing skipped, warned about or missing; about 56,000 lights
// on models the viewer builds, their channels tiled once; the sequence an
// fseq 2.2 of zlib blocks laid out as xLights lays them, inside the memory
// budget; the song the shipped MP3, credited; the timing map's sections cover
// the song and its beats are where the lights change; the lights never go
// dark, and stop on a picture; and the generator gives the same frames every
// time.
// What stands in the yard, and what moves in it, is test/demo-yard.test.ts.
// Made here in this thread (makeHere), reading the song from disk; the page
// makes the same blocks in web workers and fetches the song (index.ts), which
// test/demo-workers.test.ts covers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { browserFileAccess, openFseq } from '../src/core/fseq.ts';
import { BUILDERS } from '../src/core/geometry/index.ts';
import { buildShow, loadShowLayout, showControllers } from '../src/core/show.ts';
import { planOutputs } from '../src/core/ddp.ts';
import { fseqBlockLayout, fseqBlockPlan } from '../src/core/show-writer.ts';
import { mat4MulVec4, mat4Multiply } from '../src/core/math.ts';
import { parseTimingTracks, pickBeatTrack, pickSectionsTrack } from '../src/core/timing.ts';
import { parseXml } from '../src/core/xml.ts';
import { projectionMatrix, viewMatrix } from '../src/web/camera.ts';
import { parseMtl, parseObj } from '../src/web/mesh.ts';
import { DEMO_TITLE, demoFiles, demoProgress, demoShow, SONG_CREDIT, SONG_FILE, SONG_URL } from '../src/web/demo/index.ts';
import { blockRenderer, makeHere, pictureFiles } from '../src/web/demo/build.ts';
import { CHANNEL_COUNT, FSEQ_PLAN, YARD_ASSETS } from '../src/web/demo/plan.ts';
import { catalogueShow, memoryFolder, openSequence, readSettingsText, settingsTarget } from '../src/web/sources/index.ts';
import { CLOSE_FROM_S, CLOSE_TO_S } from '../src/web/demo/effects.ts';
import { BEAT_S, BEATS, beatTime, creditText, FIRST_BEAT_S, FRAMES, LAST_CHORD_BEAT, LAST_CHORD_S, markMs, SECTIONS, SONG_BYTES, SONG_SECONDS, STEP_MS } from '../src/web/demo/song.ts';
import { CAMERA_NAMES, camerasFor } from '../src/web/demo/cameras.ts';
import { HEAD_NAMES } from '../src/web/demo/machines.ts';
import { corners, HOUSE_BOXES, STREET } from '../src/web/demo/places.ts';
import { LIGHT_COUNT, PROPS, yardExtents, yardFiles, yardLayoutText } from '../src/web/demo/yard.ts';
import type { Layout, LayoutModel } from '../src/core/layout.ts';
import { dmxMeshFiles } from '../src/core/dmx/model.ts';
import { CONTROLLER_MESH, meshPlaces } from '../src/core/dmx/mesh-files.ts';
import { CONTROLLER_LABEL_FONT, controllerLabelWanted, controllerMeshWanted } from '../src/core/view-objects.ts';
import { planDmxMeshes } from '../src/web/builtin-meshes.ts';
import { builtinsAmong } from '../src/web/dmx-meshes.ts';
import { labelSizes } from '../src/web/image-label.ts';
import { DEMO_SONG, SONG_NOTICE } from '../tools/check-dist.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const FSEQ = `${DEMO_TITLE}.fseq`;
const XSQ = `${DEMO_TITLE}.xsq`;
const MB = 1024 * 1024;

// The song as the page would fetch it: the file beside index.ts.
async function readSong(url: URL): Promise<Blob> {
  return new Blob([await fs.promises.readFile(url)], { type: 'audio/mpeg' });
}

const progress: number[] = [];
let made: Promise<Map<string, Blob>> | undefined;
function files(): Promise<Map<string, Blob>> {
  made ??= demoFiles({ aspect: 16 / 9, make: makeHere, readSong, onProgress: (p) => progress.push(demoProgress(p).fraction) });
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
    'Jingle Bells.mp3',
    'demo-arm.png',
    'demo-bell.obj',
    'demo-bobble.obj',
    'demo-candles.png',
    'demo-deer.png',
    'demo-gantry.obj',
    'demo-hat.obj',
    'demo-house.mtl',
    'demo-house.obj',
    'demo-props.mtl',
    'demo-props.obj',
    'demo-room.png',
    'demo-santa.png',
    'demo-sign.png',
    'demo-snow.png',
    'demo-snowman.png',
    'xlights-web-viewer.json',
    'xlights_networks.xml',
    'xlights_rgbeffects.xml',
  ]);
  for (const p of PROPS) assert.match(p.name, /^Demo /, 'every name starts with "Demo"');
  assert.equal(new Set(PROPS.map((p) => p.name)).size, PROPS.length, 'names are unique');
});

// A model's channels, [first, end).
const span = (m: LayoutModel): readonly [number, number] => [m.startChannel, m.startChannel + m.built.nodes.length * m.channelsPerNode];
const named = (layout: Layout, name: string): LayoutModel => {
  const m = layout.models.find((x) => x.name === name);
  assert.ok(m, `${name} is in the layout`);
  return m;
};
// The first channel of every light of red, green and blue: what is not one is
// a picture, a footlight or a DMX model's, a channel a node.
const lightChannels = (layout: Layout): number[] => layout.models.filter((m) => m.channelsPerNode === 3).flatMap((m) => m.built.nodes.map((_, k) => m.startChannel + k * 3));

test('demo layout: about 56,000 lights, every model built by a builder the viewer has, nothing skipped or warned about', async () => {
  const layout = loadShowLayout(await text('xlights_rgbeffects.xml'), await text('xlights_networks.xml'));
  assert.deepEqual(layout.skipped, []);
  const show = buildShow(layout, { storedOffset: (a) => (a < CHANNEL_COUNT ? a : -1) });
  assert.deepEqual(show.warnings, []);
  assert.deepEqual(show.notStored, []);
  assert.deepEqual(show.partlyStored, []);
  assert.equal(layout.models.length, PROPS.length);
  for (const p of PROPS) {
    const m = named(layout, p.name);
    assert.ok(Object.hasOwn(BUILDERS, m.displayAs), `${p.name}: ${m.displayAs} has a builder`);
    assert.equal(m.built.nodes.length, p.shape.nodes, `${p.name} builds the nodes its shape counts`);
    assert.deepEqual(m.built.warnings, [], p.name);
  }
  assert.equal(lightChannels(layout).length, LIGHT_COUNT);
  assert.ok(LIGHT_COUNT >= 55000 && LIGHT_COUNT <= 61000, `${LIGHT_COUNT} lights`);
  assert.equal(layout.viewObjects.filter((v) => v.displayAs === 'Mesh').length, 2);
});

// index.ts asks for these beside the song, so on a slow connection none waits
// for it: one missing here is seconds added to the first frame, and one too
// many a download for nothing.
test('demo assets: YARD_ASSETS is what the yard\'s first frame asks the site for, no more and no less', async () => {
  const { layout, ...show } = buildShow(loadShowLayout(await text('xlights_rgbeffects.xml'), await text('xlights_networks.xml')), { storedOffset: () => 0 });
  const drawn = layout.models.filter((m) => show.dmxModels.includes(m.name));
  const named = drawn.map((m) => dmxMeshFiles(m.built.dmx!));
  const plan = planDmxMeshes(named, await builtinsAmong(named.flat(), async (p) => (await files()).get(p)));
  const meshes = [...plan.now.flatMap((f) => meshPlaces(f).flatMap((place) => ('builtin' in place ? [place.builtin] : []))), ...(controllerMeshWanted(layout) ? [CONTROLLER_MESH] : [])];
  assert.deepEqual([...YARD_ASSETS.meshes].sort(), [...new Set(meshes)].sort());
  const sizes = [...labelSizes(show), ...(controllerLabelWanted(layout) ? [CONTROLLER_LABEL_FONT] : [])];
  assert.deepEqual([...YARD_ASSETS.labelSizes].sort(), [...new Set(sizes)].sort());
});

// The models have plain start channels and no port, so ReworkStartChannel
// gives the controller nothing to hold; it must keep the size the file gives.
test('demo controller: with the show open it still holds every channel, so Send to lights plans them all', () => {
  const yard = yardFiles(16 / 9);
  const controllers = showControllers(yard.rgbeffects, yard.networks);
  assert.deepEqual(
    planOutputs(controllers).targets.map((t) => [t.controller, t.start1, t.channels]),
    [['Demo Controller', 1, CHANNEL_COUNT]],
  );
  assert.deepEqual(loadShowLayout(yard.rgbeffects, yard.networks).notes, []);
});

test('demo layout: every channel belongs to exactly one model, in one run from the first', () => {
  const layout = loadShowLayout(yardLayoutText());
  const spans = layout.models.map(span).sort((a, b) => a[0] - b[0]);
  let at = 0;
  for (const [a, z] of spans) {
    assert.equal(a, at, `a model starts at channel ${a}, where the last ended (${at})`);
    at = z;
  }
  assert.equal(at, PROPS.reduce((s, p) => s + p.shape.channels, 0));
  assert.equal(CHANNEL_COUNT, Math.ceil(at / 4) * 4, 'the frame holds them, rounded up to 4');
});

test('demo .fseq: v2.2, zlib blocks as xLights lays them out, the song named, 4080 frames of 25 ms (the song\'s 102 s)', async () => {
  const fseq = await openFseq(browserFileAccess((await files()).get(FSEQ)!));
  assert.equal(fseq.info.version, '2.2');
  assert.equal(fseq.info.compression, 'zlib');
  assert.equal(fseq.info.mediaFile, SONG_FILE);
  assert.equal(fseq.info.frameCount, 4080);
  assert.equal(fseq.info.stepMs, 25);
  assert.equal(fseq.info.channelCount, CHANNEL_COUNT);
  assert.equal(FRAMES * STEP_MS, SONG_SECONDS * 1000);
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

test('demo budget: the folder is under 80 MB in memory (the fseq under 60 MB, the song about 2 MB), and progress runs up to 1', async () => {
  let total = 0;
  for (const b of (await files()).values()) total += b.size;
  const fseq = (await files()).get(FSEQ)!.size;
  assert.ok(total < 80 * MB, `${(total / MB).toFixed(1)} MB`);
  assert.ok(fseq < 60 * MB, `the fseq: ${(fseq / MB).toFixed(1)} MB`);
  assert.equal((await files()).get(SONG_FILE)!.size, SONG_BYTES);
  assert.ok(progress.length > 100);
  for (let i = 1; i < progress.length; i++) assert.ok(progress[i] > progress[i - 1], 'progress only rises');
  assert.ok(Math.abs(progress[progress.length - 1] - 1) < 1e-9);
});

test('demoFiles: an aborted signal stops it, with an AbortError', async () => {
  const ac = new AbortController();
  const run = demoFiles({
    aspect: 1,
    make: makeHere,
    readSong,
    signal: ac.signal,
    onProgress: (p) => {
      if (p.blocks > 2) ac.abort();
    },
  });
  await assert.rejects(run, (err: Error) => err.name === 'AbortError');
});

test('demoFiles: a song that does not load fails the show with its reason, and the build stops', async () => {
  let blocksAfter = 0;
  let failed = false;
  const run = demoFiles({
    aspect: 1,
    make: makeHere,
    readSong: () => Promise.reject(new Error('its song did not load (HTTP 404)')).finally(() => (failed = true)),
    onProgress: () => {
      if (failed) blocksAfter++;
    },
  });
  await assert.rejects(run, /its song did not load \(HTTP 404\)/);
  assert.ok(blocksAfter <= 1, `${blocksAfter} blocks made after the song failed`);
});

test('demo song: the shipped MP3 (160 kbps, 44.1 kHz, stereo, with its credit in its tags) is the folder\'s song, as the page fetches it', async () => {
  assert.equal(path.relative(ROOT, new URL(SONG_URL).pathname), DEMO_SONG);
  const file = fs.readFileSync(path.join(ROOT, DEMO_SONG));
  assert.equal(file.length, SONG_BYTES);
  assert.deepEqual(Buffer.from(await bytes(SONG_FILE)), file);
  assert.equal(file.subarray(0, 3).toString('latin1'), 'ID3');
  // The first MPEG frame after the ID3v2 tag: MPEG-1 layer III, 160 kbps,
  // 44.1 kHz, joint stereo.
  const tag = 10 + ((file[6] << 21) | (file[7] << 14) | (file[8] << 7) | file[9]);
  const h = file.readUInt32BE(tag);
  assert.equal(h >>> 21, 0x7ff, 'frame sync');
  assert.equal((h >>> 19) & 3, 3, 'MPEG-1');
  assert.equal((h >>> 17) & 3, 1, 'layer III');
  assert.equal((h >>> 12) & 15, 10, '160 kbps');
  assert.equal((h >>> 10) & 3, 0, '44.1 kHz');
  assert.equal((h >>> 6) & 3, 1, 'joint stereo');
  // The tags' text is UTF-16: its ASCII, less the zero bytes.
  const tags = file.subarray(0, tag).toString('latin1').replaceAll('\0', '');
  for (const s of ['Jingle Bells', 'Kevin MacLeod', 'CC BY 4.0']) assert.ok(tags.includes(s), s);
});

test('demo credit: the exact text CC BY 4.0 asks for, with "Re-encoded.", in the licences file and the README', () => {
  assert.equal(
    creditText(),
    '"Jingle Bells" Kevin MacLeod (incompetech.com). Licensed under Creative Commons: By Attribution 4.0 License, https://creativecommons.org/licenses/by/4.0/. Source: https://incompetech.com/music/royalty-free/index.html?isrc=USUAN1100187 Re-encoded.',
  );
  assert.deepEqual(
    SONG_CREDIT.filter((p) => typeof p !== 'string'),
    [{ href: 'https://creativecommons.org/licenses/by/4.0/' }, { href: 'https://incompetech.com/music/royalty-free/index.html?isrc=USUAN1100187' }],
  );
  for (const f of [SONG_NOTICE, 'README.md']) assert.ok(fs.readFileSync(path.join(ROOT, f), 'utf8').includes(creditText()), `${f} has the credit`);
});

test('demo timing map: 120 bpm from 10 ms, sections back to back from 0 to the song\'s end, each after the intro on a bar', () => {
  assert.equal(BEAT_S, 0.5);
  assert.equal(beatTime(0), FIRST_BEAT_S);
  // The last chord: beat 198 (99.01 s), the loudest attack in the last bars
  // of the decoded song (song.ts), in the final chorus's last bar.
  assert.equal(LAST_CHORD_BEAT, 198);
  assert.equal(LAST_CHORD_S, beatTime(LAST_CHORD_BEAT));
  assert.ok(Math.abs(LAST_CHORD_S - 99.01) < 1e-9);
  const finale = SECTIONS.find((s) => s.label === 'Final chorus')!;
  assert.ok(LAST_CHORD_S > finale.end - 2 && LAST_CHORD_S < finale.end, 'in the final chorus\'s last bar');
  assert.deepEqual(
    SECTIONS.map((s) => s.label),
    ['Intro', 'Verse', 'Chorus', 'Verse 2', 'Chorus 2', 'Verse 3', 'Final chorus', 'Ending'],
  );
  assert.equal(SECTIONS[0].start, 0);
  assert.equal(SECTIONS[SECTIONS.length - 1].end, SONG_SECONDS);
  for (let i = 1; i < SECTIONS.length; i++) {
    const s = SECTIONS[i];
    assert.equal(s.start, SECTIONS[i - 1].end, `${s.label} starts where the last ended`);
    const beat = (s.start - FIRST_BEAT_S) / BEAT_S;
    assert.ok(Math.abs(beat - Math.round(beat)) < 1e-9 && Math.round(beat) % 4 === 0, `${s.label} starts on a bar (beat ${beat})`);
  }
  // A verse and a chorus are 8 bars each.
  for (const s of SECTIONS.filter((x) => /Verse|Chorus/.test(x.label))) assert.ok(Math.abs(s.end - s.start - 16) < 1e-9, s.label);
});

test('demo .xsq: the timeline picks "Sections" (the timing map\'s 8) and "Beats" (its 200 beats)', async () => {
  const tracks = parseTimingTracks(parseXml(await text(XSQ)));
  const sections = pickSectionsTrack(tracks, SONG_SECONDS * 1000);
  assert.equal(sections?.name, 'Sections');
  assert.deepEqual(
    sections.layers[0].map((m) => [m.label, m.startMs]),
    SECTIONS.map((s) => [s.label, markMs(s.start)]),
  );
  // On the frames the beats land on: the one from 0 ms holds the first, at 10 ms.
  const beats = pickBeatTrack(tracks, SONG_SECONDS * 1000, sections);
  assert.equal(beats?.name, 'Beats');
  assert.equal(beats.layers[0].length, BEATS);
  assert.deepEqual(
    beats.layers[0].map((m) => m.startMs),
    Array.from({ length: BEATS }, (_, k) => beatFrame(beatTime(k)) * STEP_MS),
  );
  assert.deepEqual(
    beats.layers[0].slice(0, 3).map((m) => m.startMs),
    [0, 500, 1000],
  );
  assert.match(await text(XSQ), /<mediaFile>Jingle Bells\.mp3<\/mediaFile>/);
});

test('demo house: the .obj parses with no warnings, every material is in the .mtl, two floors under flat roofs', async () => {
  const obj = parseObj(await text('demo-house.obj'));
  assert.deepEqual(obj.warnings, []);
  assert.deepEqual(obj.mtllibs, [['demo-house.mtl']]);
  const mtl = parseMtl(await text('demo-house.mtl'));
  assert.deepEqual(mtl.warnings, []);
  const names = new Set(mtl.materials.map((m) => m.name));
  const used = new Set(obj.groups.map((g) => g.material));
  assert.deepEqual([...used].sort(), ['asphalt', 'batten', 'cladding', 'door', 'fascia', 'frame', 'glass', 'handle', 'marking', 'paving', 'render', 'roof', 'timber']);
  for (const u of used) assert.ok(names.has(u!), `material ${u}`);
  assert.equal(obj.bounds.max[1], 626, 'the upper roof');
  // The house about 19 m across, the street past it on both sides.
  assert.ok(obj.bounds.min[0] < -2000 && obj.bounds.max[0] > 2000 && obj.bounds.max[2] === STREET[3]);
});

// One pass over every frame, read back through the viewer's reader one at a
// time (the whole sequence is about 680 MB): over the lights' channels, the
// share of them lit, the sum, and the share that jump by more than 64 from the
// frame before; and the sums over the floods and the lawn arches.
interface Scan {
  lit: Float64Array;
  total: Float64Array;
  floods: Float64Array;
  arches: Float64Array;
  jumps: Float64Array;
  last: Uint8Array;
}
let scanned: Promise<Scan> | undefined;
function scan(): Promise<Scan> {
  scanned ??= (async () => {
    const layout = loadShowLayout(await text('xlights_rgbeffects.xml'));
    const lights = Int32Array.from(lightChannels(layout));
    const [fa, fz] = span(named(layout, 'Demo Lawn Floods'));
    const [aa, az] = span(named(layout, 'Demo Lawn Arches'));
    const fseq = await openFseq(browserFileAccess((await files()).get(FSEQ)!));
    const s: Scan = {
      lit: new Float64Array(FRAMES),
      total: new Float64Array(FRAMES),
      floods: new Float64Array(FRAMES),
      arches: new Float64Array(FRAMES),
      jumps: new Float64Array(FRAMES),
      last: new Uint8Array(),
    };
    const prev = new Uint8Array(CHANNEL_COUNT);
    for (let f = 0; f < FRAMES; f++) {
      const b = await fseq.readFrame(f);
      let jumps = 0;
      let lit = 0;
      let total = 0;
      for (const o of lights) {
        let on = false;
        for (let c = o; c < o + 3; c++) {
          if (Math.abs(b[c] - prev[c]) > 64) jumps++;
          if (b[c] >= 30) on = true;
          total += b[c];
        }
        if (on) lit++;
      }
      prev.set(b);
      s.jumps[f] = f === 0 ? 0 : jumps / (3 * lights.length);
      s.lit[f] = lit / lights.length;
      s.total[f] = total;
      for (let c = fa; c < fz; c++) s.floods[f] += b[c];
      for (let c = aa; c < az; c++) s.arches[f] += b[c];
      if (f === FRAMES - 1) s.last = b.slice();
    }
    return s;
  })();
  return scanned;
}

// The frame a beat lands on: the first whose middle is at or after it, which
// starts at most 12.5 ms before it.
const beatFrame = (t: number): number => Math.max(0, Math.ceil((t * 1000) / STEP_MS - 0.5));

test('demo lights: every frame lights at least 20% of the lights (a channel at 30 or more), and the last, which stays on screen, is a quiet picture with the heads out', { timeout: 120000 }, async () => {
  const s = await scan();
  let darkest = 1;
  let at = -1;
  for (let f = 0; f < FRAMES; f++) {
    if (s.lit[f] < darkest) {
      darkest = s.lit[f];
      at = f;
    }
  }
  assert.ok(darkest >= 0.2, `frame ${at} (${((at * STEP_MS) / 1000).toFixed(3)} s) lights ${(darkest * 100).toFixed(1)}%`);
  // Settled for the last half second, and dimmer than any frame before the
  // song ends.
  assert.ok(CLOSE_TO_S <= SONG_SECONDS - 0.5);
  const loudest = Math.max(...s.total.slice(0, Math.floor((CLOSE_FROM_S * 1000) / STEP_MS)));
  assert.ok(s.total[FRAMES - 1] < 0.25 * loudest, `the last frame is ${((100 * s.total[FRAMES - 1]) / loudest).toFixed(0)}% of the brightest`);
  const layout = loadShowLayout(await text('xlights_rgbeffects.xml'));
  const level = (name: string): number => {
    const c = s.last.slice(...span(named(layout, name)));
    return c.reduce((a, b) => a + b, 0) / c.length;
  };
  for (const n of ['Demo House Roofline', 'Demo Tree', 'Demo Tree Star', 'Demo House Wreath Outer', 'Demo Singer Wreath Outer', 'Demo Singer Hat Cone', 'Demo Singer Hat Band', 'Demo Lawn Floods', 'Demo Singer Spots']) {
    assert.ok(level(n) > 20, `${n} is lit: ${level(n).toFixed(0)}`);
  }
  assert.ok(level('Demo Roof Sign Board') > 200 && level('Demo Roof Sign Text') === 255, 'the sign is full');
  // The star on the screen: a few of its lights bright, the rest dark blue.
  const [from, end] = span(named(layout, 'Demo Screen'));
  const bright = Array.from({ length: (end - from) / 3 }, (_, k) => s.last[from + 3 * k]).filter((r) => r > 150).length / ((end - from) / 3);
  assert.ok(bright > 0.03 && bright < 0.2, `${(bright * 100).toFixed(1)}% of the screen is the star`);
  for (const n of HEAD_NAMES) assert.equal(s.last[span(named(layout, n))[0] + 4], 0, `${n}'s dimmer`);
});

test('demo lights: on each white hit the screen and the garage door stay a dark picture, no more than 35% of white, and the baubles at 60%', async () => {
  const layout = loadShowLayout(await text('xlights_rgbeffects.xml'));
  const fseq = await openFseq(browserFileAccess((await files()).get(FSEQ)!));
  const hits = [...SECTIONS.filter((x) => x.look === 'chorus' || x.look === 'chorus2').map((x) => x.start), LAST_CHORD_S];
  assert.equal(hits.length, 3);
  for (const t of hits) {
    const b = await fseq.readFrame(beatFrame(t));
    const mean = (name: string): number => {
      const c = b.slice(...span(named(layout, name)));
      return c.reduce((x, y) => x + y, 0) / c.length / 255;
    };
    assert.ok(mean('Demo Tree') > 0.95, 'a white hit');
    for (const n of ['Demo Screen', 'Demo Garage Matrix']) assert.ok(mean(n) > 0.1 && mean(n) <= 0.35, `${n} at ${t} s: ${mean(n).toFixed(2)}`);
    for (const n of ['Demo Tree Bauble 1', 'Demo Tree Bauble 2']) assert.ok(mean(n) <= 0.61, `${n} at ${t} s: ${mean(n).toFixed(2)}`);
  }
});

test('demo lights: at every beat of the first Chorus the floods and the lawn arches are brighter than 200 ms later', { timeout: 120000 }, async () => {
  const s = await scan();
  const chorus = SECTIONS.find((x) => x.label === 'Chorus')!;
  const beats: number[] = [];
  for (let k = 0; k < BEATS; k++) if (beatTime(k) >= chorus.start - 1e-9 && beatTime(k) < chorus.end - 1e-9) beats.push(beatTime(k));
  assert.equal(beats.length, 32);
  for (const t of beats) {
    const f = beatFrame(t);
    assert.ok(s.floods[f] > s.floods[f + 8], `the floods at ${t} s`);
    assert.ok(s.arches[f] > s.arches[f + 8], `the lawn arches at ${t} s`);
  }
});

test('demo lights: the yard changes most on each beat\'s own frame, within half a frame of the timing map\'s beat, from the first to the last chord', { timeout: 120000 }, async () => {
  const s = await scan();
  const change = (f: number): number => Math.abs(s.total[f] - s.total[f - 1]);
  const off: number[] = [];
  // Beat 199 falls inside the last chord, which rings to its cut: no beat
  // to mark there.
  for (let k = 1; k <= LAST_CHORD_BEAT; k++) {
    const t = beatTime(k);
    const fb = beatFrame(t);
    // The frame of the biggest change near the beat, within a quarter beat.
    let best = fb;
    for (let f = fb - 4; f <= fb + 4; f++) if (change(f) > change(best)) best = f;
    assert.equal(best, fb, `beat ${k} at ${t.toFixed(3)} s: the yard changes most at ${((best * STEP_MS) / 1000).toFixed(3)} s`);
    off.push(best * STEP_MS - t * 1000);
  }
  assert.ok(Math.max(...off.map(Math.abs)) <= STEP_MS / 2, `the light changes start within ${STEP_MS / 2} ms of the beats`);
});

test('demo lights: the last chord\'s white hit lands on its own frame, the brightest and the biggest change from the fill\'s start to the end', { timeout: 120000 }, async () => {
  const s = await scan();
  const finale = SECTIONS.find((x) => x.label === 'Final chorus')!;
  const hit = beatFrame(LAST_CHORD_S);
  assert.equal(hit, 3960);
  const from = beatFrame(finale.start + 12); // the fill: the final chorus's last two bars
  let brightest = from;
  let biggest = from + 1;
  for (let f = from; f < FRAMES; f++) {
    if (s.total[f] > s.total[brightest]) brightest = f;
    if (f > from && Math.abs(s.total[f] - s.total[f - 1]) > Math.abs(s.total[biggest] - s.total[biggest - 1])) biggest = f;
  }
  assert.equal(brightest, hit, `the brightest frame is ${brightest}`);
  assert.equal(biggest, hit, `the biggest change is on frame ${biggest}`);
  // Nearly every light at full on the hit, but for the two matrices, which are
  // four in ten of them and show a burst, and the singer's hat, which stays red.
  const mean = s.total[hit] / (3 * LIGHT_COUNT);
  assert.ok(mean > 175, `the hit's mean level ${mean.toFixed(1)}`);
});

test('demo lights: every verse and chorus marks the beat (the median beat frame jumps more than 15% of the channels by over 64)', { timeout: 120000 }, async () => {
  const s = await scan();
  for (const sec of SECTIONS.filter((x) => /Verse|Chorus|chorus/.test(x.label))) {
    const shares: number[] = [];
    for (let k = 1; k < BEATS; k++) {
      const t = beatTime(k);
      if (t >= sec.start - 1e-9 && t < sec.end - 1e-9) shares.push(s.jumps[beatFrame(t)]);
    }
    assert.equal(shares.length, 32, sec.label);
    shares.sort((a, b) => a - b);
    const median = shares[16];
    assert.ok(median > 0.15, `${sec.label}: the median beat frame jumps ${(median * 100).toFixed(1)}% of the channels`);
  }
});

test('demo: the same blocks from a fresh renderer, and they are what the .fseq holds', async () => {
  const fseq = await openFseq(browserFileAccess((await files()).get(FSEQ)!));
  const render = blockRenderer();
  for (const k of [0, 1, 200, 450, 900, 1500, FSEQ_PLAN.blocks.length - 1]) {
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

test('demo: the other files are the same from run to run', async () => {
  const again = yardFiles(16 / 9);
  assert.equal(again.rgbeffects, await text('xlights_rgbeffects.xml'));
  assert.equal(again.settings, await text('xlights-web-viewer.json'));
  for (const [name, t] of again.meshes) assert.equal(t, await text(name), name);
  for (const [name, b] of await pictureFiles()) assert.deepEqual(b, await bytes(name), name);
});

// What each of the other cameras is named for: all of it is to be in view.
const SUBJECTS: Readonly<Record<string, readonly string[]>> = {
  Singer: ['Demo Singer Wreath Outer', 'Demo Singer Hat Cone', 'Demo Singer Hat Bobble', 'Demo Singer Footlights', 'Demo Singer'],
  Bells: ['Demo Bells Gantry', 'Demo Bells Rim 1', 'Demo Bells Rim 2', 'Demo Bells Ribs 1', 'Demo Bells Ribs 2'],
  Garden: ['Demo Screen', 'Demo Garden Snowman Lights', 'Demo Garden Snowman Arm', 'Demo Garden Lollipop 1', 'Demo Garden Lollipop 2', 'Demo Garden Lollipop 3', 'Demo Garden Fir 1', 'Demo Garden Fir 2', 'Demo Garden Fir 3'],
  Rooftop: ['Demo Roof Sign Board', 'Demo Roof Sign Text', 'Demo Roof Head 1', 'Demo Roof Head 4'],
  Controller: ['Demo Garage Meter'],
};

test('demo cameras: every light and the house in the Yard\'s view, and what the others are named for in theirs, from a phone upright to 21:9, above the controls and never from under the ground', () => {
  const yard = yardExtents();
  assert.equal(camerasFor(0, yard), null);
  assert.equal(camerasFor(Number.NaN, yard), null);
  assert.deepEqual(Object.keys(SUBJECTS), CAMERA_NAMES.slice(1));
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
    // A folded phone's cover screen, and a narrow pane beside another app.
    [344, 882],
    [320, 1024],
    [320, 1290],
  ]) {
    // An upright window's controls take up to its lower half: the yard
    // stays above that. In a wide one they may come over the foreground.
    const bottom = w >= h ? -0.8 : -0.05;
    const layout = loadShowLayout(yardFiles(w / h).rgbeffects);
    assert.deepEqual(layout.cameras.map((c) => c.name), ['Yard', ...Object.keys(SUBJECTS)]);
    for (const cam of layout.cameras) {
      const mvp = mat4Multiply(projectionMatrix(w, h), viewMatrix(cam));
      let widest = 0;
      let lowest = 1;
      const inView = (c: readonly number[], what: string): void => {
        const v = mat4MulVec4(mvp, [c[0], c[1], c[2], 1]);
        const x = v[0] / v[3];
        const y = v[1] / v[3];
        widest = Math.max(widest, Math.abs(x));
        lowest = Math.min(lowest, y);
        assert.ok(v[3] > 0 && Math.abs(x) <= 0.95 && y >= bottom && y <= 0.92, `${w}x${h} ${cam.name}: ${what} at ${x.toFixed(2)}, ${y.toFixed(2)}`);
      };
      // The light on the street is the Yard's foreground, and may run off it.
      const held = cam.name === 'Yard' ? layout.models.filter((m) => !m.name.startsWith('Demo Street')) : SUBJECTS[cam.name].map((n) => named(layout, n));
      for (const m of held) for (const node of m.built.nodes) for (const c of node.coords) inView(c, m.name);
      if (cam.name === 'Yard') {
        for (const c of HOUSE_BOXES.flatMap(corners)) inView(c, 'the house');
        // The nearest camera that fits: the yard fills the width, or the height.
        assert.ok(widest > 0.88 || w < h || w / h > 2, `${w}x${h}: the yard spans ${widest.toFixed(2)} of the width`);
        // Down to about the last quarter of a wide window, and the street in
        // what is left.
        if (w / h > 1.5 && w / h < 2) assert.ok(lowest < -0.4, `${w}x${h}: the yard ends at ${lowest.toFixed(2)}`);
        const kerb = mat4MulVec4(mvp, [0, 0, STREET[2], 1]);
        assert.ok(kerb[1] / kerb[3] > -0.9, `${w}x${h}: the street begins at ${(kerb[1] / kerb[3]).toFixed(2)}`);
      }
      // No star of the drive's in front of the box and the meter, on any shape
      // of window.
      if (cam.name === 'Controller') {
        const at = (p: readonly number[]): number[] => {
          const v = mat4MulVec4(mvp, [p[0], p[1], p[2], 1]);
          return v[3] > 1 ? [v[0] / v[3], v[1] / v[3]] : [9, 9];
        };
        const box = [[862, 175, -32], [918, 175, -32], [862, 285, -32], [918, 285, -32]].map(at);
        const [x0, x1] = [Math.min(...box.map((p) => p[0])), Math.max(...box.map((p) => p[0]))];
        const [y0, y1] = [Math.min(...box.map((p) => p[1])), Math.max(...box.map((p) => p[1]))];
        for (const m of layout.models.filter((q) => q.name.startsWith('Demo Drive Star'))) {
          for (const node of m.built.nodes) for (const c of node.coords) {
            const [x, y] = at(c);
            assert.ok(x < x0 || x > x1 || y < y0 || y > y1, `${w}x${h}: ${m.name} stands before the controller`);
          }
        }
      }
      // The eye: distance back from what it looks at, up by its angle.
      const tilt = (cam.angleX * Math.PI) / 180;
      const eye = -cam.panY - Math.cos(tilt) - cam.distance * Math.sin(tilt);
      assert.ok(eye > 20, `${w}x${h} ${cam.name}: the eye is ${eye.toFixed(0)} over the ground`);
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
    [
      ['Demo House', 'demo-house.obj'],
      ['Demo Props', 'demo-props.obj'],
    ],
  );
  assert.deepEqual(o.problems, []);
  for (const f of ['demo-house.mtl', 'demo-props.mtl', 'demo-bell.obj', 'demo-snow.png']) assert.ok(await o.inputs.resolve?.(f), `${f} resolves`);
  const settings = JSON.parse((await readSettingsText(folder)) ?? '{}') as { props: Record<string, { lamp?: string; aim?: unknown[] }> };
  assert.deepEqual(
    Object.values(settings.props).map((p) => [p.lamp, p.aim?.length]),
    [
      ['flood', 6],
      ['flood', 2],
    ],
  );
  assert.equal(settingsTarget(folder).kind, 'visit');
});

test('demoShow: an in-memory folder with nowhere to save', async () => {
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(demoShow({ aspect: 1, make: makeHere, readSong, signal: ac.signal }), (err: Error) => err.name === 'AbortError');
  const a = memoryFolder(DEMO_TITLE, await files());
  assert.equal(a.kind, 'files');
  assert.equal(a.name, DEMO_TITLE);
  assert.equal(a.inMemory, true);
  assert.equal(a.writable, undefined);
});
