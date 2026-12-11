// Per-prop settings (src/web/prop-settings.ts) and the settings file in each
// kind of show folder (src/web/sources/settings-file.ts): reading what is
// there whatever its state, keeping settings through a rename by xlId, the
// debounced saver, the dev route, picked-folder and download targets. Every
// write goes to a temporary folder; none touches XLWV_SHOW.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { parseXml } from '../src/core/xml.ts';
import { loadLayout } from '../src/core/layout.ts';
import type { BuildContext, ModelBuilder } from '../src/core/geometry/types.ts';
import { PropSettingsStore, SaveRefused, SettingsOwner, SettingsSaver, SETTINGS_FILE, cleanSettings } from '../src/web/prop-settings.ts';
import { KEEPALIVE_MAX_BYTES } from '../src/web/sources/settings-file.ts';
import type { PropSettings, SaveTarget, Timers } from '../src/web/prop-settings.ts';
import {
  catalogueShow,
  directoryHandleFolder,
  filesFolder,
  handleWriter,
  readSettingsText,
  sameShowFolder,
  settingsTarget,
  showRouteFolder,
} from '../src/web/sources/index.ts';
import type { FetchLike, ShowFolder, WritableDirectoryLike } from '../src/web/sources/index.ts';
import { createShowMiddleware } from '../tools/show-route.ts';
import { nodeDirectoryHandle } from './fixtures/fs-handle.ts';

const FLOOD: PropSettings = { lamp: 'flood', beamDegrees: 120, aim: [[1, 2, 3], [4, 5, 6]] };

// ------------------------------------------------------------------ reading

test('no file, a broken file, or another version gives no settings and never throws', () => {
  const cases: [string | undefined, string][] = [
    [undefined, 'missing'],
    ['', 'missing'], // an empty file holds nothing a save could lose
    [' \n', 'missing'],
    ['{ not json', 'broken'],
    ['[1, 2]', 'broken'],
    ['null', 'broken'],
    ['{"version":2,"props":{"id-1":{"lamp":"flood"}}}', 'other-version'],
    ['{"version":0,"props":{"id-1":{"lamp":"flood"}}}', 'other-version'],
    ['{"version":"1","props":{"id-1":{"lamp":"flood"}}}', 'broken'],
    ['{"props":{"id-1":{"lamp":"flood"}}}', 'broken'],
    ['{}', 'broken'],
  ];
  for (const [text, status] of cases) {
    const s = new PropSettingsStore(text);
    assert.equal(s.status, status, String(text));
    assert.deepEqual(s.ids(), [], String(text));
    assert.deepEqual(s.get('id-1'), {});
  }
  const noProps = new PropSettingsStore('{"version":1,"props":[1]}');
  assert.equal(noProps.status, 'read');
  assert.deepEqual(noProps.ids(), []);
});

test('bad entries and fields are passed over; good ones are kept, and bad values are written back as read', () => {
  const s = new PropSettingsStore(
    JSON.stringify({
      version: 1,
      props: {
        good: { name: 'a', lamp: 'flood', beamDegrees: 90, aim: [[0, 1, 2]] },
        'bad-fields': { lamp: 'laser', beamDegrees: 400, aim: [[0, 1, 2], [0, 'x', 2]] },
        'not-an-object': 'flood',
        list: [1, 2],
        empty: {},
        'nan-beam': { lamp: 'flood', beamDegrees: -5, aim: [] },
        '': { lamp: 'flood' },
      },
    }),
  );
  assert.equal(s.status, 'read');
  assert.deepEqual(s.ids(), ['good', 'bad-fields', 'nan-beam']);
  assert.deepEqual(s.get('good'), { lamp: 'flood', beamDegrees: 90, aim: [[0, 1, 2]] });
  assert.deepEqual(s.get('nan-beam'), { lamp: 'flood' });
  assert.deepEqual(s.get('bad-fields'), {});
  assert.deepEqual(cleanSettings({ lamp: 'bulb', beamDegrees: 180 }), { beamDegrees: 180 });
  // Nothing was changed, so the values this viewer cannot read go back as they came.
  const back = (JSON.parse(s.toText()) as { props: Record<string, unknown> }).props;
  assert.deepEqual(back['bad-fields'], { name: '', lamp: 'laser', beamDegrees: 400, aim: [[0, 1, 2], [0, 'x', 2]] });
  assert.deepEqual(back['nan-beam'], { name: '', lamp: 'flood', beamDegrees: -5, aim: [] });
  assert.deepEqual(Object.keys(back), ['good', 'bad-fields', 'nan-beam']);
});

