// The tour's ring and card (steps and placement in tour.ts). The ring marks
// the real control and takes no pointer, so the control stays usable; there
// is no scrim. The card is a non-modal dialog: focus goes to the card itself
// at each step, so Space still plays and pauses and L, / and ? act as the
// steps say; Enter there moves on, and Tab reaches its buttons and the rest
// of the page.
//
// It follows its anchor while it runs (a requestAnimationFrame loop reading
// the anchor's box), so the bar wrapping, a resize or a drawer opening moves
// the ring with it. An anchor absent, hidden or off screen gets no ring, and
// the card sits in the top third. While a drawer, a menu or the sequence list
// is open, a wide card moves to the side away from it, and a docked card (a
// narrow or short window), or a wide one with no room to the side, steps
// aside: it draws nothing and keeps its step until the panel closes.
//
// Esc ends it unless something else takes Esc first: an open panel (a drawer,
// a menu or the shortcut sheet; App passes escBlocked), a menu or a text field
// with text (escTakenInside), or aiming. Skip tour, Done and Esc end it, and
// focus goes back where it was, else to the play button.

import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent } from 'react';
import { escTakenInside } from './PlayerChrome.tsx';
import {
  anchorShown,
  placeCard,
  stepAnnouncement,
  TOUR_ATTR,
  TOUR_AVOID_ATTR,
  TOUR_CLEAR_ATTR,
  TOUR_FOCUS_FALLBACK,
  tourSteps,
} from './tour.ts';
import type { Rect, Size, TourContext } from './tour.ts';

export interface TourProps {
  step: number;
  sections: boolean; // the show on screen has song sections
  flat?: boolean; // the show on screen is a 2D layout: a drag pans
  views?: readonly string[]; // its saved cameras past the first (tour.ts otherViews)
  hidden: boolean; // the shortcut sheet is open: draw nothing, keep the step
  covered: boolean; // a drawer, a menu or the sequence list is open
  escBlocked(): boolean; // something open takes Esc first
  onStep(step: number): void;
  onEnd(): void;
}

interface Seen {
  anchor: Rect | null;
  card: Size;
  viewport: Size;
  controlsTop: number | undefined;
  avoidBottom: number | undefined;
  panel: Rect | null;
}

// The panels the card keeps off: the drawers, the sequence list, the menus.
const PANELS = '.drawer, .seqs, [role="menu"]';

function panelNow(): Rect | null {
  for (const el of document.querySelectorAll(PANELS)) {
    if (el.getClientRects().length === 0) continue;
    const r = el.getBoundingClientRect();
    return { top: Math.round(r.top), left: Math.round(r.left), width: Math.round(r.width), height: Math.round(r.height) };
  }
  return null;
}

function controlsTopNow(): number | undefined {
  const el = document.querySelector(`[${TOUR_CLEAR_ATTR}]`);
  return el && el.getClientRects().length > 0 ? Math.round(el.getBoundingClientRect().top) : undefined;
}

// The lowest edge of the bars across the top of the scene, when one shows.
function avoidBottomNow(): number | undefined {
  let bottom: number | undefined;
  for (const el of document.querySelectorAll(`[${TOUR_AVOID_ATTR}]`)) {
    if (el.getClientRects().length === 0) continue;
    const b = Math.round(el.getBoundingClientRect().bottom);
    bottom = bottom === undefined ? b : Math.max(bottom, b);
  }
  return bottom;
}

const near = (a: number, b: number): boolean => Math.abs(a - b) < 1;
const sameRect = (a: Rect | null, b: Rect | null): boolean =>
  a === b || (!!a && !!b && near(a.top, b.top) && near(a.left, b.left) && near(a.width, b.width) && near(a.height, b.height));

function anchorRect(name: string | undefined, viewport: Size): Rect | null {
  if (!name) return null;
  const el = document.querySelector(`[${TOUR_ATTR}="${name}"]`);
  if (!el || el.getClientRects().length === 0) return null;
  const r = el.getBoundingClientRect();
  const rect = { top: r.top, left: r.left, width: r.width, height: r.height };
  return anchorShown(rect, viewport) ? rect : null;
}

