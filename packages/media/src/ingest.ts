import { copyFile, mkdir } from 'node:fs/promises';
import { extname, join } from 'node:path';

import type { AssetKind, BrandKitCandidate, FootageTimeline, Frame } from '@shipreel/schema';

import type { MediaTools } from './exec.js';
import { DEFAULT_TOOLS } from './exec.js';
import { extractFrames, frameFromScreenshot } from './frames.js';
import { normalizeRecording } from './normalize.js';
import type { BrandAnalysis } from './brand.js';
import { analyzeBrandColors, brandCandidateFromImages } from './brand.js';
import { probeMedia, validateUploads } from './probe.js';
import { analyzeFootage, analyzeScreenshot } from './timeline.js';

// `ingest.upload` (ARCHITECTURE §5 step 1; PRD F-2): validate the uploads, normalize recordings to 30 fps
// H.264, copy screenshots, extract frames for `analyze`, write the footage timeline (stable frames, text density) and
// propose brand colors and the UI theme from the frames.

export interface Upload {
  /** Asset id used by every later step (key moments, storyboard sources, masks). */
  readonly id: string;
  readonly path: string;
}

export interface IngestedAsset {
  readonly id: string;
  readonly kind: AssetKind;
  /** The working copy: the normalized MP4 for a recording, a copy of the image for a screenshot. */
  readonly path: string;
  readonly sourcePath: string;
  readonly width: number;
  readonly height: number;
  /** 0 for screenshots. */
  readonly durationMs: number;
}

export interface IngestResult {
  readonly assets: readonly IngestedAsset[];
  readonly frames: readonly Frame[];
  /** Brand colors from the frames; used when there is no product URL to capture (PRD F-1). */
  readonly brand: BrandKitCandidate;
  /** How the brand colors were found: accents, light or dark UI, confidence (ARCHITECTURE §5 v1.6). */
  readonly brandAnalysis: BrandAnalysis;
  /** 10 fps footage timeline per asset id, for settled frames and caption placement (ARCHITECTURE §8). */
  readonly timelines: Readonly<Record<string, FootageTimeline>>;
}

/** Writes working copies under `workDir/assets` and frames under `workDir/frames`. */
export async function ingestUploads(
  uploads: readonly Upload[],
  workDir: string,
  tools: MediaTools = DEFAULT_TOOLS,
): Promise<IngestResult> {
  const probes = await validateUploads(
    uploads.map((upload) => upload.path),
    tools,
  );
  const assetsDir = join(workDir, 'assets');
  const framesDir = join(workDir, 'frames');
  await mkdir(assetsDir, { recursive: true });

  const assets: IngestedAsset[] = [];
  const frames: Frame[] = [];
  const timelines: Record<string, FootageTimeline> = {};
  for (const [index, upload] of uploads.entries()) {
    const probe = probes[index];
    if (probe === undefined) {
      continue;
    }
    if (probe.kind === 'recording') {
      const path = join(assetsDir, `${upload.id}.mp4`);
      await normalizeRecording(upload.path, path, tools);
      const normalized = await probeMedia(path, tools);
      assets.push({
        id: upload.id,
        kind: 'recording',
        path,
        sourcePath: upload.path,
        width: normalized.width,
        height: normalized.height,
        durationMs: normalized.durationMs,
      });
      frames.push(...(await extractFrames(path, framesDir, { assetId: upload.id }, tools)));
      timelines[upload.id] = await analyzeFootage(path, upload.id, tools);
    } else {
      const path = join(assetsDir, `${upload.id}${extname(upload.path).toLowerCase()}`);
      await copyFile(upload.path, path);
      assets.push({
        id: upload.id,
        kind: 'screenshot',
        path,
        sourcePath: upload.path,
        width: probe.width,
        height: probe.height,
        durationMs: 0,
      });
      frames.push(await frameFromScreenshot(path, framesDir, upload.id));
      timelines[upload.id] = await analyzeScreenshot(path, upload.id);
    }
  }
  const brandAnalysis = await analyzeBrandColors(frames.map((frame) => frame.path));
  const brand = await brandCandidateFromImages([], brandAnalysis);
  return { assets, frames, brand, brandAnalysis, timelines };
}
