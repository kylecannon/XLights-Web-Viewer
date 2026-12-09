// The Models drawer's list (src/web/ui/model-list.ts): natural order, sorting,
// grouping by type, filtering, and the kept sort and folded groups.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  cleanModelListPrefs,
  filterModels,
  groupModels,
  isGroupOpen,
  loadModelListPrefs,
  MAX_COLLAPSED,
  MAX_TYPE_LENGTH,
  MODEL_LIST_STORAGE_KEY,
  naturalCompare,
  revealGroup,
  saveModelListPrefs,
  sortModels,
} from '../src/web/ui/model-list.ts';
import type { SettingsStore } from '../src/web/stored.ts';
import type { ModelInfo } from '../src/web/types.ts';

class MapStore implements SettingsStore {
  readonly map = new Map<string, string>();
  getItem(k: string): string | null {
    return this.map.get(k) ?? null;
  }
  setItem(k: string, v: string): void {
    this.map.set(k, v);
  }
  removeItem(k: string): void {
    this.map.delete(k);
  }
}

class ThrowingStore implements SettingsStore {
  getItem(): string | null {
    throw new Error('blocked');
  }
  setItem(): void {
    throw new Error('quota');
  }
  removeItem(): void {
    throw new Error('blocked');
  }
}

function m(name: string, displayAs: string, nodeCount = 10): ModelInfo {
  return { name, displayAs, nodeCount, bboxMin: [0, 0, 0], bboxMax: [1, 1, 1] };
}

test('natural order: numbers by value, case-insensitive, stable on ties', () => {
  const names = ['Prop-10', 'prop-2', 'Prop-1', 'Demo 3', 'demo 20', 'Demo 100', 'Prop-2'];
  assert.deepEqual(names.slice().sort(naturalCompare), ['Demo 3', 'demo 20', 'Demo 100', 'Prop-1', 'Prop-2', 'prop-2', 'Prop-10']);
  assert.ok(naturalCompare('Demo 9', 'Demo 10') < 0);
  assert.ok(naturalCompare('demo b', 'Demo A') > 0);
  assert.equal(naturalCompare('Same', 'Same'), 0);
  // Equal but for case: a fixed order either way round.
  assert.equal(Math.sign(naturalCompare('a', 'A')), -Math.sign(naturalCompare('A', 'a')));
  assert.notEqual(naturalCompare('a', 'A'), 0);
});

test('sorting by name or by node count, most first, ties by name', () => {
  const list = [m('Demo 10', 'Arches', 50), m('Demo 2', 'Arches', 300), m('Demo 1', 'Tree', 50), m('demo 3', 'Tree', 300)];
  assert.deepEqual(
    sortModels(list, 'name').map((x) => x.name),
    ['Demo 1', 'Demo 2', 'demo 3', 'Demo 10'],
  );
  assert.deepEqual(
    sortModels(list, 'nodes').map((x) => x.name),
    ['Demo 2', 'demo 3', 'Demo 1', 'Demo 10'],
  );
  // The input is left as it was.
  assert.equal(list[0].name, 'Demo 10');
});

test('grouping by type: groups in natural order, each sorted, counts by length', () => {
  const list = [m('Demo line 2', 'Single Line'), m('Demo arch 10', 'Arches'), m('Demo arch 9', 'Arches'), m('Demo line 1', 'Single Line'), m('Demo tree', 'Tree', 900)];
  const groups = groupModels(list, 'name');
  assert.deepEqual(
    groups.map((g) => [g.type, g.models.map((x) => x.name)]),
    [
      ['Arches', ['Demo arch 9', 'Demo arch 10']],
      ['Single Line', ['Demo line 1', 'Demo line 2']],
      ['Tree', ['Demo tree']],
    ],
  );
  assert.deepEqual(groupModels([], 'name'), []);
});

test('filtering searches names and types, every word, any case', () => {
  const list = [m('Demo model 1', 'Arches'), m('Demo model 2', 'Single Line'), m('Demo prop', 'Tree')];
  assert.deepEqual(filterModels(list, '').map((x) => x.name), ['Demo model 1', 'Demo model 2', 'Demo prop']);
  assert.deepEqual(filterModels(list, '  ').length, 3);
  assert.deepEqual(filterModels(list, 'ARCH').map((x) => x.name), ['Demo model 1']);
  assert.deepEqual(filterModels(list, 'single model').map((x) => x.name), ['Demo model 2']);
  assert.deepEqual(filterModels(list, 'tree PROP').map((x) => x.name), ['Demo prop']);
  assert.deepEqual(filterModels(list, 'nothing'), []);
});

