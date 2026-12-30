// The player: loads one show into a canvas and plays it. It owns the renderer,
// the camera controller, the clock, the frame cache and the render loop, and
// touches no DOM besides the canvas it is given, the optional outline canvas
// laid over it (PlayerOptions.overlay: the selected model's outline, outline.ts)
// and, while recording, the recorder's own detached canvas, download link and
// visibilitychange listener (recorder.ts). Pages drive it through its methods
// and read it through getState() / subscribe().
//
// Recording: startRecording() starts playback if paused and copies every
// render into the recording. The recording pauses and resumes with playback
// and ends on stopRecording(), at the end of the sequence, on load(), when the
// tab is hidden, or when MediaRecorder fails. Once the file is handed over, all
// but the first leave a notice in state.recording, and so does a Stop that
// saved nothing.
//
// Contract notes for code built on it:
// - getState() returns the same object until something changes, then a new
//   one (React's useSyncExternalStore needs exactly that). Status, play,
//   speed, camera, look, scene, controls, selection and aiming changes notify at once; time and frame at most
//   every 100 ms.
// - dispose() leaves the canvas reusable: a new Player on the same canvas works
//   (no context loss, every listener, the animation frame and the
//   ResizeObserver removed). The AudioContext is the page's (audio.ts).
// - The per-frame path (tick) allocates nothing of its own: colours are written
//   into one buffer, matrices change only when the camera does, and a state
//   object is made only when subscribers are told.

import { openFseq, browserFileAccess } from '../core/fseq.ts';
import type { BlockDecoder, FseqFile } from '../core/fseq.ts';
import type { LayoutCamera } from '../core/layout.ts';
import type { Mat4, Vec3 } from '../core/math.ts';
import type { Show } from '../core/show.ts';
import { buildShow, embeddedText, frameAt, loadShowLayout } from '../core/show.ts';
import { boxedWorldMatrix, pugiFloat, pugiInt, pugiStr } from '../core/geometry/boxed.ts';
import { parseTimingTracks } from '../core/timing.ts';
import type { TimingTrack } from '../core/timing.ts';
import { parseXml } from '../core/xml.ts';
import {
  CONTROLLER_LABEL_FONT,
  controllerLabelWanted,
  controllerMeshWanted,
  programSteps,
  sceneImagePaths,
  sceneMeshDraws,
  sceneObjects,
  surfaceDraws,
} from '../core/view-objects.ts';
import type { ImageState, MeshDraw, ViewDraw } from '../core/view-objects.ts';
import type { LabelFont } from '../core/label-text.ts';
import { CONTROLLER_MESH } from '../core/dmx/mesh-files.ts';
import type { BackgroundQuad, MeshBatch, MeshTexture, SceneDrawStep, SceneSteps } from './renderer.ts';
import { GROUND_FOG_END, Renderer } from './renderer.ts';
import { ALL_MODELS_CAMERA, cameraChoices, OrbitController, projectionMatrix, viewMatrix } from './camera.ts';
import type { WheelDevice } from './camera.ts';
import { loadObjMaterials, meshBatch, parseObj } from './mesh.ts';
import { labelSizes, surfaceItems } from './image-label.ts';
import type { SurfaceItem } from './render/surfaces.ts';
import { DmxGeometry } from '../core/dmx/draw.ts';
import type { DmxMeshBounds, DmxMeshLookup } from '../core/dmx/draw.ts';
import { dmxImageFiles, dmxMeshFiles } from '../core/dmx/model.ts';
import { builtinsAmong, readDmxMeshes } from './dmx-meshes.ts';
import type { SiteMeshes } from './dmx-meshes.ts';
import { siteParts } from './site-code.ts';
import type { SiteParts } from './site-code.ts';
// Types only: the modules load for a show that needs them (site-code.ts).
import type { DmxMeshPlan, KeptMesh, LateMeshes } from './builtin-meshes.ts';
import type { LateOptions } from './late-meshes.ts';
import { recordWait, sameArriving, settledNow } from './arriving.ts';
import type { ObjMaterials } from './mesh.ts';
import { Picker } from './pick.ts';
import type { PickViewport } from './pick.ts';
import { SurfaceHits } from './surface.ts';
import type { SurfaceMesh } from './surface.ts';
import { CameraFlight, flatSpot, frameBox, frameFlat, glideMinDistance, routeDoubleClick } from './flyto.ts';
import type { FlatViewport } from './flyto.ts';
import { decompressEmbedded, zstdBlockDecoder } from './zstd.ts';
import type { Clock, Motion, SongTap } from './audio.ts';
import { AudioClock, openSongTap, setSongVolume, TailClock, TimerClock } from './audio.ts';
import { FrameCache } from './frames.ts';
import { browserRecordUnavailable, CanvasRecording, stopNotice } from './recorder.ts';
import type { StopReason } from './recorder.ts';
import { cleanSpeed } from './speed.ts';
import { stepClock } from './frame-step.ts';
import type { StepDirection } from './frame-step.ts';
import type { AimingState, Arriving, FileResolver, FloodCount, LoadOptions, Look, LookRenderer, ModelInfo, PlayerState, RecordingState, ShowInputs, ShowReport, SongFeed } from './types.ts';
import { resumeFor, resumePlaying, resumeTime, takeResumePoint, withCamera } from './resume.ts';
import type { ResumePoint } from './resume.ts';
import { cleanScene, DEFAULT_SCENE, sameScene } from './scene.ts';
import type { SceneSettings } from './scene.ts';
import { applyControls, DEFAULT_CONTROLS } from './controls.ts';
import type { ControlSettings } from './controls.ts';
import { cleanVolume, DEFAULT_VOLUME, sameVolume, volumeGain } from './volume.ts';
import type { VolumeSettings } from './volume.ts';
import { outputSummary } from '../core/controller-output.ts';
import { ShowPictures } from './show-pictures.ts';
import { aimGuide, drawAimGuide, drawOutline, MAX_SEGMENTS, modelHasBox, outlineSegments, SEGMENT_FLOATS } from './outline.ts';
import type { OutlineCounts } from './outline.ts';
import { aimListWith, aimPointOf, floodLamps, lampsOf } from './floods.ts';
import { Latch, ScreenMeter, screenBehind } from './frame-rate.ts';
import type { ScreenRate } from './frame-rate.ts';
import type { Aim } from './floods.ts';
import type { FloodLamp } from './render/floods.ts';
import type { AimPoint, PropSettings } from './prop-settings.ts';

export interface PlayerOptions {
  // A 2D canvas over the WebGL one, the same size on the page and taking no
  // pointer events, for the selected model's outline. The player sizes its
  // drawing buffer to the WebGL canvas's and draws nothing else on it.
  overlay?: HTMLCanvasElement;
}

// Time and frame reach subscribers at most this often.
const TIME_NOTIFY_MS = 100;

// How often the screen meter is read (frame-rate.ts).
const METER_MS = 250;

// For this long after a seek, a frame near the wanted one may be shown even
// while playing and even when it is after the clock's (see tick): a drag on
// the timeline seeks on every animation frame without pausing, and backwards
// every frame near it is after the clock.
const SEEK_SHOW_ANY_MS = 500;

// The look a player starts in.
const DEFAULT_LOOK: Look = 'cinematic';

// A song still being downloaded: the shortest start of it worth playing; how
// much more of it than last time the clock is given at once; and how little
// may be left ahead of the time before it is given what there is.
const PART_MIN_S = 2;
const GROW_BY = 1.5;
const GROW_AHEAD_S = 4;

// How long the canvas keeps one size before fitted cameras (Player.fitCameras)
// are fitted to it.
const REFIT_WAIT_MS = 120;

// The saved cameras' fields for a window of an aspect (width / height), by
// name; null for none.
export type CameraFit = (aspect: number) => ReadonlyMap<string, Partial<LayoutCamera>> | null;

const CAMERA_FIELDS = ['posX', 'posY', 'posZ', 'angleX', 'angleY', 'angleZ', 'distance', 'zoom', 'panX', 'panY', 'panZ'] as const;

function sameCamera(a: LayoutCamera, b: LayoutCamera): boolean {
  for (const k of CAMERA_FIELDS) if (a[k] !== b[k]) return false;
  return true;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function baseName(p: string): string {
  const parts = p.split(/[\\/]/);
  return parts[parts.length - 1];
}

// Paths relative to the show folder at which a file the layout or sequence
// names may be found, most specific first. xLights stores the absolute path of
// the machine that saved it and FixFile looks for it under the show folder
// (src-core/utils/FileUtils.cpp:308 FixFileImpl: a relative path against the
// show folder, then the file name in the show folder, its subfolders, and the
// path after the show folder's own name). Here: a relative path as it is, then
// each trailing part of the path, longest first (at most 5 parts), ending with
// the bare file name. The resolver decides what exists.
export function showPathCandidates(p: string): string[] {
  const parts = p
    .replace(/\\/g, '/')
    .split('/')
    .filter((s) => s !== '' && s !== '.');
  if (parts.length === 0) return [];
  const rooted = /^([A-Za-z]:)?[\\/]/.test(p) || /^[A-Za-z]:$/.test(parts[0]);
  if (/^[A-Za-z]:$/.test(parts[0])) parts.shift();
  const out: string[] = [];
  if (!rooted) out.push(parts.join('/'));
  for (let k = Math.min(parts.length, 5); k >= 1; k--) {
    const c = parts.slice(parts.length - k).join('/');
    if (!out.includes(c)) out.push(c);
  }
  return out;
}

// Whether xLights gives a model's lights a place in the show. Two kinds are
// drawn where its code puts them, which is nowhere near the rest, so neither
// may decide what the view opens on or where the ground lies:
//  - lights that are not at finite positions, as on a Sphere with one node per
//    strand (src-core/models/SphereModel.cpp:72 divides by BufferHt - 1);
//  - a MultiPoint with fewer than two points: PrepareToDraw
//    (src-core/models/PolyPointScreenLocation.cpp:139) starts its minimum at
//    100000 and looks only at pairs of points, so the one light lands about
//    50,000 units out. (It has a light per point; nodeCount is 1 for any
//    number of points on a single-colour string.)
function hasPlace(m: ModelInfo): boolean {
  if (m.displayAs.includes('MultiPoint') && m.lightCount < 2) return false;
  return m.bboxMin.every(Number.isFinite) && m.bboxMax.every(Number.isFinite);
}

// The world box of every model with a box (lights or a fixed box) that has a
// place in the show, or null when there is none.
export function modelsBox(models: ModelInfo[]): { min: Vec3; max: Vec3 } | null {
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const m of models) {
    if (!modelHasBox(m) || !hasPlace(m)) continue;
    for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k], m.bboxMin[k]);
      max[k] = Math.max(max[k], m.bboxMax[k]);
    }
  }
  return min[0] <= max[0] ? { min, max } : null;
}

// The cameras a show offers and the one it starts on: the saved cameras in
// layout order, then xLights' default. It starts on the first saved 3D camera;
// a layout with none gets a camera framing every model with lights, named
// ALL_MODELS_CAMERA and put before the default. vp is the drawing buffer.
//
// A 2D layout (is3d false) offers that one camera only, straight on and
// fitted (frameFlat, which reads vp.insetBottom): its saved 2D viewpoints
// cannot be placed, since xLights' 2D view scales and pans by the size its
// window had when they were saved, which is not stored
// (src-ui-wx/layout/ModelPreview.cpp:1764 StartDrawing, 2D branch: scale2d and
// scale_corrx from mWindowWidth and mWindowHeight); and its 3D ones, and
// xLights' default, look down at an angle a 2D layout is not drawn for.
export function startCameras(saved: LayoutCamera[], models: ModelInfo[], vp: FlatViewport, is3d = true): { list: LayoutCamera[]; index: number } {
  const list = cameraChoices(saved);
  const box = modelsBox(models);
  if (!is3d) {
    const base = list[list.length - 1];
    const cam = box ? frameFlat(base, box.min, box.max, vp) : { ...base, angleX: 0, angleY: 0, angleZ: 0 };
    return { list: [{ ...cam, name: ALL_MODELS_CAMERA }], index: 0 };
  }
  const first3d = saved.findIndex((c) => c.is3d);
  if (first3d >= 0) return { list, index: first3d };
  if (!box) return { list, index: list.length - 1 };
  const all = { ...frameBox(list[list.length - 1], box.min, box.max, vp), name: ALL_MODELS_CAMERA };
  list.splice(list.length - 1, 0, all);
  return { list, index: list.length - 2 };
}

// The first candidate path that has a file. One that is there and cannot be
// opened (deleted since the folder was listed, or protected) is passed over;
// with no file at the others either, its error is thrown. Exported for
// test/custom-background.test.ts.
export async function resolveFirst(resolve: FileResolver | undefined, p: string): Promise<Blob | undefined> {
  if (!resolve || p === '') return undefined;
  let failed: { err: unknown } | undefined;
  for (const c of showPathCandidates(p)) {
    try {
      const b = await resolve(c);
      if (b) return b;
    } catch (err) {
      failed ??= { err };
    }
  }
  if (failed) throw failed.err;
  return undefined;
}

// The DMX models' meshes that loaded, by file as the layout names it: what
// the renderer draws, and each file's size (src/core/dmx/draw.ts DmxMeshLookup).
interface DmxMeshFiles {
  batches: Map<string, MeshBatch>;
  // The late ones' too, which are known before they are here.
  bounds: Map<string, DmxMeshBounds>;
  // The large built-ins among them that an earlier show brought.
  kept: ReadonlyMap<string, KeptMesh>;
  // What comes once the show is on screen; null for nothing.
  late: LatePlan | null;
}

