// Generates a fake xLights show folder of a given size, for measuring how big
// a show the viewer can take. Nothing in it comes from a real show: the
// layout, controllers and sequence are made up from a seed, so the same
// arguments give the same files byte for byte.
//
//   node tools/fake-show.ts --pixels 100000 --seconds 60 --out <folder> [--seed 1] [--name "Fake Show"]
//
// <folder> must be new, empty, or a fake show this tool wrote earlier (its
// xlights_networks.xml carries computer="fake-show"); anything else is refused,
// so a real show folder is never overwritten. Rewriting a fake show replaces
// its sequences. Every model, group and controller name is coded ("FS <kind>
// <number>"), so no name here can match one from a real show.
//
// Writes, inside <folder>:
//   xlights_rgbeffects.xml      the layout: matrices, megatrees, minitrees,
//                               arches, canes (Custom models; the viewer has
//                               no builder for xLights' cane type), rooflines,
//                               windows, poles, Custom props, fences, RGBW
//                               lines and single-colour strings, around one
//                               to three buildings. No house mesh.
//   xlights_networks.xml        DDP and E1.31 pixel controllers with a mix of
//                               default brightness and gamma, and one DMX
//                               controller for the single-colour strings
//   Sequences/<name>.fseq       fseq 2.2, zstd blocks laid out as xLights'
//                               writer lays them (FSEQFile.cpp
//                               V2CompressedHandler::computeMaxBlocks), 25 ms
//                               frames, no song ('mf' is not written), no
//                               embedded XR/XN/XS layout: open the folder,
//                               not the .fseq alone
//   Sequences/<name>.xsq        the sequence's timing tracks: labelled
//                               sections and a 120 bpm beat track
//
// The node count is exact: the last props are sized to land on --pixels.
// Before writing the sequence the layout is loaded through the viewer's own
// loader (src/core/show.ts) and the run stops if any model is skipped, warns,
// or the node count is off. Every channel offset and light position the
// effects use comes from that load, so the effects land on the nodes the
// viewer draws.

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { buildShow, loadShowLayout } from '../src/core/show.ts';
import type { Layout } from '../src/core/layout.ts';
import { parseXml } from '../src/core/xml.ts';
import { parseTimingTracks, pickBeatTrack, pickSectionsTrack } from '../src/core/timing.ts';

export const STEP_MS = 25;
const SOURCE = 'xlights-web-viewer tools/fake-show.ts';
// The networks file's root carries this; a folder holding it is one of ours.
const MARKER = '<Networks computer="fake-show">';
const XLIGHTS_VERSION = '2026.10';
const BEAT_MS = 500; // 120 bpm, 20 frames at 25 ms

// ------------------------------------------------------------------ random

// mulberry32: small, fast and the same on every machine.
export function makeRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash32(x: number): number {
  let h = x >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d);
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b);
  return (h ^ (h >>> 16)) >>> 0;
}

function pick<T>(rng: () => number, items: readonly T[]): T {
  return items[Math.floor(rng() * items.length) % items.length];
}

function uuid(rng: () => number): string {
  const hex = (n: number): string => {
    let s = '';
    for (let i = 0; i < n; i++) s += Math.floor(rng() * 16).toString(16);
    return s;
  };
  return `${hex(8)}-${hex(4)}-4${hex(3)}-${'89ab'[Math.floor(rng() * 4)]}${hex(3)}-${hex(12)}`;
}

function num(v: number): string {
  return Number.isInteger(v) ? String(v) : v.toFixed(4).replace(/0+$/, '').replace(/\.$/, '');
}

function xmlEsc(s: string): string {
  return s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

// ------------------------------------------------------------------ props

export type Role =
  | 'matrix'
  | 'megatree'
  | 'minitree'
  | 'arch'
  | 'cane'
  | 'roof'
  | 'window'
  | 'pole'
  | 'custom'
  | 'perimeter'
  | 'rgbw'
  | 'mono'
  | 'filler';

interface Prop {
  name: string;
  role: Role;
  displayAs: string;
  stringType: string;
  attrs: [string, string][]; // geometry and type attributes
  nodes: number; // nodes the viewer builds for it
  channels: number; // channels it occupies
}

interface Yard {
  W: number; // frontage, x from -W/2 to W/2
  D: number; // depth, z from 0 (house front) to D (street)
  walkX: number; // the arch walkway's centre
  driveX: number; // the driveway's centre
  buildings: { name: string; x: number; w: number; wallH: number; roofH: number }[];
}

// Budget shares by category, at 10k (first) and 500k (second) nodes; sizes in
// between take the share at their place on a log scale. Matrices are built
// last and take whatever the others leave.
const SHARES: [Role, number, number][] = [
  ['roof', 0.1, 0.03],
  ['window', 0.03, 0.01],
  ['rgbw', 0.02, 0.02],
  ['perimeter', 0.05, 0.04],
  ['pole', 0.05, 0.04],
  ['cane', 0.05, 0.03],
  ['arch', 0.08, 0.05],
  ['custom', 0.1, 0.08],
  ['minitree', 0.09, 0.06],
  ['megatree', 0.18, 0.15],
];

class Composer {
  props: Prop[] = [];
  names = new Set<string>();
  rng: () => number;
  yard: Yard;
  target: number;
  used = 0;

  constructor(target: number, rng: () => number) {
    this.target = target;
    this.rng = rng;
    const W = Math.max(900, Math.round(1200 * Math.pow(target / 10000, 0.35)));
    const D = Math.round(W * 0.55);
    const houseW = Math.round(Math.min(1100, Math.max(700, W * 0.4)));
    const buildings = [{ name: 'House', x: 0, w: houseW, wallH: 280, roofH: 180 }];
    if (W > 1800) buildings.push({ name: 'Garage', x: houseW / 2 + 60 + 240, w: 480, wallH: 150, roofH: 90 });
    if (W > 3000) buildings.push({ name: 'Barn', x: -(houseW / 2 + 80 + 320), w: 640, wallH: 220, roofH: 160 });
    this.yard = { W, D, walkX: -Math.round(W * 0.2), driveX: Math.round(W * 0.3), buildings };
  }

  counts = new Map<string, number>();

  // The name passed to a shape is a one-word label; the model is named
  // "FS <label> <number>", numbered per label.
  codedName(label: string): string {
    const k = (this.counts.get(label) ?? 0) + 1;
    this.counts.set(label, k);
    const name = `FS ${label} ${String(k).padStart(3, '0')}`;
    if (this.names.has(name)) throw new Error(`duplicate model name ${name}`);
    this.names.add(name);
    return name;
  }

  add(p: Omit<Prop, 'name'> & { name: string }): void {
    p.name = this.codedName(p.name);
    this.props.push(p);
    this.used += p.nodes;
  }

  // ---------------------------------------------------------------- shapes

  singleLine(name: string, role: Role, nodes: number, from: number[], to: number[], stringType = 'RGB Nodes'): void {
    const ncc = stringType === 'RGBW Nodes' ? 4 : 3;
    this.add({
      name,
      role,
      displayAs: 'Single Line',
      stringType,
      attrs: [
        ['NumStrings', '1'],
        ['NodesPerString', String(nodes)],
        ['LightsPerNode', '1'],
        ['WorldPosX', num(from[0])],
        ['WorldPosY', num(from[1])],
        ['WorldPosZ', num(from[2])],
        ['X2', num(to[0] - from[0])],
        ['Y2', num(to[1] - from[1])],
        ['Z2', num(to[2] - from[2])],
      ],
      nodes,
      channels: nodes * ncc,
    });
  }

  // A string of single-colour lights: one node, one channel, many bulbs.
  monoLine(name: string, colour: string, lights: number, from: number[], to: number[]): void {
    this.add({
      name,
      role: 'mono',
      displayAs: 'Single Line',
      stringType: `Single Color ${colour}`,
      attrs: [
        ['NumStrings', '1'],
        ['NodesPerString', String(lights)],
        ['LightsPerNode', '1'],
        ['WorldPosX', num(from[0])],
        ['WorldPosY', num(from[1])],
        ['WorldPosZ', num(from[2])],
        ['X2', num(to[0] - from[0])],
        ['Y2', num(to[1] - from[1])],
        ['Z2', num(to[2] - from[2])],
      ],
      nodes: 1,
      channels: 1,
    });
  }

  polyLine(name: string, role: Role, nodes: number, points: number[][]): void {
    const o = points[0];
    const data = points.map((p) => [p[0] - o[0], p[1] - o[1], p[2] - o[2]].map((v) => v.toFixed(6)).join(',')).join(',');
    this.add({
      name,
      role,
      displayAs: 'Poly Line',
      stringType: 'RGB Nodes',
      attrs: [
        ['NodesPerString', String(nodes)],
        ['LightsPerNode', '1'],
        ['PolyStrings', '1'],
        ['NumPoints', String(points.length)],
        ['PointData', data],
        ['WorldPosX', num(o[0])],
        ['WorldPosY', num(o[1])],
        ['WorldPosZ', num(o[2])],
        ['ScaleX', '1'],
        ['ScaleY', '1'],
        ['ScaleZ', '1'],
        ['DropPattern', '1'],
      ],
      nodes,
      channels: nodes * 3,
    });
  }

  boxed(pos: number[], scale: number[]): [string, string][] {
    return [
      ['WorldPosX', num(pos[0])],
      ['WorldPosY', num(pos[1])],
      ['WorldPosZ', num(pos[2])],
      ['ScaleX', num(scale[0])],
      ['ScaleY', num(scale[1])],
      ['ScaleZ', num(scale[2])],
      ['RotateX', '0'],
      ['RotateY', '0'],
      ['RotateZ', '0'],
    ];
  }

  // A matrix of w x h nodes, strands zig-zagging two to a string.
  matrix(name: string, w: number, h: number, vertical: boolean, spacing: number, centre: number[]): void {
    const strands = vertical ? w : h;
    const perStrand = vertical ? h : w;
    this.add({
      name,
      role: 'matrix',
      displayAs: vertical ? 'Vert Matrix' : 'Horiz Matrix',
      stringType: 'RGB Nodes',
      attrs: [
        ['NumStrings', String(strands / 2)],
        ['NodesPerString', String(perStrand * 2)],
        ['StrandsPerString', '2'],
        ['AlternateNodes', 'false'],
        ['NoZig', 'false'],
        ['LowDefinition', '100'],
        ...this.boxed(centre, [spacing, spacing, 1]),
      ],
      nodes: w * h,
      channels: w * h * 3,
    });
  }

  tree(name: string, role: Role, strings: number, perString: number, height: number, base: number[]): void {
    // TreeModel::SetTreeCoord: the cone is 3 units per node tall, centred.
    const scale = height / (3 * perString);
    this.add({
      name,
      role,
      displayAs: 'Tree 360',
      stringType: 'RGB Nodes',
      attrs: [
        ['NumStrings', String(strings)],
        ['NodesPerString', String(perString)],
        ['StrandsPerString', '1'],
        ['StrandDir', 'Vertical'],
        ['TreeBottomTopRatio', '6'],
        ['TreeRotation', '3'],
        ['TreeSpiralRotations', '0'],
        ['TreePerspective', '0.2'],
        ...this.boxed([base[0], base[1] + height / 2, base[2]], [scale, scale, scale]),
      ],
      nodes: strings * perString,
      channels: strings * perString * 3,
    });
  }

  arches(name: string, count: number, perArch: number, from: number[], to: number[], height: number): void {
    this.add({
      name,
      role: 'arch',
      displayAs: 'Arches',
      stringType: 'RGB Nodes',
      attrs: [
        ['NumArches', String(count)],
        ['NodesPerArch', String(perArch)],
        ['LightsPerNode', '1'],
        ['Hollow', '70'],
        ['Arc', '180'],
        ['Gap', '0'],
        ['ZigZag', 'false'],
        ['WorldPosX', num(from[0])],
        ['WorldPosY', num(from[1])],
        ['WorldPosZ', num(from[2])],
        ['X2', num(to[0] - from[0])],
        ['Y2', num(to[1] - from[1])],
        ['Z2', num(to[2] - from[2])],
        ['Height', num(height)],
        ['Angle', '0'],
        ['Shear', '0'],
      ],
      nodes: count * perArch,
      channels: count * perArch * 3,
    });
  }

  windowFrame(name: string, top: number, side: number, centre: number[], w: number, h: number): void {
    this.add({
      name,
      role: 'window',
      displayAs: 'Window Frame',
      stringType: 'RGB Nodes',
      attrs: [
        ['TopNodes', String(top)],
        ['SideNodes', String(side)],
        ['BottomNodes', String(top)],
        ['Rotation', 'CW'],
        ...this.boxed(centre, [w / (top + 1), h / (side + 1), 1]),
      ],
      nodes: 2 * top + 2 * side,
      channels: (2 * top + 2 * side) * 3,
    });
  }

  // A Custom model from a path: the path is sampled into `nodes` grid cells
  // numbered in order, so a chase runs along the shape.
  custom(name: string, role: Role, grid: number, path: number[][], nodes: number, centre: number[], size: number): number {
    const cells = new Map<string, number>();
    const total = pathLength(path);
    let n = 0;
    for (let k = 0; k < nodes * 4 && n < nodes; k++) {
      const [px, py] = pointAt(path, total, (k + 0.5) / (nodes * 4));
      const col = Math.min(grid - 1, Math.max(0, Math.round(px * (grid - 1))));
      const row = Math.min(grid - 1, Math.max(0, Math.round((1 - py) * (grid - 1))));
      const key = `${row},${col}`;
      if (cells.has(key)) continue;
      // keep nodes spread: take a cell only when the walk has moved on far enough
      if (k < Math.floor((n * nodes * 4) / nodes)) continue;
      cells.set(key, ++n);
    }
    const rows: string[] = [];
    for (let r = 0; r < grid; r++) {
      const cols: string[] = [];
      for (let c = 0; c < grid; c++) {
        const v = cells.get(`${r},${c}`);
        cols.push(v === undefined ? '' : String(v));
      }
      rows.push(cols.join(','));
    }
    const s = size / grid;
    this.add({
      name,
      role,
      displayAs: 'Custom',
      stringType: 'RGB Nodes',
      attrs: [
        ['CustomWidth', String(grid)],
        ['CustomHeight', String(grid)],
        ['Depth', '1'],
        ['CustomStrings', '1'],
        ['CustomModel', rows.join(';')],
        ...this.boxed(centre, [s, s, 1]),
      ],
      nodes: n,
      channels: n * 3,
    });
    return n;
  }
}

function pathLength(p: number[][]): number {
  let t = 0;
  for (let i = 1; i < p.length; i++) t += Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]);
  return t;
}

