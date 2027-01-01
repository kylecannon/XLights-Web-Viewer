// The viewer page: one Player on the canvas, the React interface over it
// (src/web/ui), and the show sources (src/web/sources) that turn what the
// person gives (a show folder, dropped files, picked files, or the dev server's
// show) into what the player loads. The demo show (src/web/demo) is made in
// the page on request and opened the same way.
//
// window.__xlwv, for browser checks, where the server's show is (SERVER_SHOW):
//   player      the Player
//   state()     player.getState()
//   live()      player.debug(): clock time, frame on screen, frame wanted, draws
//   settled()   resolves once nothing of the show is still being downloaded
//               (Player.settled), as a Skull's meshes are after its first frame
//   opened()    how the last sequence was opened: where its layout, networks
//               and .xsq came from, its song, its meshes and its problems
//   catalogue() the open folder's sequence count and song matches
//   reload()    reloading when files change: on, the source watched (http,
//               directory or null), the files, whether the .fseq is being
//               written, what holds a reload back (waitingOn: recording,
//               aiming or null), and the reloads done
//   settings    the open folder's per-prop settings (prop-settings.ts), by xlId:
//               get(xlId), set(xlId, settings), ids(), status(), flush(),
//               owner (the SettingsOwner)

import { sharedAudioContext } from './audio.ts';
import { Player } from './player.ts';
import type { SongFeed } from './types.ts';
import { loadScene, saveScene, SCENE_STORAGE_KEY } from './scene.ts';
import { CONTROLS_STORAGE_KEY, loadControls, saveControls } from './controls.ts';
import { loadVolume, saveVolume, VOLUME_STORAGE_KEY } from './volume.ts';
import { browserStore, keepStored } from './stored.ts';
import { LAYOUT_2D_NOTICE, loadDismissed, noticeDue, saveDismissed, showIds, withDismissed } from './layout-notice.ts';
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
import { isShowFilesMessage, pollFiles, SHOW_FILES_EVENT } from './sources/index.ts';
import type { FilePoll, ShowFilesMessage, Stamp } from './sources/index.ts';
import { HotReload, loadReloadSwitch, RELOAD_STORAGE_KEY, saveReloadSwitch, watchedFiles } from './hot-reload.ts';
import type { HeldBy } from './hot-reload.ts';
import { LastOpen } from './retry.ts';
import { pageScript, siteParts } from './site-code.ts';
import { Opens } from './opens.ts';
import type { Turn } from './opens.ts';
import type { CreditPart, DemoShow } from './demo/index.ts'; // the module itself loads on the click
import { PropSettingsStore, SETTINGS_FILE, SettingsOwner, SettingsSaver } from './prop-settings.ts';
import type { PropSettings, SaveState } from './prop-settings.ts';
import { LiveLink } from './live.ts';
import { isLiveStatus, LIVE_BYE_PATH, LIVE_EVENT, LIVE_STATUS_EVENT } from './live-protocol.ts';
import type { LightsControls } from './ui/PlayerChrome.tsx';
// Used only under import.meta.hot below, so the build drops them and their styles.
import { LightsGuard } from './ui/LightsGuard.tsx';
import { LightsButton, LightsDrawer, LightsNumbers, LightsRate } from './ui/LightsDrawer.tsx';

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
// one made, for tuning trackpad input on the person's own device. A script of
// its own, as no visitor needs it.
if (new URLSearchParams(location.search).get('debug') === 'input') {
  void import('./dev/input-log.ts').then((m) => m.startInputLog(() => player.camera.current().zoom));
}