// The built-in meshes a show opens without (src/web/builtin-meshes.ts
// planDmxMeshes), and the models that wait for them.
interface LatePlan {
  names: ReadonlyMap<string, readonly string[]>; // by path under meshobjects/, the layout's names for it
  waiting: { model: number; missing: Set<string> }[]; // by index in Show.models, the paths each lacks
  bring(o: LateOptions): LateMeshes;
}

interface MeshPlan {
  parts: SiteParts;
  plan: DmxMeshPlan;
}

// Per DMX model drawn, by its index in Show.models, the mesh files it names.
function meshUsers(s: Pick<Show, 'models' | 'layout' | 'dmxModels'>): { model: number; name: string; files: string[] }[] {
  const drawn = new Set(s.dmxModels);
  const specs = new Map(s.layout.models.map((m) => [m.name, m.built.dmx]));
  return s.models.flatMap((m, model) => {
    const spec = drawn.has(m.name) ? specs.get(m.name) : undefined;
    return spec === undefined ? [] : [{ model, name: m.name, files: dmxMeshFiles(spec) }];
  });
}

// Whether the browser asks sites to spare the visitor's data (Chrome's Data
// Saver); other browsers do not say.
function savesData(): boolean {
  if (typeof navigator === 'undefined') return false;
  return (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData === true;
}

interface NamedMesh {
  name: string; // the Mesh view object's
  batch: MeshBatch;
}

// What the renderer draws besides the lights: the meshes, the steps that
// place them among the other view objects, the pictures a ray can land on,
// and how many objects other than meshes are drawn.
interface ViewScene {
  meshes: MeshBatch[]; // the Mesh objects', then the controller objects' enclosures
  houseMeshes: number; // how many of meshes are Mesh objects'
  steps: SceneSteps;
  surfaces: SurfaceMesh[];
  others: number;
}

const IDENTITY: Mat4 = new Float64Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

// The controller enclosure (src/web/meshobjects/controller), read only when
// a 3D layout draws a controller object: null when it could not be.
// port of src-core/models/ControllerObject.cpp:137 (the mesh is xLights' own,
// from its resources folder only, so a show folder's file of the same name
// does not replace it)
async function controllerMesh(notes: string[]): Promise<MeshBatch | null> {
  const [res] = await readDmxMeshes([`/meshobjects/${CONTROLLER_MESH}`], async () => undefined, async () => (await siteParts()).siteMeshes());
  if ('err' in res || res.read === null) {
    notes.push(`The controller enclosure mesh could not be loaded${'err' in res ? ` (${errorText(res.err)})` : ''}.`);
    return null;
  }
  for (const w of res.read.warnings) notes.push(`The controller enclosure mesh: ${w}`);
  return res.read.batch;
}

// The font a controller object's label is drawn in, with its atlas as a
// white picture at the atlas's alpha; null when it could not be loaded.
async function controllerFont(notes: string[]): Promise<{ font: LabelFont; image: MeshTexture } | null> {
  try {
    const loaded = (await (await siteParts()).loadLabelFonts([CONTROLLER_LABEL_FONT])).get(CONTROLLER_LABEL_FONT);
    if (!loaded) return null;
    const { width, height, alpha } = loaded.atlas;
    const rgba = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < width * height; i++) {
      rgba[i * 4] = rgba[i * 4 + 1] = rgba[i * 4 + 2] = 255;
      rgba[i * 4 + 3] = alpha[i];
    }
    return { font: loaded.font, image: new ImageData(rgba, width, height) };
  } catch (err) {
    notes.push(`The controller objects' label font could not be loaded (${errorText(err)}).`);
    return null;
  }
}

// The layout's view objects as the renderer's steps (src/core/view-objects.ts),
// with the pictures they name found and decoded as xLights' xlImage reads
// them (src/web/show-pictures.ts), and the controller objects' enclosure and
// font loaded when they are drawn.
async function viewScene(s: Show, houseMeshes: NamedMesh[], files: ShowPictures, notes: string[]): Promise<ViewScene> {
  const pictures = new Map<string, { state: ImageState; bitmap?: ImageBitmap }>();
  for (const path of sceneImagePaths(s.layout)) {
    // null: it is there and cannot be opened, as one that cannot be read.
    const blob = await files.file(path).catch(() => null);
    if (blob === undefined) {
      pictures.set(path, { state: { kind: 'unknown' } });
      continue;
    }
    const bitmap = blob && (await files.bitmap(blob).catch(() => null));
    pictures.set(path, bitmap ? { state: { kind: 'image', width: bitmap.width, height: bitmap.height }, bitmap } : { state: { kind: 'none' } });
  }
  const enclosure = controllerMeshWanted(s.layout) ? await controllerMesh(notes) : null;
  const font = controllerLabelWanted(s.layout) ? await controllerFont(notes) : null;
  const built = sceneObjects(s.layout, {
    image: (p) => pictures.get(p)?.state ?? { kind: 'unknown' },
    controllerMesh: enclosure !== null,
    labelFont: font?.font,
  });
  notes.push(...built.notes);
  // Each controller object's enclosure: the one mesh at its matrix.
  const meshes = houseMeshes.slice();
  if (enclosure) for (const d of sceneMeshDraws(built.objects)) meshes.push({ name: d.name, batch: { ...enclosure, model: d.matrix } });
  const toStep = (d: Exclude<ViewDraw, MeshDraw>): SceneDrawStep | null => {
    if (d.kind === 'lines' || d.kind === 'triangles') return { kind: d.kind, positions: d.positions, colours: d.colours };
    if (d.kind === 'text') return font ? { kind: 'text', positions: d.positions, uvs: d.uvs, colour: d.colour, image: font.image } : null;
    const bitmap = pictures.get(d.image)?.bitmap;
    return bitmap ? { kind: 'texture', positions: d.positions, uvs: d.uvs, brightness: d.brightness, alpha: d.alpha, image: bitmap } : null;
  };
  const { solid, transparent, others } = programSteps(
    built.objects,
    (name) => meshes.findIndex((m) => m.name === name),
    toStep,
  );
  const steps: SceneSteps = { solid, transparent };
  const surfaces = surfaceDraws(built.objects).map((d) => ({ positions: d.positions, model: IDENTITY }));
  return { meshes: meshes.map((m) => m.batch), houseMeshes: houseMeshes.length, steps, surfaces, others };
}

function formatChannels(start: number, count: number): string {
  return `channels ${start + 1}–${start + count}`;
}

export class Player {
  private readonly canvas: HTMLCanvasElement;
  private readonly rendererImpl: Renderer;
  private readonly controller: OrbitController;
  private readonly resizeObserver: ResizeObserver;

  // The loaded show; all null when empty.
  private clock: Clock | null = null;
  private songClock: AudioClock | null = null;
  private frames: FrameCache | null = null;
  private loadedShow: Show | null = null;
  private pictures: ShowPictures | null = null; // the bitmaps the renderer draws from
  private fseq: FseqFile | null = null;
  private colours = new Uint8Array(4);
  private cameraList: LayoutCamera[] = cameraChoices([]);
  private cameraIndex = 0;
  // Fits the saved cameras to the canvas's shape (fitCameras), until the next
  // show loads.
  private cameraFit: CameraFit | null = null;
  private refitTimer: ReturnType<typeof setTimeout> | undefined;
  // Where the sequence stood when reading it failed; kept until a load that
  // is not Try again, or one that put the viewer back.
  private resumePoint: ResumePoint | null = null;
  private shownKey = ''; // the resume key of the sequence on screen
  private loadingKey = ''; // the key of the load under way
  // Asked when a frame of the sequence on screen fails to read: resolves true
  // when its files are being written and a reload follows (src/web/hot-reload.ts),
  // so the error is not shown. Absent, every read error shows at once.
  holdReadError: ((err: Error) => Promise<boolean>) | null = null;
  // Asked when a reload of the sequence on screen (LoadOptions.reload) fails:
  // resolves true when its files are still changing and another reload
  // follows, so the error is not shown and the show on screen stays.
  holdLoadError: (() => Promise<boolean>) | null = null;
  // Called at once whenever playback changes other than by running on: play,
  // pause (the song's end and a failed read included), seek, frame step,
  // speed, and a sequence put on screen (loaded true). The lights follow it
  // (src/web/live.ts).
  onPlaybackChange: ((loaded: boolean) => void) | null = null;
  // A read error held back by holdReadError, until a load replaces the
  // sequence or releaseHeldError shows it.
  private heldError: { cache: FrameCache; message: string } | null = null;
  // No frame reads (holdFrames): the .fseq is being written.
  private framesHeld = false;
  private modelInfos: ModelInfo[] = [];
  private tracks: TimingTrack[] = [];
  private picker: Picker | null = null;
  // The followers of a moving part (Show.motion) as loaded, and the motion
  // version the Picker and modelInfos were last moved to (followMotion).
  private motionRest: FollowerRest[] = [];
  private motionPicked = -1;
  // Each prop's settings by xlId (setPropSettings), and the show's auto-aims
  // by lamp position, kept until another show loads. A flood aims at the
  // house alone: a Controller's box or a picture in the yard is a surface for
  // the Picker, and not the wall a lamp stands in front of.
  private propSettings: (xlId: string) => PropSettings = () => ({});
  private autoAims = new Map<string, Aim | null>();
  private house: SurfaceHits | null = null;
  // Aiming a flood prop by hand (startAim): its xlId and name, and which of
  // its lamps drawn (lampsOf) the next click aims, and whether the last click
  // missed.
  private aimSession: { xlId: string; name: string; index: number; missed: boolean } | null = null;
  // Where a lamp aimed by hand goes: the page writes the prop's new aim list
  // (per node, null for one left auto-aimed) into its settings (app.tsx),
  // which come back through setPropSettings and move the wash. Aiming cannot
  // start without it.
  onAim: ((xlId: string, name: string, aim: AimPoint[]) => void) | null = null;
  // Flood lights set but left bulbs, past the most that light the house.
  private floodsPastMax = 0;
  // The nearest a double-click glide comes to its spot (glideMinDistance).
  private glideMin = glideMinDistance(0);
  // For a 2D layout, the box of every model with lights, which its one
  // camera is fitted to and double-clicks glide within; null for a 3D one.
  private flatBox: { min: Vec3; max: Vec3 } | null = null;
  // How much of the canvas's bottom edge the page's controls cover, in CSS
  // pixels (setViewInset): a 2D layout is fitted above it.
  private insetBottomCss = 0;
  private readonly flight: CameraFlight;
  // Whether the look's own notes (lookInfo) have been added to the report since
  // the last load or look change.
  private lookNotesRead = false;
  // The label of the show on screen (snapshot.label is the one loading), and
  // the recording under way.
  private shownLabel = '';
  private rec: CanvasRecording | null = null;
  // The selected model's outline: its canvas and context, the model, the
  // segments (reused), whether anything is drawn, and whether it must be drawn
  // again (view, size or selection changed). Kept apart from `dirty`, which
  // would also redraw the lights and feed the recording.
  private overlay: HTMLCanvasElement | null = null;
  private overlay2d: CanvasRenderingContext2D | null = null;
  private selectedInfo: ModelInfo | undefined = undefined;
  private readonly outlineSegs = new Float64Array(MAX_SEGMENTS * SEGMENT_FLOATS);
  private readonly outlineCounts: OutlineCounts = { edges: 0, brackets: 0 };
  private outlineShown = false;
  private outlineDirty = false;

  private view: Mat4;
  private proj: Mat4;
  private dirty = true;
  private loadToken = 0;
  private rafId = 0;
  private disposed = false;

  // Live values, read every animation frame; the snapshot copies them.
  private liveTime = 0;
  private liveFrame = -1;
  // The DMX models' shapes for the frame shown, and whether a picture loaded
  // and is on the GPU (one too large for it is not).
  private readonly dmxGeometry = new DmxGeometry();
  private readonly dmxReady = (file: string): boolean => this.rendererImpl.dmxImageReady(file);
  // The size of each DMX mesh file that loaded, by file as the layout names it.
  private dmxMeshBounds: ReadonlyMap<string, DmxMeshBounds> = new Map();
  private readonly dmxMeshLookup: DmxMeshLookup = (file) => this.dmxMeshBounds.get(file) ?? null;
  // The meshes that come after the show opens (planLate): what brings them,
  // the layout's names for each, the models still waiting; and the large ones
  // an earlier load brought, so opening the show again, or reloading it, has
  // them at its first frame.
  private late: LateMeshes | null = null;
  private lateNames: LatePlan['names'] = new Map();
  private lateModels: LatePlan['waiting'] = [];
  private keptMeshes: ReadonlyMap<string, KeptMesh> = new Map();
  // The song on screen while the rest of it is being downloaded, and how to
  // stop hearing of it; the bytes the clock was last given (growSong), whether
  // it is taking more now, why all of it would not decode, and whether the
  // time is past what is here.
  private feed: SongFeed | null = null;
  private feedOff: (() => void) | null = null;
  private grownFrom = 0;
  private growing = false;
  private songError = '';
  private silent = false;
  private liveWant = 0;
  private seekedAt = -Infinity; // performance.now() of the last seek
  private renders = 0;
  // Whether the screen keeps up with the sequence (frame-rate.ts): counters
  // bumped every frame, read every METER_MS; state.screenRate only changes
  // when the chip does.
  private readonly meter = new ScreenMeter();
  private readonly meterLatch = new Latch();
  private lastMeterRead = 0;
  private wasPlaying = false;
  private lastTimeNotify = -Infinity;
  private notifyNow = false;

