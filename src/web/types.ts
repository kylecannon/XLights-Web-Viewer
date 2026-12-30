// Contracts shared by the player (src/web/player.ts), the page (src/web/app.tsx),
// the interface (src/web/ui) and the show sources (src/web/sources).

import type { FseqFile } from '../core/fseq.ts';
import type { SceneSettings } from './scene.ts';
import type { ControlSettings } from './controls.ts';
import type { ScreenRate } from './frame-rate.ts';
import type { VolumeSettings } from './volume.ts';

// Returns the file at a path relative to the show folder root ('/' separators),
// or undefined when there is none. A resolver should fall back to a
// case-insensitive match, as show folders move between macOS, Windows and Linux.
export type FileResolver = (relativePath: string) => Promise<Blob | undefined>;

// How a load differs from a first open.
export interface LoadOptions {
  // This load is Try again after a frame read failed: when it is the same
  // sequence, it returns to the time, play state and camera the failure left.
  resume?: boolean;
  // This load is the sequence on screen read again because its files changed
  // on disk (src/web/hot-reload.ts): when it is the same sequence, it keeps the
  // time, play state and camera it has as the new one goes on screen.
  reload?: boolean;
  // Names the sequence for the resume point (its path in the folder). Two
  // sequences can share a title; without a key the label stands in.
  key?: string;
}

// A song still being downloaded while the show plays from what has come of it
// (the demo's, src/web/demo/song-feed.ts).
export interface SongFeed {
  readonly total: number; // the file's bytes
  readonly got: number; // the bytes here, from its start
  readonly seconds: number; // the whole song's length
  readonly state: 'loading' | 'failed' | 'done';
  readonly error: string; // why it failed
  blob(): Blob; // what is here
  // fn at every piece that comes and every change of state, until the returned
  // function is called.
  subscribe(fn: () => void): () => void;
  retry(): void; // downloads again after a failure
  cancel(): void;
}

// What one load needs. Only the sequence is required: the layout and networks
// fall back to the copies embedded in the .fseq, the house mesh and the song are
// looked up through resolve when it is given.
export interface ShowInputs {
  // The sequence's name and size. When fseq is absent it must also be a Blob
  // (a File), which the player opens itself.
  sequence: { name: string; size: number };
  fseq?: FseqFile; // already opened (src/web/sources openSequence): frames are read through it
  rgbeffects?: Blob; // xlights_rgbeffects.xml
  networks?: Blob; // xlights_networks.xml
  xsq?: Blob; // the sequence's .xsq (timing tracks); else the copy embedded in the .fseq
  audio?: Blob;
  // In place of audio, a song that may still be coming. The show starts on
  // what is here, and the player has it from then on: it plays the rest as it
  // comes, and cancels it when another show takes its place.
  songFeed?: SongFeed;
  resolve?: FileResolver;
  label: string; // what the page calls this show (a sequence name)
  // Load notes from the source layer (song or mesh not found). When given, the
  // player does not add its own notes about a missing song or mesh.
  notes?: string[];
}

// 'faithful' draws what xLights' 3D house preview draws; 'cinematic' is the
// look renderer's own, added later.
export type Look = 'cinematic' | 'faithful';

// One status-panel line about a model.
export interface ModelNote {
  name: string;
  reason: string;
}

// Everything the status panel shows for a loaded show beyond PlayerState's
// required fields.
export interface ShowReport {
  summary: string[]; // sequence format and counts, one line each
  notStored: ModelNote[]; // drawn models none of whose channels the sequence stores (drawn dark)
  partlyStored: ModelNote[]; // drawn models some of whose channels are not stored
  inactive: string[]; // Active="0" models (lights not drawn; a Custom one's background image is; an Image or Label is drawn and not listed)
  notes: string[]; // load notes and builder / dimming-curve warnings
}

// A part of the show on screen that it opened without, on its way or not
// (src/web/arriving.ts says each in words).
export interface Arriving {
  what: 'song' | 'meshes'; // for Player.fetchAgain
  label: string; // "the skull"
  // The song only: the time is past what has come of it, so the lights run in
  // silence.
  silent?: boolean;
  got: number; // bytes
  total: number;
  // held: not asked for, as the browser asks sites to save data.
  state: 'loading' | 'failed' | 'held';
  error?: string; // why it failed
}

