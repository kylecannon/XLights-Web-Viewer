// Writes the made-up shows the browser tests open, under local/e2e/
// (gitignored). playwright.config.ts runs it before starting the dev server,
// so the folder XLWV_SHOW names is there when Vite reads it.
//
//   node e2e/shows.ts
//
// local/e2e/server-show   tools/fake-show.ts at 2,000 nodes and 30 s: the
//                         dev server's show (XLWV_SHOW), and the files the
//                         Choose files test picks
// local/e2e/gallery/<t>/  one show per entry of e2e/gallery.ts: the layout
//                         with that one model and the saved camera, a
//                         networks file, a .fseq whose every frame
//                         lights each node in its own fixed colour (a DMX
//                         entry: its own bytes), the entry's other files
//                         (a DMX servo's pictures), and the entry's picture
//                         when it has one, marked with an EXIF turn xLights
//                         ignores (withTurnedExif)
// local/e2e/gallery/view-objects/
//                         the same for a Single Line among every view object
//                         type drawn besides meshes (e2e/gallery.ts
//                         SCENE_VIEW_OBJECTS), with the picture they name,
//                         carrying the same EXIF turn
// local/e2e/gallery/controller-objects/, controller-objects-2d/
//                         two Single Lines among Controller view objects
//                         (e2e/gallery.ts CONTROLLER_OBJECTS), in a 3D and
//                         a 2D layout, with the controllers they name
// local/e2e/drawing/<s>/  one show per scene of e2e/drawing.ts, made the
//                         same way with the scene's models; for a coplanar
//                         scene a 2D layout, and <s>-alone/ beside it with
//                         only the model on top; for the broken meshes
//                         <s>-2d/, the same in a 2D layout; for the beams
//                         <s>-dark/, the same with its lamps dark
//
// Nothing comes from a real show. Each gallery layout goes through the
// viewer's own loader first, and the run fails if its model is skipped,
// warns, or has a channel the sequence does not store.

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { generateShow, writeFseq } from '../tools/fake-show.ts';
import { encodePng, framedBox } from '../tools/png.ts';
import { buildShow, loadShowLayout } from '../src/core/show.ts';
import { ddpNetworksXml, hueTo, modelXml, nodeGeometry, rgbeffectsXml, singleLineShape } from '../src/core/show-writer.ts';
import { CONTROLLER_LABEL_FONT, sceneImagePaths, sceneObjects } from '../src/core/view-objects.ts';
import type { LabelFont } from '../src/core/label-text.ts';
import { GALLERY, GALLERY_CAMERA_XML, GALLERY_STEP_MS, galleryCameraXml, gallerySlug } from './gallery.ts';
import { SCENE_CAMERA_XML, SCENE_MESH, SCENE_MESH_MTL, SCENE_PICTURE, SCENE_PICTURE_SIZE, SCENE_SLUG, SCENE_VIEW_OBJECTS } from './gallery.ts';
import { CONTROLLER_NAMES, CONTROLLER_OBJECTS, CONTROLLER_SLUG, CONTROLLER_SLUG_2D } from './gallery.ts';
import { BEAMS, BROKEN_MESHES, COPLANAR, COPLANAR_PICTURE, OWN_STARTS, SCENES, sceneSlug, SHARED_PICTURE } from './drawing.ts';
import type { Coplanar, SceneModel } from './drawing.ts';
import { DRAWING_DIR, E2E_DIR, GALLERY_DIR, SERVER_SHOW } from './paths.ts';

const STEP_MS = GALLERY_STEP_MS;
const GALLERY_FRAMES = 40; // 1 s, every frame the same
const CONTROLLER_IP = '192.0.2.10'; // TEST-NET-1: nothing answers there
const GOLDEN = (Math.sqrt(5) - 1) / 2; // 0.618..., the hue step between nodes

