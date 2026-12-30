// A show that opens before all of it is here (src/web/player.ts "what comes
// after"): a Skull's meshes are downloaded once its first frame is on screen.
// Until then everything that goes by their size is already as it will be, and
// none of the Skull's meshes shows; then all of them do at once. Another show,
// a reload, the player's end, a failure and a recording each do what they
// should. The whole player runs here with its WebGL context lost, as in
// test/added-objects.test.ts; test/late-meshes.test.ts covers the download.
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { openFseq } from '../src/core/fseq.ts';
import { dmxMovingHeadAdvShape, dmxSkullShape, modelXml, rgbeffectsXml, singleLineShape } from '../src/core/show-writer.ts';
import type { Shape } from '../src/core/show-writer.ts';
import { arrivedPercent, arrivingLine, arrivingNote, recordWait } from '../src/web/arriving.ts';
import { forgetDownloads } from '../src/web/download.ts';
import { MESH_PACKS } from '../src/web/meshpacks/index.ts';
import { Player } from '../src/web/player.ts';
import type { MeshBatch } from '../src/web/renderer.ts';
import type { PlayerState } from '../src/web/types.ts';
import { zstdBlockDecoder } from '../src/web/zstd.ts';
import { buildV2, memoryAccess } from './fixtures/make.ts';

const CHANNELS = 512;
const VP = { width: 1400, height: 900 };

// ------------------------------------------------------------------ the page's side

const frames = new Map<number, (now: number) => void>();
let nextFrame = 1;
// One animation frame of every player.
function frame(): void {
  const due = [...frames.values()];
  frames.clear();
  for (const f of due) f(performance.now());
}

// The site. Files wait at the gate while it is shut.
let gate: Promise<void> | null = null;
let open_ = (): void => undefined;
const shut = (): void => void (gate = new Promise((r) => (open_ = () => ((gate = null), r()))));
let down: RegExp | null = null; // files that answer 503
let asked: string[] = [];
let aborted = 0;
const large = (url: URL): boolean => /Skull(Head|Jaw)\.mesh$/.test(url.pathname);

Object.assign(globalThis, {
  ResizeObserver: class {
    observe(): void {}
    disconnect(): void {}
  },
  requestAnimationFrame: (f: (now: number) => void) => {
    frames.set(nextFrame, f);
    return nextFrame++;
  },
  cancelAnimationFrame: (id: number) => frames.delete(id),
  document: { hidden: false, visibilityState: 'visible', addEventListener: () => undefined, removeEventListener: () => undefined },
  createImageBitmap: async () => ({ width: 4, height: 4, close: () => undefined }),
  fetch: async (url: URL, init?: RequestInit) => {
    asked.push(url.pathname.split('/').pop()!);
    init?.signal?.addEventListener('abort', () => aborted++);
    if (large(url) && gate) await gate;
    if (down?.test(url.pathname)) return new Response('', { status: 503 });
    return new Response(readFileSync(url));
  },
});

beforeEach(() => {
  forgetDownloads();
  gate = null;
  down = null;
  asked = [];
  aborted = 0;
});

// ------------------------------------------------------------------ the show

const PROPS: Record<string, Shape> = {
  Path: singleLineShape(20, [-300, 0, 0], [300, 0, 0]),
  Singer: dmxSkullShape([0, 200, 0], 400),
  Beam: dmxMovingHeadAdvShape([400, 60, 0], 8),
  // The wrong file picked for a mesh: one of xLights' own that is no .obj.
  'Material Jaw': { ...dmxSkullShape([0, 200, 0], 400), children: ['<JawMesh ObjFile="C:\\Show\\SkullJaw.mtl"/>'] },
  'Picture Jaw': { ...dmxSkullShape([0, 200, 0], 400), children: ['<JawMesh ObjFile="/x/meshobjects/Skull/SkullHead/Stone_Brushed_Khaki.jpg"/>'] },
};

function layout(names: string[]): Blob {
  let next = 1;
  const models = names.flatMap((name) => {
    const at = next;
    next += PROPS[name].channels;
    return modelXml({ shape: PROPS[name], name, xlId: `x-${name}`, pixelSize: 4, startChannel: String(at) });
  });
  return new Blob([rgbeffectsXml({ models }).replace('<xrgb>', '<xrgb><settings><LayoutMode3D value="1"/></settings>')]);
}

