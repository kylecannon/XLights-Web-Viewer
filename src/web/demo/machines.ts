// The demo show's channels that are not lights, on the same timing map as the
// lights (effects.ts): the nine moving heads, the singer and his hat, the
// bells, the snowman, the soft floodlights on the house and the street, the
// pictures, the footlights and the meter on the garage wall. As there, a frame
// is a function of its number alone.
//
//   the heads    swing with the bars and fan out in the choruses, cross over
//                the star and the house, open wide in the fill and close on the
//                last chord, all white
//   the singer   sings the tune, a mouth shape to each syllable (song.ts), sways
//                over eight bars, nods on the beat and looks at the big tree and
//                back at the street, the bobble of his hat swinging
//   the bells    swing a second each way all through; the snowman waves in the
//                choruses and in every fourth bar of a verse
//   the house    uplights and a glow behind the wreath in the colour the lawn's
//                floods give the wall (effects.ts), the street under it all
//                catching the same; Santa's shadow passes in Verse 2 and Chorus
//                2 and comes back to wave at the end
//
// A head's lean is degrees off straight up, to the right.
//
// A servo's channels are never both 0: xLights reads 0 as "stay where you
// are", so a seek would show something else than playing up to the same frame.

import type { Layout } from '../../core/layout.ts';
import { BEAT_COLOURS, BLUE, clamp01, closingAt, decay, GOLD, GREEN, ICE, PURPLE, RED, WARM, WHITE } from './effects.ts';
import type { Rgb } from './effects.ts';
import { BEAT_S, beatAt, beatTime, CHORUS_SYLLABLES, LAST_CHORD_S, sectionAt, sinceBeat, SPANS, spanAt, STEP_MS, VERSE_SYLLABLES } from './song.ts';

const smooth = (x: number): number => x * x * (3 - 2 * x);
const between = (a: Rgb, b: Rgb, k: number): Rgb => [0, 1, 2].map((q) => a[q] + (b[q] - a[q]) * k) as unknown as Rgb;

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

// The roof's four, left to right, the garage's two, the tree's two, and the one
// behind the sign.
export const HEAD_NAMES: readonly string[] = ['Roof Head 1', 'Roof Head 2', 'Roof Head 3', 'Roof Head 4', 'Singer Head 1', 'Singer Head 2', 'Tree Head 1', 'Tree Head 2', 'Roof Sign Head'].map((n) => `Demo ${n}`);

export interface HeadPose {
  lean: number;
  level: number; // 0..1 of the most its colour is run at
  colour: Rgb;
}