function pointAt(p: number[][], total: number, f: number): number[] {
  let want = f * total;
  for (let i = 1; i < p.length; i++) {
    const seg = Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]);
    if (want <= seg || i === p.length - 1) {
      const k = seg > 0 ? Math.min(1, want / seg) : 0;
      return [p[i - 1][0] + (p[i][0] - p[i - 1][0]) * k, p[i - 1][1] + (p[i][1] - p[i - 1][1]) * k];
    }
    want -= seg;
  }
  return p[p.length - 1];
}

// Shapes in a unit square, y up.
function starPath(points: number): number[][] {
  const out: number[][] = [];
  for (let i = 0; i <= points * 2; i++) {
    const a = Math.PI / 2 + (i * Math.PI) / points;
    const r = i % 2 === 0 ? 0.5 : 0.2;
    out.push([0.5 + r * Math.cos(a), 0.5 + r * Math.sin(a)]);
  }
  return out;
}

function snowflakePath(): number[][] {
  const out: number[][] = [];
  for (let arm = 0; arm < 6; arm++) {
    const a = (arm * Math.PI) / 3 + Math.PI / 2;
    const tip = [0.5 + 0.48 * Math.cos(a), 0.5 + 0.48 * Math.sin(a)];
    const mid = [0.5 + 0.3 * Math.cos(a), 0.5 + 0.3 * Math.sin(a)];
    const b1 = [mid[0] + 0.14 * Math.cos(a + 0.8), mid[1] + 0.14 * Math.sin(a + 0.8)];
    const b2 = [mid[0] + 0.14 * Math.cos(a - 0.8), mid[1] + 0.14 * Math.sin(a - 0.8)];
    out.push([0.5, 0.5], mid, b1, mid, tip, mid, b2, mid, [0.5, 0.5]);
  }
  return out;
}

function ringPath(): number[][] {
  const out: number[][] = [];
  for (let i = 0; i <= 48; i++) {
    const a = (i / 48) * Math.PI * 2;
    out.push([0.5 + 0.45 * Math.cos(a), 0.5 + 0.45 * Math.sin(a)]);
  }
  return out;
}

function giftPath(): number[][] {
  return [
    [0.15, 0.05], [0.85, 0.05], [0.85, 0.65], [0.15, 0.65], [0.15, 0.05], [0.5, 0.05], [0.5, 0.65],
    [0.3, 0.9], [0.45, 0.68], [0.5, 0.65], [0.55, 0.68], [0.7, 0.9], [0.5, 0.65],
  ];
}

function canePath(): number[][] {
  // The stick up the right, then the hook over to the left and down a little.
  const out: number[][] = [[0.62, 0.0], [0.62, 0.72]];
  for (let i = 1; i <= 12; i++) {
    const a = (i / 12) * Math.PI;
    out.push([0.43 + 0.19 * Math.cos(a), 0.72 + 0.22 * Math.sin(a)]);
  }
  out.push([0.24, 0.6]);
  return out;
}

// ------------------------------------------------------------------ composition

function share(role: Role, target: number): number {
  const row = SHARES.find((r) => r[0] === role);
  if (!row) return 0;
  const s = Math.min(1, Math.max(0, Math.log10(target / 10000) / Math.log10(50)));
  return row[1] + (row[2] - row[1]) * s;
}

