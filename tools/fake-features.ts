// What `tools/fake-show.ts --all-features` adds to its made-up yard: the demo
// show's yard (src/web/demo/yard.ts), which has one of everything the viewer
// draws (test/demo-yard.test.ts holds it to that), standing behind the
// generator's own. So a type added to the demo is in a measured show too:
//
//   its lights       about 56,000, of every model type, wired to the
//                    generator's pixel controllers like its own props
//   its machines     26 DMX fixtures of every kind, the Images, the Label and
//                    the Channel Block, on the generator's DMX controller
//   what follows     the props with a MotionParent, still following
//   view objects     the house and props meshes, the terrain, the picture, the
//                    grid, the ruler and the controller
//   flood lamps      the eight that light the house in the Cinematic look
//
// Names are coded like the generator's: "FS Yard <number>" in the order of the
// demo's own names, so that props which stand together still have names that
// do, and "FS View <number>".
//
// Every one of them changes on every frame, which a real show's seldom do: the
// lights play patterns that never hold still (movingKind), and a machine's
// channels never hold the value they had on the frame before (machineFrame).

import { parseXml } from '../src/core/xml.ts';
import { hueTo, num, xmlEsc } from '../src/core/show-writer.ts';
import type { Shape } from '../src/core/show-writer.ts';
import { PICTURES } from '../src/web/demo/pictures.ts';
import { STREET } from '../src/web/demo/places.ts';
import { LAMPS, LIGHT_COUNT, PROPS, yardFiles } from '../src/web/demo/yard.ts';
import { SETTINGS_FILE } from '../src/web/prop-settings.ts';
import { encodePng } from './png.ts';

// The demo yard's lights of red, green and blue, which --pixels counts.
export const FEATURE_LIGHTS = LIGHT_COUNT;

// The demo yard's street ends up under the front of the generator's house, so
// the whole demo yard is in view behind it.
const BACK = -STREET[2] - 60;

export interface FeatureProp {
  name: string;
  shape: Shape; // where it stands now, following by the coded names
  machine: boolean; // a channel a node: DMX, a picture, a text, a Channel Block
  pixelSize: number;
  transparency?: number;
  blackTransparency?: number;
}

const coded = (kind: string, k: number): string => `FS ${kind} ${String(k + 1).padStart(3, '0')}`;

const NAMES: ReadonlyMap<string, string> = new Map(
  PROPS.map((p) => p.name)
    .sort()
    .map((name, k) => [name, coded('Yard', k)]),
);
function nameOf(demo: string): string {
  const name = NAMES.get(demo);
  if (name === undefined) throw new Error(`the demo yard has no "${demo}"`);
  return name;
}

const movedBack = (z: string): string => num(Number(z) + BACK);

// The demo's props, in the order of their names here. A prop the demo wires to
// another by name (startChannel) is wired like the rest: the generator gives
// each its own place on a port.
export function featureProps(): FeatureProp[] {
  return PROPS.map((p): FeatureProp => {
    let placed = false;
    const attrs = p.shape.attrs.map(([k, v]): [string, string] => {
      if (k === 'WorldPosZ') {
        placed = true;
        return [k, movedBack(v)];
      }
      return k === 'MotionParent' ? [k, nameOf(v)] : [k, v];
    });
    if (!placed) throw new Error(`${p.name} has no WorldPosZ to move it by`);
    return {
      name: nameOf(p.name),
      shape: { ...p.shape, attrs },
      machine: p.shape.channels !== 3 * p.shape.nodes,
      pixelSize: p.pixelSize,
      ...(p.transparency === undefined ? {} : { transparency: p.transparency }),
      ...(p.blackTransparency === undefined ? {} : { blackTransparency: p.blackTransparency }),
    };
  }).sort((a, b) => (a.name < b.name ? -1 : 1));
}

// The demo's view objects as <view_object> elements, moved back with it, its
// controller now the one named.
export function featureViewObjects(controller: string): string[] {
  const root = parseXml(yardFiles(0).rgbeffects);
  const views = root.children.find((c) => c.name === 'view_objects')?.children ?? [];
  return views.map((v, k) => {
    const attrs = Object.entries(v.attrs).map(([key, value]): [string, string] => {
      if (key === 'WorldPosZ') return [key, movedBack(value)];
      if (key === 'Controller') return [key, controller];
      if (key === 'name') return [key, v.attrs.DisplayAs === 'Controller' ? `Controller: ${controller}` : coded('View', k)];
      return [key, value];
    });
    return `<view_object ${attrs.map(([key, value]) => `${key}="${xmlEsc(value)}"`).join(' ')}/>`;
  });
}

