import type { Ratio } from '@shipreel/schema';
import { describe, expect, it } from 'vitest';

import { keyRegion, momentPage, planCarousel, stillSourceMs } from './carousel.js';
import { BASE_SIZE, contains, outputSize } from './geometry.js';
import type { TemplateName } from './layout.js';
import {
  capUpscale,
  carouselPageLayout,
  checkLayout,
  imageCardLayout,
  layoutFor,
  TEMPLATE_VERSIONS,
} from './layout.js';
import { safeRect, SAFE_AREAS } from './safe-areas.js';
import { sampleProps, sampleStoryboard } from './sample.js';
import { assertCaptions, CaptionError, captionFor, estimateLines, fitFontSize } from './text.js';
import { contrastRatio, legibleBackground, readableOn, themeFor } from './theme.js';
import {
  coverFrame,
  firstFootageFrame,
  previewFrames,
  sceneTimings,
  totalFrames,
} from './timeline.js';
import { footageLayer, zoomBoxAt, zoomTransform } from './zoom.js';

function must<T>(value: T | undefined): T {
  if (value === undefined) {
    throw new Error('missing value');
  }
  return value;
}

const TEMPLATES = Object.keys(TEMPLATE_VERSIONS) as TemplateName[];
const RATIOS: Ratio[] = ['16:9', '9:16', '4:5'];

describe('sizes and safe areas', () => {
  it('matches PRD F-7 sizes at 1080p and scales to 720p', () => {
    expect(BASE_SIZE).toEqual({
      '16:9': { width: 1920, height: 1080 },
      '9:16': { width: 1080, height: 1920 },
      '4:5': { width: 1080, height: 1350 },
    });
    expect(outputSize('16:9', '720p')).toEqual({ width: 1280, height: 720 });
    expect(outputSize('9:16', '720p')).toEqual({ width: 720, height: 1280 });
    expect(outputSize('4:5', '720p')).toEqual({ width: 720, height: 900 });
  });

  it('keeps every safe area inside the frame, strictest for 9:16', () => {
    for (const ratio of RATIOS) {
      const { width, height } = BASE_SIZE[ratio];
      expect(contains({ x: 0, y: 0, width, height }, safeRect(ratio))).toBe(true);
    }
    expect(SAFE_AREAS['9:16'].bottom).toBeGreaterThan(SAFE_AREAS['16:9'].bottom);
  });
});

describe('layout export (EVALS §3 item 4) passes A04–A06 for every template × ratio', () => {
  for (const template of TEMPLATES) {
    for (const ratio of RATIOS) {
      for (const locale of ['en', 'zh-TW'] as const) {
        for (const watermark of [false, true]) {
          it(`${template} ${ratio} ${locale}${watermark ? ' + watermark' : ''}`, () => {
            const props = sampleProps({
              template,
              ratio,
              locale,
              watermark,
              logoUrl: 'https://assets.invalid/logo.png',
            });
            const layout = layoutFor(props);
            expect(layout.scenes.map((scene) => scene.kind)).toEqual(
              template === 'changelog'
                ? ['hook', 'chapter', 'showcase', 'chapter', 'showcase', 'cta']
                : ['hook', 'showcase', 'claim', 'cta'],
            );
            expect(checkLayout(layout)).toEqual([]);
            const footage = layout.scenes
              .find((scene) => scene.kind === 'showcase')
              ?.elements.find((element) => element.role === 'footage');
            expect(footage?.rect.width).toBeGreaterThan(500);
          });
        }
      }
    }
  }

  it('reports text outside the safe area, tiny fonts, overlaps and low contrast', () => {
    const layout = layoutFor(sampleProps());
    const scene = layout.scenes[0];
    if (scene === undefined) {
      throw new Error('missing scene');
    }
    const bad = {
      ...layout,
      scenes: [
        {
          ...scene,
          elements: [
            {
              type: 'text' as const,
              role: 'caption' as const,
              rect: { x: 0, y: 0, width: 300, height: 80 },
              text: 'x',
              fontSize: 20,
              color: '#777777',
              background: '#888888',
              pill: false,
              align: 'center' as const,
              weight: 400 as const,
            },
            {
              type: 'text' as const,
              role: 'headline' as const,
              rect: { x: 100, y: 100, width: 600, height: 200 },
              text: 'y',
              fontSize: 80,
              color: '#ffffff',
              background: '#000000',
              pill: false,
              align: 'center' as const,
              weight: 800 as const,
            },
            {
              type: 'text' as const,
              role: 'cta' as const,
              rect: { x: 300, y: 150, width: 600, height: 200 },
              text: 'z',
              fontSize: 80,
              color: '#ffffff',
              background: '#000000',
              pill: true,
              align: 'center' as const,
              weight: 800 as const,
            },
          ],
        },
      ],
    };
    expect(
      checkLayout(bad)
        .map((issue) => issue.check)
        .sort(),
    ).toEqual(['A04', 'A05', 'A05', 'A06']);
  });
});

