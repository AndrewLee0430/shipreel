import { enforceInstagramRules, hasUrl, LINK_IN_BIO } from '@shipreel/ai';

import type { Check } from './types.js';
import { notApplicable, verdict } from './types.js';

/** A14: Instagram captions carry no URL and the CTA points to the link in bio (guardrail 6). */
export const A14: Check = {
  id: 'A14',
  title: 'Instagram: no URL, CTA "link in bio"',
  safety: false,
  run({ kit }) {
    const problems: string[] = [];
    let posts = 0;
    for (const output of kit.copy?.outputs ?? []) {
      if (output.kind !== 'social' || output.platform !== 'instagram') {
        continue;
      }
      posts += 1;
      if (hasUrl(output.text)) {
        problems.push(`instagram ${output.locale}: contains a URL`);
      }
      // The guardrail appends the link-in-bio line only when the caption does not point to the bio already.
      const line = LINK_IN_BIO[output.locale];
      const enforced = enforceInstagramRules(output.text, output.locale).text;
      if (enforced.endsWith(`\n\n${line}`) && !output.text.includes(line)) {
        problems.push(`instagram ${output.locale}: no "link in bio" CTA`);
      }
    }
    return posts === 0 ? notApplicable('no Instagram caption') : verdict(problems);
  },
};
