// The Models drawer's Lamp choice (Bulb or Flood) and Aim, per prop: what a
// row offers and what its line under the name says. Pure, node-tested
// (test/lamps.test.ts); PlayerChrome.tsx draws it, app.tsx keeps the
// settings (prop-settings.ts).

import type { Lamp, PropSettings } from '../prop-settings.ts';
import type { AimingState, FloodCount, Look, ModelInfo } from '../types.ts';
import { MAX_FLOODS } from '../render/floods.ts';

// A bulb prop's count: none lit.
export const NO_FLOODS: FloodCount = { lit: 0, full: false };

// The open show's per-prop settings as the drawer sees them: a new object
// after each change, so the drawer draws again.
export interface PropSettingsView {
  get(xlId: string): PropSettings;
  // False when nothing changed or the prop cannot keep settings.
  set(xlId: string, settings: PropSettings, name: string): boolean;
  // The show was made in the page (the demo): changes last while it is open
  // and are saved nowhere.
  visitOnly?: boolean;
}

export const LAMP_OPTIONS: readonly { value: Lamp; text: string }[] = [
  { value: 'bulb', text: 'Bulb' },
  { value: 'flood', text: 'Flood' },
];

// What the drawer says about Lamp, once above the list; visitOnly: the show
// has no folder to save to (PropSettingsView.visitOnly).
export function lampNote(visitOnly = false): string {
  return `Lamp: Bulb draws a prop’s lights as bulbs. Flood turns each of its lights into a flood lamp that washes the house in its colour, in the Cinematic look; Aim then points each one where you click on the house. ${
    visitOnly ? 'In the demo show, changes last until another show opens or the page closes.' : 'Changes save to the show folder by themselves.'
  }`;
}

export type AimStatus =
  | 'ready' // Aim can start
  | 'aiming' // this prop is being aimed
  | 'faithful' // the xLights look draws no floods
  | 'unlit'; // no lamp drawn: past the floods that light the house, or no light with a place

export interface LampRow {
  lamp: Lamp;
  // Why the Lamp choice cannot change; absent when it can.
  blocked?: string;
  // For a flood prop: whether Aim can start, the line under the row, and
  // whether Auto-aim has anything to put back (an aim set by hand).
  aim?: { status: AimStatus; hint: string; byHand: boolean };
}

export function lampOf(s: PropSettings): Lamp {
  return s.lamp === 'flood' ? 'flood' : 'bulb';
}

// The row for model m with settings s. count: its lights drawn as floods now
// and whether the most that light the house is reached
// (PlayerLike.floodLampCount); aiming: the player's aiming state; flat: the
// show is laid out in 2D, which has no house or ground for a flood to light.
export function lampRow(
  m: Pick<ModelInfo, 'name' | 'xlId' | 'nodeCount'> & { displayAs?: string },
  s: PropSettings,
  look: Look,
  count: FloodCount,
  aiming: AimingState | undefined,
  flat = false,
): LampRow {
  // A DMX model draws its own shape (src/core/dmx/draw.ts): no bulbs, no lamps.
  if (m.displayAs?.startsWith('Dmx')) {
    return { lamp: 'bulb', blocked: 'A DMX model draws its own shape from its channels, as in xLights, so it has no bulbs to make floods.' };
  }
  const lamp = lampOf(s);
  const blocked = m.xlId === '' ? 'This prop has no xLights id (its layout was saved by an older xLights), so it cannot keep settings.' : undefined;
  if (lamp !== 'flood') return { lamp, blocked };
  // Points set by hand, one per node; the other nodes are auto-aimed.
  const handSet = (s.aim ?? []).filter((p) => p !== null).length;
  const byHand = handSet > 0;
  const lit = count.lit;
  const lights = (n: number): string => `${n} ${n === 1 ? 'light' : 'lights'}`;
  if (look !== 'cinematic') {
    return { lamp, blocked, aim: { status: 'faithful', hint: 'Floods show and are aimed in the Cinematic look; the xLights look draws this prop as xLights does.', byHand } };
  }
  if (flat) {
    return {
      lamp,
      blocked,
      aim: { status: 'unlit', hint: 'This show is laid out in 2D, with no house or ground for a flood to light, so there is nothing to aim at.', byHand },
    };
  }
  if (lit === 0) {
    const hint = count.full
      ? `Only the first ${MAX_FLOODS} flood lights light the house, and this prop’s come after them, so they stay bulbs.`
      : 'This prop’s lights have no place in the layout to stand a flood lamp at.';
    return { lamp, blocked, aim: { status: 'unlit', hint, byHand } };
  }
  if (aiming && aiming.model === m.name) {
    return {
      lamp,
      blocked,
      aim: { status: 'aiming', hint: `Click the house where light ${aiming.light} of ${aiming.count} should hit. Esc stops.`, byHand },
    };
  }
  const how = !byHand ? 'auto-aimed' : handSet >= lit ? 'aimed by hand' : `${handSet} aimed by hand, the rest auto-aimed`;
  let hint = `${lights(lit)} as floods, ${how}.`;
  if (lit < m.nodeCount) {
    const rest = count.full ? `the rest stay bulbs, since at most ${MAX_FLOODS} light the house` : 'the rest have no place in the layout to stand a lamp at';
    hint = `${lit} of its ${m.nodeCount} lights as floods, ${how}; ${rest}.`;
  }
  return { lamp, blocked, aim: { status: 'ready', hint, byHand } };
}

// The prop's settings with its lamp changed. A prop set back to Bulb keeps
// its aim, so Flood again brings the same aim back.
export function withLamp(s: PropSettings, lamp: Lamp): PropSettings {
  const out: PropSettings = { ...s };
  if (lamp === 'flood') out.lamp = 'flood';
  else delete out.lamp;
  return out;
}

// The prop's settings with the aim set by hand dropped, so the viewer aims it.
export function withAutoAim(s: PropSettings): PropSettings {
  const out: PropSettings = { ...s };
  delete out.aim;
  return out;
}

// The aiming banner's text.
export function aimingText(a: AimingState): string {
  const missed = a.missed ? 'That click missed the house. ' : '';
  return `${missed}Aiming ${a.model}: click where light ${a.light} of ${a.count} should hit. Drag to move the view; Esc stops.`;
}
