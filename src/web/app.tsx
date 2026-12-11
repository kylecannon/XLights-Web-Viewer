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
//   settings    the open folder's per-prop settings (prop-settings.ts), by xlId:
//               get(xlId), set(xlId, settings), ids(), status(), flush(),
//               owner (the SettingsOwner)

import { startInputLog } from './dev/input-log.ts';
import { Player } from './player.ts';
import { loadScene, saveScene, SCENE_STORAGE_KEY } from './scene.ts';
import { CONTROLS_STORAGE_KEY, loadControls, saveControls } from './controls.ts';
import { browserStore, keepStored } from './stored.ts';
import { mountApp } from './ui/mount.tsx';
import type { CatalogueEntry } from './ui/player-like.ts';
import type { SettingsNote } from './ui/App.tsx';
import type { PropSettingsView } from './ui/lamps.ts';
import {
  canPickFolder,
  catalogueShow,
  fromFileInput,
  openSequence,
  openShowRoute,
  pickShowFolder,
  readSettingsText,
  sameShowFolder,
  settingsTarget,
  takeDrop,
} from './sources/index.ts';
import type { Catalogue, OpenedSequence, SequenceEntry, ShowFolder } from './sources/index.ts';
import { LastOpen } from './retry.ts';
import { PropSettingsStore, SETTINGS_FILE, SettingsOwner, SettingsSaver } from './prop-settings.ts';
import type { PropSettings, SaveState } from './prop-settings.ts';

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
  '.obj', '.mtl', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.tga', '.json',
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
  // A later go adds to the same show, so its settings stay as they are, with
  // any changes not yet downloaded, unless this go brings a settings file.
  const adding = picked.length > 0 && !files.some((f) => f.name === SETTINGS_FILE);
  const folder = fromFileInput(addPicked(files));
  if (folder) void openFolder(folder, { picks: true, addingPicks: adding });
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
// What Try again repeats: the last open started. The interface gets the button
// only while there is one.
const lastOpen = new LastOpen(() => syncRetry());
// The way back to the sequence on screen, for a read error in it: that error
// belongs to this sequence, whatever was opened since. Not kept for picked
// files, which are snapshots of what was on disk when picked: reading them
// again after a change fails the same way.
let shownRetry: (() => Promise<void>) | null = null;
function retryShown(): void {
  // A failed load of something else is the last open's to repeat.
  if (shownRetry && (player.canResume || !lastOpen.available)) void shownRetry();
  else lastOpen.run();
}
function syncRetry(): void {
  ui.update({
    onRetry: lastOpen.available ? lastOpen.run : undefined,
    onRetryPlayer: shownRetry || lastOpen.available ? retryShown : undefined,
  });
}
// Each open bumps this; an older one that finishes late changes nothing.
let openToken = 0;

function entryOf(e: SequenceEntry): CatalogueEntry {
  return { id: e.path, name: e.title, folder: e.folder, size: e.size, hasAudio: e.song.status === 'found', noSong: e.song.status === 'none' };
}

// ------------------------------------------------------------------ per-prop settings

// The open folder's settings file, read when the folder opens and saved a
// second after each change: into the folder (the dev server's route, or a
// picked folder once it allows writing), else offered as a download. One
// owner for the page's life; each open puts a new saver in it.
const settings = new SettingsOwner();
// The saver of the last show opened with Choose files, which a later go keeps.
let pickedSaver: SettingsSaver | null = null;
// The folder whose settings are open, so reopening it can keep them.
let settingsFolder: ShowFolder | null = null;

// Notes are kept per state object (and whether the show is the one open), so
// a note dismissed stays dismissed until its saver's state changes.
const noteCache = { open: new WeakMap<SaveState, SettingsNote>(), before: new WeakMap<SaveState, SettingsNote>() };
const noteKeys = new WeakMap<SettingsSaver, string>();
let nextNoteKey = 1;

