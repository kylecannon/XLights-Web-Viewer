// Per-prop settings, kept in the show folder as xlights-web-viewer.json so they
// travel with the show instead of living in one browser:
//
//   { "version": 1,
//     "props": { "<xlId>": { "name": "…", "lamp": "flood", "beamDegrees": 120,
//                            "watts": 10, "aim": [[x, y, z], null, …one per node] } } }
//
// An aim entry of null (or a list that ends early) leaves that node to the
// viewer's auto-aim, so aiming one light by hand does not pin the others.
//
// Props are filed under xLights' xlId, so a renamed prop keeps its settings;
// "name" is written for a person reading the file and never read back. A prop
// with no xlId (a layout saved before xLights wrote them) cannot have settings.
//
// Reading never fails: a missing, unparseable or other-version file, or a bad
// entry or field, is passed over and the show opens with the defaults. What
// this viewer does not use is kept and written back as it was read, so a later
// viewer's settings survive a save from this one: keys it does not know, in an
// entry or at the top, and a known key whose value it cannot read (a lamp kind
// or a beam width or wattage a later viewer allows). Such a value goes when this viewer
// sets that prop. A file it cannot read at all, or of another version, is
// never written over (the saver reports it); an empty file counts as none.
//
// PropSettingsStore holds the settings in memory and tells listeners of each
// change; SettingsSaver writes the file about a second after the last change,
// or offers it as a download where the page cannot write to the folder;
// SettingsOwner holds the open folder's saver, so code that subscribes once
// keeps hearing after another folder opens. No DOM here: the page (app.tsx)
// and sources/settings-file.ts supply the writers.

export const SETTINGS_FILE = 'xlights-web-viewer.json';
export const SETTINGS_VERSION = 1;
export const SAVE_DELAY_MS = 1000;

export type Lamp = 'bulb' | 'flood';
export type Vec3 = [number, number, number];

// One prop's settings. Absent fields are the defaults: a bulb, aimed by the
// viewer. A new field goes here, in cleanSettings and in SETTINGS_KEYS; the
// store copies and compares settings through cleanSettings.
export interface PropSettings {
  lamp?: Lamp; // what each light is drawn as; 'bulb' when absent
  beamDegrees?: number; // a flood's beam width, (0, 180]
  watts?: number; // the output of each of a flood prop's lamps, (0, MAX_WATTS]
  // Per node from the prop's first, the world point a flood aims at; a node
  // with null, or past the end, is auto-aimed, and so is every node when absent.
  aim?: AimPoint[];
}

export type AimPoint = Vec3 | null;

const SETTINGS_KEYS = ['lamp', 'beamDegrees', 'watts', 'aim'] as const;

// The most watts a flood may be given: a stadium-sized wash, well past any
// pixel flood. A larger value is read as a mistake and left out.
export const MAX_WATTS = 1000;

export type LoadStatus =
  | 'missing' // no file, or an empty one
  | 'read' // a version-1 file
  | 'broken' // unreadable, not JSON, or not an object with a numeric version: never written over
  | 'other-version'; // another version, most likely a later viewer's: never written over

interface Entry {
  settings: PropSettings;
  // Known keys whose value this viewer cannot read, kept as read until set().
  held: Map<string, unknown>;
  extra: Map<string, unknown>; // keys this viewer does not know, kept as read
  name: string; // the name last read or given, for the file's reader
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isVec3(v: unknown): v is Vec3 {
  return Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === 'number' && Number.isFinite(n));
}