// The Scene panel's settings, its Controls and the volume last from visit to
// visit in this browser, and a change in one tab reaches the others (the
// storage event), so a tab never saves over another's newer settings with its
// stale copy.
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
// The player bar's volume and mute, the same way.
keepStored({
  key: VOLUME_STORAGE_KEY,
  events: window,
  load: () => loadVolume(store),
  save: (v) => saveVolume(store, v),
  read: () => player.getState().volume,
  apply: (v) => player.setVolume(v),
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

// Send to lights, on the dev server only (set up below the interface).
let live: LiveLink | null = null;

let catalogue: Catalogue | null = null;
let lastOpened: OpenedSequence | null = null;
// What Try again repeats: the last open started. The interface gets the button
// only while there is one.
const lastOpen = new LastOpen(() => syncRetry());
// The way back to the sequence on screen, for a read error in it: that error
// belongs to this sequence, whatever was opened since. Not kept for picked
// files, which are snapshots of what was on disk when picked: reading them
// again after a change fails the same way.
let shownRetry: (() => Promise<unknown>) | null = null;
// The catalogue entry of the sequence on screen.
let shownEntry: SequenceEntry | null = null;
let shownFolder: ShowFolder | null = null; // and the folder it came from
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
// Each open is a turn (src/web/opens.ts): an older one that finishes late
// shows nothing, but its load may still end on screen.
const opens = new Opens();
// The notices shown for the sequence on screen.
let shownNotices: string[] = [];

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
        action: { label: 'Download', run: () => void downloadSettings(saver) },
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
    case 'blocked': {
      // Found at the open, or when a save read the file again.
      const why = s.why === 'broken' ? 'could not be read' : 'was written by another version of the viewer';
      note = {
        key,
        kind: 'problem',
        text: before
          ? `The ${SETTINGS_FILE} of the show you had open before ${why}, so the changes made to it are not saved.`
          : s.why === 'broken'
            ? `This show's ${SETTINGS_FILE} could not be read, so changes made here are not saved. Fix or remove the file, then open the show again.`
            : `This show's ${SETTINGS_FILE} was written by another version of the viewer, so changes made here are not saved.`,
        dismiss,
      };
      break;
    }
    default:
      break;
  }
  if (note) cache.set(s, note);
  return note;
}

function settingsNotes(): SettingsNote[] {
  const notes = [layoutNote, settings.saver && noteFor(settings.saver, false), ...settings.left().map((s) => noteFor(s, true))];
  return notes.filter((n): n is SettingsNote => n !== undefined && n !== null);
}

settings.onState(() => ui.update({ settingsNotes: settingsNotes() }));

// ------------------------------------------------------------------ 2D layouts

// A show laid out in 2D gets a notice beside the settings notes when it
// opens, until "Got it", which keeps it away for that show in this browser
// (layout-notice.ts). Each load on screen (a new report) decides again; a
// load of the same show after "Got it" finds it dismissed.
let layoutNote: SettingsNote | undefined;
let layoutReport: unknown;
let layoutShow = ''; // the ids of the show layoutNote is for
function setLayoutNote(note: SettingsNote | undefined): void {
  if (note === layoutNote) return;
  layoutNote = note;
  ui.update({ settingsNotes: settingsNotes() });
}
player.subscribe((s) => {
  if (s.status !== 'ready' || s.report === layoutReport) return;
  layoutReport = s.report;
  const ids = showIds(player.models());
  if (!noticeDue(s.layout2d, ids, loadDismissed(store))) {
    setLayoutNote(undefined);
    return;
  }
  // Already up for this show (a reload); another 2D show gets its own, so
  // "Got it" keeps away the show on screen.
  const show = ids.join('\n');
  if (layoutNote && show === layoutShow) return;
  layoutShow = show;
  setLayoutNote({
    key: 'layout-2d',
    kind: 'offer',
    text: LAYOUT_2D_NOTICE,
    dismiss: {
      label: 'Got it',
      run: () => {
        saveDismissed(store, withDismissed(loadDismissed(store), ids));
        setLayoutNote(undefined);
      },
    },
  });
});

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
        visitOnly: settings.saver?.kind === 'visit',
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

