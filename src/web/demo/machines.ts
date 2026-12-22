// The demo show's channels that are not lights, on the same timing map as the
// lights (effects.ts): the eight moving heads, the singer, the bells, the
// snowman, the floodlights on the house, the pictures, the footlights and the
// meter on the garage wall. As there, a frame is a function of its number alone.
//
//   the heads    swing with the bars and fan out in the choruses, cross over
//                the star and the house, open wide in the fill and close on the
//                last chord, all white
//   the singer   sings the tune, a mouth shape to each syllable (song.ts), sways
//                over eight bars, nods on the beat and looks at the big tree and
//                back at the street
//   the bells    swing a second each way all through; the snowman waves in the
//                choruses and in every fourth bar of a verse
//   the house    uplights and a glow behind the wreath in the part's colour;
//                Santa's shadow passes in Verse 2 and Chorus 2
//
// A head's lean is degrees off straight up, to the right.
//
// A servo's channels are never both 0: xLights reads 0 as "stay where you
// are", so a seek would show something else than playing up to the same frame.

import type { Layout } from '../../core/layout.ts';
import { BEAT_COLOURS, BLUE, clamp01, decay, fadeAt, GOLD, GREEN, ICE, PURPLE, RED, WARM, WHITE } from './effects.ts';
import type { Rgb } from './effects.ts';
import { BEAT_S, beatAt, beatTime, CHORUS_SYLLABLES, LAST_CHORD_S, sectionAt, sinceBeat, SPANS, spanAt, STEP_MS, VERSE_SYLLABLES } from './song.ts';

const smooth = (x: number): number => x * x * (3 - 2 * x);

// How far the singer's mouth is open, 0 to 1, `at` eighths into a verse or
// chorus: open in a sixteenth of a bar at each syllable, longer notes wider, and
// closing over the last of it, two beats at most.
export function mouth(syllables: readonly number[], at: number): number {
  let k = syllables.length - 1;
  while (k >= 0 && syllables[k] > at + 1e-6) k--;
  if (k < 0) return 0;
  const from = syllables[k];
  const long = Math.min((syllables[k + 1] ?? from + 4) - from, 4);
  const since = Math.max(0, at - from);
  const gone = since / long;
  const opening = Math.sin((Math.PI / 2) * Math.min(1, since / 0.25));
  return opening * (gone < 0.6 ? 1 : Math.max(0, 1 - (gone - 0.6) / 0.4)) * (long >= 2 ? 1 : 0.75);
}

// The song after the last chord is its tail.
const SUNG_TO_S = 99.7;

// ------------------------------------------------------------------ the heads

// The roof's four, left to right, the garage's two and the tree's two.
export const HEAD_NAMES: readonly string[] = ['Roof Head 1', 'Roof Head 2', 'Roof Head 3', 'Roof Head 4', 'Singer Head 1', 'Singer Head 2', 'Tree Head 1', 'Tree Head 2'].map((n) => `Demo ${n}`);

export interface HeadPose {
  lean: number;
  level: number; // 0..1
  colour: Rgb;
}

interface Moment {
  t: number;
  beat: number;
  bi: number; // whole beats
  kick: number;
  half: number;
}

