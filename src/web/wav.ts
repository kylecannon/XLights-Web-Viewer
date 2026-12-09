// 16-bit PCM WAV encoding. AudioClock gives its audio element the decoded song
// as a WAV: a PCM file seeks by byte arithmetic, so the element lands on the
// exact sample asked for and plays the samples decodeAudioData made, where a
// compressed file's seek (a VBR MP3's table of contents) can land off the time
// it reports. The dev sync check builds its click track with it too, and a
// frame step reads its slice of the song back out of the same file
// (frame-sound.ts), so the song is held once.

// The part of an AudioBuffer encodeWav reads.
export interface PcmSource {
  readonly numberOfChannels: number;
  readonly sampleRate: number;
  readonly length: number; // sample frames
  getChannelData(channel: number): Float32Array;
}

// Channels beyond this are left out (the song plays in stereo).
export const WAV_MAX_CHANNELS = 2;
export const WAV_HEADER_BYTES = 44;

// What encodeWav writes for a source: the channels kept, the whole-number
// sample rate and the sample frames. Sample frame i of the file starts at byte
// WAV_HEADER_BYTES + i * channels * 2.
export interface WavLayout {
  readonly channels: number;
  readonly sampleRate: number;
  readonly frames: number;
}

export function wavLayout(src: PcmSource): WavLayout {
  return { channels: Math.max(1, Math.min(WAV_MAX_CHANNELS, src.numberOfChannels)), sampleRate: Math.round(src.sampleRate), frames: src.length };
}

// The file's bytes: a 44-byte header, then the first WAV_MAX_CHANNELS channels
// interleaved as 16-bit little-endian samples, clipped to [-1, 1].
export function encodeWav(src: PcmSource): ArrayBuffer {
  const { channels, frames, sampleRate: rate } = wavLayout(src);
  const dataBytes = frames * channels * 2;
  const buf = new ArrayBuffer(WAV_HEADER_BYTES + dataBytes);
  const v = new DataView(buf);
  const str = (o: number, s: string): void => {
    for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i));
  };
  str(0, 'RIFF');
  v.setUint32(4, 36 + dataBytes, true);
  str(8, 'WAVE');
  str(12, 'fmt ');
  v.setUint32(16, 16, true); // fmt chunk size
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, channels, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * channels * 2, true); // bytes per second
  v.setUint16(32, channels * 2, true); // bytes per frame
  v.setUint16(34, 16, true); // bits per sample
  str(36, 'data');
  v.setUint32(40, dataBytes, true);
  // Int16Array writes in the platform's byte order; every browser platform is
  // little-endian, as WAV is. The header offset (44) keeps it aligned.
  const out = new Int16Array(buf, WAV_HEADER_BYTES, frames * channels);
  for (let c = 0; c < channels; c++) {
    const data = src.getChannelData(c);
    for (let i = 0, o = c; i < frames; i++, o += channels) {
      const s = data[i];
      out[o] = s >= 1 ? 32767 : s <= -1 ? -32768 : Math.round(s * 32767);
    }
  }
  return buf;
}

export function wavBlob(src: PcmSource): Blob {
  return new Blob([encodeWav(src)], { type: 'audio/wav' });
}
