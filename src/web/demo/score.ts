// The demo show's score: tempo, sections, chords and every drum hit. The song
// (song.ts) is synthesised from it and the lights (effects.ts) follow it, so
// the two are in step by construction.
//
// 120 bpm in 4/4, 28 bars, 56 s, in nine sections: two rounds of verse,
// build and drop with a breakdown between them, an intro and an outro.
// Frames are 25 ms: a beat is 20 frames and a bar is 80. Bars are numbered
// from 0 here (bar 0 is the song's first bar).

export const BPM = 120;
export const BEAT_S = 60 / BPM; // 0.5
export const BAR_S = 4 * BEAT_S; // 2
export const BARS = 28;
export const SECONDS = BARS * BAR_S; // 56
export const STEP_MS = 25;
export const FRAMES = Math.round((SECONDS * 1000) / STEP_MS); // 2240

export type SectionLabel = 'Intro' | 'Verse' | 'Build' | 'Drop' | 'Break' | 'Verse 2' | 'Build 2' | 'Drop 2' | 'Outro';

export interface Section {
  label: SectionLabel;
  index: number; // in SECTIONS
  fromBar: number; // first bar
  toBar: number; // bar after the last
  start: number; // s
  end: number; // s
}

const SECTION_BARS: [SectionLabel, number, number][] = [
  ['Intro', 0, 2],
  ['Verse', 2, 6],
  ['Build', 6, 8],
  ['Drop', 8, 12],
  ['Break', 12, 14],
  ['Verse 2', 14, 18],
  ['Build 2', 18, 20],
  ['Drop 2', 20, 24],
  ['Outro', 24, 28],
];

export const SECTIONS: readonly Section[] = SECTION_BARS.map(([label, fromBar, toBar], index) => ({
  label,
  index,
  fromBar,
  toBar,
  start: fromBar * BAR_S,
  end: toBar * BAR_S,
}));

export function section(label: SectionLabel): Section {
  return SECTIONS.find((s) => s.label === label)!;
}

// The white hits at the start of each drop.
export const DROP_S = section('Drop').start; // 16
export const DROP2_S = section('Drop 2').start; // 40

export function sectionAt(t: number): Section {
  for (const s of SECTIONS) if (t < s.end) return s;
  return SECTIONS[SECTIONS.length - 1];
}

// Am F C G, one chord a bar: triads as MIDI notes.
export const CHORDS: readonly (readonly number[])[] = [
  [57, 60, 64],
  [53, 57, 60],
  [48, 52, 55],
  [55, 59, 62],
];

export function chordAt(t: number): readonly number[] {
  return CHORDS[Math.floor(t / BAR_S) % CHORDS.length];
}

export function midiHz(n: number): number {
  return 440 * Math.pow(2, (n - 69) / 12);
}

export type HitKind = 'kick' | 'snare' | 'hat' | 'roll';

export interface Hit {
  t: number; // s
  kind: HitKind;
  level: number; // 0..1, the roll's rising level; 1 for the others
}

const GROOVE: ReadonlySet<SectionLabel> = new Set(['Verse', 'Drop', 'Verse 2', 'Drop 2']);
const BUILDS: ReadonlySet<SectionLabel> = new Set(['Build', 'Build 2']);

function makeHits(): Hit[] {
  const hits: Hit[] = [];
  for (let bar = 0; bar < BARS; bar++) {
    const sec = sectionAt(bar * BAR_S);
    const groove = GROOVE.has(sec.label);
    const build = BUILDS.has(sec.label);
    const firstBuildBar = build && bar === sec.fromBar;
    for (let b = 0; b < 4; b++) {
      const t = bar * BAR_S + b * BEAT_S;
      const outroKick = sec.label === 'Outro' && b === 0 && bar < BARS - 1;
      if (groove || firstBuildBar || outroKick) hits.push({ t, kind: 'kick', level: 1 });
      if (groove && (b === 1 || b === 3)) hits.push({ t, kind: 'snare', level: 1 });
      // Hats on the eighths; sixteenths in the last drop; none in the builds
      // or the breakdown.
      const hatDiv = sec.label === 'Drop 2' ? 4 : 2;
      if (!build && sec.label !== 'Break') for (let e = 0; e < hatDiv; e++) hits.push({ t: t + (e * BEAT_S) / hatDiv, kind: 'hat', level: 1 });
    }
    if (build) {
      // Eighth notes in the first bar, sixteenths in the second, rising.
      const div = firstBuildBar ? 2 : 4;
      for (let k = 0; k < 4 * div; k++) {
        const t = bar * BAR_S + (k * BEAT_S) / div;
        hits.push({ t, kind: 'roll', level: 0.15 + 0.35 * ((t - sec.start) / (sec.end - sec.start)) });
      }
    }
  }
  hits.sort((a, b) => a.t - b.t);
  return hits;
}

export const HITS: readonly Hit[] = makeHits();

// The time of the last hit of these kinds at or before t, or -Infinity.
export function lastHit(t: number, kinds: readonly HitKind[]): number {
  let best = -Infinity;
  for (const h of HITS) {
    if (h.t > t + 1e-9) break;
    if (kinds.includes(h.kind)) best = h.t;
  }
  return best;
}

// The xsq's timing tracks: the sections, labelled, and a beat track of
// quarter notes. pickBeatTrack wants more than 100 marks (BEATS_MIN_MARKS):
// 56 s of quarter notes at 500 ms is 112.
export const BEAT_MARK_MS = 500;

export function sectionMarks(): { label: string; start: number; end: number }[] {
  return SECTIONS.map((s) => ({ label: s.label, start: s.start * 1000, end: s.end * 1000 }));
}

export function beatMarks(): { label: string; start: number; end: number }[] {
  const out: { label: string; start: number; end: number }[] = [];
  for (let t = 0; t + BEAT_MARK_MS <= SECONDS * 1000; t += BEAT_MARK_MS) out.push({ label: '', start: t, end: t + BEAT_MARK_MS });
  return out;
}