// The fields of raw this viewer understands, each checked; a bad one is left
// out. aim is all or nothing, since its points pair with the prop's nodes:
// each entry a point or null, at least one a point. Nulls at its end are
// dropped, so equal aims compare alike.
export function cleanSettings(raw: unknown): PropSettings {
  if (!isObject(raw)) return {};
  const out: PropSettings = {};
  if (raw.lamp === 'flood') out.lamp = 'flood'; // 'bulb' is the default and is not stored
  const b = raw.beamDegrees;
  if (typeof b === 'number' && Number.isFinite(b) && b > 0 && b <= 180) out.beamDegrees = b;
  const w = raw.watts;
  if (typeof w === 'number' && Number.isFinite(w) && w > 0 && w <= MAX_WATTS) out.watts = w;
  const aim = raw.aim;
  if (Array.isArray(aim) && aim.some(isVec3) && aim.every((p) => p === null || isVec3(p))) {
    let end = aim.length;
    while (aim[end - 1] === null) end--;
    out.aim = aim.slice(0, end).map((p: Vec3 | null) => (p ? ([p[0], p[1], p[2]] as Vec3) : null));
  }
  return out;
}

function isEmpty(s: PropSettings): boolean {
  return SETTINGS_KEYS.every((k) => s[k] === undefined);
}

// A deep copy, in cleanSettings' key order, so equal settings stringify alike.
const copySettings = cleanSettings;

function sameSettings(a: PropSettings, b: PropSettings): boolean {
  return JSON.stringify(copySettings(a)) === JSON.stringify(copySettings(b));
}

function isKnownKey(k: string): boolean {
  return (SETTINGS_KEYS as readonly string[]).includes(k);
}

// An xlId as a key: xLights writes a UUID; anything non-empty and short is taken.
function validId(id: unknown): id is string {
  return typeof id === 'string' && id.trim() !== '' && id.length <= 200;
}

export class PropSettingsStore {
  readonly status: LoadStatus;
  private readonly entries = new Map<string, Entry>();
  private readonly extraTop = new Map<string, unknown>();
  private readonly listeners = new Set<(xlId: string) => void>();
  private revisionCount = 0;

  // The settings in a file's text; undefined text is no file, null a file
  // that could not be read.
  constructor(text?: string | null) {
    if (text === null) {
      this.status = 'broken';
      return;
    }
    // An empty file holds nothing a save could lose.
    if (text === undefined || text.trim() === '') {
      this.status = 'missing';
      return;
    }
    let doc: unknown;
    try {
      doc = JSON.parse(text);
    } catch {
      this.status = 'broken';
      return;
    }
    if (!isObject(doc) || typeof doc.version !== 'number') {
      this.status = 'broken';
      return;
    }
    if (doc.version !== SETTINGS_VERSION) {
      this.status = 'other-version';
      return;
    }
    this.status = 'read';
    // Object.entries and Map keep "__proto__" an ordinary key.
    for (const [k, v] of Object.entries(doc)) if (k !== 'version' && k !== 'props') this.extraTop.set(k, v);
    if (!isObject(doc.props)) return;
    for (const [id, raw] of Object.entries(doc.props)) {
      if (!validId(id) || !isObject(raw)) continue;
      const settings = cleanSettings(raw);
      const held = new Map<string, unknown>();
      const extra = new Map<string, unknown>();
      for (const [k, v] of Object.entries(raw)) {
        if (k === 'name') continue;
        if (!isKnownKey(k)) extra.set(k, v);
        else if (settings[k as keyof PropSettings] === undefined && !(k === 'lamp' && v === 'bulb')) held.set(k, v);
      }
      if (isEmpty(settings) && held.size === 0 && extra.size === 0) continue;
      this.entries.set(id, { settings, held, extra, name: typeof raw.name === 'string' ? raw.name : '' });
    }
  }

  // Whether a save may replace the file read: not one this viewer could not
  // read, nor one of another version.
  get writable(): boolean {
    return this.status === 'missing' || this.status === 'read';
  }

  // Counts changes; the saver compares it to what it last wrote.
  get revision(): number {
    return this.revisionCount;
  }

  // The prop's settings (a copy), or {} for the defaults.
  get(xlId: string): PropSettings {
    const e = this.entries.get(xlId);
    return e ? copySettings(e.settings) : {};
  }

  // xlIds that have settings, in the order they were first set or read.
  ids(): string[] {
    return [...this.entries.keys()];
  }

