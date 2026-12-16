// Every key, mouse, trackpad and touch control the viewer has, in one list.
// The key handler in App.tsx finds its bindings here (matchKey) and the
// shortcut sheet (ShortcutHelp.tsx) shows the same list, so the two cannot
// disagree. test/shortcuts.test.ts checks that App handles every listed key
// and nothing else.
//
// Mac laptops have no Home, End or Page keys and no middle button, so every
// seek has a key a Mac laptop has ("0", Option+arrows), and Ctrl-click (a Mac
// trackpad's secondary click) drags to pan as a right drag does. Cmd+arrows are
// never bound: they are the browser's Back and Forward.

import { msOf, nextSectionStart, prevSectionStart } from '../../core/timing.ts';
import type { TimingMark } from '../../core/timing.ts';
import type { WheelDevice } from '../camera.ts';

export type Mod = 'shift' | 'alt' | 'ctrl' | 'meta';

export const SHORTCUT_GROUPS = ['Playback', 'Camera', 'Models', 'Scene and recording'] as const;
export type ShortcutGroup = (typeof SHORTCUT_GROUPS)[number];

// What a key does in App.tsx.
export type KeyId =
  | 'play'
  | 'back'
  | 'forward'
  | 'prevSection'
  | 'nextSection'
  | 'frameBack'
  | 'frameForward'
  | 'start'
  | 'end'
  | 'slower'
  | 'faster'
  | 'mute'
  | 'camera'
  | 'escape'
  | 'filter'
  | 'flyTo'
  | 'look'
  | 'record'
  | 'help';

export interface KeyCombo {
  key: string; // KeyboardEvent.key; a letter in lower case matches either case
  mods?: Mod[]; // exactly these modifiers are down
  // Matched whatever Shift is: a character that some layouts type with Shift
  // ("/", "<", ">", "?", and the digits on a French layout), or a key whose
// Shift does nothing different.
  anyShift?: boolean;
}

export interface KeyShortcut {
  kind: 'key';
  group: ShortcutGroup;
  // Absent: the key belongs to a control that handles it itself (the Models
  // list), and App.tsx does not see it.
  id?: KeyId;
  combos: KeyCombo[];
  what: string;
  repeats?: boolean; // acts again while held
}

export type Device = 'Mouse' | 'Trackpad' | 'Touch';

export interface PointerControl {
  kind: 'pointer';
  group: ShortcutGroup;
  device: Device;
  mods?: Mod[];
  gesture: string;
  macGesture?: string; // the wording on a Mac, where it differs
  what: string;
  // For a 2D show, where nothing turns the view: the gesture and what it does
  // there (gesture absent: the same gesture), or null when it does nothing
  // there. Absent: the same as in 3D.
  flat?: { gesture?: string; what: string } | null;
}

export type Shortcut = KeyShortcut | PointerControl;

export const SKIP_SECONDS = 5;

const LEFT = 'ArrowLeft';
const RIGHT = 'ArrowRight';