// The PNG with an eXIf chunk after IHDR whose Orientation is 6 (turn 90
// degrees). xLights ignores it; the browser turns the picture by it unless
// the player drops it (src/core/exif-orientation.ts), so the gallery's
// Image and view-object baselines hold only while the player draws the
// picture as stored.
function withTurnedExif(png: Buffer): Buffer {
  const tiff = [0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0];
  const body = Buffer.from([0x65, 0x58, 0x49, 0x66, ...tiff]); // "eXIf"
  const len = Buffer.alloc(4);
  len.writeUInt32BE(tiff.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(zlib.crc32(body));
  const ihdrEnd = 8 + 12 + 13;
  return Buffer.concat([png.subarray(0, ihdrEnd), len, body, crc, png.subarray(ihdrEnd)]);
}

// Writes one gallery show into dir, which this run owns (it is emptied first):
// the entry's model named "E2E <type>", and any more it has "E2E <type> 2"
// and on.
export function writeGalleryShow(type: string, dir: string): { nodes: number } {
  const entry = GALLERY.find((g) => g.type === type);
  if (!entry) throw new Error(`no gallery entry ${type}`);
  const shapes = [entry.shape(), ...(entry.more?.() ?? [])];
  const models = shapes.map((shape, i) => ({
    name: `E2E ${type}${i === 0 ? '' : ` ${i + 1}`}`,
    xlId: `e2e-${gallerySlug(type)}${i === 0 ? '' : `-${i + 1}`}`,
    shape,
    pixelSize: 8,
  }));
  const r = writeShow(type, models, dir, GALLERY_CAMERA_XML, [], { frame: entry.frame, files: entry.files });
  const pic = entry.picture;
  if (pic) fs.writeFileSync(path.join(dir, pic.file), withTurnedExif(encodePng(pic.width, pic.height, 4, pic.rgba())));
  return r;
}

// Writes one drawing scene's show into dir, which this run owns: the
// gallery's camera, then the scene's own cameras.
export function writeSceneShow(scene: string, dir: string): { nodes: number } {
  const entry = SCENES.find((s) => s.name === scene);
  if (!entry) throw new Error(`no drawing scene ${scene}`);
  const xlId = `e2e-${sceneSlug(scene)}`;
  const models = entry.models();
  const camera = [GALLERY_CAMERA_XML, ...(entry.cameras ?? []).map((c) => galleryCameraXml(c.name, c.angleY))].join('\n    ');
  const r = writeShow(scene, models.map((m, i) => ({ ...m, xlId: models.length === 1 ? xlId : `${xlId}-${i + 1}` })), dir, camera, [], {
    is3d: entry.is3d,
    frame: entry.frame?.(),
  });
  for (const [file, { size, cell }] of Object.entries(entry.images ?? {})) fs.writeFileSync(path.join(dir, file), checkerPng(size, cell));
  return r;
}

// Writes one coplanar scene's 2D layout into dir, which this run owns: alone,
// with nothing under the model on top.
export function writeCoplanarShow(scene: Coplanar, alone: boolean, dir: string): { nodes: number } {
  const models = scene.models(alone);
  const slug = `e2e-${sceneSlug(scene.name)}`;
  const picture = framedBox(16, 16, [0, 170, 0], [0, 170, 0]);
  return writeShow(scene.name, models.map((m, i) => ({ ...m, xlId: `${slug}-${i + 1}` })), dir, GALLERY_CAMERA_XML, [], {
    is3d: false,
    frame: models.flatMap((m) => m.bytes ?? new Array<number>(m.shape.channels).fill(255)),
    files: () => ({ [COPLANAR_PICTURE]: picture }),
  });
}

// An opaque RGBA PNG of size x size pixels: squares of cell pixels, each its
// own colour, the hue stepping by the golden ratio, every other one dark.
function checkerPng(size: number, cell: number): Buffer {
  const px = new Uint8Array(size * size * 4);
  const rgb = new Uint8Array(3);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const cx = Math.floor(x / cell);
      const cy = Math.floor(y / cell);
      const n = cy * Math.ceil(size / cell) + cx;
      hueTo((n * GOLDEN) % 1, (cx + cy) % 2 === 0 ? 1 : 0.35, rgb, 0, 3);
      px.set(rgb, (y * size + x) * 4);
      px[(y * size + x) * 4 + 3] = 255;
    }
  }
  return encodePng(size, size, 4, px);
}

// The view-object show (e2e/gallery.ts SCENE_VIEW_OBJECTS): a Single Line
// over the scene, every view object type the viewer draws besides meshes, and
// the picture the Image and Terrain objects name.
export function writeViewObjectShow(dir: string): { nodes: number } {
  const type = 'View Objects';
  const line = { name: `E2E ${type}`, xlId: `e2e-${gallerySlug(type)}`, shape: singleLineShape(24, [-300, 300, 0], [300, 300, 0]), pixelSize: 8 };
  const r = writeShow(type, [line], dir, SCENE_CAMERA_XML, SCENE_VIEW_OBJECTS);
  const [w, h] = SCENE_PICTURE_SIZE;
  fs.writeFileSync(path.join(dir, SCENE_PICTURE), withTurnedExif(encodePng(w, h, 4, scenePicture(w, h))));
  fs.writeFileSync(path.join(dir, SCENE_MESH), SCENE_CUBE_OBJ);
  fs.writeFileSync(path.join(dir, SCENE_MESH_MTL), SCENE_CUBE_MTL);
  // Every object draws, and draws its picture: nothing is noted.
  const layout = loadShowLayout(fs.readFileSync(path.join(dir, 'xlights_rgbeffects.xml'), 'utf8'));
  const paths = sceneImagePaths(layout);
  const scene = sceneObjects(layout, { image: () => ({ kind: 'image', width: w, height: h }) });
  if (paths.length === 0 || scene.notes.length > 0 || scene.objects.length !== SCENE_VIEW_OBJECTS.length) {
    throw new Error(`${SCENE_SLUG}: ${scene.objects.length} of ${SCENE_VIEW_OBJECTS.length} view objects drawn; ${scene.notes.join('; ')}`);
  }
  return r;
}