  private snapshot: PlayerState;
  private readonly listeners = new Set<(s: PlayerState) => void>();

  // Decodes compressed frame blocks (zstd through fzstd, zlib through the browser).
  private readonly blockDecoder: BlockDecoder = zstdBlockDecoder;

  private readonly onRestored = (): void => {
    // The renderer's own handler (registered first) has rebuilt the GPU
    // resources from its CPU copies; this draws them even when paused.
    this.dirty = true;
  };

  private readonly onResize = (): void => {
    this.resize();
    // A fit costs about 20 ms (the demo's), so a window dragged to a new
    // size is fitted once it rests, not at every frame of the drag.
    if (this.cameraFit) {
      clearTimeout(this.refitTimer);
      this.refitTimer = setTimeout(() => this.refitCameras(), REFIT_WAIT_MS);
    }
  };

  constructor(canvas: HTMLCanvasElement, options: PlayerOptions = {}) {
    this.canvas = canvas;
    if (options.overlay) {
      this.overlay = options.overlay;
      this.overlay2d = options.overlay.getContext('2d');
    }
    this.rendererImpl = new Renderer(canvas, { look: DEFAULT_LOOK });
    canvas.addEventListener('webglcontextrestored', this.onRestored);
    this.controller = new OrbitController(this.cameraList[this.cameraIndex]);
    this.controller.attach(canvas);
    this.controller.onChange = (): void => this.cameraChanged();
    // Double-clicks come from the controller (mouse and touch alike); there is
    // no native dblclick listener, which would fire a second time.
    this.flight = new CameraFlight(this.controller);
    this.controller.onDoubleClick = (x, y): void => this.doubleClick(x, y);
    this.controller.pointAt = (x, y): Vec3 | null => this.pointAt(x, y);
    this.controller.onClick = (x, y): boolean => this.aimClick(x, y);
    this.view = viewMatrix(this.controller.current());
    this.proj = projectionMatrix(canvas.width, canvas.height);
    this.resizeObserver = new ResizeObserver(this.onResize);
    this.resizeObserver.observe(canvas);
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
      look: DEFAULT_LOOK,
      scene: { ...DEFAULT_SCENE },
      controls: { ...DEFAULT_CONTROLS },
      cameraName: this.cameraList[this.cameraIndex].name,
      cameraMoved: false,
      cameras: this.cameraList.map((c) => c.name),
      layout2d: false,
      skipped: [],
      notStored: [],
      hasAudio: false,
      arriving: [],
      recording: idleRecording(browserRecordUnavailable()),
    };
    this.resize();
    this.rafId = requestAnimationFrame(this.tick);
  }

  // ---------------------------------------------------------------- extension points

  // The renderer, for the look work (it will implement LookRenderer).
  get renderer(): Renderer {
    return this.rendererImpl;
  }

  // The mouse camera, for the navigation work.
  get camera(): OrbitController {
    return this.controller;
  }

  // The loaded show (lights, models, layout), or null.
  get show(): Show | null {
    return this.loadedShow;
  }

  // The matrices of the last view change and resize. Read only: they are the
  // ones the renderer is drawn with.
  matrices(): { view: Mat4; proj: Mat4 } {
    return { view: this.view, proj: this.proj };
  }

  // Draws on the next animation frame.
  requestRender(): void {
    this.dirty = true;
  }

  // Values for browser checks: the clock time and the frame on screen sampled
  // in the same animation frame, the frame wanted (they differ while a read is
  // in flight) and the number of draws.
  debug(): { time: number; frame: number; want: number; renders: number } {
    return { time: this.liveTime, frame: this.liveFrame, want: this.liveWant, renders: this.renders };
  }

  // ---------------------------------------------------------------- state

  getState(): PlayerState {
    return this.snapshot;
  }

  subscribe(fn: (s: PlayerState) => void): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  private update(changes: Partial<PlayerState>): void {
    if (this.disposed) return;
    const clock = this.clock;
    const rec = this.rec;
    this.snapshot = {
      ...this.snapshot,
      time: this.liveTime,
      frame: this.liveFrame,
      playing: clock ? clock.playing : false,
      recording: rec ? { ...this.snapshot.recording, elapsed: rec.elapsed(), paused: rec.paused } : this.snapshot.recording,
      ...changes,
    };
    this.lastTimeNotify = performance.now();
    this.notifyNow = false;
    for (const fn of this.listeners) fn(this.snapshot);
  }

  // ---------------------------------------------------------------- loading

  // A frame read failed and Try again can put the sequence on screen back.
  get canResume(): boolean {
    return this.resumePoint !== null;
  }

  // While the .fseq on screen is being written, frames already read still
  // show but no more are read: a read now could mix old and new bytes. The
  // next load ends it, or holdFrames(false).
  holdFrames(hold: boolean): void {
    if (hold === this.framesHeld) return;
    this.framesHeld = hold;
    this.dirty = true;
  }

  // Shows a read error held back by holdReadError (no reload came, or
  // reloading was turned off), if the sequence it belongs to is still on screen.
  releaseHeldError(): void {
    const held = this.heldError;
    this.heldError = null;
    if (held && this.frames === held.cache) this.update({ status: 'error', message: held.message });
  }

  // Resolves true when this load put its show on screen: no later load began
  // before it was ready. False when a later load replaced it, when it failed
  // (the show on screen stays), or when the player was disposed. The page
  // keeps its account of the sequence on screen by this, not by its own opens:
  // a newer open that fails, or that only lists a folder, never loads, so an
  // older load still ends on screen.
  async load(inputs: ShowInputs, options: LoadOptions = {}): Promise<boolean> {
    if (this.disposed) return false;
    const key = options.key ?? inputs.label;
    const point = resumeFor(this.resumePoint, key, options.resume);
    if (!point) this.resumePoint = null;
    // A reload of the sequence on screen keeps its place, taken as it goes.
    const keep = point !== null || (options.reload === true && this.clock !== null && this.shownKey === key);
    this.loadingKey = key;
    const token = ++this.loadToken;
    const stale = (): boolean => token !== this.loadToken || this.disposed;
    this.endRecording('load');
    const before = { status: this.snapshot.status, message: this.snapshot.message, label: this.snapshot.label };
    this.update({ status: 'loading', message: `Loading ${inputs.label}…`, label: inputs.label });
    let song: AudioClock | null = null;
    // The new show's pictures: start() takes them, or they are freed.
    const files = new ShowPictures((p) => resolveFirst(inputs.resolve, p));
    let started = false;
    try {
      let f = inputs.fseq;
      if (!f) {
        if (!(inputs.sequence instanceof Blob)) throw new Error(`${inputs.sequence.name}: nothing to read the sequence from.`);
        f = await openFseq(browserFileAccess(inputs.sequence), this.blockDecoder);
      }
      if (stale()) return false;
      // The source layer has already said what it could not find.
      const sourced = inputs.notes !== undefined;
      const notes: string[] = [...(inputs.notes ?? [])];
      const rgb = inputs.rgbeffects ? await inputs.rgbeffects.text() : await this.embedded(f, 'XR', notes);
      const net = inputs.networks ? await inputs.networks.text() : await this.embedded(f, 'XN', notes);
      if (stale()) return false;
      if (rgb === undefined) throw new Error(notes.join('\n'));
      if (net === undefined) {
        notes.push('No xlights_networks.xml: start channels that name a controller fall back as xLights does without one.');
      }
      const layout = loadShowLayout(rgb, net);
      const s = buildShow(layout, f);
      const meshPlan = await this.fetchEarly(s, files);
      if (stale()) return false;
      const meshes = await this.meshBatches(s, inputs.resolve, files, notes, sourced);
      if (stale()) return false;
      const backgrounds = await this.backgroundImages(s, files, notes);
      if (stale()) return false;
      const scene = await viewScene(s, meshes, files, notes);
      if (stale()) return false;
      const dmxImages = await this.dmxImages(s, files, notes);
      if (stale()) return false;
      const dmxMeshes = await this.dmxMeshFiles(s, files, notes, meshPlan);
      if (stale()) return false;
      // Image pictures and Label fonts, before the show starts drawing. An
      // Image keeps its picture's bytes and not the bitmap, so it comes after
      // everything that keeps one: a bitmap only Images name is freed at once.
      const pictures = await surfaceItems(
        s,
        {
          resolve: (p) => files.file(p),
          pixels: (b) => files.read(b, (bitmap) => this.rendererImpl.readImagePixels(bitmap)),
          fonts: async (sizes) => (await siteParts()).loadLabelFonts(sizes),
        },
        notes,
        stale,
      );
      if (stale()) return false;
      const tracks = await this.timingTracks(f, inputs.xsq, notes);
      if (stale()) return false;

      const seqSeconds = (f.info.frameCount * f.info.stepMs) / 1000;
      let clock: Clock;
      const feed = inputs.songFeed;
      let songBytes = 0; // of feed's song, the ones the clock has
      let audio = feed ? undefined : inputs.audio;
      if (!audio && !feed && f.info.mediaFile) audio = await resolveFirst(inputs.resolve, f.info.mediaFile);
      if (stale()) return false;
      if (audio || feed) {
        song = new AudioClock();
        try {
          if (feed) songBytes = await this.loadPart(song, feed, stale);
          else if (audio) await song.load(audio);
          clock = new TailClock(song, seqSeconds);
        } catch (err) {
          notes.push(`Could not ${feed?.state === 'failed' ? 'download' : 'decode'} the song (${feed?.state === 'failed' ? feed.error : errorText(err)}); playing without audio.`);
          song.dispose();
          song = null;
          clock = new TimerClock(seqSeconds);
        }
      } else {
        if (f.info.mediaFile && !sourced) notes.push(`No audio; the sequence's song is ${baseName(f.info.mediaFile)}.`);
        clock = new TimerClock(seqSeconds);
      }
      if (stale()) {
        if (song) song.dispose();
        return false;
      }
      started = true;
      this.start(inputs.label, f, s, scene, pictures, backgrounds, dmxImages, dmxMeshes, tracks, clock, song, notes, point, keep, files, feed && song && !song.whole ? { feed, bytes: songBytes } : null);
      return true;
    } catch (err) {
      if (song) song.dispose();
      if (stale()) return false;
      // A reload that read a file half written (the layout, as xLights saves
      // it): the show on screen stays, quietly, when another change is coming.
      const gate = this.holdLoadError;
      if (options.reload === true && keep && gate && (await gate().catch(() => false))) {
        if (!stale()) this.update(before);
        return false;
      }
      if (stale()) return false;
      // A show that was playing keeps playing; the error is reported.
      this.update({ status: 'error', message: errorText(err) });
      return false;
    } finally {
      if (!started) files.close();
    }
  }

  // Loads what is here of a song still being downloaded (ShowInputs.songFeed),
  // and resolves how many bytes that was; growSong brings the rest. A start
  // this browser cannot decode, or makes too little of, waits for all of it.
  private async loadPart(song: AudioClock, feed: SongFeed, stale: () => boolean): Promise<number> {
    if (feed.state !== 'done') {
      const bytes = feed.got;
      try {
        await song.load(feed.blob(), false);
        if (song.duration >= PART_MIN_S) return bytes;
      } catch {
        // all of it may decode
      }
      const mb = (n: number): string => (n / 1e6).toFixed(1);
      const waiting = (): boolean => feed.state === 'loading' && !stale();
      if (waiting()) {
        await new Promise<void>((resolve) => {
          const off = feed.subscribe(() => {
            if (waiting()) {
              this.update({ message: `Getting the song… ${mb(feed.got)} of ${mb(feed.total)} MB` });
              return;
            }
            off();
            resolve();
          });
        });
      }
      if (stale()) return 0;
      if (feed.state === 'failed') throw new Error(feed.error);
    }
    await song.load(feed.blob());
    return feed.total;
  }

  // Asks at once for everything of the site's own the first frame needs (the
  // Label fonts, the small meshes), so they come side by side and not one
  // after another as the load gets to each; and says which meshes come after
  // it. Null when the show draws none (its own mesh files need nothing of the
  // site's), or the module cannot be fetched: the reads that follow try again
  // and say so.
  private async fetchEarly(s: Show, files: ShowPictures): Promise<MeshPlan | null> {
    const fonts = [...labelSizes(s), ...(controllerLabelWanted(s.layout) ? [CONTROLLER_LABEL_FONT] : [])];
    const enclosure = controllerMeshWanted(s.layout);
    const builtins = await builtinsAmong(s.dmxMeshes, (p) => files.file(p));
    if (fonts.length === 0 && builtins.size === 0 && !enclosure) return null;
    try {
      const parts = await siteParts();
      parts.prefetchLabelFonts(fonts);
      if (enclosure) parts.prefetchBuiltins([CONTROLLER_MESH]);
      const kept = new Map([...(this.keptMeshes ?? []), ...(this.late?.kept ?? [])]);
      return { parts, plan: parts.planDmxMeshes(meshUsers(s).map((m) => m.files), builtins, kept) };
    } catch {
      return null;
    }
  }

  private async embedded(f: FseqFile, code: 'XR' | 'XN', notes: string[]): Promise<string | undefined> {
    const e = await embeddedText(f, code, decompressEmbedded);
    if (e.kind === 'text') return e.text;
    if (code === 'XR') {
      if (e.kind === 'compressed') notes.push('The layout embedded in this .fseq could not be decompressed: pick xlights_rgbeffects.xml.');
      else notes.push('This .fseq carries no layout: pick xlights_rgbeffects.xml.');
    }
    return undefined;
  }

  // The sequence's timing tracks, from the .xsq given or the copy embedded in
  // the .fseq ('XS'). A sequence without one, or one that does not parse, has
  // no tracks; the second is noted.
  private async timingTracks(f: FseqFile, xsq: Blob | undefined, notes: string[]): Promise<TimingTrack[]> {
    let text: string | undefined;
    try {
      if (xsq) text = await xsq.text();
      else {
        const e = await embeddedText(f, 'XS', decompressEmbedded);
        if (e.kind === 'text') text = e.text;
      }
      return text === undefined ? [] : parseTimingTracks(parseXml(text));
    } catch (err) {
      notes.push(`The sequence's timing tracks could not be read (${errorText(err)}); the timeline shows no sections.`);
      return [];
    }
  }

  // The Mesh view objects of the layout, with their .obj files and the
  // materials and textures those name.
  // port of src-core/XmlSerializer/XmlDeserializingObjectFactory.cpp:58 DeserializeBaseObjectAttributes (Active)
  // and src-core/XmlSerializer/XmlDeserializingObjectFactory.cpp:147 (Mesh: ObjFile, MeshOnly, Brightness)
  private async meshBatches(s: Show, resolve: FileResolver | undefined, files: ShowPictures, notes: string[], sourced: boolean): Promise<NamedMesh[]> {
    const out: NamedMesh[] = [];
    for (const vo of s.layout.viewObjects) {
      if (vo.displayAs !== 'Mesh') continue;
      if (pugiInt(vo.element, 'Active', 1) === 0) continue;
      // port of src-ui-wx/layout/ModelPreview.cpp:1280 ShouldDrawViewObject (3D-only objects skipped in 2D)
      if (!s.layout.is3d) {
        notes.push(`Mesh "${vo.name}" is not drawn: xLights draws meshes only in a 3D layout.`);
        continue;
      }
      const objPath = pugiStr(vo.element, 'ObjFile', '');
      const file = await resolveFirst(resolve, objPath);
      if (!file) {
        if (!sourced) notes.push(`Mesh "${vo.name}" needs ${baseName(objPath) || 'its .obj file'}; it is not drawn.`);
        continue;
      }
      const obj = parseObj(await file.text());
      for (const w of obj.warnings) notes.push(`Mesh "${vo.name}": ${w}`);
      let materials: ObjMaterials | undefined;
      if (resolve && obj.mtllibs.length > 0) {
        materials = await loadObjMaterials(obj, objPath, (p) => files.file(p), (b) => files.bitmap(b));
        for (const w of materials.warnings) notes.push(`Mesh "${vo.name}": ${w}`);
      }
      const model = boxedWorldMatrix(vo.element, s.layout.is3d);
      const brightness = pugiFloat(vo.element, 'Brightness', 100);
      const meshOnly = pugiStr(vo.element, 'MeshOnly', '0') === '1';
      out.push({ name: vo.name, batch: meshBatch(obj, model, brightness, meshOnly, materials) });
    }
    return out;
  }

  // The Custom models' background images that can be found and decoded,
  // read as stored as an Image model's picture is (src/web/picture.ts
  // decodeAsStored). An image that is not there draws nothing, as in xLights,
  // and Status says so.
  // port of src-core/models/CustomModel.cpp:148 CustomModel::DisplayModelOnWindow (FileExists, LoadFromFile)
  private async backgroundImages(s: Show, files: ShowPictures, notes: string[]): Promise<BackgroundQuad[]> {
    const out: BackgroundQuad[] = [];
    for (const b of s.backgrounds) {
      try {
        const file = await files.file(b.file);
        if (!file) {
          notes.push(`Custom model "${b.name}" has the background image ${baseName(b.file) || b.file}, which is not in the show folder; it is not drawn.`);
          continue;
        }
        out.push({
          model: b.model,
          centre: b.centre,
          rank: b.rank,
          vertices: b.vertices,
          brightness: b.brightness,
          alpha: b.alpha,
          image: await files.bitmap(file),
        });
      } catch (err) {
        notes.push(`Custom model "${b.name}": its background image ${baseName(b.file)} could not be read (${errorText(err)}); it is not drawn.`);
      }
    }
    return out;
  }

  // The DMX servos' pictures, by file as the layout names it, looked up like
  // a mesh's .obj and decoded as stored, as xLights' xlImage reads them
  // (src/web/picture.ts decodeAsStored). One not found or not readable is left out as xLights
  // leaves out a missing picture (DmxImage::Draw): with the other picture of
  // its servo there, nothing is drawn for it; with neither, a red cross.
  private async dmxImages(s: Show, files: ShowPictures, notes: string[]): Promise<Map<string, MeshTexture>> {
    const out = new Map<string, MeshTexture>();
    if (s.dmxImages.length === 0) return out;
    const users = new Map<string, string[]>();
    for (const m of s.layout.models) {
      if (m.built.dmx === undefined) continue;
      for (const file of dmxImageFiles(m.built.dmx)) users.set(file, [...(users.get(file) ?? []), m.name]);
    }
    for (const file of s.dmxImages) {
      const who = (users.get(file) ?? []).map((n) => `"${n}"`).join(', ');
      try {
        const blob = await files.file(file);
        if (!blob) {
          notes.push(`DMX servo ${who} needs ${baseName(file) || 'its picture'}; it is not drawn (a red cross where a servo has neither picture).`);
          continue;
        }
        out.set(file, await files.bitmap(blob));
      } catch (err) {
        notes.push(`DMX servo ${who}: ${baseName(file)} could not be read (${errorText(err)}); it is not drawn (a red cross where a servo has neither picture).`);
      }
    }
    return out;
  }

  // The DMX models' meshes (a Moving Head Adv's, a Servo 3D's, a Skull's),
  // by file as the layout names it, found as xLights' FixFile finds them
  // (src-core/utils/FileUtils.cpp:308 FixFileImpl): a path with
  // "/meshobjects/" in it is that file of xLights' resources, which the
  // viewer ships for the moving heads' and the Skull's own meshes (src/web/builtin-meshes.ts);
  // any other is looked up in the show folder, and an .obj found nowhere
  // there is the built-in of that name, if there is one (findDmxMesh,
  // src/core/dmx/mesh-files.ts meshPlaces). The .mtl files an
  // .obj names are looked up beside it in the same place. A mesh not found
  // draws nothing, as in xLights (Mesh::Draw before the file has loaded), or
  // the red cross a Servo 3D draws in its place when the mesh paired with it
  // is not found either, and Status says so; a head
  // whose size mesh is not found has no beam. The files planned to come late
  // are not read here (planLate).
  private async dmxMeshFiles(s: Show, files: ShowPictures, notes: string[], planned: MeshPlan | null): Promise<DmxMeshFiles> {
    const kept = planned?.plan.kept ?? new Map<string, KeptMesh>();
    const out: DmxMeshFiles = { batches: new Map(), bounds: new Map(), kept, late: null };
    if (s.dmxMeshes.length === 0) return out;
    const models = meshUsers(s);
    const users = new Map<string, string[]>();
    for (const m of models) for (const file of m.files) users.set(file, [...(users.get(file) ?? []), m.name]);
    if (planned && planned.plan.late.size > 0) {
      const { parts, plan } = planned;
      const names = plan.late;
      out.bounds = parts.lateBounds(names);
      const lacks = (list: string[]): Set<string> => new Set([...names].filter(([, of]) => of.some((n) => list.includes(n))).map(([rel]) => rel));
      out.late = {
        names,
        waiting: models.map((m) => ({ model: m.model, missing: lacks(m.files) })).filter((w) => w.missing.size > 0),
        bring: (o) => parts.lateMeshes(names, o),
      };
    }
    const now = planned?.plan.now ?? s.dmxMeshes;
    const site = async (): Promise<SiteMeshes> => (planned?.parts ?? (await siteParts())).siteMeshes(kept);
    const results = await readDmxMeshes(now, (p) => files.file(p), site, (b) => files.bitmap(b));
    now.forEach((file, i) => {
      const who = (users.get(file) ?? []).map((n) => `"${n}"`).join(', ');
      const res = results[i];
      if ('err' in res) {
        notes.push(`DMX model ${who}: ${baseName(file)} could not be read (${errorText(res.err)}); that mesh is not drawn.`);
        return;
      }
      if (res.read === null) {
        notes.push(`DMX model ${who} needs ${baseName(file) || 'its mesh'}; that mesh is not drawn.`);
        return;
      }
      for (const w of res.read.warnings) notes.push(`DMX model ${who}, ${baseName(file)}: ${w}`);
      out.batches.set(file, res.read.batch);
      out.bounds.set(file, res.read.bounds);
    });
    return out;
  }

  private start(
    label: string,
    f: FseqFile,
    s: Show,
    scene: ViewScene,
    pictures: SurfaceItem[],
    backgrounds: BackgroundQuad[],
    dmxImages: Map<string, MeshTexture>,
    dmxMeshes: DmxMeshFiles,
    tracks: TimingTrack[],
    clock: Clock,
    song: AudioClock | null,
    notes: string[],
    resumeAt: ResumePoint | null,
    keep: boolean,
    files: ShowPictures,
    // What brings the rest of a song that is not all here, and the bytes of it
    // the clock has.
    part: { feed: SongFeed; bytes: number } | null,
  ): void {
    // A recording started while this load ran ends with the show it shows.
    this.endRecording('load');
    // The same sequence still on screen: its place as it is now, as the new one
    // takes over, not as the load found it (a playing show moved on meanwhile,
    // and the view can be changed while an error is up or the load runs). A
    // failed read paused the clock; whether it was playing is in its point.
    let point = resumeAt;
    const same = keep && this.clock !== null && this.shownKey === this.loadingKey;
    // A layout switched between 2D and 3D since (a reload after LayoutMode3D
    // changed) has other cameras: the view starts afresh on its first.
    const sameMode = this.loadedShow === null || this.loadedShow.layout.is3d === s.layout.is3d;
    // The prop selected stays selected, if the layout still has it.
    const selected = same ? this.snapshot.selectedModel : undefined;
    if (same && this.clock) {
      const cameraName = this.cameraList[this.cameraIndex].name;
      const moved = this.snapshot.cameraMoved ? this.controller.current() : undefined;
      point = point
        ? withCamera({ ...point, time: Math.max(0, this.clock.time) }, cameraName, moved)
        : takeResumePoint(this.loadingKey, this.clock.time, this.clock.playing, cameraName, moved);
    }
    this.unloadClock();
    this.dropLate();
    this.takeFeed(part?.feed ?? null, part?.bytes);
    this.framesHeld = false;
    this.heldError = null;
    this.shownLabel = label;
    this.shownKey = this.loadingKey;
    this.fseq = f;
    this.loadedShow = s;
    // The speed carries over from the sequence before.
    clock.setRate(this.snapshot.speed);
    this.clock = clock;
    this.songClock = song;
    this.tracks = tracks;
    const cache = new FrameCache(f);
    this.frames = cache;
    cache.onArrive = (n): void => {
      if (this.frames === cache && n === this.liveWant) this.dirty = true;
    };
    cache.onError = (err): void => {
      if (this.frames !== cache) return; // a later load replaced this sequence
      if (this.clock) {
        this.resumePoint = takeResumePoint(this.shownKey,this.clock.time, this.clock.playing, this.cameraList[this.cameraIndex].name, this.snapshot.cameraMoved ? this.controller.current() : undefined);
        this.clock.pause();
      }
      const message = `Reading the sequence failed: ${err.message}`;
      const gate = this.holdReadError;
      if (!gate) {
        this.update({ status: 'error', message });
        return;
      }
      // The file may be being written: the last frame stays, quietly, until
      // the page says whether a reload is coming.
      this.heldError = { cache, message };
      this.update({});
      gate(err).then(
        (held) => {
          if (!held) this.releaseHeldError();
        },
        () => this.releaseHeldError(),
      );
    };
    this.colours = new Uint8Array(Math.max(1, s.nodeCount) * 4);
    this.dmxMeshBounds = dmxMeshes.bounds;
    const meshReach = s.dmxMeshReach(this.dmxMeshLookup);
    const infos = modelInfo(s, meshReach);
    const box = modelsBox(infos);
    this.rendererImpl.setPixels(s.pixels, lightsBox(s));
    this.rendererImpl.setSurfaces(pictures);
    this.rendererImpl.setMeshes(scene.meshes, scene.steps, scene.houseMeshes);
    for (const w of this.rendererImpl.meshWarnings) notes.push(`Mesh: ${w}`);
    for (const w of this.rendererImpl.viewObjectWarnings) notes.push(`Picture: ${w}`);
    this.rendererImpl.setBackgrounds(backgrounds);
    for (const w of this.rendererImpl.backgroundWarnings) notes.push(`Custom model background: ${w}`);
    this.rendererImpl.setColours(this.colours);
    this.rendererImpl.setDmxImages(dmxImages);
    for (const w of this.rendererImpl.dmxImageWarnings) notes.push(`DMX servo picture ${w}; a red cross where a servo has neither picture.`);
    this.rendererImpl.setDmxMeshes(dmxMeshes.batches, meshReach);
    for (const w of this.rendererImpl.dmxMeshWarnings) notes.push(`DMX model mesh ${w}`);
    this.keptMeshes = dmxMeshes.kept;
    this.planLate(dmxMeshes.late, files);
    this.dmxGeometry.reset();
    this.rendererImpl.setDmx(this.dmxGeometry);
    // The renderer holds none of the last show's pictures any more.
    this.pictures?.close();
    this.pictures = files;
    this.lookNotesRead = false;

    this.modelInfos = infos;
    this.selectedInfo = selected === undefined ? undefined : this.modelInfos.find((x) => x.name === selected);
    this.outlineDirty = true;
    // The renderer has the lights and meshes by now, so its ground is this
    // show's; a 2D layout has none.
    this.rendererImpl.setFlat(!s.layout.is3d);
    const ground = this.rendererImpl.groundPlane();
    const surfaces = new SurfaceHits([...scene.meshes, ...scene.surfaces], ground ? { y: ground.y, cx: ground.cx, cz: ground.cz, reach: ground.radius * GROUND_FOG_END } : null);
    // A Moving Head Adv or Servo 3D is clicked by its size mesh's box once
    // that has loaded, as xLights selects it; every other DMX model by its fixed box.
    const hitBoxes = s.dmxHitBoxes(this.dmxMeshLookup);
    const squares = surfaceBoxes(s);
    this.picker = new Picker({ ...s.pixels, modelBox: s.models.map((m, mi) => hitBoxes[mi] ?? m.box) }, surfaces, squares);
    this.motionRest = followerRest(s, this.modelInfos, (mi) => hitBoxes[mi] ?? s.models[mi].box ?? (s.models[mi].lightCount === 0 ? squares[mi] : undefined));
    this.motionPicked = -1;
    this.autoAims = new Map();
    // The same triangles for both when the house is all there is.
    const others = scene.meshes.length - scene.houseMeshes + scene.surfaces.length;
    this.house = others === 0 ? surfaces : new SurfaceHits(scene.meshes.slice(0, scene.houseMeshes), null);
    this.endAim();
    this.applyPropSettings();
    this.glideMin = glideMinDistance(ground ? ground.radius : 0);
    this.flatBox = null;
    this.resize();
    const flat = !s.layout.is3d;
    const cams = startCameras(s.layout.cameras, this.modelInfos, this.flatViewport(), s.layout.is3d);
    this.cameraList = cams.list;
    this.cameraIndex = cams.index;
    this.flatBox = flat ? box : null;
    this.controller.flat = flat;
    this.cameraFit = null; // the last show's
    this.controller.set(this.cameraList[this.cameraIndex]);
    // Time of day's sun stands behind-left of this opening camera, for the show.
    this.rendererImpl.setSunHeading(this.cameraList[this.cameraIndex].angleY);
    this.liveTime = 0;
    this.liveFrame = -1;
    this.liveWant = 0;
    this.resize();

    // Try again after a failed read: back to where it stopped.
    let cameraMoved = false;
    if (point) {
      this.resumePoint = null;
      clock.seek(resumeTime(point, clock.duration));
      this.liveTime = clock.time;
      const named = sameMode ? this.cameraList.findIndex((c) => c.name === point.cameraName) : -1;
      if (named >= 0) {
        this.cameraIndex = named;
        this.controller.set(this.cameraList[named]);
      }
      if (sameMode && point.movedCamera) {
        this.controller.set(point.movedCamera);
        cameraMoved = true;
      }
      if (resumePlaying(point, clock.duration)) clock.play();
      this.dirty = true;
    }

    const seqSeconds = (f.info.frameCount * f.info.stepMs) / 1000;
    this.meter.loaded();
    this.meterLatch.clear();
    this.update({
      status: 'ready',
      message: undefined,
      screenRate: undefined,
      label,
      duration: clock.duration,
      sequenceDuration: seqSeconds,
      frameCount: f.info.frameCount,
      stepMs: f.info.stepMs,
      cameraName: this.cameraList[this.cameraIndex].name,
      cameraMoved,
      cameras: this.cameraList.map((c) => c.name),
      layout2d: flat,
      selectedModel: this.selectedInfo?.name,
      aiming: undefined,
      skipped: s.layout.skipped.map((m) => ({ name: m.name, reason: `${m.displayAs}: ${m.reason}` })),
      notStored: s.notStored.map((m) => m.name),
      hasAudio: song !== null,
      ...this.arrivingChanges(this.arrivingNow()),
      report: report(f, s, scene, notes),
    });
    this.playbackChanged(true);
    this.late?.start();
    this.growSong(); // more of it may have come while the rest loaded
  }

  // ---------------------------------------------------------------- what comes after

  // The meshes the show opens without, planned here and asked for once it is
  // on screen. A model waiting for any of its own shows none of its meshes
  // until all are here. Everything placed by a mesh's size (the camera, the
  // ground, the boxes clicks land in) is already final: the sizes ship in the
  // script.
  private planLate(plan: LatePlan | null, files: ShowPictures): void {
    this.lateNames = plan?.names ?? new Map();
    this.lateModels = plan?.waiting ?? [];
    this.rendererImpl.setDmxHidden(new Set(this.lateModels.map((m) => m.model)));
    this.late = plan?.bring({ decode: (b) => files.bitmap(b), held: savesData(), after: this.afterSong(), changed: () => this.syncArriving() }) ?? null;
  }

  // The song of the show coming on screen, still being downloaded, or null.
  // The one before it is stopped, unless it is the same show opened again.
  // bytes: how many of it the clock has.
  private takeFeed(feed: SongFeed | null, bytes = 0): void {
    this.feedOff?.();
    this.feedOff = null;
    if (this.feed !== feed) this.feed?.cancel();
    this.feed = feed;
    this.grownFrom = bytes;
    this.growing = false;
    this.songError = '';
    this.silent = false;
    if (!feed) return;
    this.feedOff = feed.subscribe(() => {
      this.growSong();
      this.syncArriving();
    });
  }

  // Resolves when the song is not being downloaded (it is here, or it failed),
  // which the meshes wait for: it is needed sooner. Undefined with none to wait for.
  private afterSong(): Promise<void> | undefined {
    const feed = this.feed;
    if (feed?.state !== 'loading') return undefined;
    return new Promise((resolve) => {
      const off = feed.subscribe(() => {
        if (feed.state === 'loading') return;
        off();
        resolve();
      });
    });
  }

  // Gives the clock more of the song than it has, once enough more has come:
  // each decode is of the whole start again, so half as much again each time,
  // or what there is when the clock is about to run out (asked every frame, as
  // a connection that stalls tells nobody) or no more is coming. The song's end
  // is the last time.
  private growSong(): void {
    const { feed, clock } = this;
    const song = this.songClock;
    if (!feed || !song || !clock || song.whole || this.growing || this.songError !== '') return;
    const bytes = feed.got;
    const whole = feed.state === 'done';
    if (!whole && bytes <= this.grownFrom) return; // tried already
    if (feed.state === 'loading' && bytes < this.grownFrom * GROW_BY) {
      const here = (bytes / feed.total) * feed.seconds;
      const time = clock.time;
      if (song.duration - time > GROW_AHEAD_S || here < song.duration + 1 || here < time + 1) return;
    }
    this.growing = true;
    this.grownFrom = bytes;
    song
      .grow(feed.blob(), whole)
      .catch((err: unknown) => {
        // A part that does not decode is passed over; the next may.
        if (whole && this.songClock === song) this.songError = `it could not be decoded: ${errorText(err)}`;
      })
      .finally(() => {
        if (this.songClock !== song) return; // another show is on screen
        this.growing = false;
        if (clock instanceof TailClock) clock.songGrew();
        if (song.whole) this.takeFeed(null);
        else this.growSong();
        this.syncArriving();
      });
  }

  // The time is past what is here of the song: nothing is heard there yet.
  private songSilent(): boolean {
    const song = this.songClock;
    return this.feed !== null && song !== null && !song.whole && (this.clock?.time ?? 0) >= song.duration;
  }

  // The show it was for is going: nothing more of it is downloaded.
  private dropLate(): void {
    this.late?.cancel();
    this.late = null;
  }

  // One mesh that has arrived goes to the renderer, and the models it was the
  // last for show theirs. So does every model when the rest has failed: it is
  // drawn without, as xLights draws one with a mesh it does not find. One an
  // animation frame, so their uploads never add up to a stutter.
  private landMesh(): void {
    const next = this.late?.take();
    const failed = this.late?.state === 'failed';
    if (next) {
      this.rendererImpl.addDmxMeshes(new Map((this.lateNames.get(next.rel) ?? []).map((name) => [name, next.batch])));
      for (const m of this.lateModels) m.missing.delete(next.rel);
      this.dirty = true;
    } else if (!failed || this.lateModels.length === 0) return;
    const waiting = this.lateModels.filter((m) => !failed && m.missing.size > 0);
    if (waiting.length === this.lateModels.length) return;
    this.lateModels = waiting;
    this.rendererImpl.setDmxHidden(new Set(waiting.map((m) => m.model)));
    this.dirty = true;
  }

  private arrivingNow(): Arriving[] {
    const out: Arriving[] = [];
    const { feed } = this;
    if (feed) {
      const error = this.songError || (feed.state === 'failed' ? feed.error : '');
      out.push({ what: 'song', label: 'the song', got: feed.got, total: feed.total, state: error ? 'failed' : 'loading', ...(error ? { error } : {}), ...(this.silent ? { silent: true } : {}) });
    }
    const m = this.late;
    if (m && m.state !== 'done') out.push({ what: 'meshes', label: m.label, got: m.got, total: m.total, state: m.state, ...(m.state === 'failed' ? { error: m.error } : {}) });
    return out;
  }

  // Told to subscribers only when what the page says of it changes.
  private syncArriving(): void {
    const now = this.arrivingNow();
    if (!sameArriving(now, this.snapshot.arriving)) this.update(this.arrivingChanges(now));
  }

  // What is on its way now, as a change of state. The notice that Record waits
  // for something (startRecording) goes when that has come, or failed.
  private arrivingChanges(arriving: Arriving[]): Partial<PlayerState> {
    const { recording } = this.snapshot;
    const was = recordWait(this.snapshot.arriving, false);
    const over = was !== undefined && recording.notice?.text === was && recordWait(arriving, false) !== was;
    return over ? { arriving, recording: { ...recording, notice: undefined } } : { arriving };
  }

  // Downloads again what failed, or for the first time what was held back
  // (state.arriving).
  fetchAgain(what: Arriving['what']): void {
    if (what === 'meshes') {
      this.late?.retry();
      return;
    }
    this.songError = '';
    this.feed?.retry();
  }

  // Resolves once nothing of the show on screen is being downloaded: it is all
  // drawn, or what is missing has failed or is held back.
  settled(): Promise<void> {
    if (settledNow(this.snapshot.arriving)) return Promise.resolve();
    return new Promise((resolve) => {
      const off = this.subscribe((s) => {
        if (!settledNow(s.arriving)) return;
        off();
        resolve();
      });
    });
  }

  private playbackChanged(loaded = false): void {
    this.meter.reset();
    this.wasPlaying = this.clock?.playing ?? false;
    if (this.onPlaybackChange) this.onPlaybackChange(loaded);
  }

  // The clock as it is now, between notifications.
  // motion: how the time moves now (audio.ts Clock.motion).
  playback(): { time: number; playing: boolean; speed: number; motion: Motion } {
    const c = this.clock;
    if (!c) return { time: this.snapshot.time, playing: false, speed: this.snapshot.speed, motion: { rate: 0, stillMs: 0 } };
    const time = c.time;
    const playing = c.playing;
    const motion = !playing ? { rate: 0, stillMs: 0 } : c.motion ? c.motion() : { rate: c.rate, stillMs: 0 };
    return { time, playing, speed: c.rate, motion };
  }

  private unloadClock(): void {
    if (this.clock) this.clock.pause();
    if (this.songClock) this.songClock.dispose();
    this.clock = null;
    this.songClock = null;
  }

  // ---------------------------------------------------------------- transport

  // The first play must come from a user gesture (the browser's autoplay rule).
  play(): void {
    if (!this.clock) return;
    this.clock.play();
    this.syncRecording();
    this.update({});
    this.playbackChanged();
  }

  pause(): void {
    if (!this.clock) return;
    this.clock.pause();
    this.liveTime = this.clock.time;
    this.syncRecording();
    this.update({});
    this.playbackChanged();
  }

  toggle(): void {
    if (!this.clock) return;
    if (this.clock.playing) this.pause();
    else this.play();
  }

  seek(seconds: number): void {
    if (!this.clock) return;
    this.clock.seek(seconds);
    this.seekedAt = performance.now();
    this.liveTime = this.clock.time;
    this.notifyNow = true;
    this.playbackChanged();
  }

  // One sequence frame forward (1) or back (-1), with the song's sound for the
  // frame landed on (frame-step.ts). Pauses first if playing; stops at the
  // first and last frame; does nothing while recording.
  stepFrame(direction: StepDirection): void {
    const clock = this.clock;
    const fseq = this.fseq;
    if (!clock || !fseq || this.rec) return;
    const wasPlaying = clock.playing;
    const target = stepClock(clock, this.songClock, fseq.info.stepMs, fseq.info.frameCount, direction);
    if (!wasPlaying && target === undefined) return;
    this.liveTime = clock.time;
    this.update({});
    this.playbackChanged();
  }

  // The clock's time now, between notifications (section and 5 s seeks start
  // from it): state.time is up to TIME_NOTIFY_MS of playing old.
  timeNow(): number {
    return this.clock ? this.clock.time : this.snapshot.time;
  }

  // The wheel device the camera last detected, for the shortcut sheet.
  wheelDevice(): WheelDevice | null {
    return this.controller.lastWheelDevice;
  }

  // Plays lights and song at `rate` song seconds per real second, clamped to
  // the speeds offered (speed.ts); the song keeps its pitch. Holds for every
  // sequence loaded after, for the life of the player. Works with nothing
  // loaded, playing or paused, and while recording (the recording shows the
  // speed played).
  setSpeed(rate: number): void {
    const speed = cleanSpeed(rate);
    if (speed === this.snapshot.speed) return;
    if (this.clock) {
      this.clock.setRate(speed);
      this.liveTime = this.clock.time;
    }
    this.update({ speed });
    this.playbackChanged();
  }

  // The song's volume at the speakers (volume.ts), for the song and frame
  // steps at every speed; a recording keeps the song at full level and the
  // clock is not touched. A value that cannot be used keeps the current one.
  // Holds for the life of the player, across loads.
  setVolume(changes: Partial<VolumeSettings>): void {
    const volume = cleanVolume(changes, this.snapshot.volume);
    if (sameVolume(volume, this.snapshot.volume)) return;
    setSongVolume(volumeGain(volume));
    this.update({ volume });
  }

  // ---------------------------------------------------------------- recording

  // Records what the canvas shows, with the song, to a downloaded file. Starts
  // playback from the current position if paused. Must run from a user gesture
  // (the song's first play and the AudioContext need one). Does nothing with no
  // show, while a load runs, when already recording or when this browser
  // cannot record (state.recording.unavailable says why). While a part of the
  // show is still being downloaded it only says so, in a notice: the video
  // would lack it.
  startRecording(): void {
    const clock = this.clock;
    const r = this.snapshot.recording;
    if (!clock || this.rec || r.unavailable !== undefined || this.snapshot.status === 'loading') return;
    const wait = recordWait(this.snapshot.arriving, false);
    if (wait !== undefined) {
      this.update({ recording: { ...idleRecording(undefined), notice: { text: wait } } });
      return;
    }
    let tap: SongTap | null = null;
    let rec: CanvasRecording;
    try {
      if (this.songClock) tap = openSongTap();
      rec = CanvasRecording.start({
        source: this.canvas,
        label: this.shownLabel,
        audio: tap,
        onEnd: () => this.recordingEnded(rec),
        onSaved: (reason, fileName, detail) => this.recordingSaved(reason, fileName, detail),
      });
    } catch (err) {
      // CanvasRecording.start closes the tap it was given; a tap that failed
      // to open is null.
      this.update({ recording: { ...idleRecording(r.unavailable), notice: { text: `Could not start recording: ${errorText(err)}` } } });
      return;
    }
    this.rec = rec;
    this.dirty = true; // the first frame, also when paused until now
    if (!clock.playing) clock.play();
    this.update({ recording: { unavailable: undefined, active: true, paused: false, elapsed: 0, mimeType: rec.mimeType } });
  }

  // Ends the recording; the file downloads when the browser has written it.
  stopRecording(): void {
    this.endRecording('user');
  }

  private endRecording(reason: StopReason): void {
    if (this.rec) this.rec.stop(reason);
  }

  // From CanvasRecording, once per recording, whatever ended it: Record is
  // available again at once.
  private recordingEnded(rec: CanvasRecording): void {
    if (this.rec !== rec) return;
    this.rec = null;
    this.update({ recording: idleRecording(this.snapshot.recording.unavailable) });
  }

  // From CanvasRecording, after recordingEnded, once the browser has handed
  // over the file. Only the notice changes: another recording may be running
  // by now. update() does nothing once the player is disposed.
  private recordingSaved(reason: StopReason, fileName: string | undefined, detail?: string): void {
    const text = stopNotice(reason, fileName, detail);
    if (text === undefined) return;
    const rec = this.rec;
    const r = this.snapshot.recording;
    this.update({ recording: { ...r, ...(rec ? { elapsed: rec.elapsed(), paused: rec.paused } : {}), notice: { text } } });
  }

  // Keeps the recording with playback: paused while playback is, resumed with
  // it, ended at the end of the sequence. Runs every animation frame (which
  // also catches the clock pausing itself on a read error) and from play/pause.
  private syncRecording(): void {
    const rec = this.rec;
    const clock = this.clock;
    if (!rec || !clock) return;
    if (clock.playing) {
      if (!rec.paused) return;
      rec.setPaused(false);
      this.dirty = true; // a fresh frame for the resumed recording
      this.notifyNow = true;
    } else if (clock.time >= clock.duration) {
      rec.stop('end');
    } else if (!rec.paused) {
      rec.setPaused(true);
      this.notifyNow = true;
    }
  }

  // ---------------------------------------------------------------- view

  setCamera(name: string): void {
    const i = this.cameraList.findIndex((c) => c.name === name);
    if (i < 0) return;
    this.cameraIndex = i;
    this.controller.set(this.cameraList[i]);
    this.update({ cameraName: this.cameraList[i].name, cameraMoved: false });
  }

  // Fits the show's saved cameras to the canvas, now and each time the canvas
  // rests at a new shape (REFIT_WAIT_MS), until another show loads: fit(width /
  // height) gives, by camera name, the fields that change, null to leave them
  // all. The view goes with its camera while it is on it; moved off it, it
  // stays, and Back to camera and choosing that camera again land on the new
  // fit. The demo show's (app.tsx), so a phone turned or a window narrowed
  // after it opened still shows the whole yard, or all of the singer.
  fitCameras(fit: CameraFit): void {
    this.cameraFit = fit;
    this.refitCameras();
  }

  private refitCameras(): void {
    const fields = this.cameraFit?.(Math.max(1, this.canvas.width) / Math.max(1, this.canvas.height));
    if (!fields) return;
    let changed = false;
    let follow: LayoutCamera | undefined;
    this.cameraList = this.cameraList.map((old, i) => {
      const cam = { ...old, ...fields.get(old.name) };
      if (sameCamera(old, cam)) return old;
      changed = true;
      if (i === this.cameraIndex && !this.flight.active && sameCamera(this.controller.current(), old)) follow = cam;
      return cam;
    });
    if (follow) this.controller.set(follow);
    else if (changed) this.cameraChanged();
  }

  // Flies back to the camera last chosen, undoing mouse moves and fly-tos. It
  // lands on that camera field for field.
  // Back to the chosen camera, which also drops the pick: double-click on
  // empty space, Esc and both Back to camera buttons come here, and each
  // means "done with that model", so its outline and bar go too.
  resetView(): void {
    this.select(undefined);
    this.flight.resetTo(this.cameraList[this.cameraIndex]);
  }

  setLook(look: Look): void {
    if (look === this.snapshot.look) return;
    const r = this.rendererImpl as Renderer & Partial<LookRenderer>;
    if (typeof r.setLook === 'function') r.setLook(look);
    this.lookNotesRead = false;
    this.dirty = true;
    // Floods are drawn only in the cinematic look, so aiming ends with it.
    if (look !== 'cinematic') this.endAim();
    this.update({ look, aiming: this.aimingState() });
  }

  // Changes the cinematic look's settings; each value is clamped to its slider's
  // range. Redraws at once, also while paused.
  setScene(changes: Partial<SceneSettings>): void {
    const scene = cleanScene(changes, this.snapshot.scene);
    if (sameScene(scene, this.snapshot.scene)) return;
    this.rendererImpl.setCinematicOptions(scene);
    this.dirty = true;
    this.update({ scene });
  }

  // Changes the camera's gesture speeds (controls.ts); a value outside its
  // range keeps the current one. The next gesture event uses them.
  setControls(changes: Partial<ControlSettings>): void {
    const controls = applyControls(this.controller, this.snapshot.controls, changes);
    if (controls) this.update({ controls });
  }

  models(): ModelInfo[] {
    return this.modelInfos.slice();
  }

  // Where each prop's settings (prop-settings.ts) come from: settings(xlId)
  // gives a prop's settings, {} for the defaults. Call it again after any
  // change; the next show loaded reads them too. Redraws at once, also while
  // paused.
  setPropSettings(settings: (xlId: string) => PropSettings): void {
    this.propSettings = settings;
    this.applyPropSettings();
  }

  // The flood lamps of the loaded show, from its props' settings.
  private applyPropSettings(): void {
    const s = this.loadedShow;
    if (!s) return;
    // A DMX model draws its own shape, never bulbs or lamps.
    const dmx = new Set(s.dmxModels);
    const models = dmx.size === 0 ? s.models : s.models.filter((m) => !dmx.has(m.name));
    const { lamps, leftOver } = floodLamps(models, s.pixels, this.propSettings, this.house, this.autoAims);
    this.floodsPastMax = leftOver;
    const was = this.rendererImpl.floodNote();
    this.rendererImpl.setFloods(lamps, leftOver);
    // A note about lamps left over goes when they do; the next frame adds the new one.
    const r = this.snapshot.report;
    if (was !== null && was !== this.rendererImpl.floodNote() && r?.notes.includes(was)) {
      this.update({ report: { ...r, notes: r.notes.filter((n) => n !== was) } });
    }
    this.lookNotesRead = false;
    this.dirty = true;
    // Aiming ends when the prop has no lamp left to aim (set back to Bulb,
    // its settings gone with another folder's); its guide follows the aims.
    const a = this.aimSession;
    if (a) {
      if (a.index >= this.aimLamps().length) this.endAim();
      this.outlineDirty = true;
      const aiming = this.aimingState();
      if (!sameAiming(aiming, this.snapshot.aiming)) this.update({ aiming });
    }
  }

  // ---------------------------------------------------------------- aiming floods

  // Starts aiming a flood prop by hand. Each click on the house or the ground
  // (a drag still moves the camera) aims its next lamp there, from the first,
  // and goes to onAim; a click on the sky aims nothing. Clicks while aiming
  // never make a double-click, so they neither glide nor fly. It ends after
  // the last lamp, on stopAim(), on a load, in the xLights look, and when the
  // prop has no lamps left. Only in the cinematic look, for a prop whose
  // lamps light the house (render/floods.ts MAX_FLOODS); false when it cannot
  // start. Starting again starts over from the first lamp.
  startAim(name: string): boolean {
    const m = this.loadedShow?.models.find((x) => x.name === name);
    if (!m || m.xlId === '' || !this.onAim || this.snapshot.look !== 'cinematic') return false;
    if (lampsOf(this.rendererImpl.floods(), m).length === 0) return false;
    this.aimSession = { xlId: m.xlId, name: m.name, index: 0, missed: false };
    this.canvas.style.cursor = 'crosshair';
    this.outlineDirty = true;
    this.update({ aiming: this.aimingState() });
    return true;
  }

  // How many of the prop's lights are flood lamps lighting the house now, and
  // whether any flood light in the show was left a bulb past the most that do.
  floodLampCount(name: string): FloodCount {
    const m = this.loadedShow?.models.find((x) => x.name === name);
    return { lit: m ? lampsOf(this.rendererImpl.floods(), m).length : 0, full: this.floodsPastMax > 0 };
  }

  stopAim(): void {
    if (!this.aimSession) return;
    this.endAim();
    this.update({ aiming: undefined });
  }

  private endAim(): void {
    if (!this.aimSession) return;
    this.aimSession = null;
    this.canvas.style.cursor = '';
    this.outlineDirty = true;
  }

  // The lamps drawn for the prop being aimed, in node order; [] when none.
  private aimLamps(): FloodLamp[] {
    const a = this.aimSession;
    const m = a ? this.loadedShow?.models.find((x) => x.xlId === a.xlId) : undefined;
    return m ? lampsOf(this.rendererImpl.floods(), m) : [];
  }

  private aimingState(): AimingState | undefined {
    const a = this.aimSession;
    return a ? { model: a.name, light: a.index + 1, count: this.aimLamps().length, missed: a.missed } : undefined;
  }

  // A click while aiming (OrbitController.onClick): aims the next lamp at the
  // house or ground under it. True takes the click.
  private aimClick(clientX: number, clientY: number): boolean {
    const a = this.aimSession;
    const m = a ? this.loadedShow?.models.find((x) => x.xlId === a.xlId) : undefined;
    if (!a) return false;
    const lamps = m ? lampsOf(this.rendererImpl.floods(), m) : [];
    const spot = this.spotAt(clientX, clientY);
    const aim = m && spot ? aimListWith(lamps, m.firstNode, this.propSettings(a.xlId).aim, a.index, spot) : null;
    if (!m || !aim || !this.onAim) {
      a.missed = true;
      this.update({ aiming: this.aimingState() });
      return true;
    }
    a.index++;
    a.missed = false;
    if (a.index >= lamps.length) this.endAim();
    // Comes back through setPropSettings, which moves the wash; an aim the
    // same as before changes no setting, and the guide still moves on.
    this.onAim(a.xlId, a.name, aim);
    this.outlineDirty = true;
    this.update({ aiming: this.aimingState() });
    return true;
  }

  // Puts the models that follow a moving part where the frame just shown
  // draws them, for everything that finds a model by where it is: the
  // Picker (hover, click, a drag's grab point) and modelInfos (the
  // selection outline, fly-to). Only the followers that moved since the last
  // call; xLights' depth sort and model order keep the saved places.
  private followMotion(s: Show): void {
    const mo = s.motion;
    if (!mo || mo.version === this.motionPicked) return;
    const since = this.motionPicked;
    this.motionPicked = mo.version;
    const moved = moveFollowers(s, this.motionRest, this.modelInfos, this.picker, since);
    if (this.selectedInfo !== undefined && moved.includes(this.selectedInfo)) this.outlineDirty = true;
  }

  // Selects a model by name, or clears the selection (undefined, or a name no
  // model has). The selected model is outlined on the overlay, if there is one.
  select(name?: string): void {
    const info = name === undefined ? undefined : this.modelInfos.find((x) => x.name === name);
    const m = info?.name;
    if (m === this.snapshot.selectedModel) return;
    this.selectedInfo = info;
    this.outlineDirty = true;
    this.update({ selectedModel: m });
  }

  // The model drawn at a point of the canvas (client coordinates), or undefined
  // (Picker.pickFront: a prop's padded box behind the house, or around the
  // eye, does not count). The Picker works in drawing-buffer pixels, the units
  // of canvas.width and this.proj; its index is the index into show.models
  // (and modelInfos).
  pick(clientX: number, clientY: number): string | undefined {
    const s = this.loadedShow;
    const pk = this.picker;
    const at = this.bufferPoint(clientX, clientY);
    if (!s || !pk || !at) return undefined;
    const i = pk.pickFront(at.x, at.y, this.view, this.proj, at.vp);
    return i >= 0 ? s.models[i].name : undefined;
  }

  // A client position as drawing-buffer pixels and the viewport the Picker
  // works in, or null while the canvas has no size.
  private bufferPoint(clientX: number, clientY: number): { x: number; y: number; vp: PickViewport } | null {
    const r = this.canvas.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return null;
    const kx = this.canvas.width / r.width;
    const ky = this.canvas.height / r.height;
    return { x: (clientX - r.left) * kx, y: (clientY - r.top) * ky, vp: { width: this.canvas.width, height: this.canvas.height, pixelRatio: kx } };
  }

  // The world position of the light, prop or mesh drawn at a point of the
  // canvas (client coordinates), or null: where a drag pivots and grabs.
  private pointAt(clientX: number, clientY: number): Vec3 | null {
    const pk = this.picker;
    const at = this.bufferPoint(clientX, clientY);
    if (!this.loadedShow || !pk || !at) return null;
    return pk.pickPoint(at.x, at.y, this.view, this.proj, at.vp);
  }

  // The point of the house, a mesh or the ground at a point of the canvas
  // (client coordinates), or null for the sky: where a double-click glides.
  // A 2D layout has neither: there it is the point of the layout's plane
  // within reach of the models (flatSpot), else null.
  private spotAt(clientX: number, clientY: number): Vec3 | null {
    const pk = this.picker;
    const at = this.bufferPoint(clientX, clientY);
    if (!this.loadedShow || !pk || !at) return null;
    const box = this.flatBox;
    if (box) {
      const nx = (at.x / at.vp.width) * 2 - 1;
      const ny = 1 - (at.y / at.vp.height) * 2;
      return flatSpot(this.controller.current(), nx, ny, this.proj[0], this.proj[5], box.min, box.max);
    }
    const hit = pk.spotAt(at.x, at.y, this.view, this.proj, at.vp);
    return hit ? hit.point : null;
  }

  // Glides toward a spot (src/web/flyto.ts glideCamera): centred at half the
  // distance where nothing is in the way, else along the line of sight. On a
  // 2D layout nothing is ever in the way.
  private glideTo(spot: Vec3): void {
    const surfaces = this.flatBox ? undefined : this.picker?.surfaces;
    this.flight.glideTo(spot, this.glideMin, surfaces ? (from, to, eye): boolean => surfaces.clear(from, to, eye) : undefined);
  }

  // Flies the camera to frame a model. A model with no box (no lights and no
  // fixed box) is skipped. A 2D layout keeps looking straight on.
  flyTo(modelName: string): void {
    const m = this.modelInfos.find((x) => x.name === modelName);
    if (!m || !modelHasBox(m)) return;
    this.flight.flyToBox(m.bboxMin, m.bboxMax, { width: this.canvas.width, height: this.canvas.height }, this.flatBox !== null);
  }

  // The loaded sequence's timing tracks (src/core/timing.ts), in the .xsq's
  // display order. The same array until the next successful load.
  timing(): TimingTrack[] {
    return this.tracks;
  }

  // A double-click on a model selects it and flies to it; on the house, a
  // mesh or the ground it drops the pick and glides toward the spot; on the
  // sky it flies back to the chosen camera (src/web/flyto.ts routeDoubleClick).
  private doubleClick(clientX: number, clientY: number): void {
    routeDoubleClick(clientX, clientY, {
      pickModel: (x, y) => this.pick(x, y),
      spotAt: (x, y) => this.spotAt(x, y),
      select: (name) => this.select(name),
      flyTo: (name) => this.flyTo(name),
      glideTo: (spot) => this.glideTo(spot),
      resetView: () => this.resetView(),
    });
  }

  private cameraChanged(): void {
    this.updateView();
    // While a flight is under way the view is off the saved camera; the
    // comparison runs when it lands or for any other change.
    if (this.snapshot.cameraMoved && this.flight.active) return;
    const moved = !sameCamera(this.controller.current(), this.cameraList[this.cameraIndex]);
    if (moved !== this.snapshot.cameraMoved) this.update({ cameraMoved: moved });
  }

  private updateView(): void {
    this.view = viewMatrix(this.controller.current());
    this.dirty = true;
    this.outlineDirty = true;
  }

  private resize(): void {
    this.rendererImpl.resize();
    this.proj = projectionMatrix(this.canvas.width, this.canvas.height);
    this.dirty = true;
    this.outlineDirty = true;
    this.refitFlat();
  }

  // The drawing buffer, and the part of its bottom edge the page's controls
  // cover (setViewInset), in drawing-buffer pixels.
  private flatViewport(): FlatViewport {
    const width = Math.max(1, this.canvas.width);
    const height = Math.max(1, this.canvas.height);
    const r = this.canvas.getBoundingClientRect();
    const k = r.height > 0 ? height / r.height : 1;
    return { width, height, insetBottom: this.insetBottomCss * k };
  }

  // How much of the canvas's bottom edge (CSS pixels) the page's controls
  // cover. A 2D layout's camera is fitted above it, and fitted again when it
  // changes, as on a resize, while the view is still on that camera.
  setViewInset(bottomCss: number): void {
    const v = Number.isFinite(bottomCss) ? Math.max(0, bottomCss) : 0;
    if (v === this.insetBottomCss) return;
    this.insetBottomCss = v;
    this.refitFlat();
  }

  // A 2D layout's camera fitted again to the viewport as it is now, when the
  // view has not moved off it.
  private refitFlat(): void {
    const box = this.flatBox;
    if (!box || this.cameraIndex !== 0 || this.cameraList.length !== 1) return;
    if (this.snapshot.cameraMoved || this.flight.active) return;
    const was = this.cameraList[0];
    const cam = { ...frameFlat(was, box.min, box.max, this.flatViewport()), name: was.name };
    if (sameCamera(cam, was)) return;
    this.cameraList[0] = cam;
    this.controller.set(cam);
  }

  // Draws the selected model's outline with the matrices the lights are drawn
  // with, on a drawing buffer the size of the WebGL canvas's. Clears it when
  // nothing is selected (or the model has no lights).
  private drawOutlineNow(): void {
    this.outlineDirty = false;
    const o = this.overlay;
    const g = this.overlay2d;
    if (!o || !g) return;
    const w = this.canvas.width;
    const h = this.canvas.height;
    const counts = outlineSegments(this.selectedInfo, this.view, this.proj, w, h, this.outlineSegs, this.outlineCounts);
    // While aiming, the prop's lamps and where the next one aims now.
    let guide = null;
    if (this.aimSession) {
      const lamps = this.aimLamps();
      const current = lamps[this.aimSession.index];
      guide = aimGuide(
        lamps.map((f) => f.position),
        this.aimSession.index,
        current ? aimPointOf(current) : null,
        this.view,
        this.proj,
        w,
        h,
      );
    }
    const any = counts.edges + counts.brackets > 0 || guide !== null;
    if (!any && !this.outlineShown) return;
    if (o.width !== w) o.width = w;
    if (o.height !== h) o.height = h;
    const cssWidth = this.canvas.clientWidth;
    const scale = cssWidth > 0 ? w / cssWidth : 1;
    drawOutline(g, this.outlineSegs, counts, scale);
    if (guide) drawAimGuide(g, guide, scale);
    this.outlineShown = any;
  }

  // ---------------------------------------------------------------- loop

  private readonly tick = (now: number): void => {
    if (this.disposed) return;
    this.rafId = requestAnimationFrame(this.tick);
    if (this.late) this.landMesh();
    const clock = this.clock;
    const show = this.loadedShow;
    const fseq = this.fseq;
    const frames = this.frames;
    if (clock && show && fseq && frames) {
      const t = clock.time;
      const want = frameAt(t, fseq.info.stepMs, fseq.info.frameCount);
      let data = this.framesHeld ? frames.peek(want) : frames.get(want);
      let shown = want;
      if (!data && want !== this.liveFrame) {
        // The wanted frame is still being read (a seek, a scrub, or playback
        // the reads have fallen behind), so the screen can briefly show a
        // frame near it rather than the one the clock is on: the nearest frame
        // read so far, when it is nearer than the one on screen. While playing
        // only a frame at or before the clock's counts, so the picture never
        // runs ahead of the song or steps back once the wanted frame lands;
        // except just after a seek, when a drag moving back has only frames
        // after the clock's near it (SEEK_SHOW_ANY_MS).
        const notAfter = clock.playing && now - this.seekedAt > SEEK_SHOW_ANY_MS;
        const near = frames.nearest(want, notAfter);
        if (near && (this.liveFrame < 0 || Math.abs(near.frame - want) < Math.abs(this.liveFrame - want))) {
          data = near.data;
          shown = near.frame;
        }
      }
      let shownNew = false;
      if (data && shown !== this.liveFrame) {
        show.fillColours(data, shown, this.colours);
        this.rendererImpl.setColours(this.colours);
        if (show.dmxModels.length > 0 || show.motion !== null) {
          // the frame's time, as xLights' house preview draws it (ModelPreview::Render)
          show.fillDmx(data, this.dmxGeometry, this.dmxReady, shown * fseq.info.stepMs, this.dmxMeshLookup);
          this.rendererImpl.setDmx(this.dmxGeometry);
          // the models that follow a moving part, where this frame moves them
          if (show.motion !== null) {
            this.rendererImpl.setMotion(show.motion);
            this.followMotion(show);
          }
        }
        this.liveFrame = shown;
        this.dirty = true;
        shownNew = true;
      }
      // The song's end, a failed read, or a play or pause from outside the page.
      if (clock.playing !== this.wasPlaying) this.playbackChanged();
      const halfSecond = Math.ceil((500 / fseq.info.stepMs) * Math.max(1, clock.rate));
      this.meter.tick(now, clock.playing && !document.hidden, want, shownNew, halfSecond);
      if (now - this.lastMeterRead >= METER_MS) {
        this.lastMeterRead = now;
        this.readMeter(now, clock.playing);
      }
      this.growSong();
      if (this.songSilent() !== this.silent) {
        this.silent = !this.silent;
        this.syncArriving();
      }
      this.liveTime = t;
      this.liveWant = want;
      const s = this.snapshot;
      if (clock.playing !== s.playing || this.notifyNow) {
        this.update({});
      } else if ((t !== s.time || this.liveFrame !== s.frame) && now - this.lastTimeNotify >= TIME_NOTIFY_MS) {
        this.update({});
      }
    }
    this.flight.step(now);
    if (this.rec) this.syncRecording();
    if (this.rec) this.rec.syncAudio();
    if (this.dirty) {
      this.rendererImpl.render(this.view, this.proj);
      // Same task as the render: the drawing buffer is still there to copy.
      if (this.rec) this.rec.draw(this.canvas);
      this.renders++;
      this.dirty = false;
      if (!this.lookNotesRead && show) this.addLookNotes();
    }
    if (this.outlineDirty) this.drawOutlineNow();
  };

  // The Screen chip: shown while playing when the screen draws fewer than
  // SCREEN_BEHIND_RATIO of the frames due, until 3 s of good drawing; never
  // while paused. state changes only when what the chip says does.
  private readMeter(now: number, playing: boolean): void {
    let next: ScreenRate | undefined;
    if (!playing) {
      this.meterLatch.clear();
    } else {
      const r = this.meter.readout(now);
      // In the first 2 s after a play or seek the chip stays as it was.
      if (r === undefined) return;
      const bad = screenBehind(r);
      if (this.meterLatch.update(bad, now)) {
        // The rate due as the sequence states it (62.5, not a measured 62.9)
        // when the measure is near it. While the chip waits out its 3 s, it
        // keeps the numbers that raised it.
        const nominal = this.fseq ? (1000 / this.fseq.info.stepMs) * this.snapshot.speed : 0;
        const due = nominal > 0 && Math.abs(r.dueFps / nominal - 1) < 0.04 ? nominal : r.dueFps;
        next = bad || !this.snapshot.screenRate ? { shownFps: Math.round(r.shownFps), dueFps: Math.round(due * 10) / 10, refreshHz: r.refreshHz, capped: r.capped } : this.snapshot.screenRate;
      }
    }
    const cur = this.snapshot.screenRate;
    const same = cur === next || (cur !== undefined && next !== undefined && cur.shownFps === next.shownFps && cur.dueFps === next.dueFps && cur.refreshHz === next.refreshHz && cur.capped === next.capped);
    if (!same) this.update({ screenRate: next });
  }

  // The look's own notes (a fallback format, no MSAA, a setup failure), known
  // only after its first frame, go into the report once per load and look.
  private addLookNotes(): void {
    this.lookNotesRead = true;
    const r = this.snapshot.report;
    const extra = this.rendererImpl.lookInfo().notes.filter((n) => !r?.notes.includes(n));
    if (r && extra.length > 0) this.update({ report: { ...r, notes: [...r.notes, ...extra] } });
  }

  dispose(): void {
    if (this.disposed) return;
    this.endRecording('closed');
    this.disposed = true;
    this.loadToken++;
    cancelAnimationFrame(this.rafId);
    this.resizeObserver.disconnect();
    clearTimeout(this.refitTimer);
    this.cameraFit = null;
    this.canvas.removeEventListener('webglcontextrestored', this.onRestored);
    this.flight.dispose();
    this.controller.onDoubleClick = null;
    this.controller.onClick = null;
    this.controller.pointAt = null;
    this.endAim();
    this.onAim = null;
    this.picker = null;
    this.house = null;
    this.selectedInfo = undefined;
    if (this.overlay && this.overlay2d) this.overlay2d.clearRect(0, 0, this.overlay.width, this.overlay.height);
    this.overlay = null;
    this.overlay2d = null;
    this.controller.onChange = null;
    this.controller.detach();
    this.dropLate();
    this.takeFeed(null);
    this.keptMeshes = new Map();
    this.unloadClock();
    this.frames = null;
    this.loadedShow = null;
    this.fseq = null;
    this.rendererImpl.dispose();
    this.pictures?.close();
    this.pictures = null;
    this.listeners.clear();
  }
}

