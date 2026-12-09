// 16-bit PCM WAV encoding. At speeds other than 1x AudioClock gives its audio
// element the decoded song as a WAV: a PCM file seeks by byte arithmetic, so
// the element lands on the exact sample asked for and plays the samples
// decodeAudioData made, where a compressed file's seek (a VBR MP3's table of
// contents) can land off the time it reports. AudioClock builds it in slices
// (WavBuilder) so a long song does not hold up the page. The dev sync check
// builds its click track with it too.

// The part of an AudioBuffer encodeWav reads. copyFromChannel, when there, is
// used instead of getChannelData: once a buffer source has played the song, an
// engine may answer getChannelData with a fresh copy of the whole channel.
export interface PcmSource {
  readonly numberOfChannels: number;
  readonly sampleRate: number;
  readonly length: number; // sample frames
  getChannelData(channel: number): Float32Array;
  copyFromChannel?(destination: Float32Array<ArrayBuffer>, channel: number, startInChannel?: number): void;
}

// The file has at most this many channels (the song plays in stereo).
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

// How a source's channels fold into the file's: for each file channel, the
// source channels and their weights. Web Audio's speaker down-mix, as the
// context applies when it plays the decoded buffer itself at 1x: quad (L R SL
// SR) and 5.1 (L R C LFE SL SR) fold into stereo, the LFE left out; any other
// count over two keeps the first two.
const SQRT_HALF = Math.SQRT1_2;
export function wavMix(sourceChannels: number): [number, number][][] {
  if (sourceChannels <= 1) return [[[0, 1]]];
  if (sourceChannels === 4)
    return [
      [
        [0, 0.5],
        [2, 0.5],
      ],
      [
        [1, 0.5],
        [3, 0.5],
      ],
    ];
  if (sourceChannels === 6)
    return [
      [
        [0, 1],
        [2, SQRT_HALF],
        [4, SQRT_HALF],
      ],
      [
        [1, 1],
        [2, SQRT_HALF],
        [5, SQRT_HALF],
      ],
    ];
  return [[[0, 1]], [[1, 1]]];
}

// Writes sample frames [base, base + count) of the source channels `data`,
// folded by `mix`, into `out` as interleaved 16-bit samples, clipped to
// [-1, 1]; NaN is written as 0.
function fold(out: Int16Array, data: Float32Array[], base: number, count: number, mix: [number, number][][], channels: number): void {
  for (let c = 0; c < channels; c++) {
    const terms = mix[c];
    if (terms.length === 1 && terms[0][1] === 1) {
      const d = data[terms[0][0]];
      for (let i = 0, o = c; i < count; i++, o += channels) {
        const s = d[base + i];
        out[o] = s >= 1 ? 32767 : s <= -1 ? -32768 : Math.round(s * 32767);
      }
      continue;
    }
    for (let i = 0, o = c; i < count; i++, o += channels) {
      let s = 0;
      for (const [ch, w] of terms) s += data[ch][base + i] * w;
      out[o] = s >= 1 ? 32767 : s <= -1 ? -32768 : Math.round(s * 32767);
    }
  }
}

function header(layout: WavLayout): ArrayBuffer {
  const { channels, frames, sampleRate: rate } = layout;
  const dataBytes = frames * channels * 2;
  const buf = new ArrayBuffer(WAV_HEADER_BYTES);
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
  return buf;
}

// The WAV built a slice of sample frames at a time: step() writes the next
// slice and says whether that was the last, blob() is the file once done. Each
// slice is copied into the Blob as it is written, so the 16-bit copy of the
// song is held once.
export class WavBuilder {
  readonly layout: WavLayout;
  private readonly src: PcmSource;
  private readonly sliceFrames: number;
  private readonly mix: [number, number][][];
  private readonly scratch: Float32Array<ArrayBuffer>[]; // one slice of each source channel
  private readonly whole: Float32Array[] | null; // the channels, for a source without copyFromChannel
  private readonly parts: BlobPart[];
  private next = 0;

  constructor(src: PcmSource, sliceFrames: number) {
    this.src = src;
    this.layout = wavLayout(src);
    this.sliceFrames = Math.max(1, Math.floor(sliceFrames));
    this.mix = wavMix(src.numberOfChannels);
    const used = Math.max(1, Math.min(src.numberOfChannels, 6));
    const size = Math.min(this.sliceFrames, Math.max(1, src.length));
    this.scratch = src.copyFromChannel ? Array.from({ length: used }, () => new Float32Array(size)) : [];
    this.whole = src.copyFromChannel ? null : Array.from({ length: used }, (_, c) => src.getChannelData(c));
    this.parts = [header(this.layout)];
  }

  get done(): boolean {
    return this.next >= this.layout.frames;
  }

  step(): boolean {
    if (this.done) return true;
    const { channels } = this.layout;
    const from = this.next;
    const count = Math.min(this.sliceFrames, this.layout.frames - from);
    const out = new Int16Array(count * channels);
    const data: Float32Array[] = [];
    let base = from;
    if (this.whole) data.push(...this.whole);
    else {
      base = 0;
      for (let c = 0; c < this.scratch.length; c++) {
        const s = this.scratch[c].length === count ? this.scratch[c] : this.scratch[c].subarray(0, count);
        this.src.copyFromChannel?.(s, c, from);
        data.push(s);
      }
    }
    fold(out, data, base, count, this.mix, channels);
    this.parts.push(new Blob([out]));
    this.next = from + count;
    return this.done;
  }

  blob(): Blob {
    return new Blob(this.parts, { type: 'audio/wav' });
  }
}

// The file's bytes: a 44-byte header, then the song folded to at most
// WAV_MAX_CHANNELS channels (wavMix), interleaved as 16-bit little-endian
// samples, clipped to [-1, 1]. NaN is written as 0.
export function encodeWav(src: PcmSource): ArrayBuffer {
  const layout = wavLayout(src);
  const mix = wavMix(src.numberOfChannels);
  const { channels, frames } = layout;
  const buf = new ArrayBuffer(WAV_HEADER_BYTES + frames * channels * 2);
  new Uint8Array(buf).set(new Uint8Array(header(layout)));
  // Int16Array writes in the platform's byte order; every browser platform is
  // little-endian, as WAV is. The header offset (44) keeps it aligned.
  const out = new Int16Array(buf, WAV_HEADER_BYTES, frames * channels);
  const data = Array.from({ length: Math.max(1, Math.min(src.numberOfChannels, 6)) }, (_, c) => src.getChannelData(c));
  fold(out, data, 0, frames, mix, channels);
  return buf;
}

export function wavBlob(src: PcmSource): Blob {
  return new Blob([encodeWav(src)], { type: 'audio/wav' });
}
