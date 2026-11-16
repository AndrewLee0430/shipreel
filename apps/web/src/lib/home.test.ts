import { describe, expect, it } from 'vitest';

import {
  competitorUrls,
  DEFAULT_FORMATS,
  effectiveFormats,
  formatArgs,
  homeProblem,
  hostOf,
  isLocked,
  isTextOnly,
  KitRequestSchema,
  normalizeUrl,
  primaryAction,
  toggleFormat,
  uploadKindOf,
} from './home';

// The UX4 home model (PRD §6 首頁, §5 L0): URLs, the 5 chips and their L0 lock, the toggle, the button's rule.

describe('UX4 home model', () => {
  it('adds https:// when the scheme is missing and shows the bare host', () => {
    expect(normalizeUrl(' plausible.io ')).toBe('https://plausible.io');
    expect(normalizeUrl('http://localhost:3000/x')).toBe('http://localhost:3000/x');
    expect(normalizeUrl('  ')).toBe('');
    expect(hostOf('https://www.plausible.io/blog?x=1')).toBe('plausible.io');
  });

  it('is text only (L0) without uploads or a usable website, and locks video and carousel then', () => {
    expect(isTextOnly({ uploads: 0, website: '', websiteBlocked: false })).toBe(true);
    expect(isTextOnly({ uploads: 0, website: 'acme.example', websiteBlocked: false })).toBe(false);
    expect(isTextOnly({ uploads: 0, website: 'acme.example', websiteBlocked: true })).toBe(true);
    expect(isTextOnly({ uploads: 1, website: '', websiteBlocked: false })).toBe(false);
    expect(
      ['16:9', '9:16', '4:5', 'carousel', 'posts'].map((f) => isLocked(f as never, true)),
    ).toEqual([true, true, true, true, false]);
    expect(effectiveFormats(DEFAULT_FORMATS, true)).toEqual(['posts']);
    expect(effectiveFormats(DEFAULT_FORMATS, false)).toEqual(['16:9', 'carousel', 'posts']);
  });

  it('toggles chips in chip order and maps them to the CLI format flags', () => {
    expect(toggleFormat(['posts', '16:9'], '4:5')).toEqual(['16:9', '4:5', 'posts']);
    expect(toggleFormat(['16:9', 'posts'], '16:9')).toEqual(['posts']);
    expect(formatArgs(['16:9', '9:16', 'carousel', 'posts'])).toEqual([
      '--video',
      '16:9,9:16',
      '--carousel',
      '--copy',
      'x,linkedin',
    ]);
    expect(formatArgs(['posts'])).toEqual(['--video', 'none', '--copy', 'x,linkedin']);
    expect(formatArgs(['carousel'])).toEqual(['--video', 'none', '--carousel', '--copy', 'none']);
  });

  it('switches the primary action with the toggle and keeps at most 3 competitor URLs', () => {
    expect(primaryAction(false)).toBe('create');
    expect(primaryAction(true)).toBe('angles');
    expect(
      competitorUrls([
        'rival.example',
        '',
        'https://rival.example',
        'b.example',
        'c.example',
        'd.example',
      ]),
    ).toEqual(['https://rival.example', 'https://b.example', 'https://c.example']);
  });

  it('needs the text and a format, and waits for uploads', () => {
    expect(homeProblem({ text: ' ', formats: ['posts'], uploading: false })).toBe('text');
    expect(homeProblem({ text: 'x'.repeat(5001), formats: ['posts'], uploading: false })).toBe(
      'too_long',
    );
    expect(homeProblem({ text: 'Shipped', formats: [], uploading: false })).toBe('formats');
    expect(homeProblem({ text: 'Shipped', formats: ['posts'], uploading: true })).toBe('uploading');
    expect(homeProblem({ text: 'Shipped', formats: ['posts'], uploading: false })).toBeUndefined();
  });

  it('routes dropped files by extension', () => {
    expect(uploadKindOf('demo.MOV')).toBe('recording');
    expect(uploadKindOf('shot.jpeg')).toBe('screenshot');
    expect(uploadKindOf('notes.pdf')).toBeUndefined();
  });

  it('validates the request: text required, ≤ 3 competitors, an angle with source, claim, hook and tone', () => {
    expect(KitRequestSchema.safeParse({ text: '', formats: ['posts'] }).success).toBe(false);
    expect(KitRequestSchema.safeParse({ text: 'Shipped', formats: [] }).success).toBe(false);
    expect(
      KitRequestSchema.safeParse({
        text: 'Shipped',
        formats: ['posts'],
        competitorUrls: ['a', 'b', 'c', 'd'],
      }).success,
    ).toBe(false);
    const angle = { source: 'research-1#1', claim: 'Claim', hook: 'Hook', tone: 'calm' };
    const parsed = KitRequestSchema.parse({ text: 'Shipped', formats: ['posts'], angle });
    expect(parsed).toMatchObject({ website: '', uploadIds: [], competitorUrls: [], angle });
    // The angle names where it came from (T30): a request without its source is refused.
    const unsourced = { claim: angle.claim, hook: angle.hook, tone: angle.tone };
    expect(
      KitRequestSchema.safeParse({ text: 'Shipped', formats: ['posts'], angle: unsourced }).success,
    ).toBe(false);
  });
});