describe('stills', () => {
  it('lays out 5–8 carousel pages and an image card that pass A04–A06', () => {
    for (const template of TEMPLATES) {
      const props = sampleProps({
        template,
        ratio: '4:5',
        watermark: true,
        logoUrl: 'https://assets.invalid/logo.png',
      });
      const pages = planCarousel(props.storyboard);
      // A changelog has no claim scene: its two showcases each get a page (Q3).
      expect(pages.map((page) => page.kind)).toEqual(
        template === 'changelog'
          ? ['cover', 'overview', 'moment', 'moment', 'cta']
          : ['cover', 'overview', 'moment', 'claim', 'cta'],
      );
      for (const page of pages) {
        expect(checkLayout(carouselPageLayout(props, page))).toEqual([]);
      }
      const proof = must(pages.find((page) => page.kind === 'moment'));
      for (const ratio of ['16:9', '4:5'] as const) {
        const card = imageCardLayout(
          { ...props, spec: { ...props.spec, kind: 'image_card', ratio } },
          { scene: proof.scene, sourceMs: proof.sourceMs ?? 0 },
        );
        expect(checkLayout(card)).toEqual([]);
        expect(card.ratio).toBe(ratio);
      }
    }
  });

  it('shows each key moment as the whole frame at its still, spotlighting the zoom target (decision C)', () => {
    const storyboard = sampleStoryboard();
    const showcase = must(storyboard.scenes[1]);
    const page = momentPage({ ...showcase, still: { atMs: 9300 } });
    // Source time of the settled still, even outside the clip (1–5 s); the zoom target is the spotlight.
    expect(page.sourceMs).toBe(9300);
    expect(page.spotlight).toEqual([0.55, 0.05, 0.4, 0.3]);
    // Without a still, the middle of the clip; without a zoom target, no spotlight.
    expect(stillSourceMs(showcase)).toBe(3000);
    expect(keyRegion({ ...showcase, zoom: { keyframes: [{ atMs: 0, box: [0, 0, 1, 1] }] } })).toBe(
      undefined,
    );
    const layout = carouselPageLayout(sampleProps({ ratio: '4:5' }), page);
    expect(layout.footage).toEqual({
      scene: { ...showcase, still: { atMs: 9300 } },
      sourceMs: 9300,
      spotlight: [0.55, 0.05, 0.4, 0.3],
    });
  });

  it('never enlarges footage in a still by more than 1.3×', () => {
    const asset = { kind: 'recording' as const, src: 'x', width: 640, height: 360, durationMs: 1 };
    const capped = capUpscale({ x: 100, y: 100, width: 960, height: 540 }, asset);
    expect(capped.width).toBe(832);
    expect(capped.height).toBe(468);
    // Centred in the area it would have filled.
    expect(capped.x + capped.width / 2).toBe(580);
    const props = sampleProps({
      ratio: '4:5',
      assetSize: { width: 480, height: 270, durationMs: 8000 },
    });
    const page = must(
      planCarousel(props.storyboard).find((candidate) => candidate.kind === 'moment'),
    );
    const footage = carouselPageLayout(props, page).scenes[0]?.elements.find(
      (element) => element.type === 'box' && element.role === 'footage',
    );
    expect(footage?.rect.width).toBeLessThanOrEqual(Math.round(480 * 1.3));
  });

  it('caps carousels at 8 pages', () => {
    const storyboard = sampleStoryboard();
    const showcase = storyboard.scenes[1];
    if (showcase === undefined) {
      throw new Error('missing showcase');
    }
    const many = {
      ...storyboard,
      scenes: [
        must(storyboard.scenes[0]),
        ...Array.from({ length: 9 }, (_, i) => ({ ...showcase, id: `s${String(i)}` })),
        must(storyboard.scenes[2]),
        must(storyboard.scenes[3]),
      ],
    };
    const pages = planCarousel(many);
    expect(pages).toHaveLength(8);
    expect(pages.at(-1)?.kind).toBe('cta');
  });
});

