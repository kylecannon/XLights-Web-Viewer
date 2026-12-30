// The tour: seven short steps over the player's real controls (six over a show
// with one saved camera), each pointing at the control it names (a data-tour
// attribute in the bar), and where its card goes. Tour.tsx draws it; App.tsx
// says when it runs.
//
// It never starts by itself. It starts only from "Take the tour" on the open
// screen (app.tsx opens the demo show, then sends a new tourRequest) and from
// the shortcut sheet's "Take the tour". Nothing is stored about it: no
// first-visit check, no reminder after it ends.

import { ALL_MODELS_CAMERA } from '../camera.ts';

export type TourAnchor = 'timeline' | 'camera' | 'look' | 'models' | 'help' | 'sequences';

// The attribute the anchors carry, and the play button's, where focus goes
// when the tour ends and the element focused before it has gone.
export const TOUR_ATTR = 'data-tour';
export const TOUR_FOCUS_FALLBACK = 'play';

export interface TourContext {
  coarse: boolean; // touch first: matchMedia('(pointer: coarse)')
  sections: boolean; // the show has song sections on its timeline
  flat?: boolean; // a 2D show: a drag pans, nothing turns the view
  views?: readonly string[]; // the saved cameras past the first (otherViews)
}

export interface TourStep {
  anchor?: TourAnchor; // none: the card sits in the top third, no ring
  title: string;
  when?(c: TourContext): boolean; // absent: always
  text(c: TourContext): string;
}

// The saved cameras a show has besides the first, of the Camera menu's list
// (PlayerState.cameras), which ends with xLights' default and has "All models"
// for a show that saved none.
export function otherViews(cameras: readonly string[]): string[] {
  return cameras.slice(1, -1).filter((n) => n !== ALL_MODELS_CAMERA);
}

// A caption has room for a name this long.
const VIEW_NAME_MAX = 24;

// Touch first, a step names the buttons and gestures, never a key.
export const TOUR_STEPS: readonly TourStep[] = [
  {
    anchor: 'timeline',
    title: 'Play and jump around',
    text: (c) =>
      `${c.coarse ? 'The play button plays and pauses. Tap or drag' : 'Space plays and pauses. Click or drag'} the timeline to jump${c.sections ? '; each coloured band is a section of the song.' : '.'}`,
  },
  {
    title: 'Move around the house',
    text: (c) => {
      if (c.flat) {
        return c.coarse
          ? 'Drag to pan, pinch to zoom. Double-tap the show to glide closer, well outside it to fly back.'
          : 'Drag to pan, scroll to zoom. Double-click the show to glide closer, well outside it to fly back.';
      }
      return c.coarse
        ? 'Drag to turn the view, pinch to zoom, two fingers to pan. Double-tap the house to glide closer, the sky to fly back.'
        : 'Drag to turn the view, scroll to zoom, right-drag to pan. Double-click the house to glide closer, the sky to fly back.';
    },
  },
  {
    anchor: 'camera',
    title: 'Saved views',
    when: (c) => (c.views ?? []).length > 0,
    text: (c) => {
      const names = (c.views ?? []).filter((n) => n.length <= VIEW_NAME_MAX).slice(0, 2);
      return `Camera holds this show's saved views.${names.length > 0 ? ` Try ${names.join(' or ')}.` : ''}`;
    },
  },
  {
    anchor: 'look',
    title: 'Two looks',
    text: (c) =>
      `xLights draws the lights the way xLights does. Cinematic shows them at night, glowing, with the house lit by them.${c.coarse ? '' : ' L switches.'}`,
  },
  {
    anchor: 'models',
    title: 'Every prop by name',
    text: (c) => `Models lists every prop. Type to filter, pick one to fly to it.${c.coarse ? '' : ' / opens it ready to type.'}`,
  },
  {
    anchor: 'help',
    title: 'Every key and gesture',
    text: (c) => (c.coarse ? 'This button lists every gesture and key. The tour is there too.' : 'This button, or ?, lists every key and gesture. The tour is there too.'),
  },
  {
    anchor: 'sequences',
    title: 'Now your own show',
    text: () => 'Drop your xLights show folder anywhere on this page, or choose it from Sequences. Your files never leave this browser.',
  },
];

// The steps over this show.
export function tourSteps(c: TourContext): TourStep[] {
  return TOUR_STEPS.filter((s) => s.when?.(c) !== false);
}

// "Step 4 of 7. Two looks. <text>", what a screen reader hears at each step.
export function stepAnnouncement(i: number, c: TourContext): string {
  const steps = tourSteps(c);
  return `Step ${i + 1} of ${steps.length}. ${steps[i].title}. ${steps[i].text(c)}`;
}

// ------------------------------------------------------------------ starting

// Whether a tourRequest value starts the tour: only a value that is new since
// the last one seen. The value present when the app mounts counts as seen,
// so a mount, a reload or a re-render never starts it.
export function tourStarts(seen: number | undefined, request: number | undefined): boolean {
  return request !== undefined && request !== seen;
}

