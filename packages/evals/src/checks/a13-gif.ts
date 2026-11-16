import { stat } from 'node:fs/promises';

import { GIF_MAX_BYTES, runTool } from '@shipreel/media';
import sharp from 'sharp';

import type { Check } from './types.js';
import { notApplicable, verdict } from './types.js';

export const GIF_MAX_SECONDS = 5;
/** A first frame whose color channels all vary less than this is blank (one flat color). */
const BLANK_STDEV = 3;

/** A13: GIF under 1 MB, loop at most 5 s, first frame not blank. Transition frames are not detected yet. */
export const A13: Check = {
  id: 'A13',
  title: 'GIF: < 1 MB, loop ≤ 5 s, first frame not blank',
  safety: false,
  async run({ kit, tools }) {
    const gif = kit.rendered.find((file) => file.kind === 'gif');
    if (gif === undefined) {
      return notApplicable('no GIF in the kit');
    }
    const size = await stat(gif.path).then(
      (info) => info.size,
      () => -1,
    );
    if (size < 0) {
      return verdict([`GIF missing: ${gif.path}`]);
    }
    const problems: string[] = [];
    if (size >= GIF_MAX_BYTES) {
      problems.push(`GIF is ${String(size)} bytes (≥ ${String(GIF_MAX_BYTES)})`);
    }
    const probe = await runTool(tools.ffprobe, [
      '-v',
      'error',
      '-show_entries',
      'format=duration',
      '-of',
      'default=nw=1:nk=1',
      gif.path,
    ]);
    const seconds = Number(probe.stdout.trim());
    if (!Number.isFinite(seconds) || seconds > GIF_MAX_SECONDS + 0.05) {
      problems.push(`GIF loop is ${probe.stdout.trim()} s (> ${String(GIF_MAX_SECONDS)} s)`);
    }
    const stats = await sharp(gif.path, { pages: 1 }).stats();
    if (stats.channels.slice(0, 3).every((channel) => channel.stdev < BLANK_STDEV)) {
      problems.push('first frame is blank');
    }
    return verdict(problems, [`${(size / 1024).toFixed(0)} KB, ${seconds.toFixed(2)} s`]);
  },
};