function compose(target: number, rng: () => number): Composer {
  const c = new Composer(target, rng);
  const y = c.yard;
  const budget = (role: Role): number => Math.floor(share(role, target) * target);

  // Rooflines: per building a gable Poly Line, an eave line and two corners,
  // at about 3 units a pixel, thinned when the budget is short.
  {
    let left = budget('roof');
    for (const b of y.buildings) {
      const half = b.w / 2;
      const gable = 2 * Math.hypot(half, b.roofH);
      const need = gable + b.w + 2 * b.wallH;
      const density = Math.min(1 / 3, left / need);
      if (density * need < 20) break;
      const g = Math.floor(gable * density);
      const e = Math.floor(b.w * density);
      const v = Math.floor(b.wallH * density);
      c.polyLine('Roof', 'roof', g, [
        [b.x - half, b.wallH, 0],
        [b.x, b.wallH + b.roofH, 0],
        [b.x + half, b.wallH, 0],
      ]);
      c.singleLine('Roof', 'roof', e, [b.x - half, b.wallH - 8, 2], [b.x + half, b.wallH - 8, 2]);
      if (v > 1) {
        c.singleLine('Roof', 'roof', v, [b.x - half, 0, 0], [b.x - half, b.wallH - 12, 0]);
        c.singleLine('Roof', 'roof', v, [b.x + half, 0, 0], [b.x + half, b.wallH - 12, 0]);
      }
      left -= g + e + 2 * v;
    }
  }

  // Windows on the house front: two floors.
  {
    let left = budget('window');
    const house = y.buildings[0];
    const per = 2 * 18 + 2 * 24;
    const across = Math.max(2, Math.floor(house.w / 160));
    for (let floor = 0; floor < 2; floor++) {
      for (let i = 0; i < across && left >= per; i++) {
        const x = house.x - house.w / 2 + ((i + 0.5) * house.w) / across;
        if (floor === 0 && Math.abs(x - house.x) < house.w / across / 2) continue; // the door
        c.windowFrame('Window', 18, 24, [x, 70 + floor * 130, 2], 60, 80);
        left -= per;
      }
    }
    const door = 2 * 14 + 2 * 30;
    if (left >= door) c.windowFrame('Door', 14, 30, [house.x, 50, 2], 50, 100);
  }

  // RGBW: uplight lines along each building's base, then RGBW fence posts.
  {
    let left = budget('rgbw');
    for (const b of y.buildings) {
      const n = Math.min(left, Math.floor(b.w / 4));
      if (n < 10) break;
      c.singleLine('RGBW', 'rgbw', n, [b.x - b.w / 2, 4, 30], [b.x + b.w / 2, 4, 30], 'RGBW Nodes');
      left -= n;
    }
    for (let i = 0; left >= 60; i++) {
      const x = -y.W / 2 + ((i * 97) % y.W);
      c.singleLine('RGBW', 'rgbw', 60, [x, 0, y.D + 60], [x, 120, y.D + 60], 'RGBW Nodes');
      left -= 60;
    }
  }

  // Single-colour mini-light strings on the bushes along the house, on a DMX
  // controller: one node and one channel each.
  {
    const count = Math.min(40, Math.max(4, Math.round(target / 2500)));
    const colours = ['Green', 'White', 'Red', 'Blue'];
    const house = y.buildings[0];
    for (let i = 0; i < count; i++) {
      const x = house.x - house.w / 2 + ((i + 0.5) * house.w) / count;
      const colour = colours[i % colours.length];
      c.monoLine('Mono', colour, 100, [x - 15, 25, 20], [x + 15, 25, 20]);
    }
  }

  // Fences round the yard at up to four heights.
  {
    let left = budget('perimeter');
    const runs: [number[], number[]][] = [
      [[-y.W / 2, 0, 0], [-y.W / 2, 0, y.D]],
      [[-y.W / 2, 0, y.D], [y.W / 2, 0, y.D]],
      [[y.W / 2, 0, y.D], [y.W / 2, 0, 0]],
    ];
    const per = runs.reduce((s, [a, b]) => s + Math.hypot(b[0] - a[0], b[2] - a[2]), 0);
    let rail = 0;
    while (left > 50 && rail < 4) {
      const h = 30 + rail * 25;
      const density = Math.min(1 / 3, left / per);
      for (const [a, b] of runs) {
        const len = Math.hypot(b[0] - a[0], b[2] - a[2]);
        const pieces = Math.max(1, Math.ceil(len / 400));
        for (let p = 0; p < pieces; p++) {
          const f0 = p / pieces;
          const f1 = (p + 1) / pieces;
          const n = Math.floor((len / pieces) * density);
          if (n < 2 || n > left) continue;
          const from = [a[0] + (b[0] - a[0]) * f0, h, a[2] + (b[2] - a[2]) * f0];
          const to = [a[0] + (b[0] - a[0]) * f1, h, a[2] + (b[2] - a[2]) * f1];
          c.singleLine('Fence', 'perimeter', n, from, to);
          left -= n;
        }
      }
      rail++;
    }
  }

  // Poles along the street, then down the sides.
  {
    let left = budget('pole');
    const per = 100;
    let i = 0;
    const slots: number[][] = [];
    for (let x = -y.W / 2 + 40; x < y.W / 2 - 20; x += 80) slots.push([x, y.D + 30]);
    for (let z = y.D - 40; z > 60; z -= 80) slots.push([-y.W / 2 - 30, z], [y.W / 2 + 30, z]);
    while (left >= per && i < slots.length) {
      const [x, z] = slots[i];
      c.singleLine('Pole', 'pole', per, [x, 0, z], [x, 180, z]);
      i++;
      left -= per;
    }
  }

  // Canes (Custom) lining the driveway, then the walkway.
  {
    let left = budget('cane');
    const path = canePath();
    const lines = [y.driveX - 70, y.driveX + 70, y.walkX - 120, y.walkX + 120];
    for (const x of lines) {
      for (let z = 0.15 * y.D; z < y.D - 10 && left >= 40; z += 45) {
        left -= c.custom('Cane', 'cane', 16, path, 40, [x, 24, z], 48);
      }
    }
  }

  // Arches: a tunnel over the walkway, then rows of arches along the street.
  {
    let left = budget('arch');
    let tunnel = Math.floor(left * 0.5);
    for (let z = 0.18 * y.D; z < 0.95 * y.D && tunnel >= 100; z += 45) {
      c.arches('Arch', 1, 100, [y.walkX - 90, 0, z], [y.walkX + 90, 0, z], 0.9);
      left -= 100;
      tunnel -= 100;
    }
    // Rows of six along the street, then further back, three lines deep at most.
    for (let line = 0; line < 3; line++) {
      const z = y.D - 20 - line * 70;
      for (let x = -y.W / 2 + 60; x < y.W / 2 - 400 && left >= 50; x += 420) {
        const count = Math.min(6, Math.floor(left / 50));
        if (count < 1) break;
        c.arches('Arches', count, 50, [x, 0, z], [x + count * 60, 0, z], 0.8);
        left -= count * 50;
      }
    }
  }

  // Custom props: a star for the main megatree, snowflakes under the eaves,
  // then snowflakes, stars, rings and gifts on stakes in the yard.
  const megaHeight = 300;
  {
    let left = budget('custom');
    if (left >= 120) left -= c.custom('Topper', 'custom', 40, starPath(5), 120, [0, megaHeight + 40, 0.48 * y.D], 60);
    const house = y.buildings[0];
    for (let i = 0; i < 6 && left >= 150; i++) {
      const x = house.x - house.w / 2 + ((i + 0.5) * house.w) / 6;
      left -= c.custom('Flake', 'custom', 40, snowflakePath(), 150, [x, house.wallH - 50, 10], 50);
    }
    const kinds: [string, () => number[][], number, number][] = [
      ['Flake', snowflakePath, 200, 70],
      ['Star', () => starPath(5), 150, 60],
      ['Ring', ringPath, 120, 50],
      ['Gift', giftPath, 130, 50],
    ];
    let k = 0;
    for (let z = 0.22 * y.D; z < 0.4 * y.D && left >= 120; z += 70) {
      for (let x = -y.W / 2 + 60; x < y.W / 2 - 60 && left >= 120; x += 90) {
        if (Math.abs(x - y.walkX) < 130 || Math.abs(x - y.driveX) < 120) continue;
        const [label, shape, nodes, size] = kinds[k % kinds.length];
        const n = Math.min(nodes, left);
        left -= c.custom(label, 'custom', 40, shape(), n, [x, size / 2 + 10, z], size);
        k++;
      }
    }
  }

  // Minitrees in rows in front of the street.
  {
    let left = budget('minitree');
    for (let z = 0.62 * y.D; z < 0.9 * y.D && left >= 200; z += 65) {
      for (let x = -y.W / 2 + 50; x < y.W / 2 - 40 && left >= 200; x += 60) {
        if (Math.abs(x - y.walkX) < 120 || Math.abs(x - y.driveX) < 110) continue;
        c.tree('Minitree', 'minitree', 8, 25, 60, [x, 0, z]);
        left -= 200;
      }
    }
  }

  // Megatrees: the biggest in the middle, the rest either side.
  {
    let left = budget('megatree');
    const sizes: [number, number][] = [
      [48, 200], [48, 150], [32, 150], [32, 100], [24, 100], [16, 100], [24, 75], [16, 50],
    ];
    // Slots: rows across the yard, each filled from the middle outwards,
    // clear of the walkway and the driveway.
    const slots: number[][] = [];
    [0.48, 0.56, 0.44, 0.52].forEach((zf, r) => {
      const xs: number[] = [];
      for (let x = r % 2 === 0 ? 0 : 100; x < y.W / 2 - 100; x += 200) xs.push(x, -x);
      for (const x of xs) {
        if (r > 0 || x !== 0) {
          if (Math.abs(x - y.walkX) < 130 || Math.abs(x - y.driveX) < 120) continue;
        }
        if (!slots.some((s) => s[0] === x && s[1] === zf * y.D)) slots.push([x, zf * y.D]);
      }
    });
    let k = 0;
    for (const [x, z] of slots) {
      const fit = sizes.filter(([s, n]) => s * n <= left);
      if (fit.length === 0) break;
      const [s, n] = k === 0 ? fit[0] : pick(rng, fit.slice(0, 3));
      const height = k === 0 ? megaHeight : Math.round(n * 2.2);
      c.tree('Megatree', 'megatree', s, n, height, [x, 0, z]);
      left -= s * n;
      k++;
    }
  }

  // Matrices take what is left: wings either side of the house, stacked in tiers.
  {
    const reserve = 0;
    let left = target - c.used - reserve;
    const types: [number, number, boolean][] = [
      [160, 80, false], [100, 50, false], [50, 100, true], [80, 60, true], [60, 40, false], [40, 25, true], [32, 20, false],
    ];
    const spacing = 2;
    const house = y.buildings[0];
    const z = 0.1 * y.D;
    const tierX = [house.w / 2 + 60, house.w / 2 + 60]; // next free x, right and left
    let tierY = [10, 10];
    let tierTop = [0, 0];
    let k = 0;
    while (true) {
      const fit = types.filter(([w, h]) => w * h <= left);
      if (fit.length === 0) break;
      const [w, h, vertical] = pick(rng, fit.slice(0, 3));
      const side = k % 2;
      const width = w * spacing;
      const height = h * spacing;
      if (tierX[side] + width > y.W / 2 + 200) {
        tierY[side] = tierTop[side] + 30;
        tierX[side] = house.w / 2 + 60;
      }
      const cx = (side === 0 ? 1 : -1) * (tierX[side] + width / 2);
      c.matrix('Matrix', w, h, vertical, spacing, [cx, tierY[side] + height / 2, z]);
      k++;
      tierX[side] += width + 40;
      tierTop[side] = Math.max(tierTop[side], tierY[side] + height);
      left -= w * h;
    }
  }

  // Whatever is left: lines along the driveway, at most 1000 nodes each.
  {
    let left = target - c.used;
    let k = 0;
    while (left > 0) {
      const n = Math.min(1000, left);
      const z0 = 0.1 * y.D + (k % 6) * 0.15 * y.D;
      const x = y.driveX + (k % 2 === 0 ? -100 : 100) + Math.floor(k / 12) * 12;
      k++;
      if (n === 1) {
        // A one-node line is a pixel; give it a two-point run anyway.
        c.singleLine('Edge', 'filler', 1, [x, 2, z0], [x, 2, z0 + 10]);
      } else {
        c.polyLine('Edge', 'filler', n, [
          [x, 2, z0],
          [x + 5, 2, z0 + 0.07 * y.D],
          [x, 2, z0 + 0.14 * y.D],
        ]);
      }
      left -= n;
    }
  }
  return c;
}