interface Opened {
  p: Player;
  added: Map<string, MeshBatch>[]; // renderer.addDmxMeshes
  hidden: number[][]; // renderer.setDmxHidden
  states: PlayerState['arriving'][];
}

function player(): Opened {
  const canvas = {
    clientWidth: VP.width,
    clientHeight: VP.height,
    ...VP,
    style: {},
    getContext: () => ({ isContextLost: () => true }),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    getBoundingClientRect: () => ({ left: 0, top: 0, ...VP }),
  };
  const p = new Player(canvas as unknown as HTMLCanvasElement);
  const o: Opened = { p, added: [], hidden: [], states: [] };
  const r = p.renderer;
  const { addDmxMeshes, setDmxHidden } = r;
  r.addDmxMeshes = (m) => (o.added.push(new Map(m)), addDmxMeshes.call(r, m));
  r.setDmxHidden = (m) => (o.hidden.push([...m]), setDmxHidden.call(r, m));
  p.subscribe((s) => o.states.at(-1) !== s.arriving && o.states.push(s.arriving));
  return o;
}

async function load(o: Opened, names: string[], label = 'A', options: Parameters<Player['load']>[1] = {}): Promise<void> {
  const bytes = new Uint8Array(CHANNELS).fill(128);
  const shown = await o.p.load(
    {
      sequence: { name: `${label}.fseq`, size: 1 },
      fseq: await openFseq(memoryAccess(buildV2({ channelCount: CHANNELS, frames: [bytes, bytes] }).bytes), zstdBlockDecoder),
      rgbeffects: layout(names),
      networks: new Blob(['<Networks/>']),
      label,
      resolve: async () => undefined,
    },
    options,
  );
  assert.equal(shown, true, o.p.getState().message);
  for (let i = 0; i < 200 && o.p.debug().frame < 0; i++) {
    await new Promise((r) => setTimeout(r, 1));
    frame();
  }
  assert.equal(o.p.debug().frame, 0);
}

// Animation frames until done, a few ms apart.
async function framesUntil(done: () => boolean, what: string): Promise<number> {
  for (let i = 0; i < 2000; i++) {
    if (done()) return i;
    await new Promise((r) => setTimeout(r, 1));
    frame();
  }
  return assert.fail(`never: ${what}`);
}

// Everything that goes by where the models are and how large.
function placed(p: Player): object {
  const s = p.getState();
  const picks: (string | undefined)[] = [];
  for (let y = 25; y < VP.height; y += 50) for (let x = 25; x < VP.width; x += 50) picks.push(p.pick(x, y));
  return {
    models: p.models(),
    ground: p.renderer.groundPlane(),
    camera: p.camera.current(),
    cameras: s.cameras,
    glide: (p as unknown as { glideMin: number }).glideMin,
    picks,
  };
}

// The boxes the near plane is put in front of (renderer.ts drawnBoxes).
function drawnBoxes(p: Player): object[] {
  const { renderer } = p as unknown as { renderer: { drawnBoxes(): Iterable<{ min: ArrayLike<number>; max: ArrayLike<number> }> } };
  return [...renderer.drawnBoxes()].map((b) => ({ min: [...Array.from(b.min)], max: [...Array.from(b.max)] }));
}

const SKULL_FILES = ['SkullHead', 'SkullJaw', 'Eyeball'].map((f) => `/meshobjects/Skull/${f}.obj`);

// ------------------------------------------------------------------ tests

