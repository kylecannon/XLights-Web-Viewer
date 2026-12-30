// Timing tracks from a sequence's .xsq, and the generic rules that pick which
// one the timeline draws as sections and which as beat ticks.
//
// The reading follows xLights' sequence load:
// - src-core/render/SequenceElements.cpp:1053 LoadSequencerFile creates one
//   element per <DisplayElements><Element>, in file order, and fills it from
//   <ElementEffects><Element> of the same name. An <ElementEffects> entry with
//   no display element is dropped (GetElement returns null at :1157).
// - src-core/render/SequenceElements.cpp:951 LoadEffects reads each <Effect>.
// - src-core/render/EffectLayer.cpp:333 AddEffect clips and sorts.
// Times are integer milliseconds rounded to the sequence's frame period.

import type { XmlElement } from './xml.ts';
import { pugiStr, strtod, strtol } from './attributes.ts';

export interface TimingMark {
  label: string;
  startMs: number;
  endMs: number;
}

export interface TimingTrack {
  name: string;
  layers: TimingMark[][]; // at least one, possibly empty
  active: boolean;
  visible: boolean;
}

// port of pugixml xml_attribute::as_bool (get_value_bool): true when the
// first character is one of 1 t T y Y; the default when the attribute is
// missing or empty.
function pugiBool(el: XmlElement, name: string, def: boolean): boolean {
  if (!Object.hasOwn(el.attrs, name)) return def;
  const v = el.attrs[name];
  if (v === '') return def;
  return '1tTyY'.includes(v[0]);
}

// Leading and trailing spaces and tabs only, as xLights trims names.
// port of src-core/render/SequenceElements.cpp:1083 (LoadSequencerFile name trim)
function trimName(s: string): string {
  return s.replace(/^[ \t]+/, '').replace(/[ \t]+$/, '');
}

// port of src-core/render/RenderUtils.h:15 RoundToMultipleOfPeriod. number is
// an int in C++ (callers pass doubles, truncated); ms and ms / 2 are integers.
export function roundToMultipleOfPeriod(number: number, period: number): number {
  const n = Math.trunc(number);
  const msd = 1000 / period;
  if (!(msd >= 1 && msd < 1e9)) return n;
  const ms = Math.trunc(msd);
  const periods = Math.trunc((n + Math.trunc(ms / 2)) / ms);
  return periods * ms;
}

// port of src-core/render/SequenceFile.cpp:170 SequenceFile::GetFrequency
// (seq_timing is the <head><sequenceTiming> text, "25 ms").
function frequencyOf(sequenceTiming: string): number {
  const freqMs = strtol(sequenceTiming);
  return freqMs > 0 ? Math.trunc(1000 / freqMs) : 20;
}

// port of src-core/utils/UtilFunctions.cpp:144 UnXmlSafe. pugixml has already
// decoded one level of entities; xLights decodes a second.
export function unXmlSafe(res: string): string {
  if (!res.includes('&')) return res;
  let out = '';
  for (let i = 0; i < res.length; ) {
    if (res[i] === '&' && i + 2 < res.length && res[i + 1] === '#' && /[0-9]/.test(res[i + 2])) {
      let j = i + 2;
      let v = 0;
      while (j < res.length && /[0-9]/.test(res[j]) && v < 1000) {
        v = v * 10 + (res.charCodeAt(j) - 48);
        j++;
      }
      if (v < 32) {
        out += String.fromCharCode(v);
        if (j < res.length && res[j] === ';') j++;
        i = j;
        continue;
      }
    }
    out += res[i++];
  }
  return out.split('&lt;').join('<').split('&gt;').join('>').split('&apos;').join("'").split('&quot;').join('"').split('&amp;').join('&');
}

interface Header {
  frequency: number;
  durationMs: number;
}

