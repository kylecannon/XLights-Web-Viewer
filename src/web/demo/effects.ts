// The demo show's lights, section by section, driven by the score (score.ts):
// the kick, snare, hat and roll envelopes, the beat and the bar. Rendered on
// the node positions the viewer's own loader builds, so each effect lands on
// the light it means. Every frame is a function of its number alone, so a
// range of frames renders the same wherever it is rendered (build.ts splits
// the sequence between workers).
//
// What the props do, by section:
//   Intro    warm white comes up; red and green twinkles on the mini trees
//   Verse    red, green and white: chases from the ends of the rooflines, a
//            two-colour spiral on the megatree, an equaliser on the big
//            matrix, the arches hopping, a pulse down the path's arches
//   Build    everything whitens with the roll; the big matrix counts in with
//            four blocks, one going out a beat
//   Drop     a white hit, then a rainbow pumping on the kick: ripples on the
//            big matrix, a turning wheel on the garage door
//   Break    ice and blue: snow on the matrices and the megatree, sparkles on
//            the bell
//   Verse 2  gold and purple, a wipe across the whole yard each bar
//   Build 2  white fills every prop from the ground up; rings close in on the
//            matrices
//   Drop 2   a white hit, then a colour a beat wiping across the yard:
//            turning wedges on the big matrix, a fast spiral on the megatree
//   Outro    snow and a turning star outline, then down to black
//
// Levels are fractions of full (255). The matrices show shapes and sweeps
// only: no names, no text, no digits.

import type { Layout } from '../../core/layout.ts';
import { makeRng, nodeGeometry } from '../../core/show-writer.ts';
import { BEAT_S, DROP_S, DROP2_S, lastHit, sectionAt, STEP_MS } from './score.ts';

type Rgb = readonly [number, number, number];

const RED: Rgb = [255, 20, 10];
const GREEN: Rgb = [20, 255, 40];
const WARM: Rgb = [255, 160, 60];
const GOLD: Rgb = [255, 170, 20];
const YELLOW: Rgb = [255, 200, 0];
const WHITE: Rgb = [255, 255, 255];
const ICE: Rgb = [140, 200, 255];
const BLUE: Rgb = [30, 80, 255];
const DEEP_BLUE: Rgb = [20, 50, 200];
const PURPLE: Rgb = [150, 20, 255];
// The drops' beat colours, in turn: magenta, cyan, amber, lime.
const BEAT_COLOURS: readonly Rgb[] = [
  [255, 0, 160],
  [0, 220, 255],
  [255, 170, 0],
  [120, 255, 0],
];

// The Outro dims to nothing between these two times.
export const FADE_FROM_S = 52.4;
export const FADE_TO_S = 55.9;

// Which prop a node belongs to.
export const Kind = {
  Roofline: 0,
  Soffit: 1,
  Corner: 2,
  Window: 3,
  GarageMatrix: 4,
  MegaMatrix: 5,
  Megatree: 6,
  TreeStar: 7,
  Spinner: 8,
  LawnArches: 9,
  PathArch: 10,
  Stake: 11,
  Pole: 12,
  PoleStar: 13,
  Minitree: 14,
  Fence: 15,
  Floods: 16,
  Other: 17,
} as const;
export type Kind = (typeof Kind)[keyof typeof Kind];

// By name prefix; "Demo Pole Star" before "Demo Pole".
const KIND_PREFIXES: readonly [string, Kind][] = [
  ['Demo Roofline', Kind.Roofline],
  ['Demo Soffit', Kind.Soffit],
  ['Demo Corner', Kind.Corner],
  ['Demo Window', Kind.Window],
  ['Demo Door', Kind.Window],
  ['Demo Garage Matrix', Kind.GarageMatrix],
  ['Demo Mega Matrix', Kind.MegaMatrix],
  ['Demo Megatree', Kind.Megatree],
  ['Demo Tree Star', Kind.TreeStar],
  ['Demo Spinner', Kind.Spinner],
  ['Demo Lawn Arches', Kind.LawnArches],
  ['Demo Path Arch', Kind.PathArch],
  ['Demo Stake', Kind.Stake],
  ['Demo Pole Star', Kind.PoleStar],
  ['Demo Pole', Kind.Pole],
  ['Demo Minitree', Kind.Minitree],
  ['Demo Fence', Kind.Fence],
  ['Demo Floods', Kind.Floods],
];

export function kindOf(name: string): Kind {
  for (const [prefix, k] of KIND_PREFIXES) if (name.startsWith(prefix)) return k;
  return Kind.Other;
}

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