// ------------------------------------------------------------------ controllers

interface Controller {
  name: string;
  vendor: string;
  model: string;
  protocol: 'DDP' | 'E131';
  ip: string;
  ports: number;
  brightness: number;
  gamma: number;
  channels: number;
  firstUniverse: number;
  props: { prop: Prop; port: number; start: number; chained: boolean; brightness?: number; gamma?: number }[];
}

const PIXEL_CONTROLLERS: { vendor: string; model: string; ports: number; protocol: 'DDP' | 'E131' }[] = [
  { vendor: 'Falcon', model: 'F48V5', ports: 48, protocol: 'DDP' },
  { vendor: 'HinksPix', model: 'PRO V3', ports: 48, protocol: 'E131' },
  { vendor: 'Falcon', model: 'F16V5', ports: 16, protocol: 'DDP' },
  { vendor: 'Advatek', model: 'PixLite 16 MkII', ports: 16, protocol: 'E131' },
  { vendor: 'Kulp', model: 'K32D-B', ports: 32, protocol: 'DDP' },
];

const DEFAULTS: [number, number][] = [
  [30, 2.0],
  [50, 2.2],
  [100, 1.0],
  [40, 2.0],
  [75, 1.8],
];

const PORT_PIXELS = 1000;
// RFC 5737 TEST-NET-2: documentation addresses no real controller has.
const TEST_NET = '198.51.100.';

function wire(props: Prop[], rng: () => number): { controllers: Controller[]; mono: Controller } {
  const controllers: Controller[] = [];
  let universe = 1;
  let ipLast = 50;
  const newController = (): Controller => {
    const kind = PIXEL_CONTROLLERS[controllers.length % PIXEL_CONTROLLERS.length];
    const [b, g] = DEFAULTS[controllers.length % DEFAULTS.length];
    const c: Controller = {
      name: `FS Controller ${String(controllers.length + 1).padStart(2, '0')}`,
      vendor: kind.vendor,
      model: kind.model,
      protocol: kind.protocol,
      ip: `${TEST_NET}${ipLast++}`,
      ports: kind.ports,
      brightness: b,
      gamma: g,
      channels: 0,
      firstUniverse: 0,
      props: [],
    };
    controllers.push(c);
    return c;
  };
  const pixel = props.filter((p) => p.role !== 'mono');
  let cur = newController();
  let port = 1;
  let portUsed = 0;
  let prevOnPort: Prop | undefined;
  for (const p of pixel) {
    // A prop bigger than a port takes as many whole ports as it needs.
    const portsNeeded = Math.ceil(p.nodes / PORT_PIXELS);
    if (portsNeeded > 1 || portUsed + p.nodes > PORT_PIXELS) {
      if (portUsed > 0) port++;
      portUsed = 0;
      prevOnPort = undefined;
    }
    if (port + portsNeeded - 1 > cur.ports) {
      cur = newController();
      port = 1;
      portUsed = 0;
      prevOnPort = undefined;
    }
    const entry: Controller['props'][number] = { prop: p, port, start: cur.channels + 1, chained: prevOnPort !== undefined };
    // About one prop in seven sets its own brightness and gamma on its port.
    if (rng() < 0.15) {
      entry.brightness = pick(rng, [25, 35, 60, 80]);
      entry.gamma = pick(rng, [1.0, 2.2, 2.8]);
    }
    cur.props.push(entry);
    cur.channels += p.channels;
    if (portsNeeded > 1) {
      port += portsNeeded;
      portUsed = 0;
      prevOnPort = undefined;
    } else {
      portUsed += p.nodes;
      prevOnPort = p;
    }
  }
  for (const c of controllers) {
    if (c.protocol === 'E131') {
      c.firstUniverse = universe;
      universe += Math.max(1, Math.ceil(c.channels / 510));
    }
  }
  const mono: Controller = {
    name: `FS Controller ${String(controllers.length + 1).padStart(2, '0')}`,
    vendor: '',
    model: '',
    protocol: 'E131',
    ip: `${TEST_NET}${ipLast++}`,
    ports: 1,
    brightness: 100,
    gamma: 1,
    channels: 0,
    firstUniverse: universe,
    props: [],
  };
  for (const p of props.filter((q) => q.role === 'mono')) {
    mono.props.push({ prop: p, port: 1, start: mono.channels + 1, chained: mono.props.length > 0 });
    mono.channels += p.channels;
  }
  return { controllers, mono };
}

function networksXml(controllers: Controller[], mono: Controller): string {
  const lines: string[] = ['<?xml version="1.0" encoding="UTF-8"?>', '<Networks computer="fake-show">'];
  let id = 1;
  const all = mono.props.length > 0 ? [...controllers, mono] : controllers;
  for (const c of all) {
    const isMono = c === mono;
    const attrs = [
      `Id="${id++}"`,
      `Name="${xmlEsc(c.name)}"`,
      'Description=""',
      'Type="Ethernet"',
      `Vendor="${xmlEsc(c.vendor)}"`,
      `Model="${xmlEsc(c.model)}"`,
      'Variant=""',
      `Protocol="${c.protocol}"`,
      `IP="${c.ip}"`,
      'ActiveState="Active"',
      'AutoLayout="1"',
      'AutoSize="1"',
      `FullxLightsControl="${isMono ? 0 : 1}"`,
      'SuppressDuplicates="0"',
      'Monitor="1"',
    ];
    if (!isMono) attrs.push(`DefaultBrightnessUnderFullControl="${c.brightness}"`, `DefaultGammaUnderFullControl="${num(c.gamma)}"`);
    lines.push(`\t<Controller ${attrs.join(' ')}>`);
    if (c.protocol === 'DDP') {
      lines.push(`\t\t<network NetworkType="DDP" ComPort="${c.ip}" BaudRate="1" MaxChannels="${c.channels}" KeepChannelNumbers="1" ChannelsPerPacket="1440"/>`);
    } else {
      const n = Math.max(1, Math.ceil(c.channels / 510));
      for (let u = 0; u < n; u++) {
        const ch = isMono ? 512 : 510;
        lines.push(`\t\t<network NetworkType="E131" ComPort="${c.ip}" BaudRate="${c.firstUniverse + u}" MaxChannels="${ch}" Priority="100"/>`);
      }
    }
    lines.push('\t</Controller>');
  }
  lines.push('</Networks>', '');
  return lines.join('\n');
}

