// The Record button's pure parts (src/web/recorder.ts): the type chosen from
// what the browser supports, the recording size, what of the canvas goes where
// in it, the file name and the notices. Also the song tap's delay (audio.ts),
// against a stand-in AudioContext.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nextTapDelay, openSongTap, sharedAudioContext, TAP_CHECK_MS, TAP_MAX_DELAY_S, TAP_RETUNE_S } from '../src/web/audio.ts';
import {
  chooseRecordType,
  copyRects,
  extensionFor,
  fitRecordSize,
  fitRect,
  MAX_RECORD_HEIGHT,
  MAX_RECORD_WIDTH,
  RECORD_TYPES,
  recordingFileName,
  recordUnavailableReason,
  safeFileStem,
  stopNotice,
} from '../src/web/recorder.ts';

const only = (...types: string[]) => (t: string): boolean => types.includes(t);

test('MP4 with H.264 and AAC is preferred when the browser has it', () => {
  const all = (): boolean => true;
  assert.equal(chooseRecordType(all, true), 'video/mp4;codecs=avc1.640033,mp4a.40.2');
  assert.equal(chooseRecordType(all, false), 'video/mp4;codecs=avc1.640033');
});

test('a lower H.264 profile string is tried before WebM', () => {
  assert.equal(chooseRecordType(only('video/mp4;codecs=avc1,mp4a.40.2', 'video/webm;codecs=vp9,opus'), true), 'video/mp4;codecs=avc1,mp4a.40.2');
  assert.equal(chooseRecordType(only('video/mp4;codecs=avc1.42E01E', 'video/webm;codecs=vp9'), false), 'video/mp4;codecs=avc1.42E01E');
});

test('without MP4, WebM with VP9 then VP8 and Opus', () => {
  assert.equal(chooseRecordType(only('video/webm;codecs=vp8,opus', 'video/webm;codecs=vp9,opus'), true), 'video/webm;codecs=vp9,opus');
  assert.equal(chooseRecordType(only('video/webm;codecs=vp8,opus'), true), 'video/webm;codecs=vp8,opus');
  assert.equal(chooseRecordType(only('video/webm;codecs=vp8'), false), 'video/webm;codecs=vp8');
});

test('a sequence with no song asks only for video codecs', () => {
  for (const t of RECORD_TYPES.videoOnly) assert.ok(!/mp4a|opus/.test(t), t);
  for (const t of RECORD_TYPES.withAudio) assert.ok(/mp4a|opus/.test(t), t);
  // An audio+video type is never chosen for a picture-only recording.
  assert.equal(chooseRecordType(only('video/mp4;codecs=avc1.640033,mp4a.40.2'), false), undefined);
});

test('no supported type, or a predicate that throws, gives undefined', () => {
  assert.equal(chooseRecordType(() => false, true), undefined);
  assert.equal(
    chooseRecordType(() => {
      throw new Error('bad type');
    }, true),
    undefined,
  );
  // One throwing type does not hide a later supported one.
  assert.equal(
    chooseRecordType((t) => {
      if (t.startsWith('video/mp4')) throw new Error('bad type');
      return t === 'video/webm;codecs=vp9,opus';
    }, true),
    'video/webm;codecs=vp9,opus',
  );
});

test('the recording keeps the canvas size when it fits, an odd side rounded down', () => {
  assert.deepEqual(fitRecordSize(1920, 1080), { width: 1920, height: 1080 });
  assert.deepEqual(fitRecordSize(1441, 901), { width: 1440, height: 900 });
  assert.deepEqual(fitRecordSize(1441, 900), { width: 1440, height: 900 });
  assert.deepEqual(fitRecordSize(3, 3), { width: 2, height: 2 });
  assert.deepEqual(fitRecordSize(1, 1), { width: 2, height: 2 });
  assert.deepEqual(fitRecordSize(0, Number.NaN), { width: 2, height: 2 });
});

test('a larger canvas is scaled down to fit 3840x2160, shape kept', () => {
  // A 5K Retina window, 16:9.
  assert.deepEqual(fitRecordSize(5120, 2880), { width: 3840, height: 2160 });
  // Wider than 16:9: the width limits.
  assert.deepEqual(fitRecordSize(6016, 2400), { width: 3840, height: 1532 });
  // Taller than 16:9: the height limits.
  assert.deepEqual(fitRecordSize(3200, 3000), { width: 2304, height: 2160 });
  for (const [w, h] of [
    [7681, 4321],
    [3841, 2161],
    [12345, 6789],
    [2161, 9999],
  ]) {
    const r = fitRecordSize(w, h);
    assert.ok(r.width <= MAX_RECORD_WIDTH && r.height <= MAX_RECORD_HEIGHT, `${w}x${h} -> ${r.width}x${r.height}`);
    assert.equal(r.width % 2, 0);
    assert.equal(r.height % 2, 0);
    assert.ok(Math.abs(r.width / r.height - w / h) < 0.01, `${w}x${h} shape`);
  }
});

