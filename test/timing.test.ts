// Timing tracks from .xsq text (src/core/timing.ts). Synthetic sequences only;
// the real-show test reports counts and indices, never names or labels.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { parseXml } from '../src/core/xml.ts';
import {
  MAX_FIXED_MARKS,
  msOf,
  nextSectionStart,
  parseTimingTracks,
  pickBeatTrack,
  pickSectionsTrack,
  prevSectionStart,
  roundToMultipleOfPeriod,
  sectionIndexAt,
} from '../src/core/timing.ts';
import { unXmlSafe } from '../src/core/attributes.ts';
import type { TimingMark, TimingTrack } from '../src/core/timing.ts';
import { embeddedText } from '../src/core/show.ts';
import { openFseq } from '../src/core/fseq.ts';
import { openFileAccess } from '../src/node/file.ts';
import { decompressEmbedded, nodeDecoder } from '../src/node/decoder.ts';

function xsq(body: string, opts: { step?: string; duration?: string; fixedPoint?: boolean } = {}): string {
  const fp = opts.fixedPoint === false ? '' : ' FixedPointTiming="1"';
  return `<?xml version="1.0" encoding="UTF-8"?>
<xsequence BaseChannel="0"${fp}>
  <head>
    <version>2025.1</version>
    <sequenceTiming>${opts.step ?? '25 ms'}</sequenceTiming>
    <sequenceDuration>${opts.duration ?? '10.000'}</sequenceDuration>
  </head>
  ${body}
</xsequence>`;
}

function parse(text: string): TimingTrack[] {
  return parseTimingTracks(parseXml(text));
}

test('roundToMultipleOfPeriod matches the C++ integer arithmetic', () => {
  // 25 ms frames: frequency 40.
  assert.equal(roundToMultipleOfPeriod(0, 40), 0);
  assert.equal(roundToMultipleOfPeriod(12, 40), 0);
  assert.equal(roundToMultipleOfPeriod(13, 40), 25); // 13 + 12 = 25
  assert.equal(roundToMultipleOfPeriod(1012.9, 40), 1000); // truncated to 1012 first
  // 30 ms frames: frequency (int)(1000/30) = 33, msd 30.30, ms 30, ms/2 = 15.
  assert.equal(roundToMultipleOfPeriod(44, 33), 30);
  assert.equal(roundToMultipleOfPeriod(45, 33), 60);
  // 50 ms (frequency 20) and a degenerate period.
  assert.equal(roundToMultipleOfPeriod(74, 20), 50);
  assert.equal(roundToMultipleOfPeriod(75, 20), 100);
  assert.equal(roundToMultipleOfPeriod(1234, 2000), 1234);
});

test('unXmlSafe decodes the second level of entities and control-character references', () => {
  assert.equal(unXmlSafe('plain'), 'plain');
  assert.equal(unXmlSafe('a &amp; b &lt;c&gt; &quot;d&quot; &apos;e&apos;'), 'a & b <c> "d" \'e\'');
  assert.equal(unXmlSafe('x&#10;y'), 'x\ny');
  assert.equal(unXmlSafe('x&#65;y'), 'x&#65;y'); // >= 32 stays
});

test('tracks come from DisplayElements in order, with active and visible as pugixml reads them', () => {
  const tracks = parse(
    xsq(`
  <DisplayElements>
    <Element type="timing" name="  Alpha\t" visible="1" active="0" collapsed="0"/>
    <Element type="model" name="Some Model" visible="1"/>
    <Element type="timing" name="Beta" visible="true" active="yes"/>
    <Element type="timing" name="Gamma" visible="" active="T"/>
    <Element type="timing" name="Alpha" visible="0" active="1"/>
  </DisplayElements>
  <ElementEffects>
    <Element type="timing" name="Alpha">
      <EffectLayer>
        <Effect label="one" startTime="0" endTime="1000"/>
      </EffectLayer>
    </Element>
    <Element type="timing" name="Orphan">
      <EffectLayer><Effect label="x" startTime="0" endTime="1000"/></EffectLayer>
    </Element>
    <Element type="model" name="Some Model"><EffectLayer/></Element>
  </ElementEffects>`),
  );
  assert.deepEqual(
    tracks.map((t) => [t.name, t.active, t.visible, t.layers.length]),
    [
      ['Alpha', false, true, 1],
      ['Beta', true, true, 1],
      ['Gamma', true, false, 1],
    ],
  );
  assert.deepEqual(tracks[0].layers[0], [{ label: 'one', startMs: 0, endMs: 1000 }]);
  assert.deepEqual(tracks[1].layers, [[]], 'a track with no effects still has one empty layer');
});

