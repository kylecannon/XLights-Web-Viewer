// One show's pictures. Each file is decoded once in a load (src/web/picture.ts
// decodeAsStored), however many models, view objects and materials name it:
// they get the same bitmap, by which the renderer shares one texture among
// them. The renderer keeps the bitmaps to draw from again after a lost
// context, so those live as long as the show does, and close() frees them
// when another show takes its place (src/web/player.ts).

import { decodeAsStored } from './picture.ts';

export class ShowPictures {
  private readonly find: (path: string) => Promise<Blob | undefined>;
  private readonly decode: (file: Blob) => Promise<ImageBitmap>;
  private readonly files = new Map<string, Promise<Blob | undefined>>();
  private readonly bitmaps = new Map<Blob, Promise<ImageBitmap>>();

  // find: the file at a path as the layout names it, the same Blob for the
  // same file (src/web/sources/catalogue.ts showResolver); undefined when
  // there is none, rejected when it cannot be opened.
  constructor(find: (path: string) => Promise<Blob | undefined>, decode: (file: Blob) => Promise<ImageBitmap> = decodeAsStored) {
    this.find = find;
    this.decode = decode;
  }

  // The file a path names, looked up once.
  file(path: string): Promise<Blob | undefined> {
    let f = this.files.get(path);
    if (!f) this.files.set(path, (f = this.find(path)));
    return f;
  }

  // The file's bitmap, for the renderer to keep: the same one each time.
  bitmap(file: Blob): Promise<ImageBitmap> {
    let b = this.bitmaps.get(file);
    if (!b) this.bitmaps.set(file, (b = this.decode(file)));
    return b;
  }

  // What read makes of the file's bitmap, which is closed after it unless
  // bitmap() has handed it out.
  async read<T>(file: Blob, read: (b: ImageBitmap) => T): Promise<T> {
    const kept = this.bitmaps.get(file);
    if (kept) return read(await kept);
    const b = await this.decode(file);
    try {
      return read(b);
    } finally {
      b.close();
    }
  }

  // Frees every bitmap, one still being decoded when it is done.
  close(): void {
    for (const b of this.bitmaps.values()) b.then((x) => x.close(), () => undefined);
    this.bitmaps.clear();
    this.files.clear();
  }
}
