import type {
  Box,
  CompositionProps,
  Locale,
  Ratio,
  RenderAsset,
  Scene,
  Storyboard,
  TemplateId,
} from '@shipreel/schema';
import { belowSource, BLEED_KEY_CLEAR, STILL_UPSCALE_MAX } from '@shipreel/schema';

import {
  cardRegions,
  eyebrowColor,
  LIVE_NOW,
  mutedColor,
  numeral,
  releaseLabel,
} from './changelog.js';
import type { Rect } from './geometry.js';
import { BASE_SIZE, contains, fitAspect, overlaps, rect } from './geometry.js';
import { MIN_FONT_PX, safeRect } from './safe-areas.js';
import { captionFor, estimateLines, fitFontSize, LINE_HEIGHT } from './text.js';
import type { Theme } from './theme.js';
import { contrastRatio, MIN_CONTRAST, themeFor } from './theme.js';
import { sceneTimings } from './timeline.js';

// One layout function for every element of every scene, per ratio. Components render exactly these rects
// and font sizes, and the same data is the layout export (EVALS §3 item 4) that the A04–A06 checks read.

export type TemplateName = Exclude<TemplateId, 'kinetic-text'>;

export interface TextElement {
  readonly type: 'text';
  /** eyebrow, subtitle, numeral: the changelog template's card and lower-third lines (Q3). */
  readonly role:
    'badge' | 'headline' | 'caption' | 'cta' | 'watermark' | 'eyebrow' | 'subtitle' | 'numeral';
  readonly rect: Rect;
  readonly text: string;
  readonly fontSize: number;
  readonly color: string;
  /** Color behind the text (pill color, or the scene background). */
  readonly background: string;
  /** Whether the element draws its own pill background. */
  readonly pill: boolean;
  readonly align: 'left' | 'center';
  readonly weight: 400 | 600 | 800;
  /** Letter-spaced capitals (eyebrows). */
  readonly caps?: boolean;
}

export interface BoxElement {
  readonly type: 'box';
  /** scrim: the dark gradient under a full-bleed caption (Q3 A4), solid on the caption's side (it hides a page banner). */
  readonly role: 'logo' | 'footage' | 'scrim';
  readonly rect: Rect;
  /** Footage that runs edge to edge (no frame, shadow or entrance) without covering the whole frame (Q4 T18). */
  readonly bleed?: true;
  /** Scrim: where (0–1 of its height, from the faded edge) it turns solid; absent = the 16:9 lower-third stops. */
  readonly solidFrom?: number;
  /** Scrim colour (#rrggbb); absent = SCRIM_INK. */
  readonly color?: string;
}

/**
 * Whether a text layer plays the scene's text reveal (`Scene.shot.text`); the others fade and rise. A changelog
 * scene reveals one layer (P0-5.1): a showcase its caption, a card its headline; the CTA pill keeps its entrance
 * only. Other templates reveal every layer but the badge.
 */
export function revealsShotText(
  template: TemplateName,
  kind: Scene['kind'],
  role: TextElement['role'],
): boolean {
  if (template === 'changelog') {
    return role === (kind === 'showcase' ? 'caption' : 'headline');
  }
  return role !== 'badge';
}

/** Darkest colour of the full-bleed scrim; captions over it are checked against it (EVALS A06). */
export const SCRIM_INK = '#080a12';

export type LayoutElement = TextElement | BoxElement;

export interface SceneLayout {
  readonly sceneId: string;
  readonly kind: Scene['kind'];
  readonly from: number;
  readonly durationInFrames: number;
  readonly background: string;
  readonly elements: readonly LayoutElement[];
}

export interface CompositionLayout {
  readonly ratio: Ratio;
  readonly width: number;
  readonly height: number;
  readonly safe: Rect;
  readonly scenes: readonly SceneLayout[];
}

