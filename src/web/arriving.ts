// What the page says about the parts of a show that are still on their way
// (PlayerState.arriving): the line at the bottom left, why Record waits, and
// the notes for a download that failed or is held back. Every text about them
// is here, so the line, the notes, the Status drawer and the Record button
// say the same.

import type { Arriving } from './types.ts';

// Whole percent, 100 only when all of it is here.
export function arrivedPercent(a: Pick<Arriving, 'got' | 'total'>): number {
  return a.total > 0 ? Math.min(100, Math.floor((100 * a.got) / a.total)) : 0;
}

// "0.5 MB": decimal megabytes, as browsers count downloads.
export function megabytes(bytes: number): string {
  return `${(bytes / 1e6).toFixed(1)} MB`;
}

const loadingNow = (list: readonly Arriving[]): Arriving | undefined => list.find((a) => a.state === 'loading');

// Nothing is being downloaded: what failed or is held back counts as settled.
export function settledNow(list: readonly Arriving[]): boolean {
  return loadingNow(list) === undefined;
}

export interface ArrivingLine {
  text: string;
  percent: number;
  // What a screen reader hears, at the start and at the end only.
  begun: string;
  over: string;
}

const capital = (s: string): string => s[0].toUpperCase() + s.slice(1);

// The line for the first thing on its way, undefined for none. One at a time:
// the meshes wait for the song.
export function arrivingLine(list: readonly Arriving[]): ArrivingLine | undefined {
  const a = loadingNow(list);
  if (a === undefined) return undefined;
  const percent = arrivedPercent(a);
  return { text: `Loading ${a.label} ${percent}%`, percent, begun: `Loading ${a.label}.`, over: `${capital(a.label)} is here.` };
}

// Why Record waits, undefined when it need not: a video of a show with parts
// missing is of no use to anyone.
export function recordWait(list: readonly Arriving[]): string | undefined {
  const a = loadingNow(list);
  return a && `Wait for ${a.label} to load (${arrivedPercent(a)}%), then record.`;
}

export interface ArrivingNote {
  text: string;
  action: string; // its button, which downloads it
}

// For one that failed, or that is held back; undefined for one on its way.
export function arrivingNote(a: Arriving): ArrivingNote | undefined {
  if (a.state === 'held') return { text: `Data Saver is on, so ${a.label} is not downloaded (${megabytes(a.total)}).`, action: 'Download it' };
  if (a.state === 'failed') return { text: `${capital(a.label)} could not be downloaded (${a.error ?? 'the connection failed'}). Everything else plays on.`, action: 'Try again' };
  return undefined;
}

// Whether two lists would say the same, so a byte more changes nothing.
export function sameArriving(a: readonly Arriving[], b: readonly Arriving[]): boolean {
  return a.length === b.length && a.every((x, i) => x.what === b[i].what && x.state === b[i].state && x.error === b[i].error && arrivedPercent(x) === arrivedPercent(b[i]));
}
