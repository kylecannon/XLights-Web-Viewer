// A stand-in for Player with no WebGL, no files and no audio: a clock over a
// synthetic song, synthetic sections, beats, cameras and models. The dev page
// (src/web/dev/ui.tsx) runs the app on it; nothing in it comes from a real show.
//
// It keeps Player's notification contract: getState() returns the same object
// until something changes; play, pause, seek, camera, look and selection
// notify at once, time at most every 100 ms.
//
// Recording is acted out: the state goes through what Player's does (paused
// with playback, ended at the end, on load or a hidden tab, with the notice),
// but nothing is recorded and no file downloads.

import type { TimingMark, TimingTrack } from '../../core/timing.ts';
import { msOf } from '../../core/timing.ts';
import type { Arriving, FloodCount, LoadOptions, Look, ModelInfo, PlayerState, RecordingState, ShowInputs } from '../types.ts';
import { recordWait } from '../arriving.ts';
import { resumeFor, resumePlaying, resumeTime, takeResumePoint } from '../resume.ts';
import type { ResumePoint } from '../resume.ts';
import type { PlayerLike } from './player-like.ts';
import { cleanScene, DEFAULT_SCENE, sameScene } from '../scene.ts';
import type { SceneSettings } from '../scene.ts';
import { cleanControls, DEFAULT_CONTROLS, sameControls } from '../controls.ts';
import type { ControlSettings } from '../controls.ts';
import { cleanVolume, DEFAULT_VOLUME, sameVolume } from '../volume.ts';
import type { VolumeSettings } from '../volume.ts';
import { recordingFileName, stopNotice } from '../recorder.ts';
import type { StopReason } from '../recorder.ts';
import { cleanSpeed } from '../speed.ts';
import { frameStart, stepTarget } from '../frame-step.ts';
import type { StepDirection } from '../frame-step.ts';
import type { WheelDevice } from '../camera.ts';

const FAKE_RECORD_TYPE = 'video/mp4;codecs=avc1.640033,mp4a.40.2';

const IDLE_RECORDING: RecordingState = { active: false, paused: false, elapsed: 0, mimeType: '' };

const TIME_NOTIFY_MS = 100;

const SECTION_NAMES = ['Intro', 'Verse', 'Pre-chorus', 'Chorus', 'Verse', 'Pre-chorus', 'Chorus', 'Bridge', 'Solo', 'Breakdown', 'Chorus', 'Outro'];
const TYPES = ['Arches', 'Tree', 'Single Line', 'Poly Line', 'Custom', 'Window Frame', 'Matrix'];

export interface FakePlayerOptions {
  duration?: number; // seconds, default 400
  sections?: number; // default 24
  bpm?: number; // default 120
  cameras?: string[];
  models?: number; // default 18
  loaded?: boolean; // start ready (default true) or empty
  label?: string;
  wheel?: WheelDevice | null; // what wheelDevice() reports, default null
}

// Section boundaries at uneven, repeatable lengths that sum to the duration.
function syntheticSections(count: number, durationMs: number): TimingMark[] {
  const weights: number[] = [];
  for (let i = 0; i < count; i++) weights.push(0.6 + ((i * 7919) % 11) / 10);
  const total = weights.reduce((a, b) => a + b, 0);
  const marks: TimingMark[] = [];
  let t = 0;
  for (let i = 0; i < count; i++) {
    const end = i === count - 1 ? durationMs : Math.round(t + (weights[i] / total) * durationMs);
    const base = SECTION_NAMES[i % SECTION_NAMES.length];
    const round = Math.floor(i / SECTION_NAMES.length) + 1;
    marks.push({ label: round > 1 ? `${base} ${round}` : base, startMs: t, endMs: end });
    t = end;
  }
  return marks;
}

function syntheticBeats(bpm: number, durationMs: number): TimingMark[] {
  const step = Math.round(60000 / bpm);
  const marks: TimingMark[] = [];
  for (let t = 0; t + step <= durationMs; t += step) marks.push({ label: '', startMs: t, endMs: t + step });
  return marks;
}

