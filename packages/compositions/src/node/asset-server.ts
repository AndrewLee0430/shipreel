import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, relative, resolve, sep } from 'node:path';

// Serves local files over http on 127.0.0.1 so the renderer can load them the same way it loads signed
// storage URLs in production. Supports Range requests (video seeking).

const TYPES: Readonly<Record<string, string>> = {
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.wav': 'audio/wav',
};

export interface AssetServer {
  readonly origin: string;
  /** URL for a file under the served root. */
  readonly urlFor: (path: string) => string;
  readonly close: () => Promise<void>;
}

export async function serveFiles(rootDir: string): Promise<AssetServer> {
  const root = resolve(rootDir);
  const server = createServer((request, response) => {
    void (async () => {
      const path = decodeURIComponent(
        new URL(request.url ?? '/', 'http://assets').pathname,
      ).replace(/^\/+/, '');
      const file = resolve(root, path);
      if (!file.startsWith(root + sep)) {
        response.writeHead(403).end();
        return;
      }
      let size: number;
      try {
        const info = await stat(file);
        if (!info.isFile()) {
          throw new Error('not a file');
        }
        size = info.size;
      } catch {
        response.writeHead(404).end();
        return;
      }
      const type = TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream';
      const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.range ?? '');
      if (range !== null) {
        const start =
          range[1] === '' || range[1] === undefined
            ? Math.max(0, size - Number(range[2]))
            : Number(range[1]);
        const end =
          range[2] === '' || range[2] === undefined || range[1] === ''
            ? size - 1
            : Math.min(size - 1, Number(range[2]));
        if (start > end || start >= size) {
          response.writeHead(416, { 'content-range': `bytes */${String(size)}` }).end();
          return;
        }
        response.writeHead(206, {
          'content-type': type,
          'content-length': String(end - start + 1),
          'content-range': `bytes ${String(start)}-${String(end)}/${String(size)}`,
          'accept-ranges': 'bytes',
        });
        if (request.method === 'HEAD') {
          response.end();
          return;
        }
        createReadStream(file, { start, end }).pipe(response);
        return;
      }
      response.writeHead(200, {
        'content-type': type,
        'content-length': String(size),
        'accept-ranges': 'bytes',
      });
      if (request.method === 'HEAD') {
        response.end();
        return;
      }
      createReadStream(file).pipe(response);
    })();
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as AddressInfo;
  const origin = `http://127.0.0.1:${String(port)}`;
  return {
    origin,
    urlFor: (path) => {
      const rel = relative(root, resolve(path));
      if (rel.startsWith('..')) {
        throw new Error(`${path} is outside the served directory ${root}`);
      }
      return `${origin}/${rel.split(sep).map(encodeURIComponent).join('/')}`;
    },
    close: () =>
      new Promise((done) => {
        server.close(() => {
          done();
        });
        server.closeAllConnections();
      }),
  };
}
