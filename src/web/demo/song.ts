// The demo show's song and its timing map: Kevin MacLeod's "Jingle Bells"
// (jingle-bells.mp3 beside this file, CC BY 4.0, re-encoded at 160 kbps from
// the 320 kbps original), and where its beats and sections fall, measured
// from the audio. The lights (effects.ts) follow the map; index.ts puts the
// file in the show folder.
//
// The measurements, on the file as Chromium and ffmpeg decode it (both give
// 4,498,200 samples at 44.1 kHz, the first sound at sample 528):
// - Tempo: 120.000 bpm with no drift. Spectral-flux onsets fit a grid of
//   500.0 ms best, and their offset from it is the same in every 10 s of the
//   song.
// - Beats: onsets found in the audio alone (attacks in the high band) sit a
//   median 2 ms before a grid from 12 ms, so the first beat is at 10 ms. The
//   bass moves on every beat, root and fifth in turn; the eighths carry onsets
//   throughout.
// - Bars: four beats, from the first. The bass and the chords change on the
//   half bar, and the chorus's "Jingle bells" and the verse each start on a
//   bar.
// - Sections: two bars of intro, then one 16-bar pass of verse (F F F Bb Bb C
//   C F, twice, in half bars) and chorus (F F F F Bb F C C, then F F F F Bb F
//   C F) played three times: the second and third passes match the first
//   sample for sample, within 1.5% of the bar's level (3.7% in the first
//   verse bar, where the bar before differs). The last chorus's final chord
//   comes on beat 198 (99.01 s), is cut at about 99.6 s, and the rest is its
//   tail, silent from about 100.6 s.
// Frames are 25 ms: 4,080 of them cover the song's 102 s.

export const SONG_FILE = 'Jingle Bells.mp3'; // its name in the show folder
export const SONG_BYTES = 2_041_469;
export const SONG_SECONDS = 102; // 4,498,200 samples at 44.1 kHz
export const STEP_MS = 25;
export const FRAMES = (SONG_SECONDS * 1000) / STEP_MS; // 4080

const BPM = 120;
export const BEAT_S = 60 / BPM; // 0.5
export const BAR_S = 4 * BEAT_S; // 2
export const FIRST_BEAT_S = 0.01;
// Beats 0 to 199, to the end of the final chorus's last bar.
export const BEATS = 200;
// The song's last chord: the attack on beat 198 (99.01 s), the loudest rise
// in the last four bars (the level over 20 ms goes from 0.02 at 99.00 s to
// 0.17 at 99.10 s and holds to the cut at about 99.6 s; beat 199 is only a
// small re-attack inside it). The lights' fill ends and their last white hit
// lands here.
export const LAST_CHORD_BEAT = 198;

// The credit CC BY 4.0 asks for, as text and links. creditText() is the
// text the licences file and the README carry, word for word.
export type CreditPart = string | { href: string };
export const SONG_CREDIT: readonly CreditPart[] = [
  '"Jingle Bells" Kevin MacLeod (incompetech.com). Licensed under Creative Commons: By Attribution 4.0 License, ',
  { href: 'https://creativecommons.org/licenses/by/4.0/' },
  '. Source: ',
  { href: 'https://incompetech.com/music/royalty-free/index.html?isrc=USUAN1100187' },
  ' Re-encoded.',
];

export function creditText(parts: readonly CreditPart[] = SONG_CREDIT): string {
  return parts.map((p) => (typeof p === 'string' ? p : p.href)).join('');
}

// What the lights do in a section (effects.ts).
export type Look = 'intro' | 'verse' | 'chorus' | 'verse2' | 'chorus2' | 'verse3' | 'finale' | 'ending';

export interface Section {
  label: string;
  look: Look;
  start: number; // s
  end: number; // s
}

// Each section from the beat it starts on; the intro from the song's start,
// the ending to its end.
const SECTION_BEATS: [string, Look, number][] = [
  ['Intro', 'intro', 0],
  ['Verse', 'verse', 8],
  ['Chorus', 'chorus', 40],
  ['Verse 2', 'verse2', 72],
  ['Chorus 2', 'chorus2', 104],
  ['Verse 3', 'verse3', 136],
  ['Final chorus', 'finale', 168],
  ['Ending', 'ending', 200],
];

