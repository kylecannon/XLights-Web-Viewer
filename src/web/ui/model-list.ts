// The Models drawer's list: filtering, natural sorting, grouping by type, and
// the sort and collapsed groups kept between visits. Pure, node-tested
// (test/model-list.test.ts); PlayerChrome.tsx draws it.

import type { ModelInfo } from '../types.ts';
import type { SceneStore } from '../scene.ts';

export type ModelSort = 'name' | 'nodes';
export const MODEL_SORTS: readonly ModelSort[] = ['name', 'nodes'];

export interface ModelListPrefs {
  sort: ModelSort;
  collapsed: string[]; // types (ModelInfo.displayAs) whose group is folded
}

export const DEFAULT_MODEL_SORT: ModelSort = 'name';

// The prefs with nothing chosen: by name, every group open.
export function defaultModelListPrefs(): ModelListPrefs {
  return { sort: DEFAULT_MODEL_SORT, collapsed: [] };
}

export const MODEL_LIST_STORAGE_KEY = 'xlwv.models.v1';

// What a saved copy may hold: more collapsed groups than any layout has types,
// or longer names, are dropped.
export const MAX_COLLAPSED = 200;
export const MAX_TYPE_LENGTH = 120;

// Natural order, case- and accent-insensitive: "Prop-2" before "Prop-10",
// "arch" with "Arch". Names equal that way keep a fixed order by code point.
const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

export function naturalCompare(a: string, b: string): number {
  const c = collator.compare(a, b);
  if (c !== 0) return c;
  return a < b ? -1 : a > b ? 1 : 0;
}

// The models whose name or type holds every word of the query, case-insensitive.
export function filterModels(models: readonly ModelInfo[], query: string): ModelInfo[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return models.slice();
  return models.filter((m) => {
    const text = `${m.name} ${m.displayAs}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
}

// By name in natural order, or by node count, most first (ties by name).
export function sortModels(models: readonly ModelInfo[], sort: ModelSort): ModelInfo[] {
  const out = models.slice();
  if (sort === 'nodes') out.sort((a, b) => b.nodeCount - a.nodeCount || naturalCompare(a.name, b.name));
  else out.sort((a, b) => naturalCompare(a.name, b.name));
  return out;
}

export interface ModelGroup {
  type: string; // ModelInfo.displayAs
  models: ModelInfo[]; // sorted
}

// The models grouped by type, groups in natural order of the type, each
// group's models in the order sort gives.
export function groupModels(models: readonly ModelInfo[], sort: ModelSort): ModelGroup[] {
  const byType = new Map<string, ModelInfo[]>();
  for (const m of sortModels(models, sort)) {
    const list = byType.get(m.displayAs);
    if (list) list.push(m);
    else byType.set(m.displayAs, [m]);
  }
  return [...byType.entries()].sort((a, b) => naturalCompare(a[0], b[0])).map(([type, list]) => ({ type, models: list }));
}

// What decides whether a group shows its models. revealed holds the groups
// opened for a selection while the drawer is open; one stays open when the
// selection moves on, so a row that has focus is not pulled out from under it,
// until it is folded by hand.
export interface GroupOpenState {
  filtering: boolean; // a filter is typed
  folded: ReadonlySet<string>; // ModelListPrefs.collapsed
  filterFolded: ReadonlySet<string>; // folded by hand while filtering
  revealed: ReadonlySet<string>;
}

export function isGroupOpen(type: string, s: GroupOpenState): boolean {
  if (s.revealed.has(type)) return true;
  return s.filtering ? !s.filterFolded.has(type) : !s.folded.has(type);
}

// revealed with type added; the same set when it holds it already or type is
// undefined (nothing is selected).
export function revealGroup(revealed: ReadonlySet<string>, type: string | undefined): ReadonlySet<string> {
  if (type === undefined || revealed.has(type)) return revealed;
  return new Set(revealed).add(type);
}

// Prefs from anything: an unknown sort takes the default; collapsed keeps the
// distinct non-empty strings, each at most MAX_TYPE_LENGTH long, at most
// MAX_COLLAPSED of them. Anything else is dropped.
export function cleanModelListPrefs(raw: unknown): ModelListPrefs {
  const src = raw !== null && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const sort = MODEL_SORTS.find((s) => s === src.sort) ?? DEFAULT_MODEL_SORT;
  const collapsed: string[] = [];
  if (Array.isArray(src.collapsed)) {
    for (const t of src.collapsed) {
      if (collapsed.length >= MAX_COLLAPSED) break;
      if (typeof t === 'string' && t !== '' && t.length <= MAX_TYPE_LENGTH && !collapsed.includes(t)) collapsed.push(t);
    }
  }
  return { sort, collapsed };
}

function isDefault(p: ModelListPrefs): boolean {
  return p.sort === DEFAULT_MODEL_SORT && p.collapsed.length === 0;
}

// The saved prefs, or the defaults when nothing is saved or it cannot be read.
export function loadModelListPrefs(store: SceneStore | undefined): ModelListPrefs {
  if (!store) return defaultModelListPrefs();
  try {
    const text = store.getItem(MODEL_LIST_STORAGE_KEY);
    return text === null ? defaultModelListPrefs() : cleanModelListPrefs(JSON.parse(text));
  } catch {
    return defaultModelListPrefs();
  }
}

// Saves the prefs (cleaned); the defaults clear the saved copy. A full or
// blocked storage is ignored: the prefs then last until the page closes.
export function saveModelListPrefs(store: SceneStore | undefined, prefs: ModelListPrefs): void {
  if (!store) return;
  const clean = cleanModelListPrefs(prefs);
  try {
    if (isDefault(clean)) store.removeItem(MODEL_LIST_STORAGE_KEY);
    else store.setItem(MODEL_LIST_STORAGE_KEY, JSON.stringify(clean));
  } catch {
    // Private mode or quota: keep going without saving.
  }
}