test('a Skull show is on screen before its meshes are here, everything placed as it will be, and shows the Skull whole once they are', async () => {
  shut();
  const o = player();
  await load(o, ['Path', 'Singer', 'Beam']);
  // The moving head's small meshes did come first, and nothing waits for them.
  assert.deepEqual(asked.filter((f) => f.startsWith('MovingHead')).sort(), ['MovingHead.mesh', 'MovingHeadBase.mesh', 'MovingHeadYoke.mesh']);
  const singer = o.p.show!.models.findIndex((m) => m.name === 'Singer');
  assert.deepEqual(o.hidden.at(-1), [singer]);
  const early = o.p.getState();
  assert.deepEqual([early.status, early.arriving.map((a) => [a.what, a.label, a.state])], ['ready', [['meshes', 'the skull', 'loading']]]);
  assert.deepEqual(early.report?.notes, [], 'nothing is said to be missing');
  const before = placed(o.p);
  assert.ok((before as { picks: unknown[] }).picks.includes('Singer'), 'it can be clicked already');

  await framesUntil(() => asked.includes('SkullHead.mesh'), 'the head asked for');
  await framesUntil(() => o.added.length === 1, 'the eyes, which are small');
  assert.deepEqual(o.hidden.at(-1), [singer], 'no eyes without a head');
  let settled = false;
  void o.p.settled().then(() => (settled = true));
  open_();
  await framesUntil(() => o.p.getState().arriving.length === 0, 'all here');
  assert.deepEqual(o.added.flatMap((m) => [...m.keys()]).sort(), [...SKULL_FILES].sort());
  assert.ok(o.added.every((m) => m.size === 1), 'one a frame');
  assert.deepEqual(o.hidden.at(-1), []);
  assert.equal(o.hidden.length, 2, 'shown at once, by the last of them');
  await new Promise((r) => setTimeout(r, 1));
  assert.equal(settled, true);
  await o.p.settled(); // at once

  assert.deepEqual(placed(o.p), before);
  const late = o.p.getState();
  assert.equal(late.report, early.report, 'a new report would mean another load to the page');
  // And where the show stands when it opens with the meshes read already.
  const waited = player();
  Object.assign(waited.p, { keptMeshes: (o.p as unknown as { late: { kept: unknown } }).late.kept });
  await load(waited, ['Path', 'Singer', 'Beam']);
  assert.deepEqual([waited.p.getState().arriving, placed(waited.p)], [[], before]);
  // Paused on the frame it had when they came: the near plane is in front of
  // them all the same.
  assert.equal(o.p.debug().frame, 0);
  assert.deepEqual(drawnBoxes(o.p), drawnBoxes(waited.p));
  waited.p.dispose();
  // Told as whole percents, never back.
  const percents = o.states.flatMap((a) => a.map(arrivedPercent));
  assert.ok(percents.length <= 102);
  for (let i = 1; i < percents.length; i++) assert.ok(percents[i] >= percents[i - 1]);
  // Exactly the shapes the show would have drawn with had it waited.
  for (const [file, { positions }] of o.added.flatMap((m) => [...m])) {
    const { min, max } = MESH_PACKS[file.slice('/meshobjects/'.length)].bounds;
    for (let i = 0; i < positions.length; i++) assert.ok(positions[i] >= min[i % 3] && positions[i] <= max[i % 3]);
  }
  o.p.dispose();
});

test('a show with no large mesh waits for nothing and says nothing', async () => {
  const o = player();
  await load(o, ['Path', 'Beam']);
  assert.deepEqual([o.p.getState().arriving, o.hidden], [[], [[]]]);
  await o.p.settled();
  o.p.dispose();
});

test('another show, or the player\'s end, stops the download at once', async () => {
  for (const how of ['another show', 'dispose'] as const) {
    shut();
    aborted = 0;
    const o = player();
    await load(o, ['Singer']);
    await framesUntil(() => asked.includes('SkullHead.mesh'), 'asked for');
    if (how === 'dispose') o.p.dispose();
    else {
      await load(o, ['Path'], 'B');
      assert.deepEqual(o.p.getState().arriving, []);
      assert.deepEqual(o.hidden.at(-1), []);
    }
    assert.ok(aborted > 0, how);
    open_();
    const n = o.added.length;
    for (let i = 0; i < 30; i++) {
      await new Promise((r) => setTimeout(r, 1));
      frame();
    }
    assert.equal(o.added.length, n, 'nothing lands on the show that took its place');
    o.p.dispose();
    asked = [];
  }
});

