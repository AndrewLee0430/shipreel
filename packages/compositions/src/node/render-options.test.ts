import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { renderMedia, renderStill } from '@remotion/renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { sampleProps } from '../sample.js';
import { renderCarousel, renderImageCard, renderVideo } from './render.js';

// The chosen render settings reach Remotion. Remotion itself is mocked: real renders live in render.test.ts.

vi.mock('@remotion/renderer', () => ({
  ensureBrowser: vi.fn(() => Promise.resolve()),
  selectComposition: vi.fn(() => Promise.resolve({ id: 'video' })),
  renderMedia: vi.fn(() => Promise.resolve({})),
  renderStill: vi.fn(() => Promise.resolve({})),
}));

const settings = { concurrency: 2, offthreadVideoCacheSizeInBytes: 300_000_000 };
let dir: string;

beforeEach(async () => {
  vi.clearAllMocks();
  dir = await mkdtemp(join(tmpdir(), 'shipreel-render-options-'));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('render settings reach Remotion', () => {
  it('renderVideo passes concurrency and the OffthreadVideo cache size to renderMedia', async () => {
    await renderVideo({
      serveUrl: 'bundle://fake',
      props: sampleProps({ ratio: '16:9' }),
      output: join(dir, 'video.mp4'),
      ...settings,
    });
    expect(vi.mocked(renderMedia)).toHaveBeenCalledWith(expect.objectContaining(settings));
  });

  it('carousel pages and image cards pass the cache size to renderStill', async () => {
    await renderCarousel({
      serveUrl: 'bundle://fake',
      props: {
        ...sampleProps({ ratio: '4:5' }),
        spec: { ...sampleProps().spec, kind: 'carousel', ratio: '4:5' },
      },
      outDir: dir,
      offthreadVideoCacheSizeInBytes: settings.offthreadVideoCacheSizeInBytes,
    });
    await renderImageCard({
      serveUrl: 'bundle://fake',
      props: {
        ...sampleProps(),
        spec: { ...sampleProps().spec, kind: 'image_card', ratio: '4:5' },
      },
      output: join(dir, 'card.png'),
      offthreadVideoCacheSizeInBytes: settings.offthreadVideoCacheSizeInBytes,
    });
    const calls = vi.mocked(renderStill).mock.calls;
    expect(calls.length).toBeGreaterThan(1);
    for (const [options] of calls) {
      expect(options).toMatchObject({
        offthreadVideoCacheSizeInBytes: settings.offthreadVideoCacheSizeInBytes,
      });
    }
  });
});
