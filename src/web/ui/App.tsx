// The viewer's interface over the full-window canvas. It reads a PlayerLike
// and never touches the canvas; the page owns the canvas, the files and the
// player.
//
// Screens, by what is loaded:
// - nothing loaded, no catalogue: OpenScreen (drop zone and pickers)
// - nothing loaded, a catalogue:  SequenceList, full screen
// - a show loaded (frameCount > 0, even while a later load fails or runs):
//   PlayerChrome, with the SequenceList as an overlay when there is a catalogue
//
// Keys (not while typing in a field) are the App shortcuts in shortcuts.ts,
// found by matchKey; the shortcut sheet shows the same list. Ctrl and Cmd
// combinations are left to the browser; Option (Alt) only with the arrows.
// A focused slider, or anything inside [data-own-keys] (the models list), keeps
// the arrows, Home, End and the page keys to itself. While the shortcut sheet
// is open only Esc and ? act, and both close it.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Look, ModelInfo } from '../types.ts';
import { arrivingNote } from '../arriving.ts';
import type { Lamp } from '../prop-settings.ts';
import { stepSpeed } from '../speed.ts';
import { toggleMute } from '../volume.ts';
import { useIdle, usePlayerState, useShowData } from './hooks.ts';
import { OpenScreen } from './OpenScreen.tsx';
import { PlayerChrome } from './PlayerChrome.tsx';
import type { Credit, LightsControls, Panel } from './PlayerChrome.tsx';
import type { CatalogueEntry, PlayerLike } from './player-like.ts';
import { SequenceList } from './SequenceList.tsx';
import { matchKey, seekTarget, sheetKey } from './shortcuts.ts';
import type { KeyId } from './shortcuts.ts';
import { withAutoAim, withLamp } from './lamps.ts';
import type { PropSettingsView } from './lamps.ts';
import { Tour } from './Tour.tsx';
import { otherViews, TOUR_CLEAR_ATTR, tourStarts } from './tour.ts';

export interface AppDeps {
  player: PlayerLike;
  onPickFolder(): void;
  onPickFiles(): void;
  // Called inside the drop event, so the DataTransfer's items are still readable.
  onDrop(items: DataTransfer): void;
  devShowAvailable: boolean;
  onOpenDevShow(): void;
  // The open screen's "Try the demo show" and "Take the tour" (which opens
  // the demo, then asks for the tour with tourRequest). Absent, neither shows.
  onOpenDemo?(): void;
  onTakeTour?(): void;
  // The demo show is being made: its button reads Stop, and onOpenDemo stops it.
  demoBuilding?: boolean;
  // A new number starts the tour at its first step over the show on screen.
  // The tour starts only from this or from the Help sheet, never by itself.
  tourRequest?: number;
  catalogue: CatalogueEntry[];
  currentId?: string; // the catalogue entry loaded or loading
  onChooseSequence(entry: CatalogueEntry): void;
  // The page's own work before the player has the show: reading a folder,
  // opening a sequence. Shown like the player's loading and error states.
  sourceBusy?: string;
  // How far that has got, 0 to 1, or null while it is not known: the demo
  // show's, on the open screen. Absent, no bar.
  sourceProgress?: number | null;
  sourceError?: string;
  // Repeats the last open (app.tsx remembers it), for the Try again button
  // beside every error. Absent when there is nothing to repeat: no button.
  onRetry?(): void;
  // The same for an error in the sequence on screen (a frame read failing): it
  // reopens that sequence, whatever was opened since.
  onRetryPlayer?(): void;
  // What the show source could not find for the sequence loaded (its song, the
  // house mesh). Shown over the player until dismissed; a new array shows again.
  notices?: string[];
  // How saving the per-prop settings went (app.tsx settingsNotes), one note
  // per folder with something to say. A new object shows again after Dismiss.
  settingsNotes?: SettingsNote[];
  // That the sequence on screen was opened again because its files changed
  // ('saved' kind: "Updated from disk"), or that a recording holds that back.
  // Shown above the settings notes; a new object shows again.
  reloadNote?: SettingsNote;
  // The Scene drawer's "Reload when files change" switch; absent, no switch.
  reloadOnChange?: boolean;
  onReloadOnChange?(on: boolean): void;
  // Whether the sequence on screen can reload: false when it came from picked
  // files or a folder the browser gave no handle for. Absent, not yet known.
  reloadWatchable?: boolean;
  // The dev server's show can reload too; the switch's hint names it only there.
  reloadDevShow?: boolean;
  // The open show's per-prop settings, a new object after each change: the
  // Models drawer's Lamp choice and Aim read and change them. Absent, the
  // drawer has neither.
  props?: PropSettingsView;
  // Send to lights (src/web/live.ts), a new object when anything in it
  // changes; only on the dev server. Absent, no Lights button.
  lights?: LightsControls;
  // A credit the show on screen asks for (the demo's song), shown in the
  // Status drawer; absent, none.
  credit?: Credit;
}

