// A zlib stream inflated by the browser: a mesh pack (mesh-unpack.ts), a
// Label font's atlas (label-fonts.ts). Rejects one that is damaged or cut
// short.
export async function inflate(z: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([z.slice()]).stream().pipeThrough(new DecompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