test('a canvas resized while recording is drawn centred, shape kept', () => {
  assert.deepEqual(fitRect(1920, 1080, 1920, 1080), { x: 0, y: 0, width: 1920, height: 1080 });
  assert.deepEqual(fitRect(3840, 2160, 1920, 1080), { x: 0, y: 0, width: 1920, height: 1080 });
  // Narrower: bars left and right.
  assert.deepEqual(fitRect(1000, 1000, 1920, 1080), { x: 420, y: 0, width: 1080, height: 1080 });
  // Wider: bars above and below.
  assert.deepEqual(fitRect(2000, 500, 1920, 1080), { x: 0, y: 300, width: 1920, height: 480 });
  assert.deepEqual(fitRect(0, 0, 640, 360), { x: 0, y: 0, width: 640, height: 360 });
});

test('a canvas that fits is copied 1:1, an odd last column or row left off', () => {
  for (const [w, h] of [
    [1920, 1080],
    [1441, 901],
    [1441, 900],
    [1440, 901],
  ]) {
    const size = fitRecordSize(w, h);
    const { src, dst } = copyRects(w, h, size.width, size.height);
    // Same size and place on both sides: no resampling.
    assert.deepEqual(src, dst, `${w}x${h}`);
    assert.deepEqual(dst, { x: 0, y: 0, width: size.width, height: size.height }, `${w}x${h}`);
  }
});

test('a canvas the recording does not match 1:1 is scaled to fit', () => {
  // Downscaled at the start.
  assert.deepEqual(copyRects(5120, 2880, 3840, 2160), { src: { x: 0, y: 0, width: 5120, height: 2880 }, dst: { x: 0, y: 0, width: 3840, height: 2160 } });
  // Resized while recording: smaller, or two pixels over.
  assert.deepEqual(copyRects(1000, 1000, 1920, 1080).dst, { x: 420, y: 0, width: 1080, height: 1080 });
  assert.deepEqual(copyRects(1922, 1080, 1920, 1080).src, { x: 0, y: 0, width: 1922, height: 1080 });
  assert.deepEqual(copyRects(1, 1, 2, 2), { src: { x: 0, y: 0, width: 1, height: 1 }, dst: { x: 0, y: 0, width: 2, height: 2 } });
});

test('the extension follows the type MediaRecorder writes', () => {
  assert.equal(extensionFor('video/mp4;codecs=avc1.640033,mp4a.40.2'), 'mp4');
  assert.equal(extensionFor('video/mp4'), 'mp4');
  assert.equal(extensionFor('video/webm;codecs=vp9,opus'), 'webm');
  assert.equal(extensionFor('Video/WebM'), 'webm');
  assert.equal(extensionFor('video/x-matroska;codecs=avc1'), 'mkv');
  assert.equal(extensionFor(''), 'webm');
});

test('the file name is the label, the local date and time, and the extension', () => {
  const at = new Date(2026, 11, 9, 7, 5, 3); // local time: the zone does not matter
  assert.equal(recordingFileName('Demo Song', at, 'video/mp4;codecs=avc1,mp4a.40.2'), 'Demo Song 2026-12-09 07.05.03.mp4');
  assert.equal(recordingFileName('Demo Song', at, 'video/webm;codecs=vp9,opus'), 'Demo Song 2026-12-09 07.05.03.webm');
  assert.equal(recordingFileName('', at, 'video/webm'), 'Recording 2026-12-09 07.05.03.webm');
  assert.equal(recordingFileName(' ... ', at, 'video/mp4'), 'Recording 2026-12-09 07.05.03.mp4');
  assert.ok(!recordingFileName('a', at, 'video/mp4').includes(':'));
});

test('the label is made safe for macOS, Windows and Linux file systems', () => {
  assert.equal(safeFileStem('Intro: Part 1/2'), 'Intro Part 1 2');
  assert.equal(safeFileStem('a\\b<c>d"e|f?g*h'), 'a b c d e f g h');
  assert.equal(safeFileStem('tab\there\nnewline\u0000nul'), 'tab here newline nul');
  assert.equal(safeFileStem('.hidden'), 'hidden');
  assert.equal(safeFileStem('trailing dots... '), 'trailing dots');
  assert.equal(safeFileStem('Made Up Show.fseq'), 'Made Up Show');
  assert.equal(safeFileStem('Café Lights'), 'Café Lights');
  assert.equal(safeFileStem('é'), 'é'); // NFC, as macOS shows it
  assert.equal(safeFileStem('///'), '');
});