describe('timeline', () => {
  it('computes scene starts, total length, cover and first footage frame', () => {
    const storyboard = sampleStoryboard();
    expect(sceneTimings(storyboard).map((timing) => timing.from)).toEqual([0, 60, 180, 270]);
    expect(totalFrames(storyboard)).toBe(360);
    // The cover is the proof showcase at its key still; without a still, its last frame.
    expect(coverFrame(storyboard)).toBe(179);
    const withStill = {
      ...storyboard,
      scenes: storyboard.scenes.map((scene) =>
        scene.kind === 'showcase' ? { ...scene, still: { atMs: 3000 } } : scene,
      ),
    };
    // 3 s into the source is 2 s (60 frames) into a clip that starts at 1 s.
    expect(coverFrame(withStill)).toBe(120);
    expect(coverFrame(withStill, { assetId: 'sample-rec', atMs: 3200 })).toBe(120);
    expect(firstFootageFrame(storyboard)).toBe(60);
  });

  it('picks four preview stills in video order: hook, showcase, claim and CTA', () => {
    const frames = previewFrames(sampleStoryboard());
    expect(frames.map((frame) => frame.sceneId)).toEqual(['hook', 'showcase-1', 'claim', 'cta']);
    expect(frames.map((frame) => frame.frame)).toEqual([59, 179, 269, 359]);
  });
});

describe('captions', () => {
  it('returns the locale caption and refuses a missing translation', () => {
    const [hook] = sampleStoryboard().scenes;
    if (hook === undefined) {
      throw new Error('missing hook');
    }
    expect(captionFor(hook, 'zh-TW')).toBe('報表一鍵匯出 CSV');
    expect(() => captionFor({ ...hook, captions: { en: 'Only English' } }, 'zh-TW')).toThrow(
      CaptionError,
    );
    expect(captionFor({ ...hook, captions: {} }, 'zh-TW')).toBeUndefined();
    expect(() => {
      assertCaptions(sampleStoryboard(), 'en');
    }).not.toThrow();
  });
});

describe('text fit', () => {
  it('wraps Latin by word and CJK by character, and shrinks to fit', () => {
    expect(estimateLines('Export any report to CSV in one click', 600, 64, true)).toBeGreaterThan(
      1,
    );
    expect(estimateLines('Export', 600, 64, true)).toBe(1);
    expect(estimateLines('報表一鍵匯出為CSV報表一鍵匯出為CSV', 400, 48, true)).toBeGreaterThan(1);
    const big = fitFontSize('Short', { width: 1600, height: 400 }, { max: 120, min: 36 });
    const small = fitFontSize(
      'A much longer headline that needs to wrap over several lines to fit at all',
      { width: 800, height: 300 },
      { max: 120, min: 36 },
    );
    expect(big).toBe(120);
    expect(small).toBeLessThan(big);
    expect(small).toBeGreaterThanOrEqual(36);
  });
});

