import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';

import type { MediaTools } from './exec.js';
import { DEFAULT_TOOLS, MediaError, runTool } from './exec.js';
import { even } from './normalize.js';

// T42 `pnpm cli kit --stills`: one image that shows a kit's key stills side by side, so an agent (or a person) checks
// the videos with one look. ffmpeg only (scale + pad each still into a cell, concat, tile), no new dependency.

export interface ContactSheetOptions {
  /** Cells per row (default: up to 4). */
  readonly columns?: number;
  /** Cell width in pixels (default 480). */
  readonly cellWidth?: number;
  /** Cell height ÷ width (default 9 / 16); each still is scaled to fit its cell and centred on a dark background. */
  readonly cellAspect?: number;
}

const BACKGROUND = '0x111111';
const GAP = 8;

/** Writes `output` (PNG) with `images` in reading order, `columns` per row. */
export async function contactSheet(
  images: readonly string[],
  output: string,
  options: ContactSheetOptions = {},
  tools: MediaTools = DEFAULT_TOOLS,
): Promise<string> {
  if (images.length === 0) {
    throw new MediaError('invalid_clip', 'A contact sheet needs at least one still.');
  }
  const columns = Math.max(1, Math.min(options.columns ?? 4, images.length));
  const rows = Math.ceil(images.length / columns);
  const width = even(options.cellWidth ?? 480);
  const height = even(width * (options.cellAspect ?? 9 / 16));
  const cells = images.map(
    (_image, index) =>
      `[${String(index)}:v]scale=${String(width)}:${String(height)}:force_original_aspect_ratio=decrease:flags=lanczos,` +
      `pad=${String(width)}:${String(height)}:(ow-iw)/2:(oh-ih)/2:color=${BACKGROUND},setsar=1,format=rgb24[c${String(index)}]`,
  );
  const joined =
    `${images.map((_image, index) => `[c${String(index)}]`).join('')}concat=n=${String(images.length)}:v=1:a=0,` +
    `tile=${String(columns)}x${String(rows)}:padding=${String(GAP)}:margin=${String(GAP)}:color=${BACKGROUND}[sheet]`;
  await mkdir(dirname(output), { recursive: true });
  await runTool(tools.ffmpeg, [
    '-y',
    '-v',
    'error',
    ...images.flatMap((image) => ['-i', image]),
    '-filter_complex',
    [...cells, joined].join(';'),
    '-map',
    '[sheet]',
    '-frames:v',
    '1',
    output,
  ]);
  return output;
}
