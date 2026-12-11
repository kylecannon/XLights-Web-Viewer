// What the user opened, turned into something the player can load: the
// catalogue of a show folder's sequences, and one sequence opened as it is
// (zstd included) with its layout, networks, .xsq, song, house mesh and a
// resolver for the files those name.

import { openFseq } from '../../core/fseq.ts';
import type { FseqFile, FseqInfo, RandomAccess } from '../../core/fseq.ts';
import { embeddedText } from '../../core/show.ts';
import { children, child, parseXml } from '../../core/xml.ts';
import { decompressEmbedded, zstdBlockDecoder } from '../zstd.ts';
import type { FileResolver, ShowInputs } from '../types.ts';
import type { ShowFolder, SourceFile, WalkedFile } from './folder.ts';
import { MAX_DEPTH, baseName, dirName, findFile, joinPath, nameKey, splitPath, walkFolder } from './folder.ts';

export type SourceErrorCode =
  | 'no-sequences' // the folder holds no .fseq
  | 'not-a-sequence' // the file is not an .fseq
  | 'sequence-too-new' // an fseq major version above 2
  | 'sequence-too-old' // an fseq major version below 1
  | 'unreadable' // the file could not be read
  | 'no-layout' // no xlights_rgbeffects.xml and none embedded
  | 'unsupported' // the browser lacks the way in that was asked for
  | 'one-folder'; // more than one folder dropped

export class ShowSourceError extends Error {
  code: SourceErrorCode;
  constructor(code: SourceErrorCode, message: string) {
    super(message);
    this.name = 'ShowSourceError';
    this.code = code;
  }
}

// Something that does not stop playback but the page should say.
export interface SourceProblem {
  code: 'song-not-found' | 'mesh-not-found' | 'song-guessed' | 'mesh-guessed' | 'layout-unreadable';
  message: string;
}

export type SongMatch =
  | { status: 'found'; path: string; mediaFile: string }
  | { status: 'missing'; mediaFile: string } // the sequence names a song the folder lacks
  | { status: 'none' } // the sequence names no song (an animation)
  | { status: 'unchecked' } // headers not read yet (matchSongs)
  | { status: 'unreadable'; reason: string }; // the header could not be read

export interface SequenceEntry {
  path: string; // relative to the show root
  name: string; // file name
  title: string; // file name without .fseq
  folder: string; // folder relative to the root, '' for the root
  size: number; // bytes
  song: SongMatch;
  info?: Pick<FseqInfo, 'version' | 'frameCount' | 'stepMs' | 'compression'> & { seconds: number };
}

export interface Catalogue {
  folder: ShowFolder;
  files: WalkedFile[]; // every file the walk saw (names only)
  sequences: SequenceEntry[];
  rgbeffects?: string; // path of the root xlights_rgbeffects.xml, when there is one
  networks?: string; // path of the root xlights_networks.xml
}

export interface MeshMatch {
  name: string; // the Mesh view object's name
  objFile: string; // its ObjFile attribute, as saved
  path?: string; // the file found for it, relative to the root
}

// The fields of ShowInputs, with the sequence already opened. `sequence` is
// only a name and size: a sequence on the dev server has no Blob, and its
// frames are read through `fseq` (HTTP ranges or File.slice, zstd through fzstd).
export type SourceShowInputs = Omit<ShowInputs, 'sequence'> & {
  sequence: { name: string; size: number };
  fseq: FseqFile;
  notes: string[]; // the problems' messages, for the status panel
};

export interface OpenedSequence {
  inputs: SourceShowInputs;
  entry: SequenceEntry;
  fseq: FseqFile;
  access: RandomAccess;
  layoutFrom: 'folder' | 'embedded';
  networksFrom: 'folder' | 'embedded' | 'none';
  xsqFrom: 'folder' | 'embedded' | 'none';
  // The files this sequence was opened from, relative to the root: the layout
  // and networks when they came from the folder, and the .xsq beside it.
  layoutPath?: string;
  networksPath?: string;
  xsqPath?: string;
  // The files read from the folder (sequence, layout, networks, .xsq, song),
  // with the size and date each had then: a poll of a folder handle compares
  // with these, so a write while the sequence loads is still seen.
  read: Pick<SourceFile, 'path' | 'size' | 'modified'>[];
  song: SongMatch;
  meshes: MeshMatch[];
  problems: SourceProblem[];
}

const AUDIO_EXT = /\.(mp3|m4a|ogg|oga|wav|aac|flac)$/i;
const CATALOGUE_CONCURRENCY = 6;
// Header reads during the catalogue fetch this much at a time over HTTP: one
// request covers the fixed header, the tables and the 'mf' string.
const HEADER_READ_AHEAD = 64 * 1024;

