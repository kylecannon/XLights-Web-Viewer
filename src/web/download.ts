// The site's own files, fetched when a show needs them: xLights' meshes
// (builtin-meshes.ts, late-meshes.ts), the Label fonts (label-fonts.ts) and
// the demo's song (demo/song-feed.ts). Nothing else is ever asked for.
//
//   readSite(url, o)  one file, its bytes told as they come
//   readKept(url)     one small file, asked for once in the page's life: two
//                     readers of it share the request, so it can be started
//                     early (the demo starts its yard's while it builds)
//   Patience          gives up on a download nothing comes from

// A download no byte has come from for this long has failed.
export const STALL_MS = 20_000;
// How long after a download fails it is tried once more by itself.
export const RETRY_MS = 2_000;

export interface SiteRead {
  signal?: AbortSignal;
  fetcher?: typeof fetch;
  // The file's length, when the page knows it: more or fewer bytes is a
  // failure. The response's own Content-Length is not looked at, as it counts
  // the bytes of a compressed answer and may be absent.
  bytes?: number;
  // Each piece as it comes, and where in the file it starts.
  onPiece?(piece: Uint8Array, at: number): void;
}

// The addresses whose last read failed. The next read asks the server, not the
// browser's cache: a Worker sends a 404 under /assets/ with the year-long
// cache rule (docs/deploying.md "Response headers"), so the cache could answer
// every later try with the same 404.
const failed = new Set<string>();

// Marks a file that arrived but is not what it should be, so the next read
// asks the server for it.
export function distrust(url: URL): void {
  failed.add(url.href);
}

// Why a download failed, for a person: "HTTP 503", "the connection failed".
// fetch() throws a TypeError for every network failure, worded differently in
// each browser.
export function downloadError(err: unknown): string {
  if (err instanceof TypeError) return 'the connection failed';
  return err instanceof Error ? err.message : String(err);
}

// A retry is of the whole file: the live site answers a request for the rest of
// one with all of it (a 200 to a Range header, asked on 2026-12-25).
export async function readSite(url: URL, o: SiteRead = {}): Promise<Uint8Array> {
  const { signal, bytes } = o;
  const fetcher = o.fetcher ?? fetch;
  try {
    const r = await fetcher(url, { signal, cache: failed.has(url.href) ? 'reload' : 'default' });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const whole = bytes === undefined ? undefined : new Uint8Array(bytes);
    const parts: Uint8Array[] = [];
    let got = 0;
    const take = (piece: Uint8Array): void => {
      if (bytes !== undefined && got + piece.length > bytes) throw new Error(`it is longer than its ${bytes} bytes`);
      if (whole) whole.set(piece, got);
      else parts.push(piece);
      const at = got;
      got += piece.length;
      o.onPiece?.(piece, at);
    };
    if (r.body) {
      const reader = r.body.getReader();
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          take(value);
        }
      } catch (err) {
        reader.cancel().catch(() => undefined);
        throw err;
      }
    }
    if (bytes !== undefined && got < bytes) throw new Error(`it ended after ${got} of ${bytes} bytes`);
    failed.delete(url.href);
    if (whole) return whole;
    if (parts.length === 1) return parts[0];
    const out = new Uint8Array(got);
    let at = 0;
    for (const p of parts) {
      out.set(p, at);
      at += p.length;
    }
    return out;
  } catch (err) {
    // An abort is the caller's own, or its Patience running out (its reason
    // says so); some browsers reject with an AbortError whatever the reason.
    if (signal?.aborted) {
      if (signal.reason instanceof OutOfPatience) failed.add(url.href);
      throw signal.reason;
    }
    failed.add(url.href);
    throw err;
  }
}

const kept = new Map<string, Promise<Uint8Array>>();

// For the small files only: they stay in memory (all of them together are
// under 300 KB). One that fails is let go, so it can be asked for again.
export function readKept(url: URL, bytes?: number): Promise<Uint8Array> {
  let p = kept.get(url.href);
  if (p === undefined) {
    p = readSite(url, { bytes });
    kept.set(url.href, p);
    p.catch(() => kept.delete(url.href));
  }
  return p;
}

// Forgets the files kept and which failed, for the tests, which fetch them again.
export function forgetDownloads(): void {
  kept.clear();
  failed.clear();
}

export class OutOfPatience extends Error {}

// Aborts its signal when no byte has come for ms, or when outer aborts.
// bytes() for each piece that comes; end() when the download is over.
export class Patience {
  private readonly control = new AbortController();
  private readonly ms: number;
  private readonly outer: AbortSignal | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly onOuter = (): void => {
    this.end();
    this.control.abort(this.outer?.reason);
  };

  constructor(outer?: AbortSignal, ms = STALL_MS) {
    this.ms = ms;
    this.outer = outer;
    if (outer?.aborted) {
      this.control.abort(outer.reason);
      return;
    }
    outer?.addEventListener('abort', this.onOuter);
    this.bytes();
  }

  get signal(): AbortSignal {
    return this.control.signal;
  }

  bytes(): void {
    if (this.signal.aborted) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.end();
      this.control.abort(new OutOfPatience(`no data for ${Math.round(this.ms / 1000)} seconds`));
    }, this.ms);
  }

  end(): void {
    clearTimeout(this.timer);
    this.outer?.removeEventListener('abort', this.onOuter);
  }
}
