// The demo show (src/web/demo) through the xLights oracle.
//
//   node tools/xlights-oracle/demo.ts
//
// Asks xLights' own model code what it draws for the demo's yard, at 30 of the
// demo's own frames, compares all of it with the viewer
// (test/xlights-oracle.test.ts, on this set in place of the committed one) and,
// when nothing differs, writes a hash of what the viewer draws for each model
// and view object to test/fixtures/demo-oracle.json. The dumps, some 100 MB,
// are thrown away. test/demo-oracle.test.ts makes the hashes again without
// Docker, so a change to the demo or to how the viewer draws it fails there
// until this has asked xLights again.
//
// Needs Docker and the oracle's image, which tools/xlights-oracle/run.sh
// builds (XLWV_ORACLE_IMAGE names another repository, as there).
//
// A dump's frame holds 65,536 channels and the demo has 168,820, so the yard
// goes in parts, each with its start channels moved down to 1. The hashes of
// the parts must be those of the whole yard. The two house meshes are left
// out: they stand at the origin, at their own size, unturned.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import type { Hash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { DmxGeometry } from '../../src/core/dmx/draw.ts';
import { meshPlaces } from '../../src/core/dmx/mesh-files.ts';
import type { LabelFont } from '../../src/core/label-text.ts';
import { nodeChannel } from '../../src/core/geometry/types.ts';
import { buildShow, loadShowLayout } from '../../src/core/show.ts';
import { sceneObjects } from '../../src/core/view-objects.ts';
import { pictureFiles } from '../../src/web/demo/build.ts';
import { demoEffects } from '../../src/web/demo/effects.ts';
import { demoMachines } from '../../src/web/demo/machines.ts';
import { PICTURES } from '../../src/web/demo/pictures.ts';
import { CHANNEL_COUNT } from '../../src/web/demo/plan.ts';
import { FRAMES, STEP_MS } from '../../src/web/demo/song.ts';
import { yardFiles } from '../../src/web/demo/yard.ts';
import { parseObj } from '../../src/web/mesh.ts';

const HERE = import.meta.dirname;
const REPO = path.join(HERE, '..', '..');
const FIXTURES = path.join(REPO, 'test', 'fixtures', 'xlights-oracle');
export const DIGEST_FILE = path.join(REPO, 'test', 'fixtures', 'demo-oracle.json');
const PART_CHANNELS = 1 << 16; // the channels of a dump's frame (dump.cpp)

export interface DemoDigest {
  xlightsCommit: string;
  dumpSources: string; // the oracle's, as run.sh names its image
  layoutSha256: string;
  drawn: Record<string, string>; // by model or view object
}

export interface Frame {
  ms: number;
  data: Uint8Array;
}

const sha256 = (data: string | Uint8Array): string => createHash('sha256').update(data).digest('hex');

export function oracleVersion(): { xlightsCommit: string; dumpSources: string } {
  const lines = ['Dockerfile', 'CMakeLists.txt', 'dump.cpp'].map((f) => `${sha256(fs.readFileSync(path.join(HERE, f)))} ${f}\n`);
  return { xlightsCommit: fs.readFileSync(path.join(HERE, 'XLIGHTS_COMMIT'), 'utf8').trim(), dumpSources: sha256(lines.join('')).slice(0, 12) };
}

// Twenty-four frames spread over the song, then six in a row, where the heads
// and servos move by the time since the frame before.
export function demoFrames(rgbeffects: string, networks: string): Frame[] {
  const layout = loadShowLayout(rgbeffects, networks);
  const lights = demoEffects(layout);
  const machines = demoMachines(layout);
  const at = [...Array.from({ length: 24 }, (_, i) => Math.floor(((i + 0.5) * FRAMES) / 24)), ...Array.from({ length: 6 }, (_, i) => FRAMES - 40 + i)];
  return at.map((f) => {
    const data = new Uint8Array(CHANNEL_COUNT);
    lights(f, data);
    machines(f, data);
    return { ms: f * STEP_MS, data };
  });
}