/**
 * 2.0.0 (Q1, ARCHITECTURE §8 v1.6): shot library motion and transitions, full-bleed showcases with caption bands,
 * whole-frame carousel and image-card stills with a spotlight, covers from the proof showcase's key still.
 * 2.1.0 (Q3): type-on keeps whole words, shape transitions open on the footage at rest, logo plates, full-bleed
 * footage at its own aspect with a lower-third caption on a scrim. Storyboards from 2.0.0 render unchanged in
 * format; the CLI upgrades a reused one (same major version).
 * changelog 1.1.0 (Q4): portrait condensing keeps the last (payoff) chapter; earlier cards and showcases go first.
 * changelog 1.2.0 (Q4 T18): 9:16 and 4:5 showcases of a full-bleed shot run the 16:9 crop across the frame width,
 * its lower 22 % (a page banner the crop keeps) under a solid scrim that holds the lower third.
 * changelog 1.3.0 (P0-5 B4): on the varied beat grid, the intro and the first chapter card keep their saved lengths
 * when growing them would start the first footage after frame 150; the first showcase takes up the difference.
 * changelog 1.4.0 (P0-5.1): one text reveal per scene (the card headline, the showcase caption), the other lines
 * fade and rise and the CTA pill only enters; an outro without a tagline closes the gap between title and pill.
 * 2.2.0 and changelog 1.5.0 (T46, BACKLOG B11): a full-bleed view may reach below the recording; it is shown as given
 * and the scene gets a solid bar from BLEED_KEY_CLEAR down (16:9) or hides that share of its footage band (portrait).
 * The camera's push-in keeps an edge on the recording's edge (none on two opposite edges), parallax does not drift a
 * view off the left edge, and varied transitions no longer push full-bleed views tighter.
 */
export const TEMPLATE_VERSIONS: Readonly<Record<TemplateName, string>> = {
  'feature-drop': '2.2.0',
  improvements: '2.2.0',
  integration: '2.2.0',
  changelog: '1.5.0',
};

const BADGES: Readonly<Record<TemplateName, Readonly<Record<Locale, string>>>> = {
  'feature-drop': { en: 'NEW', 'zh-TW': '新功能' },
  improvements: { en: 'IMPROVED', 'zh-TW': '功能改進' },
  integration: { en: 'NEW INTEGRATION', 'zh-TW': '整合上線' },
  changelog: { en: 'CHANGELOG', 'zh-TW': '更新日誌' },
};

export const WATERMARK_TEXT = 'Made with ShipReel';

type Surface = 'surface' | 'brand' | 'deep' | 'accent';

const SCENE_SURFACES: Readonly<Record<TemplateName, Readonly<Record<Scene['kind'], Surface>>>> = {
  'feature-drop': {
    hook: 'brand',
    showcase: 'surface',
    claim: 'brand',
    cta: 'deep',
    chapter: 'brand',
  },
  improvements: {
    hook: 'surface',
    showcase: 'surface',
    claim: 'surface',
    cta: 'brand',
    chapter: 'surface',
  },
  integration: {
    hook: 'deep',
    showcase: 'surface',
    claim: 'accent',
    cta: 'brand',
    chapter: 'deep',
  },
  changelog: { hook: 'deep', showcase: 'deep', claim: 'deep', cta: 'deep', chapter: 'deep' },
};

export function templateName(templateId: TemplateId): TemplateName {
  if (templateId === 'kinetic-text') {
    throw new Error('The kinetic-text template is Phase 1.5 and is not implemented yet');
  }
  return templateId;
}

function colors(theme: Theme, surface: Surface): { background: string; text: string } {
  switch (surface) {
    case 'brand':
      return { background: theme.brand, text: theme.onBrand };
    case 'deep':
      return { background: theme.deep, text: theme.onDeep };
    case 'accent':
      return { background: theme.accent, text: theme.onAccent };
    case 'surface':
      return { background: theme.surface, text: theme.onSurface };
  }
}

interface Regions {
  readonly badge: Rect;
  readonly logo: Rect;
  readonly headline: Rect;
  /** Showcase: footage plus caption, centered together in `area`. */
  readonly showcase: {
    readonly area: Rect;
    readonly maxFootage: { readonly width: number; readonly height: number };
    readonly captionWidth: number;
    readonly captionHeight: number;
    readonly gap: number;
  };
  readonly ctaLogo: Rect;
  readonly ctaPill: Rect;
  readonly claimLogo: Rect;
  readonly watermark: Rect;
  readonly fonts: { readonly headline: number; readonly caption: number; readonly cta: number };
}