export function Tour({ step, sections, flat = false, views, hidden, covered, escBlocked, onStep, onEnd }: TourProps) {
  const [coarse] = useState(() => typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches);
  const ctx: TourContext = { coarse, sections, flat, views };
  const steps = tourSteps(ctx);
  const s = steps[step];
  const last = step === steps.length - 1;
  const titleId = useId();
  const textId = useId();
  const cardRef = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState<Seen>(() => ({
    anchor: null,
    card: { width: 360, height: 160 },
    viewport: { width: innerWidth, height: innerHeight },
    controlsTop: undefined,
    avoidBottom: undefined,
    panel: null,
  }));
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
  const next = (): void => (last ? end() : onStep(step + 1));

  // The card moves between steps, so the second click of a double-click on
  // Next can land on whatever the next card has there (Skip tour, on the way
  // from Two looks). A click that is the second of a pair acts only on the button that
  // took the first: two taps on a docked card's Next, which stays put, move
  // two steps. Space and Enter (detail 0) always act.
  const lastClicked = useRef<EventTarget | null>(null);
  const onClick =
    (act: () => void) =>
    (e: ReactMouseEvent<HTMLButtonElement>): void => {
      if (e.detail > 1 && e.currentTarget !== lastClicked.current) return;
      lastClicked.current = e.currentTarget;
      act();
    };

  useEffect(() => {
    if (before.current === undefined) before.current = document.activeElement;
  }, []);

  const place = placeCard(seen.anchor, seen.card, seen.viewport, seen.controlsTop, seen.avoidBottom, seen.panel ?? undefined);
  // covered: App knows of a panel in the same render it opens, before it
  // can be measured.
  const away = hidden || place.away === true || (place.docked && covered);

  // Focus on the card at the start, at each step, and when it comes back,
  // unless a panel is open: a card that comes back beside one (the list
  // shrank as the person typed in its search) leaves focus where it is.
  // covered is read, not followed: a panel closing gives focus back itself.
  useEffect(() => {
    if (!away && !covered) cardRef.current?.focus({ preventScroll: true });
  }, [step, away]);

  // Follow the anchor, the card's size, the bars and the window.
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
      const avoidBottom = avoidBottomNow();
      const panel = panelNow();
      // State only on a move of a pixel or more.
      if (
        sameRect(p.anchor, anchor) &&
        near(p.card.width, card.width) &&
        near(p.card.height, card.height) &&
        p.viewport.width === viewport.width &&
        p.viewport.height === viewport.height &&
        p.controlsTop === controlsTop &&
        p.avoidBottom === avoidBottom &&
        sameRect(p.panel, panel)
      )
        return;
      seenRef.current = { anchor, card, viewport, controlsTop, avoidBottom, panel };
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

  // Enter on the card itself (where focus goes at each step) is Next.
  const onCardKey = (e: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (e.key !== 'Enter' || e.target !== e.currentTarget || e.repeat || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
    e.preventDefault();
    next();
  };

  if (away) return null;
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
        tabIndex={-1}
        data-tour-card=""
        onKeyDown={onCardKey}
        style={place.docked ? { top: place.top } : { top: place.top, left: place.left }}
      >
        <p className="tour-step">
          {step + 1} of {steps.length}
        </p>
        <h2 id={titleId} className="tour-title">
          {s.title}
        </h2>
        <p id={textId} className="tour-text">
          {s.text(ctx)}
        </p>
        <div className="tour-actions">
          <button type="button" className="btn btn-quiet" onClick={onClick(end)}>
            Skip tour
          </button>
          <span className="tour-actions-end">
            {step > 0 && (
              <button type="button" className="btn btn-quiet" onClick={onClick(() => onStep(step - 1))}>
                Back
              </button>
            )}
            <button type="button" className="btn btn-primary" onClick={onClick(next)}>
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
