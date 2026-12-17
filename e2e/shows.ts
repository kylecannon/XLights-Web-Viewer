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
//                         networks file, and a .fseq whose every frame
//                         lights each node in its own fixed colour
// local/e2e/drawing/<s>/  one show per scene of e2e/drawing.ts, made the
//                         same way with the scene's models
//
// Nothing comes from a real show. Each gallery layout goes through the
// viewer's own loader first, and the run fails if its model is skipped,
// warns, or has a channel the sequence does not store.

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { generateShow, writeFseq } from '../tools/fake-show.ts';
import { buildShow, loadShowLayout } from '../src/core/show.ts';
import { ddpNetworksXml, hueTo, modelXml, nodeGeometry, rgbeffectsXml } from '../src/core/show-writer.ts';
import { GALLERY, GALLERY_CAMERA_XML, galleryCameraXml, gallerySlug } from './gallery.ts';
import { SCENES, sceneSlug } from './drawing.ts';
import type { SceneModel } from './drawing.ts';
import { DRAWING_DIR, E2E_DIR, GALLERY_DIR, SERVER_SHOW } from './paths.ts';

const STEP_MS = 25;
const GALLERY_FRAMES = 40; // 1 s, every frame the same
const CONTROLLER_IP = '192.0.2.10'; // TEST-NET-1: nothing answers there
const GOLDEN = (Math.sqrt(5) - 1) / 2; // 0.618..., the hue step between nodes

// Writes one gallery show into dir, which this run owns (it is emptied first).
export function writeGalleryShow(type: string, dir: string): { nodes: number } {
  const entry = GALLERY.find((g) => g.type === type);
  if (!entry) throw new Error(`no gallery entry ${type}`);
  return writeShow(type, [{ name: `E2E ${type}`, shape: entry.shape(), pixelSize: 8 }], `e2e-${gallerySlug(type)}`, dir);
}

// Writes one drawing scene's show into dir, which this run owns.
export function writeSceneShow(scene: string, dir: string): { nodes: number } {
  const entry = SCENES.find((s) => s.name === scene);
  if (!entry) throw new Error(`no drawing scene ${scene}`);
  const r = writeShow(scene, entry.models(), `e2e-${sceneSlug(scene)}`, dir, entry.cameras);
  for (const [file, { size, cell }] of Object.entries(entry.images ?? {})) fs.writeFileSync(path.join(dir, file), checkerPng(size, cell));
  return r;
}

// An opaque RGBA PNG of size x size pixels: squares of cell pixels, each its
// own colour, the hue stepping by the golden ratio, every other one dark.
function checkerPng(size: number, cell: number): Uint8Array {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (b: Uint8Array): number => {
    let c = 0xffffffff;
    for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Uint8Array): Buffer => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc(body));
    return Buffer.concat([len, body, sum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8; // bit depth
  header[9] = 6; // RGBA
  const row = size * 4 + 1;
  const raw = Buffer.alloc(row * size);
  const rgb = new Uint8Array(3);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const cx = Math.floor(x / cell);
      const cy = Math.floor(y / cell);
      const n = cy * Math.ceil(size / cell) + cx;
      hueTo((n * GOLDEN) % 1, (cx + cy) % 2 === 0 ? 1 : 0.35, rgb, 0, 3);
      const o = y * row + 1 + x * 4;
      raw[o] = rgb[0];
      raw[o + 1] = rgb[1];
      raw[o + 2] = rgb[2];
      raw[o + 3] = 255;
    }
  }
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return Buffer.concat([signature, chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

// A show of these models, wired one after another from channel 1, with the
// gallery's camera and then any further cameras (e2e/drawing.ts Scene); its
// sequence is named after the first model.
function writeShow(type: string, models: SceneModel[], xlId: string, dir: string, cameras: { name: string; angleY: number }[] = []): { nodes: number } {
  const name = models[0].name;
  let next = 1;
  const lines: string[] = [];
  models.forEach((m, i) => {
    lines.push(
      ...modelXml({
        shape: m.shape,
        name: m.name,
        xlId: models.length === 1 ? xlId : `${xlId}-${i + 1}`,
        pixelSize: m.pixelSize,
        pixelStyle: m.pixelStyle,
        transparency: m.transparency,
        active: m.active,
        startChannel: String(next),
      }),
    );
    next += m.shape.channels;
  });
  const channelCount = Math.ceil((next - 1) / 4) * 4;
  const camera = [GALLERY_CAMERA_XML, ...cameras.map((c) => galleryCameraXml(c.name, c.angleY))].join('\n    ');
  const rgbeffects = rgbeffectsXml({ models: lines, camera });
  const networks = ddpNetworksXml('e2e-gallery', 'E2E Controller', CONTROLLER_IP, channelCount);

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
  const { count, chan, ncc } = nodeGeometry(layout);
  const frame = new Uint8Array(channelCount);
  for (let i = 0; i < count; i++) hueTo((i * GOLDEN) % 1, 1, frame, chan[i], ncc[i]);

  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'xlights_rgbeffects.xml'), rgbeffects);
  fs.writeFileSync(path.join(dir, 'xlights_networks.xml'), networks);
  writeFseq(
    path.join(dir, `${name}.fseq`),
    { channelCount, frameCount: GALLERY_FRAMES, stepMs: STEP_MS, uniqueId: 1765000000000000n, source: 'xlights-web-viewer e2e/shows.ts' },
    (_f, out) => out.set(frame),
  );
  return { nodes: count };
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
    for (const s of SCENES) {
      const dir = path.join(DRAWING_DIR, sceneSlug(s.name));
      const { nodes } = writeSceneShow(s.name, dir);
      console.log(`${dir}: ${s.name}, ${nodes} nodes`);
    }
  } catch (err) {
    console.error(`e2e/shows.ts failed: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