function rgbeffectsXml(props: Prop[], controllers: Controller[], mono: Controller, rng: () => number): string {
  const wiring = new Map<Prop, { c: Controller; e: Controller['props'][number]; prev?: Prop }>();
  for (const c of [...controllers, mono]) {
    let prev: Prop | undefined;
    let prevPort = -1;
    for (const e of c.props) {
      wiring.set(e.prop, { c, e, prev: e.chained && prevPort === e.port ? prev : undefined });
      prev = e.prop;
      prevPort = e.port;
    }
  }
  const out: string[] = ['<?xml version="1.0" encoding="UTF-8"?>', '<xrgb>', '  <models type="rgb_effects">'];
  for (const p of props) {
    const w = wiring.get(p);
    if (!w) throw new Error(`prop ${p.name} is on no controller`);
    const start = w.prev ? `&gt;${xmlEsc(w.prev.name)}:1` : `!${xmlEsc(w.c.name)}:${w.e.start}`;
    const attrs: [string, string][] = [
      ['DisplayAs', p.displayAs],
      ['StringType', p.stringType],
      ['StartSide', 'B'],
      ['Dir', 'L'],
      ['Antialias', '1'],
      ['PixelSize', p.role === 'matrix' ? '3' : '2'],
      ['Transparency', '0'],
      ['BlackTransparency', '0'],
      ['LayoutGroup', 'Default'],
      ['Active', '1'],
      ['SourceVersion', XLIGHTS_VERSION],
      ['xlId', uuid(rng)],
      ['name', p.name],
      ['StartChannel', ''],
      ['Controller', w.c.name],
      ...p.attrs,
    ];
    const attrText = attrs
      .map(([k, v]) => (k === 'StartChannel' ? `StartChannel="${start}"` : `${k}="${xmlEsc(v)}"`))
      .join(' ');
    const cc =
      p.role === 'mono'
        ? `<ControllerConnection Port="1" Protocol="DMX"/>`
        : `<ControllerConnection Port="${w.e.port}" Protocol="ws2811"${w.e.brightness !== undefined ? ` Brightness="${w.e.brightness}" gamma="${num(w.e.gamma ?? 1)}"` : ''}/>`;
    out.push(`    <model ${attrText}>`, `      ${cc}`, '    </model>');
  }
  out.push('  </models>', '  <view_objects/>', '  <effects version="0007"/>', '  <palettes/>', '  <modelGroups>');
  const byRole = new Map<Role, string[]>();
  for (const p of props) {
    const list = byRole.get(p.role) ?? [];
    list.push(p.name);
    byRole.set(p.role, list);
  }
  for (const [role, names] of byRole) {
    out.push(`    <modelGroup name="FS Group ${role}" models="${names.map(xmlEsc).join(',')}" layout="minimalGrid" GridSize="400" LayoutGroup="Default" selected="0"/>`);
  }
  out.push('  </modelGroups>', '  <layoutGroups/>', '  <perspectives/>', '  <settings>');
  out.push('    <LayoutMode3D value="1"/>', `    <xlightsVersion value="${XLIGHTS_VERSION}"/>`, '    <previewWidth value="1280"/>', '    <previewHeight value="720"/>');
  out.push('  </settings>', '  <colors/>', '  <Viewpoints/>', '</xrgb>', '');
  return out.join('\n');
}

// ------------------------------------------------------------------ sequence plan

interface Section {
  label: string;
  mood: Mood;
  start: number; // frame
  end: number; // frame, exclusive
}

type Mood = 'intro' | 'verse' | 'chorus' | 'hits' | 'dark' | 'wipe' | 'twinkle' | 'finale' | 'outro';

const SCRIPT: [string, Mood, number][] = [
  ['Intro', 'intro', 4],
  ['Verse 1', 'verse', 12],
  ['Chorus 1', 'chorus', 20],
  ['Hits', 'hits', 23],
  ['Breakdown', 'dark', 28],
  ['Verse 2', 'wipe', 36],
  ['Chorus 2', 'chorus', 45],
  ['Bridge', 'twinkle', 51],
  ['Finale', 'finale', 57],
  ['Outro', 'outro', 60],
];

function sections(frames: number): Section[] {
  const out: Section[] = [];
  let start = 0;
  for (const [label, mood, end60] of SCRIPT) {
    const end = Math.round((end60 / 60) * frames);
    if (end > start) out.push({ label, mood, start, end });
    start = Math.max(start, end);
  }
  out[out.length - 1].end = frames;
  return out;
}

type Kind = 'off' | 'wash' | 'fade' | 'pulse' | 'chase' | 'bars' | 'twinkle' | 'sparkle' | 'white' | 'plasma' | 'spiral' | 'wipe' | 'ripple' | 'flash';

interface Spec {
  kind: Kind;
  c1: number[];
  c2: number[];
  c3: number[];
  speed: number;
  density: number;
  reps: number;
  up: boolean; // fade direction
  level: number; // plasma and ripple brightness, 0..1
}

const RED = [255, 0, 0];
const GREEN = [0, 255, 0];
const WHITE = [255, 255, 255];
const WARM = [255, 170, 70];
const BLUE = [0, 70, 255];
const GOLD = [255, 150, 0];
const PURPLE = [150, 0, 255];
const CYAN = [0, 210, 255];
const PINK = [255, 30, 140];
const PALETTES = [
  [RED, GREEN, WHITE],
  [BLUE, WHITE, CYAN],
  [RED, WHITE, GOLD],
  [PURPLE, PINK, BLUE],
  [GREEN, GOLD, RED],
  [WARM, RED, GREEN],
];

// Matrices carry per-pixel content in every section, as a real matrix playing
// video or pictures does; without it whole stretches of the show compress to
// almost nothing and the measured cost depends on which stretch is played.
function chooseSpec(mood: Mood, role: Role, rank: number, rng: () => number): Spec {
  const pal = pick(rng, PALETTES);
  const s: Spec = { kind: 'off', c1: pal[0], c2: pal[1], c3: pal[2], speed: 0.5 + rng(), density: 0.03, reps: 1, up: true, level: 1 };
  const linear = role === 'roof' || role === 'perimeter' || role === 'filler' || role === 'pole' || role === 'arch';
  if (role === 'matrix') {
    switch (mood) {
      case 'intro':
        s.kind = 'ripple';
        s.level = 0.6;
        return s;
      case 'verse':
      case 'wipe':
        s.kind = 'ripple';
        return s;
      case 'hits':
        s.kind = 'flash';
        return s;
      case 'dark':
        s.kind = 'plasma';
        s.level = 0.3;
        s.speed *= 0.5;
        return s;
      case 'twinkle':
        s.kind = 'sparkle';
        s.density = 0.12;
        return s;
      case 'outro':
        s.kind = 'plasma';
        s.level = 0.5;
        return s;
      default:
        break; // chorus and finale: plasma, below
    }
  }
  switch (mood) {
    case 'intro':
      s.kind = role === 'minitree' ? 'twinkle' : 'fade';
      s.c1 = role === 'roof' || role === 'window' || role === 'rgbw' ? WARM : pal[0];
      s.up = true;
      break;
    case 'verse':
      if (role === 'matrix') s.kind = 'bars';
      else if (role === 'megatree') s.kind = 'spiral';
      else if (role === 'minitree') s.kind = 'twinkle';
      else if (role === 'cane' || role === 'mono') s.kind = 'pulse';
      else if (linear) s.kind = 'chase';
      else s.kind = 'wash';
      s.reps = role === 'megatree' ? 4 : 3;
      if (role === 'rgbw') s.c1 = WARM;
      break;
    case 'chorus':
      if (role === 'matrix') s.kind = 'plasma';
      else if (role === 'megatree') {
        s.kind = 'spiral';
        s.speed = 1.5 + rng();
      } else if (role === 'minitree' || role === 'custom') s.kind = rank % 2 === 0 ? 'pulse' : 'sparkle';
      else if (role === 'arch' || role === 'pole') s.kind = 'bars';
      else if (role === 'mono') s.kind = 'pulse';
      else s.kind = 'chase';
      s.speed *= 2;
      s.density = 0.08;
      break;
    case 'hits':
      s.kind = 'white';
      break;
    case 'dark':
      s.kind = role === 'minitree' || role === 'pole' || role === 'custom' ? 'sparkle' : 'off';
      s.density = 0.015;
      s.c1 = WHITE;
      break;
    case 'wipe':
      s.kind = role === 'matrix' ? 'bars' : role === 'mono' ? 'wash' : 'wipe';
      break;
    case 'twinkle':
      s.kind = 'twinkle';
      s.density = 0.05;
      break;
    case 'finale':
      if (role === 'matrix') s.kind = 'plasma';
      else if (role === 'megatree') s.kind = 'spiral';
      else s.kind = rank % 3 === 0 ? 'white' : 'pulse';
      s.speed = 2.5;
      break;
    case 'outro':
      s.kind = 'fade';
      s.up = false;
      s.c1 = WARM;
      break;
  }
  return s;
}

// ------------------------------------------------------------------ the plan

export interface FakeShowOptions {
  pixels: number;
  seconds: number;
  seed?: number;
  name?: string;
}

interface ModelRun {
  name: string;
  role: Role;
  first: number; // index into the node arrays
  end: number;
  rank: number; // index among models of the same role
}

export interface FakeShowPlan {
  name: string; // the sequence's title (file name without extension)
  rgbeffects: string;
  networks: string;
  xsq: string;
  channelCount: number; // channels stored per frame (all controllers, rounded up to 4)
  frameCount: number;
  stepMs: number;
  nodeCount: number;
  models: number;
  controllers: number;
  uniqueId: bigint;
  layout: Layout;
  // Writes frame f into out (channelCount bytes); every byte is written.
  render(f: number, out: Uint8Array): void;
}

function roundTo4(n: number): number {
  return n % 4 === 0 ? n : n + 4 - (n % 4);
}