export const SHORTCUTS: readonly Shortcut[] = [
  // ---------------------------------------------------------------- playback
  { kind: 'key', group: 'Playback', id: 'play', combos: [{ key: ' ', anyShift: true }], what: 'Play or pause' },
  { kind: 'key', group: 'Playback', id: 'start', combos: [{ key: '0', anyShift: true }, { key: LEFT, mods: ['alt'] }, { key: 'Home', anyShift: true }], what: 'Back to the start', repeats: true },
  { kind: 'key', group: 'Playback', id: 'end', combos: [{ key: RIGHT, mods: ['alt'] }, { key: 'End', anyShift: true }], what: 'To the end', repeats: true },
  { kind: 'key', group: 'Playback', id: 'back', combos: [{ key: LEFT }], what: `Back ${SKIP_SECONDS} seconds`, repeats: true },
  { kind: 'key', group: 'Playback', id: 'forward', combos: [{ key: RIGHT }], what: `Forward ${SKIP_SECONDS} seconds`, repeats: true },
  { kind: 'key', group: 'Playback', id: 'prevSection', combos: [{ key: LEFT, mods: ['shift'] }], what: 'Previous section', repeats: true },
  { kind: 'key', group: 'Playback', id: 'nextSection', combos: [{ key: RIGHT, mods: ['shift'] }], what: 'Next section', repeats: true },
  // Comma and period without Shift: with Shift (on most layouts) they are < and >.
  { kind: 'key', group: 'Playback', id: 'frameBack', combos: [{ key: ',' }], what: 'Back one frame, with its sound (pauses; hold to keep stepping)', repeats: true },
  { kind: 'key', group: 'Playback', id: 'frameForward', combos: [{ key: '.' }], what: 'Forward one frame, with its sound', repeats: true },
  { kind: 'key', group: 'Playback', id: 'slower', combos: [{ key: '<', anyShift: true }], what: 'Slower (one step of the speed menu)' },
  { kind: 'key', group: 'Playback', id: 'faster', combos: [{ key: '>', anyShift: true }], what: 'Faster' },
  // Up and Down are not volume: the Sequences list, the menus, the Models
  // drawer and a focused slider already move with them.
  { kind: 'key', group: 'Playback', id: 'mute', combos: [{ key: 'm' }], what: 'Mute or unmute the song (a recording keeps it)' },
  { kind: 'key', group: 'Playback', combos: [{ key: 'ArrowDown' }, { key: 'ArrowUp' }, { key: 'PageDown' }, { key: 'PageUp' }], what: 'In the Sequences list: move through it' },
  { kind: 'key', group: 'Playback', combos: [{ key: 'Enter' }], what: 'In the Sequences list: open the one highlighted' },
  { kind: 'key', group: 'Playback', combos: [{ key: 'Escape' }], what: 'In the Sequences list: clear the search, else close the list' },
  { kind: 'pointer', group: 'Playback', device: 'Mouse', gesture: 'Click or drag the timeline', what: 'Seek' },

  // ---------------------------------------------------------------- camera
  { kind: 'key', group: 'Camera', id: 'camera', combos: [{ key: 'c' }], what: 'Next saved camera' },
  { kind: 'key', group: 'Camera', id: 'escape', combos: [{ key: 'Escape', anyShift: true }], what: 'Close a menu, drawer or this sheet; else fly back to the chosen camera' },
  { kind: 'key', group: 'Camera', combos: [{ key: 'ArrowDown' }, { key: 'ArrowUp' }, { key: 'Home' }, { key: 'End' }], what: 'In the Camera or Speed menu: move through it' },
  { kind: 'pointer', group: 'Camera', device: 'Mouse', gesture: 'Drag', what: 'Turn the view, around the light or house pressed', flat: { what: 'Pan' } },
  { kind: 'pointer', group: 'Camera', device: 'Mouse', gesture: 'Right or middle drag', what: 'Pan' },
  { kind: 'pointer', group: 'Camera', device: 'Mouse', mods: ['shift'], gesture: 'drag', what: 'Pan' },
  { kind: 'pointer', group: 'Camera', device: 'Mouse', mods: ['ctrl'], gesture: 'drag', macGesture: 'Ctrl-click and drag', what: 'Pan' },
  { kind: 'pointer', group: 'Camera', device: 'Mouse', gesture: 'Wheel', what: 'Zoom toward the pointer' },
  { kind: 'pointer', group: 'Camera', device: 'Mouse', mods: ['shift'], gesture: 'wheel', what: 'Pan' },
  {
    kind: 'pointer',
    group: 'Camera',
    device: 'Mouse',
    gesture: 'Double-click the house or ground',
    what: 'Glide halfway there, that spot centred (again to go closer); a drag on the sky then turns around it',
    flat: { gesture: 'Double-click the show', what: 'Glide halfway there, that spot centred (again to go closer)' },
  },
  { kind: 'pointer', group: 'Camera', device: 'Mouse', gesture: 'Double-click the sky', what: 'Fly back to the chosen camera', flat: { gesture: 'Double-click well outside the show', what: 'Fly back to the camera' } },
  { kind: 'pointer', group: 'Camera', device: 'Trackpad', gesture: 'Two-finger swipe', what: 'Turn the view', flat: { what: 'Pan' } },
  { kind: 'pointer', group: 'Camera', device: 'Trackpad', mods: ['shift'], gesture: 'two-finger swipe', what: 'Pan' },
  { kind: 'pointer', group: 'Camera', device: 'Trackpad', gesture: 'Pinch', what: 'Zoom toward the pointer' },
  { kind: 'pointer', group: 'Camera', device: 'Trackpad', gesture: 'Click and drag', what: 'Turn the view', flat: { what: 'Pan' } },
  { kind: 'pointer', group: 'Camera', device: 'Trackpad', mods: ['ctrl'], gesture: 'click and drag', macGesture: 'Ctrl-click and drag', what: 'Pan' },
  { kind: 'pointer', group: 'Camera', device: 'Trackpad', gesture: 'Two-finger twist (Safari)', what: 'Turn the view', flat: null },
  { kind: 'pointer', group: 'Camera', device: 'Touch', gesture: 'One-finger drag', what: 'Turn the view', flat: { what: 'Pan' } },
  { kind: 'pointer', group: 'Camera', device: 'Touch', gesture: 'Two fingers', what: 'Pinch to zoom, move together to pan' },
  { kind: 'pointer', group: 'Camera', device: 'Touch', gesture: 'Double tap the house or ground', what: 'Glide halfway there, as a double-click does', flat: { gesture: 'Double tap the show', what: 'Glide halfway there, as a double-click does' } },
  { kind: 'pointer', group: 'Camera', device: 'Touch', gesture: 'Double tap the sky', what: 'Fly back to the chosen camera', flat: { gesture: 'Double tap well outside the show', what: 'Fly back to the camera' } },

  // ---------------------------------------------------------------- models
  { kind: 'key', group: 'Models', id: 'filter', combos: [{ key: '/', anyShift: true }], what: 'Open the Models drawer at its filter', repeats: true },
  { kind: 'key', group: 'Models', combos: [{ key: 'ArrowDown' }, { key: 'ArrowUp' }], what: 'In the Models drawer: pick the next or previous model' },
  { kind: 'key', group: 'Models', combos: [{ key: 'Home' }, { key: 'End' }], what: 'In the Models list: pick the first or last model' },
  { kind: 'key', group: 'Models', combos: [{ key: 'ArrowRight' }, { key: 'ArrowLeft' }], what: 'On a group header: open or fold the group' },
  { kind: 'key', group: 'Models', combos: [{ key: 'Enter' }], what: 'In the filter: pick the highlighted or first model' },
  { kind: 'key', group: 'Models', combos: [{ key: 'Escape' }], what: 'In the filter: clear it' },
  { kind: 'key', group: 'Models', id: 'flyTo', combos: [{ key: 'f' }], what: 'Fly to the selected model again' },
  { kind: 'pointer', group: 'Models', device: 'Mouse', gesture: 'Double-click a model', what: 'Select it and fly to it' },
  { kind: 'pointer', group: 'Models', device: 'Touch', gesture: 'Double tap a model', what: 'Select it and fly to it' },
  { kind: 'pointer', group: 'Models', device: 'Mouse', gesture: 'Click the house, after Aim', what: 'Point the next flood light there' },
  { kind: 'pointer', group: 'Models', device: 'Touch', gesture: 'Tap the house, after Aim', what: 'Point the next flood light there' },
  { kind: 'key', group: 'Models', combos: [{ key: 'Escape' }], what: 'While aiming flood lights: stop' },

  // ---------------------------------------------------------------- scene and recording
  { kind: 'key', group: 'Scene and recording', id: 'look', combos: [{ key: 'l' }], what: 'Switch between the Cinematic and xLights looks' },
  { kind: 'key', group: 'Scene and recording', id: 'record', combos: [{ key: 'r' }], what: 'Record, or stop and save the video' },
  { kind: 'key', group: 'Scene and recording', id: 'help', combos: [{ key: '?', anyShift: true }], what: 'Show or hide this sheet' },
  { kind: 'key', group: 'Scene and recording', combos: [{ key: 'ArrowLeft' }, { key: 'ArrowRight' }, { key: 'Home' }, { key: 'End' }, { key: 'PageUp' }, { key: 'PageDown' }], what: 'On a Scene slider or the volume slider: move it (these keys do not seek there)' },
  { kind: 'pointer', group: 'Scene and recording', device: 'Mouse', gesture: 'Double-click a Scene slider', what: 'Reset that slider' },
];

