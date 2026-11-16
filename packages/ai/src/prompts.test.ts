import { describe, expect, it } from 'vitest';

import { loadPrompt, renderPrompt } from './prompts.js';
import { ANALYZE_PROMPT_VERSION } from './steps/analyze.js';
import { BRIEF_PROMPT_VERSION } from './steps/brief.js';
import { CHANGELOG_PROMPT_VERSIONS } from './steps/changelog.js';
import { STORYBOARD_PROMPT_VERSION } from './steps/storyboard.js';

describe('prompts', () => {
  it.each<[string, string]>([
    ['analyze', ANALYZE_PROMPT_VERSION],
    ['brief', BRIEF_PROMPT_VERSION],
    ['storyboard', STORYBOARD_PROMPT_VERSION],
    ...CHANGELOG_PROMPT_VERSIONS.map((version): [string, string] => ['storyboard', version]),
  ])('%s/%s exists and starts with its version line', async (task, version) => {
    const text = await loadPrompt(task, version);
    expect(text.startsWith(`# ${task} ${version}`)).toBe(true);
  });

  it('fills placeholders and refuses to leave one empty', () => {
    expect(renderPrompt('Write in {{language}}.', { language: 'English' })).toBe(
      'Write in English.',
    );
    expect(() =>
      renderPrompt('Write in {{language}} for {{audience}}.', { language: 'English' }),
    ).toThrow(/\{\{audience\}\}/);
  });
});