// Feeds a value to a hash: numbers to a thousandth of a unit, bytes as they
// are, a file by its name alone.
function put(h: Hash, v: unknown): void {
  if (v instanceof Uint8Array) h.update(v);
  else if (typeof v === 'number') h.update(`${Math.round(v * 1000)};`);
  else if (ArrayBuffer.isView(v)) h.update(Int32Array.from(v as unknown as ArrayLike<number>, (x) => Math.round(x * 1000)));
  else if (typeof v === 'string') h.update(`"${v.replace(/^\/(images|layouts)\//, '')}"`);
  else if (typeof v === 'object' && v !== null) {
    for (const [k, x] of Object.entries(v)) {
      h.update(`${k}:`);
      put(h, x);
    }
  } else h.update(`${v};`);
}

let metrics: LabelFont[] | undefined;
const labelFont = (size: number): LabelFont | undefined => {
  metrics ??= (JSON.parse(fs.readFileSync(path.join(REPO, 'src', 'web', 'label-fonts', 'label-font-metrics.json'), 'utf8')) as { fonts: LabelFont[] }).fonts;
  return metrics.find((f) => f.size === size);
};

// A hash of everything the viewer draws for each model and view object of the
// yard, or of a part of it: its nodes' channels counted from its own start,
// its lights, picture, text and background, and at each frame its colours, its
// DMX shapes and where a moving part takes it.
export function drawnHashes(rgbeffects: string, networks: string, meshes: ReadonlyMap<string, string>, frames: readonly Frame[]): Record<string, string> {
  const layout = loadShowLayout(rgbeffects, networks);
  if (layout.skipped.length > 0) throw new Error(`skipped: ${layout.skipped.map((s) => s.name).join(', ')}`);
  const show = buildShow(layout, { storedOffset: (c) => c });
  const px = show.pixels;
  const pictures = new Map(PICTURES.map((paint) => paint()).map((p) => [p.file, p]));
  const bounds = new Map<string, ReturnType<typeof parseObj>['bounds'] | null>();
  const mesh = (file: string): ReturnType<typeof parseObj>['bounds'] | null => {
    if (!bounds.has(file)) {
      const texts = meshPlaces(file).map((p) => ('builtin' in p ? fs.readFileSync(path.join(REPO, 'src', 'web', 'meshobjects', p.builtin), 'utf8') : meshes.get(path.basename(p.show))));
      const text = texts.find((t) => t !== undefined);
      bounds.set(file, text === undefined ? null : parseObj(text).bounds);
    }
    return bounds.get(file) ?? null;
  };

  const hashes = new Map<string, Hash>();
  const of = (name: string): Hash => {
    let h = hashes.get(name);
    if (h === undefined) hashes.set(name, (h = createHash('sha256')));
    return h;
  };
  show.models.forEach((sm, mi) => {
    const h = of(sm.name);
    const vm = layout.models.find((m) => m.name === sm.name)!;
    const [a, b] = [sm.firstLight, sm.firstLight + sm.lightCount];
    put(h, vm.built.nodes.map((n) => nodeChannel(vm.startChannel, n) - vm.startChannel));
    put(h, px.nodeIndex.slice(a, b).map((n) => n - sm.firstNode));
    for (const [per, all] of [[3, px.positions], [1, px.sizePx], [1, px.style]] as const) put(h, all.subarray(a * per, b * per));
    for (const [per, all] of [[3, px.modelCentre], [6, px.modelDisc], [1, px.modelTransparent]] as const) put(h, all.subarray(mi * per, (mi + 1) * per));
  });
  for (const s of show.surfaces) put(of(show.models[s.model].name), [s.surface, s.stringType, s.transparency, s.boxMin, s.boxMax]);
  for (const b of show.backgrounds) put(of(b.name), [b.file, b.vertices, b.brightness, b.alpha]);

  const colours = new Uint8Array(show.nodeCount * 4);
  const g = new DmxGeometry();
  const ready = (file: string): boolean => pictures.has(path.basename(file));
  show.fillDmx(new Uint8Array(CHANNEL_COUNT), g, ready, 0, mesh);
  frames.forEach(({ ms, data }, f) => {
    show.fillColours(data, f, colours);
    show.fillDmx(data, g, ready, ms, mesh);
    for (const sm of show.models) put(of(sm.name), colours.subarray(sm.firstNode * 4, (sm.firstNode + sm.nodeCount) * 4));
    for (const m of g.models) {
      for (const c of [...m.solid, 'then', ...m.transparent]) {
        if (typeof c === 'string') put(of(m.name), c);
        else {
          const { first, ...call } = c;
          put(of(m.name), [call, g.pos.subarray(first * 3, (first + c.count) * 3), g.col.subarray(first * 4, (first + c.count) * 4), g.uv.subarray(first * 2, (first + c.count) * 2)]);
        }
      }
    }
    const mo = show.motion;
    if (mo === null) return;
    let from = 0;
    for (let r = 0; r + 1 < mo.lightRanges.length; r += 2) {
      const sm = show.models.find((m) => m.firstLight === mo.lightRanges[r] && m.lightCount > 0)!;
      put(of(sm.name), mo.lights.subarray(from, (from += mo.lightRanges[r + 1] * 3)));
    }
    mo.surfaceModels.forEach((mi, k) => put(of(show.models[mi].name), mo.surfaceMatrices.subarray(k * 16, k * 16 + 16)));
    mo.backgroundRanks.forEach((rank, k) => put(of(show.backgrounds.find((b) => b.rank === rank)!.name), mo.backgroundPositions.subarray(k * 18, k * 18 + 18)));
  });

  const scene = sceneObjects(layout, {
    labelFont: labelFont(20),
    image: (file) => {
      const p = pictures.get(path.basename(file));
      return p ? { kind: 'image', width: p.width, height: p.height } : { kind: 'none' };
    },
  });
  for (const o of scene.objects) if (o.displayAs !== 'Mesh') put(of(o.name), [o.solid, o.transparent]);
  return Object.fromEntries([...hashes].map(([name, h]) => [name, h.digest('hex').slice(0, 12)]));
}

