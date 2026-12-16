// The demo show's lights, section by section, driven by the score (score.ts):
// the kick, snare, hat and roll envelopes, the beat and the bar. Rendered on
// the node positions the viewer's own loader builds, so each effect lands on
// the light it means.
//
// Levels are fractions of full (255).

import type { Layout } from '../../core/layout.ts';
import { makeRng, nodeGeometry } from '../../core/show-writer.ts';
import { BEAT_S, DROP_S, lastHit, sectionAt, STEP_MS } from './score.ts';

type Rgb = readonly [number, number, number];

const RED: Rgb = [255, 20, 10];
const GREEN: Rgb = [20, 255, 40];
const WARM: Rgb = [255, 160, 60];
const GOLD: Rgb = [255, 170, 20];
const YELLOW: Rgb = [255, 200, 0];
const WHITE: Rgb = [255, 255, 255];
const ICE: Rgb = [140, 200, 255];
const DEEP_BLUE: Rgb = [20, 60, 255];
// The Drop's beat colours, in turn: magenta, cyan, amber, lime.
const BEAT_COLOURS: readonly Rgb[] = [
  [255, 0, 160],
  [0, 220, 255],
  [255, 170, 0],
  [120, 255, 0],
];

// The Outro dims to nothing between these two times.
export const FADE_FROM_S = 28.4;
export const FADE_TO_S = 31.9;

// Which prop a node belongs to.
const Kind = {
  Megatree: 0,
  Roofline: 1,
  Eaves: 2,
  Arches: 3,
  Matrix: 4,
  Window: 5,
  Minitree: 6,
  Floods: 7,
  Other: 8,
} as const;
type Kind = (typeof Kind)[keyof typeof Kind];

function kindOf(name: string): Kind {
  if (name === 'Demo Megatree') return Kind.Megatree;
  if (name === 'Demo Roofline') return Kind.Roofline;
  if (name === 'Demo Eaves') return Kind.Eaves;
  if (name === 'Demo Arches') return Kind.Arches;
  if (name === 'Demo Matrix') return Kind.Matrix;
  if (name.startsWith('Demo Window')) return Kind.Window;
  if (name.startsWith('Demo Minitree')) return Kind.Minitree;
  if (name === 'Demo Floods') return Kind.Floods;
  return Kind.Other;
}

// 5 x 7 digits for the Build's countdown, drawn three times their size.
const DIGITS: Record<number, string[]> = {
  4: ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  3: ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  2: ['01110', '10001', '00001', '00010', '00100', '01000', '11111'],
  1: ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
};
const MATRIX_W = 40;
const MATRIX_H = 24;

function hsv(h: number, s: number, v: number): Rgb {
  h = ((h % 1) + 1) % 1;
  const i = Math.floor(h * 6);
  const f = h * 6 - i;
  const p = v * (1 - s);
  const q = v * (1 - f * s);
  const t = v * (1 - (1 - f) * s);
  const [r, g, b] = [[v, t, p], [q, v, p], [p, v, t], [p, q, v], [t, p, v], [v, p, q]][i % 6];
  return [r * 255, g * 255, b * 255];
}

const decay = (dt: number, k: number): number => (dt < 0 ? 0 : Math.exp(-dt * k));
const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x);

