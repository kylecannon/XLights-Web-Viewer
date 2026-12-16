// The demo show, made up in the browser when a visitor asks for it: a house,
// a dozen props, a 32 s song synthesised in code and the sequence that
// follows it. Loaded only on that click (app.tsx imports it lazily), and
// opened through the viewer's normal loader as a folder of files in memory.
//
//   demoFiles({ aspect })   the show folder's files, by path
//   demoFolder({ aspect })  those files as a ShowFolder (sources/folder.ts
//                           memoryFolder), made once a visit: opening it again
//                           keeps the settings saved into it
//
// Nothing is fetched and nothing comes from anyone's real show.

import { loadShowLayout } from '../../core/show.ts';
import { fseqV2UncompressedHeader, xsqText } from '../../core/show-writer.ts';
import { memoryFolder } from '../sources/folder.ts';
import type { ShowFolder } from '../sources/folder.ts';
import { demoEffects } from './effects.ts';
import { beatMarks, FRAMES, sectionMarks, STEP_MS } from './score.ts';
import { songWav, synthSong } from './song.ts';
import { CHANNEL_COUNT, HOUSE_FILE, HOUSE_MTL, PROPS, yardFiles } from './yard.ts';

export const DEMO_TITLE = 'Demo show';
export const SONG_FILE = 'demo-beat.wav';
const SOURCE = 'xlights-web-viewer demo show';

export interface DemoOptions {
  aspect: number; // the window's width / height, which picks the camera
  // Frames rendered between pauses (a setTimeout of 0) that let the page
  // paint; 0 for none.
  yieldEvery?: number;
}

const pause = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

export async function demoFiles(o: DemoOptions): Promise<Map<string, Blob>> {
  const yieldEvery = o.yieldEvery ?? 160;
  const breathe = yieldEvery > 0 ? pause : undefined;
  const yard = yardFiles(o.aspect);
  const layout = loadShowLayout(yard.rgbeffects, yard.networks);
  if (layout.skipped.length > 0) throw new Error(`the demo layout skips ${layout.skipped.map((s) => s.name).join(', ')}`);
  const render = demoEffects(layout);

  const head = fseqV2UncompressedHeader({
    channelCount: CHANNEL_COUNT,
    frameCount: FRAMES,
    stepMs: STEP_MS,
    uniqueId: 1765000000000123n,
    mediaFile: SONG_FILE,
    source: SOURCE,
  });
  const fseq = new Uint8Array(head.length + CHANNEL_COUNT * FRAMES);
  fseq.set(head, 0);
  for (let f = 0; f < FRAMES; f++) {
    const at = head.length + f * CHANNEL_COUNT;
    render(f, fseq.subarray(at, at + CHANNEL_COUNT));
    if (breathe && (f + 1) % yieldEvery === 0) await breathe();
  }
  const song = songWav(await synthSong(breathe));

  const xsq = xsqText({
    title: DEMO_TITLE,
    author: 'xlights-web-viewer',
    comment: 'The demo show: made up, with a song synthesised in code.',
    sequenceType: 'Media',
    mediaFile: SONG_FILE,
    stepMs: STEP_MS,
    frames: FRAMES,
    tracks: [
      { name: 'Sections', active: true, marks: sectionMarks() },
      { name: 'Beats', active: false, marks: beatMarks() },
    ],
    models: PROPS.map((p) => p.name),
  });

  const text = (s: string, type: string): Blob => new Blob([s], { type });
  return new Map<string, Blob>([
    ['xlights_rgbeffects.xml', text(yard.rgbeffects, 'application/xml')],
    ['xlights_networks.xml', text(yard.networks, 'application/xml')],
    [`${DEMO_TITLE}.fseq`, new Blob([fseq], { type: 'application/octet-stream' })],
    [`${DEMO_TITLE}.xsq`, text(xsq, 'application/xml')],
    [SONG_FILE, song],
    [HOUSE_FILE, text(yard.obj, 'text/plain')],
    [HOUSE_MTL, text(yard.mtl, 'text/plain')],
    ['xlights-web-viewer.json', text(yard.settings, 'application/json')],
  ]);
}

let made: Promise<ShowFolder> | undefined;

// The camera is fitted to the aspect of the first call; later calls get the
// same folder. One that fails is not kept, so the next call tries again.
export function demoFolder(o: { aspect: number }): Promise<ShowFolder> {
  if (!made) {
    const p = demoFiles({ aspect: o.aspect }).then((files) => memoryFolder(DEMO_TITLE, files));
    made = p;
    p.catch(() => {
      if (made === p) made = undefined;
    });
  }
  return made;
}