async function pool<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) await fn(items[next++]);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function rootFile(files: WalkedFile[], name: string): string | undefined {
  const want = nameKey(name);
  return files.find((f) => f.depth === 0 && nameKey(f.name) === want)?.path;
}

// ------------------------------------------------------------------ matching

// Where a file a sequence or layout names (often an absolute path on the
// machine that saved it) is in this folder, or undefined.
// Follows the order of src-core/utils/FileUtils.cpp:308 FixFileImpl: a relative
// path against the show folder; then the file name in the show folder; then the
// part of the path after the show folder's own name; then (FixFile searches the
// show folder's direct subfolders) the file name anywhere the walk reached,
// shallowest first. Names compare without case.
export async function matchPath(cat: Pick<Catalogue, 'folder' | 'files'>, saved: string, within?: (f: WalkedFile) => boolean): Promise<string | undefined> {
  if (saved.trim() === '') return undefined;
  const rooted = /^([A-Za-z]:)?[\\/]/.test(saved) || /^[A-Za-z]:/.test(saved);
  if (!rooted) {
    const rel = await findFile(cat.folder, saved);
    if (rel) return rel.path;
  }
  const want = nameKey(baseName(saved));
  const ok = within ?? ((): boolean => true);
  const inRoot = cat.files.find((f) => f.depth === 0 && nameKey(f.name) === want && ok(f));
  if (inRoot) return inRoot.path;
  if (cat.folder.name !== '') {
    const parts = splitPath(saved.replace(/^[A-Za-z]:/, '')) ?? [];
    const at = parts.findIndex((p) => nameKey(p) === nameKey(cat.folder.name));
    if (at >= 0 && at < parts.length - 1) {
      const rel = await findFile(cat.folder, parts.slice(at + 1).join('/'));
      if (rel) return rel.path;
    }
  }
  const anywhere = cat.files.filter((f) => nameKey(f.name) === want && ok(f)).sort((a, b) => a.depth - b.depth);
  return anywhere[0]?.path;
}

async function songFor(cat: Pick<Catalogue, 'folder' | 'files'>, mediaFile: string | undefined): Promise<SongMatch> {
  if (mediaFile === undefined || mediaFile.trim() === '') return { status: 'none' };
  const path = await matchPath(cat, mediaFile);
  return path ? { status: 'found', path, mediaFile } : { status: 'missing', mediaFile };
}

// ------------------------------------------------------------------ opening an .fseq

function readVersion(bytes: Uint8Array): { major: number; minor: number } | undefined {
  if (bytes.length < 8) return undefined;
  const id = bytes[0];
  if ((id !== 0x50 && id !== 0x46 && id !== 0x45) || bytes[1] !== 0x53 || bytes[2] !== 0x45 || bytes[3] !== 0x51) return undefined;
  if (id === 0x45) return { major: 2, minor: 0 }; // ESEQ
  return { major: bytes[7], minor: bytes[6] };
}

// openFseq with errors a person can act on. xLights reads fseq 1.x and 2.x
// (src-core/render/FSEQFile.cpp:243 FSEQFile::openFSEQFile).
export async function openSequenceFile(name: string, access: RandomAccess): Promise<FseqFile> {
  let head: Uint8Array;
  try {
    head = await access.read(0, Math.min(8, access.size));
  } catch (err) {
    throw new ShowSourceError('unreadable', `${name} could not be read: ${errorText(err)}`);
  }
  const v = readVersion(head);
  if (!v) throw new ShowSourceError('not-a-sequence', `${name} is not an xLights sequence (.fseq): its first bytes are not PSEQ.`);
  if (v.major > 2) {
    throw new ShowSourceError(
      'sequence-too-new',
      `${name} is fseq version ${v.major}.${v.minor}, newer than this viewer reads (1.x and 2.x). Save it from xLights as fseq version 2.`,
    );
  }
  if (v.major < 1) {
    throw new ShowSourceError('sequence-too-old', `${name} is fseq version ${v.major}.${v.minor}, older than any xLights writes; render it again in xLights.`);
  }
  try {
    return await openFseq(access, zstdBlockDecoder);
  } catch (err) {
    throw new ShowSourceError('unreadable', `${name} could not be opened: ${errorText(err)}`);
  }
}

// ------------------------------------------------------------------ the catalogue

export interface CatalogueOptions {
  songs?: boolean; // read each sequence's header for its song (default true)
}

