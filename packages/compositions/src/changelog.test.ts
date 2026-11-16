import type { Ratio, Scene, Storyboard } from '@shipreel/schema';
import { StoryboardSchema, VIDEO_MAX_FRAMES } from '@shipreel/schema';
import { describe, expect, it } from 'vitest';

import { cardRegions, releaseLabel, videoForRatio } from './changelog.js';
import type { Rect } from './geometry.js';
import type { CompositionLayout } from './layout.js';
import { checkLayout, layoutFor, revealsShotText } from './layout.js';
import { whooshTimes } from './node/kit.js';
import { sampleProps, sampleStoryboard } from './sample.js';
import { totalFrames } from './timeline.js';

// Q3 Part B: the changelog template's layouts, its portrait condense and its chapter whooshes.

const RATIOS: Ratio[] = ['16:9', '9:16', '4:5'];

/** A 40 s changelog: three chapters of two 6 s showcases each. */
function longChangelog(): Storyboard {
  const base = sampleStoryboard('changelog');
  const [intro, , showcase, , , cta] = base.scenes;
  if (intro === undefined || showcase === undefined || cta === undefined) {
    throw new Error('sample changed');
  }
  const scenes: Scene[] = [{ ...intro, durationFrames: 75 }];
  for (const chapter of [1, 2, 3]) {
    scenes.push({
      id: `chapter-${String(chapter)}`,
      kind: 'chapter',
      chapter,
      durationFrames: 60,
      captions: { en: `Chapter ${String(chapter)}` },
    });
    for (const n of [1, 2]) {
      scenes.push({
        ...showcase,
        id: `s${String(chapter)}-${String(n)}`,
        chapter,
        durationFrames: 160,
      });
    }
  }
  scenes.push({ ...cta, durationFrames: 105 });
  return StoryboardSchema.parse({ ...base, scenes });
}

