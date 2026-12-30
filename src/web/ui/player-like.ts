// The part of Player (src/web/player.ts) the React app drives. The real
// Player satisfies it once timing() returns TimingTrack[]; FakePlayer
// (fake-player.ts) implements it for the dev page.
//
// What the app relies on beyond the signatures:
// - getState() returns the same object until something changes (it feeds
//   useSyncExternalStore).
// - timing() returns the tracks of the loaded show, the same array until the
//   next load, and is filled before the load's 'ready' notification.
// - models() is complete when status first turns 'ready' for a load.
// - setSpeed() clamps to the speeds offered (speed.ts) and state.speed follows
//   at once; the speed holds across loads.
// - state.arriving lists the parts of the show still being downloaded, or not
//   (arriving.ts words them); while one is loading, startRecording() only
//   leaves a notice saying so.
// - startRecording() runs from a user gesture and starts playback if paused;
//   state.recording follows it (active, paused with playback, elapsed, the
//   type written, a notice when it ends other than by stopRecording() or when
//   nothing was saved).

import type { TimingTrack } from '../../core/timing.ts';
import type { Arriving, FloodCount, LoadOptions, Look, ModelInfo, PlayerState, ShowInputs } from '../types.ts';
import type { SceneSettings } from '../scene.ts';
import type { ControlSettings } from '../controls.ts';
import type { VolumeSettings } from '../volume.ts';
import type { WheelDevice } from '../camera.ts';

export interface PlayerLike {
  getState(): PlayerState;
  subscribe(fn: (s: PlayerState) => void): () => void;
  play(): void;
  pause(): void;
  toggle(): void;
  seek(seconds: number): void;
  // One sequence frame forward (1) or back (-1), from the frame shown to its
  // neighbour's start, pausing first if playing; stops at the first and last
  // frame and does nothing while recording. The real player plays the song's
  // slice for the frame landed on; the stand-in is silent.
  stepFrame(direction: 1 | -1): void;
  // The clock's time now; state.time lags it by up to 100 ms of real time,
  // which is up to 0.4 s of song at 4x.
  timeNow(): number;
  // The wheel device the camera last detected (trackpad or mouse wheel), null
  // before any wheel or two-finger swipe over the scene.
  wheelDevice(): WheelDevice | null;
  setSpeed(rate: number): void;
  // The song's volume at the speakers (volume.ts); a value that cannot be used
  // keeps the current one, and state.volume follows at once. The stand-in is
  // silent and only keeps the state.
  setVolume(changes: Partial<VolumeSettings>): void;
  setCamera(name: string): void;
  setLook(look: Look): void;
  setScene(changes: Partial<SceneSettings>): void;
  // The camera's gesture speeds (controls.ts); a value outside its range keeps
  // the current one, and state.controls follows at once.
  setControls(changes: Partial<ControlSettings>): void;
  models(): ModelInfo[];
  select(name?: string): void;
  flyTo(modelName: string): void;
  resetView(): void;
  timing(): TimingTrack[];
  // options.resume: Try again after a frame read failed (see LoadOptions).
  // Resolves true when this load put its show on screen; false when a later
  // load replaced it or it failed (Player.load).
  load(inputs: ShowInputs, options?: LoadOptions): Promise<boolean>;
  // Downloads again a part of the show that failed to come, or for the first
  // time one held back (state.arriving).
  fetchAgain(what: Arriving['what']): void;
  startRecording(): void;
  stopRecording(): void;
  // Aiming a flood prop by clicking the house (Player.startAim): false when
  // it cannot start (not the cinematic look, no lamps lit). state.aiming
  // follows each click and is cleared when it ends.
  startAim(name: string): boolean;
  stopAim(): void;
  // How many of the prop's lights are drawn as flood lamps lighting the house
  // now (0 for a bulb prop and for one past the most that are lit), and
  // whether that most is reached.
  floodLampCount(name: string): FloodCount;
  // How much of the view's bottom edge (CSS pixels) the controls cover, for
  // fitting a 2D layout above them (Player.setViewInset). Absent, nothing
  // is fitted around the controls.
  setViewInset?(bottomCss: number): void;
}

// One sequence the page can open, as the integration lists them.
export interface CatalogueEntry {
  id: string; // unique within the catalogue
  name: string; // the sequence name, shown large
  folder: string; // where it lives, relative to the show folder ('' at the root)
  size: number; // bytes of the .fseq
  hasAudio: boolean; // its song was found
  noSong?: boolean; // the sequence names no song (an animation), so none is missing
}