// The sequences in a show folder: every .fseq the walk reaches (Backup,
// RenderCache and dot-folders skipped, at most 4 folders deep), with name, size
// and folder. With songs (the default) each header is read for the song it
// names and that song is looked for; matchSongs does that step separately.
export async function catalogueShow(folder: ShowFolder, options: CatalogueOptions = {}): Promise<Catalogue> {
  const files = await walkFolder(folder);
  const seqFiles = files.filter((f) => /\.fseq$/i.test(f.name));
  const sequences: SequenceEntry[] = [];
  await pool(seqFiles, CATALOGUE_CONCURRENCY, async (f) => {
    const sf = await folder.file(f.path);
    if (!sf) return; // vanished between the listing and now
    sequences.push({
      path: f.path,
      name: f.name,
      title: f.name.replace(/\.fseq$/i, ''),
      folder: f.dir,
      size: sf.size,
      song: { status: 'unchecked' },
    });
  });
  sequences.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const cat: Catalogue = {
    folder,
    files,
    sequences,
    rgbeffects: rootFile(files, 'xlights_rgbeffects.xml'),
    networks: rootFile(files, 'xlights_networks.xml'),
  };
  if (sequences.length === 0) {
    const where = folder.name !== '' ? `"${folder.name}"` : 'this folder';
    throw new ShowSourceError(
      'no-sequences',
      `No sequences (.fseq) found in ${where} or the folders under it (up to ${MAX_DEPTH} deep; Backup and RenderCache are not searched). Render a sequence in xLights first, or open the show folder itself.`,
    );
  }
  if (options.songs !== false) await matchSongs(cat);
  return cat;
}

// Reads each sequence's header (a few KB) for the song it names and looks
// for that song. Entries are updated in place; onEach fires as each is done.
export async function matchSongs(cat: Catalogue, onEach?: (e: SequenceEntry) => void): Promise<void> {
  await pool(cat.sequences, CATALOGUE_CONCURRENCY, async (e) => {
    try {
      const sf = await cat.folder.file(e.path);
      if (!sf) throw new Error('the file is gone');
      const f = await openSequenceFile(e.name, sf.access(HEADER_READ_AHEAD));
      e.info = {
        version: f.info.version,
        frameCount: f.info.frameCount,
        stepMs: f.info.stepMs,
        compression: f.info.compression,
        seconds: (f.info.frameCount * f.info.stepMs) / 1000,
      };
      e.song = await songFor(cat, f.info.mediaFile);
    } catch (err) {
      e.song = { status: 'unreadable', reason: errorText(err) };
    }
    onEach?.(e);
  });
}

// ------------------------------------------------------------------ opening one sequence

function blobOf(text: string): Blob {
  return new Blob([text], { type: 'application/xml' });
}

async function embedded(fseq: FseqFile, code: string): Promise<string | undefined> {
  const e = await embeddedText(fseq, code, decompressEmbedded);
  return e.kind === 'text' ? e.text : undefined;
}

// The root element's name of an XML file, from its first 4 KB.
async function xmlRoot(sf: SourceFile): Promise<string | undefined> {
  const head = new TextDecoder().decode(await sf.access().read(0, Math.min(4096, sf.size)));
  const body = head.replace(/<\?[\s\S]*?\?>/g, '').replace(/<!--[\s\S]*?-->/g, '').replace(/<![^>]*>/g, '');
  return /<([A-Za-z_][\w.-]*)/.exec(body)?.[1];
}

// Loose picked files carry no folder names, so the layout and networks are
// known by their root element, as the slice-1 page did.
async function sniffXml(cat: Catalogue): Promise<{ rgbeffects?: string; networks?: string }> {
  const out: { rgbeffects?: string; networks?: string } = {};
  for (const f of cat.files) {
    if (!/\.xml$/i.test(f.name) || (out.rgbeffects && out.networks)) continue;
    const sf = await cat.folder.file(f.path);
    if (!sf) continue;
    const root = await xmlRoot(sf).catch(() => undefined);
    if (root === 'xrgb' && !out.rgbeffects) out.rgbeffects = f.path;
    else if (root === 'Networks' && !out.networks) out.networks = f.path;
  }
  return out;
}

// The layout's Mesh view objects with their .obj files.
// port of src-core/XmlSerializer/XmlDeserializingObjectFactory.cpp:147 (Mesh: ObjFile through FixFile)
// and :58 DeserializeBaseObjectAttributes (Active="0" objects are not shown).
export function meshObjects(rgbeffectsXml: string): { name: string; objFile: string }[] {
  const root = parseXml(rgbeffectsXml);
  const vos = child(root, 'view_objects');
  if (!vos) return [];
  const out: { name: string; objFile: string }[] = [];
  for (const e of children(vos, 'view_object')) {
    if (e.attrs.DisplayAs !== 'Mesh' || e.attrs.Active === '0' || (e.attrs.name ?? '') === '') continue;
    out.push({ name: e.attrs.name ?? '', objFile: e.attrs.ObjFile ?? '' });
  }
  return out;
}

