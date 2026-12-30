// The built-in meshes a show opens without (builtin-meshes.ts planDmxMeshes):
// the Skull's, half a megabyte that would hold back the first frame for
// seconds on a slow connection. They are downloaded together once the show is
// on screen, unpacked in a web worker so nothing on the page waits for them,
// and handed over one at a time as each is ready (take), which the player does
// one a frame.
//
// A download that fails is tried once more by itself, RETRY_MS later; after
// that it is 'failed' until retry(). What arrived stays: a retry asks only
// for the files still missing, and a mesh that lacks only its picture is handed
// over in its material's plain colour until then. Nothing arriving for STALL_MS
// is a failure too.

import { mat4Identity } from '../core/math.ts';
import { loadObjMaterials, meshBatch } from './mesh.ts';
import type { ParsedObj } from './mesh.ts';
import { unpackMesh } from './mesh-unpack.ts';
import { MESH_MTLS, MESH_PACKS, MESH_TEXTURES } from './meshpacks/index.ts';
import type { MeshPack } from './meshpacks/index.ts';
import type { MeshBatch, MeshTexture } from './renderer.ts';
import type { FileResolver } from './types.ts';
import { distrust, downloadError, Patience, readSite, RETRY_MS } from './download.ts';

// What mesh-worker.ts is sent and answers.
export interface UnpackJob {
  id: number;
  kind: MeshPack['kind'];
  pack: Uint8Array;
}
export type UnpackReply = { id: number; obj: ParsedObj } | { id: number; error: string };

// A built-in unpacked, and its textures' bytes by path under meshobjects/:
// enough to draw it again without fetching anything, for a reload of the show
// it is in (builtin-meshes.ts siteMeshes).
export interface KeptMesh {
  obj: ParsedObj;
  textures: Map<string, Uint8Array>;
}

export interface LateMesh {
  rel: string; // its path under meshobjects/
  batch: MeshBatch;
}

export interface LateOptions {
  // Called at any change: the state, a byte more, a mesh ready to take.
  changed(): void;
  // The show's picture decoder (show-pictures.ts).
  decode?: (blob: Blob) => Promise<MeshTexture>;
  // Nothing is downloaded before this resolves: the rest of the demo's song,
  // which is needed sooner.
  after?: Promise<unknown>;
  // Download nothing until retry(): the visitor's browser asks sites to save
  // data.
  held?: boolean;
  // For tests: the page's own unless given.
  fetcher?: typeof fetch;
  makeWorker?: (() => Worker) | null; // null: none can start
  stallMs?: number;
  retryMs?: number;
}

// The worker is gone, or never started: the page unpacks for itself.
class NoWorker extends Error {}

class Unpacker {
  private readonly make: (() => Worker) | null;
  private worker: Worker | null = null;
  private none = false;
  private closed = false;
  private next = 0;
  private readonly waiting = new Map<number, { resolve(obj: ParsedObj): void; reject(err: Error): void }>();

  constructor(make: (() => Worker) | null) {
    this.make = make;
  }

  async unpack(pack: Uint8Array, kind: MeshPack['kind']): Promise<ParsedObj> {
    try {
      return await this.inWorker(pack, kind);
    } catch (err) {
      if (!(err instanceof NoWorker) || this.closed) throw err;
      return unpackMesh(pack, kind);
    }
  }

  private inWorker(pack: Uint8Array, kind: MeshPack['kind']): Promise<ParsedObj> {
    return new Promise((resolve, reject) => {
      const w = this.start();
      if (!w) {
        reject(new NoWorker());
        return;
      }
      const id = ++this.next;
      this.waiting.set(id, { resolve, reject });
      const job: UnpackJob = { id, kind, pack };
      w.postMessage(job);
    });
  }

  private start(): Worker | null {
    if (this.worker || this.none || this.closed || !this.make) return this.worker;
    try {
      const w = this.make();
      w.onmessage = (e: MessageEvent<UnpackReply>): void => {
        const r = e.data;
        const job = this.waiting.get(r.id);
        this.waiting.delete(r.id);
        if ('obj' in r) job?.resolve(r.obj);
        else job?.reject(new Error(r.error));
      };
      w.onerror = (e): void => {
        e.preventDefault();
        this.none = true;
        this.drop();
      };
      this.worker = w;
    } catch {
      this.none = true;
    }
    return this.worker;
  }