function syntheticModels(count: number): ModelInfo[] {
  const out: ModelInfo[] = [];
  for (let i = 0; i < count; i++) {
    const x = (i % 6) * 300 - 750;
    const y = Math.floor(i / 6) * 250;
    out.push({
      name: `Demo model ${String(i + 1).padStart(2, '0')}`,
      xlId: `demo-${i + 1}`,
      displayAs: TYPES[i % TYPES.length],
      nodeCount: 50 + ((i * 37) % 400),
      lightCount: 50 + ((i * 37) % 400),
      bboxMin: [x, y, 0],
      bboxMax: [x + 200, y + 150, 20],
    });
  }
  return out;
}

export class FakePlayer implements PlayerLike {
  private snapshot: PlayerState;
  private readonly listeners = new Set<(s: PlayerState) => void>();
  private readonly opts: Required<FakePlayerOptions>;
  private tracks: TimingTrack[] = [];
  private modelList: ModelInfo[] = [];
  // Clock: time = base + (now - startedAt) * speed while playing.
  private base = 0;
  private startedAt = 0;
  private playingNow = false;
  private timer: ReturnType<typeof setInterval> | undefined;
  private lastNotify = 0;
  // Recording: elapsed = recordedMs + (now - recordingSince) while it runs.
  private recording = false;
  private recordedMs = 0;
  private recordingSince = 0;
  private recordingFile = '';
  private resumePoint: ResumePoint | null = null;
  private nextLoadError: string | undefined;
  private loadToken = 0; // each load bumps it; a later one replaces an earlier
  loadDelayMs = 400; // how long a load takes; checks set it to 0
  readonly calls: string[] = []; // every command, for checks: "seek 12.5", "flyTo Demo model 03"

  constructor(options: FakePlayerOptions = {}) {
    this.opts = {
      duration: options.duration ?? 400,
      sections: options.sections ?? 24,
      bpm: options.bpm ?? 120,
      cameras: options.cameras ?? ['Wide', 'Close', 'Overhead', 'Default'],
      models: options.models ?? 18,
      loaded: options.loaded ?? true,
      label: options.label ?? 'Demo sequence',
      wheel: options.wheel ?? null,
    };
    this.snapshot = {
      status: 'empty',
      label: '',
      time: 0,
      duration: 0,
      sequenceDuration: 0,
      frame: -1,
      frameCount: 0,
      stepMs: 0,
      playing: false,
      speed: 1,
      volume: { ...DEFAULT_VOLUME },
      look: 'cinematic',
      scene: { ...DEFAULT_SCENE },
      controls: { ...DEFAULT_CONTROLS },
      cameraName: 'Default',
      cameraMoved: false,
      cameras: ['Default'],
      layout2d: false,
      skipped: [],
      notStored: [],
      hasAudio: false,
      arriving: [],
      recording: IDLE_RECORDING,
    };
    if (this.opts.loaded) this.ready(this.opts.label);
  }

  // ------------------------------------------------------------ state

  getState(): PlayerState {
    return this.snapshot;
  }

  subscribe(fn: (s: PlayerState) => void): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  // The clock time right now, between notifications (the dev canvas uses it).
  liveTime(): number {
    if (!this.playingNow) return this.base;
    return Math.min(this.snapshot.duration, this.base + ((performance.now() - this.startedAt) / 1000) * this.snapshot.speed);
  }

  private update(changes: Partial<PlayerState>): void {
    const t = this.liveTime();
    const step = this.snapshot.stepMs || 25;
    this.snapshot = {
      ...this.snapshot,
      time: t,
      frame: this.snapshot.frameCount ? Math.min(this.snapshot.frameCount - 1, Math.floor(msOf(t) / step)) : -1,
      playing: this.playingNow,
      recording: this.recording ? { ...this.snapshot.recording, elapsed: this.recordingElapsed(), paused: !this.playingNow } : this.snapshot.recording,
      ...changes,
    };
    this.lastNotify = performance.now();
    for (const fn of this.listeners) fn(this.snapshot);
  }