export function demoDigest(): DemoDigest {
  const yard = yardFiles(0);
  return {
    ...oracleVersion(),
    layoutSha256: sha256(yard.rgbeffects),
    drawn: drawnHashes(yard.rgbeffects, yard.networks, new Map(yard.meshes), demoFrames(yard.rgbeffects, yard.networks)),
  };
}

interface Part {
  name: string;
  rgbeffects: string; // for the viewer; the oracle's has <oracleFrames> too
  frames: Frame[];
}

// The yard cut where the next model's channels no longer fit in a dump's
// frame. The models that follow a moving part, or are chained to another
// model, have to land in one part with it.
function parts(rgbeffects: string, frames: readonly Frame[]): Part[] {
  const text = rgbeffects
    .replace(/<view_object DisplayAs="Mesh"[^>]*\/>/g, '')
    .replace(/(<(?:Static|Motion)Image\d+ Image="|ObjFile=")(?=demo-)/g, '$1/images/')
    .replace(/((?:CustomBkg)?Image=")(?=demo-)/g, '$1/layouts/');
  const open = text.indexOf('>', text.indexOf('<models')) + 1;
  const close = text.indexOf('</models>');
  const models = text.slice(open, close).match(/<model [^>]*\/>|<model [^>]*[^/]>[\s\S]*?<\/model>/g) ?? [];
  const show = buildShow(loadShowLayout(rgbeffects), { storedOffset: (c) => c });
  const nameOf = (m: string): string => /\sname="([^"]*)"/.exec(m)![1];
  const spanOf = (m: string): [number, number] => {
    const sm = show.models.find((x) => x.name === nameOf(m))!;
    return [sm.startChannel, sm.startChannel + sm.channels];
  };
  const cuts: { from: number; models: string[] }[] = [];
  for (const m of models.toSorted((a, b) => spanOf(a)[0] - spanOf(b)[0])) {
    const [from, to] = spanOf(m);
    if (cuts.length === 0 || to > cuts.at(-1)!.from + PART_CHANNELS) cuts.push({ from, models: [] });
    cuts.at(-1)!.models.push(m);
  }
  return cuts.map((cut, k) => {
    const names = new Set(cut.models.map(nameOf));
    for (const m of cut.models) {
      const needs = /MotionParent="([^"]+)"/.exec(m)?.[1] ?? /StartChannel="&gt;([^/:"]+)/.exec(m)?.[1];
      if (needs !== undefined && !names.has(needs)) throw new Error(`${nameOf(m)} is not in one part with ${needs}`);
    }
    const moved = cut.models.map((m) => m.replace(/StartChannel="(\d+)"/, (_, n: string) => `StartChannel="${Number(n) - cut.from}"`));
    const tail = k === 0 ? text.slice(close) : text.slice(close).replace(/<view_object [^>]*\/>/g, '');
    return {
      name: `demo-${k + 1}`,
      rgbeffects: `${text.slice(0, open)}\n${moved.join('\n')}\n${tail}`,
      frames: frames.map((f) => ({ ms: f.ms, data: f.data.slice(cut.from, cut.from + PART_CHANNELS) })),
    };
  });
}