/** Per-ratio regions inside the safe area. A watermark reserves a band at the bottom. */
export function regions(ratio: Ratio, watermark: boolean): Regions {
  const s = safeRect(ratio);
  const band = watermark ? 80 : 0;
  const bottom = s.y + s.height - band;
  const watermarkRect = rect(s.x + s.width - 440, s.y + s.height - 64, 440, 64);
  if (ratio === '16:9') {
    const area = rect(s.x, s.y, s.width, bottom - s.y);
    return {
      badge: rect(s.x, s.y, 560, 72),
      logo: rect(s.x + s.width - 240, s.y, 240, 72),
      headline: rect(s.x + s.width * 0.06, s.y + s.height * 0.2, s.width * 0.88, s.height * 0.56),
      showcase: {
        area,
        maxFootage: { width: s.width * 0.8, height: area.height * 0.72 },
        captionWidth: s.width * 0.88,
        captionHeight: area.height * 0.2,
        gap: 28,
      },
      ctaLogo: rect(s.x + s.width / 2 - 200, s.y + s.height * 0.16, 400, 160),
      ctaPill: rect(s.x + s.width * 0.2, s.y + s.height * 0.5, s.width * 0.6, s.height * 0.2),
      claimLogo: rect(s.x + s.width / 2 - 120, bottom - 72, 240, 72),
      watermark: watermarkRect,
      fonts: { headline: 120, caption: 64, cta: 72 },
    };
  }
  if (ratio === '9:16') {
    const area = rect(s.x, s.y, s.width, bottom - s.y);
    return {
      badge: rect(s.x, s.y, 560, 72),
      logo: rect(s.x + s.width - 220, s.y, 220, 72),
      headline: rect(s.x, s.y + s.height * 0.2, s.width, s.height * 0.56),
      showcase: {
        area,
        maxFootage: { width: s.width, height: s.width },
        captionWidth: s.width,
        captionHeight: area.height * 0.3,
        gap: 40,
      },
      ctaLogo: rect(s.x + s.width / 2 - 160, s.y + s.height * 0.2, 320, 140),
      ctaPill: rect(s.x + s.width * 0.04, s.y + s.height * 0.5, s.width * 0.92, s.height * 0.16),
      claimLogo: rect(s.x + s.width / 2 - 110, bottom - 72, 220, 72),
      watermark: watermarkRect,
      fonts: { headline: 104, caption: 60, cta: 64 },
    };
  }
  const area = rect(s.x, s.y, s.width, bottom - s.y);
  return {
    badge: rect(s.x, s.y, 560, 72),
    logo: rect(s.x + s.width - 220, s.y, 220, 72),
    headline: rect(s.x, s.y + s.height * 0.2, s.width, s.height * 0.56),
    showcase: {
      area,
      maxFootage: { width: s.width, height: area.height * 0.62 },
      captionWidth: s.width,
      captionHeight: area.height * 0.28,
      gap: 32,
    },
    ctaLogo: rect(s.x + s.width / 2 - 160, s.y + s.height * 0.18, 320, 140),
    ctaPill: rect(s.x + s.width * 0.08, s.y + s.height * 0.5, s.width * 0.84, s.height * 0.16),
    claimLogo: rect(s.x + s.width / 2 - 110, bottom - 72, 220, 72),
    watermark: watermarkRect,
    fonts: { headline: 96, caption: 56, cta: 64 },
  };
}

function text(
  role: TextElement['role'],
  box: Rect,
  content: string,
  style: {
    color: string;
    background: string;
    pill?: boolean;
    max: number;
    weight?: TextElement['weight'];
    align?: TextElement['align'];
    caps?: boolean;
  },
): TextElement {
  const pill = style.pill ?? false;
  const inner = pill ? { width: box.width - 64, height: box.height - 24 } : box;
  return {
    type: 'text',
    role,
    rect: box,
    text: content,
    fontSize: fitFontSize(content, inner, {
      max: style.max,
      min: MIN_FONT_PX,
      bold: (style.weight ?? 800) >= 600,
    }),
    color: style.color,
    background: style.background,
    pill,
    align: style.align ?? 'center',
    weight: style.weight ?? 800,
    ...(style.caps === true ? { caps: true } : {}),
  };
}

/** Rect of a footage or screenshot asset inside the viewport, keeping its aspect ratio. */
export function footageRect(viewport: Rect, asset: RenderAsset): Rect {
  return fitAspect(viewport, asset.width / asset.height);
}

export interface LayoutContext {
  readonly ratio: Ratio;
  readonly template: TemplateName;
  readonly theme: Theme;
  readonly locale: Locale;
  readonly hasLogo: boolean;
  readonly watermark: boolean;
  readonly assets: CompositionProps['assets'];
  /** The kit's release month (changelog intro pill). */
  readonly release?: Storyboard['release'];
}

