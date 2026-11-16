import type { Check } from './types.js';
import { notApplicable } from './types.js';

/** A11: the 3 hooks of a platform are not near-duplicates (embedding similarity < 0.9). No embedding model yet. */
export const A11: Check = {
  id: 'A11',
  title: 'Hooks per platform not near-duplicates',
  safety: false,
  run() {
    return notApplicable('no embedding model yet');
  },
};