// port of src-core/render/SequenceFile.cpp:479-560 (the <head> fields used
// here) and SequenceFile.cpp:650 GetSequenceDurationMS (lround of seconds * 1000).
function readHeader(root: XmlElement): Header {
  let timing = '';
  let duration = '';
  for (const e of root.children) {
    if (e.name !== 'head') continue;
    for (const h of e.children) {
      if (h.name === 'sequenceTiming') timing = h.text;
      else if (h.name === 'sequenceDuration') duration = h.text;
    }
  }
  return { frequency: frequencyOf(timing), durationMs: finite(Math.round(strtod(duration) * 1000)) };
}

// A time strtod reads as inf or nan, which only a damaged file has, is 0.
function finite(ms: number): number {
  return Number.isFinite(ms) ? ms : 0;
}

// port of src-core/render/SequenceFile.cpp:129 NeedsTimesCorrected. xLights
// looks for "<xsequence" and "FixedPointTiming" in the first 1024 bytes of the
// file, which is the root tag; from a parsed tree that is the root's name and
// attribute. Without it, times are seconds and are converted to whole ms
// (SequenceFile.cpp:577-583).
function timesInSeconds(root: XmlElement): boolean {
  return !(root.name === 'xsequence' && Object.hasOwn(root.attrs, 'FixedPointTiming'));
}

function readTime(effect: XmlElement, name: string, seconds: boolean): number {
  const t = strtod(pugiStr(effect, name, '0'));
  return finite(seconds ? Math.trunc(t * 1000) : t);
}

// port of src-core/render/SequenceElements.cpp:951 LoadEffects (timing branch)
// and src-core/render/EffectLayer.cpp:333 AddEffect, then the sort AddEffect
// does (EffectLayer.cpp:404 SortEffects, by start time).
function loadLayer(layerNode: XmlElement, elemType: string, h: Header, seconds: boolean): TimingMark[] {
  const marks: TimingMark[] = [];
  for (const effect of layerNode.children) {
    if (effect.name !== 'Effect') continue;
    let startMs = roundToMultipleOfPeriod(readTime(effect, 'startTime', seconds), h.frequency);
    const endMs = roundToMultipleOfPeriod(readTime(effect, 'endTime', seconds), h.frequency);
    if (startMs >= endMs) continue; // SequenceElements.cpp:975
    const label = elemType === 'timing' ? unXmlSafe(pugiStr(effect, 'label', '')) : pugiStr(effect, 'name', '');
    if (label === 'Random') continue; // SequenceElements.cpp:1021
    if (startMs < 0 && endMs <= 0) continue; // EffectLayer.cpp:366
    if (startMs < 0) startMs = 0; // EffectLayer.cpp:372
    marks.push({ label, startMs, endMs });
  }
  // Array.prototype.sort is stable, so equal starts keep file order.
  marks.sort((a, b) => a.startMs - b.startMs);
  return marks;
}

// The most marks the fixed tracks of one file get between them, 7 hours of
// one every 25 ms: 60 MB. A damaged file can state a duration whose marks
// would run the page out of memory.
export const MAX_FIXED_MARKS = 2 ** 20;

// port of src-core/render/SequenceElements.cpp:1164-1182 (fixed timing): one
// layer of unlabelled marks every interval ms from 0 to the rounded sequence
// end, or as many as there is room for.
function fixedLayer(interval: number, h: Header, room: number): TimingMark[] {
  let iv = interval;
  const rounded = roundToMultipleOfPeriod(iv, h.frequency);
  if (iv !== rounded) iv = rounded === 0 ? Math.trunc(1000 / h.frequency) : rounded;
  if (iv <= 0) return [];
  const marks: TimingMark[] = [];
  const end = roundToMultipleOfPeriod(h.durationMs, h.frequency);
  for (let t = 0; t < end && marks.length < room; t += iv) marks.push({ label: '', startMs: t, endMs: t + iv });
  return marks;
}

