import { describe, expect, it } from 'vitest';

import { changelogInput, defaultTemplate, templateFor } from './kit.js';

// Q3 Part B: the changelog template is the default for a 16:9 video with two or more key moments; its kit metadata
// comes from the captured product page title and the kit date.

const selection = {
  videoRatios: ['16:9' as const],
  carousel: false,
  imageCardRatios: [],
  gif: false,
  copyPlatforms: [],
  changelog: false,
  newsletter: false,
  locales: ['en' as const],
};

describe('defaultTemplate', () => {
  it('picks changelog for a 16:9 video with 2+ key moments, else feature-drop', () => {
    expect(defaultTemplate(2, selection)).toBe('changelog');
    expect(defaultTemplate(1, selection)).toBe('feature-drop');
    expect(defaultTemplate(4, { ...selection, videoRatios: ['9:16'] })).toBe('feature-drop');
  });
});

describe('templateFor', () => {
  it('keeps a given template, else applies the rule to templateSelection when given (Q3.1)', () => {
    const stills = { ...selection, videoRatios: [] };
    expect(templateFor({}, 4, selection)).toBe('changelog');
    expect(templateFor({ template: 'feature-drop' }, 4, selection)).toBe('feature-drop');
    // An eval run of key stills renders no video, yet picks the template the case's chips would get.
    expect(templateFor({}, 4, stills)).toBe('feature-drop');
    expect(templateFor({ templateSelection: selection }, 4, stills)).toBe('changelog');
  });
});

describe('changelogInput', () => {
  const page = (title: string, headings?: string[]) => ({
    capture: {
      status: 'ok' as const,
      url: 'https://plausible.io',
      pages: [
        {
          url: 'https://plausible.io/',
          title,
          text: '',
          ...(headings === undefined ? {} : { headings }),
          screenshots: { desktop: 'd', mobile: 'm', fullPage: 'f' },
        },
      ],
      brand: {
        colors: ['#5850ec'],
        font: { family: 'Inter', source: 'fallback' as const },
        origin: 'url' as const,
      },
      skipped: [],
    },
  });

  it('takes the name and the tagline from the page title, and the month from the kit date', () => {
    const lumen = changelogInput(
      page('Lumen | Simple analytics for small teams'),
      '2026-10-22T03:04:20Z',
    );
    expect(lumen).toMatchObject({
      productName: 'Lumen',
      tagline: 'Simple analytics for small teams',
      release: { year: 2026, month: 10 },
    });
    // Q4: the storyboard gets the captured own-site text to check the quote against.
    expect(lumen.ownSiteText).toContain('Simple analytics for small teams');
  });

  it('prefers the own site hero heading (Q4), still never a comparing line', () => {
    const plausible = 'Plausible Analytics | Simple, privacy-friendly Google Analytics alternative';
    expect(
      changelogInput(page(plausible, ['Easy to use and privacy-friendly']), '2026-10-22T03:04:20Z')
        .tagline,
    ).toBe('Easy to use and privacy-friendly');
    expect(
      changelogInput(
        page(plausible, ['Privacy-friendly Google Analytics alternative']),
        '2026-10-22T03:04:20Z',
      ).tagline,
    ).toBeUndefined();
  });

  it('gives the storyboard no tagline when every candidate is a call to action (B6)', () => {
    const cta = page('Pilot | Start your free trial', ['Start free trial', 'Book a demo']);
    expect(changelogInput(cta, '2026-10-24T00:00:00Z')).toEqual({
      productName: 'Pilot',
      release: { year: 2026, month: 10 },
    });
  });

  it('leaves out a tagline that compares (Plausible names a competitor in its title)', () => {
    expect(
      changelogInput(
        page('Plausible Analytics | Simple, privacy-friendly Google Analytics alternative'),
        '2026-10-22T03:04:20Z',
      ),
    ).toEqual({ productName: 'Plausible Analytics', release: { year: 2026, month: 10 } });
    expect(changelogInput({}, '2026-01-02T00:00:00Z')).toEqual({
      release: { year: 2026, month: 1 },
    });
  });
});