export function planShow(opts: FakeShowOptions): FakeShowPlan {
  const seed = opts.seed ?? 1;
  if (!(Number.isInteger(opts.pixels) && opts.pixels >= 100)) throw new Error(`--pixels must be a whole number of at least 100, not ${opts.pixels}`);
  if (!(opts.seconds > 0)) throw new Error(`--seconds must be above 0, not ${opts.seconds}`);
  if (!(Number.isSafeInteger(seed) && seed >= 0)) throw new Error(`--seed must be a whole number of 0 or more, not ${opts.seed}`);
  if (opts.name !== undefined && !/^[A-Za-z0-9 _.()-]+$/.test(opts.name)) throw new Error(`--name may hold letters, digits, spaces and _ . ( ) - only, not ${JSON.stringify(opts.name)}`);
  if (opts.name !== undefined && (opts.name.trim() === '' || opts.name.includes('..') || opts.name.startsWith('.'))) throw new Error(`--name ${JSON.stringify(opts.name)} is not a file name`);
  const rng = makeRng(hash32(seed * 7919 + opts.pixels));
  const composer = compose(opts.pixels, rng);
  const props = composer.props;
  const { controllers, mono } = wire(props, rng);
  const networks = networksXml(controllers, mono);
  const rgbeffects = rgbeffectsXml(props, controllers, mono, rng);
  let totalChannels = 0;
  for (const c of controllers) totalChannels += c.protocol === 'DDP' ? c.channels : Math.max(1, Math.ceil(c.channels / 510)) * 510;
  if (mono.props.length > 0) totalChannels += Math.max(1, Math.ceil(mono.channels / 510)) * 512;
  const channelCount = roundTo4(totalChannels);

  // The viewer's own load is the check: nothing skipped, no warnings, every
  // channel stored, the node count exact.
  const layout = loadShowLayout(rgbeffects, networks);
  if (layout.skipped.length > 0) throw new Error(`the viewer skips ${layout.skipped.length} model(s): ${layout.skipped.map((s) => `${s.name}: ${s.reason}`).join('; ')}`);
  const show = buildShow(layout, { storedOffset: (abs) => (abs < channelCount ? abs : -1) });
  if (show.warnings.length > 0) throw new Error(`the viewer warns: ${show.warnings.slice(0, 5).join('; ')}`);
  if (show.notStored.length > 0 || show.partlyStored.length > 0) throw new Error('some model channels fall outside the sequence');
  if (show.nodeCount !== opts.pixels) throw new Error(`the layout has ${show.nodeCount} nodes, not ${opts.pixels}`);

  const frameCount = Math.max(1, Math.round((opts.seconds * 1000) / STEP_MS));
  const secs = sections(frameCount);
  const label = opts.pixels % 1000 === 0 ? `${opts.pixels / 1000}k` : String(opts.pixels);
  const name = opts.name ?? `Fake Show ${label}`;

  // Per node: the absolute channel, channels, and the coordinates effects use.
  const n = show.nodeCount;
  const chan = new Int32Array(n);
  const ncc = new Uint8Array(n);
  const fu = new Float32Array(n); // across the model, 0..1
  const fv = new Float32Array(n); // up the model, 0..1
  const ft = new Float32Array(n); // along the string, 0..1
  const fa = new Float32Array(n); // round a tree (else across), 0..1
  const gx = new Float32Array(n); // across the whole yard, 0..1
  const fh = new Float32Array(n); // a per-node random number, 0..1
  const fp = new Float32Array(n); // a second one, for twinkle periods
  const roleOf = new Map(props.map((p) => [p.name, p.role]));
  const runs: ModelRun[] = [];
  const ranks = new Map<Role, number>();
  let showMinX = Infinity;
  let showMaxX = -Infinity;
  for (const m of layout.models) {
    for (const node of m.built.nodes) for (const c of node.coords) {
      showMinX = Math.min(showMinX, c[0]);
      showMaxX = Math.max(showMaxX, c[0]);
    }
  }
  let i = 0;
  for (const m of layout.models) {
    if (!m.active) continue;
    const role = roleOf.get(m.name);
    if (role === undefined) throw new Error(`model ${m.name} is not one the generator made`);
    const nodes = m.built.nodes;
    const first = i;
    const cx: number[] = [];
    const cy: number[] = [];
    const cz: number[] = [];
    for (const node of nodes) {
      let x = 0;
      let y = 0;
      let z = 0;
      for (const c of node.coords) {
        x += c[0];
        y += c[1];
        z += c[2];
      }
      const k = node.coords.length || 1;
      cx.push(x / k);
      cy.push(y / k);
      cz.push(z / k);
    }
    const minX = Math.min(...cx);
    const maxX = Math.max(...cx);
    const minY = Math.min(...cy);
    const maxY = Math.max(...cy);
    const midX = (minX + maxX) / 2;
    const midZ = (Math.min(...cz) + Math.max(...cz)) / 2;
    const round = role === 'megatree' || role === 'minitree';
    for (let k = 0; k < nodes.length; k++, i++) {
      chan[i] = m.startChannel + nodes[k].offset;
      ncc[i] = m.channelsPerNode;
      fu[i] = maxX > minX ? (cx[k] - minX) / (maxX - minX) : 0.5;
      fv[i] = maxY > minY ? (cy[k] - minY) / (maxY - minY) : 0.5;
      ft[i] = nodes.length > 1 ? k / (nodes.length - 1) : 0;
      fa[i] = round ? Math.atan2(cz[k] - midZ, cx[k] - midX) / (2 * Math.PI) + 0.5 : fu[i];
      gx[i] = showMaxX > showMinX ? (cx[k] - showMinX) / (showMaxX - showMinX) : 0.5;
      fh[i] = hash32(i * 2654435761 + seed) / 4294967296;
      fp[i] = hash32(i * 40503 + seed * 31 + 7) / 4294967296;
    }
    const rank = ranks.get(role) ?? 0;
    ranks.set(role, rank + 1);
    runs.push({ name: m.name, role, first, end: i, rank });
  }

  // The effect each model plays in each section, decided once.
  const specs: Spec[][] = secs.map((s) => runs.map((r) => chooseSpec(s.mood, r.role, r.rank, rng)));

  const xsq = xsqText(name, frameCount, secs, layout.models.map((m) => m.name));
  // The sections track has to be the one the timeline picks.
  const tracks = parseTimingTracks(parseXml(xsq));
  const durationMs = frameCount * STEP_MS;
  const sectionsTrack = pickSectionsTrack(tracks, durationMs);
  if (sectionsTrack?.name !== 'Song Sections') throw new Error('the .xsq sections track is not the one the viewer picks');
  if (frameCount * STEP_MS >= 60000 && pickBeatTrack(tracks, durationMs, sectionsTrack)?.name !== 'Beats') throw new Error('the .xsq beat track is not the one the viewer picks');

  const sparkleSeed = hash32(seed * 1013 + 17);
  const render = (f: number, out: Uint8Array): void => {
    out.fill(0, 0, channelCount);
    const sec = secs.find((s) => f >= s.start && f < s.end) ?? secs[secs.length - 1];
    const si = secs.indexOf(sec);
    const t = (f * STEP_MS) / 1000;
    const local = (f - sec.start) / Math.max(1, sec.end - sec.start); // 0..1 through the section
    const beatPhase = ((f * STEP_MS) % BEAT_MS) / BEAT_MS;
    const beat = Math.floor((f * STEP_MS) / BEAT_MS);
    const rand = makeRng(hash32(sparkleSeed + f * 2246822519));
    for (let r = 0; r < runs.length; r++) {
      const run = runs[r];
      const s = specs[si][r];
      renderRun(s, run, t, local, beatPhase, beat, rand, out);
    }
  };

  const renderRun = (s: Spec, run: ModelRun, t: number, local: number, beatPhase: number, beat: number, rand: () => number, out: Uint8Array): void => {
    const { first, end } = run;
    const [r1, g1, b1] = s.c1;
    const [r2, g2, b2] = s.c2;
    const [r3, g3, b3] = s.c3;
    switch (s.kind) {
      case 'off':
        return;
      case 'wash': {
        const k = 0.5 + 0.5 * Math.sin(t * s.speed * 2 + run.rank);
        const r = r1 + (r2 - r1) * k;
        const g = g1 + (g2 - g1) * k;
        const b = b1 + (b2 - b1) * k;
        for (let i = first; i < end; i++) put(out, chan[i], ncc[i], r, g, b);
        return;
      }
      case 'fade': {
        const lvl = s.up ? local : 1 - local;
        for (let i = first; i < end; i++) put(out, chan[i], ncc[i], r1 * lvl, g1 * lvl, b1 * lvl);
        return;
      }
      case 'pulse': {
        const lvl = Math.exp(-beatPhase * 4);
        const alt = (beat + run.rank) % 2 === 0;
        const r = alt ? r1 : r2;
        const g = alt ? g1 : g2;
        const b = alt ? b1 : b2;
        for (let i = first; i < end; i++) put(out, chan[i], ncc[i], r * lvl, g * lvl, b * lvl);
        return;
      }
      case 'white': {
        const lvl = Math.exp(-beatPhase * 5);
        const v = 255 * lvl;
        for (let i = first; i < end; i++) put(out, chan[i], ncc[i], v, v, v);
        return;
      }
      case 'chase': {
        const width = 0.25;
        const offset = t * s.speed * 0.5 + run.rank * 0.13;
        for (let i = first; i < end; i++) {
          let p = (ft[i] * s.reps - offset) % 1;
          if (p < 0) p += 1;
          const lvl = p < width ? 1 - p / width : 0.08;
          const seg = Math.floor(ft[i] * s.reps * 2) % 2 === 0;
          put(out, chan[i], ncc[i], (seg ? r1 : r2) * lvl, (seg ? g1 : g2) * lvl, (seg ? b1 : b2) * lvl);
        }
        return;
      }
      case 'bars': {
        const move = t * s.speed * 0.4;
        for (let i = first; i < end; i++) {
          let p = (fv[i] * 3 - move) % 3;
          if (p < 0) p += 3;
          const band = Math.floor(p);
          const edge = p - band;
          const lvl = edge < 0.85 ? 1 : (1 - edge) / 0.15;
          if (band === 0) put(out, chan[i], ncc[i], r1 * lvl, g1 * lvl, b1 * lvl);
          else if (band === 1) put(out, chan[i], ncc[i], r2 * lvl, g2 * lvl, b2 * lvl);
          else put(out, chan[i], ncc[i], r3 * lvl, g3 * lvl, b3 * lvl);
        }
        return;
      }
      case 'twinkle': {
        for (let i = first; i < end; i++) {
          const ph = Math.sin(2 * Math.PI * (t / (0.6 + 1.6 * fp[i]) + fh[i]));
          let lvl = 0.15 + 0.85 * Math.max(0, ph) * Math.max(0, ph) * Math.max(0, ph);
          const flash = rand() < s.density;
          if (flash) lvl = 1;
          const which = fh[i] < 0.34 ? 0 : fh[i] < 0.67 ? 1 : 2;
          if (flash) put(out, chan[i], ncc[i], 255, 255, 255);
          else if (which === 0) put(out, chan[i], ncc[i], r1 * lvl, g1 * lvl, b1 * lvl);
          else if (which === 1) put(out, chan[i], ncc[i], r2 * lvl, g2 * lvl, b2 * lvl);
          else put(out, chan[i], ncc[i], r3 * lvl, g3 * lvl, b3 * lvl);
        }
        return;
      }
      case 'sparkle': {
        for (let i = first; i < end; i++) {
          if (rand() < s.density) {
            const v = 120 + rand() * 135;
            const k = v / 255;
            put(out, chan[i], ncc[i], r1 * k, g1 * k, b1 * k);
          }
        }
        return;
      }
      case 'plasma': {
        // Each model starts at its own phase, so matrices of one size never
        // show the same picture (zstd would match them across the frame).
        const tt = t * s.speed + run.rank * 1.7;
        for (let i = first; i < end; i++) {
          const u = fu[i] * 6;
          const v = fv[i] * 6;
          const val = Math.sin(u + tt) + Math.sin(v * 1.3 - tt * 0.8) + Math.sin((u + v) * 0.7 + tt * 0.6) + Math.sin(Math.sqrt((u - 3) * (u - 3) + (v - 3) * (v - 3)) * 1.5 - tt);
          let h = (val / 8 + 0.5 + tt * 0.03) % 1;
          if (h < 0) h += 1;
          hueTo(h, s.level, out, chan[i], ncc[i]);
        }
        return;
      }
      case 'ripple': {
        // Rings of the palette moving out from a point that drifts round the model.
        const cxr = 0.5 + 0.3 * Math.sin(t * 0.4 + run.rank);
        const cyr = 0.5 + 0.3 * Math.cos(t * 0.3 + run.rank * 0.7);
        const move = t * s.speed * 0.6;
        const L = s.level;
        for (let i = first; i < end; i++) {
          const du = fu[i] - cxr;
          const dv = fv[i] - cyr;
          let p = (Math.sqrt(du * du + dv * dv) * 9 - move) % 3;
          if (p < 0) p += 3;
          const band = Math.floor(p);
          const k = p - band;
          const [a, b] = band === 0 ? [s.c1, s.c2] : band === 1 ? [s.c2, s.c3] : [s.c3, s.c1];
          put(out, chan[i], ncc[i], (a[0] + (b[0] - a[0]) * k) * L, (a[1] + (b[1] - a[1]) * k) * L, (a[2] + (b[2] - a[2]) * k) * L);
        }
        return;
      }
      case 'flash': {
        // The beat's white hit, brightest at the middle and falling off outwards.
        const lvl = Math.exp(-beatPhase * 5);
        for (let i = first; i < end; i++) {
          const du = fu[i] - 0.5;
          const dv = fv[i] - 0.5;
          const v = 255 * lvl * Math.max(0.15, 1 - 1.3 * Math.sqrt(du * du + dv * dv));
          put(out, chan[i], ncc[i], v, v, v * (0.85 + 0.15 * fh[i]));
        }
        return;
      }
      case 'spiral': {
        const move = t * s.speed * 0.3;
        for (let i = first; i < end; i++) {
          let p = (fa[i] * s.reps + fv[i] * 1.5 - move) % 1;
          if (p < 0) p += 1;
          const band = p < 0.5;
          const edge = band ? p * 2 : (p - 0.5) * 2;
          const lvl = edge < 0.8 ? 1 : 0.2 + (0.8 * (1 - edge)) / 0.2;
          if (band) put(out, chan[i], ncc[i], r1 * lvl, g1 * lvl, b1 * lvl);
          else put(out, chan[i], ncc[i], r2 * lvl, g2 * lvl, b2 * lvl);
        }
        return;
      }
      case 'wipe': {
        const front = local * 1.2 - 0.1;
        for (let i = first; i < end; i++) {
          const d = front - gx[i];
          if (d > 0.08) put(out, chan[i], ncc[i], r2, g2, b2);
          else if (d > 0) put(out, chan[i], ncc[i], 255, 255, 255);
          else put(out, chan[i], ncc[i], r1 * 0.2, g1 * 0.2, b1 * 0.2);
        }
        return;
      }
    }
  };

  return {
    name,
    rgbeffects,
    networks,
    xsq,
    channelCount,
    frameCount,
    stepMs: STEP_MS,
    nodeCount: show.nodeCount,
    models: runs.length,
    controllers: controllers.length + (mono.props.length > 0 ? 1 : 0),
    uniqueId: 1765000000000000n + BigInt(hash32(seed * 131 + opts.pixels)),
    layout,
    render,
  };
}

