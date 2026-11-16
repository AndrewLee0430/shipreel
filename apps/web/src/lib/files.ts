import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { extname } from 'node:path';
import { Readable } from 'node:stream';

// Serving kit files to the page (UX3.1): byte ranges, so the <video> player can seek (and Safari plays at all).
// Files stream from disk instead of being read into memory. One range per request; multipart ranges are not needed
// by players and get the whole file.

const TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.gif': 'image/gif',
  '.mp4': 'video/mp4',
  '.pdf': 'application/pdf',
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
};

export type ByteRange =
  | { readonly kind: 'whole' }
  | { readonly kind: 'range'; readonly start: number; readonly end: number }
  | { readonly kind: 'unsatisfiable' };

/** Parses a `Range` header for a file of `size` bytes (RFC 9110 §14.1.2; one range, `bytes=` only). */
export function parseRange(header: string | null, size: number): ByteRange {
  if (header === null) {
    return { kind: 'whole' };
  }
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (match === null) {
    // Several ranges or another unit: serve the whole file, which is allowed.
    return { kind: 'whole' };
  }
  const [, first = '', last = ''] = match;
  if (first === '' && last === '') {
    return { kind: 'whole' };
  }
  if (first === '') {
    // A suffix: the last N bytes.
    const length = Number(last);
    if (length === 0 || size === 0) {
      return { kind: 'unsatisfiable' };
    }
    return { kind: 'range', start: Math.max(0, size - length), end: size - 1 };
  }
  const start = Number(first);
  const end = last === '' ? size - 1 : Math.min(Number(last), size - 1);
  if (start >= size || end < start) {
    return { kind: 'unsatisfiable' };
  }
  return { kind: 'range', start, end };
}

/** A file response: 200 for the whole file, 206 for a range, 416 for a range outside the file. */
export async function fileResponse(
  path: string,
  name: string,
  rangeHeader: string | null,
): Promise<Response> {
  const size = (await stat(path)).size;
  const ext = extname(name).toLowerCase();
  const inline = ext === '.png' || ext === '.gif' || ext === '.mp4';
  const headers: Record<string, string> = {
    'content-type': TYPES[ext] ?? 'application/octet-stream',
    'accept-ranges': 'bytes',
    'content-disposition': `${inline ? 'inline' : 'attachment'}; filename="${name.split('/').pop() ?? name}"`,
    'cache-control': 'no-store',
  };
  const range = parseRange(rangeHeader, size);
  if (range.kind === 'unsatisfiable') {
    return new Response(null, {
      status: 416,
      headers: { ...headers, 'content-range': `bytes */${String(size)}` },
    });
  }
  const start = range.kind === 'range' ? range.start : 0;
  const end = range.kind === 'range' ? range.end : size - 1;
  const body =
    size === 0
      ? null
      : (Readable.toWeb(createReadStream(path, { start, end })) as ReadableStream<Uint8Array>);
  return new Response(body, {
    status: range.kind === 'range' ? 206 : 200,
    headers: {
      ...headers,
      'content-length': String(size === 0 ? 0 : end - start + 1),
      ...(range.kind === 'range'
        ? { 'content-range': `bytes ${String(start)}-${String(end)}/${String(size)}` }
        : {}),
    },
  });
}
