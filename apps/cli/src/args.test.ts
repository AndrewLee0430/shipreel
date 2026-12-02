import { join, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  ArgsError,
  parseKitArgs,
  parseMatrixArgs,
  parseResearchArgs,
  slug,
  withScheme,
} from './args.js';

const cwd = resolve('/work');

describe('parseKitArgs', () => {
  // No --template: the run picks changelog or feature-drop after analyze (Q3, defaultTemplate).
  it('defaults to 16:9 video + carousel + X and LinkedIn copy, English, team plan, no fixed template', () => {
    const options = parseKitArgs(
      ['--update', 'notes/Big Release.md', '--recording', 'demo.webm'],
      cwd,
    );
    expect(options).toMatchObject({
      kitId: 'big-release',
      updateFile: join(cwd, 'notes', 'Big Release.md'),
      uploads: [{ id: 'rec-1', path: join(cwd, 'demo.webm'), kind: 'recording' }],
      plan: 'team',
      outDir: join(cwd, 'out', 'big-release'),
      yes: false,
      record: false,
      facts: [],
    });
    expect(options.selection).toEqual({
      videoRatios: ['16:9'],
      carousel: true,
      imageCardRatios: [],
      gif: false,
      copyPlatforms: ['x', 'linkedin'],
      changelog: false,
      newsletter: false,
      locales: ['en'],
    });
  });

  it('builds an explicit selection from format flags, keeping only what was asked for', () => {
    const options = parseKitArgs(
      [
        '--update',
        'u.md',
        '--recording',
        'r.mp4',
        '--screenshot',
        'a.png',
        '--screenshot',
        'b.JPG',
        '--video',
        '9:16,16:9',
        '--card',
        '4:5',
        '--gif',
        '--copy',
        'x,threads',
        '--newsletter',
        '--locales',
        'zh-TW,en',
        '--fact',
        ' Up to 100,000 rows ',
        '--brand-color',
        '#4F46E5',
        '--template',
        'integration',
        '--plan',
        'free',
        '--from',
        'storyboard',
        '-y',
      ],
      cwd,
    );
    expect(options.uploads.map((upload) => upload.id)).toEqual(['rec-1', 'shot-1', 'shot-2']);
    expect(options.selection).toEqual({
      videoRatios: ['9:16', '16:9'],
      carousel: false,
      imageCardRatios: ['4:5'],
      gif: true,
      copyPlatforms: ['x', 'threads'],
      changelog: false,
      newsletter: true,
      locales: ['zh-TW', 'en'],
    });
    expect(options).toMatchObject({
      facts: ['Up to 100,000 rows'],
      brandColors: ['#4f46e5'],
      template: 'integration',
      plan: 'free',
      from: 'storyboard',
      yes: true,
    });
  });

  it('allows only text formats without product visuals (L0)', () => {
    const textOnly = parseKitArgs(['--update', 'u.md', '--copy', 'x', '--changelog'], cwd);
    expect(textOnly.selection.copyPlatforms).toEqual(['x']);
    expect(parseKitArgs(['--update', 'u.md'], cwd).selection).toMatchObject({
      videoRatios: [],
      carousel: false,
    });
    expect(() => parseKitArgs(['--update', 'u.md', '--video', '16:9'], cwd)).toThrow(ArgsError);
  });

  it('rejects bad input with a readable error', () => {
    const bad: string[][] = [
      [],
      ['--update', 'u.md', '--recording', 'r.avi'],
      ['--update', 'u.md', '--screenshot', 's.gif'],
      ['--update', 'u.md', '--screenshot', 's.png', '--gif'],
      ['--update', 'u.md', '--recording', 'r.mp4', '--video', '1:1'],
      ['--update', 'u.md', '--recording', 'r.mp4', '--card', '9:16'],
      ['--update', 'u.md', '--locales', 'fr'],
      ['--update', 'u.md', '--template', 'kinetic-text'],
      ['--update', 'u.md', '--plan', 'enterprise'],
      ['--update', 'u.md', '--from', 'finalize'],
      ['--update', 'u.md', '--url', 'ftp://acme.test'],
      ['--update', 'u.md', '--brand-color', 'indigo'],
      ['--update', 'u.md', '--recording', 'r.mp4', '--copy', 'none', '--video', 'none'],
      ['--update', 'u.md', '--unknown'],
      ['--update', 'u.md', 'stray'],
    ];
    for (const argv of bad) {
      expect(() => parseKitArgs(argv, cwd), argv.join(' ')).toThrow(ArgsError);
    }
  });
});