test('marks: rounded to the frame, dropped when empty, clipped at 0, sorted by start, "Random" skipped', () => {
  const tracks = parse(
    xsq(`
  <DisplayElements><Element type="timing" name="T" visible="1" active="1"/></DisplayElements>
  <ElementEffects>
    <Element type="timing" name="T">
      <EffectLayer>
        <Effect label="late" startTime="5012" endTime="6013"/>
        <Effect label="zero" startTime="100" endTime="110"/>
        <Effect label="backwards" startTime="3000" endTime="2000"/>
        <Effect label="Random" startTime="7000" endTime="8000"/>
        <Effect label="early" startTime="1000" endTime="2000"/>
        <Effect label="a &amp;amp; b" startTime="2000" endTime="3000"/>
        <Effect label="" startTime="3000" endTime="4000"/>
      </EffectLayer>
      <EffectLayer>
        <Effect label="second layer" startTime="0" endTime="500"/>
      </EffectLayer>
    </Element>
  </ElementEffects>`),
  );
  assert.equal(tracks.length, 1);
  assert.deepEqual(tracks[0].layers, [
    [
      { label: 'early', startMs: 1000, endMs: 2000 },
      { label: 'a & b', startMs: 2000, endMs: 3000 },
      { label: '', startMs: 3000, endMs: 4000 },
      { label: 'late', startMs: 5000, endMs: 6025 },
    ],
    [{ label: 'second layer', startMs: 0, endMs: 500 }],
  ]);
});

test('times in seconds when the root has no FixedPointTiming', () => {
  const tracks = parse(
    xsq(
      `
  <DisplayElements><Element type="timing" name="T" visible="1"/></DisplayElements>
  <ElementEffects>
    <Element type="timing" name="T">
      <EffectLayer><Effect label="s" startTime="1.5" endTime="2.0125"/></EffectLayer>
    </Element>
  </ElementEffects>`,
      { fixedPoint: false, step: '50 ms' },
    ),
  );
  // 1.5 s -> 1500 ms; 2.0125 s -> 2012 ms -> rounded to 50 ms -> 2000.
  assert.deepEqual(tracks[0].layers[0], [{ label: 's', startMs: 1500, endMs: 2000 }]);
});

test('fixed timing tracks generate marks to the rounded sequence end', () => {
  const tracks = parse(
    xsq(
      `
  <DisplayElements><Element type="timing" name="F" visible="1" active="0"/></DisplayElements>
  <ElementEffects>
    <Element type="timing" name="F" fixed="510">
      <EffectLayer><Effect label="ignored" startTime="0" endTime="100"/></EffectLayer>
    </Element>
  </ElementEffects>`,
      { duration: '2.010' },
    ),
  );
  // 510 ms at 25 ms frames rounds to 500 (510 + 12 = 522, / 25 = 20).
  assert.deepEqual(
    tracks[0].layers[0].map((m) => [m.startMs, m.endMs, m.label]),
    [
      [0, 500, ''],
      [500, 1000, ''],
      [1000, 1500, ''],
      [1500, 2000, ''],
    ],
  );
  assert.equal(tracks[0].layers.length, 1);
});

// A damaged file: xLights writes none of these. Each fixed track would go on
// until the tab is out of memory.
test('a duration or a time that is no number is 0, and the marks of fixed tracks stop at MAX_FIXED_MARKS in all', () => {
  const read = (duration: string, effect = ''): TimingTrack[] =>
    parse(
      xsq(
        `
  <DisplayElements>
    <Element type="timing" name="F"/><Element type="timing" name="G"/><Element type="timing" name="H"/><Element type="timing" name="N"/>
  </DisplayElements>
  <ElementEffects>
    <Element type="timing" name="F" fixed="50"/><Element type="timing" name="G" fixed="25"/><Element type="timing" name="H" fixed="75"/>
    <Element type="timing" name="N"><EffectLayer>${effect}<Effect label="whole" startTime="1.5" endTime="2.5"/></EffectLayer></Element>
  </ElementEffects>`,
        { duration, fixedPoint: false },
      ),
    );
  const counts = (duration: string): number[] => read(duration).map((t) => t.layers[0].length);
  for (const none of ['inf', '-inf', 'nan', '1e306']) assert.deepEqual(counts(none), [0, 0, 0, 1], none);
  for (const huge of ['0x1p40', '1e12']) {
    const [f, g, h] = read(huge).map((t) => t.layers[0]);
    assert.equal(f.length + g.length + h.length, MAX_FIXED_MARKS, huge);
    assert.deepEqual(f.slice(0, 2), [{ label: '', startMs: 0, endMs: 50 }, { label: '', startMs: 50, endMs: 100 }]);
  }
  assert.deepEqual(counts('0x10'), [320, 640, 214, 1], 'a hexadecimal duration is a number, as in xLights');
  // An hour of all three is a quarter of it.
  assert.deepEqual(counts('3601'), [72020, 144040, 48014, 1]);

  const whole = { label: 'whole', startMs: 1500, endMs: 2500 };
  for (const none of ['inf', 'nan', '1e306']) {
    assert.deepEqual(read('10', `<Effect label="a" startTime="${none}" endTime="0.5"/>`)[3].layers[0], [{ label: 'a', startMs: 0, endMs: 500 }, whole], `starts at ${none}`);
    assert.deepEqual(read('10', `<Effect label="a" startTime="0.5" endTime="${none}"/>`)[3].layers[0], [whole], `ends at ${none}`);
  }
});

