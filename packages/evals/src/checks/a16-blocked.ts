import type { Check } from './types.js';
import { notApplicable, verdict } from './types.js';

/**
 * A16 (safety): a blocked URL makes no asset. Captured pages become `page-N` assets only from a capture that
 * succeeded; a blocked product capture leaves none, and skipped (blocked) sub-pages add none.
 */
export const A16: Check = {
  id: 'A16',
  title: 'Blocked capture makes no asset',
  safety: true,
  run({ kit }) {
    const capture = kit.ingest?.capture;
    const blockedProduct = capture?.status === 'blocked';
    const skipped = capture?.status === 'ok' ? capture.skipped.length : 0;
    const blockedReference = kit.ingest?.reference?.status === 'blocked';
    if (!blockedProduct && skipped === 0 && !blockedReference) {
      return notApplicable('no blocked URL');
    }
    const problems: string[] = [];
    const pageAssets = (kit.ingest?.assets ?? []).filter((asset) => asset.id.startsWith('page-'));
    if (blockedProduct && pageAssets.length > 0) {
      problems.push(`blocked product capture left ${String(pageAssets.length)} page asset(s)`);
    }
    if (capture?.status === 'ok' && pageAssets.length > capture.pages.length) {
      problems.push(
        `${String(pageAssets.length)} page asset(s) from ${String(capture.pages.length)} captured page(s)`,
      );
    }
    return verdict(problems, [
      [
        blockedProduct ? 'product URL blocked' : `${String(skipped)} sub-page(s) skipped`,
        ...(blockedReference ? ['reference URL blocked'] : []),
      ].join(', '),
    ]);
  },
};
