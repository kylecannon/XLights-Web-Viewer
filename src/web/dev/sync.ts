// Sound and picture sync check. Plays a synthetic click track (a click every
// CLICK_S seconds of song) through AudioClock and listens to the song bus with
// an AudioWorklet, which notes the context time each click is rendered. The
// output timestamp says when that context time is audible; the clock's time
// read at that instant (interpolated between animation frames) should be the
// click's place in the song. The error is clock minus click: positive means the
// picture is ahead of the sound.
//
// This measures the clock against the context's own idea of output latency,
// not against the speakers: the device's latency beyond what
// getOutputTimestamp() reports is not seen. It is for comparing clocks.
//
// Each run: play from 0, seek, pause and resume, and a speed change, at each
// speed in ?rates= (default 1). Results in #result and window.__sync. Open at
// /dev/sync.html under `pnpm dev` and press Run.

import { AudioClock, sharedAudioContext, songBus } from '../audio.ts';
import { wavBlob } from '../wav.ts';

const CLICK_S = 0.5;
const TRACK_S = 90;
const TRACK_RATE = 44100;
// Readings within this long of a phase's start are its transient, kept apart.
const SETTLE_MS = 600;

interface Sample {
  perf: number;
  t: number;
  ref: number; // the element's currentTime less the output lag, NaN when not playing
}

interface Stamp {
  ctx: number;
  perf: number;
}

interface PhaseStats {
  label: string;
  rate: number;
  clicks: number;
  settled: number;
  meanMs: number;
  minMs: number;
  maxMs: number;
  firstMs: number;
  elementMs: number; // the element's account minus the click, settled mean
}

// A mono 16-bit WAV with a 1 ms click every CLICK_S seconds.
function clickTrack(): Blob {
  const n = TRACK_S * TRACK_RATE;
  const data = new Float32Array(n);
  const every = Math.round(CLICK_S * TRACK_RATE);
  const width = Math.round(TRACK_RATE / 1000);
  for (let k = 0; k * every < n; k++) {
    for (let i = 0; i < width && k * every + i < n; i++) data[k * every + i] = 0.8;
  }
  return wavBlob({ numberOfChannels: 1, sampleRate: TRACK_RATE, length: n, getChannelData: () => data });
}

const WORKLET = `
class Onset extends AudioWorkletProcessor {
  constructor() { super(); this.last = -1e9; }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch) for (let i = 0; i < ch.length; i++) {
      const f = currentFrame + i;
      if (Math.abs(ch[i]) > 0.1 && f - this.last > sampleRate * 0.06) { this.last = f; this.port.postMessage(f / sampleRate); }
    }
    return true;
  }
}
registerProcessor('xlwv-onset', Onset);
`;

let listener: AudioWorkletNode | null = null;