// A node's colour into its channels: three for RGB, the white channel for a
// grey on RGBW, one channel (the brightest) for a single-colour string.
function put(out: Uint8Array, o: number, n: number, r: number, g: number, b: number): void {
  if (n === 3) {
    out[o] = r;
    out[o + 1] = g;
    out[o + 2] = b;
  } else if (n === 4) {
    if (r === g && g === b) out[o + 3] = r;
    else {
      out[o] = r;
      out[o + 1] = g;
      out[o + 2] = b;
    }
  } else {
    out[o] = r > g ? (r > b ? r : b) : g > b ? g : b;
  }
}

function hueTo(h: number, level: number, out: Uint8Array, o: number, n: number): void {
  const x = h * 6;
  const i = Math.floor(x);
  const f = x - i;
  let r = 0;
  let g = 0;
  let b = 0;
  switch (i % 6) {
    case 0: r = 255; g = 255 * f; break;
    case 1: r = 255 * (1 - f); g = 255; break;
    case 2: g = 255; b = 255 * f; break;
    case 3: g = 255 * (1 - f); b = 255; break;
    case 4: r = 255 * f; b = 255; break;
    default: r = 255; b = 255 * (1 - f); break;
  }
  put(out, o, n, r * level, g * level, b * level);
}

function xsqText(name: string, frames: number, secs: Section[], models: string[]): string {
  const durMs = frames * STEP_MS;
  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<xsequence BaseChannel="0" ChanCtrlBasic="0" ChanCtrlColor="0" FixedPointTiming="1" ModelBlending="true">',
    '  <head>',
    `    <version>${XLIGHTS_VERSION}</version>`,
    '    <author>fake-show.ts</author>',
    '    <author-email></author-email>',
    '    <author-website></author-website>',
    `    <song>${xmlEsc(name)}</song>`,
    '    <artist></artist>',
    '    <album></album>',
    '    <MusicURL></MusicURL>',
    '    <comment>Generated; no song.</comment>',
    `    <sequenceTiming>${STEP_MS} ms</sequenceTiming>`,
    '    <sequenceType>Animation</sequenceType>',
    '    <mediaFile></mediaFile>',
    `    <sequenceDuration>${(durMs / 1000).toFixed(3)}</sequenceDuration>`,
    '    <imageDir></imageDir>',
    '  </head>',
    '  <nextid>1</nextid>',
    '  <Jukebox/>',
    '  <ColorPalettes/>',
    '  <EffectDB/>',
    '  <DataLayers/>',
    '  <DisplayElements>',
    '    <Element collapsed="0" type="timing" name="Song Sections" visible="1" active="1"/>',
    '    <Element collapsed="0" type="timing" name="Beats" visible="1" active="0"/>',
  ];
  for (const m of models) lines.push(`    <Element collapsed="0" type="model" name="${xmlEsc(m)}" visible="1"/>`);
  lines.push('  </DisplayElements>', '  <ElementEffects>', '    <Element type="timing" name="Song Sections">', '      <EffectLayer>');
  for (const s of secs) lines.push(`        <Effect label="${xmlEsc(s.label)}" startTime="${s.start * STEP_MS}" endTime="${s.end * STEP_MS}"/>`);
  lines.push('      </EffectLayer>', '    </Element>', '    <Element type="timing" name="Beats">', '      <EffectLayer>');
  for (let t = 0; t + BEAT_MS <= durMs; t += BEAT_MS) lines.push(`        <Effect label="" startTime="${t}" endTime="${t + BEAT_MS}"/>`);
  lines.push('      </EffectLayer>', '    </Element>');
  for (const m of models) lines.push(`    <Element type="model" name="${xmlEsc(m)}">`, '      <EffectLayer/>', '    </Element>');
  lines.push('  </ElementEffects>', '  <lastView>0</lastView>', '</xsequence>', '');
  return lines.join('\n');
}

// ------------------------------------------------------------------ the .fseq

const V2FSEQ_HEADER_SIZE = 32;
const V2FSEQ_COMPRESSION_BLOCK_SIZE = 8;
const V2FSEQ_OUT_COMPRESSION_BLOCK_SIZE = 64 * 1024;
// The first block closes at 10 frames or at framesPerBlock, whichever comes
// first (xLights' addFrame tests the two with an OR), so with 2-frame blocks
// the first block is 2 frames too.
const FIRST_BLOCK_FRAMES = 10;

export interface FseqLayout {
  maxBlocks: number; // block table entries in the header
  framesPerBlock: number; // frames per block; the first is min(10, this)
}