// The controller-object show (e2e/gallery.ts CONTROLLER_OBJECTS), in 3D or
// 2D: two Single Lines, one across the top and one through the boxes, and
// the controllers the objects are bound to.
export function writeControllerShow(dir: string, is3d: boolean): { nodes: number } {
  const type = is3d ? 'Controller Objects' : 'Controller Objects 2D';
  const lines = [
    { name: `E2E ${type} Top`, xlId: `e2e-${gallerySlug(type)}-top`, shape: singleLineShape(24, [-300, 340, 0], [300, 340, 0]), pixelSize: 8 },
    { name: `E2E ${type} Low`, xlId: `e2e-${gallerySlug(type)}-low`, shape: singleLineShape(24, [-300, 150, 0], [300, 150, 0]), pixelSize: 8 },
  ];
  const r = writeShow(type, lines, dir, GALLERY_CAMERA_XML, CONTROLLER_OBJECTS, { is3d, controllers: CONTROLLER_NAMES });
  // Two of the three are drawn, and nothing is noted.
  const layout = loadShowLayout(fs.readFileSync(path.join(dir, 'xlights_rgbeffects.xml'), 'utf8'), fs.readFileSync(path.join(dir, 'xlights_networks.xml'), 'utf8'));
  const metrics = path.join(import.meta.dirname, '..', 'src', 'web', 'label-fonts', 'label-font-metrics.json');
  const labelFont = (JSON.parse(fs.readFileSync(metrics, 'utf8')) as { fonts: LabelFont[] }).fonts.find((f) => f.size === CONTROLLER_LABEL_FONT);
  const scene = sceneObjects(layout, { labelFont });
  if (layout.is3d !== is3d || scene.notes.length > 0 || scene.objects.length !== 2) {
    throw new Error(`${type}: ${scene.objects.length} of 2 controller objects drawn; ${scene.notes.join('; ')}`);
  }
  return r;
}

// A unit cube standing on y = 0: five opaque faces and a translucent front.
const SCENE_CUBE_OBJ = [
  `mtllib ${SCENE_MESH_MTL}`,
  'v -0.5 0 -0.5',
  'v 0.5 0 -0.5',
  'v 0.5 1 -0.5',
  'v -0.5 1 -0.5',
  'v -0.5 0 0.5',
  'v 0.5 0 0.5',
  'v 0.5 1 0.5',
  'v -0.5 1 0.5',
  'vn 0 0 -1',
  'vn -1 0 0',
  'vn 1 0 0',
  'vn 0 1 0',
  'vn 0 -1 0',
  'vn 0 0 1',
  'usemtl Wall',
  'f 1//1 4//1 3//1 2//1',
  'f 1//2 5//2 8//2 4//2',
  'f 2//3 3//3 7//3 6//3',
  'f 4//4 8//4 7//4 3//4',
  'f 1//5 2//5 6//5 5//5',
  'usemtl Glass',
  'f 5//6 6//6 7//6 8//6',
  '',
].join('\n');
const SCENE_CUBE_MTL = ['newmtl Wall', 'Kd 0.80 0.55 0.35', 'd 1', 'newmtl Glass', 'Kd 0.30 0.60 0.95', 'd 0.4', ''].join('\n');

// A picture with four coloured quarters, a light frame, a transparent
// right-hand column and a transparent hole in the middle, so its
// orientation, edges and alpha show.
function scenePicture(w: number, h: number): Uint8Array {
  const px = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      const left = x < w / 2;
      const top = y < h / 2;
      const c = top ? (left ? [220, 40, 40] : [40, 200, 60]) : left ? [40, 80, 220] : [230, 200, 40];
      const frame = x === 0 || y === 0 || y === h - 1 || x === w - 2;
      const hole = x >= w / 4 && x < (3 * w) / 4 && y > h / 4 && y < (3 * h) / 4 - 1;
      px.set(frame ? [240, 240, 240] : c, o);
      px[o + 3] = x === w - 1 || hole ? 0 : 255;
    }
  }
  return px;
}