// render(f, out): frame f's channels into out (all of them written).
export function demoEffects(layout: Layout): (f: number, out: Uint8Array) => void {
  const g = nodeGeometry(layout);
  const n = g.count;
  const kind = new Uint8Array(n);
  const idx = new Uint16Array(n); // index within the prop
  const rnd = new Float32Array(n); // a random number per node, 0..1
  const rng = makeRng(11);
  for (const m of g.models) {
    const k = kindOf(m.name);
    for (let i = m.first; i < m.end; i++) {
      kind[i] = k;
      idx[i] = i - m.first;
      rnd[i] = rng();
    }
  }
  const { chan, fu, fv, ft, fa } = g;

  return (f: number, out: Uint8Array): void => {
    out.fill(0);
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

    const twinkle = (i: number, speed: number): number => {
      const ph = Math.sin(2 * Math.PI * ((t * speed) / (0.7 + 1.5 * rnd[i]) + rnd[i] * 7));
      return ph > 0 ? ph * ph * ph : 0;
    };
    const set = (i: number, c: Rgb, l: number): void => {
      const o = chan[i];
      const k = clamp01(l);
      out[o] = Math.min(255, c[0] * k);
      out[o + 1] = Math.min(255, c[1] * k);
      out[o + 2] = Math.min(255, c[2] * k);
    };

    switch (sec.label) {
      case 'Intro': {
        const whole = Math.min(1, 0.35 + (0.65 * t) / 2);
        for (let i = 0; i < n; i++) {
          switch (kind[i]) {
            case Kind.Megatree: {
              const band = Math.max(0, Math.sin(Math.PI * (fv[i] * 1.2 - t * 0.5)));
              set(i, WARM, whole * (0.25 + 0.55 * band + 0.4 * twinkle(i, 1)));
              break;
            }
            case Kind.Minitree:
              set(i, rnd[i] < 0.5 ? RED : GREEN, whole * (0.3 + 0.7 * twinkle(i, 1.4)));
              break;
            case Kind.Matrix: {
              const d = Math.hypot(fu[i] - 0.5, (fv[i] - 0.5) * 0.6);
              set(i, GOLD, whole * (d < 0.22 ? 0.6 + 0.3 * Math.sin(t * 3) : 0.04));
              break;
            }
            case Kind.Window:
              set(i, WARM, whole * 0.7);
              break;
            case Kind.Floods:
              set(i, WARM, whole * 0.5);
              break;
            default:
              set(i, WARM, whole * (0.45 + 0.35 * twinkle(i, 0.6)));
          }
        }
        return;
      }

      case 'Verse': {
        const alt = bar % 2 === 0;
        // Red at 4 s, green at 8 s, red again at 12 s.
        const rg = 0.5 + 0.5 * Math.cos((Math.PI * (t - sec.start)) / 4);
        const flood: Rgb = [RED[0] * rg + GREEN[0] * (1 - rg), RED[1] * rg + GREEN[1] * (1 - rg), RED[2] * rg + GREEN[2] * (1 - rg)];
        for (let i = 0; i < n; i++) {
          switch (kind[i]) {
            case Kind.Megatree: {
              // Two bands of each colour round the tree, half a turn a beat.
              let q = (fa[i] * 2 + fv[i] * 1.2 - beat) % 1;
              if (q < 0) q += 1;
              set(i, q < 0.5 ? RED : GREEN, 0.55 + 0.45 * kick);
              break;
            }
            case Kind.Roofline:
            case Kind.Eaves: {
              // From the corners to the middle, once a beat.
              const d = Math.abs(ft[i] - 0.5) * 2;
              const q = (d * 3 + beat) % 1;
              set(i, Math.floor(d * 6) % 2 ? RED : WHITE, q < 0.35 ? 1 - q / 0.35 : 0.08);
              break;
            }
            case Kind.Arches: {
              const arch = Math.floor(idx[i] / 30);
              set(i, alt ? RED : GREEN, arch === bi % 4 ? 0.25 + 0.75 * decay(bp * BEAT_S, 4) : 0.25);
              break;
            }
            case Kind.Matrix: {
              // An equaliser: ten columns on the kick, snare and hat.
              const col = Math.floor(fu[i] * 9.999);
              const lvl = [kick, snare, hat][col % 3] * (0.5 + 0.5 * Math.sin(col * 1.7 + bar));
              const top = 0.15 + 0.8 * lvl;
              const c = fv[i] < 0.5 ? GREEN : fv[i] < 0.8 ? YELLOW : RED;
              set(i, c, fv[i] <= top ? 1 : 0.03);
              break;
            }
            case Kind.Minitree:
              set(i, WHITE, 0.15 + 0.85 * snare);
              break;
            case Kind.Window:
              set(i, WARM, 0.35 + 0.65 * kick);
              break;
            case Kind.Floods:
              set(i, flood, 0.3 + 0.15 * kick);
              break;
          }
        }
        return;
      }

      case 'Build': {
        const firstBar = p < 0.5;
        // The second bar counts down 4 3 2 1, a number a beat.
        const glyph = DIGITS[4 - Math.max(0, Math.min(3, Math.floor((t - sec.start - 2) / BEAT_S + 1e-9)))];
        for (let i = 0; i < n; i++) {
          switch (kind[i]) {
            case Kind.Megatree:
              set(i, WHITE, fv[i] < p ? 0.3 + 0.7 * roll : 0.12);
              break;
            case Kind.Roofline:
            case Kind.Eaves: {
              // Two points closing on the middle.
              const d = Math.abs(ft[i] - 0.5) * 2;
              set(i, WHITE, Math.abs(d - (1 - p)) < (kind[i] === Kind.Roofline ? 0.06 : 0.08) ? 1 : 0.04);
              break;
            }
            case Kind.Arches:
              set(i, WHITE, 0.25 + 0.75 * roll * p);
              break;
            case Kind.Matrix: {
              if (firstBar) {
                set(i, WHITE, fv[i] < p * 2 ? 0.25 + 0.6 * roll : 0.02);
              } else {
                const x = Math.round(fu[i] * (MATRIX_W - 1));
                const y = Math.round((1 - fv[i]) * (MATRIX_H - 1));
                const gx = Math.floor((x - 12) / 3);
                const gy = Math.floor((y - 1) / 3);
                const on = gx >= 0 && gx < 5 && gy >= 0 && gy < 7 && glyph[gy][gx] === '1';
                set(i, WHITE, on ? 0.85 + 0.15 * roll : 0.02);
              }
              break;
            }
            case Kind.Minitree:
              set(i, ICE, rnd[i] < 0.15 + 0.6 * p && twinkle(i, 4) > 0.5 ? 1 : 0.02);
              break;
            case Kind.Window:
              set(i, WARM, 0.1);
              break;
            case Kind.Floods:
              set(i, WHITE, 0.1 + 0.8 * p * p);
              break;
          }
        }
        return;
      }

      case 'Drop': {
        const hit = decay(t - DROP_S, 2.5);
        const col = BEAT_COLOURS[bi % 4];
        const reach = Math.min(1, bp * 2); // up the arches over the first half beat
        for (let i = 0; i < n; i++) {
          let c: Rgb = WHITE;
          let l = 0;
          switch (kind[i]) {
            case Kind.Megatree:
              c = hsv(fa[i] + fv[i] * 0.3 - t * 0.35, 1, 1);
              l = 0.45 + 0.55 * kick;
              break;
            case Kind.Roofline:
            case Kind.Eaves: {
              const d = Math.abs(ft[i] - 0.5) * 2;
              c = hsv(d * 1.5 - t * 1.2, 1, 1);
              l = 0.6 + 0.4 * hat;
              break;
            }
            case Kind.Arches: {
              const along = (idx[i] % 30) / 29;
              const fromFoot = Math.min(along, 1 - along) * 2; // 0 at the feet, 1 at the top
              c = col;
              l = 0.45 + 0.55 * Math.max(kick, fromFoot <= reach ? 0.6 : 0);
              break;
            }
            case Kind.Matrix: {
              const u = fu[i];
              const v = fv[i];
              const d = Math.hypot(u - 0.5, (v - 0.5) * 0.6);
              if (Math.abs(d - bp * 0.7) < 0.06) {
                c = WHITE;
                l = 1;
              } else {
                const plasma = (Math.sin(u * 5 + t * 1.3) + Math.sin(v * 4 - t) + Math.sin((u + v) * 3 + t * 0.7)) / 6;
                c = hsv(plasma + t * 0.1, 1, 1);
                l = 0.12 + 0.2 * kick;
              }
              break;
            }
            case Kind.Minitree: {
              const eighth = Math.floor(beat * 2 + 1e-9);
              c = (eighth + (rnd[i] < 0.5 ? 1 : 0)) % 2 ? col : WHITE;
              l = 0.4 + 0.6 * hat;
              break;
            }
            case Kind.Window:
              l = 0.1 + 0.9 * hat * (bp > 0.4 ? 1 : 0.2);
              break;
            case Kind.Floods:
              c = col;
              l = 0.25 + 0.4 * kick;
              break;
          }
          if (hit > 0.02) {
            const k = clamp01(l);
            set(i, [c[0] * k * (1 - hit) + 255 * hit, c[1] * k * (1 - hit) + 255 * hit, c[2] * k * (1 - hit) + 255 * hit], 1);
          } else set(i, c, l);
        }
        return;
      }

      case 'Outro': {
        // Down to black from 28.4 s to 31.9 s, slowly at first.
        const x = clamp01((t - FADE_FROM_S) / (FADE_TO_S - FADE_FROM_S));
        const fade = 1 - x * x;
        for (let i = 0; i < n; i++) {
          switch (kind[i]) {
            case Kind.Megatree: {
              let fall = (fv[i] + t * 0.6 + rnd[i] * 3) % 1;
              if (fall < 0) fall += 1;
              set(i, rnd[i] < 0.3 ? WHITE : ICE, fade * (0.12 + (fall < 0.08 ? 0.88 : 0)));
              break;
            }
            case Kind.Matrix: {
              // A five-point star's outline, turning.
              const dx = (fu[i] - 0.5) * 1.6;
              const dy = fv[i] - 0.5;
              const ang = Math.atan2(dy, dx);
              const r = Math.hypot(dx, dy);
              const edge = 0.28 + 0.12 * Math.cos(ang * 5 + t);
              set(i, hsv(0.58 + 0.05 * Math.sin(t), 0.6, 1), fade * (Math.abs(r - edge) < 0.035 ? 1 : 0.03));
              break;
            }
            case Kind.Floods:
              set(i, DEEP_BLUE, fade * 0.6);
              break;
            default:
              set(i, rnd[i] < 0.5 ? ICE : WHITE, fade * (0.3 + 0.7 * twinkle(i, 1.2)));
          }
        }
        return;
      }
    }
  };
}