test('the same show opened again, or reloaded, has its Skull at its first frame', async () => {
  const o = player();
  await load(o, ['Singer']);
  await framesUntil(() => o.p.getState().arriving.length === 0, 'all here');
  asked = [];
  const drawn = (): string[] => [...(o.p.renderer as unknown as { dmxMeshes: Map<string, MeshBatch> }).dmxMeshes.keys()].sort();
  for (const [label, names, options] of [
    ['A', ['Singer'], { reload: true }],
    ['B', ['Path', 'Singer'], {}],
    ['B', ['Path', 'Singer'], { reload: true }],
  ] as const) {
    o.hidden.length = 0;
    o.states.length = 0;
    await load(o, [...names], label, options);
    assert.deepEqual([o.hidden, o.states.flat(), drawn()], [[[]], [], [...SKULL_FILES].sort()], label);
  }
  assert.deepEqual(asked, [], 'nothing fetched');
  // A show without one lets them go.
  await load(o, ['Path'], 'C');
  await load(o, ['Singer'], 'A');
  await framesUntil(() => o.p.getState().arriving.length === 0, 'all here again');
  assert.ok(asked.includes('SkullHead.mesh'));
  o.p.dispose();
});

test('a download that fails leaves the show playing, says why, and Try again brings it', { timeout: 20_000 }, async () => {
  down = /\.(mesh|jpg)$/;
  const o = player();
  await load(o, ['Singer']);
  await framesUntil(() => o.p.getState().arriving[0]?.state === 'failed', 'failed, after one more try 2 s later');
  const [a] = o.p.getState().arriving;
  assert.deepEqual(arrivingNote(a), { text: 'The skull could not be downloaded (HTTP 503). Everything else plays on.', action: 'Try again' });
  assert.equal(o.p.getState().status, 'ready');
  await o.p.settled(); // nothing is on its way
  assert.equal(o.added.length, 0);
  down = null;
  o.p.fetchAgain('meshes');
  assert.equal(o.p.getState().arriving[0].state, 'loading');
  await framesUntil(() => o.p.getState().arriving.length === 0, 'here');
  assert.deepEqual([o.hidden.at(-1), o.added.length], [[], 3]);
  o.p.dispose();
});

// As xLights draws a model without a mesh it does not find, and a mesh without
// a picture it does not find.
test('what did come of a Skull is drawn once the rest has failed: without its jaw, or in plain colour without its picture', { timeout: 20_000 }, async () => {
  const [head, jaw, eyes] = SKULL_FILES;
  for (const [broken, drawn, pictures] of [
    [/SkullJaw\.mesh$/, [eyes, head], [head]],
    [/Khaki\.jpg$/, [eyes, head, jaw], []],
  ] as const) {
    down = broken;
    const o = player();
    // What is drawn now, and which of it with a picture.
    const seen = (): string[][] => {
      const { dmxMeshes } = o.p.renderer as unknown as { dmxMeshes: Map<string, MeshBatch> };
      const files = [...dmxMeshes.keys()].sort();
      return [files, files.filter((f) => dmxMeshes.get(f)!.materials?.some((m) => m.texture))];
    };
    await load(o, ['Singer']);
    await framesUntil(() => o.p.getState().arriving[0]?.state === 'failed', 'failed');
    await framesUntil(() => o.hidden.at(-1)!.length === 0 && seen()[0].length === drawn.length, 'the rest is shown');
    assert.deepEqual(seen(), [[...drawn], [...pictures]]);
    assert.equal(arrivingNote(o.p.getState().arriving[0])?.text, 'Part of the skull could not be downloaded (HTTP 503). Everything else plays on.');
    // Try again brings what is missing and hides nothing meanwhile.
    down = null;
    asked = [];
    const n = o.hidden.length;
    o.p.fetchAgain('meshes');
    assert.equal(o.p.getState().arriving[0].label, 'the skull');
    await framesUntil(() => o.p.getState().arriving.length === 0, 'whole');
    assert.deepEqual([seen(), o.hidden.length], [[[eyes, head, jaw], [head, jaw]], n]);
    assert.ok(!asked.includes('SkullHead.mesh'), 'only what was missing');
    o.p.dispose();
  }
});