  private readonly tick = (): void => {
    if (!this.playingNow) return;
    if (this.liveTime() >= this.snapshot.duration) {
      this.base = this.snapshot.duration;
      this.playingNow = false;
      this.stopTimer();
      this.update({});
      this.endRecording('end');
      return;
    }
    if (performance.now() - this.lastNotify >= TIME_NOTIFY_MS - 5) this.update({});
  };

  private stopTimer(): void {
    if (this.timer !== undefined) clearInterval(this.timer);
    this.timer = undefined;
  }

  private ready(label: string): void {
    const durationMs = this.opts.duration * 1000;
    const sections = syntheticSections(this.opts.sections, durationMs);
    this.tracks = [
      { name: 'Song parts', layers: [sections], active: true, visible: true },
      { name: 'Beats', layers: [syntheticBeats(this.opts.bpm, durationMs)], active: false, visible: true },
      { name: 'Empty', layers: [[]], active: false, visible: false },
    ];
    this.modelList = syntheticModels(this.opts.models);
    const stepMs = 25;
    const frameCount = Math.round(durationMs / stepMs);
    const nodes = this.modelList.reduce((n, m) => n + m.nodeCount, 0);
    const channels = nodes * 3;
    this.base = 0;
    this.playingNow = false;
    this.update({
      status: 'ready',
      message: undefined,
      label,
      time: 0,
      duration: this.opts.duration,
      sequenceDuration: this.opts.duration,
      frameCount,
      stepMs,
      frame: 0,
      playing: false,
      cameras: this.opts.cameras.slice(),
      cameraName: this.opts.cameras[0],
      cameraMoved: false,
      selectedModel: undefined,
      skipped: [
        { name: 'Demo servo 3D', reason: 'NumServos="-1" is negative' },
        { name: 'Demo pumpkin', reason: 'no builder for DisplayAs "Pumpkin"' },
      ],
      notStored: ['Demo model 07'],
      hasAudio: true,
      report: {
        summary: [
          `fseq 2.0, ${frameCount} frames of ${stepMs} ms, ${channels} channels stored (0+${channels})`,
          `${this.modelList.length} models drawn, ${nodes} nodes`,
          "Controller brightness: its own on 3 models, its port's on 2 models, the controller's default on 7 models, 100% on 1 model not on a controller's pixel port",
        ],
        notStored: [{ name: 'Demo model 07 (Custom)', reason: 'channels 301–600' }],
        partlyStored: [],
        inactive: ['Demo spare'],
        notes: ['This is a stand-in player: no lights are drawn.'],
      },
    });
  }

  // ------------------------------------------------------------ transport

  play(): void {
    this.calls.push('play');
    if (this.snapshot.frameCount === 0 || this.playingNow) return;
    if (this.base >= this.snapshot.duration) this.base = 0;
    this.playingNow = true;
    this.startedAt = performance.now();
    this.recordingSince = this.startedAt;
    this.stopTimer();
    this.timer = setInterval(this.tick, 20);
    this.update({});
  }

  pause(): void {
    this.calls.push('pause');
    if (!this.playingNow) return;
    if (this.recording) this.recordedMs += performance.now() - this.recordingSince;
    this.base = this.liveTime();
    this.playingNow = false;
    this.stopTimer();
    this.update({});
  }

  toggle(): void {
    if (this.playingNow) this.pause();
    else this.play();
  }

  seek(seconds: number): void {
    this.calls.push(`seek ${seconds.toFixed(3)}`);
    if (this.snapshot.frameCount === 0) return;
    this.base = Math.max(0, Math.min(this.snapshot.duration, seconds));
    this.startedAt = performance.now();
    this.update({});
  }

  // Player's step, silent: the stand-in has no song.
  stepFrame(direction: StepDirection): void {
    this.calls.push(`stepFrame ${direction}`);
    if (this.recording || this.snapshot.frameCount === 0) return;
    const wasPlaying = this.playingNow;
    if (wasPlaying) this.pause();
    const { stepMs, frameCount } = this.snapshot;
    const target = stepTarget(this.base, stepMs, frameCount, direction);
    if (target === undefined) return;
    this.base = frameStart(target, stepMs, frameCount);
    this.startedAt = performance.now();
    this.update({});
  }

