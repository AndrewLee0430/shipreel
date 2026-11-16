import type { Box } from '@shipreel/schema';

import type { ClipResult } from './clip.js';
import { CLIP_MIN_MS, evidenceWindow, makeGif, makeSilentMp4 } from './clip.js';
import type { MediaTools } from './exec.js';
import { DEFAULT_TOOLS, MediaError } from './exec.js';

// `media.derive` (ARCHITECTURE §5 step 7, §8): GIF and silent MP4 of the evidence clip around the proof moment,
// with the storyboard's masks and, on the free plan, the watermark overlay.

/** A crop that keeps context: at least half the frame in each direction, centered on the evidence box. */
export function contextCrop(box: Box): Box {
  const [x, y, w, h] = box;
  const width = Math.max(w, 0.5);
  const height = Math.max(h, 0.5);
  const clamp = (value: number, max: number): number => Math.min(max, Math.max(0, value));
  const round = (value: number): number => Math.round(value * 10_000) / 10_000;
  return [
    round(clamp(x + w / 2 - width / 2, 1 - width)),
    round(clamp(y + h / 2 - height / 2, 1 - height)),
    width,
    height,
  ];
}

export interface DeriveInput {
  /** Normalized recording (30 fps H.264). */
  readonly recording: string;
  readonly durationMs: number;
  /**
   * The proof moment: where the evidence happens and which region proves it. `startMs` fixes the clip start (a
   * settled frame, so the GIF's first frame is complete; ARCHITECTURE §8 v1.6); otherwise 1 s before the moment.
   */
  readonly proof: { readonly atMs: number; readonly box?: Box; readonly startMs?: number };
  readonly masks?: readonly Box[];
  readonly watermarkPng?: string;
  readonly gifPath?: string;
  readonly mp4Path?: string;
}

export interface DeriveResult {
  readonly window: { readonly startMs: number; readonly endMs: number };
  readonly gif?: ClipResult;
  readonly mp4?: ClipResult;
}

export async function deriveClips(
  input: DeriveInput,
  tools: MediaTools = DEFAULT_TOOLS,
): Promise<DeriveResult> {
  if (input.durationMs < CLIP_MIN_MS) {
    throw new MediaError(
      'invalid_clip',
      `The recording is shorter than ${String(CLIP_MIN_MS / 1000)} s, too short for a GIF.`,
    );
  }
  const window =
    input.proof.startMs === undefined
      ? evidenceWindow(input.proof.atMs, input.durationMs)
      : evidenceWindow(input.proof.startMs + 1000, input.durationMs);
  const clip = {
    input: input.recording,
    ...window,
    ...(input.masks === undefined ? {} : { masks: input.masks }),
    ...(input.proof.box === undefined ? {} : { cropBox: contextCrop(input.proof.box) }),
    ...(input.watermarkPng === undefined ? {} : { watermarkPng: input.watermarkPng }),
  };
  const gif = input.gifPath === undefined ? undefined : await makeGif(clip, input.gifPath, tools);
  const mp4 =
    input.mp4Path === undefined ? undefined : await makeSilentMp4(clip, input.mp4Path, tools);
  return { window, ...(gif === undefined ? {} : { gif }), ...(mp4 === undefined ? {} : { mp4 }) };
}
