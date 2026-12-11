// Reloading the open sequence when its files change on disk, so a person
// editing it in xLights sees each save and render without opening it again.
// The page (app.tsx) tells HotReload which files the sequence on screen came
// from and passes on what the source saw change (src/web/sources/watch.ts);
// HotReload decides when to reload: once every changed file has settled, never
// during a recording or while a flood is being aimed, never while the person
// opens something else, and one reload at a time with later changes folded
// into one more. The reload itself is the page's: it opens the same sequence
// again with the player keeping its place (LoadOptions.reload).
//
// A read that fails while a file is being written is not an error the person
// needs to see: readFailed (a frame) and loadFailed (the reload itself) say
// whether a reload is on its way, waiting a moment for the change to show up
// when the read beat the watcher to it.

import type { OpenedSequence, Catalogue } from './sources/catalogue.ts';
import { joinPath, nameKey } from './sources/folder.ts';
import { readStored, writeStored } from './stored.ts';
import type { SettingsStore } from './stored.ts';

// How long a failed read waits for a change to show up before it is shown as
// an error: longer than a folder handle's poll (1 s) and the dev server's
// first event.
export const READ_ERROR_GRACE_MS = 2500;

export const RELOAD_STORAGE_KEY = 'xlwv.reload.v1';

// The switch, on unless turned off in this browser.
export function loadReloadSwitch(store: SettingsStore | undefined): boolean {
  return readStored(store, RELOAD_STORAGE_KEY, (raw) => raw !== false, () => true);
}

// On is the default and clears the saved copy.
export function saveReloadSwitch(store: SettingsStore | undefined, on: boolean): void {
  writeStored(store, RELOAD_STORAGE_KEY, on, on);
}