describe('changelog layouts', () => {
  it.each(RATIOS)(
    '%s: intro, chapter cards, lower thirds and outro pass A04–A06 in both locales',
    (ratio) => {
      for (const locale of ['en', 'zh-TW'] as const) {
        const layout = layoutFor(
          sampleProps({ template: 'changelog', ratio, locale, logoUrl: 'https://x.invalid/l.png' }),
        );
        expect(checkLayout(layout)).toEqual([]);
        const roles = (id: string) =>
          layout.scenes
            .find((scene) => scene.sceneId === id)
            ?.elements.map((element) => element.role);
        expect(roles('intro')).toEqual(['eyebrow', 'headline', 'subtitle', 'badge', 'logo']);
        expect(roles('chapter-1')).toEqual(['numeral', 'headline', 'subtitle']);
        expect(roles('cta')).toEqual(['logo', 'headline', 'subtitle', 'cta']);
        const intro = layout.scenes[0]?.elements.find((element) => element.role === 'badge');
        expect(intro?.type === 'text' && intro.text).toBe(
          locale === 'en' ? 'October 2026 release' : '2026 年 10 月版本',
        );
      }
    },
  );

  it.each(RATIOS)(
    '%s: an outro without a tagline shows the brand line, CTA and logo only (B6)',
    (ratio) => {
      const props = sampleProps({
        template: 'changelog',
        ratio,
        locale: 'en',
        logoUrl: 'https://x.invalid/l.png',
      });
      const scenes = props.storyboard.scenes.map((scene) => {
        if (scene.kind !== 'cta') {
          return scene;
        }
        const rest = { ...scene };
        delete rest.subtitle;
        delete rest.subtitleSource;
        return rest;
      });
      const layout = layoutFor({ ...props, storyboard: { ...props.storyboard, scenes } });
      expect(checkLayout(layout)).toEqual([]);
      const outro = layout.scenes.find((scene) => scene.sceneId === 'cta');
      expect(outro?.elements.map((element) => element.role)).toEqual(['logo', 'headline', 'cta']);
    },
  );

  it.each(RATIOS)(
    '%s: without a tagline the CTA pill moves up and title + pill keep the outro centre (P0-5.1)',
    (ratio) => {
      const props = sampleProps({ template: 'changelog', ratio, locale: 'en' });
      const scenes = props.storyboard.scenes.map((scene) => {
        if (scene.kind !== 'cta') {
          return scene;
        }
        const rest = { ...scene };
        delete rest.subtitle;
        delete rest.subtitleSource;
        return rest;
      });
      const bare = layoutFor({ ...props, storyboard: { ...props.storyboard, scenes } });
      expect(checkLayout(bare)).toEqual([]);
      const rectOf = (layout: CompositionLayout, role: string): Rect => {
        const element = layout.scenes
          .find((scene) => scene.sceneId === 'cta')
          ?.elements.find((candidate) => candidate.role === role);
        if (element === undefined) {
          throw new Error(`no ${role}`);
        }
        return element.rect;
      };
      const full = layoutFor(props);
      const regions = cardRegions(ratio, false);
      // With a tagline nothing moves.
      expect(rectOf(full, 'headline').y).toBe(regions.outroTitle.y);
      expect(rectOf(full, 'subtitle').y).toBe(regions.outroBody.y);
      expect(rectOf(full, 'cta').y).toBe(regions.outroPill.y);
      const close = (regions.outroPill.y - regions.outroBody.y) / 2;
      const pill = rectOf(bare, 'cta');
      const title = rectOf(bare, 'headline');
      expect(pill.y).toBeCloseTo(regions.outroPill.y - close, 6);
      expect(title.y).toBeCloseTo(regions.outroTitle.y + close, 6);
      // The gap under the title is the one the tagline had, and the group's centre stays put.
      expect(pill.y - (title.y + title.height)).toBeCloseTo(
        regions.outroBody.y - (regions.outroTitle.y + regions.outroTitle.height),
        6,
      );
      const centre = (top: Rect, bottom: Rect) => (top.y + bottom.y + bottom.height) / 2;
      expect(centre(title, pill)).toBeCloseTo(
        centre(rectOf(full, 'headline'), rectOf(full, 'cta')),
        6,
      );
    },
  );

  describe('one text reveal per scene (P0-5.1)', () => {
    const layout = layoutFor(
      sampleProps({ template: 'changelog', ratio: '16:9', logoUrl: 'https://x.invalid/l.png' }),
    );
    it.each([
      ['hook', 'headline', ['eyebrow', 'headline', 'subtitle', 'badge']],
      ['chapter', 'headline', ['numeral', 'headline', 'subtitle']],
      ['showcase', 'caption', ['eyebrow', 'caption']],
      ['cta', 'headline', ['headline', 'subtitle', 'cta']],
    ] as const)('%s: only the %s plays shot.text', (kind, revealed, texts) => {
      const scene = layout.scenes.find((candidate) => candidate.kind === kind);
      const elements = (scene?.elements ?? []).filter((element) => element.type === 'text');
      expect(elements.map((element) => element.role)).toEqual(texts);
      expect(
        elements
          .filter((element) => revealsShotText('changelog', kind, element.role))
          .map((element) => element.role),
      ).toEqual([revealed]);
    });

    it('leaves the other templates as they were: every layer but the badge, the CTA pill too', () => {
      expect(revealsShotText('feature-drop', 'hook', 'headline')).toBe(true);
      expect(revealsShotText('feature-drop', 'hook', 'badge')).toBe(false);
      expect(revealsShotText('feature-drop', 'showcase', 'caption')).toBe(true);
      expect(revealsShotText('integration', 'cta', 'cta')).toBe(true);
    });
  });

  it('puts the chapter name above a full-bleed caption at 16:9', () => {
    const layout = layoutFor(sampleProps({ template: 'changelog', ratio: '16:9' }));
    const showcase = layout.scenes.find((scene) => scene.sceneId === 'showcase-1');
    expect(showcase?.elements.map((element) => element.role)).toEqual([
      'footage',
      'scrim',
      'eyebrow',
      'caption',
    ]);
    const eyebrow = showcase?.elements.find((element) => element.role === 'eyebrow');
    expect(eyebrow?.type === 'text' && eyebrow.text).toBe('EXPORT');
  });

  it.each(['9:16', '4:5'] as const)(
    '%s: a full-bleed showcase runs the crop across the width, its band under the scrim (T18)',
    (ratio) => {
      for (const locale of ['en', 'zh-TW'] as const) {
        const layout = layoutFor(sampleProps({ template: 'changelog', ratio, locale }));
        expect(checkLayout(layout)).toEqual([]);
        const showcase = layout.scenes.find((scene) => scene.sceneId === 'showcase-1');
        expect(showcase?.elements.map((element) => element.role)).toEqual([
          'footage',
          'scrim',
          'eyebrow',
          'caption',
        ]);
        const footage = showcase?.elements[0];
        const scrim = showcase?.elements[1];
        if (footage?.type !== 'box' || scrim?.type !== 'box') throw new Error('layout changed');
        expect(footage.bleed).toBe(true);
        expect(footage.rect.x).toBe(0);
        expect(footage.rect.width).toBe(1080);
        expect(footage.rect.width / footage.rect.height).toBeCloseTo(16 / 9, 2);
        // The scrim turns solid where the crop's caption band (lower 22 %) starts, and runs to the bottom.
        const solidY = scrim.rect.y + scrim.rect.height * (scrim.solidFrom ?? 0);
        expect(solidY).toBeCloseTo(footage.rect.y + footage.rect.height * 0.78, 0);
        expect(scrim.rect.y + scrim.rect.height).toBe(ratio === '9:16' ? 1920 : 1350);
        // The lower third sits on the solid part, below the visible footage.
        const caption = showcase?.elements[3];
        expect(caption?.rect.y).toBeGreaterThanOrEqual(solidY);
      }
    },
  );

  it('keeps feature-drop portrait showcases framed', () => {
    const layout = layoutFor(sampleProps({ template: 'feature-drop', ratio: '9:16' }));
    const footage = layout.scenes
      .flatMap((scene) => scene.elements)
      .find((element) => element.role === 'footage');
    expect(footage?.type === 'box' && footage.bleed).toBeFalsy();
  });

  it('labels the release month from fixed tables', () => {
    expect(releaseLabel({ year: 2026, month: 1 }, 'en')).toBe('January 2026 release');
    expect(releaseLabel(undefined, 'en')).toBeUndefined();
  });
});

