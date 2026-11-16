import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { fileResponse, parseRange } from './files';

// The kit file route answers byte ranges (UX3.1), so the page's <video> can seek.

describe('parseRange', () => {
  it('reads one bytes range, a suffix and an open end; anything else is the whole file', () => {
    expect(parseRange(null, 1000)).toEqual({ kind: 'whole' });
    expect(parseRange('bytes=0-99', 1000)).toEqual({ kind: 'range', start: 0, end: 99 });
    expect(parseRange('bytes=900-', 1000)).toEqual({ kind: 'range', start: 900, end: 999 });
    expect(parseRange('bytes=-100', 1000)).toEqual({ kind: 'range', start: 900, end: 999 });
    expect(parseRange('bytes=990-5000', 1000)).toEqual({ kind: 'range', start: 990, end: 999 });
    expect(parseRange('bytes=0-1,5-6', 1000)).toEqual({ kind: 'whole' });
    expect(parseRange('items=0-1', 1000)).toEqual({ kind: 'whole' });
    expect(parseRange('bytes=1000-', 1000)).toEqual({ kind: 'unsatisfiable' });
    expect(parseRange('bytes=50-10', 1000)).toEqual({ kind: 'unsatisfiable' });
    expect(parseRange('bytes=-0', 1000)).toEqual({ kind: 'unsatisfiable' });
  });
});

describe('fileResponse', () => {
  it('answers a range with 206 and the bytes asked for, the rest with 200 or 416', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'shipreel-files-'));
    const path = join(dir, 'video-16x9-en-abc.mp4');
    const bytes = Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 256));
    await writeFile(path, bytes);

    const part = await fileResponse(path, 'video-16x9-en-abc.mp4', 'bytes=0-99');
    expect(part.status).toBe(206);
    expect(part.headers.get('accept-ranges')).toBe('bytes');
    expect(part.headers.get('content-range')).toBe('bytes 0-99/1000');
    expect(part.headers.get('content-length')).toBe('100');
    expect(part.headers.get('content-type')).toBe('video/mp4');
    expect(Buffer.from(await part.arrayBuffer())).toEqual(bytes.subarray(0, 100));

    const tail = await fileResponse(path, 'video-16x9-en-abc.mp4', 'bytes=-10');
    expect(Buffer.from(await tail.arrayBuffer())).toEqual(bytes.subarray(990));

    const whole = await fileResponse(path, 'video-16x9-en-abc.mp4', null);
    expect(whole.status).toBe(200);
    expect(whole.headers.get('accept-ranges')).toBe('bytes');
    expect(whole.headers.get('content-length')).toBe('1000');
    expect((await whole.arrayBuffer()).byteLength).toBe(1000);

    const outside = await fileResponse(path, 'video-16x9-en-abc.mp4', 'bytes=2000-');
    expect(outside.status).toBe(416);
    expect(outside.headers.get('content-range')).toBe('bytes */1000');

    const post = await fileResponse(path, 'copy-x-en.txt', null);
    expect(post.headers.get('content-disposition')).toBe('attachment; filename="copy-x-en.txt"');
  });
});
