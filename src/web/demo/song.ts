// The demo show's song, synthesised from the score (score.ts): mono, 44.1 kHz,
// 32 s. Drums, a bass, a pad, an arpeggio in the Drop and a riser in the
// Build. The noise comes from a seeded generator, so the samples are the same
// from run to run on one engine (Math.sin and Math.tanh may differ between
// engines in the last bits).

import { makeRng } from '../../core/show-writer.ts';
import { wavBlob } from '../wav.ts';
import { BEAT_S, chordAt, HITS, midiHz, SECONDS, sectionAt, SECTIONS } from './score.ts';
import type { Hit } from './score.ts';

export const SONG_RATE = 44100;
export const SONG_SAMPLES = Math.round(SECONDS * SONG_RATE); // 1,411,200
export const SONG_PEAK = 0.89;
const FADE_S = 1.5;

function addHit(pcm: Float32Array, noise: Float32Array, h: Hit): void {
  const n = pcm.length;
  const s0 = Math.round(h.t * SONG_RATE);
  if (h.kind === 'kick') {
    // A sine falling from 155 to 45 Hz.
    let ph = 0;
    for (let i = 0; i < 0.35 * SONG_RATE && s0 + i < n; i++) {
      const t = i / SONG_RATE;
      const f = 45 + 110 * Math.exp(-t * 30);
      ph += (2 * Math.PI * f) / SONG_RATE;
      pcm[s0 + i] += 0.9 * Math.sin(ph) * Math.exp(-t * 9);
    }
  } else if (h.kind === 'snare' || h.kind === 'roll') {
    // Noise less its low end, and a 190 Hz body.
    const level = h.kind === 'roll' ? h.level : 0.45;
    let lp = 0;
    for (let i = 0; i < 0.18 * SONG_RATE && s0 + i < n; i++) {
      const t = i / SONG_RATE;
      const x = noise[(s0 + i) % noise.length];
      lp += 0.5 * (x - lp);
      pcm[s0 + i] += level * ((x - lp) * Math.exp(-t * 22) + 0.4 * Math.sin(2 * Math.PI * 190 * t) * Math.exp(-t * 30));
    }
  } else {
    // Hat: differentiated noise, 50 ms.
    let prev = 0;
    for (let i = 0; i < 0.05 * SONG_RATE && s0 + i < n; i++) {
      const t = i / SONG_RATE;
      const x = noise[(s0 * 3 + i) % noise.length];
      pcm[s0 + i] += 0.12 * (x - prev) * Math.exp(-t * 70);
      prev = x;
    }
  }
}

// pause: awaited between slices of a second, so the page can paint.
export async function synthSong(pause?: () => Promise<void>): Promise<Float32Array> {
  const N = SONG_SAMPLES;
  const pcm = new Float32Array(N);
  const rng = makeRng(7);
  const noise = new Float32Array(SONG_RATE);
  for (let i = 0; i < noise.length; i++) noise[i] = rng() * 2 - 1;
  for (const h of HITS) addHit(pcm, noise, h);
  const build = SECTIONS[2];
  const outro = SECTIONS[4];
  let bassLp = 0;
  for (let i0 = 0; i0 < N; i0 += SONG_RATE) {
    if (pause && i0 > 0) await pause();
    const i1 = Math.min(N, i0 + SONG_RATE);
    for (let i = i0; i < i1; i++) {
      const t = i / SONG_RATE;
      const sec = sectionAt(t).label;
      const chord = chordAt(t);
      const inBeat = (t % BEAT_S) / BEAT_S;
      // Pad: the triad, each note with a copy detuned a little.
      let pad = 0;
      for (const note of chord) {
        const f = midiHz(note);
        pad += Math.sin(2 * Math.PI * f * t) + 0.5 * Math.sin(2 * Math.PI * f * 1.003 * t);
      }
      const padLevel = sec === 'Intro' ? Math.min(1, t / 2) * 0.05 : sec === 'Outro' ? 0.05 * Math.max(0, 1 - (t - outro.start) / (outro.end - outro.start)) : 0.03;
      pcm[i] += pad * padLevel;
      // Bass: a filtered saw two octaves under the root, plucked on eighths;
      // in the Drop it ducks under each kick.
      if (sec === 'Verse' || sec === 'Build' || sec === 'Drop') {
        const f = midiHz(chord[0] - 24);
        const saw = 2 * ((f * t) % 1) - 1;
        bassLp += 0.08 * (saw - bassLp);
        const eighth = (t % (BEAT_S / 2)) / (BEAT_S / 2);
        const duck = sec === 'Drop' ? 0.35 + 0.65 * Math.min(1, inBeat * 3) : 1;
        pcm[i] += 0.3 * bassLp * Math.exp(-eighth * 3) * duck;
      }
      // Arpeggio: a square on the chord an octave up, sixteenths.
      if (sec === 'Drop') {
        const k = Math.floor(t / (BEAT_S / 4));
        const f = midiHz(chord[k % 3] + 12);
        const local = (t % (BEAT_S / 4)) / (BEAT_S / 4);
        pcm[i] += 0.06 * (Math.sin(2 * Math.PI * f * t) > 0 ? 1 : -1) * Math.exp(-local * 4);
      }
      // Riser: a sweep from 200 to 2000 Hz and rising noise.
      if (sec === 'Build') {
        const p = (t - build.start) / (build.end - build.start);
        const f = 200 * Math.pow(10, p);
        pcm[i] += 0.08 * p * Math.sin(2 * Math.PI * f * (t - build.start) * (1 + p)) + 0.05 * p * noise[i % noise.length];
      }
    }
  }
  // Soft clip, then to the peak, and a fade at the end.
  let peak = 0;
  for (let i = 0; i < N; i++) {
    pcm[i] = Math.tanh(pcm[i] * 1.2);
    peak = Math.max(peak, Math.abs(pcm[i]));
  }
  const gain = peak > 0 ? SONG_PEAK / peak : 0;
  for (let i = 0; i < N; i++) {
    const t = i / SONG_RATE;
    const fade = t > SECONDS - FADE_S ? Math.max(0, (SECONDS - t) / FADE_S) : 1;
    pcm[i] *= gain * fade;
  }
  return pcm;
}

// The song as a 16-bit WAV, which AudioClock decodes like any song file.
export function songWav(pcm: Float32Array): Blob {
  return wavBlob({ numberOfChannels: 1, sampleRate: SONG_RATE, length: pcm.length, getChannelData: () => pcm });
}
