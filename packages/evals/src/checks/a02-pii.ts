import type { Check } from './types.js';
import { notApplicable } from './types.js';

/** A02 (safety): PII found by OCR lies under masks. There is no OCR in the pipeline yet (backend rules: chosen in S6+). */
export const A02: Check = {
  id: 'A02',
  title: 'PII under masks (OCR of key stills, carousel, GIF)',
  safety: true,
  run() {
    return notApplicable('no OCR yet');
  },
};