  // Replaces the prop's settings with the valid fields of settings; {} or
  // undefined goes back to the defaults. name is the prop's name now, for the
  // file's reader. False when nothing changed or the xlId is unusable ('' is a
  // prop from a layout without xlIds). A value kept from the file that this
  // viewer could not read goes when this changes that key.
  set(xlId: string, settings: PropSettings | undefined, name?: string): boolean {
    if (!validId(xlId)) return false;
    const next = cleanSettings(settings ?? {});
    const e = this.entries.get(xlId);
    if (e && name !== undefined) e.name = name;
    if (sameSettings(e?.settings ?? {}, next)) return false;
    if (e) {
      for (const k of SETTINGS_KEYS) if (JSON.stringify(e.settings[k]) !== JSON.stringify(next[k])) e.held.delete(k);
    }
    if (isEmpty(next) && (!e || (e.held.size === 0 && e.extra.size === 0))) this.entries.delete(xlId);
    else if (e) e.settings = next;
    else this.entries.set(xlId, { settings: next, held: new Map(), extra: new Map(), name: name ?? '' });
    this.revisionCount++;
    for (const fn of this.listeners) fn(xlId);
    return true;
  }

  // The props' names now, written to the file at the next save. Not a change.
  setNames(models: ReadonlyArray<{ xlId: string; name: string }>): void {
    for (const m of models) {
      const e = this.entries.get(m.xlId);
      if (e) e.name = m.name;
    }
  }

  // fn(xlId) after each change. Returns the function that stops it.
  subscribe(fn: (xlId: string) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  // The file's text: version first, then the props by xlId, each with its
  // name, its settings and the values kept from the file read.
  toText(): string {
    const props = Object.fromEntries(
      [...this.entries].map(([id, e]) => [
        id,
        Object.fromEntries([['name', e.name], ...Object.entries(copySettings(e.settings)), ...e.held, ...e.extra]),
      ]),
    );
    const doc = Object.fromEntries([['version', SETTINGS_VERSION], ...this.extraTop, ['props', props]]);
    return `${JSON.stringify(doc, null, 2)}\n`;
  }
}

// ------------------------------------------------------------------ saving

// Where the file goes. 'write': into the show folder (the dev server's route,
// or a picked folder's handle). 'download': the page offers the file and the
// person puts it in the folder. survivesUnload(text): whether a write of text
// started as the page closes still lands (sources/settings-file.ts).
export type SaveTarget =
  | { kind: 'write'; write(text: string): Promise<void>; survivesUnload?(text: string): boolean }
  | { kind: 'download' };

// Thrown by a writer that may not write: 'denied' when the person refused
// access (the saver then offers a download), 'needs-gesture' when the browser
// would ask only from a click (the saver waits for allow()).
export class SaveRefused extends Error {
  readonly reason: 'denied' | 'needs-gesture';
  constructor(reason: 'denied' | 'needs-gesture', message: string) {
    super(message);
    this.name = 'SaveRefused';
    this.reason = reason;
  }
}

export type SaveState =
  | { state: 'idle' } // nothing unsaved
  | { state: 'pending' } // a change waits out the delay
  | { state: 'saving' }
  | { state: 'saved'; count: number } // count: saves so far, so each shows anew
  | { state: 'offer-download' } // unsaved changes; the page offers the file
  | { state: 'needs-permission' } // the browser asks for access only from a click
  | { state: 'failed'; reason: string } // the write failed; the next change or retry() tries again
  | { state: 'blocked'; why: 'broken' | 'other-version' }; // the folder's file is left alone

export interface Timers {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

const realTimers: Timers = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

// Saves the store delayMs after its last change, one write at a time; a
// change made during a write is saved after it.
export class SettingsSaver {
  private target: SaveTarget;
  private stateNow: SaveState = { state: 'idle' };
  private saved: number; // the store revision on disk (or downloaded)
  private timer: unknown = undefined;
  private writing: Promise<void> | undefined;
  private saves = 0;
  private readonly listeners = new Set<() => void>();
  private readonly unsubscribe: () => void;
  private readonly delayMs: number;
  private readonly timers: Timers;

