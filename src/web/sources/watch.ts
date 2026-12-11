// Seeing the show's files change on disk, for reloading the open sequence
// (src/web/hot-reload.ts). Two ways in, one message:
//   the dev server   tools/show-route.ts watches the show folder and sends a
//                    ShowFilesMessage over Vite's HMR websocket (SHOW_FILES_EVENT)
//   a folder handle  pollFiles reads each watched file's size and date
//                    (FileSystemFileHandle.getFile) every second
// Picked and dropped files are snapshots and cannot be watched.
//
// A file counts as written once its size and date have held for settleMs:
// xLights writes a sequence over seconds while it renders. Imports nothing at
// run time, so the dev server's plugin, which Node runs by stripping types,
// can import it too.

import type { ShowFolder } from './folder.ts';

// The custom HMR event the dev server sends.
export const SHOW_FILES_EVENT = 'xlwv:show-files';

// changing: these files were written to and are not settled yet (sent once
// when each starts changing). settled: their size and date have held for the
// settle time. Paths are relative to the show folder, '/'-separated.
export interface ShowFilesMessage {
  kind: 'changing' | 'settled';
  paths: string[];
}

export function isShowFilesMessage(v: unknown): v is ShowFilesMessage {
  if (v === null || typeof v !== 'object') return false;
  const m = v as Record<string, unknown>;
  return (m.kind === 'changing' || m.kind === 'settled') && Array.isArray(m.paths) && m.paths.every((p) => typeof p === 'string');
}

// How long a file's size and date must hold before it counts as written.
export const SETTLE_MS = 600;

// A file's size and modification time in ms; null when it is missing.
export type Stamp = { size: number; mtime: number } | null;

export function sameStamp(a: Stamp, b: Stamp): boolean {
  if (a === null || b === null) return a === b;
  return a.size === b.size && a.mtime === b.mtime;
}

// The files being written and when each last changed. Time is passed in, so
// tests run it on a made-up clock.
export class Settler {
  private readonly pending = new Map<string, { stamp: Stamp; since: number }>();
  readonly settleMs: number;

  constructor(settleMs: number = SETTLE_MS) {
    this.settleMs = settleMs;
  }

  get size(): number {
    return this.pending.size;
  }

  paths(): string[] {
    return [...this.pending.keys()];
  }

  has(path: string): boolean {
    return this.pending.has(path);
  }

  // The file was written to (a watch event, or a look that found a new
  // stamp): it settles settleMs from now at the earliest. True when it was not
  // already changing.
  changed(path: string, stamp: Stamp, now: number): boolean {
    const was = this.pending.has(path);
    this.pending.set(path, { stamp, since: now });
    return !was;
  }

  // A look at a changing file: a stamp that moved starts the wait again.
  checked(path: string, stamp: Stamp, now: number): void {
    const p = this.pending.get(path);
    if (p && !sameStamp(p.stamp, stamp)) this.pending.set(path, { stamp, since: now });
  }

  // The files that have held still for settleMs, with their stamps, taken out.
  takeSettled(now: number): { path: string; stamp: Stamp }[] {
    const out: { path: string; stamp: Stamp }[] = [];
    for (const [path, p] of this.pending) {
      if (now - p.since >= this.settleMs) out.push({ path, stamp: p.stamp });
    }
    for (const s of out) this.pending.delete(s.path);
    return out;
  }

  clear(): void {
    this.pending.clear();
  }
}

// ------------------------------------------------------------------ polling a folder handle

export interface PollOptions {
  intervalMs?: number; // between looks while nothing changes (default 1000)
  busyIntervalMs?: number; // between looks while a file is changing (default 250)
  settleMs?: number; // default SETTLE_MS
  now?(): number;
  setTimeout?(fn: () => void, ms: number): unknown;
  clearTimeout?(handle: unknown): void;
  // Whether the page is visible, and a way to hear when that changes; looks
  // stop while it is hidden. Absent: always visible.
  visible?(): boolean;
  onVisibility?(fn: () => void): () => void;
  // The stamps some of the paths had when they were read: the first look
  // compares with these rather than taking its own, so a write between the
  // read and the first look still counts.
  baseline?: Map<string, Stamp>;
}

export interface FilePoll {
  checkNow(): void; // a look now (a read just failed), as well as the timed ones
  stop(): void;
}

async function stampOf(folder: ShowFolder, path: string): Promise<Stamp> {
  try {
    const f = await folder.file(path);
    return f ? { size: f.size, mtime: f.modified ?? 0 } : null;
  } catch {
    return null;
  }
}

// Looks at each of paths in folder every intervalMs while the page is visible
// (and once when it becomes visible again), and sends what changed as the dev
// server would. The later looks compare with options.baseline, and with what
// the first look found for the paths it does not have.
export function pollFiles(folder: ShowFolder, paths: string[], send: (m: ShowFilesMessage) => void, options: PollOptions = {}): FilePoll {
  const interval = options.intervalMs ?? 1000;
  const busyInterval = options.busyIntervalMs ?? 250;
  const now = options.now ?? (() => Date.now());
  const setT = options.setTimeout ?? ((fn: () => void, ms: number) => globalThis.setTimeout(fn, ms));
  const clearT = options.clearTimeout ?? ((h: unknown) => globalThis.clearTimeout(h as ReturnType<typeof setTimeout>));
  const visible = options.visible ?? (() => true);
  const settler = new Settler(options.settleMs ?? SETTLE_MS);
  const known = new Map<string, Stamp>();
  for (const p of paths) {
    const s = options.baseline?.get(p);
    if (s !== undefined) known.set(p, s);
  }
  let timer: unknown = undefined;
  let running = false;
  let again = false;
  let stopped = false;

  const schedule = (): void => {
    if (stopped || timer !== undefined || !visible()) return;
    timer = setT(() => {
      timer = undefined;
      void look();
    }, settler.size > 0 ? busyInterval : interval);
  };

  const look = async (): Promise<void> => {
    if (stopped) return;
    if (running) {
      again = true;
      return;
    }
    running = true;
    try {
      const stamps = await Promise.all(paths.map((p) => stampOf(folder, p)));
      if (stopped) return;
      const t = now();
      const changing: string[] = [];
      paths.forEach((p, i) => {
        const s = stamps[i];
        if (!known.has(p)) known.set(p, s);
        else if (settler.has(p)) settler.checked(p, s, t);
        else if (!sameStamp(known.get(p) ?? null, s) && settler.changed(p, s, t)) changing.push(p);
      });
      if (changing.length > 0) send({ kind: 'changing', paths: changing });
      const settled = settler.takeSettled(t);
      for (const s of settled) known.set(s.path, s.stamp);
      if (settled.length > 0) send({ kind: 'settled', paths: settled.map((s) => s.path) });
    } finally {
      running = false;
    }
    if (again) {
      again = false;
      void look();
    } else {
      schedule();
    }
  };

  const unlisten = options.onVisibility?.(() => {
    if (!visible() || stopped) return;
    if (timer !== undefined) {
      clearT(timer);
      timer = undefined;
    }
    void look();
  });

  void look();
  return {
    checkNow: () => {
      if (timer !== undefined) {
        clearT(timer);
        timer = undefined;
      }
      void look();
    },
    stop: () => {
      stopped = true;
      if (timer !== undefined) clearT(timer);
      timer = undefined;
      unlisten?.();
    },
  };
}