test('prefs from anything: known sort, distinct bounded strings', () => {
  assert.deepEqual(cleanModelListPrefs(undefined), { sort: 'name', collapsed: [] });
  assert.deepEqual(cleanModelListPrefs(null), { sort: 'name', collapsed: [] });
  assert.deepEqual(cleanModelListPrefs('nodes'), { sort: 'name', collapsed: [] });
  assert.deepEqual(cleanModelListPrefs({ sort: 'nodes', collapsed: ['Tree', 'Arches'] }), { sort: 'nodes', collapsed: ['Tree', 'Arches'] });
  assert.deepEqual(cleanModelListPrefs({ sort: 'size', collapsed: 'Tree' }), { sort: 'name', collapsed: [] });
  assert.deepEqual(
    cleanModelListPrefs({ sort: 'name', collapsed: ['Tree', 'Tree', '', 7, null, { a: 1 }, 'x'.repeat(MAX_TYPE_LENGTH + 1), 'Arches'], extra: true }),
    { sort: 'name', collapsed: ['Tree', 'Arches'] },
  );
  const many = Array.from({ length: MAX_COLLAPSED + 50 }, (_, i) => `Type ${i}`);
  assert.equal(cleanModelListPrefs({ collapsed: many }).collapsed.length, MAX_COLLAPSED);
});

test('prefs save and load under one versioned key; defaults clear it', () => {
  const store = new MapStore();
  assert.deepEqual(loadModelListPrefs(store), { sort: 'name', collapsed: [] });
  saveModelListPrefs(store, { sort: 'nodes', collapsed: ['Tree'] });
  assert.equal(MODEL_LIST_STORAGE_KEY, 'xlwv.models.v1');
  assert.deepEqual(JSON.parse(store.getItem(MODEL_LIST_STORAGE_KEY) ?? 'null'), { sort: 'nodes', collapsed: ['Tree'] });
  assert.deepEqual(loadModelListPrefs(store), { sort: 'nodes', collapsed: ['Tree'] });
  saveModelListPrefs(store, { sort: 'name', collapsed: [] });
  assert.equal(store.getItem(MODEL_LIST_STORAGE_KEY), null);
  // What is saved is cleaned first.
  saveModelListPrefs(store, { sort: 'name', collapsed: ['Tree', 'Tree', ''] });
  assert.deepEqual(JSON.parse(store.getItem(MODEL_LIST_STORAGE_KEY) ?? 'null'), { sort: 'name', collapsed: ['Tree'] });
});

test('unreadable or blocked storage gives the defaults and saving never throws', () => {
  const store = new MapStore();
  store.setItem(MODEL_LIST_STORAGE_KEY, '{not json');
  assert.deepEqual(loadModelListPrefs(store), { sort: 'name', collapsed: [] });
  store.setItem(MODEL_LIST_STORAGE_KEY, JSON.stringify({ sort: 'nodes', collapsed: [1, 'Tree'] }));
  assert.deepEqual(loadModelListPrefs(store), { sort: 'nodes', collapsed: ['Tree'] });
  assert.deepEqual(loadModelListPrefs(new ThrowingStore()), { sort: 'name', collapsed: [] });
  assert.deepEqual(loadModelListPrefs(undefined), { sort: 'name', collapsed: [] });
  assert.doesNotThrow(() => saveModelListPrefs(new ThrowingStore(), { sort: 'nodes', collapsed: [] }));
  assert.doesNotThrow(() => saveModelListPrefs(undefined, { sort: 'nodes', collapsed: [] }));
});

test('a group revealed for one selection stays open when the selection moves to another group', () => {
  const folded = new Set(['Arches', 'Tree']);
  const base = { filtering: false, folded, filterFolded: new Set<string>() };
  let revealed: ReadonlySet<string> = revealGroup(new Set(), 'Arches');
  assert.equal(isGroupOpen('Arches', { ...base, revealed }), true);
  assert.equal(isGroupOpen('Tree', { ...base, revealed }), false);
  // The selection moves to a Tree model: Arches, where focus may sit, stays.
  revealed = revealGroup(revealed, 'Tree');
  assert.equal(isGroupOpen('Arches', { ...base, revealed }), true);
  assert.equal(isGroupOpen('Tree', { ...base, revealed }), true);
  // Nothing selected, or a group already revealed, changes nothing.
  assert.equal(revealGroup(revealed, undefined), revealed);
  assert.equal(revealGroup(revealed, 'Tree'), revealed);
  // Without a reveal the folded prefs rule; while filtering, the filter's own.
  const none = new Set<string>();
  assert.equal(isGroupOpen('Arches', { ...base, revealed: none }), false);
  assert.equal(isGroupOpen('Custom', { ...base, revealed: none }), true);
  assert.equal(isGroupOpen('Arches', { filtering: true, folded, filterFolded: new Set(['Custom']), revealed: none }), true);
  assert.equal(isGroupOpen('Custom', { filtering: true, folded, filterFolded: new Set(['Custom']), revealed: none }), false);
  assert.equal(isGroupOpen('Custom', { filtering: true, folded, filterFolded: new Set(['Custom']), revealed: new Set(['Custom']) }), true);
});