// Resolves a path relative to the show root, then relative to each mesh's
// folder (an .obj names its .mtl, and the .mtl its textures, relative to
// itself), then, for a bare file name, the name anywhere the walk reached.
// Names compare without case. Blobs are fetched once per path.
export function showResolver(cat: Pick<Catalogue, 'folder' | 'files'>, extraDirs: string[] = []): FileResolver {
  const cache = new Map<string, Promise<Blob | undefined>>();
  const find = async (rel: string): Promise<Blob | undefined> => {
    const parts = splitPath(rel);
    if (!parts || parts.length === 0) return undefined;
    let sf = await findFile(cat.folder, parts.join('/'));
    for (const d of extraDirs) {
      if (sf) break;
      sf = await findFile(cat.folder, joinPath(d, parts.join('/')));
    }
    if (!sf && parts.length === 1) {
      const want = nameKey(parts[0]);
      const hit = cat.files.filter((f) => nameKey(f.name) === want).sort((a, b) => a.depth - b.depth)[0];
      if (hit) sf = await cat.folder.file(hit.path);
    }
    return sf ? sf.blob() : undefined;
  };
  return (rel) => {
    const key = nameKey(rel.replace(/\\/g, '/'));
    let p = cache.get(key);
    if (!p) {
      p = find(rel);
      p.catch(() => cache.delete(key));
      cache.set(key, p);
    }
    return p;
  };
}

