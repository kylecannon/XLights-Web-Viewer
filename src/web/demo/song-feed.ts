// The demo show's song as it downloads: 2 MB, which take 41 s on a 0.4 Mbit/s
// connection. The show starts on the first seconds of it (enough) and plays on
// while the rest comes, the player growing the song it plays from in place
// (src/web/audio.ts AudioClock.grow).
//
//   const song = new SongDownload(SONG_URL, { bytes, seconds });
//   await song.ready();     // enough to start on, or all of it
//   player.load({ ..., songFeed: song });
//   await song.finished();  // all of it
//
// Whoever started it cancels it (cancel) until the show is on screen; from
// then on the player does. A download that fails is tried once more by itself,
// RETRY_MS later; after that it is 'failed', and what came stays, until
// retry(). Each try starts from the file's beginning, over the bytes already
// here, so got only rises once it is past them.

import { distrust, downloadError, Patience, readSite, RETRY_MS } from '../download.ts';
import type { SongFeed } from '../types.ts';

// The least of the song to start on, in seconds.
export const EARLY_S = 8;
// How much faster than it plays the song must have come, for the start to
// count on it: a connection slows down as well as up.
export const RATE_MARGIN = 1.25;
// The rate is not known before this much time with bytes coming, and is that of
// the last while: the song's first seconds share a slow connection with the
// workers' code, the meshes and the fonts. Long enough that a connection that
// comes in bursts is not judged by one of them.
const RATE_AFTER_MS = 250;
const RATE_OVER_MS = 12_000;

export interface SongOptions {
  bytes: number; // the file's length
  seconds: number; // the song's
  // For tests: the page's own unless given.
  fetcher?: typeof fetch;
  now?: () => number;
  stallMs?: number;
  retryMs?: number;
}

export class SongDownload implements SongFeed {
  readonly total: number;
  readonly seconds: number;
  got = 0;
  state: SongFeed['state'] = 'loading';
  error = '';

  private readonly url: URL;
  private readonly o: SongOptions;
  private readonly now: () => number;
  private data: Uint8Array<ArrayBuffer> | null;
  private all: Blob | null = null; // once it is all here, in place of data
  // This try's pieces of the last RATE_OVER_MS: when each came, and its length.
  private pieces: { at: number; bytes: number }[] = [];
  private turn = new AbortController();
  private readonly listeners = new Set<() => void>();

  constructor(url: URL, o: SongOptions) {
    this.url = url;
    this.o = o;
    this.total = o.bytes;
    this.seconds = o.seconds;
    this.now = o.now ?? ((): number => performance.now());
    this.data = new Uint8Array(o.bytes);
    void this.run(this.turn);
  }

  // What has come, from the song's start: an MP3 cut off anywhere is still one.
  blob(): Blob {
    return this.all ?? new Blob([(this.data as Uint8Array<ArrayBuffer>).slice(0, this.got)], { type: 'audio/mpeg' });
  }

  // How many bytes to wait for before the show starts: enough that the rest,
  // coming as fast as it has been (less RATE_MARGIN), stays ahead of the song
  // as it plays, and at least EARLY_S of it. All of it while the rate is not
  // known, or when it comes slower than it plays by more than waiting can mend.
  get needed(): number {
    const now = this.now();
    // The first piece set out before the time looked at: only what followed it
    // says anything of the rate.
    const [first, ...rest] = this.pieces.filter((p) => p.at >= now - RATE_OVER_MS);
    if (first === undefined || now - first.at < RATE_AFTER_MS) return this.total;
    const came = rest.reduce((n, p) => n + p.bytes, 0);
    const perSecond = this.total / this.seconds;
    const pace = (came / (now - first.at)) * 1000 / perSecond; // seconds of song a second
    const wait = Math.max(EARLY_S, this.seconds * (1 - pace / RATE_MARGIN));
    return Math.min(this.total, Math.ceil(wait * perSecond));
  }

  get enough(): boolean {
    return this.state === 'done' || (this.state === 'loading' && this.got >= this.needed);
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  // Resolves once there is enough to start on; rejects when it fails first.
  ready(): Promise<void> {
    return this.when(() => this.enough);
  }

  // Resolves once it is all here.
  finished(): Promise<void> {
    return this.when(() => this.state === 'done');
  }

  private when(done: () => boolean): Promise<void> {
    return new Promise((resolve, reject) => {
      const check = (): void => {
        if (done()) resolve();
        else if (this.state === 'failed') reject(new Error(`its song did not load (${this.error})`));
        else return;
        off();
      };
      const off = this.subscribe(check);
      check();
    });
  }

  retry(): void {
    if (this.state === 'loading') return;
    // Whole and asked for again: it was not what it should be (a player that
    // cannot decode it).
    if (this.all) {
      distrust(this.url);
      this.data = new Uint8Array(this.total);
      this.all = null;
      this.got = 0;
    }
    this.turn = new AbortController();
    this.state = 'loading';
    this.error = '';
    this.tell();
    void this.run(this.turn);
  }

  // Stops the download. Once it is all here there is nothing to stop.
  cancel(): void {
    this.turn.abort();
    if (this.state !== 'loading') return;
    this.state = 'failed';
    this.error = 'it was stopped';
    this.tell();
  }

  private tell(): void {
    for (const fn of [...this.listeners]) fn();
  }

  private async run(turn: AbortController): Promise<void> {
    const over = (): boolean => turn.signal.aborted;
    try {
      try {
        await this.read(turn.signal);
      } catch {
        if (over()) return;
        await new Promise((r) => setTimeout(r, this.o.retryMs ?? RETRY_MS));
        if (over()) return;
        await this.read(turn.signal);
      }
      if (over()) return;
      this.all = this.blob();
      this.data = null;
      this.state = 'done';
    } catch (err) {
      if (over()) return;
      this.state = 'failed';
      this.error = downloadError(err);
    }
    this.tell();
  }

  private async read(signal: AbortSignal): Promise<void> {
    const patience = new Patience(signal, this.o.stallMs);
    this.pieces = [];
    try {
      await readSite(this.url, {
        bytes: this.total,
        signal: patience.signal,
        fetcher: this.o.fetcher,
        onPiece: (piece, at) => {
          patience.bytes();
          const now = this.now();
          while (this.pieces.length > 0 && this.pieces[0].at < now - RATE_OVER_MS) this.pieces.shift();
          this.pieces.push({ at: now, bytes: piece.length });
          this.data?.set(piece, at);
          this.got = Math.max(this.got, at + piece.length);
          this.tell();
        },
      });
    } finally {
      patience.end();
    }
  }
}
