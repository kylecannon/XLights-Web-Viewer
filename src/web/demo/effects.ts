// The demo show's lights, section by section, on the song's timing map
// (song.ts): a pulse on every beat, a lesser one on every eighth and on each
// half bar, and the bar. Rendered on the node positions the viewer's own
// loader builds, so each effect lands on the light it means. Every frame is a
// function of its number alone, so a range of frames renders the same
// wherever it is rendered (build.ts splits the sequence between workers).
// Frame f shows the moment in its middle, (f + 0.5) x 25 ms, so a beat lands
// on the frame nearest it.
//
// What the lights do, by section (the song plays one verse and chorus three
// times, so each pass gets its own colours):
//   Intro         warm white comes up, pulsing on the beat; red and green
//                 twinkles on the firs
//   Verse         red, green and white: chases from the ends of the rooflines,
//                 a two-colour spiral on the big tree, an equaliser on the
//                 screen, the arches hopping, a pulse down the path's arches
//   Chorus        a white hit, then a rainbow pumping on the beat: ripples on
//                 the screen, a turning wheel on the garage door
//   Verse 2       gold and purple, a wipe across the whole yard each bar
//   Chorus 2      a white hit, then a colour a beat wiping across the yard:
//                 turning wedges on the screen, a fast spiral on the big tree
//   Verse 3       ice and blue: snow on the matrices and the big tree, all
//                 of it pumping on each beat, and sparkles bursting on it
//   Final chorus  the Chorus for four bars, the Chorus 2 for two, then white
//                 fills every prop from the ground up to the last chord's hit
//                 (beat 198), held while the chord rings
//   Ending       snow and a turning star outline, settling into the quiet
//                 picture the show stops on: dim warm white, a gold star on
//                 the screen, the singer's hat lit
// The ornaments (icicles, wreaths, presents, canes, lollipops, the bells'
// lights and the like) keep a pattern of their own all through, in the
// section's colours. The singer's hat stays red, and on a white hit the two
// matrices show a burst of rays. What is not a light (moving heads, the
// singer, floods, pictures) follows the same map in machines.ts.
//
// Levels are fractions of full (255). The matrices show shapes and sweeps
// only: no names, no text, no digits.

import type { Layout } from '../../core/layout.ts';
import { makeRng, nodeGeometry } from '../../core/show-writer.ts';
import { CANDLES } from './places.ts';
import { BAR_S, BEAT_S, beatAt, LAST_CHORD_S, sinceBeat, SPANS, spanAt, STEP_MS } from './song.ts';

export type Rgb = readonly [number, number, number];

export const RED: Rgb = [255, 20, 10];
export const GREEN: Rgb = [20, 255, 40];
export const WARM: Rgb = [255, 160, 60];
export const GOLD: Rgb = [255, 170, 20];
const YELLOW: Rgb = [255, 200, 0];
export const WHITE: Rgb = [255, 255, 255];
export const ICE: Rgb = [140, 200, 255];
export const BLUE: Rgb = [30, 80, 255];
const DEEP_BLUE: Rgb = [20, 50, 200];
export const PURPLE: Rgb = [150, 20, 255];
// The choruses' beat colours, in turn: magenta, cyan, amber, lime.
export const BEAT_COLOURS: readonly Rgb[] = [
  [255, 0, 160],
  [0, 220, 255],
  [255, 170, 0],
  [120, 255, 0],
];

// The Ending settles into the picture the show stops on between these two
// times, as the last chord's tail dies away. closingAt: 0 before them, 1
// after.
export const CLOSE_FROM_S = 99.9;
export const CLOSE_TO_S = 101.4;
export function closingAt(t: number): number {
  const x = clamp01((t - CLOSE_FROM_S) / (CLOSE_TO_S - CLOSE_FROM_S));
  return x * x * (3 - 2 * x);
}

// How far to white the baubles go on a white hit: any more and their close
// lights run together into two blobs.
const BAUBLE_HIT = 0.6;

// The turn that stands the screen's star on two points.
const UPRIGHT = 0.05;

// Which prop a node belongs to.
export const Kind = {
  Roofline: 0,
  Soffit: 1,
  Corner: 2,
  Window: 3,
  GarageMatrix: 4,
  Screen: 5,
  BigTree: 6,
  TreeStar: 7,
  Spinner: 8,
  LawnArches: 9,
  PathArch: 10,
  Stake: 11,
  Pole: 12,
  PoleStar: 13,
  Fir: 14,
  Fence: 15,
  Floods: 16,
  // The ornaments, from here to Spots.
  Icicles: 17,
  Wreath: 18,
  SingerWreath: 19,
  Hat: 20,
  HatFur: 21,
  Candles: 22,
  Gift: 23,
  Bauble: 24,
  Lollipop: 25,
  Cane: 26,
  Bell: 27,
  Gantry: 28,
  Oak: 29,
  Snowman: 30,
  SnowmanArm: 31,
  Ring: 32,
  Spots: 33,
  Other: 34,
} as const;
export type Kind = (typeof Kind)[keyof typeof Kind];