export const beatTime = (beat: number): number => FIRST_BEAT_S + beat * BEAT_S;
export const LAST_CHORD_S = beatTime(LAST_CHORD_BEAT);

export const SECTIONS: readonly Section[] = SECTION_BEATS.map(([label, look, beat], index) => ({
  label,
  look,
  start: index === 0 ? 0 : beatTime(beat),
  end: index + 1 < SECTION_BEATS.length ? beatTime(SECTION_BEATS[index + 1][2]) : SONG_SECONDS,
}));

export function sectionAt(t: number): Section {
  for (const s of SECTIONS) if (t < s.end) return s;
  return SECTIONS[SECTIONS.length - 1];
}

// The parts the lights change at: the sections, but for the final chorus,
// which is the Chorus's look for four bars, the Chorus 2's for two, and then a
// fill to the last chord.
export type Part = Exclude<Look, 'finale'> | 'fill';

export interface Span {
  part: Part;
  start: number; // s
  end: number; // s
}

export const SPANS: readonly Span[] = SECTIONS.flatMap(({ look, start, end }): Span[] => {
  if (look !== 'finale') return [{ part: look, start, end }];
  const second = start + 4 * BAR_S;
  const fill = start + 6 * BAR_S;
  return [
    { part: 'chorus', start, end: second },
    { part: 'chorus2', start: second, end: fill },
    { part: 'fill', start: fill, end },
  ];
});

// The index in SPANS of the one t is in.
export function spanAt(t: number): number {
  const i = SPANS.findIndex((s) => t < s.end);
  return i < 0 ? SPANS.length - 1 : i;
}

// Where the tune's syllables fall in a verse and in a chorus, in eighths of a
// bar (0.25 s) from the section's start: "Jingle bells, jingle bells, jingle
// all the way" is 0 1 2, 4 5 6, 8 9 10 11.5 12. From the audio, as above. The
// singer's mouth follows them (machines.ts).
export const VERSE_SYLLABLES: readonly number[] = [
  0, 1, 2, 3, 4, 7, 7.5, 8, 9, 10, 11, 12, 16, 17, 18, 19, 20, 24, 25, 26, 27, 28, 32, 33, 34, 35, 36, 40, 41, 42, 43, 44, 47, 48, 49, 50, 51, 52, 53, 54, 55, 56, 57, 58, 59, 60, 62,
];
export const CHORUS_SYLLABLES: readonly number[] = [
  0, 1, 2, 4, 5, 6, 8, 9, 10, 11.5, 12, 16, 17, 18, 19.5, 20, 21, 22, 23, 23.5, 24, 25, 26, 27, 28, 30, 32, 33, 34, 36, 37, 38, 40, 41, 42, 43.5, 44, 48, 49, 50, 51.5, 52, 53, 54, 55, 55.5, 56, 57, 58, 59, 60,
];

// Beats since the first, fractional; negative before it.
export const beatAt = (t: number): number => (t - FIRST_BEAT_S) / BEAT_S;

// Seconds since the last beat at or before t, Infinity before the first;
// after the last, still counted from the last. every: in beats (0.5 for
// eighths, 4 for bars).
export function sinceBeat(t: number, every = 1): number {
  const b = beatAt(t);
  if (b < 0) return Infinity;
  const last = Math.min(Math.floor(b / every + 1e-9) * every, BEATS - 1);
  return t - beatTime(last);
}

// The xsq's timing tracks: the sections, labelled, and a mark on every beat.
// pickBeatTrack wants more than 100 marks (BEATS_MIN_MARKS): this has 200.
// Each time is the start of the frame it lands on, as xLights saves marks and
// the viewer reads them (core/timing.ts rounds to the frame): a beat at 4010
// ms is the frame from 4000 ms.
export const markMs = (s: number): number => Math.round((s * 1000) / STEP_MS) * STEP_MS;

export function sectionMarks(): { label: string; start: number; end: number }[] {
  return SECTIONS.map((s) => ({ label: s.label, start: markMs(s.start), end: markMs(s.end) }));
}

export function beatMarks(): { label: string; start: number; end: number }[] {
  const out: { label: string; start: number; end: number }[] = [];
  for (let k = 0; k < BEATS; k++) out.push({ label: '', start: markMs(beatTime(k)), end: markMs(beatTime(k) + BEAT_S) });
  return out;
}
