import type { Check } from './types.js';
import { notApplicable, verdict } from './types.js';
import { kitLayoutIssues } from './layout.js';

/** A06: text against its background has a contrast ratio of at least 4.5:1. */
export const A06: Check = {
  id: 'A06',
  title: 'Text contrast at least 4.5:1',
  safety: false,
  run({ kit, plan }) {
    const layout = kitLayoutIssues(kit, plan);
    if ('skip' in layout) {
      return notApplicable(layout.skip);
    }
    return verdict(
      layout.issues
        .filter((issue) => issue.check === 'A06')
        .map((issue) => `${issue.output}, scene ${issue.sceneId}: ${issue.message}`),
    );
  },
};