export const KEY_SHORTCUTS: readonly KeyShortcut[] = SHORTCUTS.filter((s): s is KeyShortcut => s.kind === 'key');

// The list as the sheet shows it: for a 2D show (flat) each control as it
// works there, and none that does nothing there.
export function shownShortcuts(flat: boolean): Shortcut[] {
  if (!flat) return SHORTCUTS.slice();
  const out: Shortcut[] = [];
  for (const s of SHORTCUTS) {
    if (s.kind === 'key' || s.flat === undefined) out.push(s);
    else if (s.flat !== null) out.push({ ...s, gesture: s.flat.gesture ?? s.gesture, macGesture: s.flat.gesture === undefined ? s.macGesture : undefined, what: s.flat.what });
  }
  return out;
}

// The fields of a KeyboardEvent matchKey reads.
export interface KeyLike {
  key: string;
  shiftKey: boolean;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
}

function comboMatches(c: KeyCombo, e: KeyLike, key: string): boolean {
  const want = c.key.length === 1 ? key.toLowerCase() === c.key : key === c.key;
  if (!want) return false;
  const mods = c.mods ?? [];
  if (e.altKey !== mods.includes('alt')) return false;
  if (e.ctrlKey !== mods.includes('ctrl')) return false;
  if (e.metaKey !== mods.includes('meta')) return false;
  if (!c.anyShift && e.shiftKey !== mods.includes('shift')) return false;
  return true;
}

