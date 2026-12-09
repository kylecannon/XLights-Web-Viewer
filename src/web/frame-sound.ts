// The song's sound for one sequence frame, for a frame step (frame-step.ts).
//
// The song is held once, as the AudioBuffer AudioClock decoded and plays at
// 1x; no second copy is kept for this. A step copies its frame's samples out
// of that buffer into a small AudioBuffer (a few thousand samples per channel)
// and plays it once with an AudioBufferSourceNode through a gain envelope into
// the song's own gain node, so it takes the song's volume path. It plays
// forwards at 1x whatever the playback speed, fades in and out over
// FRAME_FADE_S so it does not click, and a new step fades out the slice before
// it so a held key does not pile them up. A frame at or past the song's end
// (the silent tail) plays nothing.
//
// Sample frame i covers [i / rate, (i + 1) / rate). A sequence frame's slice
// runs from the sample sounding at its start to the one sounding at the next
// frame's start, worked out in whole milliseconds so 25 ms at 44.1 kHz (1102.5
// samples) never drifts: the slices of consecutive frames tile the song.

// The fade at each end of a slice and when a newer step cuts one short.
export const FRAME_FADE_S = 0.003;

// The part of an AudioBuffer a step reads. copyFromChannel, not
// getChannelData: once a buffer source has played the song, an engine may
// answer getChannelData with a fresh copy of the whole channel.
export interface SongSamples {
  readonly numberOfChannels: number;
  readonly sampleRate: number;
  readonly length: number; // sample frames
  copyFromChannel(destination: Float32Array<ArrayBuffer>, channel: number, startInChannel?: number): void;
}

// A slice of the song: sample frames [first, first + count).
export interface FrameSlice {
  first: number;
  count: number;
}

// The sample frame sounding at `ms` (whole or fractional milliseconds).
function sampleAt(ms: number, rate: number): number {
  // ms * rate is a whole number for whole ms; the margin covers fractional ms.
  return Math.floor((ms * rate) / 1000 + 1e-6);
}

// The slice of a song of `frames` sample frames at `sampleRate` for sequence
// frame `frame` of stepMs, clamped to the song; undefined when the frame starts
// at or past the song's end.
export function frameSlice(frame: number, stepMs: number, song: { readonly sampleRate: number; readonly frames: number }): FrameSlice | undefined {
  if (!(frame >= 0) || !(stepMs > 0) || !(song.sampleRate > 0)) return undefined;
  const first = sampleAt(frame * stepMs, song.sampleRate);
  if (first >= song.frames) return undefined;
  const end = Math.min(song.frames, sampleAt((frame + 1) * stepMs, song.sampleRate));
  if (end <= first) return undefined;
  return { first, count: end - first };
}

interface Playing {
  source: AudioBufferSourceNode;
  env: GainNode;
}

// Plays frame slices of one song into `out`. close() stops what plays.
export class FrameSound {
  private readonly ctx: AudioContext;
  private readonly out: AudioNode;
  private readonly song: SongSamples;
  private current: Playing | null = null;
  private closed = false;

  constructor(ctx: AudioContext, out: AudioNode, song: SongSamples) {
    this.ctx = ctx;
    this.out = out;
    this.song = song;
  }

  // Stops the slice playing (a short fade), then plays sequence frame `frame`'s
  // slice, or nothing past the song's end. Resolves once it has started.
  play(frame: number, stepMs: number): Promise<void> {
    this.stop();
    if (this.closed) return Promise.resolve();
    const song = this.song;
    const slice = frameSlice(frame, stepMs, { sampleRate: song.sampleRate, frames: song.length });
    if (!slice) return Promise.resolve();
    const ctx = this.ctx;
    if (ctx.state !== 'running') void ctx.resume();
    const channels = song.numberOfChannels;
    const buffer = ctx.createBuffer(channels, slice.count, song.sampleRate);
    // The new buffer has not been played, so its own channels are its storage.
    for (let c = 0; c < channels; c++) song.copyFromChannel(buffer.getChannelData(c), c, slice.first);
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    const env = ctx.createGain();
    const at = ctx.currentTime;
    const length = slice.count / song.sampleRate;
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
    return Promise.resolve();
  }

  // Fades out the slice playing, if any, over FRAME_FADE_S.
  stop(): void {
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