async function downloadSettings(saver: SettingsSaver): Promise<void> {
  const url = URL.createObjectURL(new Blob([await saver.takeDownload()], { type: 'application/json' }));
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
// the dev route is sent as the page goes, as a keepalive request the server
// merges like any save (SettingsSaver.unload).
window.addEventListener('beforeunload', (e) => {
  if (settings.atRisk) e.preventDefault();
});
window.addEventListener('pagehide', () => settings.unload());

// ------------------------------------------------------------------ reloading when files change

// The sequence on screen is opened again, in place, when xLights saves or
// renders it or saves the layout (hot-reload.ts). The dev server says what
// changed over its HMR websocket; a folder chosen with the folder picker (or
// dropped, in Chrome) is polled; picked files are snapshots and are not
// watched. A switch in the Scene drawer turns it off, kept in this browser.

// The open sequence's files, how to open it again, and how changes reach the
// page: the dev server's messages or a poll of the folder.
// reload resolves 'held' when it did not reload because a recording or aiming
// started while it read the files.
let watched: { folder: ShowFolder; paths: string[]; reload: () => Promise<'held' | undefined> } | null = null;
let poll: FilePoll | null = null;
let reloads = 0; // for browser checks
// "Updated from disk", or that a recording or aiming holds the reload back.
let reloadNote: SettingsNote | undefined;
// The files the dev server said settled in the last minute, and when: a file
// written while another sequence was being opened reloads it once it is on
// screen (startWatching).
let settledLately: { path: string; at: number }[] = [];

function heldBy(): HeldBy | undefined {
  const s = player.getState();
  return s.recording.active ? 'recording' : s.aiming !== undefined ? 'aiming' : undefined;
}

const hot = new HotReload({
  now: () => performance.now(),
  setTimeout: (fn, ms) => window.setTimeout(fn, ms),
  clearTimeout: (h) => window.clearTimeout(h as number),
  heldBy,
  reload: async () => {
    const w = watched;
    if (w) return (await w.reload()) !== 'held';
  },
  checkNow: () => poll?.checkNow(),
  changed: () => syncHot(),
});
// A frame that fails to read while the file is being written holds the last
// frame quietly; the reload puts the new one in its place. A reload that
// fails while its files are still changing keeps the show on screen.
player.holdReadError = () => hot.readFailed();
player.holdLoadError = () => hot.loadFailed();

function filesChanged(m: ShowFilesMessage): void {
  if (m.kind === 'changing') hot.filesChanging(m.paths);
  else hot.filesSettled(m.paths);
}

if (import.meta.hot) {
  import.meta.hot.on(SHOW_FILES_EVENT, (data) => {
    if (!isShowFilesMessage(data)) return;
    if (data.kind === 'settled') {
      // The dev server's listing has the sizes from when it was read: the next
      // open lists the folder again, whatever is watched and with the switch off.
      catalogue?.folder.forget?.();
      watched?.folder.forget?.();
      const now = performance.now();
      settledLately = settledLately.filter((s) => now - s.at < 60_000).concat(data.paths.map((path) => ({ path, at: now })));
    }
    if (watched?.folder.kind === 'http') filesChanged(data);
  });
}

function setReloadNote(note: SettingsNote | undefined): void {
  reloadNote = note;
  ui.update({ reloadNote: note });
}

function syncHot(): void {
  if (hot.sequenceChanging) player.holdFrames(true);
  const held = hot.waitingOn;
  if (held) {
    // The .fseq changed: the frames read from the old copy would be wrong, so
    // the lights hold still until the reload.
    const what = hot.sequenceChanging ? 'The sequence changed on disk, so the lights hold still' : 'The show changed on disk. It reloads';
    const until = held === 'recording' ? 'the recording stops' : 'you finish aiming';
    const text = hot.sequenceChanging ? `${what} until ${until}, then it reloads.` : `${what} when ${until}.`;
    if (reloadNote?.text !== text) setReloadNote({ key: 'reload', kind: 'offer', text });
  } else if (reloadNote?.kind === 'offer') {
    setReloadNote(undefined);
  }
}

function startPoll(baseline?: Map<string, Stamp>): void {
  poll?.stop();
  poll = null;
  const w = watched;
  if (!w || w.folder.kind !== 'directory' || !hot.enabled) return;
  poll = pollFiles(w.folder, w.paths, filesChanged, {
    visible: () => document.visibilityState === 'visible',
    onVisibility: (fn) => {
      document.addEventListener('visibilitychange', fn);
      return () => document.removeEventListener('visibilitychange', fn);
    },
    baseline,
  });
}

// After a sequence loads: watch its files. Only the dev server's show (while
// the dev server runs, which can say what changed) and a folder handle can be.
// openedAt: when the person's open began (performance.now()), for one that
// was not a reload: what settled since was written while it was read.
function startWatching(cat: Catalogue, opened: OpenedSequence, reload: () => Promise<'held' | undefined>, openedAt?: number): void {
  const kind = cat.folder.kind;
  if (!(kind === 'directory' || (kind === 'http' && import.meta.hot))) {
    stopWatching();
    ui.update({ reloadWatchable: false });
    return;
  }
  ui.update({ reloadWatchable: true });
  const paths = watchedFiles(cat, opened);
  const samePoll = poll !== null && watched?.folder === cat.folder && watched.paths.join('\n') === paths.join('\n');
  // A new poll starts from the files as they were read: what the old one saw
  // changing would never settle.
  if (kind === 'directory' && !samePoll) hot.watch([]);
  watched = { folder: cat.folder, paths, reload };
  hot.watch(paths, opened.entry.path);
  if (!samePoll) startPoll(new Map(opened.read.map((f) => [f.path, { size: f.size, mtime: f.modified ?? 0 }])));
  if (kind === 'http' && openedAt !== undefined) {
    const since = settledLately.filter((s) => s.at >= openedAt).map((s) => s.path);
    if (since.length > 0) hot.filesSettled(since);
  }
}

// Nothing on screen can be watched.
function stopWatching(): void {
  poll?.stop();
  poll = null;
  watched = null;
  hot.watch([]);
}

// Told after the switch moves, so it is saved (keepStored, below).
const reloadListeners = new Set<() => void>();

function setReloading(on: boolean): void {
  const was = hot.enabled;
  hot.setEnabled(on);
  ui.update({ reloadOnChange: on });
  if (on === was) return;
  for (const fn of reloadListeners) fn();
  if (on) {
    startPoll();
  } else {
    poll?.stop();
    poll = null;
    // What was held back for a reload that will not come now.
    player.holdFrames(false);
    player.releaseHeldError();
    if (reloadNote?.kind === 'offer') setReloadNote(undefined);
  }
}

// from.picks: the folder is the files picked so far; addingPicks: this go
// added to them, so the show's settings stay.
// Resolves whether this open is still the newest one as it ends.
async function openFolder(folder: ShowFolder, from: { picks?: boolean; addingPicks?: boolean } = {}): Promise<boolean> {
  lastOpen.remember(() => openFolder(folder, from));
  const turn = opens.begin();
  // The sequence on screen stays watched, without reloading, until this ends.
  hot.setOpening(true);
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
    if (!turn.latest) {
      if (saver !== kept) saver.dispose();
      return false;
    }
    catalogue = cat;
    if (demoFit && folder !== demoFit.folder) demoFit = null;
    settings.adopt(saver);
    settingsFolder = kept ? settingsFolder : folder; // a kept saver writes where it always did
    pickedSaver = from.picks === true ? saver : null;
    ui.update({ catalogue: cat.sequences.map(entryOf), currentId: undefined, sourceBusy: undefined });
    if (cat.sequences.length === 1) await openEntry(cat.sequences[0], turn);
  } catch (err) {
    if (!turn.latest) return false;
    ui.update({ sourceBusy: undefined, sourceError: errorText(err) });
  } finally {
    if (turn.latest) hot.setOpening(false);
  }
  return turn.latest;
}