// The App.tsx shortcut a key press is, or undefined. A letter matches in
// either case (Caps Lock); Shift+letter does not.
export function matchKey(e: KeyLike): (KeyShortcut & { id: KeyId }) | undefined {
  const key = e.key === 'Spacebar' ? ' ' : e.key;
  for (const s of KEY_SHORTCUTS) {
    if (s.id === undefined) continue;
    if (s.combos.some((c) => comboMatches(c, e, key))) return s as KeyShortcut & { id: KeyId };
  }
  return undefined;
}

// What a key does while the shortcut sheet is open: Esc and ? close it, and
// their auto-repeats are held (swallowed) so a held key neither closes the
// sheet it just opened nor acts once the sheet has gone. Escape does not
// repeat in App either, so its later repeats do not fly the camera back.
export function sheetKey(e: KeyLike & { repeat: boolean }): 'close' | 'hold' | undefined {
  const id = matchKey(e)?.id;
  if (id !== 'escape' && id !== 'help') return undefined;
  return e.repeat ? 'hold' : 'close';
}

export function shortcutFor(id: KeyId): KeyShortcut {
  const s = KEY_SHORTCUTS.find((k) => k.id === id);
  if (!s) throw new Error(`no shortcut ${id}`);
  return s;
}

// Where a seek key goes, in seconds, clamped to 0..duration; undefined for a
// key that does not seek, or "next section" after the last one. Without
// sections "previous section" goes to the start.
export function seekTarget(id: KeyId, now: number, duration: number, sections: TimingMark[]): number | undefined {
  let t: number | undefined;
  switch (id) {
    case 'start':
      t = 0;
      break;
    case 'end':
      t = duration;
      break;
    case 'back':
      t = now - SKIP_SECONDS;
      break;
    case 'forward':
      t = now + SKIP_SECONDS;
      break;
    case 'prevSection':
      t = sections.length === 0 ? 0 : prevSectionStart(sections, msOf(now)) / 1000;
      break;
    case 'nextSection': {
      const n = nextSectionStart(sections, msOf(now));
      t = n === undefined ? undefined : n / 1000;
      break;
    }
    default:
      return undefined;
  }
  return t === undefined ? undefined : Math.max(0, Math.min(duration, t));
}

// ------------------------------------------------------------------ formatting

// The navigator fields isMac reads (userAgentData is Chromium only).
export interface PlatformLike {
  platform?: string;
  userAgentData?: { platform?: string };
}

