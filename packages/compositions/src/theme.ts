import type { BrandKit, StyleParams, TemplateId } from '@shipreel/schema';

// Colors and fonts for a render, from the brand kit and (optionally) reference StyleParams (PRD F-1, F-15).
// Every text color is chosen for WCAG contrast ≥ 4.5 against its background (EVALS A06).

export const MIN_CONTRAST = 4.5;

/** Fonts bundled with the compositions (no network at render time). */
export const FONT_FAMILIES = {
  sans: 'Inter',
  serif: 'Noto Serif',
  mono: 'JetBrains Mono',
  cjk: 'Noto Sans TC',
} as const;

function channels(hex: string): [number, number, number] {
  const value = hex.replace('#', '');
  const full = value.length === 3 ? Array.from(value, (c) => c + c).join('') : value;
  return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16)) as [number, number, number];
}

function toHex([r, g, b]: [number, number, number]): string {
  return `#${[r, g, b]
    .map((v) =>
      Math.round(Math.min(255, Math.max(0, v)))
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`;
}

export function luminance(hex: string): number {
  const [r, g, b] = channels(hex).map((value) => {
    const c = value / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** Mixes `hex` toward `toward` by `amount` (0–1). */
export function mix(hex: string, toward: string, amount: number): string {
  const a = channels(hex);
  const b = channels(toward);
  return toHex(
    [0, 1, 2].map((i) => (a[i] ?? 0) + ((b[i] ?? 0) - (a[i] ?? 0)) * amount) as [
      number,
      number,
      number,
    ],
  );
}

const INK = '#111827';
const PAPER = '#ffffff';

/** White or ink, whichever reads better on `background`. */
export function readableOn(background: string): string {
  return contrastRatio(background, PAPER) >= contrastRatio(background, INK) ? PAPER : INK;
}

/** Darkens (or lightens) a background until white/ink text on it reaches the minimum contrast. */
export function legibleBackground(background: string): string {
  let current = background;
  for (
    let step = 0;
    step < 10 && contrastRatio(current, readableOn(current)) < MIN_CONTRAST;
    step += 1
  ) {
    current = mix(current, readableOn(current) === PAPER ? '#000000' : '#ffffff', 0.15);
  }
  return current;
}

export interface Theme {
  readonly dark: boolean;
  /** Page background for footage scenes. */
  readonly surface: string;
  readonly onSurface: string;
  readonly mutedOnSurface: string;
  /** Brand color as a legible background (hook, claim, CTA cards). */
  readonly brand: string;
  readonly onBrand: string;
  readonly accent: string;
  readonly onAccent: string;
  readonly deep: string;
  readonly onDeep: string;
  /** Corner radius in base pixels. */
  readonly radius: number;
  /** Multiplier for paddings (density). */
  readonly spacing: number;
  readonly fontFamily: string;
}

function fontFor(brandKit: BrandKit, style: StyleParams | undefined): string {
  const family = brandKit.font.family;
  const bundled = Object.values(FONT_FAMILIES).find(
    (name) => name.toLowerCase() === family.toLowerCase(),
  );
  const primary =
    bundled ??
    (style?.fontClass === 'serif'
      ? FONT_FAMILIES.serif
      : style?.fontClass === 'mono'
        ? FONT_FAMILIES.mono
        : FONT_FAMILIES.sans);
  return `"${primary}", "${FONT_FAMILIES.cjk}", sans-serif`;
}

export function themeFor(
  brandKit: BrandKit,
  style: StyleParams | undefined,
  template: TemplateId,
): Theme {
  const dark = style?.theme === 'dark';
  const surface = dark ? '#0b1020' : template === 'improvements' ? '#f8fafc' : PAPER;
  const brand = legibleBackground(brandKit.colors[0] ?? '#4f46e5');
  const accentRaw = brandKit.colors[1] ?? mix(brandKit.colors[0] ?? '#4f46e5', '#ffffff', 0.35);
  const accent = legibleBackground(accentRaw);
  const deep = legibleBackground(mix(brand, '#000000', 0.55));
  const onSurface = readableOn(surface);
  return {
    dark,
    surface,
    onSurface,
    mutedOnSurface:
      contrastRatio(surface, mix(onSurface, surface, 0.3)) >= MIN_CONTRAST
        ? mix(onSurface, surface, 0.3)
        : onSurface,
    brand,
    onBrand: readableOn(brand),
    accent,
    onAccent: readableOn(accent),
    deep,
    onDeep: readableOn(deep),
    radius: style?.radius === 'none' ? 0 : style?.radius === 'large' ? 36 : 18,
    spacing: style?.density === 'compact' ? 0.85 : style?.density === 'airy' ? 1.2 : 1,
    fontFamily: fontFor(brandKit, style),
  };
}

/** A logo with less contrast than this against its scene gets a plate (Q3, closes I2). */
export const LOGO_MIN_CONTRAST = 3;

const chroma = (hex: string): number => Math.max(...channels(hex)) - Math.min(...channels(hex));

/** The brand's light colour: its lightest colour when light enough, else a pale tint of its first vivid one. */
export function brandLight(brandKit: BrandKit): string {
  const lightest = [...brandKit.colors].sort((a, b) => luminance(b) - luminance(a))[0];
  if (lightest !== undefined && luminance(lightest) >= 0.7) {
    return lightest;
  }
  const vivid = brandKit.colors.find((hex) => chroma(hex) >= 96) ?? brandKit.colors[0] ?? '#4f46e5';
  return mix(vivid, '#ffffff', 0.88);
}

/**
 * The plate drawn behind the logo on a scene `background`, or undefined when the logo reads on its own: always for a
 * logo that kept its opaque background, otherwise when its tone has less than LOGO_MIN_CONTRAST against the scene.
 * Dark logos sit on the brand's light colour, light ones on the deep brand colour. Kits from before Q3 carry no
 * logo style and keep their look.
 */
export function logoPlate(
  brandKit: BrandKit,
  background: string,
  theme: Theme,
): string | undefined {
  const style = brandKit.logoStyle;
  if (style === undefined) {
    return undefined;
  }
  const plate = style.tone === 'dark' ? brandLight(brandKit) : theme.deep;
  if (style.plate) {
    return plate;
  }
  const tone = style.tone === 'dark' ? INK : '#f3f4f6';
  return contrastRatio(tone, background) < LOGO_MIN_CONTRAST ? plate : undefined;
}
