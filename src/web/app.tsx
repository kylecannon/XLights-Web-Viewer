// The viewer page: one Player on the canvas, the React interface over it
// (src/web/ui), and the show sources (src/web/sources) that turn what the
// person gives (a show folder, dropped files, picked files, or the dev server's
// show) into what the player loads.
//
// window.__xlwv, for browser checks:
//   player      the Player
//   state()     player.getState()
//   live()      player.debug(): clock time, frame on screen, frame wanted, draws
//   opened()    how the last sequence was opened: where its layout, networks
//               and .xsq came from, its song, its meshes and its problems
//   catalogue() the open folder's sequence count and song matches

import { startInputLog } from './dev/input-log.ts';
import { Player } from './player.ts';
import { loadScene, saveScene, SCENE_STORAGE_KEY } from './scene.ts';
import { CONTROLS_STORAGE_KEY, loadControls, saveControls } from './controls.ts';
import { browserStore, keepStored } from './stored.ts';
import { mountApp } from './ui/mount.tsx';
import type { CatalogueEntry } from './ui/player-like.ts';
import { canPickFolder, catalogueShow, fromFileInput, openSequence, openShowRoute, pickShowFolder, takeDrop } from './sources/index.ts';
import type { Catalogue, OpenedSequence, SequenceEntry, ShowFolder } from './sources/index.ts';

const canvas = document.getElementById('view') as HTMLCanvasElement | null;
const uiRoot = document.getElementById('ui');
if (!canvas || !uiRoot) throw new Error('the page needs #view and #ui');
// The selected model's outline is drawn here, over the canvas, so a recording
// (a copy of #view) never shows it.
const outline = document.getElementById('outline');

let created: Player;
try {
  created = new Player(canvas, { overlay: outline instanceof HTMLCanvasElement ? outline : undefined });
} catch (err) {
  // No WebGL2, or the context could not be set up: say so instead of a dead page.
  uiRoot.className = 'fatal';
  uiRoot.textContent = `This browser cannot draw the show: ${errorText(err)}`;
  throw err;
}
const player = created;

// ?debug=input: a readout of raw wheel and gesture events and the zoom each
// one made, for tuning trackpad input on the person's own device.
if (new URLSearchParams(location.search).get('debug') === 'input') {
  startInputLog(() => player.camera.current().zoom);
}

// The Scene panel's settings and its Controls last from visit to visit in this
// browser, and a change in one tab reaches the others (the storage event), so
// a tab never saves over another's newer settings with its stale copy.
const store = browserStore();
const subscribe = (fn: () => void): (() => void) => player.subscribe(fn);
keepStored({
  key: SCENE_STORAGE_KEY,
  events: window,
  load: () => loadScene(store),
  save: (s) => saveScene(store, s),
  read: () => player.getState().scene,
  apply: (s) => player.setScene(s),
  subscribe,
});
keepStored({
  key: CONTROLS_STORAGE_KEY,
  events: window,
  load: () => loadControls(store),
  save: (c) => saveControls(store, c),
  read: () => player.getState().controls,
  apply: (c) => player.setControls(c),
  subscribe,
});

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

// ------------------------------------------------------------------ file inputs

const ACCEPT = [
  '.fseq', '.xml', '.xsq', '.mp3', '.m4a', '.ogg', '.oga', '.wav', '.aac', '.flac',
  '.obj', '.mtl', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.tga',
].join(',');

function hiddenInput(folder: boolean): HTMLInputElement {
  const input = document.createElement('input');
  input.type = 'file';
  input.multiple = true;
  input.hidden = true;
  if (folder) input.webkitdirectory = true;
  else input.accept = ACCEPT;
  document.body.append(input);
  return input;
}

const fileInput = hiddenInput(false);
const folderInput = hiddenInput(true);

// Files picked so far, so a sequence and its song can be picked in several
// goes. A pick that holds an .fseq replaces the sequences picked before.
let picked: File[] = [];

function addPicked(files: File[]): File[] {
  const isSeq = (f: File): boolean => /\.fseq$/i.test(f.name);
  const replacing = files.some(isSeq);
  const kept = picked.filter((p) => !(replacing && isSeq(p)) && !files.some((f) => f.name === p.name));
  picked = [...kept, ...files];
  return picked;
}

fileInput.addEventListener('change', () => {
  const files = fileInput.files ? Array.from(fileInput.files) : [];
  fileInput.value = '';
  const folder = fromFileInput(addPicked(files));
  if (folder) void openFolder(folder);
});