// Every timing track of an .xsq, in <DisplayElements> order.
// port of src-core/render/SequenceElements.cpp:1053 LoadSequencerFile
export function parseTimingTracks(xsq: XmlElement): TimingTrack[] {
  const root = xsq;
  const h = readHeader(root);
  const seconds = timesInSeconds(root);
  const tracks: TimingTrack[] = [];
  const byName = new Map<string, TimingTrack | null>(); // null: a model element of that name
  let room = MAX_FIXED_MARKS;

  for (const e of root.children) {
    if (e.name === 'DisplayElements') {
      // SequenceElements.cpp:1076-1104
      for (const el of e.children) {
        const name = trimName(pugiStr(el, 'name', ''));
        if (byName.has(name)) continue; // duplicate: second instance ignored (:1095)
        const type = pugiStr(el, 'type', '');
        if (type !== 'timing') {
          byName.set(name, null);
          continue;
        }
        const track: TimingTrack = {
          name,
          layers: [],
          active: pugiBool(el, 'active', false),
          visible: pugiBool(el, 'visible', false),
        };
        byName.set(name, track);
        tracks.push(track);
      }
    } else if (e.name === 'ElementEffects') {
      // SequenceElements.cpp:1141-1241
      for (const el of e.children) {
        if (el.name !== 'Element') continue;
        const track = byName.get(trimName(pugiStr(el, 'name', '')));
        if (!track) continue;
        const elemType = pugiStr(el, 'type', '');
        const interval = elemType === 'timing' ? strtol(pugiStr(el, 'fixed', '0')) : 0;
        if (interval > 0) {
          const marks = fixedLayer(interval, h, room);
          room -= marks.length;
          track.layers.push(marks);
          continue;
        }
        for (const layerNode of el.children) {
          // Only <EffectLayer> adds a layer to a timing element; the submodel
          // and strand layers belong to model elements (:1187-1221).
          if (layerNode.name !== 'EffectLayer') continue;
          track.layers.push(loadLayer(layerNode, elemType, h, seconds));
        }
      }
    }
  }
  // SequenceElements.cpp:1245-1250: every element has at least one layer.
  for (const t of tracks) if (t.layers.length === 0) t.layers.push([]);
  return tracks;
}

// ---------------------------------------------------------------- picking

// Milliseconds of [0, durationMs] covered by at least one mark.
function coveredMs(marks: TimingMark[], durationMs: number): number {
  let covered = 0;
  let reach = 0;
  for (const m of marks) {
    const s = Math.max(m.startMs, reach, 0);
    const e = Math.min(m.endMs, durationMs);
    if (e > s) covered += e - s;
    if (m.endMs > reach) reach = Math.min(m.endMs, durationMs);
  }
  return covered;
}

function covers(marks: TimingMark[], durationMs: number, share: number): boolean {
  if (durationMs <= 0) return marks.length > 0;
  return coveredMs(marks, durationMs) >= share * durationMs;
}

export const SECTIONS_MIN_MARKS = 3;
export const SECTIONS_MAX_MARKS = 60;
export const MIN_COVERAGE = 0.6;
export const BEATS_MIN_MARKS = 101;
// Tightest median spacing a beat track may have: 150 ms is 400 beats a minute,
// which leaves out fixed frame grids (25 or 50 ms) that would draw as a blur.
export const BEATS_MIN_SPACING_MS = 150;

function isLabelled(m: TimingMark): boolean {
  return m.label.trim() !== '';
}

// The track the timeline draws as labelled section bands. Never chosen by
// name: its first layer must hold 3 to 60 marks, at least 3 of them labelled,
// covering at least 60% of the duration. Active tracks win, then fewer marks,
// then the earlier track.
export function pickSectionsTrack(tracks: TimingTrack[], durationMs: number): TimingTrack | undefined {
  let best: TimingTrack | undefined;
  for (const t of tracks) {
    const marks = t.layers[0] ?? [];
    if (marks.length < SECTIONS_MIN_MARKS || marks.length > SECTIONS_MAX_MARKS) continue;
    if (marks.filter(isLabelled).length < SECTIONS_MIN_MARKS) continue;
    if (!covers(marks, durationMs, MIN_COVERAGE)) continue;
    if (!best) {
      best = t;
      continue;
    }
    if (t.active !== best.active) {
      if (t.active) best = t;
      continue;
    }
    if (marks.length < best.layers[0].length) best = t;
  }
  return best;
}