  timeNow(): number {
    return this.liveTime();
  }

  wheelDevice(): WheelDevice | null {
    return this.opts.wheel;
  }

  // The recording's elapsed time stays real time.
  setSpeed(rate: number): void {
    this.calls.push(`setSpeed ${rate}`);
    const speed = cleanSpeed(rate);
    if (speed === this.snapshot.speed) return;
    this.base = this.liveTime();
    this.startedAt = performance.now();
    this.update({ speed });
  }

  setVolume(changes: Partial<VolumeSettings>): void {
    this.calls.push(`setVolume ${JSON.stringify(changes)}`);
    const volume = cleanVolume(changes, this.snapshot.volume);
    if (sameVolume(volume, this.snapshot.volume)) return;
    this.update({ volume });
  }

  // ------------------------------------------------------------ view

  setCamera(name: string): void {
    this.calls.push(`setCamera ${name}`);
    if (!this.snapshot.cameras.includes(name)) return;
    this.update({ cameraName: name, cameraMoved: false });
  }

  setLook(look: Look): void {
    this.calls.push(`setLook ${look}`);
    if (look === this.snapshot.look) return;
    this.update({ look, aiming: look === 'cinematic' ? this.snapshot.aiming : undefined });
  }

  setScene(changes: Partial<SceneSettings>): void {
    this.calls.push(`setScene ${JSON.stringify(changes)}`);
    const scene = cleanScene(changes, this.snapshot.scene);
    if (sameScene(scene, this.snapshot.scene)) return;
    this.update({ scene });
  }

  // Player's check; the stand-in has no camera to give the rates to.
  setControls(changes: Partial<ControlSettings>): void {
    this.calls.push(`setControls ${JSON.stringify(changes)}`);
    const controls = cleanControls(changes, this.snapshot.controls);
    if (sameControls(controls, this.snapshot.controls)) return;
    this.update({ controls });
  }

  models(): ModelInfo[] {
    return this.modelList.slice();
  }

  select(name?: string): void {
    this.calls.push(`select ${name ?? ''}`);
    const m = name === undefined ? undefined : this.modelList.find((x) => x.name === name)?.name;
    if (m === this.snapshot.selectedModel) return;
    this.update({ selectedModel: m });
  }

  flyTo(modelName: string): void {
    this.calls.push(`flyTo ${modelName}`);
    if (!this.snapshot.cameraMoved) this.update({ cameraMoved: true });
  }

  // There is no house to click: aiming starts on the first light and stops.
  startAim(name: string): boolean {
    this.calls.push(`startAim ${name}`);
    const m = this.modelList.find((x) => x.name === name);
    if (!m || m.nodeCount === 0 || this.snapshot.look !== 'cinematic') return false;
    this.update({ aiming: { model: m.name, light: 1, count: Math.min(m.nodeCount, 8), missed: false } });
    return true;
  }

  // The stand-in keeps no settings: any prop set to Flood on the page counts
  // as lit, up to the real player's 8 lamps.
  floodLampCount(name: string): FloodCount {
    const m = this.modelList.find((x) => x.name === name);
    return { lit: m ? Math.min(m.nodeCount, 8) : 0, full: m !== undefined && m.nodeCount > 8 };
  }

  stopAim(): void {
    this.calls.push('stopAim');
    if (this.snapshot.aiming) this.update({ aiming: undefined });
  }

  resetView(): void {
    this.calls.push('resetView');
    if (this.snapshot.cameraMoved || this.snapshot.selectedModel !== undefined) this.update({ cameraMoved: false, selectedModel: undefined });
  }

  timing(): TimingTrack[] {
    return this.tracks;
  }