// A show of these models, wired one after another from channel 1, with the
// camera and view objects given; its sequence is named after the first
// model. A model's pixelStyle, when it has one, is its shape's Antialias.
// extra.frame: the channels' bytes, in place of a colour per node;
// extra.files: more files for the folder, by name; extra.is3d: false for a
// 2D layout; extra.controllers: more controllers for the networks file, by
// name, after the one the models are on.
function writeShow(
  type: string,
  models: (SceneModel & { xlId: string })[],
  dir: string,
  camera: string,
  viewObjects: readonly string[],
  extra: { frame?: number[]; files?: () => Record<string, Uint8Array>; is3d?: boolean; controllers?: readonly string[] } = {},
): { nodes: number } {
  const name = models[0].name;
  let next = 1;
  const lines: string[] = [];
  for (const m of models) {
    lines.push(
      ...modelXml({
        shape: m.pixelStyle === undefined ? m.shape : { ...m.shape, pixelStyle: m.pixelStyle },
        name: m.name,
        xlId: m.xlId,
        pixelSize: m.pixelSize,
        transparency: m.transparency,
        active: m.active,
        startChannel: m.startChannel ?? String(next),
      }),
    );
    next += m.shape.channels;
  }
  const channelCount = Math.ceil((next - 1) / 4) * 4;
  const rgbeffects = rgbeffectsXml({ models: lines, viewObjects: [...viewObjects], camera, is3d: extra.is3d });
  // Each further controller on its own address in TEST-NET-1, after CONTROLLER_IP.
  const more = (extra.controllers ?? []).map((c, i) => {
    const ip = `192.0.2.${11 + i}`;
    return `\t<Controller Name="${c}" Type="Ethernet" Protocol="DDP" IP="${ip}" ActiveState="Active"><network NetworkType="DDP" ComPort="${ip}" MaxChannels="512"/></Controller>\n`;
  });
  const networks = ddpNetworksXml('e2e-gallery', 'E2E Controller', CONTROLLER_IP, channelCount).replace('</Networks>', `${more.join('')}</Networks>`);

  const layout = loadShowLayout(rgbeffects, networks);
  if (layout.skipped.length > 0) throw new Error(`${type}: the viewer skips it: ${layout.skipped.map((s) => s.reason).join('; ')}`);
  const show = buildShow(layout, { storedOffset: (abs) => (abs < channelCount ? abs : -1) });
  if (show.warnings.length > 0) throw new Error(`${type}: the viewer warns: ${show.warnings.join('; ')}`);
  if (show.notStored.length > 0 || show.partlyStored.length > 0) throw new Error(`${type}: channels outside the sequence`);

  // Each node its own colour, stepping the golden ratio round the hue circle
  // in string order, so neighbours along a string differ by about 137
  // degrees and a light out of place, or a strand drawn in reverse, shows as
  // a colour well past Playwright's per-pixel threshold. Hues in plain string
  // order (i / count) put neighbours a few degrees apart, under it.
  // A DMX model's entry gives its bytes instead.
  const frame = new Uint8Array(channelCount);
  if (extra.frame) {
    frame.set(extra.frame);
  } else {
    const { count, chan, ncc } = nodeGeometry(layout);
    for (let i = 0; i < count; i++) hueTo((i * GOLDEN) % 1, 1, frame, chan[i], ncc[i]);
  }

  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'xlights_rgbeffects.xml'), rgbeffects);
  fs.writeFileSync(path.join(dir, 'xlights_networks.xml'), networks);
  for (const [file, bytes] of Object.entries(extra.files?.() ?? {})) fs.writeFileSync(path.join(dir, file), bytes);
  writeFseq(
    path.join(dir, `${name}.fseq`),
    { channelCount, frameCount: GALLERY_FRAMES, stepMs: STEP_MS, uniqueId: 1765000000000000n, source: 'xlights-web-viewer e2e/shows.ts' },
    (_f, out) => out.set(frame),
  );
  return { nodes: show.nodeCount };
}