// ------------------------------------------------------------------ placement

export interface Rect {
  top: number;
  left: number;
  width: number;
  height: number;
}

export interface Size {
  width: number;
  height: number;
}

export interface CardPlace {
  top: number;
  left: number;
  docked: boolean; // narrow: across the window, full width less the inset
  away?: true; // an open panel leaves it no room: draw nothing, keep the step
}

export const CARD_MAX_WIDTH = 360;
export const EDGE = 16; // the card stays this far inside the window
export const DOCK_INSET = 12;
export const RING_PAD = 6; // the ring's distance outside the anchor
export const GAP = 12; // between the ring and the card

// A window this narrow or this short docks the card at the top.
export function isNarrow(viewport: Size): boolean {
  return viewport.width <= 720 || viewport.height <= 520;
}

// The top of the player's controls (the bar's first row carries this). A card
// for an anchor below it goes above it, so the card never covers the other
// controls; the ring alone marks the anchor.
export const TOUR_CLEAR_ATTR = 'data-tour-clear';

// What a bar across the top of the scene marks itself with (the selection
// bar): a docked card goes below it when there is room above the controls.
export const TOUR_AVOID_ATTR = 'data-tour-avoid';

// Where the card goes: above its anchor (or above the controls' top, when the
// anchor is among them) and centred on it, kept inside the window; below it
// when there is no room above; in the top third with no anchor.
//
// Docked on a narrow or short window: across the top, over the sky, below a
// bar at the top (avoidBottom, the lowest edge of one) and clear of the
// controls when it fits; when it does not, as high as it can go while clear
// of the controls; at the top when nothing fits. Away while a panel (a
// drawer, a menu, the sequence list) is open, since there is no room beside
// one there.
//
// panel: the open panel's box. A wide card that would cover it moves to the
// side away from it, and is away when there is no room there either.
export function placeCard(
  anchor: Rect | null,
  card: Size,
  viewport: Size,
  controlsTop?: number,
  avoidBottom?: number,
  panel?: Rect,
): CardPlace {
  if (isNarrow(viewport)) {
    const h = card.height;
    const floor = controlsTop !== undefined ? controlsTop - GAP : viewport.height - DOCK_INSET;
    let top = avoidBottom !== undefined ? Math.max(DOCK_INSET, avoidBottom + GAP) : DOCK_INSET;
    if (top + h > floor) top = Math.max(DOCK_INSET, floor - h);
    return panel ? { top: Math.round(top), left: DOCK_INSET, docked: true, away: true } : { top: Math.round(top), left: DOCK_INSET, docked: true };
  }
  const w = Math.min(card.width, CARD_MAX_WIDTH, viewport.width - 2 * EDGE);
  const h = card.height;
  const clampLeft = (x: number): number => Math.max(EDGE, Math.min(viewport.width - EDGE - w, x));
  const clampTop = (y: number): number => Math.max(EDGE, Math.min(viewport.height - EDGE - h, y));
  const clearOf = (p: CardPlace): CardPlace => {
    if (!panel || !meets({ top: p.top, left: p.left, width: w, height: h }, panel)) return p;
    // To the side of the panel with more room, if the card fits there.
    const leftRoom = panel.left - GAP - EDGE;
    const rightRoom = viewport.width - EDGE - (panel.left + panel.width + GAP);
    if (leftRoom >= w && leftRoom >= rightRoom) return { ...p, left: Math.round(Math.min(p.left, panel.left - GAP - w)) };
    if (rightRoom >= w) return { ...p, left: Math.round(Math.max(p.left, panel.left + panel.width + GAP)) };
    return { ...p, away: true };
  };
  if (!anchor) return clearOf({ top: clampTop(Math.round(viewport.height / 3 - h / 2)), left: Math.round(clampLeft((viewport.width - w) / 2)), docked: false });
  const left = Math.round(clampLeft(anchor.left + anchor.width / 2 - w / 2));
  const ceiling = controlsTop !== undefined && anchor.top >= controlsTop ? controlsTop : anchor.top - RING_PAD;
  const above = ceiling - GAP - h;
  if (above >= EDGE) return clearOf({ top: Math.round(above), left, docked: false });
  return clearOf({ top: Math.round(clampTop(anchor.top + anchor.height + RING_PAD + GAP)), left, docked: false });
}

// Whether two boxes overlap.
export function meets(a: Rect, b: Rect): boolean {
  return a.left < b.left + b.width && b.left < a.left + a.width && a.top < b.top + b.height && b.top < a.top + a.height;
}

// Whether an anchor's box can be pointed at: it has a size and lies at least
// partly inside the window. An anchor that is absent or hidden gets no ring.
export function anchorShown(r: Rect | null, viewport: Size): r is Rect {
  if (!r || r.width <= 0 || r.height <= 0) return false;
  return r.left < viewport.width && r.top < viewport.height && r.left + r.width > 0 && r.top + r.height > 0;
}