  private drop(): void {
    this.worker?.terminate();
    this.worker = null;
    const lost = [...this.waiting.values()];
    this.waiting.clear();
    for (const job of lost) job.reject(new NoWorker('the unpacking stopped'));
  }

  // Ends the worker, and the work it had: nothing is unpacked after this.
  close(): void {
    this.closed = true;
    this.drop();
  }
}

const pageWorker = typeof Worker === 'undefined' ? null : (): Worker => new Worker(new URL('./mesh-worker.ts', import.meta.url), { type: 'module', name: 'meshes' });

export class LateMeshes {
  readonly total: number; // bytes to download
  state: 'loading' | 'failed' | 'held' | 'done';
  error = ''; // why it failed
  // The meshes handed over.
  readonly kept = new Map<string, KeptMesh>();

  private readonly o: LateOptions;
  private readonly what: string;
  private readonly plain = new Set<string>(); // handed over without their pictures
  // Every file, by address (the head's and the jaw's texture are one file):
  // its length, the most of it that has come, and all of it once it is here.
  private readonly files = new Map<string, { url: URL; bytes: number; got: number; whole?: Uint8Array; blob?: Blob }>();
  private readonly missing: Set<string>; // not unpacked yet
  private readonly owed: Set<string>; // not handed over yet
  private readonly ready: LateMesh[] = [];
  private readonly unpacked = new Map<string, KeptMesh>();
  private turn: AbortController | null = null;

  // rels: the built-ins, by path under meshobjects/.
  constructor(rels: readonly string[], o: LateOptions) {
    this.o = o;
    this.missing = new Set(rels);
    this.owed = new Set(rels);
    for (const rel of rels) for (const f of LateMeshes.filesOf(rel)) this.files.set(f.url.href, { url: f.url, bytes: f.bytes, got: 0 });
    this.total = [...this.files.values()].reduce((n, f) => n + f.bytes, 0);
    this.what = [...new Set(rels.map((rel) => `the ${MESH_PACKS[rel].what}`))].join(' and ');
    this.state = rels.length === 0 ? 'done' : o.held ? 'held' : 'loading';
  }

  // What the page calls them: "the skull", or what is missing of it once the
  // rest is drawn.
  get label(): string {
    return this.state === 'failed' && this.plain.size + this.unpacked.size > 0 ? `part of ${this.what}` : this.what;
  }

  private static filesOf(rel: string): { url: URL; bytes: number }[] {
    const pack = MESH_PACKS[rel];
    return [pack, ...pack.textures.map((t) => MESH_TEXTURES[t])];
  }

  // Bytes come so far. Never less than before: a retry counts from where the
  // first try got to.
  get got(): number {
    let n = 0;
    for (const f of this.files.values()) n += f.got;
    return n;
  }

  start(): void {
    if (this.state === 'loading' && !this.turn) void this.run();
  }

  // Try again after a failure, or download what was held.
  retry(): void {
    if (this.state === 'failed' || this.state === 'held') void this.run();
  }

  // Another show, or the page is done with the player: stops everything.
  cancel(): void {
    this.turn?.abort();
    this.ready.length = 0;
  }

  // The next mesh ready to draw: each once, and again with its picture when it
  // was handed over without.
  take(): LateMesh | undefined {
    const m = this.ready.shift();
    if (m === undefined) return undefined;
    const whole = this.unpacked.get(m.rel);
    if (!whole) return m;
    this.owed.delete(m.rel);
    this.kept.set(m.rel, whole);
    if (this.owed.size === 0) {
      this.state = 'done';
      this.o.changed();
    }
    return m;
  }

