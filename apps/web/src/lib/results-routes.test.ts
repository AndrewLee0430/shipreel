import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { unzipSync } from 'fflate';
import { afterEach, describe, expect, it, vi } from 'vitest';

// The results page's routes (S7-W2) with the job module stubbed: POST /api/kits/:id/edits checks the body and answers
// 202 with the new version (400 for a change the page never sends, 404 for an unknown kit, 409 when it changes
// nothing); GET /api/kits/:id/zip?version= streams that version's files into a zip, each under its own name; the mask
// review's GET /api/kits/:id/frames lists the frames and boxes, and /frames/:index serves one frame image.

const jobs = vi.hoisted(() => ({
  getJob: vi.fn(),
  applyEdits: vi.fn(),
  versionDownloads: vi.fn(),
  kitFrames: vi.fn(),
  kitFramePath: vi.fn(),
}));
vi.mock('./jobs', () => jobs);
// The acting workspace (S7-W5): the routes hand its store to every job call.
const STORE = { jobs: new Map() };
vi.mock('./scope', () => ({
  scoped: (run: (scope: { store: unknown }) => Promise<Response>) => run({ store: STORE }),
}));

const { POST } = await import('../app/api/kits/[id]/edits/route');
const { GET } = await import('../app/api/kits/[id]/zip/route');
const frames = await import('../app/api/kits/[id]/frames/route');
const frame = await import('../app/api/kits/[id]/frames/[index]/route');

const context = { params: Promise.resolve({ id: 'kit-1' }) };
const post = (body: unknown): Request =>
  new Request('http://localhost/api/kits/kit-1/edits', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

afterEach(() => {
  vi.clearAllMocks();
});

describe('POST /api/kits/:id/edits', () => {
  it('refuses bodies the results page never sends, before touching the kit', async () => {
    for (const body of [
      'not json',
      {},
      { template: 'changelog' },
      { music: 'loud' },
      { videoRatios: ['1:1'] },
      { carousel: false },
      { hooks: { x: 3 } },
      { hooks: { shorts: 1 } },
      { masks: { rec: [[0.1, 0.1, 0, 0.1]] } },
      { text: { claim: 'x'.repeat(501) } },
    ]) {
      const response = await POST(post(body), context);
      expect(response.status, JSON.stringify(body)).toBe(400);
      expect(await response.json()).toEqual({
        error: 'That change is not one the results page makes.',
      });
    }
    expect(jobs.applyEdits).not.toHaveBeenCalled();
  });

  it('answers 202 with the new version, 404 for an unknown kit and 409 with the reason', async () => {
    jobs.getJob.mockResolvedValue({ id: 'kit-1' });
    jobs.applyEdits.mockResolvedValue({ ok: true, editId: 'edit-1', versionId: 'v2' });
    const box = [0.1, 0.2, 0.3, 0.1];
    const accepted = await POST(post({ masks: { rec: [box] } }), context);
    expect(accepted.status).toBe(202);
    expect(await accepted.json()).toEqual({ ok: true, editId: 'edit-1', versionId: 'v2' });
    expect(jobs.applyEdits).toHaveBeenCalledWith('kit-1', { masks: { rec: [box] } }, STORE);

    jobs.applyEdits.mockResolvedValue({
      ok: false,
      error: 'Nothing to change.',
      rejected: [{ field: 'claim', reason: 'over_limit' }],
    });
    const nothing = await POST(post({ text: { claim: 'Same claim' } }), context);
    expect(nothing.status).toBe(409);
    expect(await nothing.json()).toMatchObject({
      error: 'Nothing to change.',
      rejected: [{ field: 'claim', reason: 'over_limit' }],
    });

    jobs.getJob.mockResolvedValue(undefined);
    const gone = await POST(post({ gif: true }), context);
    expect(gone.status).toBe(404);
  });
});

describe('GET /api/kits/:id/zip', () => {
  it('streams every file of the selected version under its own name', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'shipreel-zip-'));
    const video = join(dir, 'video-16x9-en-aaa.mp4');
    const post = join(dir, 'copy-x-en.txt');
    const big = Buffer.alloc(3 * 1024 * 1024, 7);
    await writeFile(video, big);
    await writeFile(post, 'Export any report to CSV.\n');
    jobs.versionDownloads.mockReturnValue([
      { name: 'video-16x9-en-aaa.mp4', path: video },
      { name: 'copy-x-en.txt', path: post },
    ]);
    const response = await GET(
      new Request('http://localhost/api/kits/kit-1/zip?version=v2'),
      context,
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/zip');
    expect(response.headers.get('content-disposition')).toBe('attachment; filename="kit-1-v2.zip"');
    expect(jobs.versionDownloads).toHaveBeenCalledWith('kit-1', 'v2', STORE);
    const files = unzipSync(new Uint8Array(await response.arrayBuffer()));
    expect(Object.keys(files).sort()).toEqual(['copy-x-en.txt', 'video-16x9-en-aaa.mp4']);
    expect(new TextDecoder().decode(files['copy-x-en.txt'])).toBe('Export any report to CSV.\n');
    expect(Buffer.from(files['video-16x9-en-aaa.mp4'] ?? []).equals(big)).toBe(true);
  });

  it('answers 404 for an unknown version', async () => {
    jobs.versionDownloads.mockReturnValue(undefined);
    const response = await GET(
      new Request('http://localhost/api/kits/kit-1/zip?version=v9'),
      context,
    );
    expect(response.status).toBe(404);
  });
});

describe('GET /api/kits/:id/frames', () => {
  it('lists the frames and boxes, and serves one frame image by its position', async () => {
    const listing = {
      assets: [
        {
          id: 'rec',
          kind: 'recording',
          name: 'demo.webm',
          frames: [{ index: 0, atMs: 0, width: 768, height: 432 }],
        },
      ],
      masks: { rec: [[0.1, 0.1, 0.2, 0.2]] },
    };
    jobs.kitFrames.mockResolvedValue(listing);
    const response = await frames.GET(
      new Request('http://localhost/api/kits/kit-1/frames'),
      context,
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(listing);
    jobs.kitFrames.mockResolvedValue(undefined);
    const gone = await frames.GET(new Request('http://localhost/api/kits/kit-1/frames'), context);
    expect(gone.status).toBe(404);

    const dir = await mkdtemp(join(tmpdir(), 'shipreel-frames-'));
    const path = join(dir, 'rec-000000.jpg');
    await writeFile(path, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    jobs.kitFramePath.mockResolvedValue(path);
    const image = await frame.GET(new Request('http://localhost/api/kits/kit-1/frames/0'), {
      params: Promise.resolve({ id: 'kit-1', index: '0' }),
    });
    expect(image.status).toBe(200);
    expect(image.headers.get('content-type')).toBe('image/jpeg');
    expect(jobs.kitFramePath).toHaveBeenCalledWith('kit-1', 0, STORE);
    jobs.kitFramePath.mockClear();
    const bad = await frame.GET(new Request('http://localhost/api/kits/kit-1/frames/x'), {
      params: Promise.resolve({ id: 'kit-1', index: '..' }),
    });
    expect(bad.status).toBe(404);
    expect(jobs.kitFramePath).not.toHaveBeenCalled();
  });
});
