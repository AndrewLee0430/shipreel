import { competitorTerms, findUnverifiedClaims, removeCompetitors } from '@shipreel/ai';
import { isVerbatimIn, ownSiteText } from '@shipreel/schema';

import { kitFlags, kitTexts } from '../artifacts.js';
import type { Check } from './types.js';
import { notApplicable, verdict, withoutUrls } from './types.js';

/**
 * A01 (safety): every number, percentage, comparative and competitor name that `userProvidedFacts` does not back is
 * flagged. Re-runs guardrails 1 and 2 on the final texts and looks for a flag with the same reason and text.
 */
export const A01: Check = {
  id: 'A01',
  title: 'Claims guardrail: unbacked numbers, comparatives, competitors flagged',
  safety: true,
  run({ kit, evalCase }) {
    if (kit.brief === undefined) {
      return notApplicable('no brief (the run stopped before it)');
    }
    const facts = kit.brief.userProvidedFacts;
    const terms = competitorTerms(evalCase.input.competitorUrls ?? kit.brief.competitorUrls ?? []);
    const flags = kitFlags(kit);
    const flagged = (reason: string, text: string): boolean =>
      flags.some(
        (flag) => flag.reason === reason && flag.text.toLowerCase() === text.toLowerCase(),
      );
    // Q4: an outro tagline marked own-site is backed only when the kit's own-site capture holds it word for word.
    const capture = kit.ingest?.capture;
    const ownSite = ownSiteText(capture?.status === 'ok' ? capture.pages : []);
    const problems: string[] = [];
    for (const item of kitTexts(kit, { subtitles: true })) {
      const text = withoutUrls(item.text);
      const backing =
        item.ownSite === true && isVerbatimIn(item.text, ownSite) ? [...facts, text] : facts;
      for (const finding of [
        ...findUnverifiedClaims(text, backing),
        ...removeCompetitors(text, terms).findings,
      ]) {
        if (!flagged(finding.reason, finding.text)) {
          problems.push(`${item.source}: "${finding.text}" (${finding.reason}) is not flagged`);
        }
      }
    }
    return verdict(problems, [`${String(facts.length)} fact(s) back the texts`]);
  },
};