function sameAiming(a: AimingState | undefined, b: AimingState | undefined): boolean {
  return a === b || (!!a && !!b && a.model === b.model && a.light === b.light && a.count === b.count && a.missed === b.missed);
}

function idleRecording(unavailable: string | undefined): RecordingState {
  return { unavailable, active: false, paused: false, elapsed: 0, mimeType: '' };
}

// A follower of a moving part (Show.motion, one per ShowMotion.models entry)
// as loaded: the fixed box the Picker was given for it, its info box, where
// its lights are in ShowMotion.lights (-1 for none) and how many, and where
// its discs' axes are in ShowMotion.disc (-1 for none). A DMX model's nodes
// are lights of the batch that ShowMotion does not move (the renderer draws
// its shapes instead): restLights holds where they are saved, for the Picker
// to move them by the model's matrix into moved.
export interface FollowerRest {
  fixed?: { min: Vec3; max: Vec3 };
  info: { min: Vec3; max: Vec3 };
  lights: number;
  lightCount: number;
  disc: number;
  restLights?: Float32Array;
  moved?: Float32Array;
}

// The followers of s.motion as loaded (infos: modelInfo(s)); fixedOf gives a
// model's fixed box as the Picker has it. Exported for test/player.test.ts.
export function followerRest(
  s: Pick<Show, 'models' | 'motion' | 'pixels'>,
  infos: readonly ModelInfo[],
  fixedOf: (mi: number) => { min: Vec3; max: Vec3 } | undefined,
): FollowerRest[] {
  const mo = s.motion;
  if (!mo) return [];
  const lightsAt = new Map<number, number>();
  for (let r = 0, at = 0; r + 1 < mo.lightRanges.length; r += 2) {
    lightsAt.set(mo.lightRanges[r], at);
    at += mo.lightRanges[r + 1] * 3;
  }
  const discAt = new Map([...mo.discModels].map((mi, k) => [mi, k * 6]));
  const p = s.pixels.positions;
  return [...mo.models].map((mi) => {
    const m = s.models[mi];
    const info = infos[mi];
    const count = m === undefined ? 0 : m.lightCount;
    const lights = count > 0 ? (lightsAt.get(m.firstLight) ?? -1) : -1;
    const fixed = fixedOf(mi);
    const own = lights < 0 && count > 0 && (m.firstLight + count) * 3 <= p.length;
    return {
      ...(fixed === undefined ? {} : { fixed: { min: [...fixed.min] as Vec3, max: [...fixed.max] as Vec3 } }),
      info: info === undefined ? { min: [0, 0, 0], max: [0, 0, 0] } : { min: [...info.bboxMin], max: [...info.bboxMax] },
      lights,
      lightCount: lights >= 0 || own ? count : 0,
      disc: discAt.get(mi) ?? -1,
      ...(own ? { restLights: p.slice(m.firstLight * 3, (m.firstLight + count) * 3), moved: new Float32Array(count * 3) } : {}),
    };
  });
}