// The files a sequence was opened from, which a change to reloads it: the
// .fseq, its .xsq (where it would be when it came from inside the .fseq, so a
// first save is seen), its song, and the show's layout and networks.
export function watchedFiles(cat: Pick<Catalogue, 'rgbeffects' | 'networks'>, opened: Pick<OpenedSequence, 'entry' | 'xsqPath' | 'song' | 'layoutPath' | 'networksPath'>): string[] {
  const e = opened.entry;
  const paths = [
    e.path,
    opened.xsqPath ?? joinPath(e.folder, `${e.title}.xsq`),
    opened.layoutPath ?? cat.rgbeffects ?? 'xlights_rgbeffects.xml',
    opened.networksPath ?? cat.networks ?? 'xlights_networks.xml',
  ];
  if (opened.song.status === 'found') paths.push(opened.song.path);
  const seen = new Set<string>();
  return paths.filter((p) => {
    const k = nameKey(p);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

// What a reload waits for: a reload ends a recording, and ends aiming a flood.
export type HeldBy = 'recording' | 'aiming';

export interface HotReloadDeps {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  // What a reload would cut short now, if anything.
  heldBy(): HeldBy | undefined;
  // Opens the sequence on screen again, keeping its place. Its failures are
  // shown the usual way, with Try again. False: it did not reload, because a
  // recording or aiming started while it read the files; the files stay due.
  reload(paths: string[]): Promise<boolean | void>;
  // A look at the files now, for a source that polls (a folder handle).
  checkNow?(): void;
  // Something the page shows changed: waitingOn, sequenceChanging.
  changed?(): void;
}

export class HotReload {
  private readonly deps: HotReloadDeps;
  private on = true;
  private watched = new Map<string, string>(); // nameKey -> path
  private sequenceKey = '';
  private readonly changing = new Set<string>(); // nameKeys written to, not settled
  private readonly due = new Set<string>(); // settled, waiting for a reload
  private reloading: Set<string> | null = null; // what the reload under way is for
  private waitingFor: HeldBy | undefined = undefined;
  private opening = false; // the person is opening something else
  private readonly waiters = new Set<(changed: boolean) => void>();

  constructor(deps: HotReloadDeps) {
    this.deps = deps;
  }

  get enabled(): boolean {
    return this.on;
  }

  // Turned off, it forgets what it saw and lets a held read error show.
  setEnabled(on: boolean): void {
    if (on === this.on) return;
    this.on = on;
    if (!on) this.forget();
    this.deps.changed?.();
  }

  // The files of the sequence on screen (sequence: its .fseq); none while
  // nothing is shown or another open is under way. Changes seen for files no
  // longer watched are dropped; those for files still watched (written again
  // while the reload ran) are kept for the next one.
  watch(paths: string[], sequence = ''): void {
    this.watched = new Map(paths.map((p) => [nameKey(p), p]));
    this.sequenceKey = sequence === '' ? '' : nameKey(sequence);
    for (const set of [this.changing, this.due]) {
      for (const k of [...set]) if (!this.watched.has(k)) set.delete(k);
    }
    if (this.due.size === 0) this.waitingFor = undefined;
    if (this.watched.size === 0) this.wake(false);
    this.deps.changed?.();
    if (this.reloading === null) this.kick();
  }

  get watching(): boolean {
    return this.on && this.watched.size > 0;
  }

  // A recording, or aiming a flood, holds a reload back until it ends.
  get waitingOn(): HeldBy | undefined {
    return this.waitingFor;
  }

  // The person is opening another sequence or folder. The one on screen stays
  // watched (the open may fail and leave it there), but does not reload until
  // the open ends: a reload would cancel it. A successful open replaces the
  // watched files (watch); one that fails leaves them, and a change seen
  // meanwhile reloads then.
  setOpening(on: boolean): void {
    if (on === this.opening) return;
    this.opening = on;
    if (!on) this.kick();
  }

  // The .fseq is being written, or was written and not yet read again: frames
  // read from the copy open now may be half old, half new. The page holds
  // frame reads from then until the reload puts the new copy on screen
  // (Player.holdFrames), so a write that starts during a reload holds them
  // again once it is done.
  get sequenceChanging(): boolean {
    const k = this.sequenceKey;
    return k !== '' && (this.changing.has(k) || this.due.has(k));
  }

  // From the source: these files started changing.
  filesChanging(paths: string[]): void {
    const keys = this.relevant(paths);
    if (keys.length === 0) return;
    const wasChanging = this.sequenceChanging;
    for (const k of keys) this.changing.add(k);
    this.wake(true);
    if (this.sequenceChanging !== wasChanging) this.deps.changed?.();
  }

  // From the source: these files have held still. A file settled without a
  // changing message first (a short write) counts the same.
  filesSettled(paths: string[]): void {
    const keys = this.relevant(paths);
    if (keys.length === 0) return;
    for (const k of keys) {
      this.changing.delete(k);
      this.due.add(k);
    }
    this.wake(true);
    this.deps.changed?.();
    this.kick();
  }

  // The recording stopped, or aiming ended: a reload held back for it goes now.
  holdEnded(): void {
    this.kick();
  }

  // A frame of the sequence on screen failed to read. Resolves true when a
  // reload is coming (a file is being written, or is about to be read again),
  // so the error need not be shown; false when nothing changed, and the error
  // is real.
  readFailed(): Promise<boolean> {
    return this.reloading !== null && this.watching ? Promise.resolve(true) : this.changeComing();
  }

  // The reload under way failed (a file it read was being written again, or
  // half written). Resolves true when another change is coming, which reloads
  // again, so the error need not be shown; false when nothing changes after
  // it, and the error is real. False at once for a load that is not a reload
  // of HotReload's (Try again, the person's own open).
  loadFailed(): Promise<boolean> {
    return this.reloading === null ? Promise.resolve(false) : this.changeComing();
  }

  // True when a watched file is changing or settled and not yet read, or one
  // changes within READ_ERROR_GRACE_MS.
  private changeComing(): Promise<boolean> {
    if (!this.watching) return Promise.resolve(false);
    if (this.changing.size > 0 || this.due.size > 0) return Promise.resolve(true);
    return new Promise((resolve) => {
      let timer: unknown = undefined;
      const done = (changed: boolean): void => {
        if (timer !== undefined) this.deps.clearTimeout(timer);
        this.waiters.delete(done);
        resolve(changed);
      };
      this.waiters.add(done);
      timer = this.deps.setTimeout(() => done(false), READ_ERROR_GRACE_MS);
      this.deps.checkNow?.();
    });
  }

  private relevant(paths: string[]): string[] {
    if (!this.on) return [];
    return [...new Set(paths.map(nameKey))].filter((k) => this.watched.has(k));
  }

  private wake(changed: boolean): void {
    for (const w of [...this.waiters]) w(changed);
  }

  private forget(): void {
    this.changing.clear();
    this.due.clear();
    this.waitingFor = undefined;
    this.wake(false);
  }

  private kick(): void {
    if (!this.on || this.due.size === 0 || this.reloading !== null || this.opening) return;
    // Another watched file still being written (xLights saves the .xsq and
    // renders the .fseq): one reload when both are done.
    if (this.changing.size > 0) return;
    const held = this.deps.heldBy();
    if (held !== undefined) {
      if (this.waitingFor !== held) {
        this.waitingFor = held;
        this.deps.changed?.();
      }
      return;
    }
    this.waitingFor = undefined;
    const keys = new Set(this.due);
    this.due.clear();
    this.reloading = keys;
    const paths = [...keys].map((k) => this.watched.get(k) ?? k);
    this.deps.changed?.();
    void this.deps
      .reload(paths)
      .catch(() => undefined)
      .then((done) => {
        this.reloading = null;
        // Held back after all: the files are still due, if still watched.
        if (done === false) for (const k of keys) if (this.watched.has(k)) this.due.add(k);
        this.deps.changed?.();
        this.kick(); // changes that came in during the reload, or the ones handed back
      });
  }
}
