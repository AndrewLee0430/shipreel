import type { Check } from './types.js';
import { notApplicable, verdict } from './types.js';
import { kitLayoutIssues } from './layout.js';

/** A05: text elements do not overlap and are not smaller than the minimum font size. */
export const A05: Check = {
  id: 'A05',
  title: 'No overlapping text, minimum font size',
  safety: false,
  run({ kit, plan }) {
    const layout = kitLayoutIssues(kit, plan);
    if ('skip' in layout) {
      return notApplicable(layout.skip);
    }
    return verdict(
      layout.issues
        .filter((issue) => issue.check === 'A05')
        .map((issue) => `${issue.output}, scene ${issue.sceneId}: ${issue.message}`),
    );
  },
};