function noteFor(saver: SettingsSaver, before: boolean): SettingsNote | undefined {
  const s = saver.state;
  const cache = before ? noteCache.before : noteCache.open;
  const cached = cache.get(s);
  if (cached) return cached;
  let key = noteKeys.get(saver);
  if (key === undefined) noteKeys.set(saver, (key = `settings-${nextNoteKey++}`));
  const allow = { label: 'Allow', run: () => void saver.allow() };
  // A show opened before: dismissing lets its changes go, and says so.
  const dismiss = before ? { label: 'Discard', run: () => settings.discard(saver) } : undefined;
  let note: SettingsNote | undefined;
  switch (s.state) {
    case 'saved':
      if (!before) note = { key, kind: 'saved', text: 'Saved' };
      break;
    case 'offer-download':
      note = {
        key,
        kind: 'offer',
        text: before
          ? `Settings changed in the show you had open before. To keep them, download ${SETTINGS_FILE} and put it in that show's folder.`
          : `Settings changed. To keep them, download ${SETTINGS_FILE} and put it in the show folder.`,
        action: { label: 'Download', run: () => downloadSettings(saver) },
        dismiss,
      };
      break;
    case 'needs-permission':
      note = {
        key,
        kind: 'offer',
        text: before
          ? 'Settings changed in the show you had open before need your permission to be saved to its folder.'
          : 'Saving settings to the show folder needs your permission.',
        action: allow,
        dismiss,
      };
      break;
    case 'failed':
      note = {
        key,
        kind: 'problem',
        text: `${before ? 'Settings for the show you had open before' : 'Settings'} not saved: ${s.reason}`,
        action: { label: 'Try saving again', run: allow.run },
        dismiss,
      };
      break;
    case 'blocked':
      note = {
        key,
        kind: 'problem',
        text:
          s.why === 'broken'
            ? `This show's ${SETTINGS_FILE} could not be read, so changes made here are not saved. Fix or remove the file, then open the show again.`
            : `This show's ${SETTINGS_FILE} was written by another version of the viewer, so changes made here are not saved.`,
      };
      break;
    default:
      break;
  }
  if (note) cache.set(s, note);
  return note;
}

function settingsNotes(): SettingsNote[] {
  const notes = [settings.saver && noteFor(settings.saver, false), ...settings.left().map((s) => noteFor(s, true))];
  return notes.filter((n): n is SettingsNote => n !== undefined && n !== null);
}

settings.onState(() => ui.update({ settingsNotes: settingsNotes() }));

// The player draws each prop as its settings say (a flood lamp, for one):
// it reads them through settings, and hears of every change, including
// another folder's settings taking their place.
const propSettings = (xlId: string): PropSettings => settings.get(xlId);
player.setPropSettings(propSettings);
// The settings saver in use when the show on screen loaded. Another folder
// opened since, before one of its sequences loads, has other props: the old
// show stays on screen meanwhile, and nothing of it may be written into the
// new folder's file. So the Models drawer offers neither Lamp nor Aim until
// a sequence of the open folder has loaded, and aiming stops.
let shownSaver: SettingsSaver | null = null;
const settingsShown = (): boolean => settings.saver !== null && settings.saver === shownSaver;
// The Models drawer reads the settings through a new view after each change,
// so it draws again; the player has moved the floods by then.
const propsView = (): PropSettingsView | undefined =>
  settingsShown()
    ? {
        get: (xlId) => settings.get(xlId),
        set: (xlId, value, name) => settingsShown() && settings.set(xlId, value, name),
      }
    : undefined;
function showProps(): void {
  if (!settingsShown()) player.stopAim();
  ui.update({ props: propsView() });
}
settings.subscribe(() => {
  player.setPropSettings(propSettings);
  showProps();
});
// A lamp aimed by clicking the house: the prop's whole aim list, saved with
// the rest of its settings.
player.onAim = (xlId, name, aim) => {
  if (settingsShown()) settings.set(xlId, { ...settings.get(xlId), aim }, name);
};