if (import.meta.main) {
  try {
    fs.mkdirSync(E2E_DIR, { recursive: true });
    const r = generateShow({ pixels: 2000, seconds: 30, seed: 7, name: 'E2E Fake Show' }, SERVER_SHOW);
    console.log(`${SERVER_SHOW}: ${r.plan.models} models, ${r.plan.nodeCount} nodes`);
    for (const g of GALLERY) {
      const dir = path.join(GALLERY_DIR, gallerySlug(g.type));
      const { nodes } = writeGalleryShow(g.type, dir);
      console.log(`${dir}: ${g.type}, ${nodes} nodes`);
    }
    const sceneDir = path.join(GALLERY_DIR, SCENE_SLUG);
    const { nodes } = writeViewObjectShow(sceneDir);
    console.log(`${sceneDir}: view objects, ${nodes} nodes`);
    for (const [slug, is3d] of [
      [CONTROLLER_SLUG, true],
      [CONTROLLER_SLUG_2D, false],
    ] as const) {
      const dir = path.join(GALLERY_DIR, slug);
      const { nodes } = writeControllerShow(dir, is3d);
      console.log(`${dir}: controller objects, ${nodes} nodes`);
    }
    for (const s of SCENES) {
      const dir = path.join(DRAWING_DIR, sceneSlug(s.name));
      const { nodes } = writeSceneShow(s.name, dir);
      console.log(`${dir}: ${s.name}, ${nodes} nodes`);
    }
    for (const s of COPLANAR) {
      const dir = path.join(DRAWING_DIR, sceneSlug(s.name));
      const { nodes } = writeCoplanarShow(s, false, dir);
      writeCoplanarShow(s, true, `${dir}-alone`);
      console.log(`${dir}: ${s.name}, ${nodes} nodes, and alone`);
    }
    for (const own of [true, false]) {
      const dir = `${path.join(DRAWING_DIR, sceneSlug(OWN_STARTS.name))}${own ? '' : '-end-to-end'}`;
      const strings = OWN_STARTS.models(own).map((m, i) => ({ ...m, xlId: `e2e-own-starts-${i + 1}` }));
      const { nodes } = writeShow(OWN_STARTS.name, strings, dir, GALLERY_CAMERA_XML, [], { frame: OWN_STARTS.frame(own) });
      console.log(`${dir}: ${OWN_STARTS.name}, ${nodes} nodes`);
    }
    const shared = path.join(DRAWING_DIR, sceneSlug(SHARED_PICTURE.name));
    const models = SHARED_PICTURE.models().map((m, i) => ({ ...m, xlId: `e2e-shared-${i + 1}` }));
    writeShow(SHARED_PICTURE.name, models, shared, GALLERY_CAMERA_XML, SHARED_PICTURE.viewObjects, {
      files: () => ({ [SHARED_PICTURE.file]: checkerPng(SHARED_PICTURE.size, 8) }),
    });
    console.log(`${shared}: ${SHARED_PICTURE.name}, ${models.length} models`);
    const broken = path.join(DRAWING_DIR, sceneSlug(BROKEN_MESHES.name));
    const parts = BROKEN_MESHES.models().map((m, i) => ({ ...m, xlId: `e2e-broken-${i + 1}` }));
    for (const is3d of [true, false]) {
      const dir = is3d ? broken : `${broken}-2d`;
      writeShow(BROKEN_MESHES.name, parts, dir, '', [], {
        is3d,
        frame: parts.flatMap((m) => m.bytes ?? new Array<number>(m.shape.channels).fill(255)),
        files: () => Object.fromEntries(Object.entries(BROKEN_MESHES.files).map(([f, text]) => [f, Buffer.from(text)])),
      });
      console.log(`${dir}: ${BROKEN_MESHES.name}, ${parts.length} models`);
    }
    for (const [i, name] of BEAMS.names.entries()) {
      const pictures = i > 0;
      const lamps = BEAMS.models(pictures).map((m, k) => ({ ...m, xlId: `e2e-beams-${k + 1}` }));
      const colours = pictures ? Object.entries(BEAMS.pictures).map(([f, rgba]) => [f, encodePng(1, 1, 4, Uint8Array.from(rgba))]) : [];
      for (const lit of [true, false]) {
        const dir = `${path.join(DRAWING_DIR, sceneSlug(name))}${lit ? '' : '-dark'}`;
        writeShow(name, lamps, dir, GALLERY_CAMERA_XML, BEAMS.viewObjects, {
          frame: BEAMS.frame(pictures, lit),
          files: () => Object.fromEntries([...Object.entries(BEAMS.files).map(([f, text]) => [f, Buffer.from(text)]), ...colours]),
        });
        console.log(`${dir}: ${name}, ${lamps.length} models`);
      }
    }
  } catch (err) {
    console.error(`e2e/shows.ts failed: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
