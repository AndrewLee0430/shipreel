import { describe, expect, it } from 'vitest';

import type { OutputSelection } from './output.js';
import {
  defaultOutputSelection,
  expandOutputSelection,
  isTextOnlySelection,
  OutputSelectionSchema,
  outputSelectionSchemaFor,
  OutputSpecSchema,
} from './output.js';

function nothingSelected(): OutputSelection {
  return {
    videoRatios: [],
    carousel: false,
    imageCardRatios: [],
    gif: false,
    copyPlatforms: [],
    changelog: false,
    newsletter: false,
    locales: ['en'],
  };
}

function select(overrides: Partial<OutputSelection>): OutputSelection {
  return { ...nothingSelected(), ...overrides };
}

describe('OutputSelectionSchema', () => {
  it('accepts any single selected item', () => {
    const singles: Partial<OutputSelection>[] = [
      { videoRatios: ['9:16'] },
      { carousel: true },
      { imageCardRatios: ['4:5'] },
      { gif: true },
      { copyPlatforms: ['shorts'] },
      { changelog: true },
      { newsletter: true },
    ];
    for (const single of singles) {
      expect(OutputSelectionSchema.safeParse(select(single)).success, JSON.stringify(single)).toBe(
        true,
      );
    }
  });

  it('rejects a selection with nothing selected', () => {
    const result = OutputSelectionSchema.safeParse(nothingSelected());
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toMatch(/at least one output format/);
  });

  it('requires at least one locale', () => {
    const result = OutputSelectionSchema.safeParse(select({ changelog: true, locales: [] }));
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(['locales']);
  });

  it('rejects duplicates and 9:16 image cards', () => {
    const duplicateRatio = OutputSelectionSchema.safeParse(
      select({ videoRatios: ['16:9', '16:9'] }),
    );
    expect(duplicateRatio.error?.issues[0]?.path).toEqual(['videoRatios']);
    expect(duplicateRatio.error?.issues[0]?.message).toMatch(/Duplicate/);

    const duplicateLocale = OutputSelectionSchema.safeParse(
      select({ changelog: true, locales: ['en', 'en'] }),
    );
    expect(duplicateLocale.error?.issues[0]?.path).toEqual(['locales']);

    const tallCard = OutputSelectionSchema.safeParse({ ...select({}), imageCardRatios: ['9:16'] });
    expect(tallCard.error?.issues[0]?.path).toEqual(['imageCardRatios', 0]);
  });
});

describe('outputSelectionSchemaFor (L0 restrictions)', () => {
  const textOnly = select({ copyPlatforms: ['x', 'threads'], changelog: true, newsletter: true });
  const withVisuals = select({ videoRatios: ['16:9'], carousel: true, copyPlatforms: ['x'] });

  it('allows text formats for L0', () => {
    expect(outputSelectionSchemaFor('L0').safeParse(textOnly).success).toBe(true);
  });

  it('rejects every visual format for L0, naming the field', () => {
    const result = outputSelectionSchemaFor('L0').safeParse(
      select({ videoRatios: ['4:5'], carousel: true, imageCardRatios: ['16:9'], gif: true }),
    );
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.path)).toEqual([
      ['videoRatios'],
      ['carousel'],
      ['imageCardRatios'],
      ['gif'],
    ]);
  });

  it('allows visual formats for L1 and L2', () => {
    expect(outputSelectionSchemaFor('L1').safeParse(withVisuals).success).toBe(true);
    expect(outputSelectionSchemaFor('L2').safeParse(withVisuals).success).toBe(true);
  });

  it('still requires at least one item for L0', () => {
    expect(outputSelectionSchemaFor('L0').safeParse(nothingSelected()).success).toBe(false);
  });
});

