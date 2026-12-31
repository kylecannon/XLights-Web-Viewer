// Writes the demo show to disk as a show folder xLights opens.
//
//   node tools/demo-show.ts --out <new folder>
//
// The files are the ones the page makes (src/web/demo), with two additions for
// xLights:
//
//   - The sequence has no effects, only timing tracks, so a Render All would
//     leave it dark. The .xsq therefore names a copy of the lights (LIGHTS_FILE)
//     as a data layer under the effects, which xLights draws again at each
//     render.
//   - The preview opens on DefaultCamera3D: the Yard camera, fitted to a 4:3
//     window as the others are here.
//
// xLights keeps the .fseq's lights on opening only while its channels and
// frames are the ones the networks file and the .xsq ask for
// (src-ui-wx/import_export/SeqFileUtilities.cpp OpenSequence).

import fs from 'node:fs';
import path from 'node:path';

import { makeHere } from '../src/web/demo/build.ts';
import { DEMO_TITLE, demoFiles } from '../src/web/demo/index.ts';

export const LIGHTS_FILE = `${DEMO_TITLE} lights.iseq`; // xLights' name for a sequence imported as a data layer
const ASPECT = 4 / 3;

function changed(text: string, from: string | RegExp, to: string): string {
  const out = text.replace(from, () => to);
  if (out === text) throw new Error(`the demo's files no longer have ${from}`);
  return out;
}

// port of src-core/render/SequenceFile.cpp:1466 (DataLayers): the effects'
// own layer, then the ones under it. data: the file, as xLights saves it, with
// its whole path; one that has moved is found by its name in the show folder.
export function withLightsLayer(xsq: string, data: string, frames: number, channels: number): string {
  const attr = data.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
  const layer = (numbers: string, file: string, source: string, name: string): string => `    <DataLayer lor_params="0" channel_offset="0" ${numbers} data="${file}" source="${source}" name="${name}"/>`;
  return changed(
    xsq,
    '  <DataLayers/>',
    ['  <DataLayers>', layer('num_channels="0" num_frames="0"', '&lt;rendered: erase-mode&gt;','&lt;auto-generated&gt;', 'Nutcracker'), layer(`num_channels="${channels}" num_frames="${frames}"`, attr, attr, 'Demo lights'), '  </DataLayers>'].join('\n'),
  );
}

// port of src-core/render/ViewpointMgr.cpp:271 Save: the default camera's name
// is DEFAULT3D.
export function withDefaultCamera(rgbeffects: string): string {
  const yard = /<Camera name="Yard"([^>]*)\/>/.exec(rgbeffects);
  if (!yard) throw new Error('the demo has no Yard camera');
  return changed(rgbeffects, '</Viewpoints>', `  <DefaultCamera3D name="DEFAULT3D"${yard[1]}/>\n  </Viewpoints>`);
}

// The folder must be new or empty: xLights saves into a show folder, and what
// it saved there is not this tool's to replace.
export async function writeDemoShow(out: string, make = makeHere): Promise<{ files: number; bytes: number }> {
  const dir = path.resolve(out);
  if (fs.existsSync(dir) && fs.readdirSync(dir).length > 0) throw new Error(`${dir} is not empty`);
  const files = await demoFiles({ aspect: ASPECT, make, readSong: async (url) => new Blob([await fs.promises.readFile(url)]) });
  const fseq = files.get(`${DEMO_TITLE}.fseq`)!;
  const head = new DataView(await fseq.slice(0, 20).arrayBuffer());
  const edit = async (name: string, by: (text: string) => string): Promise<void> => void files.set(name, new Blob([by(await files.get(name)!.text())]));
  await edit(`${DEMO_TITLE}.xsq`, (t) => withLightsLayer(t, path.join(dir, LIGHTS_FILE), head.getUint32(14, true), head.getUint32(10, true)));
  await edit('xlights_rgbeffects.xml', withDefaultCamera);
  files.set(LIGHTS_FILE, fseq);
  fs.mkdirSync(dir, { recursive: true });
  let bytes = 0;
  for (const [name, blob] of files) {
    fs.writeFileSync(path.join(dir, name), new Uint8Array(await blob.arrayBuffer()));
    bytes += blob.size;
  }
  return { files: files.size, bytes };
}

if (import.meta.main) {
  try {
    const i = process.argv.indexOf('--out');
    const out = i > 0 ? process.argv[i + 1] : undefined;
    if (!out) throw new Error('usage: node tools/demo-show.ts --out <new folder>');
    const { files, bytes } = await writeDemoShow(out);
    console.log(`${path.resolve(out)}: ${files} files, ${(bytes / 1e6).toFixed(1)} MB. In xLights, choose it as the show folder and open "${DEMO_TITLE}.xsq".`);
  } catch (err) {
    console.error(`demo-show failed: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