test('an aim entry may be null, leaving that node auto-aimed; a list with no point is not an aim', () => {
  assert.deepEqual(cleanSettings({ aim: [null, [1, 2, 3], null, null] }), { aim: [null, [1, 2, 3]] }, 'nulls at the end dropped');
  assert.deepEqual(cleanSettings({ aim: [[1, 2, 3], null, [4, 5, 6]] }).aim, [[1, 2, 3], null, [4, 5, 6]]);
  assert.deepEqual(cleanSettings({ aim: [null, null] }), {});
  assert.deepEqual(cleanSettings({ aim: [null, [1, 2]] }), {}, 'a bad entry still drops the list');
  const s = new PropSettingsStore(JSON.stringify({ version: 1, props: { A: { name: 'a', lamp: 'flood', aim: [null, [1, 2, 3]] } } }));
  assert.deepEqual(s.get('A'), { lamp: 'flood', aim: [null, [1, 2, 3]] });
  assert.equal(s.set('A', { lamp: 'flood', aim: [null, [1, 2, 3], null] }), false, 'the same aim, nulls at the end aside');
  const back = (JSON.parse(s.toText()) as { props: Record<string, unknown> }).props;
  assert.deepEqual(back.A, { name: 'a', lamp: 'flood', aim: [null, [1, 2, 3]] });
});

test("a later viewer's values under known keys survive a save, until a change here sets that key", () => {
  const s = new PropSettingsStore(
    JSON.stringify({
      version: 1,
      props: { A: { name: 'a', lamp: 'spot' }, B: { name: 'b', lamp: 'flood', beamDegrees: 200 }, C: { name: 'c', lamp: 'spot', beamDegrees: 300 } },
    }),
  );
  assert.deepEqual(s.ids(), ['A', 'B', 'C']);
  assert.deepEqual(s.get('A'), {}); // drawn as a bulb here
  assert.deepEqual(s.get('B'), { lamp: 'flood' });
  // A change to another prop, and to a key of B this viewer reads, keeps them.
  assert.equal(s.set('D', { lamp: 'flood', beamDegrees: 90 }), true);
  assert.equal(s.set('B', { lamp: 'flood', aim: [[1, 2, 3]] }), true);
  let back = (JSON.parse(s.toText()) as { props: Record<string, unknown> }).props;
  assert.deepEqual(back.A, { name: 'a', lamp: 'spot' });
  assert.deepEqual(back.B, { name: 'b', lamp: 'flood', aim: [[1, 2, 3]], beamDegrees: 200 });
  // Setting the key here replaces the value kept: C becomes a flood; its beam stays.
  assert.equal(s.set('C', { lamp: 'flood' }), true);
  assert.equal(s.set('B', { lamp: 'flood', beamDegrees: 45, aim: [[1, 2, 3]] }), true);
  back = (JSON.parse(s.toText()) as { props: Record<string, unknown> }).props;
  assert.deepEqual(back.C, { name: 'c', lamp: 'flood', beamDegrees: 300 });
  assert.deepEqual(back.B, { name: 'b', lamp: 'flood', beamDegrees: 45, aim: [[1, 2, 3]] });
  // Back to the defaults with a kept value still there: the entry stays for it.
  assert.equal(s.set('C', undefined), true);
  back = (JSON.parse(s.toText()) as { props: Record<string, unknown> }).props;
  assert.deepEqual(back.C, { name: 'c', beamDegrees: 300 });
  assert.deepEqual(new PropSettingsStore(s.toText()).get('C'), {});
});

test('watts: read, saved, and a value this viewer cannot use is kept as read until set here', () => {
  const s = new PropSettingsStore(
    JSON.stringify({ version: 1, props: { A: { name: 'a', lamp: 'flood', watts: 20 }, B: { name: 'b', lamp: 'flood', watts: 5000 } } }),
  );
  assert.deepEqual(s.get('A'), { lamp: 'flood', watts: 20 });
  assert.deepEqual(s.get('B'), { lamp: 'flood' }, 'past the most: the lamp gets the default');
  assert.equal(s.set('A', { ...s.get('A'), aim: [[1, 2, 3]] }), true);
  let back = (JSON.parse(s.toText()) as { props: Record<string, unknown> }).props;
  assert.deepEqual(back.A, { name: 'a', lamp: 'flood', watts: 20, aim: [[1, 2, 3]] });
  assert.deepEqual(back.B, { name: 'b', lamp: 'flood', watts: 5000 });
  assert.equal(s.set('B', { lamp: 'flood', watts: 40 }), true);
  back = (JSON.parse(s.toText()) as { props: Record<string, unknown> }).props;
  assert.deepEqual(back.B, { name: 'b', lamp: 'flood', watts: 40 });
});

