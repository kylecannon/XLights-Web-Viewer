// RandomAccess over a local file, for Node scripts and tests.
import fs from 'node:fs';
import type { RandomAccess } from '../core/fseq.ts';

export interface FileAccess extends RandomAccess {
  path: string;
  close(): Promise<void>;
}

export async function openFileAccess(filePath: string): Promise<FileAccess> {
  const fh = await fs.promises.open(filePath, 'r');
  let size: number;
  try {
    size = (await fh.stat()).size;
  } catch (e) {
    await fh.close();
    throw e;
  }
  let closed = false;
  return {
    path: filePath,
    size,
    // Reads up to `length` bytes; fewer only at the end of the file.
    async read(offset: number, length: number): Promise<Uint8Array> {
      if (closed) {
        throw new Error(`read after close: ${filePath}`);
      }
      const want = Math.max(0, Math.min(length, size - offset));
      const buf = new Uint8Array(want);
      let got = 0;
      while (got < want) {
        const { bytesRead } = await fh.read(buf, got, want - got, offset + got);
        if (bytesRead === 0) {
          break;
        }
        got += bytesRead;
      }
      return got === want ? buf : buf.subarray(0, got);
    },
    async close(): Promise<void> {
      if (!closed) {
        closed = true;
        await fh.close();
      }
    },
  };
}