// What the heads do in SPANS[k] at a moment, which may lie past its end
// (headPoses).
function posesIn(k: number, m: Moment): HeadPose[] {
  const { part, start } = SPANS[k];
  const { t, beat, bi, kick, half } = m;
  const c = BEAT_COLOURS[bi % 4];
  const next = BEAT_COLOURS[(bi + 1) % 4];
  const sway = Math.sin((Math.PI * beat) / 4); // two bars there and back
  const roof = (leans: readonly number[], colours: readonly Rgb[], levels: number | readonly number[]): HeadPose[] =>
    leans.map((lean, i) => ({ lean, level: typeof levels === 'number' ? levels : levels[i], colour: colours[i % colours.length] }));
  // A pair, the right one mirroring the left.
  const pair = (lean: number, level: number, left: Rgb, right: Rgb = left): HeadPose[] => [
    { lean, level, colour: left },
    { lean: -lean, level, colour: right },
  ];
  switch (part) {
    case 'intro': {
      const up = 0.35 * clamp01((t - 2) / 2);
      return [...roof([0, 0, 0, 0], [WARM], up), ...pair(0, 0, WARM), ...pair(15, up, WARM)];
    }
    case 'verse':
      return [...roof([-8, 8, -8, 8].map((v) => v + 6 * sway), [RED, GREEN], 0.3 + 0.15 * half), ...pair(10 + 8 * sway, 0.35, GREEN, RED), ...pair(15, 0, WARM)];
    case 'chorus': {
      const a = 32 + 22 * sway;
      return [...roof([a, 0.45 * a, -0.45 * a, -a], [c, next], 0.65 + 0.35 * kick), ...pair(-(18 + 16 * sway), 0.6 + 0.4 * kick, next), ...pair(15 + 9 * sway, 0.5 + 0.4 * kick, next)];
    }
    case 'verse2': {
      // The outer pair and the inner take turns, gold and purple, each half bar.
      // The garage's pair crosses over at each, in half a beat.
      const halfBar = Math.floor(beat / 2 + 1e-9);
      const on = halfBar % 2 === 1;
      const [a, b] = on ? [0.8, 0.12] : [0.12, 0.8];
      const across = 24 * (2 * smooth(clamp01((beat - 2 * halfBar) / 0.5)) - 1);
      return [...roof([34, -20, 20, -34], [GOLD, PURPLE], [a, b, b, a]), ...pair(on ? across : -across, 0.6, GOLD, PURPLE), ...pair(15, 0.45, on ? GOLD : PURPLE)];
    }
    case 'chorus2': {
      const a = 38 * Math.sin((Math.PI * beat) / 2);
      return [...roof([a, -a, a, -a], [c, BEAT_COLOURS[(bi + 3) % 4]], 1), ...pair(30 * Math.sin(Math.PI * beat), 0.5 + 0.5 * kick, WHITE), ...pair(15 + 12 * Math.cos((Math.PI * beat) / 2), 0.8, next)];
    }
    case 'verse3':
      return [...roof([-14, -5, 5, 14].map((v) => v + 3 * sway), [ICE, BLUE], 0.4), ...pair(4, 0.3, ICE), ...pair(15, 0.35, ICE)];
    case 'fill': {
      // Wide open, closing over the house until the last chord.
      const p = clamp01((t - start) / (LAST_CHORD_S - start));
      const e = smooth(p);
      const from = [-70, -48, 48, 70];
      return [...roof([30, 23, -23, -30].map((to, i) => from[i] + (to - from[i]) * e), [WHITE], 0.35 + 0.65 * p), ...pair(-60 + 60 * e, 0.3 + 0.7 * p, WHITE), ...pair(-45 + 60 * e, 0.3 + 0.7 * p, WHITE)];
    }
    case 'ending':
      return [...roof([30, 23, -23, -30], [ICE], 0.5 * clamp01(1 - (t - start) / 1.6)), ...pair(0, 0, ICE), ...pair(15, 0, ICE)];
  }
}

// The heads at t. Over a part's first beat they turn from where the part before
// would have them to where they belong: some would jump 70 degrees in a frame.
export function headPoses(t: number): HeadPose[] {
  const beat = Math.max(0, beatAt(t));
  const m: Moment = { t, beat, bi: Math.floor(beat + 1e-9), kick: decay(sinceBeat(t), 6), half: decay(sinceBeat(t, 2), 6) };
  const k = spanAt(t);
  const now = posesIn(k, m);
  const e = (t - SPANS[k].start) / BEAT_S;
  if (k === 0 || e >= 1) return now;
  const before = posesIn(k - 1, m);
  return now.map((h, i) => ({ ...h, lean: before[i].lean + (h.lean - before[i].lean) * smooth(clamp01(e)) }));
}

