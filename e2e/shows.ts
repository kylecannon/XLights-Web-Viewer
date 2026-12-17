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
//                         lights each node in its own fixed colour, and
//                         the entry's picture when it has one, marked
//                         with an EXIF turn xLights ignores (withTurnedExif)
//
// Nothing comes from a real show. Each gallery layout goes through the
// viewer's own loader first, and the run fails if its model is skipped,
// warns, or has a channel the sequence does not store.

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { generateShow, writeFseq } from '../tools/fake-show.ts';
import { encodePng } from '../tools/png.ts';
import { buildShow, loadShowLayout } from '../src/core/show.ts';
import { ddpNetworksXml, hueTo, modelXml, nodeGeometry, rgbeffectsXml } from '../src/core/show-writer.ts';
import { GALLERY, GALLERY_CAMERA_XML, gallerySlug } from './gallery.ts';
import { E2E_DIR, GALLERY_DIR, SERVER_SHOW } from './paths.ts';

const STEP_MS = 25;
const GALLERY_FRAMES = 40; // 1 s, every frame the same
const CONTROLLER_IP = '192.0.2.10'; // TEST-NET-1: nothing answers there
const GOLDEN = (Math.sqrt(5) - 1) / 2; // 0.618..., the hue step between nodes

// The PNG with an eXIf chunk after IHDR whose Orientation is 6 (turn 90
// degrees). xLights ignores it; the browser turns the picture by it unless
// the player drops it (src/core/exif-orientation.ts), so the gallery's
// Image baselines hold only while the player draws the picture as stored.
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

// Writes one gallery show into dir, which this run owns (it is emptied first).
export function writeGalleryShow(type: string, dir: string): { nodes: number } {
  const entry = GALLERY.find((g) => g.type === type);
  if (!entry) throw new Error(`no gallery entry ${type}`);
  const shapes = [entry.shape(), ...(entry.more?.() ?? [])];
  const name = `E2E ${type}`;
  const models: string[] = [];
  let next = 1;
  shapes.forEach((shape, i) => {
    const suffix = i === 0 ? '' : ` ${i + 1}`;
    models.push(...modelXml({ shape, name: `${name}${suffix}`, xlId: `e2e-${gallerySlug(type)}${suffix.replace(' ', '-')}`, pixelSize: 8, startChannel: String(next) }));
    next += shape.channels;
  });
  const channelCount = Math.ceil((next - 1) / 4) * 4;
  const rgbeffects = rgbeffectsXml({ models, camera: GALLERY_CAMERA_XML });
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
  const pic = entry.picture;
  if (pic) fs.writeFileSync(path.join(dir, pic.file), withTurnedExif(encodePng(pic.width, pic.height, 4, pic.rgba())));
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
  } catch (err) {
    console.error(`e2e/shows.ts failed: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