  private async run(): Promise<void> {
    const turn = new AbortController();
    const over = (): boolean => turn.signal.aborted;
    this.turn = turn;
    this.state = 'loading';
    this.error = '';
    this.o.changed();
    const unpacker = new Unpacker(this.o.makeWorker === undefined ? pageWorker : this.o.makeWorker);
    // The worker ends the moment the turn does, whatever it is doing.
    turn.signal.addEventListener('abort', () => unpacker.close());
    try {
      if (this.o.after) await this.o.after.catch(() => undefined);
      if (over()) return;
      try {
        await this.bring(turn.signal, unpacker);
      } catch {
        if (over()) return;
        await new Promise((r) => setTimeout(r, this.o.retryMs ?? RETRY_MS));
        if (over()) return;
        await this.bring(turn.signal, unpacker, true);
      }
    } catch (err) {
      if (over()) return;
      this.turn = null;
      this.state = 'failed';
      this.error = downloadError(err);
      this.o.changed();
    } finally {
      unpacker.close();
    }
  }

  // Downloads every file still missing and unpacks each mesh as its own are
  // here. Waits for all of them, then throws the first failure. last: nothing
  // tries again by itself after this, so a mesh whose picture did not come is
  // handed over in its material's plain colour.
  private async bring(signal: AbortSignal, unpacker: Unpacker, last = false): Promise<void> {
    const patience = new Patience(signal, this.o.stallMs);
    const downloads = new Map<string, Promise<void>>();
    const rels = [...this.missing];
    for (const { url } of rels.flatMap(LateMeshes.filesOf)) {
      if (!downloads.has(url.href)) downloads.set(url.href, this.download(url.href, patience));
    }
    const meshes = Promise.allSettled(
      rels.map(async (rel) => {
        const [pack, ...pictures] = LateMeshes.filesOf(rel).map((f) => downloads.get(f.url.href));
        await pack;
        const lost = (await Promise.allSettled(pictures)).find((p) => p.status === 'rejected');
        if (!lost || (last && !this.plain.has(rel))) await this.unpack(rel, signal, unpacker, !lost);
        if (lost) throw lost.reason;
      }),
    );
    await Promise.allSettled(downloads.values());
    patience.end();
    for (const r of await meshes) if (r.status === 'rejected') throw r.reason;
  }

  private async download(href: string, patience: Patience): Promise<void> {
    const f = this.files.get(href);
    if (f === undefined || f.whole) return;
    f.whole = await readSite(f.url, {
      bytes: f.bytes,
      signal: patience.signal,
      fetcher: this.o.fetcher,
      onPiece: (piece, at) => {
        patience.bytes();
        if (at + piece.length <= f.got) return;
        f.got = at + piece.length;
        this.o.changed();
      },
    });
  }

  // whole: its pictures are here too, so nothing of it is asked for again.
  private async unpack(rel: string, signal: AbortSignal, unpacker: Unpacker, whole: boolean): Promise<void> {
    const pack = MESH_PACKS[rel];
    const file = this.files.get(pack.url.href);
    if (!file?.whole) return;
    let obj: ParsedObj;
    try {
      obj = await unpacker.unpack(file.whole, pack.kind);
    } catch (err) {
      // It came whole and is not the file: ask the server for it next time.
      if (!signal.aborted) {
        distrust(pack.url);
        file.whole = undefined;
      }
      throw err;
    }
    // One Blob for one file, so the show decodes it once.
    const blobOf = (t: string): Blob | undefined => {
      const f = MESH_TEXTURES[t] && this.files.get(MESH_TEXTURES[t].url.href);
      if (!f?.whole) return undefined;
      return (f.blob ??= new Blob([f.whole.slice()]));
    };
    const resolve: FileResolver = async (p) => (MESH_MTLS[p] === undefined ? blobOf(p) : new Blob([MESH_MTLS[p].join('\n')]));
    // A texture this browser cannot decode leaves its material's plain colour.
    const materials = await loadObjMaterials(obj, rel, resolve, this.o.decode);
    if (signal.aborted) return;
    if (whole) {
      this.missing.delete(rel);
      file.whole = undefined; // unpacked: the pack is not needed again
      this.unpacked.set(rel, { obj, textures: new Map(pack.textures.map((t) => [t, this.files.get(MESH_TEXTURES[t].url.href)?.whole as Uint8Array])) });
    } else this.plain.add(rel);
    this.ready.push({ rel, batch: meshBatch(obj, mat4Identity(), 100, false, materials) });
    this.o.changed();
  }
}