export function sceneElements(
  scene: Scene,
  context: LayoutContext,
): { background: string; elements: LayoutElement[] } {
  const r = regions(context.ratio, context.watermark);
  const surface = colors(context.theme, SCENE_SURFACES[context.template][scene.kind]);
  const caption = captionFor(scene, context.locale);
  const elements: LayoutElement[] = [];
  if (context.template === 'changelog' && scene.kind !== 'showcase') {
    return { background: surface.background, elements: changelogCard(scene, context, surface) };
  }
  const eyebrow = context.template === 'changelog' ? scene.eyebrow?.[context.locale] : undefined;
  switch (scene.kind) {
    case 'chapter':
    case 'hook': {
      elements.push(
        text('badge', r.badge, BADGES[context.template][context.locale], {
          color: context.theme.onAccent,
          background: context.theme.accent,
          pill: true,
          max: 36,
        }),
      );
      if (context.hasLogo) {
        elements.push({ type: 'box', role: 'logo', rect: r.logo });
      }
      if (caption !== undefined) {
        elements.push(
          text('headline', r.headline, caption, {
            color: surface.text,
            background: surface.background,
            max: r.fonts.headline,
          }),
        );
      }
      break;
    }
    case 'showcase': {
      const asset = scene.source === undefined ? undefined : context.assets[scene.source.assetId];
      const band = bleedBand(scene, context);
      if (band !== undefined && asset !== undefined) {
        const bar = reachesBelow(scene);
        return context.ratio === '16:9'
          ? bleedShowcase(band, caption, context, surface, eyebrow, bar)
          : portraitBleedShowcase(caption, context, surface, eyebrow, bar);
      }
      const block = r.showcase;
      // The caption block is as tall as its estimated lines, so footage + caption center as one group.
      let captionHeight = 0;
      if (caption !== undefined) {
        const size = fitFontSize(
          caption,
          { width: block.captionWidth, height: block.captionHeight },
          { max: r.fonts.caption, min: MIN_FONT_PX },
        );
        const lines = estimateLines(caption, block.captionWidth, size, true);
        captionHeight = Math.min(block.captionHeight, Math.ceil(lines * size * LINE_HEIGHT) + 8);
      }
      const footage = fitAspect(
        rect(0, 0, block.maxFootage.width, block.maxFootage.height),
        asset === undefined ? 16 / 9 : asset.width / asset.height,
      );
      const total = footage.height + (caption === undefined ? 0 : block.gap + captionHeight);
      const top = block.area.y + (block.area.height - total) / 2;
      if (asset !== undefined) {
        elements.push({
          type: 'box',
          role: 'footage',
          rect: rect(
            block.area.x + (block.area.width - footage.width) / 2,
            top,
            footage.width,
            footage.height,
          ),
        });
      }
      if (caption !== undefined && eyebrow !== undefined) {
        // Changelog, framed: the chapter name sits in the gap above the caption.
        elements.push(
          text(
            'eyebrow',
            rect(
              block.area.x + (block.area.width - block.captionWidth) / 2,
              top + footage.height + 12,
              block.captionWidth,
              Math.max(28, block.gap - 6),
            ),
            eyebrow.toUpperCase(),
            {
              color: eyebrowColor(context.theme, surface.background, surface.text),
              background: surface.background,
              max: 24,
              weight: 800,
              caps: true,
            },
          ),
        );
      }
      if (caption !== undefined) {
        elements.push(
          text(
            'caption',
            rect(
              block.area.x + (block.area.width - block.captionWidth) / 2,
              top + footage.height + block.gap + (eyebrow === undefined ? 0 : 12),
              block.captionWidth,
              captionHeight,
            ),
            caption,
            {
              color: surface.text,
              background: surface.background,
              max: r.fonts.caption,
              weight: 600,
            },
          ),
        );
      }
      break;
    }
    case 'claim': {
      if (caption !== undefined) {
        elements.push(
          text('headline', r.headline, caption, {
            color: surface.text,
            background: surface.background,
            max: r.fonts.headline,
          }),
        );
      }
      if (context.hasLogo) {
        elements.push({ type: 'box', role: 'logo', rect: r.claimLogo });
      }
      break;
    }
    case 'cta': {
      if (context.hasLogo) {
        elements.push({ type: 'box', role: 'logo', rect: r.ctaLogo });
      }
      if (caption !== undefined) {
        const pillColor =
          SCENE_SURFACES[context.template].cta === 'brand'
            ? context.theme.deep
            : context.theme.brand;
        const onPill =
          SCENE_SURFACES[context.template].cta === 'brand'
            ? context.theme.onDeep
            : context.theme.onBrand;
        elements.push(
          text('cta', r.ctaPill, caption, {
            color: onPill,
            background: pillColor,
            pill: true,
            max: r.fonts.cta,
          }),
        );
      }
      break;
    }
  }
  return { background: surface.background, elements };
}

/**
 * Full-bleed showcases fill the frame at 16:9 (landscape footage); a changelog's run across the width of 9:16 and 4:5
 * with the caption below (Q4 T18). Other templates' portrait showcases stay framed.
 */
function bleedBand(scene: Scene, context: LayoutContext): 'top' | 'bottom' | undefined {
  if (scene.shot?.framing !== 'bleed') {
    return undefined;
  }
  if (context.ratio === '16:9') {
    return scene.shot.captionBand;
  }
  return context.template === 'changelog' && scene.shot.captionBand === 'bottom'
    ? 'bottom'
    : undefined;
}