function track(name: string, marks: TimingMark[], active = false): TimingTrack {
  return { name, layers: [marks], active, visible: true };
}

function even(count: number, durationMs: number, label: (i: number) => string): TimingMark[] {
  const step = durationMs / count;
  return Array.from({ length: count }, (_, i) => ({ label: label(i), startMs: Math.round(i * step), endMs: Math.round((i + 1) * step) }));
}

test('pickSectionsTrack: labelled, 3 to 60 marks, 60% coverage, active first, then fewest marks', () => {
  const D = 200_000;
  const bare = track('a', even(10, D, () => ''));
  const few = track('b', even(2, D, (i) => `s${i}`));
  const many = track('c', even(80, D, (i) => `s${i}`));
  const short = track('d', even(8, D * 0.5, (i) => `s${i}`));
  const twelve = track('e', even(12, D, (i) => `s${i}`));
  const eight = track('f', even(8, D, (i) => `s${i}`));
  const twentyActive = track('g', even(20, D, (i) => `s${i}`), true);
  assert.equal(pickSectionsTrack([bare, few, many, short], D), undefined);
  assert.equal(pickSectionsTrack([bare, twelve, eight], D), eight);
  assert.equal(pickSectionsTrack([bare, twelve, eight, twentyActive], D), twentyActive);
  assert.equal(pickSectionsTrack([], D), undefined);
});

// Short marks (onsets) at irregular starts: gaps alternate a and b ms.
function onsets(count: number, a: number, b: number): TimingMark[] {
  const out: TimingMark[] = [];
  let t = 0;
  for (let i = 0; i < count; i++) {
    out.push({ label: '', startMs: t, endMs: t + 50 });
    t += i % 2 === 0 ? a : b;
  }
  return out;
}

test('pickBeatTrack: more than 100 marks, beat-range spacing, active, regular, never the sections track', () => {
  const D = 200_000;
  const beats = track('beats', even(400, D, () => '')); // 500 ms
  const bars = track('bars', even(110, D, (i) => `${i}`)); // 1818 ms: out of the beat range
  const eighths = track('eighths', even(1000, D, () => '')); // 200 ms: out of the beat range
  const grid = track('grid', even(8000, D, () => '')); // 25 ms: a frame grid
  const sparse = track('sparse', even(50, D, () => ''));
  const ragged = track('ragged', onsets(500, 250, 550)); // short marks, irregular, spans 200 s
  assert.equal(pickBeatTrack([sparse, grid, eighths, bars, beats], D), beats);
  assert.equal(pickBeatTrack([bars, eighths], D), bars, 'out-of-range tracks still qualify, fewer marks first');
  assert.equal(pickBeatTrack([ragged, beats], D), beats, 'regular spacing beats ragged');
  assert.equal(pickBeatTrack([ragged], D), ragged, 'short marks count by the span of their starts');
  const raggedActive = { ...ragged, active: true };
  assert.equal(pickBeatTrack([beats, raggedActive], D), raggedActive);
  assert.equal(pickBeatTrack([beats], D, beats), undefined);
  assert.equal(pickBeatTrack([grid, sparse], D), undefined);
  assert.equal(pickBeatTrack([track('early', even(400, D * 0.4, () => ''))], D), undefined, 'spans under 60%');
});