// The files the added props need beside the layout, by name: the pictures, the
// meshes, and the settings that make two lines of lights the flood lamps. ids:
// the xlId each model was written with, by name.
export function featureFiles(ids: ReadonlyMap<string, string>): Map<string, string | Uint8Array> {
  const out = new Map<string, string | Uint8Array>(yardFiles(0).meshes);
  for (const paint of PICTURES) {
    const p = paint();
    out.set(p.file, encodePng(p.width, p.height, 4, Uint8Array.from(p.rgba)));
  }
  const lamps = LAMPS.map((l) => {
    const name = nameOf(l.name);
    const id = ids.get(name);
    if (id === undefined) throw new Error(`${name} has no xlId`);
    return [id, { name, lamp: 'flood', beamDegrees: l.beamDegrees, watts: l.watts, aim: l.aim.map(([x, y, z]) => [x, y, z + BACK]) }];
  });
  out.set(SETTINGS_FILE, `${JSON.stringify({ version: 1, props: Object.fromEntries(lamps) }, null, 2)}\n`);
  return out;
}

// The pattern an added prop of `nodes` lights plays, turn after turn: one of
// the generator's that change some light of it on every frame. A pattern that
// needs many lights for that (a chase's even stretch may cover all of a short
// line) is kept from the small ones.
type MovingKind = 'plasma' | 'ripple' | 'chase' | 'twinkle';
export function movingKind(nodes: number, turn: number): MovingKind {
  const kinds: readonly MovingKind[] = nodes >= 50 ? ['plasma', 'chase', 'ripple', 'twinkle'] : ['plasma', 'ripple'];
  return kinds[turn % kinds.length];
}

// Writes frame f of machine k, an added prop of n channels from out[at] on.
// t: the frame's time in seconds. By what its channels are to it
// (src/core/show-writer.ts has them per type), and for a type not named here a
// level on every channel, so no type stands still.
export function machineFrame(displayAs: string, k: number, f: number, t: number, out: Uint8Array, at: number, n: number): void {
  // Two bytes, never both 0, which a servo reads as "stay where you are". The
  // last bit turns over on every frame, so a servo at the end of its swing
  // moves by a hair.
  const word = (o: number, v: number): void => {
    const x = (Math.max(2, Math.min(65535, Math.round(v))) & ~1) | (f & 1);
    out[at + o] = x >> 8;
    out[at + o + 1] = x & 255;
  };
  const swing = (o: number, from: number, to: number, speed: number): void => word(o, from + (to - from) * (0.5 + 0.5 * Math.sin(t * speed + k * 1.3 + o)));
  // A sawtooth, a step on every frame.
  const level = (o: number): void => {
    out[at + o] = 40 + ((f * 3 + k * 37 + o * 29) % 200);
  };
  const colour = (o: number): void => hueTo((t * 0.13 + k * 0.21) % 1, 1, out, at + o, 3);
  switch (displayAs) {
    case 'DmxMovingHead':
    case 'DmxMovingHeadAdv':
      swing(0, 20000, 45000, 0.9); // pan
      swing(2, 18000, 47000, 1.4); // tilt: up, a third of the way over either side
      level(4); // dimmer
      out[at + 5] = 255; // shutter open
      colour(6);
      return;
    case 'DmxFloodlight':
    case 'DmxFloodArea':
      colour(0);
      return;
    case 'DmxServo':
    case 'DmxServo3d':
      for (let o = 0; o + 1 < n; o += 2) swing(o, 2000, 63000, 2.1);
      return;
    case 'DmxSkull':
      // The ends of xLights' default servos: jaw, pan, tilt, nod, eyes up and
      // down, eyes across.
      [[500, 750], [400, 1100], [442, 836], [452, 745], [575, 1000], [499, 878]].forEach(([from, to], i) => swing(2 * i, from, to, 1.1 + 0.3 * i));
      out[at + 14] = 255;
      colour(15);
      return;
    default:
      for (let o = 0; o < n; o++) level(o);
  }
}