test('keys this viewer does not know are written back as they were', () => {
  // Written as text: in an object literal "__proto__" would set the prototype.
  const text = `{"version": 1, "later": {"haze": 0.4}, "props": {
    "id-1": {"name": "old name", "lamp": "flood", "colourTemp": 3000},
    "id-2": {"name": "only later", "sway": true},
    "__proto__": {"name": "odd", "lamp": "flood"}}}`;
  const s = new PropSettingsStore(text);
  assert.deepEqual(s.ids().sort(), ['__proto__', 'id-1', 'id-2']);
  assert.deepEqual(s.get('__proto__'), { lamp: 'flood' });
  assert.equal(({} as Record<string, unknown>).lamp, undefined); // nothing leaked onto Object.prototype
  s.set('id-1', { lamp: 'flood', beamDegrees: 60 });
  s.set('id-2', undefined); // back to the defaults; its unknown key keeps the entry
  const back = JSON.parse(s.toText()) as Record<string, unknown> & { props: Record<string, Record<string, unknown>> };
  assert.equal(back.version, 1);
  assert.deepEqual(back.later, { haze: 0.4 });
  assert.deepEqual(back.props['id-1'], { name: 'old name', lamp: 'flood', beamDegrees: 60, colourTemp: 3000 });
  assert.deepEqual(back.props['id-2'], { name: 'only later', sway: true });
  assert.ok(Object.hasOwn(back.props, '__proto__'));
  assert.equal(Object.keys(back)[0], 'version');
});

// ------------------------------------------------------------------ changing

test('set changes, notifies once, and an equal value or a prop without an xlId is no change', () => {
  const s = new PropSettingsStore();
  const seen: string[] = [];
  s.subscribe((id) => seen.push(id));
  assert.equal(s.set('id-1', FLOOD, 'a prop'), true);
  assert.equal(s.set('id-1', { ...FLOOD, aim: FLOOD.aim?.map((p) => [...p] as [number, number, number]) }), false);
  assert.equal(s.set('', FLOOD), false);
  assert.equal(s.set('   ', FLOOD), false);
  assert.deepEqual(seen, ['id-1']);
  assert.equal(s.revision, 1);
  const got = s.get('id-1');
  assert.deepEqual(got, FLOOD);
  got.aim?.push([9, 9, 9]); // a copy: the store is not changed through it
  assert.deepEqual(s.get('id-1'), FLOOD);
  assert.equal(s.set('id-1', { lamp: 'bulb' }), true); // the defaults: the entry goes
  assert.deepEqual(s.ids(), []);
  assert.deepEqual(seen, ['id-1', 'id-1']);
});

const fake: ModelBuilder = (el, ctx: BuildContext) => {
  const n = Number(el.attrs.TestNodes ?? '1');
  const nodes = [];
  for (let i = 0; i < n; i++) nodes.push({ offset: i * ctx.channelsPerNode, coords: [[i, 0, 0] as [number, number, number]] });
  return { nodes, channelCount: n * ctx.channelsPerNode, warnings: [] };
};

// Models in the Default layout group, the one the 3D preview draws.
function layoutOf(models: string) {
  const xml = models.replace(/<model /g, '<model LayoutGroup="Default" ');
  return loadLayout(parseXml(`<xrgb><models type="rgb_effects">${xml}</models></xrgb>`), undefined, { 'Single Line': fake });
}

test('a prop renamed in the layout keeps its settings, found by xlId; the file shows the new name', () => {
  const before = layoutOf(`
    <model name="Zq first name" xlId="5d0c-aa01" DisplayAs="Single Line" StartChannel="1" TestNodes="2"/>
    <model name="Old layout" DisplayAs="Single Line" StartChannel="7" TestNodes="1"/>`);
  const porch = before.models.find((m) => m.name === 'Zq first name');
  assert.equal(porch?.xlId, '5d0c-aa01');
  assert.equal(before.models.find((m) => m.name === 'Old layout')?.xlId, ''); // saved before xlIds
  const s = new PropSettingsStore();
  assert.equal(s.set(porch?.xlId ?? '', FLOOD, porch?.name), true);
  assert.equal(s.set('', FLOOD, 'Old layout'), false);
  const saved = s.toText();

  const after = layoutOf(`<model name="Zq second name" xlId="5d0c-aa01" DisplayAs="Single Line" StartChannel="1" TestNodes="2"/>`);
  const reopened = new PropSettingsStore(saved);
  const renamed = after.models[0];
  assert.deepEqual(reopened.get(renamed.xlId), FLOOD);
  assert.equal((JSON.parse(saved) as { props: Record<string, { name: string }> }).props['5d0c-aa01'].name, 'Zq first name');
  reopened.setNames(after.models);
  assert.equal(reopened.revision, 0); // a name is not a change
  assert.equal((JSON.parse(reopened.toText()) as { props: Record<string, { name: string }> }).props['5d0c-aa01'].name, 'Zq second name');
});

// ------------------------------------------------------------------ the saver

// Timers run by hand: tick() fires every timer due by then.
function manualTimers(): Timers & { tick(ms: number): void; pending(): number } {
  let now = 0;
  let next = 1;
  const due = new Map<number, { at: number; fn: () => void }>();
  return {
    set(fn, ms) {
      const id = next++;
      due.set(id, { at: now + ms, fn });
      return id;
    },
    clear(h) {
      due.delete(h as number);
    },
    tick(ms) {
      now += ms;
      for (const [id, t] of [...due].sort((a, b) => a[1].at - b[1].at)) {
        if (t.at > now) continue;
        due.delete(id);
        t.fn();
      }
    },
    pending: () => due.size,
  };
}