// By name prefix, the longer of two that match first.
const KIND_PREFIXES: readonly [string, Kind][] = [
  ['Demo House Roofline', Kind.Roofline],
  ['Demo Garage Roofline', Kind.Roofline],
  ['Demo House Soffit', Kind.Soffit],
  ['Demo House Corner', Kind.Corner],
  ['Demo Garage Corner', Kind.Corner],
  ['Demo House Window', Kind.Window],
  ['Demo House Door', Kind.Window],
  ['Demo House Icicles', Kind.Icicles],
  ['Demo Garage Icicles', Kind.Icicles],
  ['Demo House Wreath', Kind.Wreath],
  ['Demo Garage Matrix', Kind.GarageMatrix],
  ['Demo Screen', Kind.Screen],
  ['Demo Singer Wreath', Kind.SingerWreath],
  ['Demo Singer Hat Cone', Kind.Hat],
  ['Demo Singer Hat', Kind.HatFur],
  ['Demo House Candles', Kind.Candles],
  ['Demo Singer Spots', Kind.Spots],
  ['Demo Tree Star', Kind.TreeStar],
  ['Demo Tree Gift', Kind.Gift],
  ['Demo Tree Drum', Kind.Gift],
  ['Demo Tree Bauble', Kind.Bauble],
  ['Demo Tree Fir', Kind.Fir],
  ['Demo Garden Fir', Kind.Fir],
  ['Demo Path Tree', Kind.Fir],
  ['Demo Tree', Kind.BigTree],
  ['Demo Bells Gantry', Kind.Gantry],
  ['Demo Bells', Kind.Bell],
  ['Demo Lawn Spinner', Kind.Spinner],
  ['Demo Lawn Ring', Kind.Ring],
  ['Demo Lawn Arches', Kind.LawnArches],
  ['Demo Lawn Canes', Kind.Cane],
  ['Demo Garden Canes', Kind.Cane],
  ['Demo Lawn Fence', Kind.Fence],
  ['Demo Garden Fence', Kind.Fence],
  ['Demo Lawn Floods', Kind.Floods],
  ['Demo Path Arch', Kind.PathArch],
  ['Demo Path Stake', Kind.Stake],
  ['Demo Garden Stick', Kind.Stake],
  ['Demo Drive Star', Kind.PoleStar],
  ['Demo Drive Pole', Kind.Pole],
  ['Demo Garden Lollipop', Kind.Lollipop],
  ['Demo Garden Snowman Arm', Kind.SnowmanArm],
  ['Demo Garden Snowman', Kind.Snowman],
  ['Demo Oak', Kind.Oak],
];

export function kindOf(name: string): Kind {
  for (const [prefix, k] of KIND_PREFIXES) if (name.startsWith(prefix)) return k;
  return Kind.Other;
}
const isOrnament = (k: Kind): boolean => k >= Kind.Icicles && k <= Kind.Spots;

// How far a point (a turn fraction round the middle, and a radius) is from
// the outline of a five-point star with its points at radius 0.9 and the
// notches between them at 0.38: fold the point into the half-sector from a
// point to the next notch, then measure to that straight edge.
const STAR_TIP = 0.9;
const STAR_NOTCH = 0.38;
const NOTCH_X = STAR_NOTCH * Math.cos(Math.PI / 5);
const NOTCH_Y = STAR_NOTCH * Math.sin(Math.PI / 5);
function starDistance(turn: number, r: number): number {
  const s = frac(turn * 5);
  const phi = Math.min(s, 1 - s) * ((2 * Math.PI) / 5);
  const qx = r * Math.cos(phi) - STAR_TIP;
  const qy = r * Math.sin(phi);
  const ex = NOTCH_X - STAR_TIP;
  const ey = NOTCH_Y;
  const k = clamp01((qx * ex + qy * ey) / (ex * ex + ey * ey));
  return Math.hypot(qx - k * ex, qy - k * ey);
}

export const decay = (dt: number, k: number): number => (dt < 0 ? 0 : Math.exp(-dt * k));
export function clamp01(x: number): number {
  return x < 0 ? 0 : x > 1 ? 1 : x;
}
const frac = (x: number): number => x - Math.floor(x);

interface Prop {
  kind: Kind;
  first: number; // its nodes
  end: number;
  rank: number; // among the props of its kind, left to right
  count: number; // props of its kind
  parts: number; // arches in an Arches model, canes in a Candy Canes one, else 1
  cols: number; // a matrix's columns and rows, else 1
  rows: number;
}

