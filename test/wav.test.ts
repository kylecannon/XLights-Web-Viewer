// The WAV encoder AudioClock gives its audio element (src/web/wav.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodeWav, WAV_HEADER_BYTES } from '../src/web/wav.ts';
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

test('encodeWav: more than two channels keeps the first two; mono stays mono', () => {
  const ch = (x: number): Float32Array => Float32Array.from([x, x]);
  const six = new DataView(encodeWav(source([ch(0.1), ch(0.2), ch(0.3), ch(0.4), ch(0.5), ch(0.6)], 48000)));
  assert.equal(six.getUint16(22, true), 2);
  assert.equal(six.getInt16(WAV_HEADER_BYTES + 2, true), Math.round(0.2 * 32767));
  assert.equal(six.byteLength, WAV_HEADER_BYTES + 2 * 2 * 2);
  const mono = new DataView(encodeWav(source([ch(0.1)], 22050)));
  assert.equal(mono.getUint16(22, true), 1);
  assert.equal(mono.getUint32(28, true), 22050 * 2);
});