  readonly store: PropSettingsStore;

  constructor(store: PropSettingsStore, target: SaveTarget, options: { delayMs?: number; timers?: Timers } = {}) {
    this.store = store;
    this.target = target;
    this.saved = store.revision;
    this.delayMs = options.delayMs ?? SAVE_DELAY_MS;
    this.timers = options.timers ?? realTimers;
    this.unsubscribe = store.subscribe(() => this.changed());
  }

  get state(): SaveState {
    return this.stateNow;
  }

  get kind(): SaveTarget['kind'] {
    return this.target.kind;
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  // Whether the store has changes not yet written or downloaded.
  get unsaved(): boolean {
    return this.store.revision !== this.saved;
  }

  private setState(s: SaveState): void {
    this.stateNow = s;
    for (const fn of this.listeners) fn();
  }

  // Whether closing the page now would lose changes: there are some, and no
  // write started as the page goes would land them.
  get atRisk(): boolean {
    if (!this.unsaved || !this.store.writable) return false; // blocked changes are lost anyway, and the note says so
    const t = this.target;
    const s = this.stateNow.state;
    if (t.kind !== 'write' || s === 'needs-permission' || s === 'failed') return true;
    return !(t.survivesUnload?.(this.store.toText()) ?? false);
  }

  private changed(): void {
    if (this.store.status === 'broken' || this.store.status === 'other-version') {
      this.setState({ state: 'blocked', why: this.store.status });
      return;
    }
    if (this.target.kind === 'download') {
      this.setState({ state: 'offer-download' });
      return;
    }
    if (this.stateNow.state === 'needs-permission') return; // waits for allow()
    this.schedule();
  }

  private schedule(): void {
    if (this.timer !== undefined) this.timers.clear(this.timer);
    this.timer = this.timers.set(() => {
      this.timer = undefined;
      void this.run();
    }, this.delayMs);
    if (!this.writing) this.setState({ state: 'pending' });
  }

  private async run(): Promise<void> {
    if (this.writing) return this.writing; // the write in flight saves again when it ends
    const target = this.target;
    if (target.kind !== 'write' || !this.unsaved || !this.store.writable) return;
    const revision = this.store.revision;
    const text = this.store.toText();
    this.setState({ state: 'saving' });
    this.writing = (async () => {
      try {
        await target.write(text);
        this.saved = revision;
        if (!this.unsaved) this.setState({ state: 'saved', count: ++this.saves });
      } catch (err) {
        if (err instanceof SaveRefused && err.reason === 'denied') {
          this.target = { kind: 'download' };
          this.setState({ state: 'offer-download' });
        } else if (err instanceof SaveRefused) {
          this.setState({ state: 'needs-permission' });
        } else {
          this.setState({ state: 'failed', reason: err instanceof Error ? err.message : String(err) });
        }
        return;
      } finally {
        this.writing = undefined;
      }
      // Changed while writing: the timer set then has fired into the write or
      // is still waiting; either way one more write follows.
      if (this.unsaved && this.timer === undefined) await this.run();
      else if (this.unsaved) this.setState({ state: 'pending' });
    })();
    return this.writing;
  }

  // Writes now what is waiting (a folder switch, the page closing). Changes
  // that wait for the person (a download, a click to allow) stay unsaved.
  async flush(): Promise<void> {
    if (this.timer !== undefined) {
      this.timers.clear(this.timer);
      this.timer = undefined;
    }
    if (this.writing) await this.writing;
    if (this.target.kind === 'write' && this.stateNow.state !== 'needs-permission' && this.store.writable) await this.run();
  }

  // From a click: asks for access again (needs-permission) or retries a
  // failed write.
  allow(): Promise<void> {
    if (this.timer !== undefined) {
      this.timers.clear(this.timer);
      this.timer = undefined;
    }
    return this.run();
  }

  // The file to download; counts as saved, so the offer goes away until the
  // next change.
  takeDownload(): string {
    const text = this.store.toText();
    this.saved = this.store.revision;
    this.setState({ state: 'idle' });
    return text;
  }

  dispose(): void {
    if (this.timer !== undefined) this.timers.clear(this.timer);
    this.timer = undefined;
    this.unsubscribe();
    this.listeners.clear();
  }
}

// ------------------------------------------------------------------ the open folder

// The settings of the folder open now, for everything that reads or changes
// them: subscribe once and hear each change by xlId, and null when another
// folder's settings take their place.
//
// A folder left with changes still unsaved (waiting on a download or a click
// to allow, a failed write, or a write not yet due) keeps its saver in left()
// until they are saved or the person discards them, so nothing is dropped
// unseen. Its saver goes on working, so a write that was due still lands.
export class SettingsOwner {
  private current: SettingsSaver | null = null;
  private stopCurrent: (() => void) | undefined;
  private readonly leftSavers = new Map<SettingsSaver, () => void>();
  private readonly changeListeners = new Set<(xlId: string | null) => void>();
  private readonly stateListeners = new Set<() => void>();

