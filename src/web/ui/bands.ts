// Colours of the timeline's section bands.

import type { TimingMark } from '../../core/timing.ts';

// Colours of old C9 bulbs, muted to sit under the show. Sections that share a
// name ("Chorus", "Chorus 2") share a colour, so the song's shape shows.
export const BAND_COLOURS = ['#b8473f', '#2f8a5f', '#3c63b8', '#c98a2e', '#94509c', '#2b8f94', '#a0613a', '#5d6fb0'];

// "Chorus 2" -> "chorus": the name a section shares with its repeats.
function baseLabel(label: string): string {
  return label
    .trim()
    .toLowerCase()
    .replace(/[\s#_-]*\d+$/, '')
    .trim();
}

export function bandColours(marks: TimingMark[]): string[] {
  const seen = new Map<string, number>();
  return marks.map((m) => {
    const key = baseLabel(m.label);
    let i = seen.get(key);
    if (i === undefined) {
      i = seen.size;
      seen.set(key, i);
    }
    return BAND_COLOURS[i % BAND_COLOURS.length];
  });
}
