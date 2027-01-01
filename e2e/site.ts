// The preview server's files through a server of a test's own, for answers the
// preview server does not give: a song sent part way, or a 404 that the
// browser keeps, as it does one from the deployed site. Requests answered by
// page.route never reach the browser's cache.

import http from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { buffer } from 'node:stream/consumers';

export interface Site {
  url: string;
  close(): void;
}

export interface Answer {
  path: string;
  body: Buffer; // gzipped when the preview server sent it so: scripts and styles, never the song
  headers: http.OutgoingHttpHeaders; // the preview server's own, those of src/web/public/_headers included
}

// `send` answers a request itself and says so, or leaves it to be answered as
// the preview server did.
export async function siteThrough(base: string, send: (a: Answer, res: ServerResponse) => boolean | Promise<boolean>): Promise<Site> {
  // Always that server, whatever host the request's path names.
  const { hostname, port: at } = new URL(base);
  const server = http.createServer(async (req, res) => {
    // As the browser asks, so scripts and styles pass through gzipped.
    const headersSent = { 'accept-encoding': req.headers['accept-encoding'] ?? 'identity' };
    const from = await new Promise<IncomingMessage>((ok, no) => void http.get({ hostname, port: at, path: req.url, headers: headersSent }, ok).on('error', no));
    const body = await buffer(from);
    const { 'content-encoding': packed, ...rest } = from.headers;
    const kept = Object.entries(rest).filter(([k]) => !/^(connection|keep-alive|transfer-encoding|content-length|date)$/.test(k));
    const headers = { ...Object.fromEntries(kept), 'content-length': String(body.length) };
    if (await send({ path: req.url ?? '/', body, headers }, res)) return;
    res.writeHead(from.statusCode ?? 500, packed ? { ...headers, 'content-encoding': packed } : headers);
    res.end(body);
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const { port } = server.address() as { port: number };
  return { url: `http://127.0.0.1:${port}/`, close: () => void (server.closeAllConnections(), server.close()) };
}
