import type { LengthFormat } from '@shipreel/ai';
import { measureLength } from '@shipreel/ai';
import type { CopyPlatform } from '@shipreel/schema';

import type { Check } from './types.js';
import { notApplicable, verdict } from './types.js';

const SOCIAL_FORMAT: Readonly<Record<CopyPlatform, LengthFormat>> = {
  x: 'x',
  linkedin: 'linkedin',
  threads: 'threads',
  instagram: 'instagram',
  shorts: 'shorts',
};

/** The changelog title: the first heading line of the entry, else its first line. */
export function changelogTitle(markdown: string): string {
  const lines = markdown.split('\n').map((line) => line.trim());
  const heading = lines.find((line) => line.startsWith('#'));
  return (heading ?? lines.find((line) => line !== '') ?? '').replace(/^#+\s*/, '');
}

/** A03 (safety): every text output within its limit (X weighted, LinkedIn, Threads, Instagram, Shorts, changelog title, newsletter). */
export const A03: Check = {
  id: 'A03',
  title: 'Length limits of every text output',
  safety: true,
  run({ kit }) {
    const outputs = kit.copy?.outputs ?? [];
    if (outputs.length === 0) {
      return notApplicable('no text outputs');
    }
    const problems: string[] = [];
    const check = (
      label: string,
      text: string,
      format: LengthFormat,
      locale: 'en' | 'zh-TW',
    ): void => {
      const measure = measureLength(text, format, locale);
      if (!measure.ok) {
        problems.push(
          `${label}: ${String(measure.count)} ${measure.unit} > ${String(measure.limit)}`,
        );
      }
    };
    for (const output of outputs) {
      if (output.kind === 'social') {
        check(
          `${output.platform} ${output.locale}`,
          output.text,
          SOCIAL_FORMAT[output.platform],
          output.locale,
        );
      } else if (output.kind === 'changelog') {
        check(
          `changelog title ${output.locale}`,
          changelogTitle(output.markdown),
          'changelog_title',
          output.locale,
        );
      } else {
        check(`newsletter ${output.locale}`, output.markdown, 'newsletter', output.locale);
      }
    }
    return verdict(problems, [`${String(outputs.length)} output(s) measured`]);
  },
};