/** Share of the frame (16:9) or footage band (portrait) over which the solid bar fades in above BLEED_KEY_CLEAR. */
const BAR_FEATHER = 0.08;

/** A showcase whose view reaches below the recording (T46): its scene gets the solid bar from BLEED_KEY_CLEAR down. */
function reachesBelow(scene: Scene): boolean {
  return scene.zoom?.keyframes.some((frame) => belowSource(frame.box) > 0) === true;
}

/**
 * Full-bleed showcase: footage fills the frame; the caption is a lower third (white, left-aligned) on a dark
 * gradient scrim over that side of the frame (Q3 A4, like the benchmark), which also hides what the crop leaves
 * under it, such as a page's own banner. `bar` (T46): the view reaches below the recording, so the scrim is solid from
 * BLEED_KEY_CLEAR down (over the space under the recording) and fades in just above it.
 */
function bleedShowcase(
  band: 'top' | 'bottom',
  caption: string | undefined,
  context: LayoutContext,
  surface: { background: string; text: string },
  eyebrow?: string,
  bar = false,
): { background: string; elements: LayoutElement[] } {
  const { width, height } = BASE_SIZE[context.ratio];
  const s = safeRect(context.ratio);
  const reserved = context.watermark ? 80 : 0;
  const captionHeight = Math.round(height * 0.16);
  const scrimHeight = Math.round(height * 0.46);
  const elements: LayoutElement[] = [
    { type: 'box', role: 'footage', rect: rect(0, 0, width, height) },
  ];
  if (bar && band === 'bottom') {
    const barY = Math.round(height * (BLEED_KEY_CLEAR - BAR_FEATHER));
    elements.push({
      type: 'box',
      role: 'scrim',
      rect: rect(0, barY, width, height - barY),
      solidFrom: (Math.round(height * BLEED_KEY_CLEAR) - barY) / (height - barY),
    });
  } else if (caption !== undefined) {
    elements.push({
      type: 'box',
      role: 'scrim',
      rect: rect(0, band === 'top' ? 0 : height - scrimHeight, width, scrimHeight),
    });
  }
  if (caption !== undefined) {
    const lift = eyebrow === undefined ? 0 : 48;
    const y = band === 'top' ? s.y + lift : s.y + s.height - reserved - captionHeight;
    if (eyebrow !== undefined) {
      // Changelog lower third: the chapter name above the caption.
      elements.push(
        text('eyebrow', rect(s.x, y - lift, s.width * 0.72, 40), eyebrow.toUpperCase(), {
          color: eyebrowColor(context.theme, SCRIM_INK, '#ffffff'),
          background: SCRIM_INK,
          max: 28,
          weight: 800,
          align: 'left',
          caps: true,
        }),
      );
    }
    elements.push(
      text('caption', rect(s.x, y, s.width * 0.72, captionHeight), caption, {
        color: '#ffffff',
        background: SCRIM_INK,
        max: regions(context.ratio, context.watermark).fonts.caption,
        weight: 800,
        align: 'left',
      }),
    );
  }
  return { background: surface.background, elements };
}

/** Share of the crop window kept for the caption band (storyboard `bleedWindow`): the scrim hides it in portrait. */
const CAPTION_BAND_SHARE = 0.22;
/** Portrait scrim: how far it fades in over the footage above the hidden band. */
const PORTRAIT_FADE = 96;

/**
 * Portrait full-bleed showcase (Q4 T18): the storyboard's 16:9 crop window runs across the frame width; its lower
 * 22 % (where the crop keeps a page banner) and everything below sit under a scrim in the card colour (the footage
 * fades into the card) that holds the eyebrow and caption, left-aligned inside the safe area. Band and caption block
 * centre together in the safe area.
 */
