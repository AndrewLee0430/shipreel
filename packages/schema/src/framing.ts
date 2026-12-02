import { z } from 'zod';

import type { Box } from './primitives.js';
import type { CameraShot } from './shots.js';

// Full-bleed showcase framing (BACKLOG B11, T46): the contract between the storyboard step, which picks each full-bleed
// view, and the renderer, which moves the camera over it. Boxes are 0–1 of the source. A full-bleed view is the
// exact window the frame shows (the frame's aspect in source pixels); it may reach below the recording, and the
// layout then lays a solid bar over the frame from BLEED_KEY_CLEAR down, so nothing outside the recording shows.

/**
 * The largest moves of the camera while it holds on a view (compositions `cameraAt`), as shares of the view: the
 * push-in (glide, 3 %; it keeps an edge that lies on the recording's edge) and the parallax drift (4 % of the view
 * width, to the right).
 */
export const CAMERA_HOLD = { push: 0.03, drift: 0.04 } as const;

/**
 * A full-bleed showcase keeps its key region in the top 70 % of the frame, clear of the lower-third caption (a 16:9
 * eyebrow starts at 72.5 % of the frame height) under every hold move.
 */
export const BLEED_KEY_CLEAR = 0.7;

/** An edge within this of the recording's edge lies on it (views are rounded to 4 decimals). */
export const EDGE_EPSILON = 1e-3;

/** Slack for views rounded to 4 decimals. */
const ROUNDING = 2e-4;

/** How far `view` reaches below the recording's bottom edge, as a share of the source height (0 when it does not). */
export function belowSource(view: Box): number {
  const below = view[1] + view[3] - 1;
  return below > EDGE_EPSILON ? below : 0;
}

const unit = z.number().min(0).max(1);

/**
 * A zoom keyframe's view (0–1 of the source): a Box (BoxSchema) that may also reach below the recording's bottom edge
 * by at most the bar under BLEED_KEY_CLEAR (T46). Only a full-bleed showcase with its caption at the bottom may do so
 * (SceneSchema).
 */
export const ViewBoxSchema = z.tuple([unit, unit, unit, unit]).superRefine(([x, y, w, h], ctx) => {
  if (w <= 0 || h <= 0) {
    ctx.addIssue({ code: 'custom', message: 'Box width and height must be greater than 0' });
  }
  if (x + w > 1 + ROUNDING) {
    ctx.addIssue({ code: 'custom', message: 'Box must stay inside the frame (x + w ≤ 1)' });
  }
  if (y + h > 1 + ROUNDING && belowSource([x, y, w, h]) > (1 - BLEED_KEY_CLEAR) * h + ROUNDING) {
    ctx.addIssue({
      code: 'custom',
      message: `A view may reach below the recording by at most ${String(Math.round((1 - BLEED_KEY_CLEAR) * 100))} % of its height`,
    });
  }
});

/**
 * Why `view` does not frame `key` as a full-bleed showcase needs (empty when it does): the view stays inside the
 * recording except below it, by at most the bar under BLEED_KEY_CLEAR; the key region sits above BLEED_KEY_CLEAR, and
 * on every side where the view does not lie on the recording's edge it keeps the room the camera's hold moves take
 * (CAMERA_HOLD; the parallax drift on the left).
 */
export function bleedFramingIssues(view: Box, key: Box, camera?: CameraShot): string[] {
  const [x, y, w, h] = view;
  const [kx, ky, kw, kh] = key;
  const issues: string[] = [];
  if (x < -ROUNDING || x + w > 1 + ROUNDING || y < -ROUNDING) {
    issues.push('the view leaves the recording on the left, right or top');
  }
  if (belowSource(view) > (1 - BLEED_KEY_CLEAR) * h + ROUNDING) {
    issues.push('the view reaches further below the recording than the bar covers');
  }
  const push = CAMERA_HOLD.push;
  const leftRoom = x <= EDGE_EPSILON ? 0 : camera === 'parallax' ? CAMERA_HOLD.drift : push;
  const rightRoom = x + w >= 1 - EDGE_EPSILON ? 0 : push;
  const topRoom = y <= EDGE_EPSILON ? 0 : push;
  if (kx < x + leftRoom * w - ROUNDING) {
    issues.push('the key region is too close to the left edge');
  }
  if (kx + kw > x + w - rightRoom * w + ROUNDING) {
    issues.push('the key region is too close to the right edge');
  }
  if (ky < y + topRoom * h - ROUNDING) {
    issues.push('the key region is too close to the top edge');
  }
  if (ky + kh > y + BLEED_KEY_CLEAR * h + ROUNDING) {
    issues.push('the key region reaches the caption band');
  }
  return issues;
}