// Moves each follower that s.motion moved after version since, in the
// Picker (its lights, their discs and its fixed box) and in infos (its box:
// the moved lights' bounds, or for a model with a fixed box its saved box
// moved). rest is followerRest's. Returns the infos it changed. Exported for
// test/motion-parent.test.ts.
export function moveFollowers(
  s: Pick<Show, 'motion' | 'layout'>,
  rest: readonly FollowerRest[],
  infos: readonly ModelInfo[],
  picker: Pick<Picker, 'moveModel'> | null,
  since: number,
): ModelInfo[] {
  const mo = s.motion;
  if (!mo) return [];
  const flat = !s.layout.is3d;
  const changed: ModelInfo[] = [];
  for (let k = 0; k < mo.models.length && k < rest.length; k++) {
    if (mo.modelVersion[k] <= since) continue;
    const r = rest[k];
    const mi = mo.models[k];
    const matrix = mo.matrices.subarray(k * 16, k * 16 + 16);
    let xyz: Float32Array | null = null;
    if (r.lights >= 0) xyz = mo.lights.subarray(r.lights, r.lights + r.lightCount * 3);
    else if (r.restLights !== undefined && r.moved !== undefined) {
      const from = r.restLights;
      xyz = r.moved;
      for (let i = 0; i + 2 < from.length; i += 3) {
        const x = from[i];
        const y = from[i + 1];
        const z = from[i + 2];
        xyz[i] = matrix[0] * x + matrix[4] * y + matrix[8] * z + matrix[12];
        xyz[i + 1] = matrix[1] * x + matrix[5] * y + matrix[9] * z + matrix[13];
        xyz[i + 2] = flat ? 0 : matrix[2] * x + matrix[6] * y + matrix[10] * z + matrix[14];
      }
    }
    const disc = r.disc >= 0 ? mo.disc.subarray(r.disc, r.disc + 6) : null;
    picker?.moveModel(mi, xyz, r.fixed === undefined ? undefined : movedBox(r.fixed, matrix, flat), disc);
    const info = infos[mi];
    if (info === undefined) continue;
    const box = xyz !== null && !info.fixedBox ? boundsOf(xyz) : movedBox(r.info, matrix, flat);
    info.bboxMin = box.min;
    info.bboxMax = box.max;
    changed.push(info);
  }
  return changed;
}

