// The tour: six short steps over the player's real controls, each pointing
// at the control it names (a data-tour attribute in the bar), and where its
// card goes. Tour.tsx draws it; App.tsx says when it runs.
//
// It never starts by itself. It starts only from "Take the tour" on the open
// screen (app.tsx opens the demo show, then sends a new tourRequest) and from
// the shortcut sheet's "Take the tour". Nothing is stored about it: no
// first-visit check, no reminder after it ends.

export type TourAnchor = 'timeline' | 'look' | 'models' | 'help' | 'sequences';

// The attribute the anchors carry, and the play button's, where focus goes
// when the tour ends and the element focused before it has gone.
export const TOUR_ATTR = 'data-tour';
export const TOUR_FOCUS_FALLBACK = 'play';

export interface TourContext {
  coarse: boolean; // touch first: matchMedia('(pointer: coarse)')
  sections: boolean; // the show has song sections on its timeline
}

export interface TourStep {
  anchor?: TourAnchor; // none: the card sits in the top third, no ring
  title: string;
  text(c: TourContext): string;
}

export const TOUR_STEPS: readonly TourStep[] = [
  {
    anchor: 'timeline',
    title: 'Play and jump around',
    text: (c) =>
      `Space plays and pauses. Click or drag the timeline to jump${c.sections ? '; each coloured band is a section of the song.' : '.'}`,
  },
  {
    title: 'Move around the house',
    text: (c) =>
      c.coarse
        ? 'Drag to turn the view, pinch to zoom, two fingers to pan. Double-tap the house to glide closer, the sky to fly back.'
        : 'Drag to turn the view, scroll to zoom, right-drag to pan. Double-click the house to glide closer, the sky to fly back.',
  },
  {
    anchor: 'look',
    title: 'Two looks',
    text: () => 'xLights draws the lights the way xLights does. Cinematic shows them at night, glowing, with the house lit by them. L switches.',
  },
  {
    anchor: 'models',
    title: 'Every prop by name',
    text: () => 'Models lists every prop. Type to filter, pick one to fly to it. / opens it ready to type.',
  },
  {
    anchor: 'help',
    title: 'Every key and gesture',
    text: () => 'This button, or ?, lists every key and gesture. The tour is there too.',
  },
  {
    anchor: 'sequences',
    title: 'Now your own show',
    text: () => 'Drop your xLights show folder anywhere on this page, or choose it from Sequences. Your files never leave this browser.',
  },
];

// "Step 3 of 6. Two looks. <text>", what a screen reader hears at each step.
export function stepAnnouncement(i: number, c: TourContext): string {
  const s = TOUR_STEPS[i];
  return `Step ${i + 1} of ${TOUR_STEPS.length}. ${s.title}. ${s.text(c)}`;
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
  docked: boolean; // narrow: across the top, full width less the inset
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

// Where the card goes: above its anchor (or above the controls' top, when the
// anchor is among them) and centred on it, kept inside the window; below it
// when there is no room above; in the top third with no anchor. Docked at the
// top on a narrow window.
export function placeCard(anchor: Rect | null, card: Size, viewport: Size, controlsTop?: number): CardPlace {
  if (isNarrow(viewport)) return { top: DOCK_INSET, left: DOCK_INSET, docked: true };
  const w = Math.min(card.width, CARD_MAX_WIDTH, viewport.width - 2 * EDGE);
  const h = card.height;
  const clampLeft = (x: number): number => Math.max(EDGE, Math.min(viewport.width - EDGE - w, x));
  const clampTop = (y: number): number => Math.max(EDGE, Math.min(viewport.height - EDGE - h, y));
  if (!anchor) return { top: clampTop(Math.round(viewport.height / 3 - h / 2)), left: Math.round(clampLeft((viewport.width - w) / 2)), docked: false };
  const left = Math.round(clampLeft(anchor.left + anchor.width / 2 - w / 2));
  const ceiling = controlsTop !== undefined && anchor.top >= controlsTop ? controlsTop : anchor.top - RING_PAD;
  const above = ceiling - GAP - h;
  if (above >= EDGE) return { top: Math.round(above), left, docked: false };
  return { top: Math.round(clampTop(anchor.top + anchor.height + RING_PAD + GAP)), left, docked: false };
}

// Whether an anchor's box can be pointed at: it has a size and lies at least
// partly inside the window. An anchor that is absent or hidden gets no ring.
export function anchorShown(r: Rect | null, viewport: Size): r is Rect {
  if (!r || r.width <= 0 || r.height <= 0) return false;
  return r.left < viewport.width && r.top < viewport.height && r.left + r.width > 0 && r.top + r.height > 0;
}