function portraitBleedShowcase(
  caption: string | undefined,
  context: LayoutContext,
  surface: { background: string; text: string },
  eyebrow?: string,
  bar = false,
): { background: string; elements: LayoutElement[] } {
  const { width, height } = BASE_SIZE[context.ratio];
  const s = safeRect(context.ratio);
  const reserved = context.watermark ? 80 : 0;
  const font = regions(context.ratio, context.watermark).fonts.caption;
  const bandHeight = Math.round((width * 9) / 16);
  // T46: a view that reaches below the recording hides the band's lower 30 % (from BLEED_KEY_CLEAR) instead.
  const hidden = Math.round(bandHeight * (bar ? 1 - BLEED_KEY_CLEAR : CAPTION_BAND_SHARE));
  const fade = bar ? Math.round(bandHeight * BAR_FEATHER) : PORTRAIT_FADE;
  const pad = 28;
  const lift = eyebrow === undefined ? 0 : 48;
  const captionHeight = caption === undefined ? 0 : Math.ceil(font * LINE_HEIGHT * 2) + 8;
  const block = caption === undefined ? 0 : pad + lift + captionHeight;
  const group = bandHeight - hidden + Math.max(hidden, block);
  const bandY = Math.round(s.y + (s.height - reserved - group) / 2);
  const solidY = bandY + bandHeight - hidden;
  const elements: LayoutElement[] = [
    { type: 'box', role: 'footage', rect: rect(0, bandY, width, bandHeight), bleed: true },
  ];
  const scrimY = solidY - fade;
  elements.push({
    type: 'box',
    role: 'scrim',
    rect: rect(0, scrimY, width, height - scrimY),
    solidFrom: fade / (height - scrimY),
    color: surface.background,
  });
  if (caption !== undefined) {
    const y = solidY + pad + lift;
    if (eyebrow !== undefined) {
      elements.push(
        text('eyebrow', rect(s.x, y - lift, s.width, 40), eyebrow.toUpperCase(), {
          color: eyebrowColor(context.theme, surface.background, surface.text),
          background: surface.background,
          max: 28,
          weight: 800,
          align: 'left',
          caps: true,
        }),
      );
    }
    elements.push(
      text('caption', rect(s.x, y, s.width, captionHeight), caption, {
        color: surface.text,
        background: surface.background,
        max: font,
        weight: 800,
        align: 'left',
      }),
    );
  }
  return { background: surface.background, elements };
}

/** A still never enlarges footage more than STILL_UPSCALE_MAX (PRD F-7 v1.7): smaller sources stay smaller. */
export function capUpscale(footage: Rect, asset: RenderAsset): Rect {
  const scale = Math.min(
    1,
    (STILL_UPSCALE_MAX * asset.width) / footage.width,
    (STILL_UPSCALE_MAX * asset.height) / footage.height,
  );
  if (scale >= 1) {
    return footage;
  }
  const width = footage.width * scale;
  const height = footage.height * scale;
  return rect(
    footage.x + (footage.width - width) / 2,
    footage.y + (footage.height - height) / 2,
    width,
    height,
  );
}

export function watermarkElement(ratio: Ratio): TextElement {
  return text('watermark', regions(ratio, true).watermark, WATERMARK_TEXT, {
    color: '#ffffff',
    background: '#111827',
    pill: true,
    max: 36,
    weight: 600,
  });
}

export function layoutContext(props: CompositionProps, ratio: Ratio): LayoutContext {
  const template = templateName(props.storyboard.templateId);
  return {
    ratio,
    template,
    theme: themeFor(props.brandKit, props.storyboard.style, template),
    locale: props.spec.locale,
    hasLogo: props.brandKit.logoUrl !== undefined,
    watermark: props.spec.watermark,
    assets: props.assets,
    ...(props.storyboard.release === undefined ? {} : { release: props.storyboard.release }),
  };
}

/**
 * Changelog cards (Q3): the intro (eyebrow, title, subtitle, release pill, logo), a chapter card (numeral, title,
 * description) and the outro ("Live now", tagline, CTA pill, logo). See changelog.ts.
 */