function downloadSettings(saver: SettingsSaver): void {
  const url = URL.createObjectURL(new Blob([saver.takeDownload()], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = SETTINGS_FILE;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

// The folder's settings, read and ready to put in use.
async function openSettings(folder: ShowFolder): Promise<SettingsSaver> {
  return new SettingsSaver(new PropSettingsStore(await readSettingsText(folder)), settingsTarget(folder));
}

// Closing the page with changes that would not land (a download not taken, a
// click to allow, a picked folder's write) asks first. A change waiting on
// the dev route is sent as the page goes, as a keepalive request.
window.addEventListener('beforeunload', (e) => {
  if (settings.atRisk) e.preventDefault();
});
window.addEventListener('pagehide', () => void settings.flush());

// from.picks: the folder is the files picked so far; addingPicks: this go
// added to them, so the show's settings stay.
async function openFolder(folder: ShowFolder, from: { picks?: boolean; addingPicks?: boolean } = {}): Promise<void> {
  lastOpen.remember(() => openFolder(folder, from));
  const token = ++openToken;
  ui.update({ sourceBusy: folder.name !== '' ? `Reading ${folder.name}…` : 'Reading the show…', sourceError: undefined });
  try {
    // Changes still waiting go to the folder first, so reopening the same
    // folder reads them. Changes that cannot go yet stay with their folder's
    // saver, which the owner holds and the notes show.
    // The open settings stay as they are for a later go of picked files, and
    // for the same folder reopened while they still have changes to save (a
    // click to allow, a failed write): the file read anew would lack them,
    // and its next save would write over them.
    await settings.flush();
    const open = settings.saver;
    const keep =
      open !== null &&
      ((from.addingPicks === true && open === pickedSaver) ||
        (open.unsaved && settingsFolder !== null && (await sameShowFolder(settingsFolder, folder))));
    const kept = keep ? open : null;
    const [cat, saver] = await Promise.all([catalogueShow(folder), kept ? Promise.resolve(kept) : openSettings(folder)]);
    if (token !== openToken) {
      if (saver !== kept) saver.dispose();
      return;
    }
    catalogue = cat;
    settings.adopt(saver);
    settingsFolder = kept ? settingsFolder : folder; // a kept saver writes where it always did
    pickedSaver = from.picks === true ? saver : null;
    ui.update({ catalogue: cat.sequences.map(entryOf), currentId: undefined, sourceBusy: undefined });
    if (cat.sequences.length === 1) await openEntry(cat.sequences[0], token);
  } catch (err) {
    if (token !== openToken) return;
    ui.update({ sourceBusy: undefined, sourceError: errorText(err) });
  }
}

// retry: this is Try again, so after a frame read failed the player puts the
// same sequence back where it stopped.
// from: the catalogue the entry belongs to, which is not the current one when a
// read error in the sequence on screen is retried after another folder opened.
async function openEntry(entry: SequenceEntry, token = ++openToken, retry = false, from: Catalogue | null = catalogue): Promise<void> {
  let cat = from;
  if (!cat) return;
  const current = cat.sequences === catalogue?.sequences; // a fresh listing keeps the same entries
  const origin = cat;
  lastOpen.remember(() => openEntry(entry, undefined, true, origin));
  ui.update({ sourceBusy: `Opening ${entry.title}…`, sourceError: undefined, ...(current ? { currentId: entry.path } : {}) });
  try {
    // A sequence rendered again since the folder was listed has a new size:
    // the folder lists its files again before this one is read.
    if (retry && cat.folder.fresh) {
      cat = { ...cat, folder: cat.folder.fresh() };
      if (current) catalogue = cat;
    }
    const opened = await openSequence(cat, entry);
    if (token !== openToken) return;
    lastOpened = opened;
    ui.update({
      sourceBusy: undefined,
      notices: opened.problems.map((p) => p.message),
      ...(current ? { catalogue: cat.sequences.map(entryOf) } : {}), // the song match may have changed
    });
    await player.load(opened.inputs, { resume: retry, key: entry.path });
    if (token === openToken) {
      if (current) {
        settings.store?.setNames(player.models());
        shownSaver = settings.saver;
        showProps();
      }
      if (player.getState().status === 'ready') {
        const shown = cat;
        shownRetry = shown.folder.kind === 'files' ? null : () => openEntry(entry, undefined, true, shown);
        syncRetry();
      }
    }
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
    (err: unknown) => {
      lastOpen.remember(pickFolder);
      ui.update({ sourceError: errorText(err) });
    },
  );
}

function openDevShow(): void {
  lastOpen.remember(openDevShow);
  ui.update({ sourceError: undefined });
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
  props: undefined,
  onPickFolder: pickFolder,
  onPickFiles: () => fileInput.click(),
  // Runs inside the drop event: takeDrop reads every item before returning.
  onDrop: (dt) => {
    // A drop's files are only readable inside the drop event, so a failed one
    // cannot be repeated; the button would repeat the open before it.
    lastOpen.forget();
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
  settings: {
    file: SETTINGS_FILE,
    owner: settings,
    get: (xlId: string): PropSettings => settings.get(xlId),
    // False with no folder open, for an unusable xlId, or when nothing changed.
    set: (xlId: string, value: PropSettings | undefined): boolean =>
      settings.set(xlId, value, player.models().find((m) => m.xlId === xlId)?.name),
    ids: (): string[] => settings.ids(),
    status: () => {
      const s = settings.saver;
      return (
        s && {
          file: s.store.status,
          save: s.state,
          target: s.kind,
          unsaved: s.unsaved,
          atRisk: settings.atRisk,
          left: settings.left().map((l) => ({ save: l.state, target: l.kind })),
        }
      );
    },
    flush: (): Promise<void> => settings.flush(),
  },
};
