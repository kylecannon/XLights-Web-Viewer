// The song's volume (src/web/volume.ts) and where it sits in the audio graph
// (src/web/audio.ts): after the recording's tap, before the speakers, beside
// the keep-alive constant.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  cleanVolume,
  DEFAULT_VOLUME,
  isSilent,
  loadVolume,
  saveVolume,
  setLevel,
  toggleMute,
  UNMUTE_LEVEL,
  VOLUME_STORAGE_KEY,
  volumeGain,
  volumeText,
} from '../src/web/volume.ts';
import { keepStored } from '../src/web/stored.ts';
import type { SettingsStore } from '../src/web/stored.ts';
import { matchKey, SHORTCUTS, shortcutFor } from '../src/web/ui/shortcuts.ts';
import type { KeyLike } from '../src/web/ui/shortcuts.ts';
import { holdOutputAwake, openSongTap, setSongVolume, sharedAudioContext, songBus, songVolume, VOLUME_RAMP_S } from '../src/web/audio.ts';
import type { Presence } from '../src/web/audio.ts';

// ------------------------------------------------------------------ the state

test('the gain is the level squared, and 0 when muted', () => {
  assert.equal(volumeGain({ level: 100, muted: false }), 1);
  assert.equal(volumeGain({ level: 50, muted: false }), 0.25);
  assert.ok(Math.abs(volumeGain({ level: 10, muted: false }) - 0.01) < 1e-12);
  assert.equal(volumeGain({ level: 0, muted: false }), 0);
  assert.equal(volumeGain({ level: 100, muted: true }), 0);
  // Half the slider is -12 dB, 10% is -40 dB.
  assert.ok(Math.abs(20 * Math.log10(volumeGain({ level: 50, muted: false })) + 12.04) < 0.01);
  assert.ok(Math.abs(20 * Math.log10(volumeGain({ level: 10, muted: false })) + 40) < 1e-9);
  // Rising all the way: every step of the slider is louder than the one before.
  for (let l = 1; l <= 100; l++) assert.ok(volumeGain({ level: l, muted: false }) > volumeGain({ level: l - 1, muted: false }));
  assert.deepEqual(DEFAULT_VOLUME, { level: 100, muted: false });
});

test('mute keeps the level, unmute brings it back, and a slider at 0 unmutes to a level that sounds', () => {
  const at60 = { level: 60, muted: false };
  const muted = toggleMute(at60);
  assert.deepEqual(muted, { level: 60, muted: true });
  assert.ok(isSilent(muted));
  assert.deepEqual(toggleMute(muted), at60);
  // At 0, "unmute" (muted or not) sets UNMUTE_LEVEL so M always brings sound.
  assert.deepEqual(toggleMute({ level: 0, muted: false }), { level: UNMUTE_LEVEL, muted: false });
  assert.deepEqual(toggleMute({ level: 0, muted: true }), { level: UNMUTE_LEVEL, muted: false });
  assert.ok(UNMUTE_LEVEL > 0);
  // Moving the slider unmutes, except a move to 0.
  assert.deepEqual(setLevel(muted, 30), { level: 30, muted: false });
  assert.deepEqual(setLevel(muted, 0), { level: 0, muted: true });
  assert.deepEqual(setLevel(at60, 0), { level: 0, muted: false });
  // Whole percent, inside 0..100; not a number keeps the level.
  assert.deepEqual(setLevel(at60, 33.6), { level: 34, muted: false });
  assert.deepEqual(setLevel(at60, 140), { level: 100, muted: false });
  assert.deepEqual(setLevel(at60, -3), { level: 0, muted: false });
  assert.deepEqual(setLevel(at60, Number.NaN), { level: 60, muted: false });
});

test('the slider and button read "Volume 60%", and say muted', () => {
  assert.equal(volumeText({ level: 60, muted: false }), 'Volume 60%');
  assert.equal(volumeText({ level: 60, muted: true }), 'Volume 60%, muted');
  assert.equal(volumeText({ level: 0, muted: false }), 'Volume 0%');
});

test('cleanVolume keeps what is usable and drops the rest', () => {
  assert.deepEqual(cleanVolume(null), DEFAULT_VOLUME);
  assert.deepEqual(cleanVolume('loud'), DEFAULT_VOLUME);
  assert.deepEqual(cleanVolume({ level: 40, muted: true }), { level: 40, muted: true });
  assert.deepEqual(cleanVolume({ level: 40.4 }), { level: 40, muted: false });
  assert.deepEqual(cleanVolume({ level: 101, muted: 'yes' }), DEFAULT_VOLUME);
  assert.deepEqual(cleanVolume({ level: -1 }), DEFAULT_VOLUME);
  assert.deepEqual(cleanVolume({ level: Number.POSITIVE_INFINITY }), DEFAULT_VOLUME);
  // Partial changes keep the base's other field.
  assert.deepEqual(cleanVolume({ muted: true }, { level: 20, muted: false }), { level: 20, muted: true });
  assert.deepEqual(cleanVolume({ level: 70 }, { level: 20, muted: true }), { level: 70, muted: true });
});