  // As Player.load: true when this load put its show on screen, false when a
  // later load replaced it or it failed.
  async load(inputs: ShowInputs, options: LoadOptions = {}): Promise<boolean> {
    this.calls.push(options.reload ? `load ${inputs.label} (reload)` : options.resume ? `load ${inputs.label} (resume)` : `load ${inputs.label}`);
    const token = ++this.loadToken;
    let point = resumeFor(this.resumePoint, inputs.label, options.resume);
    if (!point) this.resumePoint = null;
    // A reload of the sequence on screen keeps its place.
    if (!point && options.reload && this.snapshot.status === 'ready' && this.snapshot.label === inputs.label) {
      point = takeResumePoint(inputs.label, this.liveTime(), this.playingNow, this.snapshot.cameraName);
    }
    this.endRecording('load');
    this.pause();
    this.update({ status: 'loading', message: `Loading ${inputs.label}…`, label: inputs.label });
    await new Promise((r) => setTimeout(r, this.loadDelayMs));
    if (token !== this.loadToken) return false;
    if (this.nextLoadError !== undefined) {
      const message = this.nextLoadError;
      this.nextLoadError = undefined;
      this.update({ status: 'error', message });
      return false;
    }
    this.ready(inputs.label);
    if (point) {
      this.resumePoint = null;
      this.seek(resumeTime(point, this.snapshot.duration));
      if (point.cameraName !== this.snapshot.cameraName) this.setCamera(point.cameraName);
      if (resumePlaying(point, this.snapshot.duration)) this.play();
    }
    return true;
  }

  // A frame read failing mid-play, as Player reports it: pauses, remembers
  // where it stood, and shows the error.
  failRead(message = 'the file ended early'): void {
    this.calls.push('failRead');
    this.resumePoint = takeResumePoint(this.snapshot.label, this.liveTime(), this.playingNow, this.snapshot.cameraName);
    this.pause();
    this.update({ status: 'error', message: `Reading the sequence failed: ${message}` });
  }

  // The next load ends in this error (a file that is missing or cut short).
  failNextLoad(message: string): void {
    this.nextLoadError = message;
  }

  // Loads by label only, for the dev page's catalogue.
  async loadLabel(label: string): Promise<void> {
    await this.load({ sequence: Object.assign(new Blob([]), { name: `${label}.fseq` }), label });
  }

  // ------------------------------------------------------------ what is on its way

  // Nothing is downloaded: checks set what the page is told is coming.
  setArriving(arriving: readonly Arriving[]): void {
    this.update({ arriving });
  }

  fetchAgain(what: Arriving['what']): void {
    this.calls.push(`fetchAgain ${what}`);
    this.update({ arriving: this.snapshot.arriving.map((a) => (a.what === what ? { ...a, state: 'loading', error: undefined } : a)) });
  }

  // ------------------------------------------------------------ recording

  startRecording(): void {
    this.calls.push('startRecording');
    if (this.recording || this.snapshot.frameCount === 0 || this.snapshot.status === 'loading') return;
    const wait = recordWait(this.snapshot.arriving, false);
    if (wait !== undefined) {
      this.update({ recording: { ...IDLE_RECORDING, notice: { text: wait } } });
      return;
    }
    this.recording = true;
    this.recordedMs = 0;
    this.recordingSince = performance.now();
    this.recordingFile = recordingFileName(this.snapshot.label, new Date(), FAKE_RECORD_TYPE);
    document.addEventListener('visibilitychange', this.onVisibility);
    this.update({ recording: { active: true, paused: false, elapsed: 0, mimeType: FAKE_RECORD_TYPE } });
    this.play();
  }

  stopRecording(): void {
    this.calls.push('stopRecording');
    this.endRecording('user');
  }

  private readonly onVisibility = (): void => {
    if (document.visibilityState === 'hidden') this.endRecording('hidden');
  };

  private recordingElapsed(): number {
    return (this.recordedMs + (this.playingNow ? performance.now() - this.recordingSince : 0)) / 1000;
  }

  private endRecording(reason: StopReason): void {
    if (!this.recording) return;
    this.recording = false;
    document.removeEventListener('visibilitychange', this.onVisibility);
    const text = stopNotice(reason, this.recordingFile);
    this.update({ recording: { ...IDLE_RECORDING, notice: text === undefined ? undefined : { text } } });
  }

  dispose(): void {
    this.endRecording('closed');
    this.stopTimer();
    this.listeners.clear();
  }
}
