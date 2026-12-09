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
// Keys (not while typing in a field): Space play/pause, Left/Right 5 s,
// Shift+Left/Right previous/next section, Home/End, < and > slower and faster
// (speed.ts, by the character typed), C next camera, L look,
// F fly to the selected model, / open the Models drawer and its filter,
// R record / stop recording, Esc closes a menu or drawer, else resets the view.
// A focused slider, or anything inside [data-own-keys] (the models list), keeps
// the arrows, Home, End and the page keys to itself.

import { useCallback, useEffect, useRef, useState } from 'react';
import { msOf, nextSectionStart, prevSectionStart } from '../../core/timing.ts';
import type { Look } from '../types.ts';
import { stepSpeed } from '../speed.ts';
import { useIdle, usePlayerState, useShowData } from './hooks.ts';
import { OpenScreen } from './OpenScreen.tsx';
import { PlayerChrome } from './PlayerChrome.tsx';
import type { Panel } from './PlayerChrome.tsx';
import type { CatalogueEntry, PlayerLike } from './player-like.ts';
import { SequenceList } from './SequenceList.tsx';

export interface AppDeps {
  player: PlayerLike;
  onPickFolder(): void;
  onPickFiles(): void;
  // Called inside the drop event, so the DataTransfer's items are still readable.
  onDrop(items: DataTransfer): void;
  devShowAvailable: boolean;
  onOpenDevShow(): void;
  catalogue: CatalogueEntry[];
  currentId?: string; // the catalogue entry loaded or loading
  onChooseSequence(entry: CatalogueEntry): void;
  // The page's own work before the player has the show: reading a folder,
  // opening a sequence. Shown like the player's loading and error states.
  sourceBusy?: string;
  sourceError?: string;
  // What the show source could not find for the sequence loaded (its song, the
  // house mesh). Shown over the player until dismissed; a new array shows again.
  notices?: string[];
}

export const IDLE_MS = 3000;
export const SKIP_SECONDS = 5;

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
  const idle = useIdle(IDLE_MS);
  // "Free" is either chosen in the menu or the player's report that the view
  // has moved off the saved camera.
  const freeCamera = free || s.cameraMoved;
  const rootRef = useRef<HTMLDivElement>(null);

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
  const prevSection = useCallback(() => {
    if (timing.sections.length === 0) seek(0);
    else seek(prevSectionStart(timing.sections, msOf(player.timeNow())) / 1000);
  }, [seek, timing.sections, player]);
  const nextSection = useCallback(() => {
    const n = nextSectionStart(timing.sections, msOf(player.timeNow()));
    if (n !== undefined) seek(n / 1000);
  }, [seek, timing.sections, player]);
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
    if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
    if (isTyping(e.target) || !hasShow) return;
    const t = e.target instanceof HTMLElement ? e.target : null;
    if (t?.closest('[role="menu"]')) return; // the menu handles its own keys
    // A focused slider (the Scene panel) moves with the arrows, Home, End and
    // the page keys; they must not seek too.
    if (t instanceof HTMLInputElement && t.type === 'range' && SLIDER_KEYS.has(e.key)) return;
    // The models list moves through its rows with them.
    if (t?.closest('[data-own-keys]') && SLIDER_KEYS.has(e.key)) return;
    const key = e.key;
    // Before the Shift check: "/" is a shifted key on some layouts.
    if (key === '/') {
      e.preventDefault();
      openFilter();
      return;
    }
    // "<" and ">" by the character typed (Shift+comma and Shift+period on US
    // keys), so any layout works.
    if (key === '<' || key === '>') {
      e.preventDefault();
      if (!e.repeat) player.setSpeed(stepSpeed(s.speed, key === '>' ? 1 : -1));
      return;
    }
    if (key === ' ' || key === 'Spacebar') {
      if (t && t.tagName === 'BUTTON') {
        if (lastInput.current === 'keyboard') return;
        t.blur(); // clicked earlier: Space plays, and does not press it again
      }
      e.preventDefault();
      if (!e.repeat) player.toggle();
      return;
    }
    switch (key) {
      case 'ArrowLeft':
        e.preventDefault();
        if (e.shiftKey) prevSection();
        else seek(player.timeNow() - SKIP_SECONDS);
        return;
      case 'ArrowRight':
        e.preventDefault();
        if (e.shiftKey) nextSection();
        else seek(player.timeNow() + SKIP_SECONDS);
        return;
      case 'Home':
        e.preventDefault();
        seek(0);
        return;
      case 'End':
        e.preventDefault();
        seek(s.duration);
        return;
      case 'Escape':
        e.preventDefault();
        if (panel !== 'none') setPanel('none');
        else resetView();
        return;
    }
    if (e.repeat || e.shiftKey) return;
    switch (key.toLowerCase()) {
      case 'c':
        cycleCamera();
        return;
      case 'l':
        setLook(s.look === 'cinematic' ? 'faithful' : 'cinematic');
        return;
      case 'f':
        if (s.selectedModel) player.flyTo(s.selectedModel);
        return;
      case 'r':
        toggleRecording();
        return;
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
  const hidden = hasShow && s.playing && idle && panel === 'none' && !scrubbing && !hoverChrome && !keyboardFocusInside && !dragging;
  useEffect(() => {
    const el = document.documentElement;
    el.classList.toggle('xlwv-idle', hidden);
    return () => el.classList.remove('xlwv-idle');
  }, [hidden]);

  // ------------------------------------------------------------ screens

  const errorText = deps.sourceError ?? (s.status === 'error' ? s.message ?? 'Loading failed.' : undefined);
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
  if (!hasShow) screen = catalogue.length > 0 ? 'list' : 'open';

  return (
    <div ref={rootRef} className="xlwv" data-screen={screen}>
      {screen === 'open' && (
        <OpenScreen
          dragging={dragging}
          devShowAvailable={deps.devShowAvailable}
          busy={busyText}
          error={errorText}
          onPickFolder={deps.onPickFolder}
          onPickFiles={deps.onPickFiles}
          onOpenDevShow={deps.onOpenDevShow}
        />
      )}
      {screen === 'list' && (
        <SequenceList
          entries={catalogue}
          currentId={deps.currentId}
          playing={false}
          overlay={false}
          error={errorText}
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
          onRecord={toggleRecording}
          onSeek={seek}
          onPrevSection={prevSection}
          onNextSection={nextSection}
          onScrubbing={setScrubbing}
          onSpeed={(speed) => player.setSpeed(speed)}
          onCamera={chooseCamera}
          onLook={setLook}
          onScene={(changes) => player.setScene(changes)}
          onPickModel={pickModel}
          onClearSelection={clearSelection}
          onResetView={resetView}
          filterRef={filterRef}
          onHover={setHoverChrome}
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
      {screen === 'player' && errorText && errorText !== dismissed && (
        <div className="toast is-error" role="alert">
          <span className="toast-text">{errorText}</span>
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
    </div>
  );
}