const settle = (): Promise<void> => new Promise((r) => setImmediate(r));

test('the saver writes once, a second after the last change', async () => {
  const timers = manualTimers();
  const writes: string[] = [];
  const s = new PropSettingsStore();
  const saver = new SettingsSaver(s, { kind: 'write', write: async (t) => void writes.push(t) }, { timers });
  assert.equal(saver.state.state, 'idle');
  s.set('id-1', { lamp: 'flood' });
  timers.tick(600);
  s.set('id-1', FLOOD);
  assert.equal(saver.state.state, 'pending');
  timers.tick(600);
  await settle();
  assert.equal(writes.length, 0);
  timers.tick(400);
  await settle();
  assert.equal(writes.length, 1);
  assert.deepEqual(new PropSettingsStore(writes[0]).get('id-1'), FLOOD);
  assert.deepEqual(saver.state, { state: 'saved', count: 1 });
  assert.equal(saver.unsaved, false);
  timers.tick(5000);
  await settle();
  assert.equal(writes.length, 1); // nothing more to write
});

test('a change made during a write is written after it, never alongside', async () => {
  const timers = manualTimers();
  const writes: string[] = [];
  let inFlight = 0;
  let release: () => void = () => {};
  const s = new PropSettingsStore();
  const saver = new SettingsSaver(
    s,
    {
      kind: 'write',
      write: async (t) => {
        inFlight++;
        assert.equal(inFlight, 1);
        await new Promise<void>((r) => (release = r));
        writes.push(t);
        inFlight--;
      },
    },
    { timers },
  );
  s.set('id-1', { lamp: 'flood' });
  timers.tick(1000);
  await settle();
  assert.equal(saver.state.state, 'saving');
  s.set('id-1', FLOOD);
  timers.tick(1000); // fires while the first write is still going
  await settle();
  release();
  await settle();
  await settle();
  release();
  await settle();
  assert.equal(writes.length, 2);
  assert.deepEqual(new PropSettingsStore(writes[1]).get('id-1'), FLOOD);
  assert.equal(saver.state.state, 'saved');
});

test('opening a file never writes it, and a file of another version is never written over', async () => {
  const timers = manualTimers();
  let writes = 0;
  const target: SaveTarget = { kind: 'write', write: async () => void writes++ };
  const read = new PropSettingsStore('{"version":1,"props":{"id-1":{"lamp":"flood"}}}');
  const a = new SettingsSaver(read, target, { timers });
  await a.flush();
  timers.tick(5000);
  await settle();
  assert.equal(writes, 0);
  for (const [text, why] of [
    ['{"version":2,"props":{}}', 'other-version'],
    ['{"version":1,"props":{"a":{"lamp":"flood"},}}', 'broken'], // a hand edit's stray comma
    ['{"props":{}}', 'broken'],
  ] as const) {
    for (const t of [target, { kind: 'download' } as const]) {
      const store = new PropSettingsStore(text);
      const b = new SettingsSaver(store, t, { timers });
      store.set('id-1', FLOOD);
      assert.deepEqual(b.state, { state: 'blocked', why }, text);
      assert.deepEqual(store.get('id-1'), FLOOD); // still in use until the page closes
      timers.tick(5000);
      await b.flush();
      await b.allow();
      assert.equal(b.atRisk, false); // nothing to ask about: these changes are never saved
    }
  }
  assert.equal(writes, 0);
});

test('a folder that cannot be written offers the file as a download, once per batch of changes', () => {
  const s = new PropSettingsStore();
  const timers = manualTimers();
  const saver = new SettingsSaver(s, { kind: 'download' }, { timers });
  let notified = 0;
  saver.subscribe(() => notified++);
  s.set('id-1', FLOOD);
  s.set('id-2', { lamp: 'flood' });
  assert.equal(saver.state.state, 'offer-download');
  assert.equal(timers.pending(), 0); // nothing downloads by itself
  const text = saver.takeDownload();
  assert.deepEqual(new PropSettingsStore(text).ids(), ['id-1', 'id-2']);
  assert.equal(saver.state.state, 'idle');
  assert.equal(saver.unsaved, false);
  s.set('id-2', undefined);
  assert.equal(saver.state.state, 'offer-download');
  assert.ok(notified >= 3);
});