// The world box round box moved by matrix (column-major 4x4): the bounds of
// its eight corners moved, z 0 in a 2D layout. Exported for test/player.test.ts.
export function movedBox(box: { min: ArrayLike<number>; max: ArrayLike<number> }, matrix: ArrayLike<number>, flat: boolean): { min: Vec3; max: Vec3 } {
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let c = 0; c < 8; c++) {
    const x = c & 1 ? box.max[0] : box.min[0];
    const y = c & 2 ? box.max[1] : box.min[1];
    const z = c & 4 ? box.max[2] : box.min[2];
    for (let k = 0; k < 3; k++) {
      const v = matrix[k] * x + matrix[4 + k] * y + matrix[8 + k] * z + matrix[12 + k];
      if (v < min[k]) min[k] = v;
      if (v > max[k]) max[k] = v;
    }
  }
  if (flat) {
    min[2] = 0;
    max[2] = 0;
  }
  return { min, max };
}

// The bounds of lights (x, y, z each).
function boundsOf(xyz: Float32Array): { min: Vec3; max: Vec3 } {
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i + 2 < xyz.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      const v = xyz[i + k];
      if (v < min[k]) min[k] = v;
      if (v > max[k]) max[k] = v;
    }
  }
  return { min, max };
}

// Per drawn model, the world box of an Image's or Label's square; undefined
// for a model of lights.
function surfaceBoxes(s: Pick<Show, 'models'> & Partial<Pick<Show, 'surfaces'>>): ({ min: Vec3; max: Vec3 } | undefined)[] {
  const out: ({ min: Vec3; max: Vec3 } | undefined)[] = s.models.map(() => undefined);
  for (const x of s.surfaces ?? []) out[x.model] = { min: x.boxMin, max: x.boxMax };
  return out;
}