// 'saved' shows for SAVED_NOTE_MS; the others stay until acted on, dismissed
// or replaced. dismiss replaces the Dismiss button's plain hiding (a folder
// opened before: its unsaved changes are let go).
export interface SettingsNote {
  key: string; // which folder's note, for React
  kind: 'saved' | 'offer' | 'problem';
  text: string;
  action?: { label: string; run(): void };
  dismiss?: { label: string; run(): void };
}

export const SAVED_NOTE_MS = 1600;

export const IDLE_MS = 3000;

function isTyping(t: EventTarget | null): boolean {
  if (!(t instanceof HTMLElement)) return false;
  if (t.isContentEditable) return true;
  if (t.tagName === 'TEXTAREA' || t.tagName === 'SELECT') return true;
  if (t.tagName === 'INPUT') return !['range', 'button', 'checkbox', 'radio', 'submit', 'reset'].includes((t as HTMLInputElement).type);
  return false;
}

const SLIDER_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown']);

function hasFiles(e: DragEvent): boolean {
  return !!e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files');
}

export function App(deps: AppDeps) {
  const { player, catalogue } = deps;
  const s = usePlayerState(player);
  const { timing, models } = useShowData(player, s);
  const hasShow = s.frameCount > 0;
  const [panel, setPanel] = useState<Panel>('none');
  const [free, setFree] = useState(false);
  const [scrubbing, setScrubbing] = useState(false);
  const [hoverChrome, setHoverChrome] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [dismissed, setDismissed] = useState<string | undefined>(undefined);
  const [noticesDismissed, setNoticesDismissed] = useState<string[] | undefined>(undefined);
  const [recordNoticeDismissed, setRecordNoticeDismissed] = useState<{ text: string } | undefined>(undefined);
  const [notesGone, setNotesGone] = useState<ReadonlySet<SettingsNote>>(new Set());
  // Counted anew from when a show starts to play: the demo takes longer than
  // IDLE_MS to make, and would open with nothing to press on screen.
  const idle = useIdle(IDLE_MS, s.playing);
  // The tour's step, or null when it is not running (tour.ts: it starts only
  // from a new tourRequest or the shortcut sheet's link, never by itself).
  const [tour, setTour] = useState<number | null>(null);
  const seenTourRequest = useRef(deps.tourRequest); // the value at mount never starts it
  // The show the tour runs over; another one opening (the last step asks for
  // that) ends it.
  const currentIdRef = useRef(deps.currentId);
  currentIdRef.current = deps.currentId;
  const tourShow = useRef<string | undefined>(undefined);
  const startTour = useCallback((): void => {
    tourShow.current = currentIdRef.current;
    setPanel('none');
    setTour(0);
  }, []);
  useEffect(() => {
    if (deps.currentId !== tourShow.current) setTour(null);
  }, [deps.currentId]);
  useEffect(() => {
    if (!tourStarts(seenTourRequest.current, deps.tourRequest)) return;
    seenTourRequest.current = deps.tourRequest;
    startTour();
  }, [deps.tourRequest, startTour]);
  // "Free" is either chosen in the menu or the player's report that the view
  // has moved off the saved camera.
  const freeCamera = free || s.cameraMoved;
  const rootRef = useRef<HTMLDivElement>(null);

  // A part of the show that could not be downloaded, or is held back: made
  // anew only when what it says changes, so one dismissed stays so while
  // another part comes in.
  const missingNotes = useMemo(
    () =>
      s.arriving.flatMap((a): SettingsNote[] => {
        const note = arrivingNote(a);
        return note ? [{ key: `arriving-${a.what}`, kind: a.state === 'failed' ? 'problem' : 'offer', text: note.text, action: { label: note.action, run: () => player.fetchAgain(a.what) } }] : [];
      }),
    [s.arriving.map((a) => arrivingNote(a)?.text ?? '').join('\n'), player],
  );

  // "Saved" goes by itself. Only the notes shown now are remembered as gone.
  const notes = useMemo(() => [...missingNotes, ...(deps.reloadNote ? [deps.reloadNote] : []), ...(deps.settingsNotes ?? [])], [missingNotes, deps.reloadNote, deps.settingsNotes]);
  const hideNote = useCallback((n: SettingsNote) => setNotesGone((gone) => new Set([...gone].filter((g) => notes.includes(g)).concat(n))), [notes]);
  useEffect(() => {
    const saved = notes.filter((n) => n.kind === 'saved');
    if (saved.length === 0) return;
    const t = setTimeout(() => saved.forEach(hideNote), SAVED_NOTE_MS);
    return () => clearTimeout(t);
  }, [notes, hideNote]);
  const shownNotes = notes.filter((n) => !notesGone.has(n));

  // A new load starts on its first saved camera with nothing open.
  const loadKey = s.report ?? s.label;
  useEffect(() => {
    setFree(false);
    setPanel((p) => (p === 'sequences' ? 'none' : p));
  }, [loadKey]);

  // ------------------------------------------------------------ actions

  // Section and 5 s seeks start from the clock's time now, not s.time: that is
  // up to 100 ms of playing old, 0.4 s of song at 4x.
  const seek = useCallback((t: number) => player.seek(Math.max(0, Math.min(s.duration, t))), [player, s.duration]);
  // The seek keys and buttons (back to the start, sections, 5 s, the end).
  const seekBy = useCallback(
    (id: KeyId) => {
      const t = seekTarget(id, player.timeNow(), s.duration, timing.sections);
      if (t !== undefined) seek(t);
    },
    [seek, timing.sections, player, s.duration],
  );
  const chooseCamera = (name: string | null): void => {
    if (name === null) {
      setFree(true);
      return;
    }
    player.setCamera(name);
    setFree(false);
  };
  const cycleCamera = (): void => {
    const cams = s.cameras;
    if (cams.length === 0) return;
    const i = cams.indexOf(s.cameraName);
    chooseCamera(cams[(i + 1) % cams.length]);
  };
  const setLook = (look: Look): void => player.setLook(look);
  const pickModel = (name: string): void => {
    player.select(name);
    player.flyTo(name);
  };
  const resetView = (): void => {
    player.resetView();
    setFree(false);
  };
  const clearSelection = (): void => player.select(undefined);
  // Lamp and Aim, in the Models drawer. Choosing Flood draws the prop's
  // floods at once (the player hears every settings change); Auto-aim
  // drops the aim set by hand and ends aiming that prop.
  const props = deps.props;
  const lamps = props && {
    props,
    floodLampCount: (name: string) => player.floodLampCount(name),
    onLamp: (m: ModelInfo, lamp: Lamp) => {
      props.set(m.xlId, withLamp(props.get(m.xlId), lamp), m.name);
    },
    onAim: (name: string) => {
      player.startAim(name);
    },
    onStopAim: () => player.stopAim(),
    onAutoAim: (m: ModelInfo) => {
      if (s.aiming?.model === m.name) player.stopAim();
      props.set(m.xlId, withAutoAim(props.get(m.xlId)), m.name);
    },
  };
  // "/": the Models drawer, open, with its filter focused. The effect runs after
  // the drawer's own (which focuses the drawer), so the filter keeps focus. The
  // filter sits above the scrolling list; preventScroll keeps the selected row
  // the drawer just scrolled to in view.
  const filterRef = useRef<HTMLInputElement>(null);
  const [filterWanted, setFilterWanted] = useState(0);
  useEffect(() => {
    if (filterWanted > 0) filterRef.current?.focus({ preventScroll: true });
  }, [filterWanted]);
  const openFilter = (): void => {
    setPanel('models');
    setFilterWanted((n) => n + 1);
  };
  const toggleRecording = (): void => {
    if (s.recording.active) player.stopRecording();
    else if (s.recording.unavailable === undefined) player.startRecording();
  };

  // ------------------------------------------------------------ keyboard

  // How focus last moved: a button focused by a click must not take Space
  // from play/pause, while one reached with Tab answers Space itself.
  const lastInput = useRef<'pointer' | 'keyboard'>('pointer');
  useEffect(() => {
    const pd = (): void => {
      lastInput.current = 'pointer';
    };
    const kd = (e: KeyboardEvent): void => {
      if (e.key === 'Tab') lastInput.current = 'keyboard';
    };
    window.addEventListener('pointerdown', pd, true);
    window.addEventListener('keydown', kd, true);
    return () => {
      window.removeEventListener('pointerdown', pd, true);
      window.removeEventListener('keydown', kd, true);
    };
  }, []);

  const onKey = (e: KeyboardEvent): void => {
    // Ctrl and Cmd combinations are the browser's (Cmd+arrows are Back and
    // Forward); matchKey only matches the Option (Alt) combinations listed.
    if (e.defaultPrevented || e.metaKey || e.ctrlKey) return;
    if (isTyping(e.target) || !hasShow) return;
    const t = e.target instanceof HTMLElement ? e.target : null;
    if (t?.closest('[role="menu"]')) return; // the menu handles its own keys
    // A focused slider (the Scene panel) moves with the arrows, Home, End and
    // the page keys; they must not seek too.
    if (t instanceof HTMLInputElement && t.type === 'range' && SLIDER_KEYS.has(e.key)) return;
    // The models list moves through its rows with them (not with Option).
    if (t?.closest('[data-own-keys]') && SLIDER_KEYS.has(e.key) && !e.altKey) return;
    const sc = matchKey(e);
    if (!sc) return;
    // The tour card's buttons take Space themselves (Enter is never App's);
    // on the card itself Space plays and pauses, and its other keys (L, /,
    // ?) act as anywhere, as its steps say.
    if (sc.id === 'play' && t?.closest('[data-tour-card] button')) return;
    // The shortcut sheet is a modal dialog: only its own close keys act, and
    // not on a held key's repeats.
    if (panel === 'help') {
      const act = sheetKey(e);
      if (act) e.preventDefault();
      if (act === 'close') setPanel('none');
      return;
    }
    if (sc.id === 'play' && t && t.tagName === 'BUTTON') {
      if (lastInput.current === 'keyboard') return; // a Tabbed-to button answers Space itself
      t.blur(); // clicked earlier: Space plays, and does not press it again
    }
    // Option+Left is the browser's Back on Windows and Linux.
    e.preventDefault();
    if (e.repeat && !sc.repeats) return;
    switch (sc.id) {
      case 'play':
        player.toggle();
        return;
      case 'start':
      case 'end':
      case 'back':
      case 'forward':
      case 'prevSection':
      case 'nextSection':
        seekBy(sc.id);
        return;
      case 'frameBack':
      case 'frameForward':
        player.stepFrame(sc.id === 'frameForward' ? 1 : -1);
        return;
      case 'slower':
      case 'faster':
        player.setSpeed(stepSpeed(s.speed, sc.id === 'faster' ? 1 : -1));
        return;
      case 'mute':
        player.setVolume(toggleMute(s.volume));
        return;
      case 'camera':
        cycleCamera();
        return;
      case 'escape':
        if (panel !== 'none') setPanel('none');
        else resetView();
        return;
      case 'filter':
        openFilter();
        return;
      case 'flyTo':
        if (s.selectedModel) player.flyTo(s.selectedModel);
        return;
      case 'look':
        setLook(s.look === 'cinematic' ? 'faithful' : 'cinematic');
        return;
      case 'record':
        toggleRecording();
        return;
      case 'help':
        setPanel('help');
        return;
      default: {
        const unhandled: never = sc.id;
        throw new Error(`no handler for ${String(unhandled)}`);
      }
    }
  };
  const onKeyRef = useRef(onKey);
  onKeyRef.current = onKey;
  useEffect(() => {
    const h = (e: KeyboardEvent): void => onKeyRef.current(e);
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, []);

  // ------------------------------------------------------------ drop

  const onDropRef = useRef(deps.onDrop);
  onDropRef.current = deps.onDrop;
  useEffect(() => {
    let depth = 0;
    const enter = (e: DragEvent): void => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth++;
      setDragging(true);
    };
    const over = (e: DragEvent): void => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    };
    const leave = (): void => {
      depth = Math.max(0, depth - 1);
      if (depth === 0) setDragging(false);
    };
    const drop = (e: DragEvent): void => {
      depth = 0;
      setDragging(false);
      if (!e.dataTransfer || !hasFiles(e)) return;
      e.preventDefault();
      onDropRef.current(e.dataTransfer);
    };
    window.addEventListener('dragenter', enter);
    window.addEventListener('dragover', over);
    window.addEventListener('dragleave', leave);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragenter', enter);
      window.removeEventListener('dragover', over);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('drop', drop);
    };
  }, []);

  // ------------------------------------------------------------ auto-hide

  // Focus reached with Tab keeps the chrome up; focus left by a click does not.
  const active = typeof document !== 'undefined' ? document.activeElement : null;
  const keyboardFocusInside = lastInput.current === 'keyboard' && !!active && active !== document.body && !!rootRef.current?.contains(active);
  const hidden = hasShow && s.playing && idle && panel === 'none' && !scrubbing && !hoverChrome && !keyboardFocusInside && !dragging && tour === null;
  useEffect(() => {
    const el = document.documentElement;
    el.classList.toggle('xlwv-idle', hidden);
    return () => el.classList.remove('xlwv-idle');
  }, [hidden]);

  // ------------------------------------------------------------ screens

  const errorText = deps.sourceError ?? (s.status === 'error' ? s.message ?? 'Loading failed.' : undefined);
  const toastRetry = deps.sourceError !== undefined ? deps.onRetry : deps.onRetryPlayer;
  // A dismissed error that comes back after another load shows again.
  useEffect(() => {
    if (errorText === undefined) setDismissed(undefined);
  }, [errorText]);
  const busyText = deps.sourceBusy ?? (s.status === 'loading' ? s.message ?? 'Loading…' : undefined);
  const notices = deps.notices ?? [];
  const showNotices = notices.length > 0 && noticesDismissed !== deps.notices && s.status === 'ready';
  // Why a recording stopped by itself shares the notice toast, first.
  const recordNotice = s.recording.notice;
  const showRecordNotice = recordNotice !== undefined && recordNotice !== recordNoticeDismissed;
  const noticeLines = [...(showRecordNotice ? [recordNotice.text] : []), ...(showNotices ? notices : [])];
  let screen: 'open' | 'list' | 'player' = 'player';
  // A folder of one sequence opens it at once: the open screen says so while
  // it loads, instead of flashing a list of one.
  if (!hasShow) screen = catalogue.length > 1 || (catalogue.length === 1 && !busyText) ? 'list' : 'open';
  // The tour ends with the player: a load that fails, or the show going.
  useEffect(() => {
    if (screen !== 'player') setTour(null);
  }, [screen]);
  // How much of the view the bar covers, from its first row (the one the tour
  // keeps clear) down: a 2D layout is fitted above it. Measured again when the
  // bar or the window changes size; hiding the bar moves nothing.
  useEffect(() => {
    const root = rootRef.current;
    const setInset = player.setViewInset?.bind(player);
    if (screen !== 'player' || !root || !setInset || typeof ResizeObserver === 'undefined') return;
    const measure = (): void => {
      const row = root.querySelector(`[${TOUR_CLEAR_ATTR}]`);
      if (row) setInset(Math.max(0, root.getBoundingClientRect().bottom - row.getBoundingClientRect().top));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(root);
    const bar = root.querySelector(`[${TOUR_CLEAR_ATTR}]`)?.parentElement;
    if (bar) ro.observe(bar);
    return () => ro.disconnect();
  }, [screen, player]);
  // Esc is the tour's only when nothing open (a drawer, a menu, the sheet) or
  // aiming takes it first.
  const escFirst = useRef(false);
  escFirst.current = panel !== 'none' || s.aiming !== undefined;
  const escBlocked = useCallback(() => escFirst.current, []);
  const LightsGuard = deps.lights?.Guard;

  return (
    <div
      ref={rootRef}
      className="xlwv"
      data-screen={screen}
      data-drawer={panel === 'models' || panel === 'scene' || panel === 'status' || panel === 'lights' ? '' : undefined}
    >
      {screen === 'open' && (
        <OpenScreen
          dragging={dragging}
          devShowAvailable={deps.devShowAvailable}
          busy={busyText}
          progress={deps.sourceProgress}
          error={errorText}
          onRetry={deps.onRetry}
          onPickFolder={deps.onPickFolder}
          onPickFiles={deps.onPickFiles}
          onOpenDevShow={deps.onOpenDevShow}
          onOpenDemo={deps.onOpenDemo}
          onTakeTour={deps.onTakeTour}
          demoBuilding={deps.demoBuilding}
        />
      )}
      {screen === 'list' && (
        <SequenceList
          entries={catalogue}
          currentId={deps.currentId}
          playing={false}
          overlay={false}
          error={errorText}
          onRetry={deps.onRetry}
          onChoose={deps.onChooseSequence}
          onPickFolder={deps.onPickFolder}
          onPickFiles={deps.onPickFiles}
        />
      )}
      {screen === 'player' && (
        <PlayerChrome
          state={s}
          sections={timing.sections}
          beats={timing.beats}
          models={models}
          freeCamera={freeCamera}
          panel={panel}
          hidden={hidden}
          hasCatalogue={catalogue.length > 0}
          onPanel={setPanel}
          onToggle={() => player.toggle()}
          onStepFrame={(direction) => player.stepFrame(direction)}
          onRecord={toggleRecording}
          onSeek={seek}
          onSeekKey={seekBy}
          wheelDevice={() => player.wheelDevice()}
          onScrubbing={setScrubbing}
          onSpeed={(speed) => player.setSpeed(speed)}
          onVolume={(volume) => player.setVolume(volume)}
          onCamera={chooseCamera}
          onLook={setLook}
          onScene={(changes) => player.setScene(changes)}
          onControls={(changes) => player.setControls(changes)}
          onPickModel={pickModel}
          onClearSelection={clearSelection}
          onResetView={resetView}
          filterRef={filterRef}
          onHover={setHoverChrome}
          lamps={lamps}
          reload={
            deps.reloadOnChange !== undefined && deps.onReloadOnChange
              ? { on: deps.reloadOnChange, onChange: deps.onReloadOnChange, watchable: deps.reloadWatchable, devShow: deps.reloadDevShow === true }
              : undefined
          }
          lights={deps.lights}
          onStartTour={startTour}
          credit={deps.credit}
          onFetch={(what) => player.fetchAgain(what)}
        />
      )}
      {screen === 'player' && panel === 'sequences' && (
        <SequenceList
          entries={catalogue}
          currentId={deps.currentId}
          playing={s.playing}
          overlay={true}
          onChoose={(e) => {
            setPanel('none');
            deps.onChooseSequence(e);
          }}
          onClose={() => setPanel('none')}
          onPickFolder={deps.onPickFolder}
          onPickFiles={deps.onPickFiles}
        />
      )}
      {screen !== 'open' && busyText && (
        <div className="toast" role="status">
          {busyText}
        </div>
      )}
      {screen === 'player' && noticeLines.length > 0 && !busyText && !(errorText && errorText !== dismissed) && (
        <div className="toast is-notice" role="status">
          <span className="toast-text">{noticeLines.join('\n')}</span>
          <button
            type="button"
            className="btn btn-quiet"
            onClick={() => {
              if (showNotices) setNoticesDismissed(deps.notices);
              if (showRecordNotice) setRecordNoticeDismissed(recordNotice);
            }}
          >
            Dismiss
          </button>
        </div>
      )}
      {/* Hidden under the shortcut sheet, which they would cover (its Close
          among it); back when it closes. */}
      {screen === 'player' && panel !== 'help' && shownNotes.length > 0 && (
        <div className="settings-notes">
          {shownNotes.map((note) => (
            <div key={note.key} className={`settings-note is-${note.kind}`} role="status">
              <span className="settings-note-text">{note.text}</span>
              {note.action && (
                <button type="button" className="btn" onClick={note.action.run}>
                  {note.action.label}
                </button>
              )}
              {note.kind !== 'saved' && (
                <button type="button" className="btn btn-quiet" onClick={note.dismiss?.run ?? (() => hideNote(note))}>
                  {note.dismiss?.label ?? 'Dismiss'}
                </button>
              )}
            </div>
          ))}
        </div>
      )}
      {screen === 'player' && errorText && errorText !== dismissed && (
        <div className="toast is-error" role="alert">
          <span className="toast-text">{errorText}</span>
          {toastRetry && (
            <button type="button" className="btn" aria-label="Try again to open the sequence" onClick={toastRetry}>
              Try again
            </button>
          )}
          <button type="button" className="btn btn-quiet" onClick={() => setDismissed(errorText)}>
            Dismiss
          </button>
        </div>
      )}
      {screen !== 'open' && dragging && (
        <div className="drop-veil" aria-hidden="true">
          <p>Drop to open</p>
        </div>
      )}
      {/* Last, so it sits over the bar and the drawers. */}
      {screen === 'player' && tour !== null && (
        <Tour
          step={tour}
          sections={timing.sections.length > 0}
          flat={s.layout2d}
          views={otherViews(s.cameras)}
          hidden={panel === 'help'}
          covered={panel !== 'none'}
          escBlocked={escBlocked}
          onStep={setTour}
          onEnd={() => setTour(null)}
        />
      )}
      {/* Send to lights' confirmation and red frame (dev server only), over the tour too. */}
      {LightsGuard && deps.lights && <LightsGuard lights={deps.lights} />}
    </div>
  );
}
