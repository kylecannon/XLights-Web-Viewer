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
//
// Nothing comes from a real show. Each gallery layout goes through the
// viewer's own loader first, and the run fails if its model is skipped,
// warns, or has a channel the sequence does not store.

import fs from 'node:fs';
import path from 'node:path';
import { generateShow, writeFseq } from '../tools/fake-show.ts';
import { buildShow, loadShowLayout } from '../src/core/show.ts';
import { hueTo, modelXml, nodeGeometry } from '../src/core/show-writer.ts';
import { GALLERY, GALLERY_CAMERA_XML, gallerySlug } from './gallery.ts';
import { E2E_DIR, GALLERY_DIR, SERVER_SHOW } from './paths.ts';

const STEP_MS = 25;
const GALLERY_FRAMES = 40; // 1 s, every frame the same
const CONTROLLER_IP = '192.0.2.10'; // TEST-NET-1: nothing answers there

function networksXml(channels: number): string {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<Networks computer="e2e-gallery">',
    `\t<Controller Id="1" Name="E2E Controller" Type="Ethernet" Vendor="" Model="" Protocol="DDP" IP="${CONTROLLER_IP}" ActiveState="Active" AutoLayout="1" AutoSize="1" FullxLightsControl="1">`,
    `\t\t<network NetworkType="DDP" ComPort="${CONTROLLER_IP}" BaudRate="1" MaxChannels="${channels}" KeepChannelNumbers="1" ChannelsPerPacket="1440"/>`,
    '\t</Controller>',
    '</Networks>',
    '',
  ].join('\n');
}

function rgbeffectsXml(model: string[]): string {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<xrgb>',
    '  <models type="rgb_effects">',
    ...model,
    '  </models>',
    '  <view_objects/>',
    '  <modelGroups/>',
    '  <settings>',
    '    <LayoutMode3D value="1"/>',
    '  </settings>',
    '  <Viewpoints>',
    `    ${GALLERY_CAMERA_XML}`,
    '  </Viewpoints>',
    '</xrgb>',
    '',
  ].join('\n');
}

// Writes one gallery show into dir, which this run owns (it is emptied first).
export function writeGalleryShow(type: string, dir: string): { nodes: number } {
  const entry = GALLERY.find((g) => g.type === type);
  if (!entry) throw new Error(`no gallery entry ${type}`);
  const shape = entry.shape();
  const name = `E2E ${type}`;
  const channelCount = Math.ceil(shape.channels / 4) * 4;
  const rgbeffects = rgbeffectsXml(modelXml({ shape, name, xlId: `e2e-${gallerySlug(type)}`, pixelSize: 8, startChannel: '1' }));
  const networks = networksXml(channelCount);

  const layout = loadShowLayout(rgbeffects, networks);
  if (layout.skipped.length > 0) throw new Error(`${type}: the viewer skips it: ${layout.skipped.map((s) => s.reason).join('; ')}`);
  const show = buildShow(layout, { storedOffset: (abs) => (abs < channelCount ? abs : -1) });
  if (show.warnings.length > 0) throw new Error(`${type}: the viewer warns: ${show.warnings.join('; ')}`);
  if (show.notStored.length > 0 || show.partlyStored.length > 0) throw new Error(`${type}: channels outside the sequence`);

  // Each node its own colour round the hue circle, in string order, so a
  // light out of place shows as a colour out of place.
  const { count, chan, ncc } = nodeGeometry(layout);
  const frame = new Uint8Array(channelCount);
  for (let i = 0; i < count; i++) hueTo(i / count, 1, frame, chan[i], ncc[i]);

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
  } catch (err) {
    console.error(`e2e/shows.ts failed: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