test('a long label is cut on a character boundary to at most 150 UTF-8 bytes', () => {
  const ascii = safeFileStem('x'.repeat(400));
  assert.equal(ascii.length, 150);
  // Four-byte characters: 37 fit, none is split.
  const emoji = safeFileStem('\u{1F384}'.repeat(100));
  assert.equal(new TextEncoder().encode(emoji).length, 148);
  assert.equal(Array.from(emoji).length, 37);
  assert.ok(Array.from(emoji).every((c) => c === '\u{1F384}'));
  // A cut that ends on a space leaves no trailing space.
  const spaced = safeFileStem(`${'y'.repeat(149)} zzz`);
  assert.equal(spaced, 'y'.repeat(149));
});

test('a notice says why a recording stopped, except for the person\'s Stop', () => {
  const name = 'Demo 2026-12-09 07.05.03.mp4';
  assert.equal(stopNotice('user', name), undefined);
  for (const reason of ['end', 'load', 'hidden', 'closed', 'error'] as const) {
    const text = stopNotice(reason, name, 'encoder gone');
    assert.ok(text && text.includes(name), reason);
    assert.ok(!text.includes('Nothing was recorded'), reason);
  }
  assert.match(stopNotice('end', name) ?? '', /end of the sequence/);
  assert.match(stopNotice('load', name) ?? '', /another sequence/);
  assert.match(stopNotice('hidden', name) ?? '', /tab was hidden/);
  assert.match(stopNotice('error', name, 'encoder gone') ?? '', /failed \(encoder gone\)/);
  assert.match(stopNotice('error', name) ?? '', /^Recording failed\. /);
});

test('when nothing was delivered the notice names no file, also after a Stop', () => {
  // The encoder failed before the first slice: no data, no download.
  const failed = stopNotice('error', undefined, 'encoder gone') ?? '';
  assert.match(failed, /^Recording failed \(encoder gone\)\. Nothing was recorded, so no file was saved\.$/);
  assert.ok(!/saved as/.test(failed));
  for (const reason of ['user', 'end', 'load', 'hidden', 'closed'] as const) {
    const text = stopNotice(reason, undefined) ?? '';
    assert.match(text, /Nothing was recorded, so no file was saved\.$/, reason);
    assert.ok(!/Saved /.test(text), reason);
  }
});

test('the reason recording is unavailable names what the browser lacks', () => {
  assert.equal(recordUnavailableReason({ mediaRecorder: true, captureStream: true, videoType: 'video/webm;codecs=vp8' }), undefined);
  assert.match(recordUnavailableReason({ mediaRecorder: false, captureStream: true, videoType: undefined }) ?? '', /MediaRecorder/);
  assert.match(recordUnavailableReason({ mediaRecorder: true, captureStream: false, videoType: 'video/webm' }) ?? '', /captureStream/);
  assert.match(recordUnavailableReason({ mediaRecorder: true, captureStream: true, videoType: undefined }) ?? '', /MP4|WebM/);
});

// ------------------------------------------------------------------ the song tap

test('the tap delay takes the first measured lag at once, then moves only for a clear change', () => {
  assert.deepEqual(nextTapDelay(undefined, 0.2), { value: 0.2, glide: false });
  // Jitter of a few ms around the value set is left alone.
  assert.equal(nextTapDelay(0.2, 0.21), undefined);
  assert.equal(nextTapDelay(0.2, 0.19), undefined);
  // A new output device: glide to it.
  assert.deepEqual(nextTapDelay(0.2, 0.201 + TAP_RETUNE_S), { value: 0.201 + TAP_RETUNE_S, glide: true });
  assert.deepEqual(nextTapDelay(0.2, 0.05), { value: 0.05, glide: true });
  // Kept within what the delay node can do.
  assert.deepEqual(nextTapDelay(undefined, 5), { value: TAP_MAX_DELAY_S, glide: false });
  assert.deepEqual(nextTapDelay(undefined, -1), { value: 0, glide: false });
  assert.deepEqual(nextTapDelay(undefined, Number.NaN), { value: 0, glide: false });
});

// A stand-in for the parts of AudioContext openSongTap uses. It starts
// suspended with only a reported latency; getOutputTimestamp() has a reading
// once the test sets one.
class FakeParam {
  value = 0;
  calls: string[] = [];
  setValueAtTime(v: number): this {
    this.calls.push('set');
    this.value = v;
    return this;
  }
  setTargetAtTime(v: number): this {
    this.calls.push('glide');
    this.value = v; // where the glide ends
    return this;
  }
}