function changelogCard(
  scene: Scene,
  context: LayoutContext,
  surface: { background: string; text: string },
): LayoutElement[] {
  const r = cardRegions(context.ratio, context.watermark);
  const locale = context.locale;
  const caption = captionFor(scene, locale);
  const subtitle = scene.subtitle?.[locale];
  const eyebrow = scene.eyebrow?.[locale];
  const accent = eyebrowColor(context.theme, surface.background, surface.text);
  const muted = mutedColor(surface.text, surface.background);
  const on = { background: surface.background, align: r.align };
  const body = { ...on, color: muted, max: r.fonts.subtitle, weight: 400 as const };
  const elements: LayoutElement[] = [];
  switch (scene.kind) {
    case 'hook': {
      if (eyebrow !== undefined) {
        elements.push(
          text('eyebrow', r.eyebrow, eyebrow.toUpperCase(), {
            ...on,
            color: accent,
            max: r.fonts.eyebrow,
            weight: 800,
            caps: true,
          }),
        );
      }
      if (caption !== undefined) {
        elements.push(
          text('headline', r.title, caption, { ...on, color: surface.text, max: r.fonts.title }),
        );
      }
      if (subtitle !== undefined) {
        elements.push(text('subtitle', r.subtitle, subtitle, body));
      }
      const pill = releaseLabel(context.release, locale);
      if (pill !== undefined) {
        elements.push(
          text('badge', r.pill, pill, {
            color: context.theme.onAccent,
            background: context.theme.accent,
            pill: true,
            max: r.fonts.pill,
            weight: 600,
            align: r.align,
          }),
        );
      }
      if (context.hasLogo) {
        elements.push({ type: 'box', role: 'logo', rect: r.logo });
      }
      break;
    }
    case 'chapter': {
      if (scene.chapter !== undefined) {
        elements.push(
          text('numeral', r.numeral, numeral(scene.chapter), {
            ...on,
            color: accent,
            max: r.fonts.numeral,
            weight: 400,
          }),
        );
      }
      if (caption !== undefined) {
        elements.push(
          text('headline', r.chapterTitle, caption, {
            ...on,
            color: surface.text,
            max: r.fonts.chapterTitle,
          }),
        );
      }
      if (subtitle !== undefined) {
        elements.push(text('subtitle', r.chapterBody, subtitle, body));
      }
      break;
    }
    default: {
      // The outro (cta), or a claim scene if a changelog storyboard has one.
      if (context.hasLogo) {
        elements.push({ type: 'box', role: 'logo', rect: r.outroLogo });
      }
      const title = scene.kind === 'cta' ? LIVE_NOW[locale] : caption;
      // No tagline (B6): the pill takes its place and title + pill re-centre where the three lines were (P0-5.1).
      const close =
        scene.kind === 'cta' && subtitle === undefined && caption !== undefined
          ? (r.outroPill.y - r.outroBody.y) / 2
          : 0;
      if (title !== undefined) {
        elements.push(
          text('headline', { ...r.outroTitle, y: r.outroTitle.y + close }, title, {
            background: surface.background,
            color: surface.text,
            max: r.fonts.title,
          }),
        );
      }
      if (subtitle !== undefined) {
        elements.push(text('subtitle', r.outroBody, subtitle, { ...body, align: 'center' }));
      }
      if (scene.kind === 'cta' && caption !== undefined) {
        elements.push(
          text('cta', { ...r.outroPill, y: r.outroPill.y - close }, caption, {
            color: context.theme.onAccent,
            background: context.theme.accent,
            pill: true,
            max: r.fonts.pill + 8,
            weight: 800,
          }),
        );
      }
    }
  }
  return elements;
}

/** The layout export: every element of every scene for the spec's ratio (EVALS §3 item 4). */
export function layoutFor(props: CompositionProps): CompositionLayout {
  const ratio = props.spec.ratio ?? '16:9';
  const context = layoutContext(props, ratio);
  const scenes = sceneTimings(props.storyboard).map(({ scene, from, durationInFrames }) => {
    const { background, elements } = sceneElements(scene, context);
    return {
      sceneId: scene.id,
      kind: scene.kind,
      from,
      durationInFrames,
      background,
      elements: props.spec.watermark ? [...elements, watermarkElement(ratio)] : elements,
    };
  });
  return { ratio, ...BASE_SIZE[ratio], safe: safeRect(ratio), scenes };
}

/** The footage a still shows: the whole source frame at `sourceMs`, with the key region spotlit. */
export interface StillFootage {
  readonly scene: Scene;
  readonly sourceMs: number;
  readonly spotlight?: Box;
}

/** One still (carousel page or image card) laid out like a single scene. */
export interface StillLayout extends CompositionLayout {
  readonly footage?: StillFootage;
}

/** Applies the still upscale cap to the footage element of a still. */
function capFootage(
  elements: LayoutElement[],
  scene: Scene,
  context: LayoutContext,
): LayoutElement[] {
  const asset = scene.source === undefined ? undefined : context.assets[scene.source.assetId];
  return asset === undefined
    ? elements
    : elements.map((element) =>
        element.type === 'box' && element.role === 'footage'
          ? { ...element, rect: capUpscale(element.rect, asset) }
          : element,
      );
}

function still(
  ratio: Ratio,
  id: string,
  kind: Scene['kind'],
  background: string,
  elements: LayoutElement[],
  watermark: boolean,
): CompositionLayout {
  return {
    ratio,
    ...BASE_SIZE[ratio],
    safe: safeRect(ratio),
    scenes: [
      {
        sceneId: id,
        kind,
        from: 0,
        durationInFrames: 1,
        background,
        elements: watermark ? [...elements, watermarkElement(ratio)] : elements,
      },
    ],
  };
}

/** A carousel page: the 4:5 layout of the page's scene (PRD F-7). */
export function carouselPageLayout(
  props: CompositionProps,
  page: {
    readonly scene: Scene;
    readonly kind: string;
    readonly sourceMs?: number;
    readonly spotlight?: Box;
  },
): StillLayout {
  const context = layoutContext(props, '4:5');
  const { background, elements } = sceneElements(page.scene, context);
  const base = still(
    '4:5',
    `${page.kind}:${page.scene.id}`,
    page.scene.kind,
    background,
    capFootage(elements, page.scene, context),
    props.spec.watermark,
  );
  return page.scene.source === undefined || page.sourceMs === undefined
    ? base
    : {
        ...base,
        footage: {
          scene: page.scene,
          sourceMs: page.sourceMs,
          ...(page.spotlight === undefined ? {} : { spotlight: page.spotlight }),
        },
      };
}

