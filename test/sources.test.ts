// ShowSource (src/web/sources): one synthetic show folder pushed through all
// four ways in (directory handle, webkit entries, plain files, the /__show/
// route over a fake fetch and over the real route middleware), then opened as
// it is through fzstd. When XLWV_SHOW names a show folder, the catalogue runs
// over it through a node:fs handle adapter and over the real route, and one
// sequence is opened as-is and checked against its prepared uncompressed copy.
// Only counts are printed for the real folder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import type { AddressInfo } from 'node:net';
import { buildV2, makeFrames, text } from './fixtures/make.ts';
import { nodeDirectoryHandle } from './fixtures/fs-handle.ts';
import type { HandleStats } from './fixtures/fs-handle.ts';
import { openFseq } from '../src/core/fseq.ts';
import { buildShow, loadShowLayout } from '../src/core/show.ts';
import { showPathCandidates } from '../src/web/player.ts';
import { nodeDecoder } from '../src/node/decoder.ts';
import { openFileAccess } from '../src/node/file.ts';
import { createShowMiddleware, listShow } from '../tools/show-route.ts';
import {
  MAX_DEPTH,
  ShowSourceError,
  catalogueShow,
  directoryEntryFolder,
  directoryHandleFolder,
  filesFolder,
  findFile,
  httpAccess,
  matchSongs,
  memoryFolder,
  openSequence,
  openShowRoute,
  pickShowFolder,
  readSettingsText,
  sameShowFolder,
  settingsTarget,
  showRouteFolder,
  takeDrop,
  walkFolder,
} from '../src/web/sources/index.ts';
import type { Catalogue, DirectoryEntryLike, DirectoryHandleLike, FetchLike, ShowFolder } from '../src/web/sources/index.ts';
import type { DropItemLike } from '../src/web/sources/browser.ts';

// ------------------------------------------------------------------ the synthetic show

type Tree = Map<string, Uint8Array>; // '/'-separated path -> bytes

const enc = (s: string): Uint8Array => new TextEncoder().encode(s);

const FOLDER_LAYOUT = `<?xml version="1.0" encoding="UTF-8"?>
<!-- the folder's layout -->
<xrgb from="folder"><models/>
<view_objects>
  <view_object name="House" DisplayAs="Mesh" Active="1" ObjFile="/Users/someone/MyShow/house.obj/model.obj"/>
  <view_object name="Off" DisplayAs="Mesh" Active="0" ObjFile="/Users/someone/MyShow/other.obj"/>
</view_objects></xrgb>`;
const EMBEDDED_LAYOUT = `<xrgb from="embedded"><models/><view_objects>
  <view_object name="Shed" DisplayAs="Mesh" ObjFile="C:\\Shows\\Shed\\shed.obj"/></view_objects></xrgb>`;
const FOLDER_NETWORKS = '<Networks from="folder"/>';
const EMBEDDED_NETWORKS = '<Networks from="embedded"/>';
const EMBEDDED_XSQ = '<xsequence from="embedded"/>';

// Bytes zstd cannot shrink much, so the big sequence stays big on disk.
function noisyFrames(count: number, channels: number, seed: number): Uint8Array[] {
  let x = seed >>> 0;
  return Array.from({ length: count }, () => {
    const f = new Uint8Array(channels);
    for (let i = 0; i < channels; i++) {
      x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
      f[i] = x >>> 24;
    }
    return f;
  });
}

function sequence(frames: Uint8Array[], channels: number, mf: string | undefined, blockFrames: number): Uint8Array {
  const blocks: number[] = [];
  for (let left = frames.length; left > 0; left -= blockFrames) blocks.push(Math.min(blockFrames, left));
  const vhs = [
    ...(mf !== undefined ? [{ code: 'mf', data: text(mf) }] : []),
    { code: 'sp', data: text('xLights test') },
    { code: 'XR', data: zlib.zstdCompressSync(text(EMBEDDED_LAYOUT)), extended: true },
    { code: 'XN', data: zlib.zstdCompressSync(text(EMBEDDED_NETWORKS)), extended: true },
    { code: 'XS', data: zlib.zstdCompressSync(text(EMBEDDED_XSQ)), extended: true },
  ];
  return buildV2({ minor: 2, channelCount: channels, frames, compression: 'zstd', blockFrames: blocks, variableHeaders: vhs }).bytes;
}

const MAIN_FRAMES = noisyFrames(4000, 1000, 7);
const MAIN = sequence(MAIN_FRAMES, 1000, 'C:\\Users\\someone\\Music\\SONG ONE.mp3', 20);
const SMALL_FRAMES = makeFrames(30, 60, 3);
const small = (mf: string | undefined): Uint8Array => sequence(SMALL_FRAMES, 60, mf, 8);

function showTree(): Tree {
  return new Map<string, Uint8Array>([
    ['xlights_rgbeffects.xml', enc(FOLDER_LAYOUT)],
    ['xlights_networks.xml', enc(FOLDER_NETWORKS)],
    ['Song One.mp3', enc('ID3 song one')],
    ['Audio/two.MP3', enc('ID3 song two')],
    ['Sequences/Song One.fseq', MAIN],
    ['Sequences/Song One.xsq', enc('<xsequence from="folder"/>')],
    ['Sequences/Old/Two.fseq', small('D:\\music\\Two.mp3')],
    ['Sequences/Three.fseq', small('/Users/someone/Music/Gone.mp3')],
    ['Anim.fseq', small(undefined)],
    ['house.obj/model.obj', enc('mtllib model.mtl\nv 0 0 0\n')],
    ['house.obj/model.mtl', enc('newmtl a\nmap_Kd tex/wood.png\n')],
    ['house.obj/tex/wood.png', enc('PNG wood')],
    ['Backup/Song One.fseq', small(undefined)],
    ['RenderCache/R.fseq', small(undefined)],
    ['Sequences/backup/Copy.fseq', small(undefined)],
    ['.hidden/Z.fseq', small(undefined)],
    ['._Anim.fseq', enc('AppleDouble')],
    ['a/b/c/d/Deep.fseq', small(undefined)],
    ['a/b/c/d/e/Deeper.fseq', small(undefined)],
  ]);
}