class MapStore implements SettingsStore {
  readonly map = new Map<string, string>();
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
}

test('the level and mute are remembered in this browser; the defaults clear the saved copy', () => {
  const store = new MapStore();
  assert.deepEqual(loadVolume(store), DEFAULT_VOLUME);
  assert.deepEqual(loadVolume(undefined), DEFAULT_VOLUME);
  saveVolume(store, { level: 35, muted: true });
  assert.equal(store.map.get(VOLUME_STORAGE_KEY), '{"level":35,"muted":true}');
  assert.deepEqual(loadVolume(store), { level: 35, muted: true });
  saveVolume(store, { ...DEFAULT_VOLUME });
  assert.equal(store.map.has(VOLUME_STORAGE_KEY), false);
  store.map.set(VOLUME_STORAGE_KEY, '{not json');
  assert.deepEqual(loadVolume(store), DEFAULT_VOLUME);
  store.map.set(VOLUME_STORAGE_KEY, '{"level":500,"muted":true}');
  assert.deepEqual(loadVolume(store), { level: 100, muted: true });
});

test('kept with keepStored: the saved copy is put in use on load, and each change is saved', () => {
  const store = new MapStore();
  saveVolume(store, { level: 20, muted: false });
  let current = { ...DEFAULT_VOLUME };
  const fns = new Set<() => void>();
  const stop = keepStored({
    key: VOLUME_STORAGE_KEY,
    events: undefined,
    load: () => loadVolume(store),
    save: (v) => saveVolume(store, v),
    read: () => current,
    apply: (v) => {
      current = cleanVolume(v, current);
      for (const f of fns) f();
    },
    subscribe: (fn) => {
      fns.add(fn);
      return () => fns.delete(fn);
    },
  });
  assert.deepEqual(current, { level: 20, muted: false });
  current = toggleMute(current);
  for (const f of fns) f();
  assert.deepEqual(loadVolume(store), { level: 20, muted: true });
  stop();
  assert.equal(fns.size, 0);
});

// ------------------------------------------------------------------ M

const press = (key: string, mods: Partial<KeyLike> = {}): KeyLike => ({ key, shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, ...mods });

test('M mutes, in either case; with Shift, Ctrl, Cmd or Option it is left alone', () => {
  assert.equal(matchKey(press('m'))?.id, 'mute');
  assert.equal(matchKey(press('M'))?.id, 'mute'); // Caps Lock
  assert.equal(matchKey(press('M', { shiftKey: true })), undefined);
  assert.equal(matchKey(press('m', { ctrlKey: true })), undefined);
  assert.equal(matchKey(press('m', { metaKey: true })), undefined);
  assert.equal(matchKey(press('m', { altKey: true })), undefined);
  // The sheet lists it, under Playback.
  assert.equal(shortcutFor('mute').group, 'Playback');
  // No other key or control was on M before.
  const onM = SHORTCUTS.filter((s) => s.kind === 'key' && s.combos.some((c) => c.key.toLowerCase() === 'm'));
  assert.equal(onM.length, 1);
  // Up and Down stay with the lists, menus and sliders: never App's.
  assert.equal(matchKey(press('ArrowUp')), undefined);
  assert.equal(matchKey(press('ArrowDown')), undefined);
});

// ------------------------------------------------------------------ the graph

class FakeParam {
  value: number;
  calls: (string | number)[][] = [];
  constructor(value: number) {
    this.value = value;
  }
  cancelScheduledValues(t: number): void {
    this.calls.push(['cancel', t]);
  }
  setTargetAtTime(v: number, t: number, tau: number): void {
    this.calls.push(['target', v, t, tau]);
  }
  setValueAtTime(v: number, t: number): void {
    this.calls.push(['set', v, t]);
  }
}

interface FakeNode {
  kind: string;
  outputs: unknown[];
  connect(to: unknown): unknown;
  disconnect(to?: unknown): void;
}

const node = (kind: string): FakeNode => ({
  kind,
  outputs: [],
  connect(to: unknown): unknown {
    this.outputs.push(to);
    return to;
  },
  disconnect(to?: unknown): void {
    this.outputs = to === undefined ? [] : this.outputs.filter((o) => o !== to);
  },
});

class FakeContext {
  state = 'running';
  currentTime = 10;
  outputLatency = 0.01;
  baseLatency = 0;
  destination = node('destination');
  gains: (FakeNode & { gain: FakeParam; context: FakeContext })[] = [];
  delays: (FakeNode & { delayTime: FakeParam })[] = [];
  constants: FakeNode[] = [];
  resume(): Promise<void> {
    return Promise.resolve();
  }
  getOutputTimestamp(): Record<string, never> {
    return {};
  }
  createGain(): FakeNode & { gain: FakeParam; context: FakeContext } {
    const g = { ...node('gain'), gain: new FakeParam(1), context: this };
    this.gains.push(g);
    return g;
  }
  createDelay(): FakeNode & { delayTime: FakeParam } {
    const d = { ...node('delay'), delayTime: new FakeParam(0) };
    this.delays.push(d);
    return d;
  }
  createMediaStreamDestination(): FakeNode & { stream: { getTracks(): never[] } } {
    return { ...node('stream'), stream: { getTracks: () => [] } };
  }
  createConstantSource(): FakeNode & { offset: FakeParam; start(): void; stop(): void } {
    const c = { ...node('constant'), offset: new FakeParam(1), start(): void {}, stop(): void {} };
    this.constants.push(c);
    return c;
  }
}

