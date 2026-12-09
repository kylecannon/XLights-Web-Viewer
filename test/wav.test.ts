// The WAV encoder AudioClock gives its audio element (src/web/wav.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodeWav, WAV_HEADER_BYTES, WavBuilder } from '../src/web/wav.ts';
import type { PcmSource } from '../src/web/wav.ts';

function source(channels: Float32Array[], sampleRate: number): PcmSource {
  return { numberOfChannels: channels.length, sampleRate, length: channels[0].length, getChannelData: (c) => channels[c] };
}

test('encodeWav: a 16-bit PCM header that matches the samples', () => {
  const buf = encodeWav(source([new Float32Array(480), new Float32Array(480)], 48000));
  const v = new DataView(buf);
  const str = (o: number): string => String.fromCharCode(...new Uint8Array(buf, o, 4));
  assert.equal(str(0), 'RIFF');
  assert.equal(v.getUint32(4, true), buf.byteLength - 8);
  assert.equal(str(8), 'WAVE');
  assert.equal(str(12), 'fmt ');
  assert.equal(v.getUint16(20, true), 1); // PCM
  assert.equal(v.getUint16(22, true), 2);
  assert.equal(v.getUint32(24, true), 48000);
  assert.equal(v.getUint32(28, true), 48000 * 4);
  assert.equal(v.getUint16(32, true), 4);
  assert.equal(v.getUint16(34, true), 16);
  assert.equal(str(36), 'data');
  assert.equal(v.getUint32(40, true), 480 * 4);
  assert.equal(buf.byteLength, WAV_HEADER_BYTES + 480 * 4);
});

test('encodeWav: samples interleave, round to 16 bits and clip', () => {
  const left = Float32Array.from([0, 0.5, -0.5, 1, -1, 2, -2, Number.NaN]);
  const right = Float32Array.from([0.25, 0, 0, 0, 0, 0, 0, 0]);
  const buf = encodeWav(source([left, right], 44100));
  const v = new DataView(buf);
  const at = (frame: number, ch: number): number => v.getInt16(WAV_HEADER_BYTES + (frame * 2 + ch) * 2, true);
  assert.deepEqual(
    [0, 1, 2, 3, 4, 5, 6, 7].map((i) => at(i, 0)),
    [0, Math.round(0.5 * 32767), Math.round(-0.5 * 32767), 32767, -32768, 32767, -32768, 0],
  );
  assert.equal(at(0, 1), Math.round(0.25 * 32767));
});

test('encodeWav: 5.1 and quad fold into stereo as the speakers would hear them; three channels keep the first two; mono stays mono', () => {
  const ch = (x: number): Float32Array => Float32Array.from([x, x]);
  const at = (v: DataView, frame: number, c: number): number => v.getInt16(WAV_HEADER_BYTES + (frame * 2 + c) * 2, true);
  // L R C LFE SL SR: the centre and each surround at 1/sqrt(2), no LFE.
  const six = new DataView(encodeWav(source([ch(0.1), ch(0.2), ch(0.3), ch(0.4), ch(0.05), ch(0.06)], 48000)));
  assert.equal(six.getUint16(22, true), 2);
  assert.equal(six.byteLength, WAV_HEADER_BYTES + 2 * 2 * 2);
  assert.equal(at(six, 1, 0), Math.round((0.1 + Math.SQRT1_2 * (0.3 + 0.05)) * 32767));
  assert.equal(at(six, 1, 1), Math.round((0.2 + Math.SQRT1_2 * (0.3 + 0.06)) * 32767));
  // L R SL SR: each side averaged with its surround.
  const quad = new DataView(encodeWav(source([ch(0.1), ch(0.2), ch(0.3), ch(0.4)], 48000)));
  assert.equal(at(quad, 0, 0), Math.round(0.5 * (0.1 + 0.3) * 32767));
  assert.equal(at(quad, 0, 1), Math.round(0.5 * (0.2 + 0.4) * 32767));
  const three = new DataView(encodeWav(source([ch(0.1), ch(0.2), ch(0.3)], 48000)));
  assert.equal(at(three, 0, 1), Math.round(0.2 * 32767));
  const mono = new DataView(encodeWav(source([ch(0.1)], 22050)));
  assert.equal(mono.getUint16(22, true), 1);
  assert.equal(mono.getUint32(28, true), 22050 * 2);
});

test('WavBuilder: slice by slice it makes the same file as encodeWav, from copyFromChannel or getChannelData', async () => {
  const n = 1000;
  const chans = Array.from({ length: 6 }, (_, c) => Float32Array.from({ length: n }, (_, i) => Math.sin(i * 0.01 * (c + 1)) * 0.4));
  let wholeReads = 0;
  const copying: PcmSource = {
    numberOfChannels: 6,
    sampleRate: 44100,
    length: n,
    getChannelData: (c) => {
      wholeReads++;
      return chans[c];
    },
    copyFromChannel: (dest, c, start = 0) => dest.set(chans[c].subarray(start, start + dest.length)),
  };
  for (const src of [copying, source(chans.slice(0, 2), 44100)]) {
    const whole = new Uint8Array(encodeWav(src));
    wholeReads = 0;
    const builder = new WavBuilder(src, 300);
    let steps = 0;
    while (!builder.step()) steps++;
    assert.equal(steps, 3, 'four slices of 300 for 1000 frames');
    if (src === copying) assert.equal(wholeReads, 0, 'slices are copied, not whole channels read');
    const built = new Uint8Array(await builder.blob().arrayBuffer());
    assert.equal(builder.blob().type, 'audio/wav');
    assert.deepEqual(built, whole);
  }
});