const decay = (dt: number, k: number): number => (dt < 0 ? 0 : Math.exp(-dt * k));
const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x);
const frac = (x: number): number => x - Math.floor(x);

interface Prop {
  kind: Kind;
  first: number; // its nodes
  end: number;
  rank: number; // among the props of its kind, left to right
  count: number; // props of its kind
  arches: number; // arches in an Arches model, else 1
  cols: number; // a matrix's columns and rows, else 1
  rows: number;
}

// render(f, out): frame f's channels into out (all of them written).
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
      arches: span.displayAs === 'Arches' ? Math.max(1, attr('NumArches')) : 1,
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

  return (f: number, out: Uint8Array): void => {
    const t = (f * STEP_MS) / 1000;
    const sec = sectionAt(t);
    const beat = t / BEAT_S;
    const bi = Math.floor(beat + 1e-9);
    const bp = beat - bi; // 0..1 through the beat
    const p = (t - sec.start) / (sec.end - sec.start); // 0..1 through the section
    const kick = decay(t - lastHit(t, ['kick']), 6);
    const snare = decay(t - lastHit(t, ['snare']), 10);
    const hat = decay(t - lastHit(t, ['hat']), 18);
    const roll = decay(t - lastHit(t, ['roll']), 12);
    const bar = Math.floor(t / (4 * BEAT_S) + 1e-9);
    const barP = frac(t / (4 * BEAT_S) + 1e-9); // 0..1 through the bar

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
    const archOf = (pr: Prop, i: number): number => Math.floor(((i - pr.first) * pr.arches) / (pr.end - pr.first));
    const archUp = (pr: Prop, i: number): number => {
      const per = (pr.end - pr.first) / pr.arches;
      const a = ((i - pr.first) % per) / (per - 1);
      return Math.min(a, 1 - a) * 2;
    };
    // The white hit at the start of a drop, over whatever was put.
    const hitOver = (k: number): void => {
      if (k <= 0.02) return;
      for (const pr of props) {
        for (let i = pr.first; i < pr.end; i++) {
          const o = chan[i];
          out[o] = out[o] * (1 - k) + 255 * k;
          out[o + 1] = out[o + 1] * (1 - k) + 255 * k;
          out[o + 2] = out[o + 2] * (1 - k) + 255 * k;
        }
      }
    };

    out.fill(0);
    switch (sec.label) {
      case 'Intro': {
        const whole = Math.min(1, 0.3 + (0.7 * t) / 3);
        for (const pr of props) {
          for (let i = pr.first; i < pr.end; i++) {
            switch (pr.kind) {
              case Kind.Megatree:
                set(i, WARM, whole * (0.2 + 0.6 * Math.max(0, Math.sin(Math.PI * (fv[i] * 1.5 - t * 0.5)))));
                break;
              case Kind.Minitree:
                set(i, rnd[i] < 0.5 ? RED : GREEN, whole * (0.25 + 0.75 * twinkle(i, 1.4)));
                break;
              case Kind.MegaMatrix:
                set(i, GOLD, whole * (rad[i] < 0.45 + 0.08 * Math.sin(t * 3) ? 0.6 : 0.03));
                break;
              case Kind.GarageMatrix:
                set(i, WARM, whole * (Math.abs(fv[i] - frac(t * 0.3)) < 0.06 ? 0.8 : 0.04));
                break;
              case Kind.Roofline:
              case Kind.Soffit:
              case Kind.Window:
              case Kind.Corner: {
                // A brighter comet along each outline, over steady warm white.
                const d = frac(ft[i] - t * 0.3);
                set(i, WARM, whole * (0.4 + (d < 0.08 ? 0.6 * (1 - d / 0.08) : 0)));
                break;
              }
              case Kind.Spinner:
                set(i, WARM, whole * (frac(ang[i] - t * 0.25) < 0.1 ? 0.9 : 0.15));
                break;
              case Kind.TreeStar:
              case Kind.PoleStar:
                set(i, GOLD, whole * 0.8);
                break;
              case Kind.Floods:
                set(i, WARM, whole * 0.5);
                break;
              default:
                set(i, WARM, whole * 0.35);
            }
          }
        }
        return;
      }

      case 'Verse': {
        const alt = bar % 2 === 0;
        // Red at 4 s, green at 8 s, red again at 12 s.
        const rg = 0.5 + 0.5 * Math.cos((Math.PI * (t - sec.start)) / 4);
        // The snare lights one mini tree after another along each row.
        const snareN = Math.round(lastHit(t, ['snare']) / BEAT_S);
        for (const pr of props) {
          for (let i = pr.first; i < pr.end; i++) {
            switch (pr.kind) {
              case Kind.Megatree: {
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
              case Kind.MegaMatrix: {
                // An equaliser: sixteen columns on the kick, snare and hat.
                const c = Math.floor(fu[i] * 15.999);
                const lvl = [kick, snare, hat][c % 3] * (0.5 + 0.5 * Math.sin(c * 1.7 + bar));
                set(i, fv[i] < 0.5 ? GREEN : fv[i] < 0.8 ? YELLOW : RED, fv[i] <= 0.1 + 0.85 * lvl ? 1 : 0.03);
                break;
              }
              case Kind.GarageMatrix:
                // A bar rising each beat, red and green in turn.
                set(i, bi % 2 ? RED : GREEN, Math.abs(fv[i] - bp) < 0.12 ? 1 : 0.05);
                break;
              case Kind.Minitree: {
                const lit = pr.rank === snareN % pr.count;
                set(i, lit ? WHITE : rnd[i] < 0.5 ? RED : GREEN, lit ? 0.3 + 0.7 * snare : 0.35);
                break;
              }
              case Kind.Spinner:
                set(i, frac(ang[i] * 6 + beat * 0.5) < 0.5 ? RED : GREEN, 0.5 + 0.5 * kick);
                break;
              case Kind.LawnArches:
                set(i, alt ? RED : GREEN, archOf(pr, i) === bi % pr.arches ? 0.25 + 0.75 * decay(bp * BEAT_S, 4) : 0.25);
                break;
              case Kind.PathArch:
                // A pulse from the door to the street, an arch a beat.
                set(i, WHITE, 0.15 + 0.85 * (pr.rank === bi % pr.count ? decay(bp * BEAT_S, 3) : 0));
                break;
              case Kind.Stake:
                set(i, alt ? GREEN : RED, 0.3 + 0.7 * hat);
                break;
              case Kind.Pole:
                set(i, GREEN, fv[i] <= bp ? 0.9 : 0.1);
                break;
              case Kind.PoleStar:
              case Kind.TreeStar:
                set(i, RED, 0.4 + 0.6 * snare);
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

      case 'Build': {
        const firstBar = p < 0.5;
        // The second bar counts in with four blocks across the big matrix,
        // one going out a beat.
        const left = 4 - Math.max(0, Math.min(3, Math.floor((t - sec.start - 2) / BEAT_S + 1e-9)));
        // Nothing drops below this: the yard dims for the build, not out.
        const floor = 0.15;
        for (const pr of props) {
          for (let i = pr.first; i < pr.end; i++) {
            switch (pr.kind) {
              case Kind.Megatree:
                set(i, WHITE, fv[i] < p ? 0.3 + 0.7 * roll : floor);
                break;
              case Kind.Roofline:
              case Kind.Soffit: {
                // Two points closing on the middle.
                const d = Math.abs(ft[i] - 0.5) * 2;
                set(i, WHITE, Math.abs(d - (1 - p)) < 0.06 ? 1 : floor + 0.25 * roll * p);
                break;
              }
              case Kind.Corner:
              case Kind.Pole:
              case Kind.Stake:
                set(i, WHITE, fv[i] < p ? 0.3 + 0.7 * roll : floor);
                break;
              case Kind.MegaMatrix: {
                if (firstBar) {
                  set(i, WHITE, fv[i] < p * 2 ? 0.25 + 0.6 * roll : 0.12);
                } else {
                  // Four square blocks in the middle band, a gap between
                  // each; they go out from the right.
                  const slot = fu[i] * 4;
                  const k = Math.floor(slot);
                  const inBlock = Math.abs(frac(slot) - 0.5) < 0.36 && Math.abs(fv[i] - 0.5) < 0.3;
                  set(i, WHITE, inBlock && k < left ? 0.85 + 0.15 * roll : 0.02);
                }
                break;
              }
              case Kind.GarageMatrix:
                // Lines closing on the middle from the top and the bottom.
                set(i, WHITE, Math.abs(Math.abs(fv[i] - 0.5) * 2 - (1 - p)) < 0.1 ? 0.9 : 0.12);
                break;
              case Kind.Minitree:
                set(i, ICE, rnd[i] < 0.15 + 0.6 * p && twinkle(i, 4) > 0.5 ? 1 : 0.3);
                break;
              case Kind.Spinner:
                // One arm, spinning faster and faster.
                set(i, WHITE, frac(ang[i] - t * (0.5 + 3 * p)) < 0.06 ? 1 : floor);
                break;
              case Kind.PathArch:
                set(i, WHITE, (pr.rank + 1) / pr.count <= p * 1.1 ? 0.3 + 0.7 * roll : floor);
                break;
              case Kind.Floods:
                set(i, WHITE, 0.1 + 0.8 * p * p);
                break;
              default:
                set(i, WHITE, floor + 0.8 * roll * p);
            }
          }
        }
        return;
      }

      case 'Drop':
      case 'Drop 2': {
        const second = sec.label === 'Drop 2';
        const c = BEAT_COLOURS[bi % 4];
        const before = BEAT_COLOURS[(bi + 3) % 4];
        const reach = Math.min(1, bp * 2); // up the arches over the first half beat
        // Drop 2: each beat's colour wipes across the yard from the left.
        const edge = bp * 1.6 - 0.2;
        for (const pr of props) {
          for (let i = pr.first; i < pr.end; i++) {
            const wiped = gx[i] < edge;
            switch (pr.kind) {
              case Kind.Megatree:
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
                  put(i, 0.6 + 0.4 * hat);
                }
                break;
              }
              case Kind.MegaMatrix: {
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
                  // Twelve bars on the hats, each its own colour.
                  const k = Math.floor(fu[i] * 11.999);
                  const top = 0.15 + 0.8 * hat * (0.5 + 0.5 * Math.sin(k * 2.3 + bi));
                  hue(k / 12);
                  put(i, fv[i] <= top ? 1 : 0.04);
                } else {
                  // A colour wheel turning, a bright hand round once a beat.
                  hue(ang[i] - t * 0.2);
                  put(i, frac(ang[i] - bp) < 0.12 ? 1 : 0.3);
                }
                break;
              }
              case Kind.Minitree: {
                const eighth = Math.floor(beat * 2 + 1e-9);
                if (second) set(i, wiped ? c : before, 0.5 + 0.5 * hat);
                else set(i, (eighth + (rnd[i] < 0.5 ? 1 : 0)) % 2 ? c : WHITE, 0.4 + 0.6 * hat);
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
                // Down the path from the door: a beat (Drop), an eighth (Drop 2).
                const step = second ? Math.floor(beat * 2 + 1e-9) : bi;
                set(i, second ? WHITE : c, pr.rank === step % pr.count ? 1 : 0.15);
                break;
              }
              case Kind.Pole:
                set(i, hat > 0.5 ? WHITE : c, hat > 0.5 ? 1 : 0.15);
                break;
              case Kind.Stake:
              case Kind.Fence:
                set(i, second && !wiped ? before : c, 0.3 + 0.7 * hat);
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
        hitOver(decay(t - (second ? DROP2_S : DROP_S), 2.5));
        return;
      }

      case 'Break': {
        const bell = decay(bp * BEAT_S, 5);
        for (const pr of props) {
          for (let i = pr.first; i < pr.end; i++) {
            switch (pr.kind) {
              case Kind.Megatree:
                set(i, fall(i) ? WHITE : BLUE, fall(i) ? 1 : 0.18);
                break;
              case Kind.MegaMatrix:
              case Kind.GarageMatrix: {
                const s = flake(pr, i, 0.35);
                set(i, s > 0 ? WHITE : DEEP_BLUE, s > 0 ? s : 0.08);
                break;
              }
              case Kind.Roofline:
              case Kind.Soffit:
              case Kind.Corner:
              case Kind.Window: {
                // A slow wave of ice, and sparkles on the bell.
                const sparkle = rnd[i] < 0.12 && bell > 0.3;
                set(i, sparkle ? WHITE : ICE, sparkle ? bell : 0.2 + 0.4 * (frac(ft[i] * 2 - t * 0.25) < 0.5 ? 1 : 0));
                break;
              }
              case Kind.Minitree:
                set(i, rnd[i] < 0.5 ? BLUE : ICE, 0.2 + 0.8 * twinkle(i, 0.8));
                break;
              case Kind.Spinner:
                set(i, ICE, frac(ang[i] * 3 - t * 0.2) < 0.15 ? 0.9 : 0.1);
                break;
              case Kind.PathArch:
                set(i, ICE, 0.2 + 0.8 * (pr.rank === bi % pr.count ? bell : 0));
                break;
              case Kind.TreeStar:
              case Kind.PoleStar:
                set(i, WHITE, 0.3 + 0.7 * bell);
                break;
              case Kind.Floods:
                set(i, DEEP_BLUE, 0.6);
                break;
              case Kind.LawnArches:
                set(i, BLUE, 0.3 + 0.4 * bell);
                break;
              default:
                set(i, BLUE, 0.3);
            }
          }
        }
        return;
      }

      case 'Verse 2': {
        // Gold and purple, swapping places in a wipe across the yard each bar.
        const a = bar % 2 ? GOLD : PURPLE;
        const b = bar % 2 ? PURPLE : GOLD;
        const edge = barP * 1.3 - 0.15;
        const bounce = Math.abs(frac(beat * 0.5) * 2 - 1); // up a beat, down a beat
        for (const pr of props) {
          for (let i = pr.first; i < pr.end; i++) {
            const wipe = gx[i] < edge ? a : b;
            switch (pr.kind) {
              case Kind.Megatree:
                set(i, frac(fa[i] * 8 + beat * 0.25) < 0.5 ? GOLD : PURPLE, 0.5 + 0.5 * kick);
                break;
              case Kind.MegaMatrix: {
                const x = Math.round(fu[i] * (pr.cols - 1));
                const y = Math.round((1 - fv[i]) * (pr.rows - 1));
                set(i, frac((x + y) / 24 - beat * 0.5) < 0.5 ? GOLD : PURPLE, 0.35 + 0.65 * kick);
                break;
              }
              case Kind.GarageMatrix: {
                const cell = (Math.floor(fu[i] * 8) + Math.floor(fv[i] * 4) + bi) % 2;
                set(i, cell ? GOLD : PURPLE, 0.3 + 0.7 * (cell ? snare : kick));
                break;
              }
              case Kind.Spinner:
                set(i, frac(ang[i] * 4 - beat * 0.5) < 0.5 ? GOLD : PURPLE, 0.5 + 0.5 * kick);
                break;
              case Kind.Minitree:
                set(i, rnd[i] < 0.3 && hat > 0.5 ? WHITE : wipe, 0.5 + 0.5 * hat);
                break;
              case Kind.LawnArches:
                set(i, wipe, archOf(pr, i) === bi % pr.arches ? 0.25 + 0.75 * decay(bp * BEAT_S, 4) : 0.3);
                break;
              case Kind.PathArch:
                set(i, GOLD, 0.15 + 0.85 * (pr.rank === bi % pr.count ? decay(bp * BEAT_S, 3) : 0));
                break;
              case Kind.Pole:
                set(i, Math.abs(fv[i] - bounce) < 0.12 ? GOLD : PURPLE, Math.abs(fv[i] - bounce) < 0.12 ? 1 : 0.15);
                break;
              case Kind.TreeStar:
              case Kind.PoleStar:
                set(i, GOLD, 0.5 + 0.5 * snare);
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

      case 'Build 2': {
        // White over the second verse's purple, which stays lit underneath.
        const under = 0.25;
        for (const pr of props) {
          for (let i = pr.first; i < pr.end; i++) {
            switch (pr.kind) {
              case Kind.MegaMatrix:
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
                set(i, WHITE, 0.1 + 0.8 * p * p);
                break;
              default:
                // Everything else fills with white from the ground up.
                if (fv[i] < p) set(i, WHITE, 0.3 + 0.7 * roll);
                else set(i, PURPLE, under);
            }
          }
        }
        return;
      }

      case 'Outro': {
        // Down to black from FADE_FROM_S to FADE_TO_S, slowly at first.
        const x = clamp01((t - FADE_FROM_S) / (FADE_TO_S - FADE_FROM_S));
        const fade = 1 - x * x;
        for (const pr of props) {
          for (let i = pr.first; i < pr.end; i++) {
            switch (pr.kind) {
              case Kind.Megatree:
                set(i, rnd[i] < 0.3 ? WHITE : ICE, fade * (0.12 + 0.88 * fall(i)));
                break;
              case Kind.MegaMatrix: {
                // A five-point star's outline, turning slowly.
                set(i, ICE, fade * (starDistance(ang[i] + t * 0.03, rad[i]) < 0.045 ? 1 : 0.03));
                break;
              }
              case Kind.GarageMatrix: {
                const s = flake(pr, i, 0.3);
                set(i, s > 0 ? WHITE : DEEP_BLUE, fade * (s > 0 ? s : 0.06));
                break;
              }
              case Kind.Roofline:
              case Kind.Soffit:
              case Kind.Corner:
              case Kind.Window:
                set(i, WARM, fade * 0.55);
                break;
              case Kind.Floods:
                set(i, DEEP_BLUE, fade * 0.6);
                break;
              case Kind.TreeStar:
              case Kind.PoleStar:
                set(i, GOLD, fade * 0.8);
                break;
              case Kind.Minitree:
                set(i, rnd[i] < 0.5 ? ICE : WHITE, fade * (0.3 + 0.7 * twinkle(i, 1.2)));
                break;
              default:
                set(i, ICE, fade * (0.3 + 0.3 * (frac(along(pr, i) * 4 - t * 0.5) < 0.5 ? 1 : 0)));
            }
          }
        }
        return;
      }
    }
  };
}