describe('URLs without a scheme', () => {
  it('get https:// in every URL flag (PRD v1.8 F-2)', () => {
    expect(withScheme(' vela.an-tho.com/docs ')).toBe('https://vela.an-tho.com/docs');
    expect(withScheme('http://localhost:3000')).toBe('http://localhost:3000');
    const options = parseKitArgs(
      [
        '--update',
        'u.md',
        '--url',
        'acme.test',
        '--cta',
        'acme.test/pricing',
        '--reference',
        'ref.test',
      ],
      cwd,
    );
    expect(options).toMatchObject({
      productUrl: 'https://acme.test',
      ctaUrl: 'https://acme.test/pricing',
      referenceUrl: 'https://ref.test',
    });
    expect(() => parseKitArgs(['--update', 'u.md', '--url', 'not a url'], cwd)).toThrow(ArgsError);
  });
});

describe('parseKitArgs --brain (D48)', () => {
  it('defaults to openrouter, takes agent, and rejects anything else', () => {
    const base = ['--update', 'u.md', '--recording', 'r.mp4'];
    expect(parseKitArgs(base, cwd).brain).toBe('openrouter');
    expect(parseKitArgs([...base, '--brain', 'agent'], cwd).brain).toBe('agent');
    expect(() => parseKitArgs([...base, '--brain', 'gpt'], cwd)).toThrow(/--brain/);
  });
});

describe('parseResearchArgs', () => {
  it('needs a product URL, allows at most 3 competitors and defaults the output folder to the host', () => {
    expect(parseResearchArgs(['--url', 'vela.example'], cwd)).toEqual({
      kitId: 'research-vela-example',
      productUrl: 'https://vela.example',
      competitorUrls: [],
      locale: 'en',
      outDir: join(cwd, 'out', 'research-vela-example'),
      record: false,
    });
    expect(() => parseResearchArgs([], cwd)).toThrow(/--url/);
    expect(() =>
      parseResearchArgs(
        [
          '--url',
          'a.test',
          '--competitor',
          'b.test',
          '--competitor',
          'c.test',
          '--competitor',
          'd.test',
          '--competitor',
          'e.test',
        ],
        cwd,
      ),
    ).toThrow(/at most 3/);
    expect(() => parseResearchArgs(['--url', 'a.test', '--locale', 'fr'], cwd)).toThrow(ArgsError);
    expect(() => parseResearchArgs(['--url', 'a.test', 'stray'], cwd)).toThrow(ArgsError);
  });
});

describe('parseMatrixArgs', () => {
  it('renders every template and ratio at 720p by default', () => {
    expect(parseMatrixArgs(['--kit', 'demo/a', '--kit', 'demo/b'], cwd)).toEqual({
      kitDirs: [join(cwd, 'demo', 'a'), join(cwd, 'demo', 'b')],
      outDir: join(cwd, 'out', 'matrix'),
      plan: 'free',
      templates: ['feature-drop', 'improvements', 'integration', 'changelog'],
      ratios: ['16:9', '9:16', '4:5'],
    });
    expect(() => parseMatrixArgs([], cwd)).toThrow(ArgsError);
    expect(() => parseMatrixArgs(['--kit', 'a', '--templates', 'kinetic-text'], cwd)).toThrow(
      ArgsError,
    );
  });
});

describe('slug', () => {
  it('makes a kit id from a file name', () => {
    expect(slug('Acme Export — v2.1')).toBe('acme-export-v2-1');
    expect(slug('***')).toBe('kit');
  });
});
