import type { CapturedPage } from '@shipreel/schema';
import { describe, expect, it } from 'vitest';

import { pickTagline } from './tagline.js';

// Q4 Part C: the own-site tagline candidate (founder 2026-10-23).

function page(overrides: Partial<CapturedPage> = {}): CapturedPage {
  return {
    url: 'https://plausible.io/',
    title: 'Plausible Analytics | Simple, privacy-friendly Google Analytics alternative',
    text: 'Easy to use and privacy-friendly\nStart your free trial',
    screenshots: { desktop: 'd.png', mobile: 'm.png', fullPage: 'f.png' },
    ...overrides,
  };
}

describe('pickTagline', () => {
  it('takes the hero heading when it fits', () => {
    expect(pickTagline([page({ headings: ['Easy to use and privacy-friendly'] })])).toEqual({
      text: 'Easy to use and privacy-friendly',
      url: 'https://plausible.io/',
      from: 'heading',
    });
  });

  it('skips a comparing or too-long heading and falls back to the subheading', () => {
    const tagline = pickTagline([
      page({
        headings: [
          'Easy to use and privacy-friendly Google Analytics alternative',
          'Made and hosted in the EU',
        ],
      }),
    ]);
    expect(tagline?.text).toBe('Made and hosted in the EU');
    const long = pickTagline([
      page({
        headings: [
          'Plausible is intuitive, lightweight and open source web analytics for everyone',
        ],
        description: 'Simple metrics only',
      }),
    ]);
    expect(long).toMatchObject({ text: 'Simple metrics only', from: 'description' });
  });

  it('never returns the comparing title part, nor a repeated line (B6: no slogan fallback)', () => {
    expect(pickTagline([page()])).toBeUndefined();
    const repeated = pickTagline([
      page(),
      page({
        url: 'https://plausible.io/about',
        title: 'About',
        text: 'Easy to use and privacy-friendly\nOur story',
      }),
    ]);
    expect(repeated).toBeUndefined();
  });

  it('counts Han characters as words (zh-TW headings)', () => {
    expect(pickTagline([page({ headings: ['簡單好用的網站分析'] })])?.text).toBe(
      '簡單好用的網站分析',
    );
    expect(
      pickTagline([page({ headings: ['為重視隱私的團隊打造的簡單網站流量分析工具'] })]),
    ).toBeUndefined();
  });

  it('rejects calls to action, in English and zh-TW, whatever the case', () => {
    for (const cta of [
      'Start free trial',
      'start your free trial today',
      'Get started in minutes',
      'Try Plausible free for 30 days',
      'Sign up for free',
      'Book a demo',
      'Buy the team plan',
      'Join 14,000 teams',
      'Learn more about privacy',
      'See it in action',
      'View live demo',
      '立即免費試用',
      '免費試用三十天',
      '了解更多方案',
    ]) {
      expect(pickTagline([page({ headings: [cta] })]), cta).toBeUndefined();
    }
    // A verb inside the line is fine; only the opener counts.
    expect(pickTagline([page({ headings: ['Analytics you can start trusting'] })])?.text).toBe(
      'Analytics you can start trusting',
    );
  });

  it('rejects the text of a button, link or nav (CapturedPage.controls)', () => {
    const tagline = pickTagline([
      page({
        headings: ['Funnels and user journeys', 'Made and hosted in the EU'],
        controls: ['Why Plausible', 'Funnels and user journeys →', 'Pricing'],
      }),
    ]);
    expect(tagline).toMatchObject({ text: 'Made and hosted in the EU', from: 'subheading' });
  });

  it('B6: the plausible.io capture shape (q4-c008) yields none instead of "Start free trial"', () => {
    // The q4 capture's home page and a second page as captured on 2026-10-23 (text cut to the lines that matter):
    // every candidate compares, asks or is a button; "Start free trial" and "View live demo" repeat on every page.
    const chrome = 'Why Plausible\nResources\nPricing\nLogin\nStart free trial';
    const home = page({
      title: 'Plausible Analytics | Simple, privacy-friendly Google Analytics alternative',
      description:
        'Plausible is a lightweight and open-source Google Analytics alternative. Your website data is 100% yours and the privacy of your visitors is respected.',
      headings: [
        'Easy to use and privacy-friendly Google Analytics alternative',
        'Why use Plausible Analytics?',
        'People ❤️ Plausible',
        "It's time to ditch Google Analytics",
        'Traffic based plans that match your growth',
      ],
      text: `${chrome}\nEasy to use and privacy-friendly Google Analytics alternative\nStart free trial\nView live demo\nFunnels and user journeys\nFunnels and user journeys\nStart your free trial today\nStart free trial\nView live demo\nMade and hosted in the EU 🇪🇺`,
    });
    const second = page({
      url: 'https://plausible.io/simple-web-analytics',
      title: 'Simple web analytics for people who just want the numbers | Plausible Analytics',
      text: `${chrome}\nSimple web analytics for people who just want the numbers\nStart free trial\nView live demo\nMade and hosted in the EU 🇪🇺`,
    });
    // Without `controls` (captures from before B6, like the q4 kit's) and with them.
    expect(pickTagline([home, second])).toBeUndefined();
    expect(
      pickTagline([
        { ...home, controls: ['Why Plausible', 'Start free trial', 'View live demo'] },
        second,
      ]),
    ).toBeUndefined();
  });

  it('a real heading still wins next to CTA buttons', () => {
    expect(
      pickTagline([
        page({
          headings: ['Easy to use and privacy-friendly'],
          text: 'Start free trial\nEasy to use and privacy-friendly\nStart free trial',
          controls: ['Start free trial', 'Login'],
        }),
      ]),
    ).toEqual({
      text: 'Easy to use and privacy-friendly',
      url: 'https://plausible.io/',
      from: 'heading',
    });
  });

  it('quotes only text the capture holds: a heading line break counts as a space', () => {
    expect(pickTagline([page({ headings: ['Easy to use and\nprivacy-friendly'] })])?.text).toBe(
      'Easy to use and privacy-friendly',
    );
  });
});