/** Image card (PRD F-7): claim + proof frame + brand, 16:9 or 4:5. */
export function imageCardLayout(props: CompositionProps, proof: StillFootage): StillLayout {
  const ratio = props.spec.ratio === '4:5' ? '4:5' : '16:9';
  const context = layoutContext(props, ratio);
  const s = safeRect(ratio);
  const band = props.spec.watermark ? 80 : 0;
  const claimScene =
    props.storyboard.scenes.find((scene) => scene.kind === 'claim') ?? props.storyboard.scenes[0];
  const claim = claimScene === undefined ? undefined : captionFor(claimScene, context.locale);
  const asset =
    proof.scene.source === undefined ? undefined : context.assets[proof.scene.source.assetId];
  const background = context.theme.brand;
  const onBackground = context.theme.onBrand;
  const elements: LayoutElement[] = [
    text('badge', rect(s.x, s.y, 560, 72), BADGES[context.template][context.locale], {
      color: context.theme.onDeep,
      background: context.theme.deep,
      pill: true,
      max: 36,
    }),
  ];
  let viewport: Rect;
  let claimBox: Rect;
  let logoBox: Rect;
  if (ratio === '16:9') {
    viewport = rect(s.x, s.y + 100, s.width * 0.58, s.height - 100 - band);
    claimBox = rect(s.x + s.width * 0.62, s.y + 120, s.width * 0.38, s.height * 0.6);
    logoBox = rect(s.x + s.width - 240, s.y + s.height - band - 72, 240, 72);
  } else {
    viewport = rect(s.x, s.y + 100, s.width, s.height * 0.5);
    claimBox = rect(s.x, viewport.y + viewport.height + 32, s.width, s.height * 0.26);
    logoBox = rect(s.x + s.width / 2 - 110, s.y + s.height - band - 72, 220, 72);
  }
  if (asset !== undefined) {
    elements.push({
      type: 'box',
      role: 'footage',
      rect: capUpscale(footageRect(viewport, asset), asset),
    });
  }
  if (claim !== undefined) {
    elements.push(
      text('headline', claimBox, claim, {
        color: onBackground,
        background,
        max: ratio === '16:9' ? 88 : 80,
        align: ratio === '16:9' ? 'left' : 'center',
      }),
    );
  }
  if (context.hasLogo) {
    elements.push({ type: 'box', role: 'logo', rect: logoBox });
  }
  return {
    ...still(ratio, 'image-card', 'claim', background, elements, props.spec.watermark),
    footage: proof,
  };
}

export interface LayoutIssue {
  readonly check: 'A04' | 'A05' | 'A06';
  readonly sceneId: string;
  readonly message: string;
}

/** EVALS A04 (text inside the safe area), A05 (no overlapping text, minimum size), A06 (contrast ≥ 4.5). */
export function checkLayout(layout: CompositionLayout): LayoutIssue[] {
  const issues: LayoutIssue[] = [];
  for (const scene of layout.scenes) {
    const texts = scene.elements.filter(
      (element): element is TextElement => element.type === 'text',
    );
    for (const element of texts) {
      if (!contains(layout.safe, element.rect)) {
        issues.push({
          check: 'A04',
          sceneId: scene.sceneId,
          message: `${element.role} leaves the safe area`,
        });
      }
      if (element.fontSize < MIN_FONT_PX) {
        issues.push({
          check: 'A05',
          sceneId: scene.sceneId,
          message: `${element.role} font ${String(element.fontSize)} px < ${String(MIN_FONT_PX)}`,
        });
      }
      const ratio = contrastRatio(element.color, element.background);
      if (ratio < MIN_CONTRAST) {
        issues.push({
          check: 'A06',
          sceneId: scene.sceneId,
          message: `${element.role} contrast ${ratio.toFixed(2)} < ${String(MIN_CONTRAST)}`,
        });
      }
    }
    for (let i = 0; i < texts.length; i += 1) {
      for (let j = i + 1; j < texts.length; j += 1) {
        const a = texts[i];
        const b = texts[j];
        if (a !== undefined && b !== undefined && overlaps(a.rect, b.rect)) {
          issues.push({
            check: 'A05',
            sceneId: scene.sceneId,
            message: `${a.role} overlaps ${b.role}`,
          });
        }
      }
    }
  }
  return issues;
}