// ------------------------------------------------------------------ the demo show

// tourRequest: a new number asks the interface to start the tour (App.tsx).
let tourRequests = 0;

// The demo show being made, while it is: its turn, and whether to start the
// tour once it plays.
let demoBuild: { turn: Turn; tour: boolean } | null = null;
// The demo's folder and the fit of its saved cameras, while that folder is
// the one open: every load of it on screen (the first, and choosing it again
// from Sequences) hands the fit to the player, which refits the cameras
// whenever the window changes shape until another show loads, and puts the
// song's credit in the Status drawer until then. Forgotten when another
// folder opens. fit holds only the yard's corner points.
// song brings the rest of the demo's song: every load of the folder is given
// it, and the player that has the show on screen cancels it.
let demoFit: { folder: ShowFolder; fit: DemoShow['cameras']; credit: readonly CreditPart[]; song?: SongFeed } | null = null;

// Makes the demo show (src/web/demo, loaded only now) in web workers, saying
// how far it has got in words (demoProgress) and with a bar, then opens it
// like any folder and plays it, its song still coming on a slow connection;
// with tour, then starts the tour over it. Nothing else ever starts the tour
// from here.
// While it is being made, the demo button reads Stop and a second click on
// it stops the workers and goes back to the open screen as it was; Take the
// tour then only asks for the tour at the end. Any other open begun
// meanwhile stops the workers too (Turn.signal). Runs from the click: the
// AudioContext is resumed inside it, since play() comes after the awaits
// (Safari plays only what a gesture allowed).
function openDemo(tour: boolean): void {
  if (demoBuild?.turn.latest) {
    if (tour) {
      demoBuild.tour = true;
      return;
    }
    opens.begin(); // aborts the build's turn
    demoBuild = null;
    ui.update({ sourceBusy: undefined, sourceProgress: undefined, demoBuilding: false });
    return;
  }
  lastOpen.remember(() => openDemo(tour));
  picked = [];
  void sharedAudioContext()
    .resume()
    .catch(() => undefined);
  ui.update({ sourceBusy: 'Building the demo show… 0%', sourceProgress: null, sourceError: undefined, demoBuilding: true });
  const turn = opens.begin();
  const build = { turn, tour };
  demoBuild = build;
  void (async () => {
    let show: DemoShow;
    let credit: readonly CreditPart[];
    let said = '';
    let filled = 0; // how full the bar is, 0 to 1
    try {
      const demo = await pageScript(() => import('./demo/index.ts'));
      credit = demo.SONG_CREDIT;
      show = await demo.demoShow({
        aspect: window.innerWidth / Math.max(1, window.innerHeight),
        signal: turn.signal,
        onProgress: (p) => {
          if (!turn.latest) return;
          const { text, fraction } = demo.demoProgress(p, filled);
          if (text === said && Math.floor(fraction * 100) === Math.floor(filled * 100)) return;
          said = text;
          filled = fraction;
          ui.update({ sourceBusy: text, sourceProgress: fraction });
        },
      });
    } catch (err) {
      if (turn.latest) ui.update({ sourceBusy: undefined, sourceError: `The demo show could not be made: ${errorText(err)}` });
      return;
    } finally {
      if (demoBuild === build) {
        demoBuild = null;
        ui.update({ demoBuilding: false, sourceProgress: undefined });
      }
    }
    const { folder, song } = show;
    if (!turn.latest) {
      song?.cancel();
      return;
    }
    demoFit = { folder, fit: show.cameras, credit, song };
    const newest = await openFolder(folder);
    // A show that never got on screen has no player to stop its song.
    if (shownFolder !== folder) song?.cancel();
    // In a task after the load's: Firefox holds the audio clock still for a whole
    // task, so a song started in this one starts that much late, and skips when
    // more of it takes over (audio.ts grow).
    await new Promise((r) => setTimeout(r));
    // Only when this open is the one on screen, and nothing newer began.
    const onScreen = newest && catalogue?.folder === folder && shownEntry !== null && catalogue.sequences.includes(shownEntry);
    if (!onScreen || player.getState().status !== 'ready') return;
    player.play();
    if (build.tour) ui.update({ tourRequest: ++tourRequests });
  })();
}

