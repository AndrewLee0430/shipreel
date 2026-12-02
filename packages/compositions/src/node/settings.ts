import { availableParallelism, freemem } from 'node:os';

import { renderCopySize } from '@shipreel/media';
import type { AssetKind, Ratio, Resolution } from '@shipreel/schema';

import { BASE_SIZE, outputSize } from '../geometry.js';

// Render settings for small machines (S6: the founder laptop failed renders with "No frame found" when
// Remotion sized its frame cache from ~1.7 GB of free memory). Concurrency and the OffthreadVideo cache are
// picked from free memory once per render step; neither changes pixels. The footage bound is a fixed rule
// per resolution so the same storyboard always renders the same frames (PRD §8).

const MiB = 1024 ** 2;
const GiB = 1024 ** 3;
/** Share of free memory given to the OffthreadVideo frame cache, clamped to [CACHE_MIN, CACHE_MAX]. */
const CACHE_SHARE = 1 / 4;
const CACHE_MIN = 256 * MiB;
const CACHE_MAX = GiB;
/** Left for the OS, Node and the encoder before any browser tab is counted. */
const RESERVED_BYTES = GiB;
/** Budget per concurrent Chromium tab (Remotion's own per-thread estimate). */
const BYTES_PER_TAB = 400_000_000;

export interface SystemResources {
  readonly freeMemoryBytes: number;
  readonly cpuCount: number;
}

export interface RenderSettings {
  /** Concurrent browser tabs for renderMedia (at least 1). */
  readonly concurrency: number;
  readonly offthreadVideoCacheSizeInBytes: number;
}

export function systemResources(): SystemResources {
  return { freeMemoryBytes: freemem(), cpuCount: availableParallelism() };
}

export function chooseRenderSettings(resources: SystemResources): RenderSettings {
  const cache = Math.floor(
    Math.min(CACHE_MAX, Math.max(CACHE_MIN, resources.freeMemoryBytes * CACHE_SHARE)),
  );
  const byMemory = Math.floor((resources.freeMemoryBytes - cache - RESERVED_BYTES) / BYTES_PER_TAB);
  const byCpu = Math.max(1, Math.floor(resources.cpuCount / 2));
  return {
    concurrency: Math.max(1, Math.min(byCpu, byMemory)),
    offthreadVideoCacheSizeInBytes: cache,
  };
}

/**
 * The least free memory at which `chooseRenderSettings` gives `tabs` concurrent tabs, given enough CPUs (T43: doctor
 * warns below the two-tab mark). Found by bisection on the function itself, so the two never disagree.
 */
export function freeMemoryForTabs(tabs: number): number {
  const enough = (bytes: number): boolean =>
    chooseRenderSettings({ freeMemoryBytes: bytes, cpuCount: tabs * 2 }).concurrency >= tabs;
  let low = 0;
  let high = 1024 * GiB;
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2);
    if (enough(middle)) {
      high = middle;
    } else {
      low = middle;
    }
  }
  return high;
}

/** Widest output frame at a resolution (16:9): footage wider than this is never shown 1:1. */
export function footageMaxWidth(resolution: Resolution): number {
  return Math.max(
    ...(Object.keys(BASE_SIZE) as Ratio[]).map((ratio) => outputSize(ratio, resolution).width),
  );
}

/** Recordings that videos render from a downscaled copy, with the copy size. Stills use the originals. */
export function renderCopyPlan(
  assets: Readonly<
    Record<string, { readonly kind: AssetKind; readonly width: number; readonly height: number }>
  >,
  resolution: Resolution,
): Record<string, { width: number; height: number }> {
  const plan: Record<string, { width: number; height: number }> = {};
  for (const [id, asset] of Object.entries(assets)) {
    const size =
      asset.kind === 'recording'
        ? renderCopySize(asset.width, asset.height, footageMaxWidth(resolution))
        : undefined;
    if (size !== undefined) {
      plan[id] = size;
    }
  }
  return plan;
}

/** Remotion compositor frame/cache failures (OffthreadVideo), which a slower re-render can survive. */
export function isCompositorFrameError(error: unknown): boolean {
  return (
    error instanceof Error &&
    /Compositor error|No frame found at position|Could not extract frame from compositor/.test(
      error.message,
    )
  );
}
