import type { Brief, SceneText, Storyboard } from '@shipreel/schema';
import { describe, expect, it } from 'vitest';

import { guardSceneText, guardStoryboardText } from './recheck.js';

// B9: saved scene lines are checked again on a resume; the flags in the file are not trusted.

const brief: Brief = {
  audience: 'existing_users',
  claim: 'Exports that keep your filters',
  cta: { label: 'Try exports' },
  hooks: {},
  userProvidedFacts: ['Exports handle up to 100,000 rows per report.'],
  flags: [],
};

const TAGLINE = 'Reports in 2 clicks';

function text(caption: string): SceneText {
  return {
    templateId: 'changelog',
    promptVersion: 'storyboard/v3',
    variant: 'close',
    locales: ['en'],
    scenes: [
      {
        id: 'intro',
        kind: 'hook',
        durationFrames: 60,
        captions: { en: 'What is new' },
        eyebrow: { en: 'Acme 3000 · CHANGELOG' },
        limits: { captions: { en: 20 } },
      },
      {
        id: 'chapter-1',
        kind: 'chapter',
        durationFrames: 90,
        chapter: 1,
        captions: { en: caption },
        limits: { captions: { en: 40 } },
      },
      {
        id: 'cta',
        kind: 'cta',
        durationFrames: 90,
        captions: { en: 'Acme' },
        subtitle: { en: TAGLINE },
        subtitleSource: 'own-site',
        limits: {},
      },
    ],
    flags: [],
  };
}

const input = { brief, ownSiteText: `Acme\n${TAGLINE}\nBuilt for teams` };

describe('guardSceneText', () => {
  it('flags a saved line with an unbacked number even though the file holds no flag', () => {
    const checked = guardSceneText(text('Exports 3x faster'), input);
    expect(checked.flags.map((flag) => [flag.field, flag.text, flag.reason])).toEqual([
      ['scenes.chapter-1.captions.en', '3x', 'comparative'],
      ['scenes.chapter-1.captions.en', 'faster', 'comparative'],
    ]);
    expect(checked.flags.every((flag) => flag.output === 'storyboard')).toBe(true);
  });

  it('keeps a backed number, the code eyebrow and a verbatim own-site tagline unflagged', () => {
    const checked = guardSceneText(text('Up to 100,000 rows per report'), input);
    expect(checked.flags).toEqual([]);
  });

  it('flags the tagline once it is no longer a verbatim quote of the site', () => {
    const edited = text('Filters stay on');
    const cta = edited.scenes[2];
    if (cta === undefined) {
      throw new Error('no cta scene');
    }
    const scenes = [
      edited.scenes[0],
      edited.scenes[1],
      { ...cta, subtitle: { en: 'Reports in 3 clicks' } },
    ];
    const checked = guardSceneText({ ...edited, scenes: scenes as SceneText['scenes'] }, input);
    expect(checked.flags.map((flag) => [flag.field, flag.text])).toEqual([
      ['scenes.cta.subtitle.en', '3'],
    ]);
  });

  it('recomputes the length flags (guardrail 3) from the scene length', () => {
    const checked = guardSceneText(
      text('A caption far too long for a three second scene: '.repeat(4)),
      input,
    );
    expect(checked.flags.map((flag) => flag.reason)).toEqual(['length']);
  });
});

describe('guardStoryboardText', () => {
  it('re-checks every line of a saved storyboard and carries only its length flags', () => {
    const storyboard = {
      templateId: 'changelog',
      scenes: text('Exports 3x faster').scenes,
    } as unknown as Storyboard;
    const checked = guardStoryboardText(
      storyboard,
      [
        {
          output: 'storyboard',
          field: 'scenes.intro.captions.en',
          text: '25 > 20',
          reason: 'length',
        },
        { output: 'storyboard', field: 'scenes.x', text: 'stale', reason: 'banned_word' },
      ],
      input,
    );
    expect(checked.flags.map((flag) => [flag.field, flag.reason])).toEqual([
      ['scenes.chapter-1.captions.en', 'comparative'],
      ['scenes.chapter-1.captions.en', 'comparative'],
      ['scenes.intro.captions.en', 'length'],
    ]);
  });
});