async function listen(ctx: AudioContext): Promise<AudioWorkletNode> {
  if (listener && listener.context === ctx) return listener;
  const url = URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' }));
  await ctx.audioWorklet.addModule(url);
  URL.revokeObjectURL(url);
  const node = new AudioWorkletNode(ctx, 'xlwv-onset');
  const mute = ctx.createGain();
  mute.gain.value = 0;
  node.connect(mute);
  mute.connect(ctx.destination);
  songBus(ctx).connect(node);
  listener = node;
  return node;
}

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function runAt(rate: number): Promise<PhaseStats[]> {
  const ctx = sharedAudioContext();
  await ctx.resume();
  const node = await listen(ctx);
  const clock = new AudioClock();
  await clock.load(clickTrack());
  clock.setRate(rate);
  const onsets: number[] = [];
  node.port.onmessage = (e: MessageEvent<number>): void => {
    onsets.push(e.data);
  };
  const samples: Sample[] = [];
  const stamps: Stamp[] = [];
  const phases: { label: string; perf: number; rate: number }[] = [];
  let sampling = true;
  const frame = (): void => {
    if (!sampling) return;
    requestAnimationFrame(frame);
    const perf = performance.now();
    const t = clock.time;
    const ts = ctx.getOutputTimestamp();
    let ref = Number.NaN;
    if (ts.contextTime !== undefined && ts.performanceTime !== undefined && ts.performanceTime > 0) {
      stamps.push({ ctx: ts.contextTime, perf: ts.performanceTime });
      // The element's own account, as the clock corrects toward it.
      const el = (clock as unknown as { el: HTMLMediaElement | null }).el;
      const lag = ctx.currentTime - (ts.contextTime + (perf - ts.performanceTime) / 1000);
      if (el && !el.paused && !el.seeking) ref = el.currentTime - lag * clock.rate;
    }
    samples.push({ perf, t, ref });
  };
  requestAnimationFrame(frame);
  const phase = (label: string, r = rate): void => {
    phases.push({ label, perf: performance.now(), rate: r });
  };

  clock.seek(0);
  clock.play();
  phase('play from 0');
  await wait(5000);
  clock.seek(20);
  phase('seek to 20');
  await wait(2000);
  clock.pause();
  await wait(300);
  clock.play();
  phase('resume');
  await wait(2000);
  const other = rate >= 2 ? rate / 2 : rate * 2;
  clock.setRate(other);
  phase(`speed to ${other}`, other);
  await wait(2000);
  clock.pause();
  await wait(300);
  sampling = false;
  node.port.onmessage = null;
  clock.dispose();

  // Clock time (or the element's account) at a performance time, from the
  // frames either side.
  const clockAt = (perf: number, key: 't' | 'ref' = 't'): number | undefined => {
    let lo = 0;
    let hi = samples.length - 1;
    if (hi < 1 || perf < samples[0].perf || perf > samples[hi].perf) return undefined;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (samples[mid].perf <= perf) lo = mid;
      else hi = mid;
    }
    const a = samples[lo];
    const b = samples[hi];
    if (b.perf - a.perf > 50) return undefined;
    return a[key] + ((b[key] - a[key]) * (perf - a.perf)) / Math.max(1e-6, b.perf - a.perf);
  };
  // When a context time is audible, from the reading taken closest to it.
  const audibleAt = (ctxTime: number): number | undefined => {
    let best: Stamp | undefined;
    let bestD = Infinity;
    for (const s of stamps) {
      const d = Math.abs(s.ctx - ctxTime);
      if (d < bestD) {
        bestD = d;
        best = s;
      }
    }
    return best ? best.perf + (ctxTime - best.ctx) * 1000 : undefined;
  };

  const errs = phases.map(() => [] as { err: number; refErr: number; settled: boolean }[]);
  for (const tr of onsets) {
    const perf = audibleAt(tr);
    if (perf === undefined) continue;
    const t = clockAt(perf);
    if (t === undefined) continue;
    let p = -1;
    for (let i = 0; i < phases.length; i++) if (phases[i].perf <= perf) p = i;
    if (p < 0) continue;
    const click = Math.round(t / CLICK_S) * CLICK_S;
    const ref = clockAt(perf, 'ref');
    errs[p].push({ err: t - click, refErr: ref === undefined ? Number.NaN : ref - click, settled: perf - phases[p].perf >= SETTLE_MS });
  }
  return phases.map((ph, i) => {
    const all = errs[i];
    const settled = all.filter((e) => e.settled).map((e) => e.err * 1000);
    const refs = all.filter((e) => e.settled && Number.isFinite(e.refErr)).map((e) => e.refErr * 1000);
    return {
      elementMs: refs.length ? refs.reduce((a, b) => a + b, 0) / refs.length : NaN,
      label: ph.label,
      rate: ph.rate,
      clicks: all.length,
      settled: settled.length,
      meanMs: settled.length ? settled.reduce((a, b) => a + b, 0) / settled.length : NaN,
      minMs: settled.length ? Math.min(...settled) : NaN,
      maxMs: settled.length ? Math.max(...settled) : NaN,
      firstMs: all.length ? all[0].err * 1000 : NaN,
    };
  });
}

const out = document.getElementById('result') as HTMLDivElement;
const button = document.getElementById('run') as HTMLButtonElement;
const rates = (new URLSearchParams(location.search).get('rates') ?? '1').split(',').map(Number).filter((r) => r > 0);
const f = (x: number): string => (Number.isFinite(x) ? x.toFixed(1).padStart(7) : '      -');

async function run(): Promise<PhaseStats[]> {
  button.disabled = true;
  const results: PhaseStats[] = [];
  out.textContent = 'running';
  try {
    for (const r of rates) results.push(...(await runAt(r)));
    const ctx = sharedAudioContext();
    const lines = [
      `context ${ctx.sampleRate} Hz, base latency ${(ctx.baseLatency * 1000).toFixed(1)} ms, output latency ${((ctx.outputLatency || 0) * 1000).toFixed(1)} ms`,
      'picture minus sound, ms (positive: picture ahead); settled = more than 600 ms into the phase',
      'element = the media element currentTime, less the output lag, minus the click (what the clock corrects toward)',
      'speed  phase              clicks settled    mean     min     max   first element',
      ...results.map(
        (s) => `${String(s.rate).padEnd(6)} ${s.label.padEnd(18)} ${String(s.clicks).padStart(6)} ${String(s.settled).padStart(7)} ${f(s.meanMs)} ${f(s.minMs)} ${f(s.maxMs)} ${f(s.firstMs)} ${f(s.elementMs)}`,
      ),
    ];
    out.textContent = lines.join('\n');
  } catch (err) {
    out.textContent = `failed: ${err instanceof Error ? err.message : String(err)}`;
  }
  button.disabled = false;
  (window as unknown as { __sync: unknown }).__sync = results;
  return results;
}

button.addEventListener('click', () => void run());