// A beat is 250 to 1000 ms apart (60 to 240 beats a minute).
export const BEAT_RANGE_MS: readonly [number, number] = [250, 1000];
// Gaps within this share of the median count as regular.
const REGULAR_TOLERANCE = 0.15;

interface BeatShape {
  track: TimingTrack;
  marks: number;
  inBeatRange: boolean;
  regularity: number; // share of gaps within 15% of the median, 0..1
}

function beatShape(t: TimingTrack): BeatShape | undefined {
  const marks = t.layers[0] ?? [];
  if (marks.length < 2) return undefined;
  const gaps: number[] = [];
  for (let i = 1; i < marks.length; i++) gaps.push(marks[i].startMs - marks[i - 1].startMs);
  const sorted = gaps.slice().sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  if (median < BEATS_MIN_SPACING_MS) return undefined;
  let regular = 0;
  for (const g of gaps) if (Math.abs(g - median) <= REGULAR_TOLERANCE * median) regular++;
  return {
    track: t,
    marks: marks.length,
    inBeatRange: median >= BEAT_RANGE_MS[0] && median <= BEAT_RANGE_MS[1],
    regularity: regular / gaps.length,
  };
}

// The dense track the timeline draws as faint ticks at mark starts, labelled
// or not, never the sections track: more than 100 marks in its first layer,
// starts spanning at least 60% of the duration, median spacing at least
// 150 ms. Ranked by: median spacing in the beat range, active, the most
// regular spacing, fewer marks, the earlier track.
export function pickBeatTrack(tracks: TimingTrack[], durationMs: number, sections?: TimingTrack): TimingTrack | undefined {
  let best: BeatShape | undefined;
  for (const t of tracks) {
    if (t === sections) continue;
    const marks = t.layers[0] ?? [];
    if (marks.length < BEATS_MIN_MARKS) continue;
    const span = marks[marks.length - 1].startMs - marks[0].startMs;
    if (durationMs > 0 && span < MIN_COVERAGE * durationMs) continue;
    const s = beatShape(t);
    if (!s) continue;
    if (!best || better(s, best)) best = s;
  }
  return best?.track;
}

function better(a: BeatShape, b: BeatShape): boolean {
  if (a.inBeatRange !== b.inBeatRange) return a.inBeatRange;
  if (a.track.active !== b.track.active) return a.track.active;
  if (Math.abs(a.regularity - b.regularity) > 1e-9) return a.regularity > b.regularity;
  return a.marks < b.marks;
}

// ---------------------------------------------------------------- navigation

// Seconds to milliseconds, rounded to the microsecond. A clock time made from
// integer ms (start / 1000) does not survive * 1000 in float64: 8.075 * 1000
// is 8074.999999999999, which floors into the frame and section before. Every
// seconds-to-ms step that feeds a frame index or a mark lookup goes through here.
export function msOf(seconds: number): number {
  return Math.round(seconds * 1e6) / 1000;
}

// The index of the mark playing at timeMs (start <= t < end), or -1.
export function sectionIndexAt(marks: TimingMark[], timeMs: number): number {
  let lo = 0;
  let hi = marks.length - 1;
  let found = -1;
  // The last mark starting at or before timeMs.
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (marks[mid].startMs <= timeMs) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (found < 0 || timeMs >= marks[found].endMs) return -1;
  return found;
}

// The start of the first mark beginning after timeMs, or undefined at the end.
export function nextSectionStart(marks: TimingMark[], timeMs: number): number | undefined {
  for (const m of marks) if (m.startMs > timeMs + 1) return m.startMs;
  return undefined;
}

// Within the first REWIND_GRACE_MS of a section, "previous" goes to the
// section before; later it goes back to the start of the current one, as a
// media player's back button does.
export const REWIND_GRACE_MS = 1500;

export function prevSectionStart(marks: TimingMark[], timeMs: number): number {
  let target = 0;
  for (const m of marks) {
    if (m.startMs + REWIND_GRACE_MS <= timeMs) target = m.startMs;
    else break;
  }
  return target;
}