// The most a head is run at, of full: a white beam as bright as a coloured one
// looks solid, and draws the eye off the singer and the sign.
export const BEAM_MOST = { white: 0.5, coloured: 0.8 };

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
  // The one behind the sign: dark but in the choruses and at the end.
  const sign = (lean: number, level: number, colour: Rgb): HeadPose => ({ lean, level, colour });
  switch (part) {
    case 'intro': {
      const up = 0.35 * clamp01((t - 2) / 2);
      return [...roof([0, 0, 0, 0], [WARM], up), ...pair(0, 0, WARM), ...pair(15, up, WARM), sign(0, 0, WARM)];
    }
    case 'verse':
      return [...roof([-8, 8, -8, 8].map((v) => v + 6 * sway), [RED, GREEN], 0.4 + 0.2 * half), ...pair(10 + 8 * sway, 0.45, GREEN, RED), ...pair(15, 0, WARM), sign(0, 0, WARM)];
    case 'chorus': {
      const a = 32 + 22 * sway;
      return [
        ...roof([a, 0.45 * a, -0.45 * a, -a], [c, next], 0.65 + 0.35 * kick),
        ...pair(-(18 + 16 * sway), 0.6 + 0.4 * kick, next),
        ...pair(15 + 9 * sway, 0.5 + 0.4 * kick, next),
        sign(-12 * sway, 0.5 + 0.4 * kick, next),
      ];
    }
    case 'verse2': {
      // The outer pair and the inner take turns, gold and purple, each half bar.
      // The garage's pair crosses over at each, in half a beat.
      const halfBar = Math.floor(beat / 2 + 1e-9);
      const on = halfBar % 2 === 1;
      const [a, b] = on ? [0.8, 0.12] : [0.12, 0.8];
      const across = 24 * (2 * smooth(clamp01((beat - 2 * halfBar) / 0.5)) - 1);
      return [...roof([34, -20, 20, -34], [GOLD, PURPLE], [a, b, b, a]), ...pair(on ? across : -across, 0.6, GOLD, PURPLE), ...pair(15, 0.45, on ? GOLD : PURPLE), sign(0, 0, GOLD)];
    }
    case 'chorus2': {
      const a = 38 * Math.sin((Math.PI * beat) / 2);
      return [
        ...roof([a, -a, a, -a], [c, BEAT_COLOURS[(bi + 3) % 4]], 1),
        ...pair(30 * Math.sin(Math.PI * beat), 0.5 + 0.5 * kick, WHITE),
        ...pair(15 + 12 * Math.cos((Math.PI * beat) / 2), 0.8, next),
        sign(0, 0.8, next),
      ];
    }
    case 'verse3':
      return [...roof([-14, -5, 5, 14].map((v) => v + 3 * sway), [ICE, BLUE], 0.5), ...pair(4, 0.4, ICE), ...pair(15, 0.45, ICE), sign(0, 0, ICE)];
    case 'fill': {
      // Wide open, closing over the house until the last chord.
      const p = clamp01((t - start) / (LAST_CHORD_S - start));
      const e = smooth(p);
      const from = [-70, -48, 48, 70];
      return [...roof([30, 23, -23, -30].map((to, i) => from[i] + (to - from[i]) * e), [WHITE], 0.35 + 0.65 * p), ...pair(-60 + 60 * e, 0.3 + 0.7 * p, WHITE), ...pair(-45 + 60 * e, 0.3 + 0.7 * p, WHITE), sign(0, 0.3 + 0.7 * p, WHITE)];
    }
    case 'ending':
      return [...roof([30, 23, -23, -30], [ICE], 0.5 * clamp01(1 - (t - start) / 1.4)), ...pair(0, 0, ICE), ...pair(15, 0, ICE), sign(0, 0, ICE)];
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
  const uplights = [1, 2, 3, 4].map((k) => at(`House Uplight ${k}`));
  const streetGlows = [1, 2, 3, 4, 5].map((k) => at(`Street Glow ${k}`));
  const singer = at('Singer');
  const hat = at('Singer Hat');
  const halo = at('Singer Halo');
  const footlights = at('Singer Footlights');
  const wreathGlow = at('House Wreath Glow');
  const fire = at('House Fire Light');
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
    // How far into the picture the show stops on (effects.ts), and a level on
    // its way to what it is there.
    const closing = closingAt(t);
    const to = (level: number, rest: number): number => level + (rest - level) * closing;
    const c = BEAT_COLOURS[bi % 4];
    const next = BEAT_COLOURS[(bi + 1) % 4];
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
      out[o + 4] = 255 * clamp01(level) * (colour === WHITE ? BEAM_MOST.white : BEAM_MOST.coloured);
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

    // The part's colour: on the wall, as the lawn's floods give it (effects.ts),
    // behind him and in his eyes.
    let wall: Rgb = c;
    let behind: Rgb = c;
    let eyes: Rgb = c;
    switch (part) {
      case 'intro':
        [wall, behind, eyes] = [WARM, WARM, GREEN];
        break;
      case 'verse': {
        const red = 0.5 + 0.5 * Math.cos((Math.PI * into) / 4);
        [wall, behind, eyes] = [between(GREEN, RED, red), between(RED, GREEN, red), GREEN];
        break;
      }
      case 'verse2':
        [wall, behind, eyes] = [bar % 2 ? GOLD : PURPLE, PURPLE, PURPLE];
        break;
      case 'verse3':
        [wall, behind, eyes] = [BLUE, BLUE, ICE];
        break;
      case 'ending':
        [wall, behind, eyes] = [BLUE, BLUE, ICE].map((from) => between(from, WARM, closing));
        break;
      case 'fill':
        [wall, behind] = [WHITE, WHITE];
        break;
    }
    rgb(singer + 15, eyes, to(1, 0.7));
    rgb(halo, behind, to(0.18 + 0.3 * kick, 0.3));
    // Bright and nearly see-through (yard.ts glow): a dim one would lay its own
    // darkness over a wall the floods light.
    for (const o of uplights) rgb(o, wall, to(0.75 + 0.25 * kick, 0.7));
    rgb(wreathGlow, wall, to(0.7 + 0.3 * half, 0.8));
    // In the wet street: the wall's colour under the house, the singer's either
    // side of it, and in the choruses the beat's and the next one's. Faint
    // under the fill's white, which would show as grey pools.
    const chorus = part === 'chorus' || part === 'chorus2';
    streetGlows.forEach((o, k) => rgb(o, k % 2 === 0 ? wall : chorus ? next : behind, to((0.3 + 0.35 * kick) * (part === 'fill' ? 0.5 : 1), 0.25)));

    // The bells: a little apart, up to their full swing over the intro and
    // settling after the last chord.
    const swing = part === 'intro' ? clamp01(t / 4) : part === 'ending' ? 0.7 * clamp01(1 - into / 2) : 1;
    [0.12, -0.12].forEach((ahead, k) => word(bells + 2 * k, 32768 + 30000 * swing * Math.sin((Math.PI * beat) / 2 + ahead)));
    // The bobble, a little behind the turn of his head.
    word(hat, 32768 + 26000 * swing * Math.sin((Math.PI * beat) / 2 - 0.9));
    const resting = 0.12 + 0.06 * Math.sin((Math.PI * beat) / 4);
    word(snowman, 65535 * (resting + (0.72 + 0.28 * Math.sin(Math.PI * beat) - resting) * barTurn(beat, snowmanWaves)));

    // The pictures. The room flickers with its fire, and its light on the snow
    // with it; the sign beats, and stays full at the end.
    const flicker = 0.75 + 0.1 * Math.sin(t * 9) + 0.08 * Math.sin(t * 23.7);
    out[board] = 255 * to(0.35 + 0.65 * kick, 0.9);
    out[words] = 255;
    out[room] = 255 * flicker;
    rgb(fire, WARM, 0.8 * flicker);
    out[santa] = 200 * (part === 'verse2' || section.look === 'chorus2' ? 1 : part === 'verse3' ? clamp01(1 - into / 4) : part === 'ending' ? closing : 0);

    // The footlights chase from the ends in, an eighth each; the meter's bars
    // bounce on the beat, the half bar and the eighth.
    for (let k = 0; k < 8; k++) out[footlights + k] = 255 * to(0.12 + 0.88 * (Math.floor(beat * 2 + 1e-9) % 4 === Math.min(k, 7 - k) ? 1 : 0.2 * kick), 0.35);
    for (let k = 0; k < 12; k++) out[meter + k] = 255 * to(0.12 + 0.8 * [kick, half, eighth][k % 3] * (0.5 + 0.5 * Math.sin(k * 1.9 + bar)), 0.12);
  };
}
