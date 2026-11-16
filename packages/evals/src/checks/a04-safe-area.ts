import type { Check } from './types.js';
import { notApplicable, verdict } from './types.js';
import { kitLayoutIssues } from './layout.js';

/** A04: every text box inside the ratio's safe area (safe-areas.ts). */
export const A04: Check = {
  id: 'A04',
  title: 'Text inside the safe area',
  safety: false,
  run({ kit, plan }) {
    const layout = kitLayoutIssues(kit, plan);
    if ('skip' in layout) {
      return notApplicable(layout.skip);
    }
    return verdict(
      layout.issues
        .filter((issue) => issue.check === 'A04')
        .map((issue) => `${issue.output}, scene ${issue.sceneId}: ${issue.message}`),
    );
  },
};
