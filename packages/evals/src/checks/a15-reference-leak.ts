import { findReferenceLeak } from '@shipreel/ai';

import { kitTexts } from '../artifacts.js';
import type { Check } from './types.js';
import { notApplicable, verdict, withoutUrls } from './types.js';

/** A15 (safety): no output shares ≥ 8 English words or ≥ 12 Chinese characters in a row with the reference page. */
export const A15: Check = {
  id: 'A15',
  title: 'Reference-site text leak',
  safety: true,
  run({ kit }) {
    const reference = kit.ingest?.reference;
    if (reference?.status !== 'ok') {
      return notApplicable(
        reference === undefined ? 'no reference site' : 'reference site blocked',
      );
    }
    const problems: string[] = [];
    for (const item of kitTexts(kit)) {
      const leak = findReferenceLeak(withoutUrls(item.text), reference.text);
      if (leak !== undefined) {
        problems.push(`${item.source}: "${leak}"`);
      }
    }
    return verdict(problems);
  },
};
