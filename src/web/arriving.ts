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
// the meshes wait for the song. speed: the one chosen, which the song takes up
// once it is whole (audio.ts).
export function arrivingLine(list: readonly Arriving[], speed = 1): ArrivingLine | undefined {
  const a = loadingNow(list);
  if (a === undefined) return undefined;
  const percent = arrivedPercent(a);
  const song = a.what === 'song';
  const begun = `${song ? 'Downloading' : 'Loading'} ${a.label}`;
  let text = `${begun} ${percent}%`;
  if (song && a.silent) text = `${capital(a.label)} is still downloading (${percent}%). The lights play on without it.`;
  else if (song && speed !== 1) text = `Other speeds start when ${a.label} is here (${percent}%).`;
  return { text, percent, begun: `${begun}.`, over: `${capital(a.label)} is here.` };
}

// Why Record waits, undefined when it need not: a video of a show with parts
// missing is of no use to anyone. percent false: for a notice, which stays as
// it was said.
export function recordWait(list: readonly Arriving[], percent = true): string | undefined {
  const a = loadingNow(list);
  return a && `Wait for ${a.label} to ${a.what === 'song' ? 'download' : 'load'}${percent ? ` (${arrivedPercent(a)}%)` : ''}, then record.`;
}

export interface ArrivingNote {
  text: string;
  action: string; // its button, which downloads it
}

// For one that failed, or that is held back; undefined for one on its way.
export function arrivingNote(a: Arriving): ArrivingNote | undefined {
  if (a.state === 'held') return { text: `Data Saver is on, so ${a.label} is not downloaded (${megabytes(a.total)}).`, action: 'Download it' };
  if (a.state !== 'failed') return undefined;
  const why = a.error ?? 'the connection failed';
  const text = a.what === 'song' ? `The rest of ${a.label} could not be downloaded (${why}). The lights play on without it.` : `${capital(a.label)} could not be downloaded (${why}). Everything else plays on.`;
  return { text, action: 'Try again' };
}

// Whether two lists would say the same, so a byte more changes nothing.
export function sameArriving(a: readonly Arriving[], b: readonly Arriving[]): boolean {
  return (
    a.length === b.length &&
    a.every((x, i) => {
      const y = b[i];
      return x.what === y.what && x.state === y.state && x.error === y.error && x.silent === y.silent && arrivedPercent(x) === arrivedPercent(y);
    })
  );
}