export interface PlayerState {
  status: 'empty' | 'loading' | 'ready' | 'error';
  message?: string; // the error, or what is loading
  label: string; // ShowInputs.label of the show loaded or loading, '' when empty
  time: number; // clock seconds
  duration: number; // seek range: max(audio duration, sequenceDuration)
  sequenceDuration: number; // frameCount * stepMs / 1000
  frame: number; // the frame whose colours are on screen, -1 before the first
  frameCount: number;
  stepMs: number;
  playing: boolean;
  speed: number; // song seconds per real second (speed.ts SPEEDS); kept across loads
  // What the speakers get of the song (volume.ts); a recording keeps it at
  // full level. Kept across loads; a new object only when it changes.
  volume: VolumeSettings;
  look: Look;
  scene: SceneSettings; // the cinematic look's settings (the Scene panel)
  controls: ControlSettings; // the camera's gesture speeds (the Scene panel's Controls), both looks
  cameraName: string; // the saved camera last chosen
  cameraMoved: boolean; // the view is not that camera (mouse, touch or a fly-to moved it)
  cameras: string[]; // saved cameras in layout order, then xLights' default
  // The show's layout is 2D (LayoutMode3D off): drawn straight on, and the
  // camera pans where it would turn. False with nothing loaded.
  layout2d: boolean;
  selectedModel?: string;
  skipped: { name: string; reason: string }[]; // models no builder could draw
  notStored: string[]; // names of drawn models with no stored channels
  hasAudio: boolean;
  report?: ShowReport; // set when status is 'ready'
  // Empty once the show is all there. Never told through report, a new one of
  // which means another load to the page.
  arriving: readonly Arriving[];
  recording: RecordingState;
  aiming?: AimingState; // set while a flood prop is being aimed by clicking the house
  // Set while playing when the screen draws too few of the sequence's frames
  // (frame-rate.ts): the bar's Screen chip.
  screenRate?: ScreenRate;
}

// Aiming a flood prop (Player.startAim): each click on the house aims its next
// lamp there, until the last one, Esc or stopAim().
export interface AimingState {
  model: string; // the prop's name
  light: number; // the lamp the next click aims, from 1
  count: number; // the prop's lamps that light the house
  missed: boolean; // the last click hit neither the house nor the ground
}

// A prop's lights drawn as flood lamps (Player.floodLampCount).
export interface FloodCount {
  lit: number; // its lights lighting the house as floods now
  full: boolean; // some flood light in the show stays a bulb, past the most that light the house
}

// The Record button's state (src/web/recorder.ts records).
export interface RecordingState {
  unavailable?: string; // why this browser cannot record; absent when it can
  active: boolean; // a recording is running, perhaps paused
  paused: boolean; // paused with playback; resumes when playback does
  elapsed: number; // seconds recorded, the paused stretches left out
  mimeType: string; // the type MediaRecorder writes, '' when not recording
  // Why the last recording stopped or did not start, and whether a file was
  // saved, unless the person stopped it and it saved. Set once the browser has
  // handed over the file, which can be after active turns false. A new object
  // each time, so the interface can tell a new notice from one it was told to
  // dismiss.
  notice?: { text: string };
}

export interface ModelInfo {
  name: string;
  // xLights' id for the model, kept through renames; '' when the layout has
  // none. Per-prop settings (prop-settings.ts) are filed under it.
  xlId: string;
  displayAs: string;
  nodeCount: number;
  lightCount: number; // a node can have several lights
  // World space, over the model's lights and its fixed box (fixedBox). A model
  // with neither has no box (src/web/outline.ts modelHasBox).
  bboxMin: [number, number, number];
  bboxMax: [number, number, number];
  // The box includes a fixed box the house preview selects the model by
  // (src/core/show.ts ShowModel.box, a DMX model's), so the model has a box
  // even with no lights.
  fixedBox?: true;
}

// Implemented by the renderer once it has more than one look. The player calls
// it only when the renderer has it.
export interface LookRenderer {
  setLook(look: Look): void;
}
