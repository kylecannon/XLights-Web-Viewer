// The browser's ways to hand over a show folder: the folder picker
// (showDirectoryPicker, Chrome and Edge), a folder or files dropped on the
// page, and a plain file input. Touches window only inside the functions.

import type { DirectoryEntryLike, DirectoryHandleLike, EntryLike, FileHandleLike, ShowFolder, WritableDirectoryLike } from './folder.ts';
import { directoryEntryFolder, directoryHandleFolder, filesFolder } from './folder.ts';
import { ShowSourceError } from './catalogue.ts';

type PickerWindow = {
  showDirectoryPicker?: (options?: { mode?: 'read' | 'readwrite'; id?: string }) => Promise<DirectoryHandleLike>;
};

// Whether this browser has the folder picker.
export function canPickFolder(): boolean {
  return typeof (globalThis as PickerWindow).showDirectoryPicker === 'function';
}

function isAbort(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { name?: unknown }).name === 'AbortError';
}

// Asks for a show folder with the browser's folder picker. Undefined when the
// person cancels. Must be called from a user gesture (a click). The folder is
// opened for reading; write access is asked for once, when the settings file
// is first saved (settings-file.ts handleWriter).
export async function pickShowFolder(): Promise<ShowFolder | undefined> {
  const w = globalThis as PickerWindow;
  if (typeof w.showDirectoryPicker !== 'function') {
    throw new ShowSourceError(
      'unsupported',
      'This browser cannot open a folder directly (Chrome and Edge can). Drop the show folder onto the page, or pick a sequence and its files.',
    );
  }
  try {
    const handle = await w.showDirectoryPicker({ mode: 'read', id: 'xlwv-show' });
    return { ...directoryHandleFolder(handle), writable: handle as unknown as WritableDirectoryLike };
  } catch (err) {
    if (isAbort(err)) return undefined;
    throw err;
  }
}

// The parts of DataTransfer and DataTransferItem used here.
export interface DropItemLike {
  kind: string;
  getAsFile(): File | null;
  webkitGetAsEntry?(): EntryLike | null;
  getAsFileSystemHandle?(): Promise<FileHandleLike | DirectoryHandleLike | null>;
}

export interface DropLike {
  items?: ArrayLike<DropItemLike>;
  files?: ArrayLike<File>;
}

interface Captured {
  handle?: Promise<FileHandleLike | DirectoryHandleLike | null | undefined>;
  entry: EntryLike | null;
  file: File | null;
}

// What was dropped, as a show folder: a dropped folder (through
// getAsFileSystemHandle where the browser has it, else webkitGetAsEntry), or
// the loose files dropped. Undefined when nothing usable was dropped.
//
// Call it inside the drop handler, before any await: the browser empties the
// DataTransfer when the handler returns, so every item is captured here,
// synchronously, and only then awaited.
export function takeDrop(dt: DropLike): Promise<ShowFolder | undefined> {
  const captured: Captured[] = [];
  const items = dt.items ? Array.from(dt.items) : [];
  for (const item of items) {
    if (item.kind !== 'file') continue;
    let handle: Captured['handle'];
    try {
      handle = item.getAsFileSystemHandle?.();
    } catch {
      handle = undefined;
    }
    let entry: EntryLike | null = null;
    try {
      entry = item.webkitGetAsEntry?.() ?? null;
    } catch {
      entry = null;
    }
    captured.push({ handle, entry, file: item.getAsFile() });
  }
  if (captured.length === 0 && dt.files) {
    for (const file of Array.from(dt.files)) captured.push({ entry: null, file });
  }
  return finishDrop(captured);
}

async function finishDrop(captured: Captured[]): Promise<ShowFolder | undefined> {
  const folders: ShowFolder[] = [];
  const files: File[] = [];
  for (const c of captured) {
    const handle = c.handle ? await c.handle.catch(() => null) : null;
    if (handle && handle.kind === 'directory') {
      folders.push(directoryHandleFolder(handle));
    } else if (c.entry && c.entry.isDirectory) {
      folders.push(directoryEntryFolder(c.entry as DirectoryEntryLike));
    } else if (c.file) {
      files.push(c.file);
    }
  }
  if (folders.length > 1) {
    throw new ShowSourceError('one-folder', `${folders.length} folders were dropped. Drop one show folder (the one holding xlights_rgbeffects.xml).`);
  }
  if (folders.length === 1) return folders[0];
  return files.length > 0 ? filesFolder(files) : undefined;
}

// Files from <input type=file multiple> (or <input webkitdirectory>).
export function fromFileInput(files: ArrayLike<File>): ShowFolder | undefined {
  return files.length > 0 ? filesFolder(files) : undefined;
}

// Compile-time only: the DOM's own DataTransfer (a drop event's) and FileList
// (an input's) can be passed as they are.
type Accepts<F extends (arg: A) => unknown, A> = F;
export type DomFits = [Accepts<typeof takeDrop, DataTransfer>, Accepts<typeof fromFileInput, FileList>];