// Opens one sequence of the catalogue as it is. The layout and networks come
// from the folder's own xlights_rgbeffects.xml and xlights_networks.xml (the
// current layout) when it has them, else from the copies embedded in the
// .fseq; the .xsq from beside the sequence, else the embedded copy. The song
// is the one the sequence's 'mf' header names, matched by file name; the house
// mesh is the layout's Mesh view object's ObjFile, matched the same way.
export async function openSequence(cat: Catalogue, which: SequenceEntry | string): Promise<OpenedSequence> {
  const entry = typeof which === 'string' ? cat.sequences.find((s) => s.path === which) : which;
  if (!entry) throw new ShowSourceError('not-a-sequence', `${typeof which === 'string' ? which : ''} is not in this show's sequences.`);
  const sf = await cat.folder.file(entry.path);
  if (!sf) throw new ShowSourceError('unreadable', `${entry.name} is no longer in the folder.`);
  // Rendered again since the folder was listed: the list shows the size now.
  entry.size = sf.size;
  const read: OpenedSequence['read'] = [sf];
  const access = sf.access();
  const fseq = await openSequenceFile(entry.name, access);
  const problems: SourceProblem[] = [];

  // Layout and networks.
  let rgbPath = cat.rgbeffects;
  let netPath = cat.networks;
  if (cat.folder.kind === 'files' && (!rgbPath || !netPath)) {
    const sniffed = await sniffXml(cat);
    rgbPath ??= sniffed.rgbeffects;
    netPath ??= sniffed.networks;
  }
  let rgbText: string | undefined;
  let layoutFrom: OpenedSequence['layoutFrom'] = 'folder';
  let layoutPath: string | undefined;
  let networksPath: string | undefined;
  if (rgbPath) {
    const f = await cat.folder.file(rgbPath);
    if (f) {
      rgbText = await (await f.blob()).text();
      layoutPath = f.path;
      read.push(f);
    }
  }
  if (rgbText === undefined) {
    rgbText = await embedded(fseq, 'XR');
    layoutFrom = 'embedded';
  }
  if (rgbText === undefined) {
    throw new ShowSourceError(
      'no-layout',
      `${entry.name} carries no layout and there is no xlights_rgbeffects.xml beside it. Open the show folder, or pick xlights_rgbeffects.xml with the sequence.`,
    );
  }
  let netText: string | undefined;
  let networksFrom: OpenedSequence['networksFrom'] = 'none';
  if (netPath) {
    const f = await cat.folder.file(netPath);
    if (f) {
      netText = await (await f.blob()).text();
      networksFrom = 'folder';
      networksPath = f.path;
      read.push(f);
    }
  }
  if (netText === undefined) {
    netText = await embedded(fseq, 'XN');
    if (netText !== undefined) networksFrom = 'embedded';
  }

  // The .xsq: beside the sequence, else the same name anywhere, else embedded.
  let xsq: Blob | undefined;
  let xsqFrom: OpenedSequence['xsqFrom'] = 'none';
  const xsqName = `${entry.title}.xsq`;
  const xsqFile =
    (await findFile(cat.folder, joinPath(entry.folder, xsqName))) ??
    (await (async () => {
      const p = cat.files.filter((f) => nameKey(f.name) === nameKey(xsqName)).sort((a, b) => a.depth - b.depth)[0];
      return p ? cat.folder.file(p.path) : undefined;
    })());
  if (xsqFile) {
    xsq = await xsqFile.blob();
    xsqFrom = 'folder';
    read.push(xsqFile);
  } else {
    const t = await embedded(fseq, 'XS');
    if (t !== undefined) {
      xsq = blobOf(t);
      xsqFrom = 'embedded';
    }
  }

  // The song.
  let song = await songFor(cat, fseq.info.mediaFile);
  const audioFiles = cat.files.filter((f) => AUDIO_EXT.test(f.name));
  if (song.status !== 'found' && cat.folder.kind === 'files' && audioFiles.length === 1) {
    // Loose files: the one song picked is the song, whatever its name.
    const named = song.status === 'missing' ? song.mediaFile : '';
    problems.push({
      code: 'song-guessed',
      message: named !== '' ? `Playing ${audioFiles[0].name}; the sequence names ${baseName(named)}.` : `Playing ${audioFiles[0].name}; the sequence names no song.`,
    });
    song = { status: 'found', path: audioFiles[0].path, mediaFile: named };
  }
  let audio: Blob | undefined;
  if (song.status === 'found') {
    const f = await cat.folder.file(song.path);
    if (f) {
      audio = await f.blob();
      read.push(f);
    }
  } else if (song.status === 'missing') {
    problems.push({
      code: 'song-not-found',
      message: `Song not found: the sequence plays ${baseName(song.mediaFile)}, which is not in this folder${cat.folder.kind === 'files' ? ' or among the picked files' : ''}. It plays silently.`,
    });
  }
  entry.song = song;

  // The house mesh.
  const meshes: MeshMatch[] = [];
  let objects: { name: string; objFile: string }[] = [];
  try {
    objects = meshObjects(rgbText);
  } catch (err) {
    problems.push({ code: 'layout-unreadable', message: `The layout could not be read for its mesh: ${errorText(err)}` });
  }
  const objFiles = cat.files.filter((f) => /\.obj$/i.test(f.name));
  for (const o of objects) {
    let path = await matchPath(cat, o.objFile, (f) => /\.obj$/i.test(f.name));
    if (!path && cat.folder.kind === 'files' && objFiles.length === 1) {
      path = objFiles[0].path;
      problems.push({ code: 'mesh-guessed', message: `Mesh "${o.name}": using ${objFiles[0].name}; the layout names ${baseName(o.objFile)}.` });
    }
    meshes.push(path ? { ...o, path } : { ...o });
    if (!path) {
      problems.push({
        code: 'mesh-not-found',
        message: `Mesh not found: "${o.name}" needs ${baseName(o.objFile) || 'an .obj file'}, which is not in this folder${cat.folder.kind === 'files' ? ' or among the picked files' : ''}. The house is not drawn.`,
      });
    }
  }
  const meshDirs = [...new Set(meshes.filter((m) => m.path !== undefined).map((m) => dirName(m.path as string)))];
  // The mesh files themselves resolve by the name the layout saves, wherever they were found.
  const base = showResolver(cat, meshDirs);
  const resolve: FileResolver = async (rel) => {
    const m = meshes.find((x) => x.path !== undefined && nameKey(baseName(x.objFile)) === nameKey(baseName(rel)));
    if (m && nameKey(baseName(rel)) !== '') {
      const direct = await base(rel);
      if (direct) return direct;
      return base(m.path as string);
    }
    return base(rel);
  };

  const inputs: SourceShowInputs = {
    sequence: { name: entry.name, size: entry.size },
    fseq,
    rgbeffects: blobOf(rgbText),
    networks: netText !== undefined ? blobOf(netText) : undefined,
    xsq,
    audio,
    resolve,
    label: entry.title,
    notes: problems.map((p) => p.message),
  };
  return {
    inputs,
    entry,
    fseq,
    access,
    layoutFrom,
    networksFrom,
    xsqFrom,
    layoutPath,
    networksPath,
    xsqPath: xsqFile?.path,
    read,
    song,
    meshes,
    problems,
  };
}