// port of src-core/render/FSEQFile.cpp:1066 V2CompressedHandler::computeMaxBlocks
// with maxNumBlocks 4095 (the writer enables minor version 3 features, which
// allow extended blocks).
export function fseqBlockLayout(channelCount: number, frames: number): FseqLayout {
  const maxNumBlocks = 4095;
  let numBlocks = Math.floor((channelCount * frames) / V2FSEQ_OUT_COMPRESSION_BLOCK_SIZE);
  if (numBlocks > maxNumBlocks) numBlocks = maxNumBlocks;
  else if (numBlocks < 1) numBlocks = 1;
  let framesPerBlock = Math.floor(frames / numBlocks);
  if (framesPerBlock < 2) framesPerBlock = 2;
  numBlocks = Math.floor(frames / framesPerBlock) + 1;
  while (numBlocks > maxNumBlocks) {
    framesPerBlock++;
    numBlocks = Math.floor(frames / framesPerBlock) + 1;
  }
  if (numBlocks < maxNumBlocks - 1) numBlocks += 2;
  else if (numBlocks < maxNumBlocks) numBlocks++;
  return { maxBlocks: numBlocks, framesPerBlock };
}

export interface FseqWriteResult {
  bytes: number;
  blocks: number;
  rawBytes: number;
}

// Writes a v2 zstd .fseq the way xLights' V2FSEQFile writer does
// (FSEQFile.cpp:2140 writeHeader, :1733 V2ZSTDCompressionHandler::addFrame):
// header version 2.2, no sparse ranges, an 'sp' variable header, the first
// block min(10, framesPerBlock) frames at level -5 and the rest
// framesPerBlock frames at level 3, unused block-table entries left zero.
// Each block is one zstd frame that declares its content size, as xLights'
// one-shot ZSTD_compress2 path writes it.
export function writeFseq(
  file: string,
  h: { channelCount: number; frameCount: number; stepMs: number; uniqueId: bigint; source: string },
  render: (f: number, out: Uint8Array) => void,
): FseqWriteResult {
  const { maxBlocks, framesPerBlock } = fseqBlockLayout(h.channelCount, h.frameCount);
  const sp = Buffer.from(`${h.source}\0`, 'utf8');
  const headerSize = V2FSEQ_HEADER_SIZE + maxBlocks * V2FSEQ_COMPRESSION_BLOCK_SIZE;
  const dataOffset = roundTo4(headerSize + 4 + sp.length);
  if (dataOffset > 0xffff) throw new Error(`fseq header of ${dataOffset} bytes does not fit`);
  const header = Buffer.alloc(dataOffset);
  header.write('PSEQ', 0, 'latin1');
  header.writeUInt16LE(dataOffset, 4);
  header[6] = 2; // minor: 2.3 features asked for, none needed, so 2.2
  header[7] = 2;
  header.writeUInt16LE(headerSize, 8);
  header.writeUInt32LE(h.channelCount, 10);
  header.writeUInt32LE(h.frameCount, 14);
  header[18] = h.stepMs;
  header[19] = 0;
  header[20] = ((maxBlocks >> 4) & 0xf0) | 1; // zstd
  header[21] = maxBlocks & 0xff;
  header[22] = 0;
  header[23] = 0;
  header.writeBigUInt64LE(h.uniqueId, 24);
  let pos = headerSize;
  header.writeUInt16LE(4 + sp.length, pos);
  header.write('sp', pos + 2, 'latin1');
  sp.copy(header, pos + 4);
  pos += 4 + sp.length;

  const fd = fs.openSync(file, 'w');
  try {
    fs.writeSync(fd, header, 0, header.length, 0);
    let offset = dataOffset;
    const cap = Math.max(FIRST_BLOCK_FRAMES, framesPerBlock) * h.channelCount;
    const block = Buffer.alloc(cap);
    const table: [number, number][] = [];
    let inBlock = 0;
    let blockStart = 0;
    let rawBytes = 0;
    const flush = (): void => {
      const level = blockStart === 0 ? -5 : 3;
      const raw = block.subarray(0, inBlock * h.channelCount);
      const comp = zlib.zstdCompressSync(raw, { params: { [zlib.constants.ZSTD_c_compressionLevel]: level } });
      fs.writeSync(fd, comp, 0, comp.length, offset);
      table.push([blockStart, comp.length]);
      offset += comp.length;
      rawBytes += raw.length;
      inBlock = 0;
    };
    for (let f = 0; f < h.frameCount; f++) {
      if (inBlock === 0) blockStart = f;
      render(f, block.subarray(inBlock * h.channelCount, (inBlock + 1) * h.channelCount));
      inBlock++;
      if ((table.length === 0 && inBlock === FIRST_BLOCK_FRAMES) || (inBlock >= framesPerBlock && table.length + 1 < maxBlocks)) flush();
    }
    if (inBlock > 0) flush();
    const tableBytes = Buffer.alloc(maxBlocks * V2FSEQ_COMPRESSION_BLOCK_SIZE);
    table.forEach(([first, len], k) => {
      tableBytes.writeUInt32LE(first, k * 8);
      tableBytes.writeUInt32LE(len, k * 8 + 4);
    });
    fs.writeSync(fd, tableBytes, 0, tableBytes.length, V2FSEQ_HEADER_SIZE);
    return { bytes: offset, blocks: table.length, rawBytes };
  } finally {
    fs.closeSync(fd);
  }
}

// ------------------------------------------------------------------ the folder

export interface GenerateResult {
  plan: FakeShowPlan;
  fseqPath: string;
  fseq: FseqWriteResult;
  bytes: number; // every file written
  seconds: number; // wall time
}

// Refuses any folder that is neither empty nor a fake show this tool wrote,
// so a real show folder is never written over. Returns whether it is an
// earlier fake show (whose sequences are then replaced).
export function checkOutDir(outDir: string): 'new' | 'empty' | 'fake' {
  if (!fs.existsSync(outDir)) return 'new';
  if (!fs.statSync(outDir).isDirectory()) throw new Error(`${outDir} is not a folder`);
  if (fs.readdirSync(outDir).length === 0) return 'empty';
  const net = path.join(outDir, 'xlights_networks.xml');
  if (fs.existsSync(net) && fs.readFileSync(net, 'utf8').includes(MARKER)) return 'fake';
  throw new Error(`${outDir} is not empty and is not a fake show this tool wrote; give a new or empty folder`);
}

export function generateShow(opts: FakeShowOptions, outDir: string): GenerateResult {
  const t0 = performance.now();
  const kind = checkOutDir(outDir);
  const plan = planShow(opts);
  const seqDir = path.join(outDir, 'Sequences');
  fs.mkdirSync(seqDir, { recursive: true });
  // An earlier fake show's sequences go, so the folder holds one sequence
  // that matches its layout.
  if (kind === 'fake') {
    for (const f of fs.readdirSync(seqDir)) if (/\.(fseq|xsq|fseq\.partial)$/i.test(f)) fs.rmSync(path.join(seqDir, f));
  }
  const fseqPath = path.join(seqDir, `${plan.name}.fseq`);
  // The sequence is written first, beside its final name, so a failed write
  // leaves the folder's layout as it was; then the layout, then the rename,
  // so a watcher never reads half a file.
  const partial = `${fseqPath}.partial`;
  let fseq: FseqWriteResult;
  try {
    fseq = writeFseq(partial, { channelCount: plan.channelCount, frameCount: plan.frameCount, stepMs: plan.stepMs, uniqueId: plan.uniqueId, source: SOURCE }, plan.render);
  } catch (err) {
    fs.rmSync(partial, { force: true });
    throw err;
  }
  const write = (rel: string, text: string): number => {
    fs.writeFileSync(path.join(outDir, rel), text);
    return Buffer.byteLength(text);
  };
  let bytes = write('xlights_rgbeffects.xml', plan.rgbeffects);
  bytes += write('xlights_networks.xml', plan.networks);
  bytes += write(path.join('Sequences', `${plan.name}.xsq`), plan.xsq);
  fs.renameSync(partial, fseqPath);
  bytes += fseq.bytes;
  return { plan, fseqPath, fseq, bytes, seconds: (performance.now() - t0) / 1000 };
}

function parseArgs(argv: string[]): FakeShowOptions & { out: string } {
  const get = (flag: string): string | undefined => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const pixels = Number(get('--pixels'));
  const seconds = Number(get('--seconds') ?? '60');
  const out = get('--out');
  if (!out || !Number.isFinite(pixels)) {
    throw new Error('usage: node tools/fake-show.ts --pixels <nodes> [--seconds 60] --out <folder> [--seed 1] [--name <title>]');
  }
  const seed = Number(get('--seed') ?? '1'); // planShow rejects NaN and fractions
  const name = get('--name');
  return name === undefined ? { pixels, seconds, seed, out } : { pixels, seconds, seed, name, out };
}

if (import.meta.main) {
  try {
    const { out, ...opts } = parseArgs(process.argv.slice(2));
    const r = generateShow(opts, out);
    const p = r.plan;
    const mb = (b: number): string => `${(b / 1048576).toFixed(1)} MB`;
    console.log(`${out}`);
    console.log(`  ${p.models} models, ${p.nodeCount} nodes, ${p.controllers} controllers, ${p.channelCount} channels per frame`);
    console.log(`  ${p.frameCount} frames of ${p.stepMs} ms (${((p.frameCount * p.stepMs) / 1000).toFixed(1)} s), ${r.fseq.blocks} zstd blocks`);
    console.log(`  fseq ${mb(r.fseq.bytes)} from ${mb(r.fseq.rawBytes)} raw (${((100 * r.fseq.bytes) / r.fseq.rawBytes).toFixed(1)}%), folder ${mb(r.bytes)}`);
    console.log(`  generated in ${r.seconds.toFixed(1)} s`);
  } catch (err) {
    console.error(`fake-show failed: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
