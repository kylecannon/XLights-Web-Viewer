// The song's sound for one sequence frame, for a frame step (frame-step.ts).
//
// The song is held once, as the 16-bit WAV AudioClock gives its media element
// (wav.ts); no second decoded copy is kept for this. A step reads its frame's
// bytes out of that Blob (Blob.slice at the sample offsets, a few kilobytes),
// turns them into a small AudioBuffer and plays it once with an
// AudioBufferSourceNode through a gain envelope into the song's own gain node,
// so it takes the song's volume path. It plays forwards at 1x whatever the
// playback speed, fades in and out over FRAME_FADE_S so it does not click, and
// a new step fades out the slice before it so a held key does not pile them
// up. A frame at or past the song's end (the silent tail) plays nothing.
//
// Sample frame i covers [i / rate, (i + 1) / rate). A sequence frame's slice
// runs from the sample sounding at its start to the one sounding at the next
// frame's start, worked out in whole milliseconds so 25 ms at 44.1 kHz (1102.5
// samples) never drifts: the slices of consecutive frames tile the song.

import { WAV_HEADER_BYTES } from './wav.ts';
import type { WavLayout } from './wav.ts';

// The fade at each end of a slice and when a newer step cuts one short.
export const FRAME_FADE_S = 0.003;

// A slice of the WAV: sample frames [first, first + count) and their bytes
// [byteStart, byteEnd).
export interface FrameSlice {
  first: number;
  count: number;
  byteStart: number;
  byteEnd: number;
}

// The sample frame sounding at `ms` (whole or fractional milliseconds).
function sampleAt(ms: number, rate: number): number {
  // ms * rate is a whole number for whole ms; the margin covers fractional ms.
  return Math.floor((ms * rate) / 1000 + 1e-6);
}

// The slice of the song for sequence frame `frame` of stepMs, clamped to the
// song; undefined when the frame starts at or past the song's end.
export function frameSlice(frame: number, stepMs: number, wav: WavLayout): FrameSlice | undefined {
  if (!(frame >= 0) || !(stepMs > 0) || !(wav.sampleRate > 0)) return undefined;
  const first = sampleAt(frame * stepMs, wav.sampleRate);
  if (first >= wav.frames) return undefined;
  const end = Math.min(wav.frames, sampleAt((frame + 1) * stepMs, wav.sampleRate));
  if (end <= first) return undefined;
  const bytesPerFrame = wav.channels * 2;
  return { first, count: end - first, byteStart: WAV_HEADER_BYTES + first * bytesPerFrame, byteEnd: WAV_HEADER_BYTES + end * bytesPerFrame };
}

interface Playing {
  source: AudioBufferSourceNode;
  env: GainNode;
}

// Plays frame slices of one WAV into `out`. close() stops what plays and
// ignores reads still in flight.
export class FrameSound {
  private readonly ctx: AudioContext;
  private readonly out: AudioNode;
  private readonly wav: Blob;
  private readonly layout: WavLayout;
  private token = 0;
  private current: Playing | null = null;
  private closed = false;

  constructor(ctx: AudioContext, out: AudioNode, wav: Blob, layout: WavLayout) {
    this.ctx = ctx;
    this.out = out;
    this.wav = wav;
    this.layout = layout;
  }

  // Stops the slice playing (a short fade), then plays sequence frame `frame`'s
  // slice, or nothing past the song's end. Resolves once it has started, or
  // been dropped for a newer step.
  async play(frame: number, stepMs: number): Promise<void> {
    this.stop();
    const token = this.token;
    if (this.closed) return;
    const slice = frameSlice(frame, stepMs, this.layout);
    if (!slice) return;
    const ctx = this.ctx;
    if (ctx.state !== 'running') void ctx.resume();
    const bytes = await this.wav.slice(slice.byteStart, slice.byteEnd).arrayBuffer();
    if (token !== this.token || this.closed) return;
    const { channels, sampleRate } = this.layout;
    const pcm = new Int16Array(bytes, 0, slice.count * channels);
    const buffer = ctx.createBuffer(channels, slice.count, sampleRate);
    for (let c = 0; c < channels; c++) {
      const data = buffer.getChannelData(c);
      for (let i = 0, o = c; i < slice.count; i++, o += channels) data[i] = Math.max(-1, pcm[o] / 32767);
    }
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    const env = ctx.createGain();
    const at = ctx.currentTime;
    const length = slice.count / sampleRate;
    const fade = Math.min(FRAME_FADE_S, length / 2);
    env.gain.setValueAtTime(0, at);
    env.gain.linearRampToValueAtTime(1, at + fade);
    env.gain.setValueAtTime(1, at + length - fade);
    env.gain.linearRampToValueAtTime(0, at + length);
    source.connect(env);
    env.connect(this.out);
    const playing: Playing = { source, env };
    source.onended = (): void => {
      source.disconnect();
      env.disconnect();
      if (this.current === playing) this.current = null;
    };
    source.start(at);
    this.current = playing;
  }

  // Fades out the slice playing, if any, over FRAME_FADE_S, and drops a slice
  // still being read.
  stop(): void {
    this.token++;
    const p = this.current;
    if (!p) return;
    this.current = null;
    const at = this.ctx.currentTime;
    const g = p.env.gain;
    g.cancelScheduledValues(at);
    g.setValueAtTime(g.value, at);
    g.linearRampToValueAtTime(0, at + FRAME_FADE_S);
    try {
      p.source.stop(at + FRAME_FADE_S);
    } catch {
      // already stopped
    }
  }

  close(): void {
    this.closed = true;
    this.stop();
  }
}