const EXPECTED_SEQUENCES = ['Anim.fseq', 'Sequences/Old/Two.fseq', 'Sequences/Song One.fseq', 'Sequences/Three.fseq', 'a/b/c/d/Deep.fseq'];

// ------------------------------------------------------------------ fakes over the tree

function childrenOf(tree: Tree, dir: string): Map<string, 'file' | 'directory'> {
  const out = new Map<string, 'file' | 'directory'>();
  const prefix = dir === '' ? '' : `${dir}/`;
  for (const p of tree.keys()) {
    if (!p.startsWith(prefix)) continue;
    const rest = p.slice(prefix.length).split('/');
    out.set(rest[0], rest.length === 1 ? 'file' : 'directory');
  }
  return out;
}

function fileOf(tree: Tree, p: string): File {
  return new File([tree.get(p) as Uint8Array], p.split('/').pop() as string);
}

interface FakeStats {
  listings: number;
  getFile: number;
}

function fakeHandle(tree: Tree, dir: string, name: string, stats: FakeStats): DirectoryHandleLike {
  const kids = (): Map<string, 'file' | 'directory'> => childrenOf(tree, dir);
  const join = (n: string): string => (dir === '' ? n : `${dir}/${n}`);
  const fileHandle = (n: string) => ({
    kind: 'file' as const,
    name: n,
    getFile: async () => {
      stats.getFile++;
      return fileOf(tree, join(n));
    },
  });
  return {
    kind: 'directory',
    name,
    async *values() {
      stats.listings++;
      for (const [n, k] of kids()) yield k === 'directory' ? fakeHandle(tree, join(n), n, stats) : fileHandle(n);
    },
    async getDirectoryHandle(n) {
      const k = kids().get(n);
      if (k === undefined) throw new DOMException(n, 'NotFoundError');
      if (k !== 'directory') throw new DOMException(n, 'TypeMismatchError');
      return fakeHandle(tree, join(n), n, stats);
    },
    async getFileHandle(n) {
      const k = kids().get(n);
      if (k === undefined) throw new DOMException(n, 'NotFoundError');
      if (k !== 'file') throw new DOMException(n, 'TypeMismatchError');
      return fileHandle(n);
    },
  };
}

// webkitGetAsEntry entries; readEntries hands out two at a time, as Chrome
// hands out batches, then an empty batch.
function fakeEntry(tree: Tree, dir: string, name: string): DirectoryEntryLike {
  const join = (n: string): string => (dir === '' ? n : `${dir}/${n}`);
  return {
    isFile: false,
    isDirectory: true,
    name,
    createReader() {
      const all = [...childrenOf(tree, dir)].map(([n, k]) =>
        k === 'directory'
          ? fakeEntry(tree, join(n), n)
          : { isFile: true, isDirectory: false, name: n, file: (ok: (f: File) => void) => setTimeout(() => ok(fileOf(tree, join(n))), 0) },
      );
      let at = 0;
      return {
        readEntries(ok: (e: typeof all) => void) {
          const batch = all.slice(at, at + 2);
          at += batch.length;
          setTimeout(() => ok(batch), 0);
        },
      };
    },
  };
}

function treeFiles(tree: Tree, rootName: string): File[] {
  return [...tree.keys()].map((p) => {
    const f = fileOf(tree, p);
    Object.defineProperty(f, 'webkitRelativePath', { value: `${rootName}/${p}` });
    return f;
  });
}

// The show route's index rule (tools/show-route.ts listShow) over the tree.
function indexOf(tree: Tree): { path: string; size: number; mtime: number }[] {
  const out: { path: string; size: number; mtime: number }[] = [];
  for (const [p, b] of [...tree].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    const parts = p.split('/');
    if (parts.some((s) => s.startsWith('.'))) continue;
    if (parts.slice(0, -1).some((s) => s === 'Backup' || s === 'RenderCache')) continue;
    if (parts.length - 1 > MAX_DEPTH) continue;
    out.push({ path: p, size: b.length, mtime: 0 });
  }
  return out;
}

interface FetchLog {
  requests: { url: string; range?: string; status: number; bytes: number }[];
}

