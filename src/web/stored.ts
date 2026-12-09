// Settings kept in this browser's local storage, one JSON copy per key: read
// back through a cleaning function, removed when the settings are the
// defaults, and kept in step between open tabs by the storage event. The Scene
// drawer's look settings (scene.ts), its Controls (controls.ts) and the Models
// drawer's sort and folded groups (ui/model-list.ts) use it.

// The part of Storage these use, so tests can pass a Map-backed stand-in.
export interface SettingsStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

// localStorage when the page may use it, else undefined (reading it can throw).
export function browserStore(): SettingsStore | undefined {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage;
  } catch {
    return undefined;
  }
}

// The saved copy under key passed through clean, or fallback() when nothing is
// saved or it cannot be read or parsed.
export function readStored<T>(store: SettingsStore | undefined, key: string, clean: (raw: unknown) => T, fallback: () => T): T {
  if (!store) return fallback();
  try {
    const text = store.getItem(key);
    return text === null ? fallback() : clean(JSON.parse(text));
  } catch {
    return fallback();
  }
}

// Saves value under key; the defaults clear the saved copy, so a later change
// of the defaults reaches people who never moved a slider. A full or blocked
// storage is ignored: the settings then last until the page closes.
export function writeStored<T>(store: SettingsStore | undefined, key: string, value: T, isDefault: boolean): void {
  if (!store) return;
  try {
    if (isDefault) store.removeItem(key);
    else store.setItem(key, JSON.stringify(value));
  } catch {
    // Private mode or quota: keep going without saving.
  }
}

// The part of window keepStored listens on.
export interface StorageEvents {
  addEventListener(type: 'storage', fn: (e: { key: string | null }) => void): void;
  removeEventListener(type: 'storage', fn: (e: { key: string | null }) => void): void;
}

export interface KeptSetting<T> {
  key: string; // the storage key the other tabs write
  events: StorageEvents | undefined; // window; undefined for none
  load(): T; // the saved copy, cleaned
  save(value: T): void;
  read(): T; // the value in use; a new object only when it changed
  apply(value: T): void; // puts a value in use
  subscribe(fn: () => void): () => void; // runs fn after the value in use may have changed
}

// Puts the saved copy in use, saves each change made in this tab, and takes up
// a change saved by another tab (the storage event, which fires only in the
// other tabs; a null key is storage cleared). A copy taken from another tab is
// not saved back, so a tab never writes its stale copy over another's newer
// one. Returns the function that stops it.
export function keepStored<T>(k: KeptSetting<T>): () => void {
  k.apply(k.load());
  let saved = k.read();
  let applyingStored = false;
  const unsubscribe = k.subscribe(() => {
    const v = k.read();
    if (v === saved) return;
    saved = v;
    if (!applyingStored) k.save(v);
  });
  const onStorage = (e: { key: string | null }): void => {
    if (e.key !== k.key && e.key !== null) return;
    applyingStored = true;
    try {
      k.apply(k.load());
    } finally {
      applyingStored = false;
    }
  };
  k.events?.addEventListener('storage', onStorage);
  return () => {
    unsubscribe();
    k.events?.removeEventListener('storage', onStorage);
  };
}
