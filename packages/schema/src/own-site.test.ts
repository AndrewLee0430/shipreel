import { describe, expect, it } from 'vitest';

import type { CapturedPage } from './ingest.js';
import { isVerbatimIn, ownSiteText } from './ingest.js';
import { SceneSchema } from './storyboard.js';

// Q4 Part C: a tagline quoted verbatim from the user's own website may close a changelog video.

const page: CapturedPage = {
  url: 'https://plausible.io/',
  title: 'Plausible Analytics | Simple, privacy-friendly Google Analytics alternative',
  description: 'Plausible is intuitive, lightweight and open source web analytics.',
  headings: ['Easy to use and\nprivacy-friendly', 'Made and hosted in the EU'],
  text: 'Easy to use and privacy-friendly\nNo cookies. Fully compliant with GDPR.',
  screenshots: { desktop: 'd.png', mobile: 'm.png', fullPage: 'f.png' },
};

describe('own-site text', () => {
  it('finds a tagline word for word across title, description, headings and body', () => {
    const haystack = ownSiteText([page]);
    expect(isVerbatimIn('Easy to use and privacy-friendly', haystack)).toBe(true);
    expect(isVerbatimIn('Made and hosted in the EU', haystack)).toBe(true);
    expect(isVerbatimIn('intuitive, lightweight and open source web analytics', haystack)).toBe(
      true,
    );
  });

  it('rejects a paraphrase and an empty text', () => {
    const haystack = ownSiteText([page]);
    expect(isVerbatimIn('Easy and privacy-friendly analytics', haystack)).toBe(false);
    expect(isVerbatimIn('  ', haystack)).toBe(false);
  });
});

describe('Scene.subtitleSource', () => {
  const cta = {
    id: 'cta',
    kind: 'cta',
    durationFrames: 90,
    captions: { en: 'Try it' },
    subtitle: { en: 'Easy to use and privacy-friendly' },
  } as const;

  it('marks the outro subtitle as an own-site tagline', () => {
    expect(SceneSchema.safeParse({ ...cta, subtitleSource: 'own-site' }).success).toBe(true);
  });

  it('is refused on any other scene, or without a subtitle', () => {
    expect(
      SceneSchema.safeParse({ ...cta, kind: 'chapter', subtitleSource: 'own-site' }).success,
    ).toBe(false);
    const { subtitle: _subtitle, ...bare } = cta;
    expect(_subtitle).toBeDefined();
    expect(SceneSchema.safeParse({ ...bare, subtitleSource: 'own-site' }).success).toBe(false);
  });
});