// A Mac, or an iPad or iPhone with a keyboard: Apple's key names apply.
export function isMac(nav: PlatformLike | undefined): boolean {
  if (!nav) return false;
  const ua = nav.userAgentData?.platform;
  if (ua) return ua === 'macOS' || ua === 'iOS';
  return /^(Mac|iPhone|iPad|iPod)/.test(nav.platform ?? '');
}

// This browser's answer, for the components.
export function platformIsMac(): boolean {
  return isMac(typeof navigator === 'undefined' ? undefined : (navigator as PlatformLike));
}

const MOD_ORDER: Mod[] = ['ctrl', 'alt', 'shift', 'meta'];
const MAC_GLYPH: Record<Mod, string> = { ctrl: '⌃', alt: '⌥', shift: '⇧', meta: '⌘' };
const WORD: Record<Mod, string> = { ctrl: 'Ctrl', alt: 'Alt', shift: 'Shift', meta: 'Win' };

const KEY_NAMES: Record<string, string> = {
  ' ': 'Space',
  ArrowLeft: '←',
  ArrowRight: '→',
  ArrowUp: '↑',
  ArrowDown: '↓',
  Escape: 'Esc',
  PageUp: 'Page Up',
  PageDown: 'Page Down',
};

function sortMods(mods: Mod[]): Mod[] {
  return MOD_ORDER.filter((m) => mods.includes(m));
}

export function keyName(key: string, mac: boolean): string {
  if (key === 'Enter') return mac ? 'Return' : 'Enter';
  return KEY_NAMES[key] ?? (key.length === 1 ? key.toUpperCase() : key);
}

// One combo as printed: "⌥←" on a Mac, "Alt+←" elsewhere.
export function formatCombo(c: KeyCombo, mac: boolean): string {
  const mods = sortMods(c.mods ?? []);
  const key = keyName(c.key, mac);
  if (mac) return mods.map((m) => MAC_GLYPH[m]).join('') + key;
  return [...mods.map((m) => WORD[m]), key].join('+');
}

// The modifiers before a gesture: "⇧ drag" on a Mac, "Shift + drag" elsewhere.
export function formatGesture(p: PointerControl, mac: boolean): string {
  if (mac && p.macGesture) return p.macGesture;
  const mods = sortMods(p.mods ?? []);
  if (mods.length === 0) return p.gesture;
  if (mac) return `${mods.map((m) => MAC_GLYPH[m]).join('')} ${p.gesture}`;
  return `${mods.map((m) => WORD[m]).join(' + ')} + ${p.gesture}`;
}

// "a", "a or b", "a, b or c".
export function orList(items: string[]): string {
  if (items.length <= 1) return items[0] ?? '';
  return `${items.slice(0, -1).join(', ')} or ${items[items.length - 1]}`;
}

// The keys for a shortcut, for a tooltip or label: "0, ⌥← or Home".
export function keyHint(id: KeyId, mac: boolean): string {
  return orList(shortcutFor(id).combos.map((c) => formatCombo(c, mac)));
}

// The sheet's line on the wheel device the camera last detected; notchPercent
// is how far a notch zooms (the Scene drawer's Controls); flat, a 2D show,
// where swipes pan.
export function wheelLine(device: WheelDevice | null, notchPercent = 10, flat = false): string {
  if (device === 'trackpad') return `Last wheel input: a trackpad. Two-finger swipes ${flat ? 'pan' : 'turn the view'} and a pinch zooms.`;
  if (device === 'mouse') return `Last wheel input: a mouse wheel. Each notch zooms ${Math.round(notchPercent)}%.`;
  return 'No wheel or trackpad scroll over the scene yet. Scroll over it, then open this again to see which one the viewer detected.';
}

// The aria-keyshortcuts value for a shortcut: "0 Alt+ArrowLeft Home".
const ARIA_MOD: Record<Mod, string> = { ctrl: 'Control', alt: 'Alt', shift: 'Shift', meta: 'Meta' };
export function ariaKeys(id: KeyId): string {
  return shortcutFor(id)
    .combos.map((c) => [...sortMods(c.mods ?? []).map((m) => ARIA_MOD[m]), c.key === ' ' ? 'Space' : c.key].join('+'))
    .join(' ');
}