const fakeNode = () => ({ connect(): void {}, disconnect(): void {} });

class FakeAudioContext {
  state = 'suspended';
  currentTime = 0;
  outputLatency = 0;
  baseLatency = 0.01;
  destination = fakeNode();
  stamp = { contextTime: 0, performanceTime: 0 };
  delays: FakeParam[] = [];
  resume(): Promise<void> {
    return Promise.resolve();
  }
  getOutputTimestamp(): { contextTime: number; performanceTime: number } {
    return { ...this.stamp };
  }
  createGain() {
    return { ...fakeNode(), context: this, gain: new FakeParam() };
  }
  createMediaStreamDestination() {
    return { ...fakeNode(), stream: { getTracks: (): { stop(): void }[] => [] } };
  }
  createDelay() {
    const delayTime = new FakeParam();
    this.delays.push(delayTime);
    return { ...fakeNode(), delayTime };
  }
  createConstantSource() {
    return { ...fakeNode(), offset: new FakeParam(), start(): void {}, stop(): void {} };
  }
}

test('a tap opened before the context runs takes the measured lag once there is one', () => {
  const g = globalThis as unknown as { AudioContext?: unknown };
  const had = g.AudioContext;
  g.AudioContext = FakeAudioContext;
  try {
    // Recording is the first gesture: the context is still suspended.
    const tap = openSongTap();
    const ctx = sharedAudioContext() as unknown as FakeAudioContext;
    const delay = ctx.delays[ctx.delays.length - 1];
    assert.equal(delay.value, 0.01); // the reported estimate
    tap.update(1000);
    assert.deepEqual(delay.calls, []); // not running: nothing measured

    // Running: the sample rendered at context time 10.0 is audible at
    // performance time 5000, when the context has rendered to 10.2.
    ctx.state = 'running';
    ctx.stamp = { contextTime: 10.0, performanceTime: 5000 };
    ctx.currentTime = 10.2;
    tap.update(5000);
    assert.deepEqual(delay.calls, ['set']);
    assert.ok(Math.abs(delay.value - 0.2) < 1e-9, `${delay.value}`);

    // Not measured again within TAP_CHECK_MS.
    ctx.currentTime = 10.9;
    tap.update(5000 + TAP_CHECK_MS - 1);
    assert.deepEqual(delay.calls, ['set']);

    // A reading 10 ms off (one audio callback of jitter): left alone.
    ctx.currentTime = 10.0 + 0.3 + 0.21;
    tap.update(5300);
    assert.deepEqual(delay.calls, ['set']);

    // One stray reading 60 ms off, then back: no glide out and back.
    ctx.currentTime = 10.0 + 0.6 + 0.26;
    tap.update(5600);
    ctx.currentTime = 10.0 + 0.9 + 0.2;
    tap.update(5900);
    assert.deepEqual(delay.calls, ['set']);

    // Off one way then the other: still no glide.
    ctx.currentTime = 10.0 + 1.2 + 0.26;
    tap.update(6200);
    ctx.currentTime = 10.0 + 1.5 + 0.14;
    tap.update(6500);
    assert.deepEqual(delay.calls, ['set']);

    // The output device changes to one with 350 ms lag: after two checks
    // agree, the delay glides there.
    ctx.currentTime = 10.0 + 1.8 + 0.35;
    tap.update(6800);
    assert.deepEqual(delay.calls, ['set']);
    ctx.currentTime = 10.0 + 2.1 + 0.35;
    tap.update(7100);
    assert.deepEqual(delay.calls, ['set', 'glide']);
    assert.ok(Math.abs(delay.value - 0.35) < 1e-9, `${delay.value}`);

    // Closed: update() does nothing.
    tap.close();
    ctx.currentTime = 20;
    tap.update(9000);
    assert.deepEqual(delay.calls, ['set', 'glide']);

    // A tap opened while the context runs starts from the measurement and
    // does not jump again.
    const now = performance.now();
    ctx.stamp = { contextTime: 30.0, performanceTime: now };
    ctx.currentTime = 30.15;
    const tap2 = openSongTap();
    const delay2 = ctx.delays[ctx.delays.length - 1];
    assert.ok(Math.abs(delay2.value - 0.15) < 0.01, `${delay2.value}`);
    tap2.update(now);
    assert.deepEqual(delay2.calls, []);
    tap2.close();
  } finally {
    g.AudioContext = had;
  }
});