async function main(): Promise<void> {
  const { xlightsCommit, dumpSources } = oracleVersion();
  const image = `${process.env.XLWV_ORACLE_IMAGE ?? 'xlwv-oracle'}:${xlightsCommit.slice(0, 12)}-${dumpSources}`;
  if (spawnSync('docker', ['image', 'inspect', image], { stdio: 'ignore' }).status !== 0) throw new Error(`no image ${image}: tools/xlights-oracle/run.sh builds it`);
  const yard = yardFiles(0);
  const meshes = new Map(yard.meshes);
  const digest = demoDigest();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xlwv-demo-oracle-'));
  try {
    for (const d of ['layouts', 'networks', 'images', 'caps']) fs.mkdirSync(path.join(dir, d));
    fs.copyFileSync(path.join(FIXTURES, 'caps', 'controller-caps.json'), path.join(dir, 'caps', 'controller-caps.json'));
    for (const [file, bytes] of await pictureFiles()) for (const d of ['layouts', 'images']) fs.writeFileSync(path.join(dir, d, file), bytes);
    for (const [file, text] of yard.meshes) fs.writeFileSync(path.join(dir, 'images', file), text);
    const seen: Record<string, string> = {};
    for (const part of parts(yard.rgbeffects, demoFrames(yard.rgbeffects, yard.networks))) {
      Object.assign(seen, drawnHashes(part.rgbeffects, yard.networks, meshes, part.frames));
      const frames = part.frames.map((f) => `<frame ms="${f.ms}"><set ch="1" values="${f.data.join(',')}"/></frame>`);
      const xml = part.rgbeffects.replace('</xrgb>', `<oracleFrames>${frames.join('\n')}</oracleFrames>\n</xrgb>`);
      const [layout, networks] = [path.join(dir, 'layouts', `${part.name}.xml`), path.join(dir, 'networks', `${part.name}.xml`)];
      fs.writeFileSync(layout, xml);
      fs.writeFileSync(networks, yard.networks);
      const out = fs.openSync(path.join(dir, `${part.name}.json`), 'w');
      const mounts = [`${path.dirname(layout)}:/layouts:ro`, `${path.join(dir, 'images')}:/images:ro`, `${networks}:/show/xlights_networks.xml:ro`].flatMap((m) => ['-v', m]);
      const args = ['run', '--rm', '--platform', 'linux/arm64', '--network', 'none', '-e', `XLWV_DUMP_SOURCES=${dumpSources}`, ...mounts];
      const run = spawnSync('docker', [...args, image, `/layouts/${part.name}.xml`, xlightsCommit, sha256(xml), sha256(yard.networks), '/show'], { stdio: ['ignore', out, 'pipe'] });
      fs.closeSync(out);
      if (run.status !== 0) throw new Error(`${part.name}: the dump failed\n${run.stderr.toString().slice(-2000)}`);
      console.log(`${part.name}: dumped`);
    }
    const test = spawnSync(process.execPath, ['--test', path.join(REPO, 'test', 'xlights-oracle.test.ts')], { env: { ...process.env, XLWV_ORACLE_DIR: dir }, encoding: 'utf8', maxBuffer: 1 << 28 });
    if (test.status !== 0) throw new Error(`the viewer does not draw the demo as xLights does:\n${test.stdout.slice(test.stdout.indexOf('failing tests:'))}`);
    console.log(/^ℹ pass \d+/m.exec(test.stdout)?.[0] ?? '');
    const other = Object.keys({ ...seen, ...digest.drawn }).filter((n) => seen[n] !== digest.drawn[n]);
    if (other.length > 0) throw new Error(`the parts are not the yard: ${other.join(', ')}`);
    fs.writeFileSync(DIGEST_FILE, `${JSON.stringify(digest, null, 1)}\n`);
    console.log(`wrote ${path.relative(REPO, DIGEST_FILE)}: ${Object.keys(digest.drawn).length} models and view objects`);
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
}

if (import.meta.main) await main();
