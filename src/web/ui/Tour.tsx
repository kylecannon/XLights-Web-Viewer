// The tour's ring and card (steps and placement in tour.ts). The ring marks
// the real control and takes no pointer, so the control stays usable; there
// is no scrim. The card is a non-modal dialog: focus goes to Next at each
// step, and Tab reaches the rest of the page.
//
// It follows its anchor while it runs (a requestAnimationFrame loop reading
// the anchor's box), so the bar wrapping, a resize or a drawer opening moves
// the ring with it. An anchor absent, hidden or off screen gets no ring, and
// the card sits in the top third.
//
// Esc ends it unless something else takes Esc first: an open panel (a drawer,
// a menu or the shortcut sheet; App passes escBlocked), a menu or a text field
// with text (escTakenInside), or aiming. Skip tour, Done and Esc end it, and
// focus goes back where it was, else to the play button.

import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { escTakenInside } from './PlayerChrome.tsx';
import { anchorShown, placeCard, stepAnnouncement, TOUR_ATTR, TOUR_CLEAR_ATTR, TOUR_FOCUS_FALLBACK, TOUR_STEPS } from './tour.ts';
import type { Rect, Size, TourContext } from './tour.ts';

export interface TourProps {
  step: number;
  sections: boolean; // the show on screen has song sections
  hidden: boolean; // the shortcut sheet is open: draw nothing, keep the step
  escBlocked(): boolean; // something open takes Esc first
  onStep(step: number): void;
  onEnd(): void;
}

interface Seen {
  anchor: Rect | null;
  card: Size;
  viewport: Size;
  controlsTop: number | undefined;
}

function controlsTopNow(): number | undefined {
  const el = document.querySelector(`[${TOUR_CLEAR_ATTR}]`);
  return el && el.getClientRects().length > 0 ? Math.round(el.getBoundingClientRect().top) : undefined;
}

const near = (a: number, b: number): boolean => Math.abs(a - b) < 1;
const sameRect = (a: Rect | null, b: Rect | null): boolean =>
  a === b || (!!a && !!b && near(a.top, b.top) && near(a.left, b.left) && near(a.width, b.width) && near(a.height, b.height));

// The card moves between steps, so the second click of a double-click on Next
// lands on whatever the next card has there (Skip tour, at step 3 to 4). The
// buttons act on the first click only; Space and Enter (detail 0) always act.
const firstClick =
  (act: () => void) =>
  (e: { detail: number }): void => {
    if (e.detail <= 1) act();
  };

function anchorRect(name: string | undefined, viewport: Size): Rect | null {
  if (!name) return null;
  const el = document.querySelector(`[${TOUR_ATTR}="${name}"]`);
  if (!el || el.getClientRects().length === 0) return null;
  const r = el.getBoundingClientRect();
  const rect = { top: r.top, left: r.left, width: r.width, height: r.height };
  return anchorShown(rect, viewport) ? rect : null;
}

export function Tour({ step, sections, hidden, escBlocked, onStep, onEnd }: TourProps) {
  const s = TOUR_STEPS[step];
  const last = step === TOUR_STEPS.length - 1;
  const titleId = useId();
  const textId = useId();
  const cardRef = useRef<HTMLDivElement>(null);
  const nextRef = useRef<HTMLButtonElement>(null);
  const [coarse] = useState(() => typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches);
  const ctx: TourContext = { coarse, sections };
  const [seen, setSeen] = useState<Seen>(() => ({ anchor: null, card: { width: 360, height: 160 }, viewport: { width: innerWidth, height: innerHeight }, controlsTop: undefined }));
  const seenRef = useRef(seen);

  // Where focus was when the tour started. Taken in the first effect, after
  // the shortcut sheet (when it started from there) has given focus back to
  // its button; kept through React's second dev-mode run.
  const before = useRef<Element | null | undefined>(undefined);
  const end = (): void => {
    const b = before.current;
    const kept = b instanceof HTMLElement && b !== document.body && b.isConnected && !cardRef.current?.contains(b);
    const back = kept ? b : document.querySelector<HTMLElement>(`[${TOUR_ATTR}="${TOUR_FOCUS_FALLBACK}"]`);
    back?.focus({ preventScroll: true });
    onEnd();
  };
  const endRef = useRef(end);
  endRef.current = end;
  const blockedRef = useRef(escBlocked);
  blockedRef.current = escBlocked;

  useEffect(() => {
    if (before.current === undefined) before.current = document.activeElement;
  }, []);

  // Focus on Next at the start, at each step, and when the sheet closes over it.
  useEffect(() => {
    if (!hidden) nextRef.current?.focus({ preventScroll: true });
  }, [step, hidden]);

  // Follow the anchor, the card's size and the window.
  useLayoutEffect(() => {
    let raf = 0;
    const look = (): void => {
      raf = requestAnimationFrame(look);
      const viewport = { width: innerWidth, height: innerHeight };
      const anchor = anchorRect(s.anchor, viewport);
      const el = cardRef.current;
      const p = seenRef.current;
      const card = el ? { width: el.offsetWidth, height: el.offsetHeight } : p.card;
      const controlsTop = controlsTopNow();
      // State only on a move of a pixel or more.
      if (
        sameRect(p.anchor, anchor) &&
        near(p.card.width, card.width) &&
        near(p.card.height, card.height) &&
        p.viewport.width === viewport.width &&
        p.viewport.height === viewport.height &&
        p.controlsTop === controlsTop
      )
        return;
      seenRef.current = { anchor, card, viewport, controlsTop };
      setSeen(seenRef.current);
    };
    look();
    return () => cancelAnimationFrame(raf);
  }, [s.anchor]);

  // Esc, before App's (which would fly the camera back) and after anything
  // open that takes it.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return;
      if (blockedRef.current() || escTakenInside(e.target)) return;
      e.preventDefault();
      e.stopPropagation();
      endRef.current();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  if (hidden) return null;
  const place = placeCard(seen.anchor, seen.card, seen.viewport, seen.controlsTop);
  const a = seen.anchor;
  return (
    <>
      {a && (
        <div
          className="tour-ring"
          aria-hidden="true"
          style={{ top: a.top - 6, left: a.left - 6, width: a.width + 12, height: a.height + 12 }}
        />
      )}
      <div
        ref={cardRef}
        className={place.docked ? 'tour-card is-docked' : 'tour-card'}
        role="dialog"
        aria-modal="false"
        aria-labelledby={titleId}
        aria-describedby={textId}
        data-tour-card=""
        style={place.docked ? undefined : { top: place.top, left: place.left }}
      >
        <p className="tour-step">
          {step + 1} of {TOUR_STEPS.length}
        </p>
        <h2 id={titleId} className="tour-title">
          {s.title}
        </h2>
        <p id={textId} className="tour-text">
          {s.text(ctx)}
        </p>
        <div className="tour-actions">
          <button type="button" className="btn btn-quiet" onClick={firstClick(end)}>
            Skip tour
          </button>
          <span className="tour-actions-end">
            {step > 0 && (
              <button type="button" className="btn btn-quiet" onClick={firstClick(() => onStep(step - 1))}>
                Back
              </button>
            )}
            <button ref={nextRef} type="button" className="btn btn-primary" onClick={firstClick(() => (last ? end() : onStep(step + 1)))}>
              {last ? 'Done' : 'Next'}
            </button>
          </span>
        </div>
        <p className="sr-only" aria-live="polite">
          {stepAnnouncement(step, ctx)}
        </p>
      </div>
    </>
  );
}