// retry: this is Try again, so after a frame read failed the player puts the
// same sequence back where it stopped.
// from: the catalogue the entry belongs to, which is not the current one when a
// read error in the sequence on screen is retried after another folder opened.
// again: the sequence on screen opened again in place, by Try again ('retry')
// or because its files changed ('changed'): it keeps its place. Any open
// leaves the files of the sequence on screen watched until another one takes
// its place, so a render that fixes a broken file still reloads it by itself,
// and an open that fails leaves it watched.
// Resolves 'held' when a 'changed' reload did not load, because a recording or
// aiming started while it read the files (hot-reload.ts keeps them due).
async function openEntry(
  entry: SequenceEntry,
  turn: Turn = opens.begin(),
  retry = false,
  from: Catalogue | null = catalogue,
  again?: 'retry' | 'changed',
): Promise<'held' | undefined> {
  let cat = from;
  if (!cat) return;
  const current = cat.sequences === catalogue?.sequences; // a fresh listing keeps the same entries
  const origin = cat;
  // Try again of the sequence on screen opens it in place; of any other, from its start.
  const onScreen = entry === shownEntry;
  lastOpen.remember(() => openEntry(entry, undefined, true, origin, onScreen ? 'retry' : undefined));
  // The person's open: the sequence on screen does not reload until it ends.
  if (!again) hot.setOpening(true);
  const openedAt = again ? undefined : performance.now();
  ui.update({ sourceBusy: `Opening ${entry.title}…`, sourceError: undefined, ...(current ? { currentId: entry.path } : {}) });
  try {
    // A sequence rendered again since the folder was listed has a new size:
    // the folder lists its files again before this one is read.
    if (retry && cat.folder.fresh) {
      cat = { ...cat, folder: cat.folder.fresh() };
      if (current) catalogue = cat;
    }
    const opened = await openSequence(cat, entry);
    if (!turn.latest) return;
    // A recording or aiming started while the files were read: loading now
    // would end it, so the reload waits for it after all.
    if (again === 'changed' && heldBy() !== undefined) {
      ui.update({ sourceBusy: undefined });
      return 'held';
    }
    const listed = cat.sequences;
    // Whether the entry's folder is still the one open: another folder may
    // have opened while this one loaded.
    const stillCurrent = (): boolean => listed === catalogue?.sequences;
    const shownOpen = (): void => {
      lastOpened = opened;
      // Opened again in place with the same notices: dismissed ones stay dismissed.
      const notices = opened.problems.map((p) => p.message);
      if (!(again && notices.join('\n') === shownNotices.join('\n'))) shownNotices = notices;
      ui.update({
        notices: shownNotices,
        ...(stillCurrent() ? { catalogue: listed.map(entryOf) } : {}), // the song match may have changed
      });
    };
    ui.update({ sourceBusy: undefined });
    // A reload for a change says what it found once it is on screen: one that
    // read a file half written and failed quietly (Player.holdLoadError) leaves
    // the show, its notices and the count as they were.
    if (again !== 'changed') shownOpen();
    // What the page keeps about the sequence on screen (the lights' sequence,
    // Try again, the watched files, the settings it writes to) follows the
    // load, newest open or not (Turn.load).
    const shown = cat;
    const songFeed = demoFit !== null && cat.folder === demoFit.folder ? demoFit.song : undefined;
    // Stopped or failed before, and now wanted again.
    if (songFeed?.state === 'failed') songFeed.retry();
    await turn.load(
      () => player.load({ ...opened.inputs, songFeed }, { resume: retry, reload: again !== undefined, key: entry.path }),
      () => {
        if (again === 'changed') shownOpen();
        if (stillCurrent()) {
          settings.store?.setNames(player.models());
          shownSaver = settings.saver;
          showProps();
          // The list marks what is on screen, also after a newer open failed.
          ui.update({ currentId: entry.path });
        }
        shownEntry = entry;
        shownFolder = shown.folder;
        const demoOnScreen = demoFit !== null && shown.folder === demoFit.folder ? demoFit : null;
        if (demoOnScreen) player.fitCameras(demoOnScreen.fit);
        ui.update({ credit: demoOnScreen?.credit });
        // Only the dev server's own show can be read by the server to send it.
        live?.setSequence(shown.folder.kind === 'http' ? entry.path : null);
        shownRetry = shown.folder.kind === 'files' ? null : () => openEntry(entry, undefined, true, shown, 'retry');
        startWatching(shown, opened, () => openEntry(entry, undefined, true, shown, 'changed'), openedAt);
        if (again === 'changed') {
          reloads++;
          setReloadNote({ key: 'reload', kind: 'saved', text: 'Updated from disk' });
        }
        syncRetry();
      },
    );
  } catch (err) {
    if (!turn.latest) return;
    // A reload that read a file half written (the .fseq's header, as xLights
    // starts a render): quiet when another change is coming, which reloads.
    if (again === 'changed' && (await hot.loadFailed())) {
      if (turn.latest) ui.update({ sourceBusy: undefined });
      return;
    }
    if (!turn.latest) return;
    ui.update({
      sourceBusy: undefined,
      sourceError: errorText(err),
      // The list marks the sequence still on screen, not the one that failed.
      ...(current ? { currentId: shownEntry !== null && cat.sequences.includes(shownEntry) ? shownEntry.path : undefined } : {}),
    });
  } finally {
    if (turn.latest) hot.setOpening(false);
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

// The local server's show (XLWV_SHOW) and window.__xlwv: on the dev server, and
// in a build for `pnpm preview` made with XLWV_PREVIEW_SHOW=1. The build to
// deploy leaves both out, and asks no server for a show.
const SERVER_SHOW = __XLWV_PREVIEW_SHOW__ || Boolean(import.meta.hot);

// The server's show; the deployed page has no button for it and leaves this out.
function openDevShow(): void {
  if (!SERVER_SHOW) return;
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
  onOpenDemo: () => openDemo(false),
  onTakeTour: () => openDemo(true),
  onChooseSequence: (entry) => {
    const e = catalogue?.sequences.find((s) => s.path === entry.id);
    if (e) void openEntry(e);
  },
  reloadOnChange: hot.enabled,
  onReloadOnChange: setReloading,
  reloadDevShow: Boolean(import.meta.hot),
});

// The switch lasts from visit to visit, and reaches the other tabs, like the
// Scene settings.
keepStored({
  key: RELOAD_STORAGE_KEY,
  events: window,
  load: () => loadReloadSwitch(store),
  save: (on) => saveReloadSwitch(store, on),
  read: () => hot.enabled,
  apply: setReloading,
  subscribe: (fn) => {
    reloadListeners.add(fn);
    return () => reloadListeners.delete(fn);
  },
});

// ------------------------------------------------------------------ send to lights

// The dev server sends the frames (tools/live-output.ts); the page reports
// what it plays over the HMR websocket. The switch starts off on every visit,
// and turning it on asks first (LightsGuard: the confirmation, then the red
// frame over the view while sending).
const viteHot = import.meta.hot;
if (viteHot) {
  const link = new LiveLink(
    {
      send: (m) => viteHot.send(LIVE_EVENT, m),
      onStatus: (fn) =>
        viteHot.on(LIVE_STATUS_EVENT, (d) => {
          if (isLiveStatus(d)) fn(d);
        }),
      onLost: (fn) => viteHot.on('vite:ws:disconnect', () => fn()),
      beacon: (m) => {
        navigator.sendBeacon(LIVE_BYE_PATH, new Blob([JSON.stringify(m)], { type: 'application/json' }));
      },
    },
    player,
    store,
  );
  live = link;
  // A load is followed at once by setSequence (openEntry), which starts the new epoch.
  player.onPlaybackChange = (loaded) => (loaded ? link.sequenceSwapped() : link.changed());
  window.addEventListener('pagehide', () => link.pageHide());
  const refresh = (): void => link.refresh();
  const controls = (): LightsControls => ({
    view: link.view,
    onSwitch: (on) => (on ? link.requestOn() : link.switchOff()),
    onConfirm: () => link.confirmOn(),
    onCancel: () => link.cancelOn(),
    onSendAnyway: () => link.sendAnyway(),
    parts: { Guard: LightsGuard, Drawer: LightsDrawer, Button: LightsButton, Numbers: LightsNumbers, Rate: LightsRate },
    onOffset: (ms) => link.setOffset(ms),
    onDismissNotice: () => link.dismissNotice(),
    onOpen: refresh,
  });
  link.subscribe(() => ui.update({ lights: controls() }));
  ui.update({ lights: controls() });
}

// A reload the recording or aiming held back goes when it ends.
let wasHeld: HeldBy | undefined;
player.subscribe(() => {
  const held = heldBy();
  if (wasHeld !== undefined && held !== wasHeld) hot.holdEnded();
  wasHeld = held;
});

// The local server offers its own show folder (XLWV_SHOW); the open screen then
// has a button for it. The deployed page asks nothing.
if (SERVER_SHOW) {
  fetch('/__show/__info.json')
    .then((r) => (r.ok ? r.json() : undefined))
    .then((j: { available?: boolean } | undefined) => {
      if (j?.available === true) ui.update({ devShowAvailable: true });
    })
    .catch(() => undefined);
}

// A second in, when the page has long drawn itself: the script a show with
// xLights' own meshes or fonts needs (site-code.ts), which also has big
// sequences decoded in a worker from then on (block-queue.ts).
setTimeout(() => void siteParts().then((parts) => parts.decodeInWorker(), () => undefined), 1000);

// The browser checks' handle, with the server's show: the deployed page leaves it out.
if (SERVER_SHOW) (window as unknown as { __xlwv: unknown }).__xlwv = {
  player,
  state: () => player.getState(),
  live: () => player.debug(),
  settled: (): Promise<void> => player.settled(),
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
  reload: () => ({
    on: hot.enabled,
    source: watched ? watched.folder.kind : null,
    files: watched ? watched.paths : [],
    sequenceChanging: hot.sequenceChanging,
    waitingOn: hot.waitingOn ?? null,
    reloads,
  }),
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