// A fetch that answers as tools/show-route.ts does: 206 with Content-Range,
// 416, 404, percent-decoded paths. ignoreRanges answers 200 with everything.
function fakeFetch(tree: Tree, log: FetchLog, opts: { available?: boolean; ignoreRanges?: boolean } = {}): FetchLike {
  return async (url, init) => {
    const u = new URL(url, 'http://127.0.0.1');
    const rel = decodeURIComponent(u.pathname.replace(/^\/__show\//, ''));
    const range = init?.headers?.Range;
    const send = (status: number, body: Uint8Array | string, headers: Record<string, string> = {}): Response => {
      const bytes = typeof body === 'string' ? enc(body) : body;
      log.requests.push({ url: rel, range, status, bytes: bytes.length });
      return new Response(status === 204 ? null : (bytes as BodyInit), { status, headers });
    };
    if (rel === '__info.json') return send(200, JSON.stringify({ available: opts.available ?? true }), { 'Content-Type': 'application/json' });
    if (rel === '__index.json') return send(200, JSON.stringify({ files: indexOf(tree) }));
    const b = tree.get(rel);
    if (!b) return send(404, 'not found\n');
    if (range && !opts.ignoreRanges) {
      const m = /^bytes=(\d+)-(\d+)$/.exec(range) as RegExpExecArray;
      const start = Number(m[1]);
      const end = Math.min(b.length - 1, Number(m[2]));
      if (start > end) return send(416, '', { 'Content-Range': `bytes */${b.length}` });
      return send(206, b.slice(start, end + 1), { 'Content-Range': `bytes ${start}-${end}/${b.length}` });
    }
    return send(200, b);
  };
}

function backends(tree: Tree): [string, ShowFolder][] {
  return [
    ['directory handle', directoryHandleFolder(fakeHandle(tree, '', 'MyShow', { listings: 0, getFile: 0 }))],
    ['webkit entry', directoryEntryFolder(fakeEntry(tree, '', 'MyShow'))],
    ['files with webkitRelativePath', filesFolder(treeFiles(tree, 'MyShow'))],
    ['show route', showRouteFolder('/__show/', { fetch: fakeFetch(tree, { requests: [] }) })],
  ];
}

function summary(cat: Catalogue): unknown {
  return {
    sequences: cat.sequences.map((s) => ({ path: s.path, name: s.name, title: s.title, folder: s.folder, size: s.size, song: s.song, info: s.info })),
    rgbeffects: cat.rgbeffects,
    networks: cat.networks,
    files: cat.files.map((f) => f.path),
  };
}

function same(a: Uint8Array, b: Uint8Array, msg: string): void {
  assert.equal(a.length, b.length, `${msg}: length`);
  assert.ok(Buffer.from(a).equals(Buffer.from(b)), `${msg}: bytes`);
}

// ------------------------------------------------------------------ catalogue

test('the catalogue is the same through every way in: skips Backup, RenderCache, dot-names, below depth 4; matches songs', async () => {
  const tree = showTree();
  const results: [string, unknown][] = [];
  for (const [name, folder] of backends(tree)) results.push([name, summary(await catalogueShow(folder))]);
  const first = results[0][1] as { sequences: { path: string; song: unknown; size: number; info: unknown }[]; rgbeffects: string; networks: string };
  for (const [name, s] of results.slice(1)) assert.deepEqual(s, first, `${name} equals the directory handle`);

  assert.deepEqual(first.sequences.map((s) => s.path), EXPECTED_SEQUENCES);
  assert.equal(first.rgbeffects, 'xlights_rgbeffects.xml');
  assert.equal(first.networks, 'xlights_networks.xml');
  const song = Object.fromEntries(first.sequences.map((s) => [s.path, s.song]));
  assert.deepEqual(song['Sequences/Song One.fseq'], { status: 'found', path: 'Song One.mp3', mediaFile: 'C:\\Users\\someone\\Music\\SONG ONE.mp3' });
  assert.deepEqual(song['Sequences/Old/Two.fseq'], { status: 'found', path: 'Audio/two.MP3', mediaFile: 'D:\\music\\Two.mp3' });
  assert.deepEqual(song['Sequences/Three.fseq'], { status: 'missing', mediaFile: '/Users/someone/Music/Gone.mp3' });
  assert.deepEqual(song['Anim.fseq'], { status: 'none' });
  const main = first.sequences.find((s) => s.path === 'Sequences/Song One.fseq');
  assert.equal(main?.size, MAIN.length);
  assert.deepEqual(main?.info, { version: '2.2', frameCount: 4000, stepMs: 50, compression: 'zstd', seconds: 200 });
});

test('walking lists folders and opens only the .fseq files (lazy)', async () => {
  const tree = showTree();
  const stats = { listings: 0, getFile: 0 };
  const cat = await catalogueShow(directoryHandleFolder(fakeHandle(tree, '', 'MyShow', stats)), { songs: false });
  assert.ok(cat.sequences.every((s) => s.song.status === 'unchecked'));
  // Root, Audio, Sequences, Sequences/Old, house.obj, house.obj/tex, a, a/b, a/b/c, a/b/c/d: never Backup,
  // RenderCache, Sequences/backup, .hidden or a/b/c/d/e.
  assert.equal(stats.listings, 10);
  assert.equal(stats.getFile, EXPECTED_SEQUENCES.length, 'one getFile per sequence, for its size');
  let seen = 0;
  await matchSongs(cat, () => seen++);
  assert.equal(seen, EXPECTED_SEQUENCES.length);
  assert.equal(cat.sequences.find((s) => s.title === 'Three')?.song.status, 'missing');
});

test('findFile matches each segment exactly, then without case, and never climbs out', async () => {
  const folder = directoryHandleFolder(fakeHandle(showTree(), '', 'MyShow', { listings: 0, getFile: 0 }));
  assert.equal((await findFile(folder, 'HOUSE.OBJ/Tex/WOOD.png'))?.path, 'house.obj/tex/wood.png');
  assert.equal((await findFile(folder, 'house.obj\\model.mtl'))?.path, 'house.obj/model.mtl');
  assert.equal(await findFile(folder, '../secret'), undefined);
  assert.equal(await findFile(folder, 'house.obj'), undefined, 'a folder is not a file');
  assert.equal(await findFile(folder, 'Sequences/nope.fseq'), undefined);
});

// ------------------------------------------------------------------ opening a sequence

test('a zstd sequence opens as it is: folder layout, networks, .xsq, song, mesh and resolver', async () => {
  for (const [name, folder] of backends(showTree())) {
    const cat = await catalogueShow(folder);
    const o = await openSequence(cat, 'Sequences/Song One.fseq');
    assert.equal(o.fseq.info.compression, 'zstd', name);
    for (const n of [0, 19, 20, 1234, 3999]) same(await o.fseq.readFrame(n), MAIN_FRAMES[n], `${name} frame ${n}`);
    assert.equal(o.layoutFrom, 'folder');
    assert.equal(o.networksFrom, 'folder');
    assert.equal(o.xsqFrom, 'folder');
    assert.equal(await o.inputs.rgbeffects?.text(), FOLDER_LAYOUT);
    assert.equal(await o.inputs.networks?.text(), FOLDER_NETWORKS);
    assert.equal(await o.inputs.xsq?.text(), '<xsequence from="folder"/>');
    assert.equal(await o.inputs.audio?.text(), 'ID3 song one');
    assert.deepEqual(o.meshes, [{ name: 'House', objFile: '/Users/someone/MyShow/house.obj/model.obj', path: 'house.obj/model.obj' }]);
    assert.deepEqual(o.problems, []);
    assert.deepEqual(o.inputs.notes, []);
    assert.equal(o.inputs.label, 'Song One');
    assert.deepEqual(o.inputs.sequence, { name: 'Song One.fseq', size: MAIN.length });
    assert.equal(o.inputs.fseq, o.fseq);
    const resolve = o.inputs.resolve as (p: string) => Promise<Blob | undefined>;
    // The player's candidates for the ObjFile, longest first (player.ts showPathCandidates).
    assert.equal(await (await resolve('someone/MyShow/house.obj/model.obj'))?.text(), 'mtllib model.mtl\nv 0 0 0\n', `${name} mesh by its saved path`);
    assert.equal(await (await resolve('model.obj'))?.text(), 'mtllib model.mtl\nv 0 0 0\n');
    let first: Blob | undefined;
    for (const c of showPathCandidates(o.meshes[0].objFile)) if ((first = await resolve(c))) break;
    assert.equal(await first?.text(), 'mtllib model.mtl\nv 0 0 0\n', `${name}: the player's first candidate hit is the mesh`);
    assert.equal(await (await resolve('model.mtl'))?.text(), 'newmtl a\nmap_Kd tex/wood.png\n', 'the .mtl beside the .obj');
    assert.equal(await (await resolve('tex/wood.png'))?.text(), 'PNG wood', 'a texture relative to the .obj');
    assert.equal(await (await resolve('HOUSE.OBJ/TEX/WOOD.PNG'))?.text(), 'PNG wood', 'root-relative, any case');
    assert.equal(await (await resolve('two.mp3'))?.text(), 'ID3 song two', 'a bare name anywhere');
    assert.equal(await resolve('Elsewhere/two.mp3'), undefined, 'a path with folders is not guessed by name');
    assert.equal(await resolve('nothing.png'), undefined);
  }
});

test('a single .fseq: embedded layout, networks and .xsq; song and mesh not found are said, not fatal', async () => {
  const tree = showTree();
  const folder = filesFolder([fileOf(tree, 'Sequences/Three.fseq')]);
  const cat = await catalogueShow(folder);
  assert.deepEqual(cat.sequences.map((s) => s.path), ['Three.fseq']);
  const o = await openSequence(cat, cat.sequences[0]);
  assert.equal(o.layoutFrom, 'embedded');
  assert.equal(o.networksFrom, 'embedded');
  assert.equal(o.xsqFrom, 'embedded');
  assert.equal(await o.inputs.rgbeffects?.text(), EMBEDDED_LAYOUT);
  assert.equal(await o.inputs.networks?.text(), EMBEDDED_NETWORKS);
  assert.equal(await o.inputs.xsq?.text(), EMBEDDED_XSQ);
  assert.equal(o.inputs.audio, undefined);
  assert.deepEqual(o.song, { status: 'missing', mediaFile: '/Users/someone/Music/Gone.mp3' });
  assert.deepEqual(
    o.problems.map((p) => p.code),
    ['song-not-found', 'mesh-not-found'],
  );
  assert.match(o.problems[0].message, /Gone\.mp3.*plays silently/);
  assert.match(o.problems[1].message, /"Shed" needs shed\.obj.*not drawn/);
  assert.deepEqual(o.inputs.notes, o.problems.map((p) => p.message));
  for (const n of [0, 7, 8, 29]) same(await o.fseq.readFrame(n), SMALL_FRAMES[n], `frame ${n}`);
});

test('loose files: the XMLs are known by their root element, the one song and the one .obj are used whatever their names', async () => {
  const tree = showTree();
  const files = [
    fileOf(tree, 'Sequences/Three.fseq'),
    new File([FOLDER_LAYOUT], 'layout copy.xml'),
    new File([FOLDER_NETWORKS], 'nets.xml'),
    new File(['ID3 picked'], 'picked.mp3'),
    new File(['o'], 'house-mesh.obj'),
  ];
  const cat = await catalogueShow(filesFolder(files));
  const o = await openSequence(cat, cat.sequences[0]);
  assert.equal(o.layoutFrom, 'folder');
  assert.equal(o.networksFrom, 'folder');
  assert.equal(await o.inputs.rgbeffects?.text(), FOLDER_LAYOUT);
  assert.equal(await o.inputs.audio?.text(), 'ID3 picked');
  assert.deepEqual(o.meshes.map((m) => m.path), ['house-mesh.obj']);
  assert.deepEqual(o.problems.map((p) => p.code), ['song-guessed', 'mesh-guessed']);
});

test('errors say what is wrong: no sequences, too new, too old, not an fseq, no layout', async () => {
  const empty = filesFolder([new File(['x'], 'readme.txt')]);
  await assert.rejects(catalogueShow(empty), (e: unknown) => e instanceof ShowSourceError && e.code === 'no-sequences' && /No sequences \(\.fseq\) found/.test(e.message));
  const onlyBackup = directoryHandleFolder(fakeHandle(new Map([['Backup/a.fseq', small(undefined)]]), '', 'S', { listings: 0, getFile: 0 }));
  await assert.rejects(catalogueShow(onlyBackup), (e: unknown) => e instanceof ShowSourceError && e.code === 'no-sequences');

  const withVersion = (major: number): File => {
    const b = small(undefined).slice();
    b[7] = major;
    return new File([b], `v${major}.fseq`);
  };
  for (const [file, code, re] of [
    [withVersion(3), 'sequence-too-new', /fseq version 3\.2, newer than this viewer reads/],
    [withVersion(0), 'sequence-too-old', /fseq version 0\.2, older than any xLights writes/],
    [new File(['not a sequence at all'], 'junk.fseq'), 'not-a-sequence', /not an xLights sequence/],
  ] as const) {
    const cat = await catalogueShow(filesFolder([file]));
    assert.equal(cat.sequences[0].song.status, 'unreadable', 'the catalogue lists it and says it cannot be read');
    await assert.rejects(openSequence(cat, cat.sequences[0]), (e: unknown) => e instanceof ShowSourceError && e.code === code && re.test(e.message));
  }

  // No embedded layout and none beside it.
  const bare = buildV2({ channelCount: 6, frames: makeFrames(2, 6), compression: 'zstd' }).bytes;
  const cat = await catalogueShow(filesFolder([new File([bare as BlobPart], 'bare.fseq')]));
  await assert.rejects(openSequence(cat, cat.sequences[0]), (e: unknown) => e instanceof ShowSourceError && e.code === 'no-layout');
});

// ------------------------------------------------------------------ HTTP

test('over HTTP the sequence is read by ranges: open plus frames fetch a small part of it', async () => {
  const tree = showTree();
  const log: FetchLog = { requests: [] };
  const folder = await openShowRoute('/__show/', { fetch: fakeFetch(tree, log) });
  assert.ok(folder);
  const cat = await catalogueShow(folder);
  const seq = (): FetchLog['requests'] => log.requests.filter((r) => r.url === 'Sequences/Song One.fseq');
  const catalogueBytes = seq().reduce((s, r) => s + r.bytes, 0);
  assert.equal(seq().length, 1, 'the catalogue reads the header in one request');
  assert.ok(catalogueBytes <= 64 * 1024, `header read ${catalogueBytes} bytes`);
  log.requests.length = 0;

  const o = await openSequence(cat, 'Sequences/Song One.fseq');
  for (const n of [0, 1, 19, 2000, 2001]) same(await o.fseq.readFrame(n), MAIN_FRAMES[n], `frame ${n}`);
  const reqs = seq();
  const bytes = reqs.reduce((s, r) => s + r.bytes, 0);
  assert.ok(reqs.every((r) => r.status === 206 && r.range !== undefined), 'only range requests');
  assert.ok(bytes < MAIN.length / 4, `fetched ${bytes} of ${MAIN.length} bytes`);
  // Frames 0, 1 and 19 share a chunk; asking again fetches nothing.
  const before = reqs.length;
  same(await o.fseq.readFrame(5), MAIN_FRAMES[5], 'frame 5');
  assert.equal(seq().length, before, 'served from the read-ahead');
});

test('httpAccess: reads across chunks, dedupes in-flight ranges, refuses a server that ignores ranges', async () => {
  const bytes = noisyFrames(1, 100_000, 9)[0];
  const tree: Tree = new Map([['f.bin', bytes]]);
  const log: FetchLog = { requests: [] };
  const a = httpAccess('/__show/f.bin', bytes.length, { fetch: fakeFetch(tree, log), chunkBytes: 4096, maxChunks: 4 });
  same(await a.read(4000, 10_000), bytes.subarray(4000, 14_000), 'across four chunks');
  assert.equal(log.requests.length, 1, 'one range for the missing run');
  same(await a.read(99_990, 100), bytes.subarray(99_990), 'clamped at the end');
  assert.equal((await a.read(200_000, 10)).length, 0);
  log.requests.length = 0;
  const [x, y] = await Promise.all([a.read(50_000, 10), a.read(50_005, 10)]);
  same(x, bytes.subarray(50_000, 50_010), 'x');
  same(y, bytes.subarray(50_005, 50_015), 'y');
  assert.equal(log.requests.length, 1, 'two reads of one chunk in flight share a request');

  const refuse = httpAccess('/__show/f.bin', bytes.length, { fetch: fakeFetch(tree, { requests: [] }, { ignoreRanges: true }) });
  await assert.rejects(refuse.read(0, 10), /ignored the byte range/);
  const gone = httpAccess('/__show/missing.bin', 10, { fetch: fakeFetch(tree, { requests: [] }) });
  await assert.rejects(gone.read(0, 10), /the file is gone/);
});

test('openShowRoute: undefined when the server has no show or is not the route', async () => {
  assert.equal(await openShowRoute('/__show/', { fetch: fakeFetch(new Map(), { requests: [] }, { available: false }) }), undefined);
  const html: FetchLike = async () => new Response('<!doctype html><html></html>', { status: 200 });
  assert.equal(await openShowRoute('/__show/', { fetch: html }), undefined);
  const down: FetchLike = async () => {
    throw new TypeError('fetch failed');
  };
  assert.equal(await openShowRoute('/__show/', { fetch: down }), undefined);
});

// The real route middleware on an ephemeral 127.0.0.1 port, closed after fn.
// fetchCounted is the global fetch, logging each answer's status and body size.
async function withRoute<T>(dir: string, fn: (base: string, log: FetchLog, fetchCounted: FetchLike) => Promise<T>): Promise<T> {
  const mw = createShowMiddleware(dir);
  const server = http.createServer((req, res) =>
    mw(req, res, () => {
      res.statusCode = 404;
      res.end();
    }),
  );
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const port = (server.address() as AddressInfo).port;
  const log: FetchLog = { requests: [] };
  const fetchCounted: FetchLike = async (url, init) => {
    const res = await fetch(url, init);
    const body = new Uint8Array(await res.arrayBuffer());
    log.requests.push({ url: decodeURIComponent(new URL(url).pathname), range: init?.headers?.Range, status: res.status, bytes: body.length });
    return new Response(body, { status: res.status, headers: res.headers });
  };
  try {
    return await fn(`http://127.0.0.1:${port}/__show/`, log, fetchCounted);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((ok) => server.close(() => ok()));
  }
}

test('the real show route middleware: same catalogue as the directory handle, frames by range', async () => {
  const tree = showTree();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xlwv-sources-'));
  try {
    for (const [p, b] of tree) {
      fs.mkdirSync(path.join(dir, path.dirname(p)), { recursive: true });
      fs.writeFileSync(path.join(dir, p), b);
    }
    // The route's own index follows the same rules as the fake's.
    assert.deepEqual((await listShow(dir)).map((e) => e.path), indexOf(tree).map((e) => e.path));
    const viaHandle = summary(await catalogueShow(directoryHandleFolder(fakeHandle(tree, '', 'MyShow', { listings: 0, getFile: 0 }))));
    await withRoute(dir, async (base, log, fetchCounted) => {
      const folder = await openShowRoute(base, { fetch: (u, i) => fetch(u, i) });
      assert.ok(folder);
      assert.deepEqual(summary(await catalogueShow(folder)), viaHandle);
      const cat = await catalogueShow(showRouteFolder(base, { fetch: fetchCounted }), { songs: false });
      log.requests.length = 0;
      const o = await openSequence(cat, 'Sequences/Song One.fseq');
      for (const n of [0, 2500, 3999]) same(await o.fseq.readFrame(n), MAIN_FRAMES[n], `frame ${n}`);
      const seqReqs = log.requests.filter((r) => r.url.endsWith('/Sequences/Song One.fseq'));
      assert.ok(seqReqs.every((r) => r.status === 206), 'the real route answers ranges with 206');
      const seqBytes = seqReqs.reduce((s, r) => s + r.bytes, 0);
      assert.ok(seqBytes > 0 && seqBytes < MAIN.length / 3, `fetched ${seqBytes} of ${MAIN.length}`);
      assert.equal(await o.inputs.audio?.text(), 'ID3 song one');
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ------------------------------------------------------------------ drop and picker

// DataTransfer items that, like the browser's, stop working once the drop
// handler has returned.
function dropOf(items: Omit<DropItemLike, 'kind'>[]): { dt: { items: DropItemLike[] }; end: () => void } {
  let alive = true;
  const guard = <A extends unknown[], R>(fn: ((...a: A) => R) | undefined): ((...a: A) => R) | undefined =>
    fn &&
    ((...a: A): R => {
      if (!alive) throw new DOMException('the drag data store is gone', 'InvalidStateError');
      return fn(...a);
    });
  return {
    dt: {
      items: items.map((it) => ({
        kind: 'file',
        getAsFile: guard(it.getAsFile.bind(it)) as () => File | null,
        webkitGetAsEntry: guard(it.webkitGetAsEntry?.bind(it)),
        getAsFileSystemHandle: guard(it.getAsFileSystemHandle?.bind(it)),
      })),
    },
    end: () => {
      alive = false;
    },
  };
}

test('a dropped folder is taken synchronously: through getAsFileSystemHandle, else webkitGetAsEntry; loose files as files', async () => {
  const tree = showTree();
  const dirFile = new File([], 'MyShow');

  const a = dropOf([{ getAsFile: () => dirFile, getAsFileSystemHandle: async () => fakeHandle(tree, '', 'MyShow', { listings: 0, getFile: 0 }), webkitGetAsEntry: () => fakeEntry(tree, '', 'MyShow') }]);
  const pa = takeDrop(a.dt);
  a.end();
  const fa = await pa;
  assert.equal(fa?.kind, 'directory');
  assert.deepEqual((await catalogueShow(fa as ShowFolder, { songs: false })).sequences.map((s) => s.path), EXPECTED_SEQUENCES);

  const b = dropOf([{ getAsFile: () => dirFile, webkitGetAsEntry: () => fakeEntry(tree, '', 'MyShow') }]);
  const pb = takeDrop(b.dt);
  b.end();
  const fb = await pb;
  assert.equal(fb?.kind, 'entry');
  assert.deepEqual((await catalogueShow(fb as ShowFolder, { songs: false })).sequences.map((s) => s.path), EXPECTED_SEQUENCES);

  const seq = fileOf(tree, 'Sequences/Three.fseq');
  const c = dropOf([{ getAsFile: () => seq, webkitGetAsEntry: () => ({ isFile: true, isDirectory: false, name: seq.name }) }]);
  const pc = takeDrop(c.dt);
  c.end();
  const fc = await pc;
  assert.equal(fc?.kind, 'files');
  assert.deepEqual((await catalogueShow(fc as ShowFolder)).sequences.map((s) => s.path), ['Three.fseq']);

  const two = dropOf([
    { getAsFile: () => dirFile, webkitGetAsEntry: () => fakeEntry(tree, '', 'A') },
    { getAsFile: () => dirFile, webkitGetAsEntry: () => fakeEntry(tree, '', 'B') },
  ]);
  const p2 = takeDrop(two.dt);
  two.end();
  await assert.rejects(p2, (e: unknown) => e instanceof ShowSourceError && e.code === 'one-folder');

  assert.equal(await takeDrop({ items: [] }), undefined);
});

test('memoryFolder: lists and reads its map, folders from the paths; the settings file writes back into it', async () => {
  const files = new Map<string, Blob>([
    ['xlights_rgbeffects.xml', new Blob(['<xrgb/>'])],
    ['Sequences/One.fseq', new Blob([new Uint8Array(8)])],
    ['Sequences/Old/Two.fseq', new Blob([new Uint8Array(4)])],
  ]);
  const folder = memoryFolder('Made', files);
  assert.equal(folder.kind, 'files');
  assert.equal(folder.name, 'Made');
  assert.deepEqual(
    (await folder.list(''))?.map((e) => `${e.kind} ${e.name}`).sort(),
    ['directory Sequences', 'file xlights_rgbeffects.xml'],
  );
  assert.deepEqual(
    (await folder.list('Sequences'))?.map((e) => `${e.kind} ${e.name}`).sort(),
    ['directory Old', 'file One.fseq'],
  );
  assert.equal(await folder.list('Nowhere'), undefined);
  assert.deepEqual(
    (await walkFolder(folder)).map((f) => f.path),
    ['Sequences/Old/Two.fseq', 'Sequences/One.fseq', 'xlights_rgbeffects.xml'],
  );
  const one = await folder.file('Sequences/One.fseq');
  assert.equal(one?.size, 8);
  assert.equal(one?.name, 'One.fseq');
  assert.equal(await folder.file('Sequences/None.fseq'), undefined);
  assert.equal(await folder.file('../xlights_rgbeffects.xml'), undefined);

  // The settings file: none yet, then written through the writable, read back.
  assert.equal(await readSettingsText(folder), undefined);
  const target = settingsTarget(folder);
  assert.equal(target.kind, 'write');
  assert.ok(target.kind === 'write' && target.write && target.read);
  assert.equal(await target.read(), undefined, 'no file yet: the reader says so, not an error');
  await target.write('{"version":1,"props":{}}\n');
  assert.equal(await readSettingsText(folder), '{"version":1,"props":{}}\n');
  assert.equal(await target.read(), '{"version":1,"props":{}}\n');
  assert.ok(files.has('xlights-web-viewer.json'), 'written into the same map');
  assert.equal(await sameShowFolder(folder, folder), true);
  assert.equal(await sameShowFolder(folder, memoryFolder('Made', new Map())), false);
});

test('the folder picker: unsupported says so, a cancel is nothing, a pick is a folder', async () => {
  const g = globalThis as { showDirectoryPicker?: unknown };
  assert.equal(g.showDirectoryPicker, undefined);
  await assert.rejects(pickShowFolder(), (e: unknown) => e instanceof ShowSourceError && e.code === 'unsupported' && /Chrome and Edge/.test(e.message));
  try {
    g.showDirectoryPicker = async () => {
      throw new DOMException('The user aborted a request.', 'AbortError');
    };
    assert.equal(await pickShowFolder(), undefined);
    let asked: unknown;
    g.showDirectoryPicker = async (o: unknown) => {
      asked = o;
      return fakeHandle(showTree(), '', 'MyShow', { listings: 0, getFile: 0 });
    };
    const f = await pickShowFolder();
    assert.equal(f?.kind, 'directory');
    assert.equal(f?.name, 'MyShow');
    assert.deepEqual(asked, { mode: 'read', id: 'xlwv-show' });
  } finally {
    delete g.showDirectoryPicker;
  }
});

// ------------------------------------------------------------------ the real show folder (XLWV_SHOW)

const PROJECT = path.resolve(import.meta.dirname, '..');
const ORIGINAL = path.join(PROJECT, 'local/zstd-original/original.fseq');
const PREPARED = path.join(PROJECT, 'local/prepared-sample/sequence.fseq');
const CHECK_FRAMES = [0, 8060, 16119];

function countsOf(cat: Catalogue): Record<string, number> {
  const c: Record<string, number> = { sequences: cat.sequences.length, songFound: 0, songMissing: 0, songNone: 0, unreadable: 0, zstd: 0 };
  for (const s of cat.sequences) {
    if (s.song.status === 'found') c.songFound++;
    else if (s.song.status === 'missing') c.songMissing++;
    else if (s.song.status === 'none') c.songNone++;
    else c.unreadable++;
    if (s.info?.compression === 'zstd') c.zstd++;
  }
  return c;
}

// The catalogue entry that is the untouched original: same size and same first 64 KB.
async function originalEntry(cat: Catalogue): Promise<Catalogue['sequences'][number] | undefined> {
  const size = fs.statSync(ORIGINAL).size;
  const head = fs.readFileSync(ORIGINAL).subarray(0, 65_536);
  for (const s of cat.sequences.filter((x) => x.size === size)) {
    const sf = await cat.folder.file(s.path);
    if (sf && Buffer.from(await sf.access().read(0, head.length)).equals(head)) return s;
  }
  return undefined;
}

test('real show folder: catalogue through a directory handle and the route, one sequence opened as-is (XLWV_SHOW)', async (t) => {
  const show = process.env.XLWV_SHOW;
  if (!show) {
    t.skip('XLWV_SHOW is not set');
    return;
  }
  if (!fs.existsSync(ORIGINAL) || !fs.existsSync(PREPARED)) {
    t.skip('local/zstd-original/original.fseq or the prepared copy is missing');
    return;
  }
  const stats: HandleStats = { listings: 0, getFile: 0 };
  const t0 = performance.now();
  const cat = await catalogueShow(directoryHandleFolder(nodeDirectoryHandle(show, stats)));
  const ms = performance.now() - t0;
  const counts = countsOf(cat);
  t.diagnostic(`catalogue: ${JSON.stringify(counts)}, ${cat.files.length} files walked, ${stats.listings} folders listed, ${stats.getFile} files opened, ${ms.toFixed(0)} ms`);
  assert.ok(counts.sequences > 0);
  assert.equal(counts.unreadable, 0, 'every sequence header reads');
  assert.equal(stats.getFile, counts.sequences * 2, 'opened only the sequences: once for the size, once for the header');
  assert.ok(cat.rgbeffects && cat.networks, 'the root layout and networks are found');
  assert.ok(cat.files.every((f) => f.depth <= MAX_DEPTH && !/(^|\/)(Backup|RenderCache|\.[^/]*)\//i.test(`${f.path}`)), 'no skipped folder was entered');

  const entry = await originalEntry(cat);
  assert.ok(entry, 'the original sequence is in the catalogue');
  const o = await openSequence(cat, entry);
  t.diagnostic(`opened: layout ${o.layoutFrom}, networks ${o.networksFrom}, xsq ${o.xsqFrom}, song ${o.song.status}, meshes ${o.meshes.length} (${o.meshes.filter((m) => m.path).length} found), problems ${o.problems.length}`);
  assert.equal(o.fseq.info.compression, 'zstd');
  assert.equal(o.fseq.info.frameCount, 16120);
  assert.equal(o.layoutFrom, 'folder');
  assert.equal(o.song.status, 'found');
  assert.ok(o.inputs.audio && o.inputs.audio.size > 0);
  assert.ok(o.meshes.length > 0 && o.meshes.every((m) => m.path !== undefined), 'the house mesh is found');
  assert.deepEqual(o.problems.map((p) => p.code), [], 'no problems (codes only, so no names print)');

  // The resolver answers the player's own questions: showPathCandidates of the
  // saved ObjFile, longest first, as player.ts meshBatches asks them.
  const resolve = o.inputs.resolve as (p: string) => Promise<Blob | undefined>;
  const meshSize = (await cat.folder.file(o.meshes[0].path as string))?.size;
  let mesh: Blob | undefined;
  for (const c of showPathCandidates(o.meshes[0].objFile)) if ((mesh = await resolve(c))) break;
  assert.ok(mesh && mesh.size > 0 && mesh.size === meshSize, 'the player finds the mesh the source layer found');

  // What the player builds from these inputs: the layout from the folder, the frames from fzstd.
  const layout = loadShowLayout(await (o.inputs.rgbeffects as Blob).text(), await o.inputs.networks?.text());
  const built = buildShow(layout, o.fseq);
  assert.equal(built.models.length, 27);
  assert.equal(built.nodeCount, 2713);

  const prepared = await openFileAccess(PREPARED);
  try {
    const ref = await openFseq(prepared, nodeDecoder);
    assert.equal(ref.info.compression, 'none');
    assert.equal(ref.info.frameCount, o.fseq.info.frameCount);
    for (const n of CHECK_FRAMES) same(await o.fseq.readFrame(n), await ref.readFrame(n), `frame ${n} through fzstd equals the prepared copy`);

    // The same through the real route over HTTP ranges.
    await withRoute(show, async (base, log, fetchCounted) => {
      const folder = await openShowRoute(base, { fetch: fetchCounted });
      assert.ok(folder);
      const hcat = await catalogueShow(folder);
      assert.deepEqual(countsOf(hcat), counts, 'the route gives the same catalogue');
      // Compared as a count of mismatches, so a failure prints no path.
      const key = (s: Catalogue['sequences'][number]): string => `${s.path}\0${s.size}\0${s.song.status}`;
      const viaHandle = new Set(cat.sequences.map(key));
      assert.equal(hcat.sequences.filter((s) => !viaHandle.has(key(s))).length, 0, 'every sequence and its song status match the handle catalogue');
      const hEntry = hcat.sequences.find((s) => s.path === entry.path);
      assert.ok(hEntry);
      log.requests.length = 0;
      const ho = await openSequence(hcat, hEntry);
      for (const n of CHECK_FRAMES) same(await ho.fseq.readFrame(n), await ref.readFrame(n), `frame ${n} over HTTP ranges`);
      const seqReqs = log.requests.filter((r) => r.url.endsWith(`/${entry.path}`));
      const seqBytes = seqReqs.reduce((s, r) => s + r.bytes, 0);
      t.diagnostic(`over HTTP: ${seqReqs.length} range requests, ${seqBytes} of ${entry.size} sequence bytes fetched for open + ${CHECK_FRAMES.length} frames`);
      assert.ok(seqReqs.every((r) => r.status === 206));
      assert.ok(seqBytes < entry.size / 20);
    });
  } finally {
    await prepared.close();
  }
});