folderInput.addEventListener('change', () => {
  const folder = folderInput.files ? fromFileInput(folderInput.files) : undefined;
  folderInput.value = '';
  if (folder) {
    picked = [];
    void openFolder(folder);
  }
});

// ------------------------------------------------------------------ opening

let catalogue: Catalogue | null = null;
let lastOpened: OpenedSequence | null = null;
// Each open bumps this; an older one that finishes late changes nothing.
let openToken = 0;

function entryOf(e: SequenceEntry): CatalogueEntry {
  return { id: e.path, name: e.title, folder: e.folder, size: e.size, hasAudio: e.song.status === 'found', noSong: e.song.status === 'none' };
}

async function openFolder(folder: ShowFolder): Promise<void> {
  const token = ++openToken;
  ui.update({ sourceBusy: folder.name !== '' ? `Reading ${folder.name}…` : 'Reading the show…', sourceError: undefined });
  try {
    const cat = await catalogueShow(folder);
    if (token !== openToken) return;
    catalogue = cat;
    ui.update({ catalogue: cat.sequences.map(entryOf), currentId: undefined, sourceBusy: undefined });
    if (cat.sequences.length === 1) await openEntry(cat.sequences[0], token);
  } catch (err) {
    if (token !== openToken) return;
    ui.update({ sourceBusy: undefined, sourceError: errorText(err) });
  }
}

async function openEntry(entry: SequenceEntry, token = ++openToken): Promise<void> {
  const cat = catalogue;
  if (!cat) return;
  ui.update({ currentId: entry.path, sourceBusy: `Opening ${entry.title}…`, sourceError: undefined });
  try {
    const opened = await openSequence(cat, entry);
    if (token !== openToken) return;
    lastOpened = opened;
    ui.update({
      sourceBusy: undefined,
      notices: opened.problems.map((p) => p.message),
      catalogue: cat.sequences.map(entryOf), // the song match may have changed
    });
    await player.load(opened.inputs);
  } catch (err) {
    if (token !== openToken) return;
    ui.update({ sourceBusy: undefined, sourceError: errorText(err) });
  }
}

function pickFolder(): void {
  if (!canPickFolder()) {
    folderInput.click();
    return;
  }
  pickShowFolder().then(
    (folder) => {
      if (!folder) return;
      picked = [];
      void openFolder(folder);
    },
    (err: unknown) => ui.update({ sourceError: errorText(err) }),
  );
}

function openDevShow(): void {
  openShowRoute().then(
    (folder) => {
      if (folder) void openFolder(folder);
      else ui.update({ sourceError: 'The server was started without a show folder (XLWV_SHOW).' });
    },
    (err: unknown) => ui.update({ sourceError: errorText(err) }),
  );
}

// ------------------------------------------------------------------ the interface

const ui = mountApp(uiRoot, {
  player,
  catalogue: [],
  currentId: undefined,
  devShowAvailable: false,
  onPickFolder: pickFolder,
  onPickFiles: () => fileInput.click(),
  // Runs inside the drop event: takeDrop reads every item before returning.
  onDrop: (dt) => {
    takeDrop(dt).then(
      (folder) => {
        if (folder) void openFolder(folder);
      },
      (err: unknown) => ui.update({ sourceError: errorText(err) }),
    );
  },
  onOpenDevShow: openDevShow,
  onChooseSequence: (entry) => {
    const e = catalogue?.sequences.find((s) => s.path === entry.id);
    if (e) void openEntry(e);
  },
});

// The dev server offers its own show folder (XLWV_SHOW); the open screen then
// has a button for it.
fetch('/__show/__info.json')
  .then((r) => (r.ok ? r.json() : undefined))
  .then((j: { available?: boolean } | undefined) => {
    if (j?.available === true) ui.update({ devShowAvailable: true });
  })
  .catch(() => undefined);

(window as unknown as { __xlwv: unknown }).__xlwv = {
  player,
  state: () => player.getState(),
  live: () => player.debug(),
  opened: () =>
    lastOpened && {
      size: lastOpened.entry.size,
      compression: lastOpened.fseq.info.compression,
      layoutFrom: lastOpened.layoutFrom,
      networksFrom: lastOpened.networksFrom,
      xsqFrom: lastOpened.xsqFrom,
      song: lastOpened.song.status,
      meshes: lastOpened.meshes.map((m) => (m.path !== undefined ? 'found' : 'missing')),
      problems: lastOpened.problems.map((p) => p.code),
    },
  catalogue: () =>
    catalogue && {
      sequences: catalogue.sequences.length,
      songFound: catalogue.sequences.filter((s) => s.song.status === 'found').length,
    },
};