const g = globalThis as unknown as { AudioContext?: unknown };
g.AudioContext = FakeContext;

class StillPresence implements Presence {
  now(): number {
    return 0;
  }
  hidden(): boolean {
    return false;
  }
  listen(): () => void {
    return () => {};
  }
  setTimer(): unknown {
    return 1;
  }
  clearTimer(): void {}
}

test('a gain set before there is a context waits for the bus, and makes no context', () => {
  setSongVolume(0.36);
  const ctx = sharedAudioContext() as unknown as FakeContext;
  assert.equal(ctx.gains.length, 0, 'setSongVolume made no node');
  const volume = songVolume(ctx as unknown as AudioContext) as unknown as FakeNode & { gain: FakeParam };
  assert.equal(volume.gain.value, 0.36);
  assert.deepEqual(volume.gain.calls, []);
});

test('the song bus feeds the volume, the volume feeds the speakers, and the recording taps the bus before the volume', () => {
  const ctx = sharedAudioContext() as unknown as FakeContext;
  const bus = songBus(ctx as unknown as AudioContext) as unknown as FakeNode;
  const volume = songVolume(ctx as unknown as AudioContext) as unknown as FakeNode;
  assert.notEqual(bus, volume);
  assert.deepEqual(bus.outputs, [volume]);
  assert.deepEqual(volume.outputs, [ctx.destination]);
  // The tap: the bus into a delay into the stream, beside the volume.
  const tap = openSongTap();
  assert.equal(ctx.delays.length, 1);
  const delay = ctx.delays[0];
  assert.deepEqual(bus.outputs, [volume, delay]);
  assert.equal(delay.outputs.length, 1);
  assert.equal((delay.outputs[0] as FakeNode).kind, 'stream');
  // Nothing leaves the volume but the speakers: the tap does not hear it.
  assert.deepEqual(volume.outputs, [ctx.destination]);
  tap.close();
  assert.deepEqual(bus.outputs, [volume]);
  // The keep-alive constant goes straight to the speakers, not through the
  // volume, so it holds the output awake at 0% and muted.
  const before = ctx.constants.length; // the tap's own silence
  const hold = holdOutputAwake(ctx as unknown as AudioContext, new StillPresence());
  assert.equal(ctx.constants.length, before + 1);
  const keepAlive = ctx.constants[before];
  assert.deepEqual(keepAlive.outputs, [ctx.destination]);
  assert.equal(volume.outputs.includes(keepAlive), false);
  hold.release();
});

test('a volume change glides over VOLUME_RAMP_S on a running context, and is set at once on one not running', () => {
  const ctx = sharedAudioContext() as unknown as FakeContext;
  const volume = songVolume(ctx as unknown as AudioContext) as unknown as FakeNode & { gain: FakeParam };
  volume.gain.calls = [];
  ctx.currentTime = 12;
  setSongVolume(0.25);
  const [cancel, target, settle] = volume.gain.calls;
  assert.deepEqual(cancel, ['cancel', 12]);
  assert.equal(target[0], 'target');
  assert.equal(target[1], 0.25);
  assert.equal(target[2], 12);
  // 95% of the way at VOLUME_RAMP_S (three time constants), about 20 ms.
  assert.ok(Math.abs((target[3] as number) * 3 - VOLUME_RAMP_S) < 1e-12);
  assert.ok(Math.abs(VOLUME_RAMP_S - 0.02) < 1e-12);
  assert.equal(settle[0], 'set');
  assert.equal(settle[1], 0.25);
  assert.ok((settle[2] as number) > 12 + VOLUME_RAMP_S, 'set exactly once the glide is done');
  // Muted: exactly 0 once settled.
  volume.gain.calls = [];
  setSongVolume(0);
  assert.deepEqual(volume.gain.calls.at(-1)?.slice(0, 2), ['set', 0]);
  // Suspended (before the first Play): no ramp left to play out later.
  ctx.state = 'suspended';
  volume.gain.calls = [];
  setSongVolume(0.81);
  assert.deepEqual(volume.gain.calls, [['cancel', 0]]);
  assert.equal(volume.gain.value, 0.81);
  ctx.state = 'running';
  // Out of range or not a number: clamped, or full.
  setSongVolume(3);
  assert.equal(volume.gain.calls.at(-1)?.[1], 1);
  setSongVolume(Number.NaN);
  assert.equal(volume.gain.calls.at(-1)?.[1], 1);
  setSongVolume(-1);
  assert.equal(volume.gain.calls.at(-1)?.[1], 0);
});