describe('videoForRatio', () => {
  it('keeps 16:9 and other templates as they are', () => {
    const long = longChangelog();
    expect(totalFrames(long)).toBeGreaterThan(VIDEO_MAX_FRAMES);
    expect(videoForRatio(long, '16:9')).toBe(long);
    const feature = sampleStoryboard('feature-drop');
    expect(videoForRatio(feature, '9:16')).toBe(feature);
  });

  it.each(['9:16', '4:5'] as const)(
    '%s: condenses a 40 s changelog to ≤ 30 s with fewer chapter cards',
    (ratio) => {
      const long = longChangelog();
      const short = videoForRatio(long, ratio);
      expect(StoryboardSchema.safeParse(short).success).toBe(true);
      expect(totalFrames(short)).toBeLessThanOrEqual(VIDEO_MAX_FRAMES);
      const cards = short.scenes.filter((scene) => scene.kind === 'chapter');
      expect(cards.length).toBeLessThan(3);
      expect(cards.every((card) => card.durationFrames <= 45)).toBe(true);
      // Q4: the last chapter is the payoff; earlier cards go first, its showcases stay.
      expect(cards.at(-1)?.chapter).toBe(3);
      expect(short.scenes.filter((scene) => scene.chapter === 3)).toHaveLength(3);
      // Every clip still ends inside its scene.
      for (const scene of short.scenes) {
        if (scene.source !== undefined && scene.source.endMs > scene.source.startMs) {
          expect(scene.source.endMs - scene.source.startMs).toBeLessThanOrEqual(
            Math.round((scene.durationFrames / 30) * 1000),
          );
        }
      }
    },
  );
});

describe('videoForRatio drops (Q4)', () => {
  it('drops the context shot first, then earlier chapters, and keeps the payoff chapter', () => {
    const long = longChangelog();
    const context = long.scenes.find((scene) => scene.kind === 'showcase');
    if (context === undefined) throw new Error('sample changed');
    // The schema parse below drops the undefined chapter: a context shot belongs to no chapter.
    const unchaptered = { ...context, chapter: undefined };
    // Too long even with 3 s showcases: some must go.
    const crowded = StoryboardSchema.parse({
      ...long,
      scenes: [
        long.scenes[0],
        { ...unchaptered, id: 'context', durationFrames: 160 },
        ...long.scenes.slice(1, -1),
        ...[4, 5].map((n) => ({
          ...unchaptered,
          id: `s3-${String(n)}`,
          chapter: 3,
          durationFrames: 160,
        })),
        long.scenes.at(-1),
      ],
    });
    const short = videoForRatio(crowded, '9:16');
    expect(totalFrames(short)).toBeLessThanOrEqual(VIDEO_MAX_FRAMES);
    const ids = short.scenes.map((scene) => scene.id);
    expect(ids).not.toContain('context');
    expect(ids).toEqual(expect.arrayContaining(['chapter-3', 's3-1', 's3-2', 's3-4', 's3-5']));
    expect(ids.filter((id) => id.startsWith('s1-')).length).toBeLessThan(2);
  });
});

describe('whooshTimes', () => {
  it('plays a whoosh on each chapter card cut, none in other templates', () => {
    const board = sampleStoryboard('changelog');
    // Intro 75 f; chapter 1 at 2.5 s; showcase 120 f; chapter 2 at 2.5 + 1.8 + 4 = 8.3 s.
    expect(whooshTimes(board)).toEqual([2500, 8300]);
    expect(whooshTimes(sampleStoryboard('feature-drop'))).toEqual([]);
  });
});
