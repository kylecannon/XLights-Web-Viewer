// Hooks that read the player, and a modal dialog's focus.

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, RefObject } from 'react';
import type { TimingMark } from '../../core/timing.ts';
import { pickBeatTrack, pickSectionsTrack } from '../../core/timing.ts';
import type { ModelInfo, PlayerState } from '../types.ts';
import type { PlayerLike } from './player-like.ts';

export function usePlayerState(player: PlayerLike): PlayerState {
  const subscribe = useCallback((onChange: () => void) => player.subscribe(() => onChange()), [player]);
  const get = useCallback(() => player.getState(), [player]);
  return useSyncExternalStore(subscribe, get, get);
}

export interface ShowTiming {
  sections: TimingMark[]; // the sections track's first layer, [] when none
  beats: TimingMark[]; // the beat track's first layer, [] when none
}

const NO_TIMING: ShowTiming = { sections: [], beats: [] };

// timing() and models() are not in state: they change with a load, which
// changes the label, the report and the frame count.
export function useShowData(player: PlayerLike, s: PlayerState): { timing: ShowTiming; models: ModelInfo[] } {
  const loadKey = s.status === 'ready' || s.frameCount > 0 ? s.report ?? s.label : null;
  const durationMs = s.duration * 1000;
  return useMemo(() => {
    if (loadKey === null) return { timing: NO_TIMING, models: [] };
    const tracks = player.timing();
    const sections = pickSectionsTrack(tracks, durationMs);
    const beats = pickBeatTrack(tracks, durationMs, sections);
    return {
      timing: { sections: sections ? sections.layers[0] : [], beats: beats ? beats.layers[0] : [] },
      models: player.models(),
    };
  }, [player, loadKey, durationMs]);
}

// The clock time extrapolated between notifications (state time arrives at
// most every 100 ms). Calls onFrame every animation frame with the time.
export function useLiveTime(s: PlayerState, onFrame: (t: number) => void): void {
  // Re-anchored only when a new snapshot arrives, not on every render.
  const anchor = useRef({ state: s, time: s.time, at: performance.now(), playing: s.playing, duration: s.duration });
  if (anchor.current.state !== s) {
    anchor.current = { state: s, time: s.time, at: performance.now(), playing: s.playing, duration: s.duration };
  }
  const cb = useRef(onFrame);
  cb.current = onFrame;
  useEffect(() => {
    let id = 0;
    const frame = (now: number): void => {
      const a = anchor.current;
      const t = a.playing ? Math.min(a.duration, a.time + Math.max(0, now - a.at) / 1000) : a.time;
      cb.current(t);
      id = requestAnimationFrame(frame);
    };
    id = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(id);
  }, []);
}

// True after `ms` without pointer movement, keys or focus changes. Any of
// those makes it false at once, and so does a change of `since`: the wait
// starts again from there.
export function useIdle(ms: number, since?: unknown): boolean {
  const [idle, setIdle] = useState(false);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const wake = (): void => {
      setIdle(false);
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(() => setIdle(true), ms);
    };
    const events = ['pointermove', 'pointerdown', 'keydown', 'wheel', 'focusin', 'touchstart'] as const;
    for (const e of events) window.addEventListener(e, wake, { passive: true, capture: true });
    wake();
    return () => {
      for (const e of events) window.removeEventListener(e, wake, { capture: true });
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [ms, since]);
  return idle;
}

// A modal dialog (the shortcut sheet, Send to lights' confirmation): focus
// moves to `first` when it opens and back to where it was when it closes, and
// Tab stays inside it (wrapTab, from its keydown). A disabled control is not
// a stop.
const FOCUSABLE = 'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

export function useModalFocus(first: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const before = document.activeElement;
    first.current?.focus({ preventScroll: true });
    return () => {
      if (before instanceof HTMLElement && before.isConnected) before.focus({ preventScroll: true });
    };
  }, [first]);
}

export function wrapTab(e: ReactKeyboardEvent, dialog: HTMLElement | null): void {
  if (e.key !== 'Tab' || !dialog) return;
  const items = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE));
  if (items.length === 0) return;
  const first = items[0];
  const last = items[items.length - 1];
  const at = document.activeElement;
  if (e.shiftKey && (at === first || at === dialog)) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && (at === last || at === dialog)) {
    e.preventDefault();
    first.focus();
  }
}
