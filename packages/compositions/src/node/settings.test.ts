import { describe, expect, it } from 'vitest';

import {
  chooseRenderSettings,
  footageMaxWidth,
  freeMemoryForTabs,
  isCompositorFrameError,
  renderCopyPlan,
} from './settings.js';

const MiB = 1024 ** 2;
const GiB = 1024 ** 3;

describe('chooseRenderSettings', () => {
  it('renders one frame at a time when free memory is low (the S5 laptop: 1.7 GB free, 8 threads)', () => {
    expect(chooseRenderSettings({ freeMemoryBytes: 1_700_000_000, cpuCount: 8 })).toEqual({
      concurrency: 1,
      offthreadVideoCacheSizeInBytes: 425_000_000,
    });
  });

  it('uses half the CPU threads and a capped cache when memory is plentiful', () => {
    expect(chooseRenderSettings({ freeMemoryBytes: 16 * GiB, cpuCount: 8 })).toEqual({
      concurrency: 4,
      offthreadVideoCacheSizeInBytes: GiB,
    });
  });

  it('lets free memory, not CPU count, limit concurrency in between', () => {
    expect(chooseRenderSettings({ freeMemoryBytes: 3 * GiB, cpuCount: 16 })).toEqual({
      concurrency: 3,
      offthreadVideoCacheSizeInBytes: 768 * MiB,
    });
  });

  it('never goes below one tab or a 256 MiB cache', () => {
    expect(chooseRenderSettings({ freeMemoryBytes: 200_000_000, cpuCount: 1 })).toEqual({
      concurrency: 1,
      offthreadVideoCacheSizeInBytes: 256 * MiB,
    });
    expect(chooseRenderSettings({ freeMemoryBytes: 0, cpuCount: 0 }).concurrency).toBe(1);
  });
});

describe('freeMemoryForTabs', () => {
  it('is the exact free memory where a second (and a third) tab starts', () => {
    const two = freeMemoryForTabs(2);
    // About 2.33 GiB: a 1 GiB reserve, a quarter for the frame cache, 400 MB per tab (T42.1's measured slow renders).
    expect(two / GiB).toBeCloseTo(2.33, 2);
    expect(chooseRenderSettings({ freeMemoryBytes: two, cpuCount: 8 }).concurrency).toBe(2);
    expect(chooseRenderSettings({ freeMemoryBytes: two - 1, cpuCount: 8 }).concurrency).toBe(1);
    const three = freeMemoryForTabs(3);
    expect(three).toBeGreaterThan(two);
    expect(chooseRenderSettings({ freeMemoryBytes: three, cpuCount: 8 }).concurrency).toBe(3);
    expect(chooseRenderSettings({ freeMemoryBytes: three - 1, cpuCount: 8 }).concurrency).toBe(2);
  });
});

describe('renderCopyPlan', () => {
  const recording = (width: number, height: number) => ({
    kind: 'recording' as const,
    width,
    height,
  });

  it('bounds footage by the widest output frame at the resolution, whatever ratios are selected', () => {
    expect(footageMaxWidth('1080p')).toBe(1920);
    expect(footageMaxWidth('720p')).toBe(1280);
  });

  it('plans a copy only for recordings wider than that bound', () => {
    const assets = {
      'rec-4k': recording(3840, 2160),
      'rec-1': recording(1440, 828),
      'shot-1': { kind: 'screenshot' as const, width: 2880, height: 1800 },
    };
    expect(renderCopyPlan(assets, '1080p')).toEqual({
      'rec-4k': { width: 1920, height: 1080 },
    });
    expect(renderCopyPlan(assets, '720p')).toEqual({
      'rec-4k': { width: 1280, height: 720 },
      'rec-1': { width: 1280, height: 736 },
    });
  });
});

describe('isCompositorFrameError', () => {
  it('matches the frame errors Remotion 4 threw on the S6 laptop run', () => {
    expect(
      isCompositorFrameError(
        new Error(
          'Compositor error: No frame found at position 15872 for source C:\\Temp\\remotion-assets-dir\\1.mp4 (original source = http://127.0.0.1:54582/assets/rec-1.mp4).',
        ),
      ),
    ).toBe(true);
    expect(isCompositorFrameError(new Error('Could not extract frame from compositor'))).toBe(true);
  });

  it('leaves other failures alone', () => {
    expect(
      isCompositorFrameError(
        new Error('Storyboard was made for feature-drop@1.0.0; this build renders 1.1.0'),
      ),
    ).toBe(false);
    expect(isCompositorFrameError(new Error('ENOSPC: no space left on device'))).toBe(false);
    expect(isCompositorFrameError('not an error')).toBe(false);
  });
});