test('a refused folder turns to the download offer; a write that needs a click waits for allow()', async () => {
  const timers = manualTimers();
  const s = new PropSettingsStore();
  const denied = new SettingsSaver(s, { kind: 'write', write: async () => Promise.reject(new SaveRefused('denied', 'no')) }, { timers });
  s.set('id-1', FLOOD);
  timers.tick(1000);
  await settle();
  assert.equal(denied.state.state, 'offer-download');
  assert.equal(denied.kind, 'download');
  denied.dispose();

  const s2 = new PropSettingsStore();
  let gesture = false;
  const writes: string[] = [];
  const waits = new SettingsSaver(
    s2,
    {
      kind: 'write',
      write: async (t) => {
        if (!gesture) throw new SaveRefused('needs-gesture', 'click');
        writes.push(t);
      },
    },
    { timers },
  );
  s2.set('id-1', FLOOD);
  timers.tick(1000);
  await settle();
  assert.equal(waits.state.state, 'needs-permission');
  s2.set('id-2', FLOOD); // waits too: no prompt from a timer
  timers.tick(1000);
  await settle();
  assert.equal(writes.length, 0);
  gesture = true;
  await waits.allow();
  assert.equal(writes.length, 1);
  assert.deepEqual(new PropSettingsStore(writes[0]).ids(), ['id-1', 'id-2']);
  assert.equal(waits.state.state, 'saved');
});

test('a failed write says why and is tried again on the next change', async () => {
  const timers = manualTimers();
  let fail = true;
  let writes = 0;
  const s = new PropSettingsStore();
  const saver = new SettingsSaver(s, { kind: 'write', write: async () => (fail ? Promise.reject(new Error('disk full')) : void writes++) }, { timers });
  s.set('id-1', FLOOD);
  timers.tick(1000);
  await settle();
  assert.deepEqual(saver.state, { state: 'failed', reason: 'disk full' });
  fail = false;
  s.set('id-1', { lamp: 'flood' });
  timers.tick(1000);
  await settle();
  assert.equal(writes, 1);
  assert.equal(saver.state.state, 'saved');
});

// ------------------------------------------------------------------ the file in each kind of folder

function tempShow(files: Record<string, string>): { dir: string; done(): void } {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'xlwv-settings-'));
  const dir = path.join(base, 'show');
  fs.mkdirSync(dir);
  for (const [name, body] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), body);
  return { dir, done: () => fs.rmSync(base, { recursive: true, force: true }) };
}