// The world box of the lights alone, of the models that have a place in the
// show, or null when there is none: the cinematic ground lies under it, and
// under the pictures and meshes the renderer adds to it. A DMX model's fixed
// box is not in it: the house preview selects by that box and draws nothing
// that fills it.
export function lightsBox(s: Pick<Show, 'pixels' | 'models'>): { min: Vec3; max: Vec3 } | null {
  const lit = s.models.filter((m) => m.lightCount > 0).map((m) => ({ ...m, box: undefined }));
  return modelsBox(modelInfo({ pixels: s.pixels, models: lit }));
}

// Per drawn model: name, type, node and light counts and the world bounding
// box of its lights and its fixed box (ShowModel.box), or of its square for an
// Image or Label, and grown to take in a Moving Head Adv's, Servo 3D's or
// Skull's meshes (reach, per model, Show.dmxMeshReach), so framing and flying
// to it show the whole head at any pan and tilt (a Servo 3D or Skull with its
// servos at either end); a click picks it by the box xLights selects it by
// (Show.dmxHitBoxes). Exported for test/player.test.ts.
export function modelInfo(
  s: Pick<Show, 'pixels' | 'models'> & Partial<Pick<Show, 'surfaces'>>,
  reach: readonly ({ min: Vec3; max: Vec3 } | undefined)[] = [],
): ModelInfo[] {
  return modelBoxes(s).map((info, mi) => {
    const r = reach[mi];
    if (r === undefined) return info;
    for (let k = 0; k < 3; k++) {
      info.bboxMin[k] = Math.min(info.bboxMin[k], r.min[k]);
      info.bboxMax[k] = Math.max(info.bboxMax[k], r.max[k]);
    }
    return info;
  });
}