// render(f, out): frame f's lights into out, and 0 into every other channel.
export function demoEffects(layout: Layout): (f: number, out: Uint8Array) => void {
  const g = nodeGeometry(layout);
  const n = g.count;
  const rnd = new Float32Array(n); // a random number per node, 0..1
  const ang = new Float32Array(n); // round the prop's middle, 0..1
  const rad = new Float32Array(n); // out from its middle: 1 at half its height
  const rng = makeRng(11);
  const props: Prop[] = [];
  const centre: number[] = [];
  for (const span of g.models) {
    // The DMX models, the pictures and the footlights have a channel a node.
    if (g.ncc[span.first] !== 3) continue;
    const model = layout.models.find((m) => m.name === span.name)!;
    let x0 = Infinity;
    let x1 = -Infinity;
    let y0 = Infinity;
    let y1 = -Infinity;
    for (const node of model.built.nodes) {
      for (const c of node.coords) {
        x0 = Math.min(x0, c[0]);
        x1 = Math.max(x1, c[0]);
        y0 = Math.min(y0, c[1]);
        y1 = Math.max(y1, c[1]);
      }
    }
    const aspect = y1 > y0 ? (x1 - x0) / (y1 - y0) : 1;
    for (let i = span.first; i < span.end; i++) {
      rnd[i] = rng();
      const dx = (g.fu[i] - 0.5) * aspect;
      const dy = g.fv[i] - 0.5;
      ang[i] = Math.atan2(dy, dx) / (2 * Math.PI) + 0.5;
      rad[i] = Math.hypot(dx, dy) * 2;
    }
    const attr = (k: string): number => Number(model.element.attrs[k] ?? 0) || 0;
    const matrix = span.displayAs.endsWith('Matrix');
    // A vertical matrix's strands are its columns, a horizontal one's its
    // rows (show-writer.ts matrixShape).
    const strands = attr('NumStrings') * Math.max(1, attr('StrandsPerString'));
    const cols = !matrix ? 1 : span.displayAs === 'Horiz Matrix' ? Math.round((span.end - span.first) / strands) : strands;
    centre.push((x0 + x1) / 2);
    props.push({
      kind: kindOf(span.name),
      first: span.first,
      end: span.end,
      rank: 0,
      count: 0,
      parts: Math.max(1, attr('NumArches') || attr('NumCanes')),
      cols,
      rows: matrix ? Math.round((span.end - span.first) / cols) : 1,
    });
  }
  for (const pr of props) {
    const same = props.map((q, k) => [q, centre[k]] as const).filter(([q]) => q.kind === pr.kind);
    same.sort((a, b) => a[1] - b[1]);
    pr.count = same.length;
    pr.rank = same.findIndex(([q]) => q === pr);
  }
  const { chan, fu, fv, ft, fa, gx } = g;
  const ornaments = props.filter((pr) => isOrnament(pr.kind));
  const mains = props.filter((pr) => !isOrnament(pr.kind));
  const hats = props.filter((pr) => pr.kind === Kind.Hat);
  const whitened = props.filter((pr) => pr.kind !== Kind.Hat);

  return (f: number, out: Uint8Array): void => {
    const t = ((f + 0.5) * STEP_MS) / 1000;
    const { part, start, end } = SPANS[spanAt(t)];
    const beat = Math.max(0, beatAt(t));
    const bi = Math.floor(beat + 1e-9);
    const bp = beat - bi; // 0..1 through the beat
    // The pulses: on each beat, each half bar (where the chords change) and
    // each eighth.
    const kick = decay(sinceBeat(t), 6);
    const half = decay(sinceBeat(t, 2), 10);
    const eighth = decay(sinceBeat(t, 0.5), 18);
    const bar = Math.floor(beat / 4 + 1e-9);
    const barP = frac(beat / 4 + 1e-9); // 0..1 through the bar
    // 0..1 through the part; the fill is full at the last chord (beat 198,
    // song.ts).
    const p = clamp01((t - start) / ((part === 'fill' ? LAST_CHORD_S : end) - start));

    // The colour being put, as three channel levels.
    let cr = 0;
    let cg = 0;
    let cb = 0;
    const col = (c: Rgb): void => {
      cr = c[0];
      cg = c[1];
      cb = c[2];
    };
    const mix = (a: Rgb, b: Rgb, k: number): void => {
      cr = a[0] + (b[0] - a[0]) * k;
      cg = a[1] + (b[1] - a[1]) * k;
      cb = a[2] + (b[2] - a[2]) * k;
    };
    // A fully saturated hue, 0..1 round the wheel, in 24 steps: whole steps
    // compress far better and look the same on lights this far apart.
    const hue = (h: number): void => {
      const x = (Math.floor(frac(h) * 24) / 24) * 6;
      const i = Math.floor(x);
      const k = x - i;
      if (i === 0) [cr, cg, cb] = [255, 255 * k, 0];
      else if (i === 1) [cr, cg, cb] = [255 * (1 - k), 255, 0];
      else if (i === 2) [cr, cg, cb] = [0, 255, 255 * k];
      else if (i === 3) [cr, cg, cb] = [0, 255 * (1 - k), 255];
      else if (i === 4) [cr, cg, cb] = [255 * k, 0, 255];
      else [cr, cg, cb] = [255, 0, 255 * (1 - k)];
    };
    const put = (i: number, l: number): void => {
      const o = chan[i];
      const k = clamp01(l);
      out[o] = cr * k;
      out[o + 1] = cg * k;
      out[o + 2] = cb * k;
    };
    const set = (i: number, c: Rgb, l: number): void => {
      col(c);
      put(i, l);
    };
    const twinkle = (i: number, speed: number): number => {
      const ph = Math.sin(2 * Math.PI * ((t * speed) / (0.7 + 1.5 * rnd[i]) + rnd[i] * 7));
      return ph > 0 ? ph * ph * ph : 0;
    };
    // Snow on a matrix: flakes falling down some of its columns.
    const flake = (pr: Prop, i: number, speed: number): number => {
      const c = Math.round(fu[i] * (pr.cols - 1));
      const s = frac(c * 0.618 + pr.first * 0.001);
      if (s > 0.45) return 0;
      const y = frac(fv[i] + t * speed * (0.6 + s) + s * 7);
      return y < 0.05 ? 1 - y / 0.05 : 0;
    };
    // Snow on a tree: a short bright streak falling down each string.
    const fall = (i: number): number => (frac(fv[i] + t * 0.6 + rnd[i] * 3) < 0.08 ? 1 : 0);
    // A prop's node index within it.
    const along = (pr: Prop, i: number): number => (i - pr.first) / Math.max(1, pr.end - pr.first - 1);
    // Which arch of an Arches model a node is on, and how far up it (0 at a
    // foot, 1 at the top).
    const archOf = (pr: Prop, i: number): number => Math.floor(((i - pr.first) * pr.parts) / (pr.end - pr.first));
    const archUp = (pr: Prop, i: number): number => {
      const per = (pr.end - pr.first) / pr.parts;
      const a = ((i - pr.first) % per) / (per - 1);
      return Math.min(a, 1 - a) * 2;
    };
    // An ornament's light: its own pattern in the part's two colours, a the
    // main one. scale dims it with the rest.
    const chorus = part === 'chorus' || part === 'chorus2';
    const beatColour = BEAT_COLOURS[bi % 4];
    const [a, b] = ((): readonly [Rgb, Rgb] => {
      if (chorus) return [beatColour, WHITE];
      if (part === 'verse2') return [PURPLE, GOLD];
      if (part === 'verse3' || part === 'ending') return [BLUE, ICE];
      return [RED, part === 'intro' ? WARM : WHITE];
    })();
    const cold = part === 'verse3' || part === 'ending';
    const ornament = (pr: Prop, i: number, scale: number): void => {
      const n0 = i - pr.first;
      switch (pr.kind) {
        case Kind.Icicles: {
          // A drip down each icicle, in its own time.
          const own = frac(Math.round(fu[i] * 60) * 0.618);
          const d = frac(t * 0.9 + own + fv[i] * 0.6);
          set(i, chorus ? a : b, scale * (0.1 + 0.15 * kick + (d < 0.16 ? 0.8 * (1 - d / 0.16) : 0)));
          break;
        }
        case Kind.Wreath: {
          // Greenery with a berry at every sixth light.
          const berry = n0 % 6 === 0;
          if (part === 'verse2') set(i, berry ? a : b, scale * (0.35 + 0.65 * (berry ? half : kick)));
          else if (cold) set(i, berry ? WHITE : ICE, scale * (0.3 + 0.6 * (berry ? 1 : kick)));
          else set(i, berry ? RED : GREEN, scale * (berry ? 0.6 + 0.4 * kick : 0.45));
          break;
        }
        case Kind.SingerWreath:
          // Ribbon wound round it, the inner ring a little behind the outer;
          // a turning rainbow in the Chorus.
          if (part === 'chorus') {
            hue(ang[i] - t * 0.3);
            put(i, 0.55 + 0.45 * kick);
          } else set(i, frac(ang[i] * 10 + (pr.rank ? 0.12 : 0) - beat * 0.25) < 0.5 ? a : b, scale * (0.55 + 0.45 * kick));
          break;
        case Kind.Hat:
          set(i, RED, scale * (0.75 + 0.25 * kick));
          break;
        case Kind.HatFur:
          set(i, WHITE, scale * (0.45 + 0.25 * kick));
          break;
        case Kind.Candles: {
          // Two lights a flame, each flickering in its own time over a steady arch.
          const flame = n0 < 2 * CANDLES.count;
          const own = Math.floor(n0 / 2) * 2.4;
          set(i, flame ? WARM : GOLD, scale * (flame ? 0.8 + 0.12 * Math.sin(t * 11 + own) + 0.08 * Math.sin(t * 27 + 3 * own) : 0.3 + 0.1 * kick));
          break;
        }
        case Kind.Gift: {
          const ribbon = Math.abs(fu[i] - 0.5) < 0.1 || fv[i] > 0.92;
          const wrap = chorus ? BEAT_COLOURS[(bi + pr.rank) % 4] : part === 'verse2' ? (pr.rank % 2 ? GOLD : PURPLE) : cold ? BLUE : [RED, BLUE, GREEN][pr.rank % 3];
          if (ribbon) set(i, part === 'verse2' ? WHITE : GOLD, scale * 0.8);
          else set(i, wrap, scale * (0.25 + 0.45 * (pr.rank % 2 ? half : kick)));
          break;
        }
        case Kind.Bauble:
          // Bands winding round it.
          set(i, frac(fv[i] * 3 + fa[i] - t * 0.25) < 0.5 ? a : part === 'verse' || part === 'intro' ? GOLD : b, scale * (0.45 + 0.55 * kick));
          break;
        case Kind.Lollipop: {
          // Five arms in a swirl; the choruses give each its own colour.
          const own = chorus ? BEAT_COLOURS[(bi + pr.rank) % 4] : a === RED && pr.rank === 1 ? GREEN : a;
          set(i, frac(ang[i] * 5 + rad[i] * 0.55 - t * (chorus ? 0.9 : 0.35)) < 0.5 ? own : part === 'intro' ? WHITE : b, scale * (0.5 + 0.5 * kick));
          break;
        }
        case Kind.Cane: {
          // Stripes climbing every cane, red and white but in the cold and the gold.
          const stripe = frac((n0 % ((pr.end - pr.first) / pr.parts)) / 6 - beat * 0.5) < 0.5;
          const plain = part === 'verse2' || cold;
          set(i, stripe ? (plain ? a : RED) : plain ? b : WHITE, scale * (0.6 + 0.4 * kick));
          break;
        }
        case Kind.Bell: {
          // Brightest as they pass the bottom of their swing.
          const low = Math.abs(Math.cos(Math.PI * beat * 0.5)) > 0.9;
          set(i, part === 'chorus2' ? a : cold ? ICE : GOLD, scale * (0.35 + 0.65 * (low ? 1 : kick)));
          break;
        }
        case Kind.Gantry:
          if (n0 % 5 === Math.floor(beat * 2 + 1e-9) % 5) set(i, WHITE, scale * (0.5 + 0.3 * eighth));
          else set(i, n0 % 3 === 0 ? RED : GREEN, scale * (0.5 + 0.3 * eighth));
          break;
        case Kind.Oak:
          set(i, chorus && rnd[i] < 0.25 ? a : cold ? ICE : part === 'verse2' ? GOLD : WARM, scale * (0.3 + 0.45 * twinkle(i, 0.9) + (chorus ? 0.25 * kick : 0)));
          break;
        case Kind.Snowman:
          set(i, cold ? ICE : WHITE, scale * (0.35 + 0.4 * kick));
          break;
        case Kind.SnowmanArm:
          set(i, chorus ? a : RED, scale * (0.6 + 0.4 * eighth));
          break;
        case Kind.Ring:
          if (chorus) {
            hue(ang[i] - t);
            put(i, 0.5 + 0.5 * kick);
          } else set(i, part === 'verse' ? (n0 % 8 < 4 ? RED : GREEN) : part === 'verse2' ? GOLD : part === 'verse3' ? WHITE : WARM, scale * (0.35 + 0.5 * kick));
          break;
        case Kind.Spots:
          set(i, chorus ? WHITE : cold ? ICE : part === 'verse2' ? GOLD : WARM, scale * (0.7 + 0.3 * kick));
          break;
      }
    };
    // An ornament's part of the picture the show stops on, k of the way there.
    const settle = (pr: Prop, k: number): void => {
      for (let i = pr.first; i < pr.end; i++) {
        const n0 = i - pr.first;
        const [c, level] = ((): readonly [Rgb, number] => {
          switch (pr.kind) {
            case Kind.Wreath:
              return n0 % 6 === 0 ? [RED, 0.6] : [GREEN, 0.4];
            case Kind.SingerWreath:
              return [WARM, 0.45];
            case Kind.Hat:
              return [RED, 0.8];
            case Kind.HatFur:
              return [WHITE, 0.5];
            case Kind.Candles:
              return n0 < 2 * CANDLES.count ? [WARM, 0.8 + 0.12 * Math.sin(t * 11 + Math.floor(n0 / 2) * 2.4)] : [GOLD, 0.35];
            case Kind.Cane:
              return Math.floor((n0 % ((pr.end - pr.first) / pr.parts)) / 3) % 2 ? [RED, 0.4] : [WHITE, 0.3];
            case Kind.Snowman:
              return [WHITE, 0.35];
            case Kind.SnowmanArm:
              return [RED, 0.5];
            case Kind.Bell:
              return [GOLD, 0.4];
            case Kind.Oak:
              return [WARM, 0.15 + 0.25 * rnd[i]];
            case Kind.Spots:
              return [WARM, 0.55];
            case Kind.Icicles:
              return [WARM, 0.12];
            default:
              return [WARM, 0.2];
          }
        })();
        const o = chan[i];
        for (let q = 0; q < 3; q++) out[o + q] = out[o + q] * (1 - k) + c[q] * level * k;
      }
    };
    // A white hit, over whatever was put, `since` seconds after it: at the
    // start of a chorus and on the last chord. The singer's hat stays red. The
    // screen and the garage door show a burst on a dark ground instead, rays
    // and a ring running out from the middle.
    const hitOver = (since: number): void => {
      const k = decay(since, 2.5);
      if (k <= 0.02) return;
      const reach = 0.85 + 2.6 * since;
      const heart = Math.max(0.2, 0.62 - 2 * since);
      for (const pr of whitened) {
        const matrix = pr.kind === Kind.Screen || pr.kind === Kind.GarageMatrix;
        const most = pr.kind === Kind.Bauble ? BAUBLE_HIT : 1;
        for (let i = pr.first; i < pr.end; i++) {
          let to = 255 * most;
          if (matrix) {
            const r = rad[i];
            // Twelve rays, narrowing as they go.
            const ray = r < reach && Math.abs(frac(ang[i] * 12) - 0.5) * r < 0.075 - 0.02 * r;
            to = r < heart || ray || Math.abs(r - reach) < 0.09 ? 255 : 0;
          }
          const o = chan[i];
          out[o] = out[o] * (1 - k) + to * k;
          out[o + 1] = out[o + 1] * (1 - k) + to * k;
          out[o + 2] = out[o + 2] * (1 - k) + to * k;
        }
      }
    };

    out.fill(0);
    // The song starts loud: up from half in the first bar.
    const whole = Math.min(1, 0.5 + (0.5 * t) / BAR_S);
    const closing = closingAt(t);
    // In the fill they fill with the rest, but for the hat.
    for (const pr of part === 'fill' ? hats : ornaments) for (let i = pr.first; i < pr.end; i++) ornament(pr, i, part === 'ending' ? 0.6 : whole);
    if (closing > 0) for (const pr of ornaments) settle(pr, closing);

    switch (part) {
      case 'intro': {
        for (const pr of mains) {
          for (let i = pr.first; i < pr.end; i++) {
            switch (pr.kind) {
              case Kind.BigTree:
                set(i, WARM, whole * (0.15 + 0.3 * kick + 0.55 * Math.max(0, Math.sin(Math.PI * (fv[i] * 1.5 - t * 0.5)))));
                break;
              case Kind.Fir:
                set(i, rnd[i] < 0.5 ? RED : GREEN, whole * (0.25 + 0.75 * twinkle(i, 1.4)));
                break;
              case Kind.Screen:
                set(i, GOLD, whole * (rad[i] < 0.45 + 0.08 * Math.sin(t * 3) ? 0.6 : 0.03));
                break;
              case Kind.GarageMatrix:
                set(i, WARM, whole * (Math.abs(fv[i] - frac(t * 0.3)) < 0.06 ? 0.8 : 0.04));
                break;
              case Kind.Roofline:
              case Kind.Soffit:
              case Kind.Window:
              case Kind.Corner: {
                // A brighter comet along each outline, over warm white that
                // pulses on the beat.
                const d = frac(ft[i] - t * 0.3);
                set(i, WARM, whole * (0.25 + 0.35 * kick + (d < 0.08 ? 0.6 * (1 - d / 0.08) : 0)));
                break;
              }
              case Kind.Spinner:
                set(i, WARM, whole * (frac(ang[i] - t * 0.25) < 0.1 ? 0.9 : 0.15));
                break;
              case Kind.TreeStar:
              case Kind.PoleStar:
                set(i, GOLD, whole * (0.5 + 0.5 * kick));
                break;
              case Kind.Floods:
                set(i, WARM, whole * (0.4 + 0.3 * kick));
                break;
              default:
                set(i, WARM, whole * (0.3 + 0.2 * kick));
            }
          }
        }
        return;
      }

      case 'verse': {
        const alt = bar % 2 === 0;
        // Red at the start, green 4 s in, red again at 8 s.
        const rg = 0.5 + 0.5 * Math.cos((Math.PI * (t - start)) / 4);
        // Each half bar lights one fir after another across the yard.
        const halfN = Math.floor(beat / 2 + 1e-9);
        for (const pr of mains) {
          for (let i = pr.first; i < pr.end; i++) {
            switch (pr.kind) {
              case Kind.BigTree: {
                // Two bands of each colour round the tree, half a turn a beat.
                const q = frac(fa[i] * 2 + fv[i] * 1.2 - beat);
                set(i, q < 0.5 ? RED : GREEN, 0.5 + 0.5 * kick);
                break;
              }
              case Kind.Roofline:
              case Kind.Soffit: {
                // From the ends to the middle, once a beat.
                const d = Math.abs(ft[i] - 0.5) * 2;
                const q = frac(d * 3 + beat);
                set(i, Math.floor(d * 12) % 2 ? RED : WHITE, q < 0.35 ? 1 - q / 0.35 : 0.1);
                break;
              }
              case Kind.Corner:
                set(i, WHITE, fv[i] < 1 - bp ? 0.15 + 0.85 * kick : 0.08);
                break;
              case Kind.Window:
                set(i, frac(ft[i] * 4 - beat * 0.5) < 0.5 === alt ? RED : GREEN, 0.4 + 0.6 * kick);
                break;
              case Kind.Screen: {
                // An equaliser: sixteen columns on the beat, the half bar and
                // the eighth.
                const c = Math.floor(fu[i] * 15.999);
                const lvl = [kick, half, eighth][c % 3] * (0.5 + 0.5 * Math.sin(c * 1.7 + bar));
                set(i, fv[i] < 0.5 ? GREEN : fv[i] < 0.8 ? YELLOW : RED, fv[i] <= 0.1 + 0.85 * lvl ? 1 : 0.03);
                break;
              }
              case Kind.GarageMatrix:
                // A bar rising each beat, red and green in turn.
                set(i, bi % 2 ? RED : GREEN, Math.abs(fv[i] - bp) < 0.12 ? 1 : 0.05);
                break;
              case Kind.Fir: {
                const lit = pr.rank === halfN % pr.count;
                set(i, lit ? WHITE : rnd[i] < 0.5 ? RED : GREEN, lit ? 0.3 + 0.7 * half : 0.35);
                break;
              }
              case Kind.Spinner:
                set(i, frac(ang[i] * 6 + beat * 0.5) < 0.5 ? RED : GREEN, 0.5 + 0.5 * kick);
                break;
              case Kind.LawnArches:
                set(i, alt ? RED : GREEN, archOf(pr, i) === bi % pr.parts ? 0.25 + 0.75 * decay(bp * BEAT_S, 4) : 0.25);
                break;
              case Kind.PathArch:
                // A pulse from the door to the street, an arch a beat.
                set(i, WHITE, 0.15 + 0.85 * (pr.rank === bi % pr.count ? decay(bp * BEAT_S, 3) : 0));
                break;
              case Kind.Stake:
                set(i, alt ? GREEN : RED, 0.3 + 0.7 * eighth);
                break;
              case Kind.Pole:
                set(i, GREEN, fv[i] <= bp ? 0.9 : 0.1);
                break;
              case Kind.PoleStar:
              case Kind.TreeStar:
                set(i, RED, 0.4 + 0.6 * half);
                break;
              case Kind.Fence:
                set(i, frac(ft[i] * 20 - beat * 0.5) < 0.5 ? RED : GREEN, 0.6);
                break;
              case Kind.Floods:
                mix(GREEN, RED, rg);
                put(i, 0.3 + 0.15 * kick);
                break;
            }
          }
        }
        return;
      }

      case 'chorus':
      case 'chorus2': {
        const second = part === 'chorus2';
        const c = beatColour;
        const before = BEAT_COLOURS[(bi + 3) % 4];
        const reach = Math.min(1, bp * 2); // up the arches over the first half beat
        // Chorus 2: each beat's colour wipes across the yard from the left.
        const edge = bp * 1.6 - 0.2;
        for (const pr of mains) {
          for (let i = pr.first; i < pr.end; i++) {
            const wiped = gx[i] < edge;
            switch (pr.kind) {
              case Kind.BigTree:
                if (second) set(i, frac(fa[i] * 3 + fv[i] * 2 - beat) < 0.5 ? c : before, 0.5 + 0.5 * kick);
                else {
                  hue(fa[i] + fv[i] * 0.3 - t * 0.35);
                  put(i, 0.45 + 0.55 * kick);
                }
                break;
              case Kind.Roofline:
              case Kind.Soffit:
              case Kind.Corner:
              case Kind.Window: {
                if (second) {
                  // A chase on the sixteenths.
                  set(i, c, frac(ft[i] * 16 - t * 8) < 0.3 ? 1 : 0.1);
                } else {
                  hue(Math.abs(ft[i] - 0.5) * 3 - t * 1.2);
                  put(i, 0.6 + 0.4 * eighth);
                }
                break;
              }
              case Kind.Screen: {
                if (second) {
                  // Eight wedges turning, and a ring bursting out on the kick.
                  const ring = Math.abs(rad[i] - (1 - kick) * 2.2) < 0.08;
                  if (ring) set(i, WHITE, 1);
                  else set(i, frac(ang[i] * 8 + t * 0.5) < 0.5 ? c : before, 0.7);
                } else if (Math.abs(rad[i] - bp * 2.2) < 0.1) {
                  // A ring out from the middle each beat, over a slow plasma.
                  set(i, WHITE, 1);
                } else {
                  const u = fu[i];
                  const v = fv[i];
                  hue((Math.sin(u * 5 + t * 1.3) + Math.sin(v * 4 - t) + Math.sin((u + v) * 3 + t * 0.7)) / 6 + t * 0.1);
                  put(i, 0.15 + 0.2 * kick);
                }
                break;
              }
              case Kind.GarageMatrix: {
                if (second) {
                  // Twelve bars on the eighths, each its own colour.
                  const k = Math.floor(fu[i] * 11.999);
                  const top = 0.15 + 0.8 * eighth * (0.5 + 0.5 * Math.sin(k * 2.3 + bi));
                  hue(k / 12);
                  put(i, fv[i] <= top ? 1 : 0.04);
                } else {
                  // A colour wheel turning, a bright hand round once a beat.
                  hue(ang[i] - t * 0.2);
                  put(i, frac(ang[i] - bp) < 0.12 ? 1 : 0.3);
                }
                break;
              }
              case Kind.Fir: {
                const e8 = Math.floor(beat * 2 + 1e-9);
                if (second) set(i, wiped ? c : before, 0.5 + 0.5 * eighth);
                else set(i, (e8 + (rnd[i] < 0.5 ? 1 : 0)) % 2 ? c : WHITE, 0.4 + 0.6 * eighth);
                break;
              }
              case Kind.Spinner:
                hue(ang[i] + t * (second ? 1.5 : 0.8));
                put(i, 0.5 + 0.5 * kick);
                break;
              case Kind.LawnArches:
                set(i, c, 0.45 + 0.55 * Math.max(kick, archUp(pr, i) <= reach ? 0.6 : 0));
                break;
              case Kind.PathArch: {
                // Down the path from the door: a beat (Chorus), an eighth
                // (Chorus 2).
                const step = second ? Math.floor(beat * 2 + 1e-9) : bi;
                set(i, second ? WHITE : c, pr.rank === step % pr.count ? 1 : 0.15);
                break;
              }
              case Kind.Pole:
                set(i, eighth > 0.5 ? WHITE : c, eighth > 0.5 ? 1 : 0.15);
                break;
              case Kind.Stake:
              case Kind.Fence:
                set(i, second && !wiped ? before : c, 0.3 + 0.7 * eighth);
                break;
              case Kind.TreeStar:
              case Kind.PoleStar:
                set(i, c, 0.5 + 0.5 * kick);
                break;
              case Kind.Floods:
                set(i, c, 0.25 + 0.4 * kick);
                break;
            }
          }
        }
        hitOver(t - start);
        return;
      }

      case 'verse3': {
        // The same loud verse as the first: the snow pumps on each beat, and
        // sparkles burst on it.
        const bell = decay(bp * BEAT_S, 5);
        for (const pr of mains) {
          for (let i = pr.first; i < pr.end; i++) {
            switch (pr.kind) {
              case Kind.BigTree:
                set(i, fall(i) ? WHITE : rnd[i] < 0.3 ? ICE : BLUE, fall(i) ? 1 : 0.15 + 0.6 * kick);
                break;
              case Kind.Screen:
              case Kind.GarageMatrix: {
                const s = flake(pr, i, 0.35);
                set(i, s > 0 ? WHITE : DEEP_BLUE, s > 0 ? s : 0.06 + 0.5 * kick);
                break;
              }
              case Kind.Roofline:
              case Kind.Soffit:
              case Kind.Corner:
              case Kind.Window: {
                // A slow wave of ice under the beat, and sparkles on it.
                const sparkle = rnd[i] < 0.3 && bell > 0.3;
                const wave = 0.2 + 0.4 * (frac(ft[i] * 2 - t * 0.25) < 0.5 ? 1 : 0);
                set(i, sparkle ? WHITE : ICE, sparkle ? bell : wave * (0.4 + 0.6 * kick));
                break;
              }
              case Kind.Fir:
                set(i, rnd[i] < 0.5 ? BLUE : ICE, 0.15 + 0.45 * twinkle(i, 0.8) + 0.4 * kick);
                break;
              case Kind.Spinner:
                set(i, ICE, frac(ang[i] * 3 - t * 0.2) < 0.15 ? 0.5 + 0.5 * kick : 0.05 + 0.3 * kick);
                break;
              case Kind.PathArch:
                set(i, ICE, 0.2 + 0.8 * (pr.rank === bi % pr.count ? bell : 0));
                break;
              case Kind.TreeStar:
              case Kind.PoleStar:
                set(i, WHITE, 0.3 + 0.7 * bell);
                break;
              case Kind.Floods:
                set(i, DEEP_BLUE, 0.35 + 0.35 * kick);
                break;
              case Kind.LawnArches:
                set(i, BLUE, 0.25 + 0.75 * bell);
                break;
              default:
                set(i, BLUE, 0.15 + 0.6 * kick);
            }
          }
        }
        return;
      }

      case 'verse2': {
        // Gold and purple, swapping places in a wipe across the yard each bar.
        const a = bar % 2 ? GOLD : PURPLE;
        const b = bar % 2 ? PURPLE : GOLD;
        const edge = barP * 1.3 - 0.15;
        const bounce = Math.abs(frac(beat * 0.5) * 2 - 1); // up a beat, down a beat
        for (const pr of mains) {
          for (let i = pr.first; i < pr.end; i++) {
            const wipe = gx[i] < edge ? a : b;
            switch (pr.kind) {
              case Kind.BigTree:
                set(i, frac(fa[i] * 8 + beat * 0.25) < 0.5 ? GOLD : PURPLE, 0.5 + 0.5 * kick);
                break;
              case Kind.Screen: {
                const x = Math.round(fu[i] * (pr.cols - 1));
                const y = Math.round((1 - fv[i]) * (pr.rows - 1));
                set(i, frac((x + y) / 24 - beat * 0.5) < 0.5 ? GOLD : PURPLE, 0.35 + 0.65 * kick);
                break;
              }
              case Kind.GarageMatrix: {
                const cell = (Math.floor(fu[i] * 8) + Math.floor(fv[i] * 4) + bi) % 2;
                set(i, cell ? GOLD : PURPLE, 0.3 + 0.7 * (cell ? half : kick));
                break;
              }
              case Kind.Spinner:
                set(i, frac(ang[i] * 4 - beat * 0.5) < 0.5 ? GOLD : PURPLE, 0.5 + 0.5 * kick);
                break;
              case Kind.Fir:
                set(i, rnd[i] < 0.3 && eighth > 0.5 ? WHITE : wipe, 0.5 + 0.5 * eighth);
                break;
              case Kind.LawnArches:
                set(i, wipe, archOf(pr, i) === bi % pr.parts ? 0.25 + 0.75 * decay(bp * BEAT_S, 4) : 0.3);
                break;
              case Kind.PathArch:
                set(i, GOLD, 0.15 + 0.85 * (pr.rank === bi % pr.count ? decay(bp * BEAT_S, 3) : 0));
                break;
              case Kind.Pole:
                set(i, Math.abs(fv[i] - bounce) < 0.12 ? GOLD : PURPLE, Math.abs(fv[i] - bounce) < 0.12 ? 1 : 0.15);
                break;
              case Kind.TreeStar:
              case Kind.PoleStar:
                set(i, GOLD, 0.5 + 0.5 * half);
                break;
              case Kind.Floods:
                set(i, a, 0.3 + 0.2 * kick);
                break;
              default:
                set(i, wipe, 0.5 + 0.5 * kick);
            }
          }
        }
        return;
      }

      case 'fill': {
        // White over purple, which stays lit underneath, rising on the
        // eighths to the last chord's hit; held full while the chord rings.
        const under = 0.25;
        const roll = t >= LAST_CHORD_S ? 1 : eighth;
        for (const pr of whitened) {
          for (let i = pr.first; i < pr.end; i++) {
            switch (pr.kind) {
              case Kind.Screen:
              case Kind.GarageMatrix: {
                // Rings closing in on the middle, faster and faster.
                const r = Math.max(Math.abs(fu[i] - 0.5), Math.abs(fv[i] - 0.5)) * 2;
                if (frac(r + t * (1 + 3 * p)) < 0.15) set(i, WHITE, 0.3 + 0.7 * roll);
                else set(i, PURPLE, 0.12);
                break;
              }
              case Kind.Roofline:
              case Kind.Soffit:
              case Kind.Window: {
                const d = Math.abs(ft[i] - 0.5) * 2;
                if (Math.abs(d - (1 - p)) < 0.06) set(i, WHITE, 1);
                else set(i, PURPLE, under + 0.4 * roll * p);
                break;
              }
              case Kind.Spinner:
                if (frac(ang[i] * 2 - t * (0.5 + 3 * p)) < 0.06) set(i, WHITE, 1);
                else set(i, PURPLE, under);
                break;
              case Kind.PathArch:
                if ((pr.count - pr.rank) / pr.count <= p * 1.1) set(i, WHITE, 0.3 + 0.7 * roll);
                else set(i, PURPLE, under);
                break;
              case Kind.Floods:
              case Kind.Spots:
                set(i, WHITE, 0.1 + 0.8 * p * p);
                break;
              default:
                // Everything else fills with white from the ground up.
                if (fv[i] < p) set(i, WHITE, 0.3 + 0.7 * roll);
                else set(i, PURPLE, under);
            }
          }
        }
        hitOver(t - LAST_CHORD_S);
        return;
      }

      case 'ending': {
        // Snow, settling into the picture the show stops on: the house, the
        // tree and the wreaths in dim warm white, a star on the screen.
        const from = (now: Rgb, level: number, then: Rgb, rest: number): void => {
          mix(now, then, closing);
          put(at, level + (rest - level) * closing);
        };
        let at = 0;
        for (const pr of mains) {
          for (let i = pr.first; i < pr.end; i++) {
            at = i;
            switch (pr.kind) {
              case Kind.BigTree:
                from(rnd[i] < 0.3 ? WHITE : ICE, 0.12 + 0.88 * fall(i), WARM, 0.2 + 0.25 * (rnd[i] < 0.25 ? 1 : 0));
                break;
              case Kind.Screen: {
                // A five-point star's outline, turning slowly to upright.
                const star = starDistance(ang[i] + UPRIGHT + Math.min(0, t - CLOSE_TO_S) * 0.03, rad[i]) < 0.045;
                from(ICE, star ? 1 : 0.03, star ? GOLD : DEEP_BLUE, star ? 0.75 : 0.05);
                break;
              }
              case Kind.GarageMatrix: {
                const s = flake(pr, i, 0.3);
                from(s > 0 ? WHITE : DEEP_BLUE, s > 0 ? s : 0.06, s > 0 ? ICE : DEEP_BLUE, s > 0 ? 0.6 * s : 0.05);
                break;
              }
              case Kind.Roofline:
              case Kind.Soffit:
              case Kind.Corner:
              case Kind.Window:
                from(WARM, 0.55, WARM, 0.35);
                break;
              case Kind.Floods:
                from(DEEP_BLUE, 0.6, WARM, 0.16);
                break;
              case Kind.TreeStar:
                from(GOLD, 0.8, GOLD, 0.6);
                break;
              case Kind.PoleStar:
                from(GOLD, 0.8, GOLD, 0.3);
                break;
              case Kind.Fir:
                from(rnd[i] < 0.5 ? ICE : WHITE, 0.3 + 0.7 * twinkle(i, 1.2), WARM, 0.18 + 0.2 * twinkle(i, 0.6));
                break;
              default:
                from(ICE, 0.3 + 0.3 * (frac(along(pr, i) * 4 - t * 0.5) < 0.5 ? 1 : 0), WARM, 0.18);
            }
          }
        }
        // The last chord's white hit dies away into it.
        hitOver(t - LAST_CHORD_S);
        return;
      }
    }
  };
}
