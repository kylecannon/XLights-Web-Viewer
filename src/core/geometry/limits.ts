// The most lights the viewer makes. xLights has no such limit: a count gone
// wrong in the layout file (a damaged file, a slip of the keyboard) has it ask
// for memory until it ends. Here the model is left out instead, with the
// reason, and the rest of the show is drawn. The largest show tried here, a
// made-up one, has 750,000 lights.
import type { XmlElement } from '../xml.ts';
import { pugiInt, pugiStr, strtol } from '../attributes.ts';
import { UnsupportedModelError } from './types.ts';

// A light here is a point that is drawn: a Tree Ribbon has three for each.
export const MAX_MODEL_LIGHTS = 2 ** 20;
export const MAX_LAYOUT_LIGHTS = 2 ** 21;
// The cells of a Custom model's grid, most of them empty: a prop measured in 3D
// at 1 cm has 25 million in 4 m by 2.5 m by 2.5 m.
const MAX_CELLS = 2 ** 26;

// The counts a builder makes something for before it has the lights to check,
// strings mostly; parm1 to parm3 are old names of them. The others, as the
// nodes of an arch, are in the lights of checkLights. test/layout-limits.test.ts
// tries every attribute that every builder reads: one that needs to be here and
// is not fails there.
const COUNTS = [
  ...['NumStrings', 'NodesPerString', 'parm1', 'parm2', 'parm3', 'NumArches', 'NumCanes', 'NumChannels', 'StarPoints'],
  ...['CustomStrings', 'PolyStrings', 'MultiStrings', 'NumPoints', 'DmxChannelCount'],
];

// Refuses a model one of whose counts alone is over the limit, by either of
// the two ways xLights reads a number: one stops at the largest int, the other
// keeps the low 32 bits.
export function checkCounts(el: XmlElement): void {
  const named = Object.keys(el.attrs).filter((a) => /^Seg\d+$/.test(a));
  for (const a of [...COUNTS, ...named]) {
    if (Math.max(pugiInt(el, a, 0), strtol(pugiStr(el, a, ''))) > MAX_MODEL_LIGHTS) throw new UnsupportedModelError(`${a}="${el.attrs[a].slice(0, 20)}" is over the viewer's limit of ${MAX_MODEL_LIGHTS}`);
  }
}

// Refuses a model of so many lights, before they are made.
export function checkLights(lights: number): void {
  if (lights > MAX_MODEL_LIGHTS) throw new UnsupportedModelError(`its ${lights} lights are over the viewer's limit of ${MAX_MODEL_LIGHTS} a model`);
}

// Refuses a Custom model with a grid of so many cells, before it is made.
export function checkCells(cells: number): void {
  if (cells > MAX_CELLS) throw new UnsupportedModelError(`its grid of ${cells} cells is over the viewer's limit of ${MAX_CELLS}`);
}
