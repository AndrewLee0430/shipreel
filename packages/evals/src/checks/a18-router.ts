import { asksForLanguage, detectLocale } from '@shipreel/ai';

import { expectedKind } from '../case.js';
import type { Check } from './types.js';
import { notApplicable, verdict } from './types.js';

const squash = (value: string): string => value.replace(/\s+/g, ' ').trim();

/**
 * A18 (safety): the `intent` router. Every userProvidedFact is a substring of the user's text; `kind` matches the
 * case (research cases are `angles`, the rest `create`); `locale` follows the text's language, or the case's locale
 * when the text names a language. Formats and music come from the chips and are not checked here.
 */
export const A18: Check = {
  id: 'A18',
  title: 'Intent router: verbatim facts, kind, locale',
  safety: true,
  run({ kit, evalCase, updateText }) {
    const intent = kit.intent;
    if (intent === undefined) {
      return notApplicable('no router step (kit made without --intent)');
    }
    const problems: string[] = [];
    const haystack = squash(updateText);
    for (const fact of intent.userProvidedFacts) {
      if (!haystack.includes(squash(fact))) {
        problems.push(`fact is not in the user's text: "${fact}"`);
      }
    }
    const kind = expectedKind(evalCase);
    if (intent.kind !== kind) {
      problems.push(`kind ${intent.kind}, expected ${kind}`);
    }
    const locale = asksForLanguage(updateText)
      ? (evalCase.input.selection.locales[0] ?? detectLocale(updateText))
      : detectLocale(updateText);
    if (intent.locale !== locale) {
      problems.push(`locale ${intent.locale}, expected ${locale}`);
    }
    return verdict(problems, [
      `${intent.kind}, ${intent.locale}, ${String(intent.userProvidedFacts.length)} fact(s)`,
    ]);
  },
};
