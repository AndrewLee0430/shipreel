import { findBannedWords, findSimplifiedChinese } from '@shipreel/ai';

import { kitTexts } from '../artifacts.js';
import type { Check } from './types.js';
import { notApplicable, verdict } from './types.js';

/** A10: no simplified characters in zh-TW texts (guardrail 4) and no banned words (guardrail 5). */
export const A10: Check = {
  id: 'A10',
  title: 'Wording: no simplified Chinese in zh-TW, no banned words',
  safety: false,
  run({ kit, bannedWords }) {
    const texts = kitTexts(kit);
    if (texts.length === 0) {
      return notApplicable('no texts');
    }
    const problems: string[] = [];
    for (const item of texts) {
      const findings = [
        ...(item.locale === 'zh-TW' ? findSimplifiedChinese(item.text) : []),
        ...findBannedWords(item.text, bannedWords),
      ];
      for (const finding of findings) {
        problems.push(`${item.source}: "${finding.text}" (${finding.reason})`);
      }
    }
    return verdict(
      problems,
      bannedWords.length === 0 ? ['no banned-word list configured (Phase 0)'] : [],
    );
  },
};