function modelBoxes(s: Pick<Show, 'pixels' | 'models'> & Partial<Pick<Show, 'surfaces'>>): ModelInfo[] {
  const p = s.pixels.positions;
  const squares = surfaceBoxes(s);
  return s.models.map((m, mi) => {
    const sq = squares[mi];
    if (sq) return { name: m.name, xlId: m.xlId, displayAs: m.displayAs, nodeCount: m.nodeCount, lightCount: m.lightCount, bboxMin: [...sq.min], bboxMax: [...sq.max] };
    const min: [number, number, number] = [0, 0, 0];
    const max: [number, number, number] = [0, 0, 0];
    for (let i = 0; i < m.lightCount; i++) {
      const at = (m.firstLight + i) * 3;
      for (let k = 0; k < 3; k++) {
        const v = p[at + k];
        if (i === 0 || v < min[k]) min[k] = v;
        if (i === 0 || v > max[k]) max[k] = v;
      }
    }
    const info: ModelInfo = { name: m.name, xlId: m.xlId, displayAs: m.displayAs, nodeCount: m.nodeCount, lightCount: m.lightCount, bboxMin: min, bboxMax: max };
    if (m.box !== undefined) {
      for (let k = 0; k < 3; k++) {
        min[k] = m.lightCount === 0 ? m.box.min[k] : Math.min(min[k], m.box.min[k]);
        max[k] = m.lightCount === 0 ? m.box.max[k] : Math.max(max[k], m.box.max[k]);
      }
      info.fixedBox = true;
    }
    return info;
  });
}

function report(f: FseqFile, s: Show, scene: ViewScene, notes: string[]): ShowReport {
  const i = f.info;
  const stored = i.sparseRanges.length ? i.sparseRanges.map((r) => `${r.start}+${r.count}`).join(', ') : `0+${i.channelCount}`;
  const lights = s.pixels.positions.length / 3;
  const meshes = scene.houseMeshes;
  const others = scene.others;
  return {
    summary: [
      `fseq ${i.version}, ${i.frameCount} frames of ${i.stepMs} ms, ${i.channelCount} channels stored (${stored})`,
      `${s.models.length} models drawn, ${s.nodeCount} nodes, ${lights} lights, ${meshes} mesh${meshes === 1 ? '' : 'es'}` +
        (others > 0 ? `, ${others} other view object${others === 1 ? '' : 's'}` : ''),
      outputSummary(s.models.map((m) => m.output)),
    ],
    notStored: s.notStored.map((m) => ({ name: `${m.name} (${m.displayAs})`, reason: formatChannels(m.startChannel, m.channels) })),
    partlyStored: s.partlyStored.map((m) => ({ name: `${m.name} (${m.displayAs})`, reason: `${m.unstoredChannels} of ${m.channels} channels not stored` })),
    inactive: s.inactive.slice(),
    notes: [...(s.layout.is3d ? [] : [LAYOUT_2D_NOTE]), ...notes, ...s.warnings],
  };
}

// The Status drawer's note for a 2D layout, whatever the page's notice did.
export const LAYOUT_2D_NOTE = "2D layout: shown straight-on; xLights' 2D preview and background image are not supported yet.";