function serve(showDir: string): Promise<http.Server> {
  const mw = createShowMiddleware(showDir);
  const server = http.createServer((req, res) => mw(req, res, () => res.writeHead(418).end()));
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

const GOOD = '{"version":1,"props":{"id-1":{"name":"x","lamp":"flood","beamDegrees":120}}}';

test('the file is read from a picked folder, dropped files and the dev route; none, broken or later opens normally', async () => {
  for (const [body, ids] of [
    [GOOD, ['id-1']],
    [undefined, []],
    ['{ broken', []],
    ['{"version":9,"props":{"id-1":{"lamp":"flood"}}}', []],
  ] as [string | undefined, string[]][]) {
    const t = tempShow({ 'xlights_rgbeffects.xml': '<xrgb/>', 'a.fseq': 'PSEQ', ...(body !== undefined ? { [SETTINGS_FILE]: body } : {}) });
    const server = await serve(t.dir);
    try {
      const port = (server.address() as AddressInfo).port;
      const fetchFn: FetchLike = (u, i) => fetch(`http://127.0.0.1:${port}${u}`, i);
      const blobs = fs.readdirSync(t.dir).map((n) => new File([fs.readFileSync(path.join(t.dir, n))], n));
      const folders: ShowFolder[] = [directoryHandleFolder(nodeDirectoryHandle(t.dir)), filesFolder(blobs), showRouteFolder('/__show/', { fetch: fetchFn })];
      for (const folder of folders) {
        const text = await readSettingsText(folder);
        assert.equal(text, body, `${folder.kind} ${String(body)}`);
        assert.deepEqual(new PropSettingsStore(text).ids(), ids, folder.kind);
        // The show itself opens as before: the settings file is not in its way.
        const cat = await catalogueShow(folder, { songs: false });
        assert.deepEqual(cat.sequences.map((q) => q.name), ['a.fseq']);
      }
    } finally {
      await new Promise((r) => server.close(r));
      t.done();
    }
  }
  // A route that is down, or a file that throws when read, may hide a file:
  // the show opens with the defaults and nothing is written over it.
  const down: FetchLike = async () => Promise.reject(new Error('offline'));
  assert.equal(await readSettingsText(showRouteFolder('/__show/', { fetch: down })), null);
  const throwing: ShowFolder = {
    ...filesFolder([new File(['x'], 'a.fseq')]),
    file: async () => ({
      path: SETTINGS_FILE,
      name: SETTINGS_FILE,
      size: 1,
      access: () => {
        throw new Error('not used');
      },
      blob: async () => Promise.reject(new Error('NotReadableError')),
    }),
  };
  const unread = await readSettingsText(throwing);
  assert.equal(unread, null);
  const store = new PropSettingsStore(unread);
  assert.equal(store.status, 'broken');
  let writes = 0;
  const saver = new SettingsSaver(store, { kind: 'write', write: async () => void writes++ }, { delayMs: 1 });
  store.set('id-1', FLOOD);
  await new Promise((r) => setTimeout(r, 10));
  await saver.flush();
  assert.deepEqual(saver.state, { state: 'blocked', why: 'broken' });
  assert.equal(writes, 0);
});

test('a save through the dev route lands in the folder, and the next open reads it', async () => {
  const t = tempShow({ 'xlights_rgbeffects.xml': '<xrgb/>' });
  const server = await serve(t.dir);
  try {
    const port = (server.address() as AddressInfo).port;
    const fetchFn: FetchLike = (u, i) => fetch(`http://127.0.0.1:${port}${u}`, i);
    const folder = showRouteFolder('/__show/', { fetch: fetchFn });
    const store = new PropSettingsStore(await readSettingsText(folder));
    assert.equal(store.status, 'missing');
    const target = settingsTarget(folder, fetchFn);
    assert.equal(target.kind, 'write');
    const saver = new SettingsSaver(store, target, { delayMs: 5 });
    store.set('id-1', FLOOD, 'a prop');
    await new Promise((r) => setTimeout(r, 30));
    await saver.flush();
    assert.equal(saver.state.state, 'saved');
    assert.deepEqual(new PropSettingsStore(fs.readFileSync(path.join(t.dir, SETTINGS_FILE), 'utf8')).get('id-1'), FLOOD);
    // The next open (a new folder, so a new file list) reads it.
    const again = new PropSettingsStore(await readSettingsText(showRouteFolder('/__show/', { fetch: fetchFn })));
    assert.deepEqual(again.get('id-1'), FLOOD);
  } finally {
    await new Promise((r) => server.close(r));
    t.done();
  }
});

test('through the dev route, a file that cannot be read is left exactly as it was', async () => {
  const broken = '{ "version": 1, "props": { "id-1": { "name": "x", "aim": [[1,2,3]], }, } }\n';
  const t = tempShow({ 'xlights_rgbeffects.xml': '<xrgb/>', [SETTINGS_FILE]: broken });
  const server = await serve(t.dir);
  try {
    const port = (server.address() as AddressInfo).port;
    const fetchFn: FetchLike = (u, i) => fetch(`http://127.0.0.1:${port}${u}`, i);
    const folder = showRouteFolder('/__show/', { fetch: fetchFn });
    const store = new PropSettingsStore(await readSettingsText(folder));
    assert.equal(store.status, 'broken');
    const saver = new SettingsSaver(store, settingsTarget(folder, fetchFn), { delayMs: 5 });
    store.set('id-2', FLOOD);
    await new Promise((r) => setTimeout(r, 30));
    await saver.flush();
    assert.equal(saver.state.state, 'blocked');
    assert.equal(fs.readFileSync(path.join(t.dir, SETTINGS_FILE), 'utf8'), broken);
  } finally {
    await new Promise((r) => server.close(r));
    t.done();
  }
});

test('the dev route sends a small file as a keepalive request, so a save as the page closes lands', async () => {
  const seen: (boolean | undefined)[] = [];
  const fetchFn: FetchLike = async (_u, init) => {
    seen.push(init?.keepalive);
    return new Response(null, { status: 204 });
  };
  const target = settingsTarget(showRouteFolder('/__show/', { fetch: fetchFn }), fetchFn);
  assert.equal(target.kind, 'write');
  if (target.kind !== 'write') return;
  const small = '{"version":1,"props":{}}\n';
  const big = `{"version":1,"pad":"${'x'.repeat(KEEPALIVE_MAX_BYTES)}"}`;
  await target.write(small);
  await target.write(big);
  assert.deepEqual(seen, [true, false]);
  assert.equal(target.survivesUnload?.(small), true);
  assert.equal(target.survivesUnload?.(big), false);
  // Counted in bytes: 30 000 three-byte characters pass 64 KiB.
  assert.equal(target.survivesUnload?.('€'.repeat(30_000)), false);

  // A saver on it is at risk only with a change it could not land as the page goes.
  const timers = manualTimers();
  const store = new PropSettingsStore();
  const saver = new SettingsSaver(store, target, { timers });
  store.set('id-1', FLOOD);
  assert.equal(saver.unsaved, true);
  assert.equal(saver.atRisk, false);
  store.set('id-2', { aim: Array.from({ length: 3000 }, (_, i) => [i, i, i] as [number, number, number]) });
  assert.equal(saver.atRisk, true);
  saver.dispose();
});

// A picked folder's handle with permission calls, writing to a temp folder.
const handleDirs = new WeakMap<WritableDirectoryLike, string>();

function writableHandle(dir: string, permission: { query: PermissionState; request: PermissionState | 'throw' }) {
  const asked: string[] = [];
  const handle: WritableDirectoryLike = {
    async isSameEntry(other) {
      return handleDirs.get(other) === dir;
    },
    async queryPermission() {
      asked.push('query');
      return permission.query;
    },
    async requestPermission() {
      asked.push('request');
      if (permission.request === 'throw') throw new DOMException('needs a user gesture', 'SecurityError');
      permission.query = permission.request;
      return permission.request;
    },
    async getFileHandle(name, options) {
      assert.equal(options.create, true);
      const p = path.join(dir, name);
      return {
        async createWritable() {
          let body = '';
          return {
            async write(data: string) {
              body += data;
            },
            async close() {
              fs.writeFileSync(p, body);
            },
          };
        },
      };
    },
  };
  handleDirs.set(handle, dir);
  return { handle, asked };
}

test('a picked folder is asked for write access once, on the first save', async () => {
  const t = tempShow({});
  try {
    const { handle, asked } = writableHandle(t.dir, { query: 'prompt', request: 'granted' });
    const write = handleWriter(handle);
    await write('{"version":1,"props":{}}\n');
    await write('{"version":1,"props":{"a":{}}}\n');
    assert.deepEqual(asked, ['query', 'request']);
    assert.equal(fs.readFileSync(path.join(t.dir, SETTINGS_FILE), 'utf8'), '{"version":1,"props":{"a":{}}}\n');

    const refused = writableHandle(t.dir, { query: 'prompt', request: 'denied' });
    await assert.rejects(handleWriter(refused.handle)('{}'), (e: unknown) => e instanceof SaveRefused && e.reason === 'denied');
    const noClick = writableHandle(t.dir, { query: 'prompt', request: 'throw' });
    await assert.rejects(handleWriter(noClick.handle)('{}'), (e: unknown) => e instanceof SaveRefused && e.reason === 'needs-gesture');
  } finally {
    t.done();
  }
});

// ------------------------------------------------------------------ the owner: opening another folder

test('one subscription hears the open folder, a switch to another, and nothing from the folder left', () => {
  const timers = manualTimers();
  const owner = new SettingsOwner();
  const heard: (string | null)[] = [];
  owner.subscribe((id) => heard.push(id));
  assert.equal(owner.set('id-1', FLOOD), false); // no folder open
  assert.deepEqual(owner.get('id-1'), {});
  const a = new SettingsSaver(new PropSettingsStore(), { kind: 'write', write: async () => {} }, { timers });
  owner.adopt(a);
  assert.equal(owner.set('id-1', FLOOD), true);
  const b = new SettingsSaver(new PropSettingsStore(GOOD), { kind: 'write', write: async () => {} }, { timers });
  owner.adopt(b);
  assert.deepEqual(owner.get('id-1'), { lamp: 'flood', beamDegrees: 120 });
  owner.set('id-2', FLOOD);
  a.store.set('id-3', FLOOD); // the folder left, if anything still held it
  assert.deepEqual(heard, [null, 'id-1', null, 'id-2']);
  assert.equal(owner.store, b.store);
});

test('changes waiting on a download are kept when another folder opens, until downloaded or discarded', () => {
  const timers = manualTimers();
  const owner = new SettingsOwner();
  let states = 0;
  owner.onState(() => states++);
  const loose = new SettingsSaver(new PropSettingsStore(), { kind: 'download' }, { timers });
  owner.adopt(loose);
  owner.set('id-1', { lamp: 'flood' });
  assert.equal(loose.state.state, 'offer-download');
  assert.equal(owner.atRisk, true);
  const next = new SettingsSaver(new PropSettingsStore(), { kind: 'download' }, { timers });
  owner.adopt(next);
  assert.deepEqual(owner.left(), [loose]);
  assert.equal(loose.state.state, 'offer-download'); // its note stays up
  assert.equal(owner.atRisk, true);
  const text = loose.takeDownload();
  assert.deepEqual(new PropSettingsStore(text).get('id-1'), { lamp: 'flood' });
  assert.deepEqual(owner.left(), []); // downloaded: done with
  assert.equal(owner.atRisk, false);

  // Discarded: let go, and its changes with it.
  next.store.set('id-2', FLOOD);
  owner.adopt(new SettingsSaver(new PropSettingsStore(), { kind: 'download' }, { timers }));
  assert.deepEqual(owner.left(), [next]);
  owner.discard(next);
  assert.deepEqual(owner.left(), []);
  assert.ok(states >= 5);
});

test('changes waiting on a click to allow are kept when another folder opens, and Allow still saves them to their folder', async () => {
  const timers = manualTimers();
  const owner = new SettingsOwner();
  let gesture = false;
  const writes: string[] = [];
  const picked = new SettingsSaver(
    new PropSettingsStore(),
    {
      kind: 'write',
      write: async (t) => {
        if (!gesture) throw new SaveRefused('needs-gesture', 'click');
        writes.push(t);
      },
    },
    { timers },
  );
  owner.adopt(picked);
  owner.set('id-1', FLOOD);
  timers.tick(1000);
  await settle();
  assert.equal(picked.state.state, 'needs-permission');
  assert.equal(owner.atRisk, true);
  await owner.flush(); // what openFolder does first: it cannot write without the click
  assert.equal(writes.length, 0);
  owner.adopt(new SettingsSaver(new PropSettingsStore(), { kind: 'write', write: async () => {} }, { timers }));
  assert.deepEqual(owner.left(), [picked]);
  gesture = true;
  await picked.allow();
  assert.equal(writes.length, 1);
  assert.deepEqual(new PropSettingsStore(writes[0]).get('id-1'), FLOOD);
  assert.deepEqual(owner.left(), []);
});

test('a folder left with a save not yet due still saves it, then is let go; one with nothing to save goes at once', async () => {
  const timers = manualTimers();
  const owner = new SettingsOwner();
  const writes: string[] = [];
  const a = new SettingsSaver(new PropSettingsStore(), { kind: 'write', write: async (t) => void writes.push(t) }, { timers });
  owner.adopt(a);
  owner.set('id-1', FLOOD);
  owner.adopt(new SettingsSaver(new PropSettingsStore(), { kind: 'write', write: async () => {} }, { timers }));
  assert.deepEqual(owner.left(), [a]);
  timers.tick(1000);
  await settle();
  assert.equal(writes.length, 1);
  assert.deepEqual(owner.left(), []);

  // Nothing unsaved, or a file never written over: not held.
  const blocked = new SettingsSaver(new PropSettingsStore('{"version":7}'), { kind: 'download' }, { timers });
  owner.adopt(blocked);
  owner.set('id-1', FLOOD);
  owner.adopt(new SettingsSaver(new PropSettingsStore(), { kind: 'download' }, { timers }));
  assert.deepEqual(owner.left(), []);
});

test('the same folder reopened while Allow is pending keeps its changes; Allow then saves them and later ones', async () => {
  const t = tempShow({ [SETTINGS_FILE]: '{"version":1,"props":{"id-0":{"name":"z","lamp":"flood"}}}\n' });
  try {
    // One folder picked twice gives two handles to the same entry.
    const perm = { query: 'prompt' as PermissionState, request: 'throw' as PermissionState | 'throw' };
    const first = writableHandle(t.dir, perm).handle;
    const again = writableHandle(t.dir, perm).handle;
    const other = writableHandle(os.tmpdir(), perm).handle;
    const folderOf = (h: WritableDirectoryLike): ShowFolder => ({ ...directoryHandleFolder(nodeDirectoryHandle(t.dir)), writable: h });
    assert.equal(await sameShowFolder(folderOf(first), folderOf(again)), true);
    assert.equal(await sameShowFolder(folderOf(first), folderOf(other)), false);
    assert.equal(await sameShowFolder(folderOf(first), directoryHandleFolder(nodeDirectoryHandle(t.dir))), false); // dropped: no handle
    assert.equal(await sameShowFolder(showRouteFolder('/__show/'), showRouteFolder('/__show/')), true);
    assert.equal(await sameShowFolder(showRouteFolder('/__show/'), folderOf(first)), false);

    // What openFolder does: the saver is kept when the folder is the same and it has changes to save.
    const timers = manualTimers();
    const owner = new SettingsOwner();
    const folder = folderOf(first);
    const saver = new SettingsSaver(new PropSettingsStore(await readSettingsText(folder)), settingsTarget(folder), { timers });
    owner.adopt(saver);
    owner.set('id-1', FLOOD);
    timers.tick(1000);
    await settle();
    assert.equal(saver.state.state, 'needs-permission');
    await owner.flush();
    const reopened = folderOf(again);
    const keep = saver.unsaved && (await sameShowFolder(folder, reopened));
    assert.equal(keep, true);
    owner.adopt(keep ? saver : new SettingsSaver(new PropSettingsStore(await readSettingsText(reopened)), settingsTarget(reopened), { timers }));
    assert.deepEqual(owner.left(), []);
    perm.request = 'granted';
    await saver.allow(); // the click
    owner.set('id-2', { lamp: 'flood' });
    timers.tick(1000);
    await settle();
    await settle();
    const onDisk = new PropSettingsStore(fs.readFileSync(path.join(t.dir, SETTINGS_FILE), 'utf8'));
    assert.deepEqual(onDisk.ids(), ['id-0', 'id-1', 'id-2']);
    assert.deepEqual(onDisk.get('id-1'), FLOOD);
  } finally {
    t.done();
  }
});

test('only the dev route and a picked folder are written; a dropped folder or loose files get the download', () => {
  const picked = { ...directoryHandleFolder(nodeDirectoryHandle(os.tmpdir())), writable: writableHandle(os.tmpdir(), { query: 'granted', request: 'granted' }).handle };
  assert.equal(settingsTarget(picked).kind, 'write');
  assert.equal(settingsTarget(showRouteFolder('/__show/')).kind, 'write');
  assert.equal(settingsTarget(directoryHandleFolder(nodeDirectoryHandle(os.tmpdir()))).kind, 'download');
  assert.equal(settingsTarget(filesFolder([new File(['x'], 'a.fseq')])).kind, 'download');
});
