// Test-only: a FileSystemDirectoryHandle-like view of a folder on disk, so the
// browser's folder code (src/web/sources) runs over a real show folder in Node.
// Files come from fs.openAsBlob, which reads only the slices asked for.
import fs from 'node:fs';
import path from 'node:path';
import type { DirectoryHandleLike, FileHandleLike } from '../../src/web/sources/folder.ts';

export interface HandleStats {
  listings: number; // values() calls
  getFile: number; // files opened (getFile calls)
}

function notFound(name: string): Error {
  return new DOMException(`${name} not found`, 'NotFoundError');
}

function fileHandle(p: string, stats: HandleStats): FileHandleLike {
  const name = path.basename(p);
  return {
    kind: 'file',
    name,
    async getFile(): Promise<File> {
      stats.getFile++;
      const blob = await fs.openAsBlob(p);
      return Object.assign(blob, { name, lastModified: 0, webkitRelativePath: '' }) as unknown as File;
    },
  };
}

export function nodeDirectoryHandle(dir: string, stats: HandleStats = { listings: 0, getFile: 0 }): DirectoryHandleLike {
  const name = path.basename(dir);
  return {
    kind: 'directory',
    name,
    async *values() {
      stats.listings++;
      for (const e of await fs.promises.readdir(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) yield nodeDirectoryHandle(p, stats);
        else if (e.isFile()) yield fileHandle(p, stats);
      }
    },
    async getDirectoryHandle(child: string) {
      const p = path.join(dir, child);
      const st = await fs.promises.stat(p).catch(() => undefined);
      if (!st) throw notFound(child);
      if (!st.isDirectory()) throw new DOMException(`${child} is not a folder`, 'TypeMismatchError');
      return nodeDirectoryHandle(p, stats);
    },
    async getFileHandle(child: string) {
      const p = path.join(dir, child);
      const st = await fs.promises.stat(p).catch(() => undefined);
      if (!st) throw notFound(child);
      if (!st.isFile()) throw new DOMException(`${child} is not a file`, 'TypeMismatchError');
      return fileHandle(p, stats);
    },
  };
}