test('one of xLights\' own .mtl files or pictures named as a mesh draws nothing, says so, and stops nothing', async () => {
  for (const [name, file] of [['Material Jaw', 'SkullJaw.mtl'], ['Picture Jaw', 'Stone_Brushed_Khaki.jpg']]) {
    const o = player();
    await load(o, ['Path', name]);
    assert.deepEqual(o.p.getState().report?.notes, [`DMX model "${name}", ${file}: it has no faces or lines, so nothing of it is drawn`]);
    await framesUntil(() => o.p.getState().arriving.length === 0, 'the head and the eyes');
    assert.deepEqual(o.hidden.at(-1), []);
    o.p.dispose();
  }
});

test('Data Saver: the meshes are not asked for until the person does', async (t) => {
  const nav = Object.getOwnPropertyDescriptor(globalThis, 'navigator')!;
  Object.defineProperty(globalThis, 'navigator', { value: { connection: { saveData: true } }, configurable: true });
  t.after(() => Object.defineProperty(globalThis, 'navigator', nav));
  const o = player();
  await load(o, ['Singer']);
  await framesUntil(() => o.p.getState().arriving[0]?.state === 'held', 'held');
  assert.deepEqual(asked, []);
  assert.deepEqual(arrivingNote(o.p.getState().arriving[0]), { text: 'Data Saver is on, so the skull is not downloaded (0.5 MB).', action: 'Download it' });
  o.p.fetchAgain('meshes');
  await framesUntil(() => o.p.getState().arriving.length === 0, 'here');
  o.p.dispose();
});

test('a recording waits until all of the show is here, and says so', async () => {
  shut();
  const o = player();
  await load(o, ['Singer']);
  // Node has no MediaRecorder; the wait comes before it is needed.
  const s = o.p as unknown as { snapshot: PlayerState };
  s.snapshot = { ...s.snapshot, recording: { ...s.snapshot.recording, unavailable: undefined } };
  o.p.startRecording();
  const r = o.p.getState().recording;
  assert.equal(r.active, false);
  assert.equal(r.notice!.text, 'Wait for the skull to load, then record.', 'no percent, as it stays while the percent grows');
  assert.equal(o.p.getState().playing, false, 'nothing started');
  await framesUntil(() => o.added.length === 1, 'the eyes');
  assert.equal(o.p.getState().recording.notice, r.notice, 'the same notice, so one dismissed stays so');
  open_();
  await framesUntil(() => o.p.getState().arriving.length === 0, 'here');
  assert.deepEqual([recordWait(o.p.getState().arriving), o.p.getState().recording.notice], [undefined, undefined], 'nothing to wait for any more');

  // Another show in its place ends the wait too; any other notice stays.
  shut();
  await load(o, ['Path'], 'B');
  await load(o, ['Singer'], 'C');
  s.snapshot = { ...s.snapshot, recording: { ...s.snapshot.recording, unavailable: undefined } };
  o.p.startRecording();
  assert.ok(o.p.getState().recording.notice);
  await load(o, ['Path'], 'B');
  assert.equal(o.p.getState().recording.notice, undefined);
  await load(o, ['Singer'], 'C');
  const other = { text: 'Recording stopped: the show ended.' };
  s.snapshot = { ...s.snapshot, recording: { ...s.snapshot.recording, notice: other } };
  await load(o, ['Path'], 'B');
  assert.equal(o.p.getState().recording.notice, other);
  open_();
  o.p.dispose();
});

test('the words for a part on its way', () => {
  const a = { what: 'meshes', label: 'the skull', got: 213_000, total: 533_485, state: 'loading' } as const;
  assert.deepEqual(arrivingLine([a]), { text: 'Loading the skull 39%', percent: 39, begun: 'Loading the skull.', over: 'The skull is here.' });
  assert.equal(recordWait([a]), 'Wait for the skull to load (39%), then record.');
  assert.equal(arrivingNote(a), undefined);
  for (const state of ['failed', 'held'] as const) assert.deepEqual([arrivingLine([{ ...a, state }]), recordWait([{ ...a, state }])], [undefined, undefined], 'nothing is coming');
  assert.deepEqual([0, 533_484, 533_485].map((got) => arrivedPercent({ got, total: 533_485 })), [0, 99, 100]);
  assert.equal(arrivedPercent({ got: 0, total: 0 }), 0);
});