// ------------------------------------------------------------------ bar by bar

// Something each bar has its own amount of, turning from the last bar's to this
// one's over its first beat.
function barTurn(beat: number, of: (bar: number) => number): number {
  const bar = Math.floor(beat / 4 + 1e-9);
  const before = bar > 0 ? of(bar - 1) : of(0);
  return before + (of(bar) - before) * smooth(clamp01(beat - 4 * bar));
}

function snowmanWaves(bar: number): number {
  const { part } = SPANS[spanAt(beatTime(4 * bar))];
  return part === 'intro' ? 0 : part.startsWith('verse') ? Number(bar % 4 === 3) : 1;
}

// The singer's eyes: two bars at the tree, two at the street, two at the
// screen, two at the street.
const singerLooks = (bar: number): number => [-1, -1, 0, 0, 1, 1, 0, 0][bar % 8];

// ------------------------------------------------------------------ the channels

// render(f, out): writes frame f's channels of the models above into out, and
// touches no others.
export function demoMachines(layout: Layout): (f: number, out: Uint8Array) => void {
  const starts = new Map(layout.models.map((m) => [m.name, m.startChannel]));
  const at = (name: string): number => {
    const c = starts.get(`Demo ${name}`);
    if (c === undefined) throw new Error(`the demo has no "Demo ${name}"`);
    return c;
  };
  const heads = HEAD_NAMES.map((n) => at(n.slice('Demo '.length)));
  const uplights = [1, 2, 3, 4, 5].map((k) => at(`House Uplight ${k}`));
  const singer = at('Singer');
  const halo = at('Singer Halo');
  const footlights = at('Singer Footlights');
  const wash = at('House Wall Wash');
  const room = at('House Living Room');
  const santa = at('House Santa');
  const board = at('Roof Sign Board');
  const words = at('Roof Sign Text');
  const bells = at('Bells');
  const snowman = at('Garden Snowman');
  const meter = at('Garage Meter');

  return (f, out) => {
    const t = ((f + 0.5) * STEP_MS) / 1000;
    const { part, start } = SPANS[spanAt(t)];
    const into = t - start;
    const beat = Math.max(0, beatAt(t));
    const bi = Math.floor(beat + 1e-9);
    const bar = Math.floor(beat / 4 + 1e-9);
    const kick = decay(sinceBeat(t), 6);
    const half = decay(sinceBeat(t, 2), 6);
    const eighth = decay(sinceBeat(t, 0.5), 14);
    const fade = fadeAt(t);
    const c = BEAT_COLOURS[bi % 4];
    const word = (o: number, v: number): void => {
      const x = Math.max(1, Math.min(65535, Math.round(v)));
      out[o] = x >> 8;
      out[o + 1] = x & 255;
    };
    const rgb = (o: number, colour: Rgb, level: number): void => {
      for (let k = 0; k < 3; k++) out[o + k] = colour[k] * clamp01(level);
    };

    // The heads: pan 0 has a beam lean in the plane of the house's front, tilt
    // 90 is straight up. Channels: pan, tilt, dimmer, shutter, red, green, blue.
    headPoses(t).forEach(({ lean, level, colour }, k) => {
      const o = heads[k];
      word(o, 0);
      word(o + 2, ((90 - lean) / 180) * 65535);
      out[o + 4] = 255 * clamp01(level) * fade;
      out[o + 5] = level > 0.01 ? 255 : 0;
      rgb(o + 6, colour, 1);
    });

    // The singer. His servos' ends are xLights' own for its Skull: 500 is his
    // mouth shut, 750 open.
    const section = sectionAt(t);
    const syllables = section.look.startsWith('verse') ? VERSE_SYLLABLES : /^(chorus|finale)/.test(section.look) ? CHORUS_SYLLABLES : null;
    const servo = (o: number, from: number, to: number, share: number): void => word(o, from + (to - from) * clamp01(share));
    const turn = 14 * Math.sin((Math.PI * beat) / 8); // degrees
    const tilt = 5 * Math.sin((Math.PI * beat) / 2);
    // Down in the first 75 ms of a beat, up through the rest of it.
    const since = beat - bi;
    const dip = since < 0.15 ? smooth(since / 0.15) : Math.exp(-3.2 * (since - 0.15));
    const nod = -3 + 7 * dip * (syllables ? 1 : 0.4);
    servo(singer, 500, 750, syllables && t < SUNG_TO_S ? mouth(syllables, (t - section.start) / (BEAT_S / 2)) : 0);
    servo(singer + 2, 400, 1100, 0.5 - turn / 180);
    servo(singer + 4, 442, 836, 0.5 + tilt / 40);
    servo(singer + 6, 452, 745, 0.5 - nod / 58);
    servo(singer + 8, 575, 1000, 0.5);
    servo(singer + 10, 499, 878, 0.5 + 0.28 * barTurn(beat, singerLooks));
    out[singer + 14] = 255;

    // The part's colour: on the wall, behind him and in his eyes.
    let wall: Rgb = c;
    let behind: Rgb = c;
    let eyes: Rgb = c;
    switch (part) {
      case 'intro':
        [wall, behind, eyes] = [WARM, WARM, GREEN];
        break;
      case 'verse':
        [wall, behind, eyes] = bar % 2 ? [RED, GREEN, GREEN] : [GREEN, RED, GREEN];
        break;
      case 'verse2':
        [wall, behind, eyes] = [bar % 2 ? PURPLE : GOLD, PURPLE, PURPLE];
        break;
      case 'verse3':
      case 'ending':
        [wall, behind, eyes] = [BLUE, BLUE, ICE];
        break;
      case 'fill':
        [wall, behind] = [WHITE, WHITE];
        break;
    }
    rgb(singer + 15, eyes, fade);
    rgb(halo, behind, (0.18 + 0.3 * kick) * fade);
    uplights.forEach((o, k) => rgb(o, part === 'chorus2' ? BEAT_COLOURS[(bi + k) % 4] : wall, (0.3 + 0.4 * kick) * fade));
    rgb(wash, wall, (0.15 + 0.35 * half) * fade);

    // The bells: a little apart, up to their full swing over the intro and
    // settling after the last chord.
    const swing = part === 'intro' ? clamp01(t / 4) : part === 'ending' ? 0.7 * clamp01(1 - into / 2) : 1;
    [0.2, -0.35].forEach((ahead, k) => word(bells + 2 * k, 32768 + 28800 * swing * Math.sin((Math.PI * beat) / 2 + ahead)));
    const resting = 0.12 + 0.06 * Math.sin((Math.PI * beat) / 4);
    word(snowman, 65535 * (resting + (0.72 + 0.28 * Math.sin(Math.PI * beat) - resting) * barTurn(beat, snowmanWaves)));

    // The pictures. The room flickers with its fire; the sign beats.
    out[board] = 255 * (0.35 + 0.65 * kick) * fade;
    out[words] = 255;
    out[room] = 255 * (0.75 + 0.1 * Math.sin(t * 9) + 0.08 * Math.sin(t * 23.7)) * fade;
    out[santa] = 200 * (part === 'verse2' || section.look === 'chorus2' ? 1 : part === 'verse3' ? clamp01(1 - into / 4) : 0);

    // The footlights chase from the ends in, an eighth each; the meter's bars
    // bounce on the beat, the half bar and the eighth.
    for (let k = 0; k < 8; k++) out[footlights + k] = 255 * fade * (0.12 + 0.88 * (Math.floor(beat * 2 + 1e-9) % 4 === Math.min(k, 7 - k) ? 1 : 0.2 * kick));
    for (let k = 0; k < 12; k++) out[meter + k] = 255 * fade * (0.12 + 0.8 * [kick, half, eighth][k % 3] * (0.5 + 0.5 * Math.sin(k * 1.9 + bar)));
  };
}