  get saver(): SettingsSaver | null {
    return this.current;
  }

  get store(): PropSettingsStore | null {
    return this.current?.store ?? null;
  }

  // Savers of folders opened before, with changes still unsaved.
  left(): SettingsSaver[] {
    return [...this.leftSavers.keys()];
  }

  get(xlId: string): PropSettings {
    return this.store?.get(xlId) ?? {};
  }

  // False with no folder open; otherwise PropSettingsStore.set.
  set(xlId: string, settings: PropSettings | undefined, name?: string): boolean {
    return this.store?.set(xlId, settings, name) ?? false;
  }

  ids(): string[] {
    return this.store?.ids() ?? [];
  }

  // fn(xlId) after each change in the open folder's settings; fn(null) when
  // another folder's settings replace them. Returns the function that stops it.
  subscribe(fn: (xlId: string | null) => void): () => void {
    this.changeListeners.add(fn);
    return () => this.changeListeners.delete(fn);
  }

  // fn() when any saver's state changes, or the savers held change.
  onState(fn: () => void): () => void {
    this.stateListeners.add(fn);
    return () => this.stateListeners.delete(fn);
  }

  private stateChanged(): void {
    for (const fn of this.stateListeners) fn();
  }

  // Puts next in use. Call flush() first, so a reopened folder reads what was
  // waiting. The saver it replaces is held while it has changes to save.
  adopt(next: SettingsSaver): void {
    const old = this.current;
    if (old === next) return;
    this.stopCurrent?.();
    this.current = next;
    const offStore = next.store.subscribe((id) => {
      for (const fn of this.changeListeners) fn(id);
    });
    const offState = next.subscribe(() => this.stateChanged());
    this.stopCurrent = () => {
      offStore();
      offState();
    };
    if (old) this.hold(old);
    for (const fn of this.changeListeners) fn(null);
    this.stateChanged();
  }

  private hold(saver: SettingsSaver): void {
    if (!saver.unsaved || !saver.store.writable) {
      saver.dispose(); // nothing to save, or never saved (its note said so)
      return;
    }
    const off = saver.subscribe(() => {
      if (saver.unsaved || saver.state.state === 'saving') this.stateChanged();
      else this.discard(saver); // saved or downloaded: done with
    });
    this.leftSavers.set(saver, off);
  }

  // Lets a held saver go, with whatever it had not saved.
  discard(saver: SettingsSaver): void {
    const off = this.leftSavers.get(saver);
    if (!off) return;
    off();
    this.leftSavers.delete(saver);
    saver.dispose();
    this.stateChanged();
  }

  // Writes now what every saver has waiting.
  async flush(): Promise<void> {
    await Promise.all([this.current, ...this.leftSavers.keys()].map((s) => s?.flush()));
  }

  // Whether closing the page now would lose changes.
  get atRisk(): boolean {
    return [this.current, ...this.leftSavers.keys()].some((s) => s?.atRisk === true);
  }
}