describe('theme', () => {
  it('keeps text contrast at 4.5 or more, even for a pale brand color', () => {
    for (const color of ['#4f46e5', '#f59e0b', '#fde68a', '#22d3ee', '#ffffff', '#111827']) {
      const background = legibleBackground(color);
      expect(contrastRatio(background, readableOn(background))).toBeGreaterThanOrEqual(4.5);
    }
    const theme = themeFor(
      { id: 'b', colors: ['#fde68a'], font: { family: 'Lora', source: 'google' }, origin: 'url' },
      { palette: ['#0b1020'], fontClass: 'serif', theme: 'dark', radius: 'large', density: 'airy' },
      'feature-drop',
    );
    expect(theme).toMatchObject({ dark: true, surface: '#0b1020', radius: 36, spacing: 1.2 });
    expect(theme.fontFamily).toBe('"Noto Serif", "Noto Sans TC", sans-serif');
  });
});

describe('zoom', () => {
  it('eases between key frames and holds the first and last box', () => {
    const zoom = {
      keyframes: [
        { atMs: 0, box: [0, 0, 1, 1] as [number, number, number, number] },
        { atMs: 1000, box: [0.5, 0.5, 0.5, 0.5] as [number, number, number, number] },
      ],
    };
    expect(zoomBoxAt(zoom, 0)).toEqual([0, 0, 1, 1]);
    expect(zoomBoxAt(zoom, 15)).toEqual([0.25, 0.25, 0.75, 0.75]);
    expect(zoomBoxAt(zoom, 30)).toEqual([0.5, 0.5, 0.5, 0.5]);
    expect(zoomBoxAt(zoom, 300)).toEqual([0.5, 0.5, 0.5, 0.5]);
    expect(zoomBoxAt(undefined, 10)).toEqual([0, 0, 1, 1]);
  });

  it('fills the frame with the box without leaving the source', () => {
    expect(zoomTransform([0, 0, 1, 1], 1000, 500)).toEqual({
      scale: 1,
      translateX: -0,
      translateY: -0,
    });
    expect(zoomTransform([0.5, 0.5, 0.5, 0.5], 1000, 500)).toEqual({
      scale: 2,
      translateX: -1000,
      translateY: -500,
    });
    // A box at the right edge: the window is clamped inside the source.
    const edge = zoomTransform([0.9, 0.4, 0.2, 0.2], 1000, 500);
    expect(edge.scale).toBe(4);
    expect(edge.translateX).toBe(-3000);
  });

  // Q3 A4: a 1766×1232 recording in a 16:9 full-bleed frame was stretched to the frame. The footage layer keeps the
  // source aspect (covering the frame) and the box is placed in it.
  it('keeps the source aspect when the footage layer is larger than the frame', () => {
    const layer = footageLayer(1920, 1080, 1766 / 1232);
    expect(layer.width).toBe(1920);
    expect(layer.height / layer.width).toBeCloseTo(1232 / 1766, 6);
    const whole = zoomTransform([0, 0, 1, 1], 1920, 1080, layer);
    expect(whole.scale).toBe(1);
    expect(whole.translateX).toBeCloseTo(-0, 6);
    // Centred vertically: (layer height − frame height) / 2 cut from the top.
    expect(whole.translateY).toBeCloseTo(-(layer.height - 1080) / 2, 6);
    // A 16:9 window of the upper part, 0.6 wide: scale 1/0.6, its top-left at the window's top-left.
    const height = 0.6 * (1766 / 1232) * (9 / 16);
    const crop = zoomTransform([0.4, 0.1, 0.6, height], 1920, 1080, layer);
    expect(crop.scale).toBeCloseTo(1 / 0.6, 6);
    expect(crop.translateX).toBeCloseTo(-0.4 * 1920 * crop.scale, 4);
    expect(crop.translateY).toBeCloseTo(-0.1 * layer.height * crop.scale, 4);
    // A footage rect with the source's own aspect keeps the frame as its layer (framed shots unchanged).
    expect(footageLayer(1600, 1116.2, 1766 / 1232)).toEqual({ width: 1600, height: 1116.2 });
  });
});
