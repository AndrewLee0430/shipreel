import type { Page } from 'playwright';

import type { ColorSample, ReferenceSamples, Rgb } from './style.js';

// In-page sampling of computed styles. These functions run inside the captured page (Playwright
// serializes them), so they only use DOM APIs and return plain data.

export interface BrandSamples {
  readonly colors: readonly ColorSample[];
  readonly bodyFont: string;
  readonly headingFont: string;
  readonly stylesheetUrls: readonly string[];
  readonly navLinks: readonly string[];
}

export async function sampleBrand(page: Page): Promise<BrandSamples> {
  return page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const toRgb = (value: string): [number, number, number] | null => {
      if (ctx === null || value === '' || value === 'transparent') {
        return null;
      }
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = '#000000';
      ctx.fillStyle = value;
      ctx.fillRect(0, 0, 1, 1);
      const [r = 0, g = 0, b = 0, a = 0] = ctx.getImageData(0, 0, 1, 1).data;
      return a < 128 ? null : [r, g, b];
    };
    const colors: { rgb: [number, number, number]; weight: number }[] = [];
    const elements = Array.from(document.querySelectorAll('body *')).slice(0, 4000);
    for (const element of elements) {
      const rect = element.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) {
        continue;
      }
      const style = getComputedStyle(element);
      if (
        style.visibility === 'hidden' ||
        style.display === 'none' ||
        Number(style.opacity) === 0
      ) {
        continue;
      }
      const emphasis = element.closest('a, button, [role="button"], header, nav') === null ? 1 : 3;
      const background = toRgb(style.backgroundColor);
      if (background !== null) {
        colors.push({
          rgb: background,
          weight: Math.min(rect.width * rect.height, 200_000) * emphasis,
        });
      }
      let textLength = 0;
      for (const node of Array.from(element.childNodes)) {
        if (node.nodeType === Node.TEXT_NODE) {
          textLength += (node.textContent ?? '').trim().length;
        }
      }
      const text = textLength > 0 ? toRgb(style.color) : null;
      if (text !== null) {
        colors.push({ rgb: text, weight: textLength * parseFloat(style.fontSize) * 20 * emphasis });
      }
    }
    const heading = document.querySelector('h1, h2');
    const origin = location.origin;
    const skip = /\.(pdf|zip|png|jpe?g|gif|svg|mp4|webm|mov|dmg|exe)$/i;
    const links: string[] = [];
    for (const anchor of Array.from(
      document.querySelectorAll<HTMLAnchorElement>('header a[href], nav a[href]'),
    )) {
      let url: URL;
      try {
        url = new URL(anchor.href, location.href);
      } catch {
        continue;
      }
      url.hash = '';
      const href = url.toString();
      if (
        url.origin === origin &&
        (url.protocol === 'http:' || url.protocol === 'https:') &&
        !skip.test(url.pathname) &&
        href !== location.href.replace(/#.*$/, '') &&
        !links.includes(href)
      ) {
        links.push(href);
      }
    }
    return {
      colors,
      bodyFont: getComputedStyle(document.body).fontFamily,
      headingFont: heading === null ? '' : getComputedStyle(heading).fontFamily,
      stylesheetUrls: Array.from(
        document.querySelectorAll<HTMLLinkElement>('link[rel~="stylesheet"][href]'),
      ).map((link) => link.href),
      navLinks: links,
    };
  });
}

export async function sampleReference(page: Page): Promise<ReferenceSamples> {
  const raw = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const toRgb = (value: string): [number, number, number] | null => {
      if (ctx === null || value === '' || value === 'transparent') {
        return null;
      }
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = '#000000';
      ctx.fillStyle = value;
      ctx.fillRect(0, 0, 1, 1);
      const [r = 0, g = 0, b = 0, a = 0] = ctx.getImageData(0, 0, 1, 1).data;
      return a < 128 ? null : [r, g, b];
    };
    const visible = (element: Element): boolean => {
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return (
        rect.width > 1 &&
        rect.height > 1 &&
        style.display !== 'none' &&
        style.visibility !== 'hidden'
      );
    };
    const background =
      toRgb(getComputedStyle(document.body).backgroundColor) ??
      toRgb(getComputedStyle(document.documentElement).backgroundColor);
    const text = toRgb(getComputedStyle(document.body).color);
    const accents: { rgb: [number, number, number]; weight: number }[] = [];
    for (const element of Array.from(
      document.querySelectorAll(
        'a, button, [role="button"], [class*="btn" i], [class*="button" i]',
      ),
    ).slice(0, 500)) {
      if (!visible(element)) {
        continue;
      }
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      const bg = toRgb(style.backgroundColor);
      if (bg !== null) {
        accents.push({ rgb: bg, weight: rect.width * rect.height });
      }
      const fg = toRgb(style.color);
      if (fg !== null) {
        accents.push({ rgb: fg, weight: element.textContent.trim().length * 10 });
      }
    }
    const radii: number[] = [];
    for (const element of Array.from(
      document.querySelectorAll(
        'button, input, select, textarea, [class*="btn" i], [class*="button" i], [class*="card" i]',
      ),
    ).slice(0, 300)) {
      if (visible(element)) {
        radii.push(parseFloat(getComputedStyle(element).borderTopLeftRadius) || 0);
      }
    }
    const spacings: number[] = [];
    for (const element of Array.from(
      document.querySelectorAll('section, article, header, footer, [class*="card" i]'),
    ).slice(0, 500)) {
      if (!visible(element)) {
        continue;
      }
      const style = getComputedStyle(element);
      spacings.push(
        (parseFloat(style.paddingTop) || 0) +
          (parseFloat(style.paddingBottom) || 0) +
          (parseFloat(style.marginTop) || 0) +
          (parseFloat(style.marginBottom) || 0),
      );
    }
    const heading = document.querySelector('h1, h2');
    return {
      background,
      text,
      accents,
      headingFont: heading === null ? '' : getComputedStyle(heading).fontFamily,
      bodyFont: getComputedStyle(document.body).fontFamily,
      radii,
      spacings,
    };
  });
  const white: Rgb = [255, 255, 255];
  const black: Rgb = [17, 17, 17];
  return {
    ...raw,
    background: raw.background ?? white,
    text: raw.text ?? black,
  };
}

/** Selectors tried in order for the site logo. */
export const LOGO_SELECTORS: readonly string[] = [
  'header a[href="/"] img',
  'header a[href="/"] svg',
  '[class*="logo" i] img',
  '[class*="logo" i] svg',
  'img[alt*="logo" i]',
  'img[src*="logo" i]',
  'header img',
  'header svg',
];