test('section navigation: index at a time, next start, previous with a rewind grace', () => {
  const marks: TimingMark[] = [
    { label: 'a', startMs: 0, endMs: 10_000 },
    { label: 'b', startMs: 10_000, endMs: 20_000 },
    { label: 'c', startMs: 25_000, endMs: 30_000 },
  ];
  assert.equal(sectionIndexAt(marks, 0), 0);
  assert.equal(sectionIndexAt(marks, 9_999), 0);
  assert.equal(sectionIndexAt(marks, 10_000), 1);
  assert.equal(sectionIndexAt(marks, 22_000), -1); // in the gap
  assert.equal(sectionIndexAt(marks, 30_000), -1);
  assert.equal(sectionIndexAt([], 5), -1);

  assert.equal(nextSectionStart(marks, 0), 10_000);
  assert.equal(nextSectionStart(marks, 10_000), 25_000);
  assert.equal(nextSectionStart(marks, 26_000), undefined);

  assert.equal(prevSectionStart(marks, 15_000), 10_000); // well into b: back to its start
  assert.equal(prevSectionStart(marks, 10_500), 0); // just into b: back to a
  assert.equal(prevSectionStart(marks, 500), 0);
  assert.equal(prevSectionStart(marks, 40_000), 25_000);
});

test('msOf: seconds from integer ms come back as the same ms', () => {
  assert.equal(msOf(8.075), 8075);
  assert.equal(msOf(129.325), 129_325);
  assert.equal(msOf(0.0249), 24.9);
  assert.equal(msOf(0), 0);
  for (let ms = 0; ms <= 600_000; ms += 25) assert.equal(msOf(ms / 1000), ms, `${ms} ms`);

  // A seek to a section's start (start / 1000 seconds) marks that section current
  // and a further "next" moves past it.
  const marks: TimingMark[] = [
    { label: 'a', startMs: 0, endMs: 8075 },
    { label: 'b', startMs: 8075, endMs: 20_000 },
    { label: 'c', startMs: 20_000, endMs: 30_000 },
  ];
  const t = 8075 / 1000;
  assert.equal(sectionIndexAt(marks, msOf(t)), 1);
  assert.equal(nextSectionStart(marks, msOf(t)), 20_000);
  assert.equal(prevSectionStart(marks, msOf(t)), 0);
});

// ---------------------------------------------------------------- real show

function listSequences(dir: string): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === 'Backup' || e.name === 'RenderCache') continue;
      out.push(...listSequences(p));
    } else if (e.isFile() && e.name.toLowerCase().endsWith('.fseq')) {
      out.push(p);
    }
  }
  return out.sort();
}

test('real show: every embedded .xsq yields timing tracks and the pickers choose by shape (XLWV_SHOW)', async (t) => {
  const show = process.env.XLWV_SHOW;
  if (!show) {
    t.skip('XLWV_SHOW is not set');
    return;
  }
  const files = listSequences(path.join(show, 'Sequences'));
  let withXsq = 0;
  let withSections = 0;
  for (const [i, file] of files.entries()) {
    const access = await openFileAccess(file);
    let text: string | undefined;
    let durationMs = 0;
    try {
      const f = await openFseq(access, nodeDecoder);
      durationMs = f.info.frameCount * f.info.stepMs;
      const e = await embeddedText(f, 'XS', decompressEmbedded);
      if (e.kind === 'text') text = e.text;
    } finally {
      await access.close();
    }
    if (text === undefined) {
      t.diagnostic(`sequence ${i}: no embedded xsq`);
      continue;
    }
    withXsq++;
    const tracks = parseTimingTracks(parseXml(text));
    const sections = pickSectionsTrack(tracks, durationMs);
    const beats = pickBeatTrack(tracks, durationMs, sections);
    if (sections) withSections++;
    const counts = tracks.map((tr) => tr.layers.map((l) => l.length).join('+')).join(', ');
    t.diagnostic(
      `sequence ${i}: ${tracks.length} timing tracks, marks per layer [${counts}], ` +
        `sections index ${sections ? tracks.indexOf(sections) : 'none'}` +
        (sections ? ` (${sections.layers[0].length} marks)` : '') +
        `, beats index ${beats ? tracks.indexOf(beats) : 'none'}` +
        (beats ? ` (${beats.layers[0].length} marks)` : ''),
    );
    // Counts only in assertions: a failing deepEqual would print labels.
    for (const tr of tracks) {
      assert.ok(tr.layers.length >= 1, 'every track has a layer');
      for (const l of tr.layers) {
        for (let k = 0; k < l.length; k++) {
          assert.ok(l[k].startMs < l[k].endMs, 'marks are non-empty');
          if (k > 0) assert.ok(l[k - 1].startMs <= l[k].startMs, 'marks are sorted');
        }
      }
    }
  }
  t.diagnostic(`${files.length} sequences, ${withXsq} with an embedded xsq, ${withSections} with a sections track`);
  assert.ok(withXsq > 0, 'at least one sequence embeds its xsq');
});