describe('defaultOutputSelection', () => {
  it('is 16:9 video + carousel + X and LinkedIn copy, everything else off', () => {
    expect(defaultOutputSelection({ locale: 'en', level: 'L2' })).toEqual({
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

  it('drops visual formats for L0 so the default stays valid', () => {
    const selection = defaultOutputSelection({ locale: 'zh-TW', level: 'L0' });
    expect(isTextOnlySelection(selection)).toBe(true);
    expect(selection.copyPlatforms).toEqual(['x', 'linkedin']);
    expect(selection.locales).toEqual(['zh-TW']);
    expect(outputSelectionSchemaFor('L0').safeParse(selection).success).toBe(true);
  });
});

describe('isTextOnlySelection', () => {
  it('is true only when text formats are selected and visual ones are not', () => {
    expect(isTextOnlySelection(select({ changelog: true }))).toBe(true);
    expect(isTextOnlySelection(select({ changelog: true, gif: true }))).toBe(false);
    expect(isTextOnlySelection(select({ gif: true }))).toBe(false);
  });
});

describe('expandOutputSelection', () => {
  it('expands the default selection on the free plan to 720p watermarked outputs', () => {
    const specs = expandOutputSelection(
      defaultOutputSelection({ locale: 'en', level: 'L2' }),
      'free',
    );
    expect(specs).toEqual([
      { kind: 'video', ratio: '16:9', locale: 'en', resolution: '720p', watermark: true },
      { kind: 'thumbnail', ratio: '16:9', locale: 'en', resolution: '720p', watermark: true },
      { kind: 'carousel', ratio: '4:5', locale: 'en', resolution: '720p', watermark: true },
    ]);
  });

  it('uses 1080p without a watermark on paid plans', () => {
    for (const plan of ['single_kit', 'team', 'studio'] as const) {
      const specs = expandOutputSelection(select({ videoRatios: ['9:16'] }), plan);
      expect(
        specs.every((spec) => spec.resolution === '1080p' && !spec.watermark),
        plan,
      ).toBe(true);
    }
  });

  it('makes one video and one thumbnail per ratio × locale, in PRD F-7 ratio order', () => {
    const specs = expandOutputSelection(
      select({ videoRatios: ['4:5', '9:16', '16:9'], locales: ['zh-TW', 'en'] }),
      'team',
    );
    const videos = specs.filter((spec) => spec.kind === 'video');
    const thumbnails = specs.filter((spec) => spec.kind === 'thumbnail');
    expect(videos.map((spec) => `${spec.locale} ${spec.ratio ?? ''}`)).toEqual([
      'zh-TW 16:9',
      'zh-TW 9:16',
      'zh-TW 4:5',
      'en 16:9',
      'en 9:16',
      'en 4:5',
    ]);
    expect(thumbnails).toHaveLength(6);
  });

  it('makes one carousel per locale and one image card per ratio × locale', () => {
    const specs = expandOutputSelection(
      select({ carousel: true, imageCardRatios: ['4:5', '16:9'], locales: ['en', 'zh-TW'] }),
      'team',
    );
    expect(specs.map((spec) => `${spec.kind} ${spec.locale} ${spec.ratio ?? ''}`)).toEqual([
      'carousel en 4:5',
      'carousel zh-TW 4:5',
      'image_card en 16:9',
      'image_card en 4:5',
      'image_card zh-TW 16:9',
      'image_card zh-TW 4:5',
    ]);
  });

  it('makes one GIF and one silent MP4 at source aspect, under the primary locale', () => {
    const specs = expandOutputSelection(select({ gif: true, locales: ['zh-TW', 'en'] }), 'team');
    expect(specs).toEqual([
      { kind: 'gif', locale: 'zh-TW', resolution: '1080p', watermark: false },
      { kind: 'silent_mp4', locale: 'zh-TW', resolution: '1080p', watermark: false },
    ]);
  });

  it('returns no visual outputs for a text-only selection', () => {
    expect(
      expandOutputSelection(select({ copyPlatforms: ['x'], changelog: true }), 'free'),
    ).toEqual([]);
  });

  it('includes only selected formats, and every spec is a valid OutputSpec', () => {
    const specs = expandOutputSelection(
      select({ videoRatios: ['9:16'], gif: true, locales: ['en'] }),
      'free',
    );
    expect(new Set(specs.map((spec) => spec.kind))).toEqual(
      new Set(['video', 'thumbnail', 'gif', 'silent_mp4']),
    );
    for (const spec of specs) {
      expect(OutputSpecSchema.safeParse(spec).success, JSON.stringify(spec)).toBe(true);
    }
  });

  it('rejects an invalid selection', () => {
    expect(() => expandOutputSelection(nothingSelected(), 'free')).toThrow();
  });
});

describe('OutputSpecSchema', () => {
  const base = { locale: 'en', resolution: '1080p', watermark: false } as const;

  it('requires a ratio except for gif and silent_mp4', () => {
    expect(OutputSpecSchema.safeParse({ ...base, kind: 'video' }).success).toBe(false);
    expect(OutputSpecSchema.safeParse({ ...base, kind: 'gif' }).success).toBe(true);
    expect(OutputSpecSchema.safeParse({ ...base, kind: 'gif', ratio: '16:9' }).success).toBe(false);
  });

  it('restricts carousel to 4:5 and image cards to 16:9 or 4:5', () => {
    expect(OutputSpecSchema.safeParse({ ...base, kind: 'carousel', ratio: '16:9' }).success).toBe(
      false,
    );
    expect(OutputSpecSchema.safeParse({ ...base, kind: 'image_card', ratio: '9:16' }).success).toBe(
      false,
    );
    expect(OutputSpecSchema.safeParse({ ...base, kind: 'image_card', ratio: '4:5' }).success).toBe(
      true,
    );
  });
});
