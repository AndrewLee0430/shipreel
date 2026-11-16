import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

// Test-only static server for fixtures/sites/<site> on 127.0.0.1 (capture tests never use the internet).
// Special routes: /__status/403 and /__status/503 answer with that status and a small error page; /__hang/<any>
// never answers (a logo or icon that never loads, B7) until the server closes.

export const FIXTURE_SITES_DIR = resolve(
  fileURLToPath(new URL('../../../../fixtures/sites/', import.meta.url)),
);

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.txt': 'text/plain; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
};

export interface FixtureServer {
  readonly origin: string;
  /** Every request received: path and user agent (lets tests check what the crawler sent). */
  readonly requests: { path: string; userAgent: string }[];
  readonly close: () => Promise<void>;
}

export async function startFixtureServer(site: string): Promise<FixtureServer> {
  const root = join(FIXTURE_SITES_DIR, site);
  const requests: { path: string; userAgent: string }[] = [];
  const server = createServer((request, response) => {
    void (async () => {
      const path = decodeURIComponent(new URL(request.url ?? '/', 'http://fixture').pathname);
      requests.push({ path, userAgent: request.headers['user-agent'] ?? '' });
      if (path.startsWith('/__hang/')) {
        return;
      }
      const status = /^\/__status\/(\d{3})$/.exec(path);
      if (status?.[1] !== undefined) {
        const code = Number(status[1]);
        response.writeHead(code, { 'content-type': 'text/html; charset=utf-8' });
        response.end(
          `<!doctype html><title>${String(code)} Error</title><h1>Error ${String(code)}</h1>`,
        );
        return;
      }
      const relative = path.endsWith('/') ? `${path}index.html` : path;
      const file = normalize(join(root, relative));
      if (!file.startsWith(root + sep) && file !== root) {
        response.writeHead(403).end();
        return;
      }
      try {
        const body = await readFile(file);
        response.writeHead(200, {
          'content-type': TYPES[extname(file)] ?? 'application/octet-stream',
        });
        response.end(body);
      } catch {
        response.writeHead(404, { 'content-type': 'text/html; charset=utf-8' });
        response.end('<!doctype html><title>Not found</title><h1>Not found</h1>');
      }
    })();
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${String(port)}`,
    requests,
    close: () =>
      new Promise((done) => {
        server.close(() => {
          done();
        });
        server.closeAllConnections();
      }),
  };
}
