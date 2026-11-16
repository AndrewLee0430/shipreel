import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { extractPalette, NEUTRAL_BRAND_COLOR } from '@shipreel/media';
import type {
  BlockedCapture,
  BrandKitCandidate,
  CapturedPage,
  CaptureBlockReason,
  ReferenceCapture,
  UrlCapture,
} from '@shipreel/schema';
import { ReferenceCaptureSchema, UrlCaptureSchema } from '@shipreel/schema';
import { errors } from 'playwright';
import type { Browser, BrowserContext, Locator, Page } from 'playwright';

import { detectBlocked } from './blocked.js';
import {
  fullPageScreenshot,
  launchBrowser,
  loadPage,
  openGuardedContext,
  pageCopy,
  pageText,
} from './browser.js';
import { checkRobots } from './robots.js';
import { LOGO_SELECTORS, sampleBrand, sampleReference } from './sampler.js';
import type { NetworkPolicy, Resolver } from './ssrf.js';
import { createUrlGuard, STRICT_POLICY, systemResolver } from './ssrf.js';
import {
  chooseBrandFont,
  deriveStyleParams,
  googleFamiliesFromUrls,
  pickBrandColors,
} from './style.js';

// ARCHITECTURE §5 `ingest.url` (≤ 5 pages: desktop 1440×900, mobile 390×844, full page; logo, 1–3
// colors, font; page text) and `ingest.reference` (1 page → StyleParams + page text). Blocked pages
// never produce screenshots (PRD F-2, EVALS A16).

export const MAX_PAGES = 5;

/** One logo operation (finding the element, the element shot, reading the declared icons, one icon) waits at most
 * this long (B7: a logo that never settled held the shot for Playwright's 30 s default, then failed the capture). */
export const LOGO_STEP_TIMEOUT_MS = 5_000;
/** The whole logo step, element and icons together (B7; ARCH §13 wants a URL capture under 30 s). */
export const LOGO_BUDGET_MS = 12_000;

/** Where the brand logo came from (B7): the page's logo element, an icon the site declares, or nowhere, and why. */
export interface LogoOutcome {
  readonly source: 'element' | 'icon' | 'none';
  /** The selector of the logo element, or the URL of the icon that was drawn. */
  readonly from?: string;
  /** Why the logo element (and each icon tried) could not be used, when one could not. */
  readonly reason?: string;
}

/** `captureProductUrl`'s result: a `UrlCapture`, plus on success where the logo came from (not part of BrandKit). */
export type ProductCapture =
  | Exclude<UrlCapture, { status: 'ok' }>
  | (Extract<UrlCapture, { status: 'ok' }> & { readonly logo: LogoOutcome });

export interface CaptureOptions {
  /** Where screenshots and the logo are written. */
  readonly outDir: string;
  /** Identifiable user agent with a contact URL (CAPTURE_USER_AGENT). */
  readonly userAgent: string;
  /** Tests pass `{ allowLoopback: true }` for local fixture sites. Production uses the default. */
  readonly policy?: NetworkPolicy;
  readonly resolver?: Resolver;
  readonly maxPages?: number;
  /** Reuse a browser (tests); otherwise one is launched and closed. */
  readonly browser?: Browser;
  /** The logo step's limits (default `LOGO_STEP_TIMEOUT_MS`, `LOGO_BUDGET_MS`); tests shorten them. */
  readonly logoTimeouts?: { readonly stepMs: number; readonly budgetMs: number };
}

function blocked(
  url: string,
  reason: CaptureBlockReason,
  extra: { httpStatus?: number | undefined; title?: string; detail?: string } = {},
): BlockedCapture {
  return {
    status: 'blocked',
    url,
    reason,
    ...(extra.httpStatus === undefined ? {} : { httpStatus: extra.httpStatus }),
    ...(extra.title === undefined || extra.title === '' ? {} : { title: extra.title }),
    ...(extra.detail === undefined ? {} : { detail: extra.detail }),
  };
}

interface Setup {
  readonly guard: ReturnType<typeof createUrlGuard>;
  readonly browser: Browser;
  readonly ownsBrowser: boolean;
}

async function preflight(url: string, options: CaptureOptions): Promise<BlockedCapture | Setup> {
  const guard = createUrlGuard(options.policy ?? STRICT_POLICY, options.resolver ?? systemResolver);
  const check = await guard(url);
  if (!check.ok) {
    return blocked(url, 'unsafe_url', { detail: check.reason });
  }
  const robots = await checkRobots(url, { userAgent: options.userAgent, guard });
  if (!robots.allowed) {
    return blocked(url, 'robots', { detail: robots.detail });
  }
  const browser = options.browser ?? (await launchBrowser());
  return { guard, browser, ownsBrowser: options.browser === undefined };
}

/** Loads a page and returns it, or the reason it is blocked. The caller closes the context. */
async function openPage(
  context: BrowserContext,
  refused: readonly string[],
  url: string,
): Promise<{ page: Page; title: string } | BlockedCapture> {
  const page = await context.newPage();
  const load = await loadPage(page, url, refused);
  if (!load.ok) {
    return blocked(url, load.refusedByGuard ? 'unsafe_url' : 'navigation_error', {
      detail: load.error,
    });
  }
  const finding = detectBlocked({
    httpStatus: load.httpStatus,
    title: load.title,
    html: load.html,
  });
  if (finding !== undefined) {
    return blocked(url, finding.reason, {
      httpStatus: load.httpStatus,
      title: load.title,
      detail: finding.detail,
    });
  }
  return { page, title: load.title };
}

const CLEAR_ATTRIBUTE = 'data-shipreel-clear';

/**
 * Screenshots one element with only its own pixels: the backgrounds its ancestors paint (a header's white or
 * gradient, Q3 A3) are cleared for the shot, and `omitBackground` drops the page's default white.
 */
async function screenshotAlone(locator: Locator, path: string, timeout: number): Promise<void> {
  await locator.evaluate(
    (element, attribute) => {
      const style = document.createElement('style');
      style.id = attribute;
      style.textContent = `[${attribute}] { background: transparent !important; box-shadow: none !important; }`;
      document.head.append(style);
      for (let node = element.parentElement; node !== null; node = node.parentElement) {
        node.setAttribute(attribute, '');
      }
    },
    CLEAR_ATTRIBUTE,
    { timeout },
  );
  try {
    await locator.screenshot({ path, omitBackground: true, animations: 'disabled', timeout });
  } finally {
    // Best effort: an element that went away leaves only a stale style the next shot does not need.
    await locator
      .evaluate(
        (element, attribute) => {
          document.getElementById(attribute)?.remove();
          for (let node = element.parentElement; node !== null; node = node.parentElement) {
            node.removeAttribute(attribute);
          }
        },
        CLEAR_ATTRIBUTE,
        { timeout: CLEANUP_TIMEOUT_MS },
      )
      .catch(() => undefined);
  }
}

/** Undoing a logo shot's page changes waits at most this long. */
const CLEANUP_TIMEOUT_MS = 1_000;

class LogoTimeout extends Error {}

/** `work`, or a `LogoTimeout` after `ms`; a late result or rejection (the page closing) is dropped. */
async function within<T>(ms: number, work: Promise<T>): Promise<T> {
  void work.catch(() => undefined);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () => {
            reject(new LogoTimeout(`Timed out after ${String(ms)} ms`));
          },
          Math.max(0, ms),
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

const isTimeout = (error: unknown): boolean =>
  error instanceof LogoTimeout || error instanceof errors.TimeoutError;

const seconds = (ms: number): string => `${String(Math.round(ms / 100) / 10)} s`;

const firstLine = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error)).split('\n')[0] ?? '';

/**
 * Icons the page declares (link rel icon / apple-touch-icon, web manifest), best first: SVG, then the largest. Read
 * inside the page, so every request goes through the guarded context.
 */
async function declaredIcons(page: Page): Promise<string[]> {
  return page.evaluate(async () => {
    interface Icon {
      readonly url: string;
      readonly svg: boolean;
      readonly size: number;
    }
    const sizeOf = (sizes: string | null | undefined): number => {
      if (sizes === null || sizes === undefined || sizes === '') return 0;
      if (sizes.trim().toLowerCase() === 'any') return 1024;
      return Math.max(0, ...sizes.split(/\s+/).map((size) => Number(size.split(/x/i)[0]) || 0));
    };
    const icons: Icon[] = [];
    const links = document.querySelectorAll<HTMLLinkElement>(
      'link[rel~="icon" i], link[rel="apple-touch-icon" i]',
    );
    for (const link of Array.from(links)) {
      if (link.href === '') continue;
      icons.push({
        url: link.href,
        svg: link.type.includes('svg') || /\.svg(\?|$)/i.test(link.href),
        size: sizeOf(link.getAttribute('sizes')),
      });
    }
    const manifest = document.querySelector<HTMLLinkElement>('link[rel="manifest" i]');
    if (manifest !== null && manifest.href !== '') {
      try {
        const response = await fetch(manifest.href);
        const body = (await response.json()) as {
          icons?: { src?: string; sizes?: string; type?: string }[];
        };
        for (const icon of body.icons ?? []) {
          if (icon.src === undefined) continue;
          const url = new URL(icon.src, manifest.href).href;
          icons.push({
            url,
            svg: (icon.type ?? '').includes('svg') || /\.svg(\?|$)/i.test(url),
            size: sizeOf(icon.sizes),
          });
        }
      } catch {
        // A broken manifest only means fewer candidates.
      }
    }
    icons.sort((a, b) => Number(b.svg) - Number(a.svg) || b.size - a.size);
    return [...new Set(icons.map((icon) => icon.url))];
  });
}

/**
 * Draws a declared icon in the page at 128 px and screenshots it. Returns undefined when it worked, else why not
 * (missing or tiny, never loaded within `timeout`, or the shot failed).
 */
async function captureIcon(
  page: Page,
  url: string,
  path: string,
  timeout: number,
): Promise<string | undefined> {
  const id = 'shipreel-icon';
  const drawing = page.evaluate(
    async ({ src, id: elementId }) => {
      // The icon is drawn over the page; everything else is hidden so its see-through pixels stay see-through.
      const hide = document.createElement('style');
      hide.id = `${elementId}-hide`;
      hide.textContent = `body > *:not(#${elementId}) { visibility: hidden !important; }`;
      document.head.append(hide);
      const img = document.createElement('img');
      img.id = elementId;
      img.style.cssText =
        'position:fixed;left:0;top:0;height:128px;width:auto;z-index:2147483647;background:transparent';
      document.body.append(img);
      img.src = src;
      try {
        await img.decode();
      } catch {
        return false;
      }
      return img.naturalWidth >= 32 || img.src.toLowerCase().includes('.svg');
    },
    { src: url, id },
  );
  const locator = page.locator(`#${id}`);
  try {
    let loaded: boolean;
    try {
      loaded = await within(timeout, drawing);
    } catch (error) {
      return isTimeout(error)
        ? `The declared icon ${url} did not load within ${seconds(timeout)}.`
        : `The declared icon ${url} could not be drawn: ${firstLine(error)}.`;
    }
    if (!loaded) {
      return `The declared icon ${url} is missing or smaller than 32 px.`;
    }
    try {
      await screenshotAlone(locator, path, timeout);
    } catch (error) {
      return isTimeout(error)
        ? `The declared icon ${url} could not be shot within ${seconds(timeout)}.`
        : `The declared icon ${url} could not be shot: ${firstLine(error)}.`;
    }
    return undefined;
  } finally {
    await locator
      .evaluate(
        (element) => {
          document.getElementById(`${element.id}-hide`)?.remove();
          element.remove();
        },
        undefined,
        { timeout: CLEANUP_TIMEOUT_MS },
      )
      .catch(() => undefined);
  }
}

/** The first logo element the selectors find at a plausible size, or undefined. */
async function findLogoElement(
  page: Page,
  timeout: number,
): Promise<{ readonly selector: string; readonly locator: Locator } | undefined> {
  for (const selector of LOGO_SELECTORS) {
    const locator = page.locator(selector).first();
    if ((await locator.count()) === 0 || !(await locator.isVisible())) {
      continue;
    }
    const box = await locator.boundingBox({ timeout });
    if (box === null || box.width < 16 || box.width > 600 || box.height < 8 || box.height > 300) {
      continue;
    }
    return { selector, locator };
  }
  return undefined;
}

/**
 * Shoots the logo element. Returns undefined when it worked, else why not. An image logo must have loaded (one still
 * loading would be shot as an empty box). The page clock is paused first, so motion the page drives with
 * `requestAnimationFrame` or timers it schedules from then on stops (Playwright's `animations: 'disabled'` already
 * stops CSS animations and transitions); a logo that still moves is not stable within `timeout`.
 */
async function shootLogoElement(
  page: Page,
  element: { readonly selector: string; readonly locator: Locator },
  path: string,
  limit: () => number,
): Promise<string | undefined> {
  const { selector, locator } = element;
  let timeout = limit();
  try {
    const loaded = await within(
      timeout,
      locator.evaluate(
        (node) =>
          node instanceof HTMLImageElement
            ? node.decode().then(
                () => true,
                () => false,
              )
            : true,
        undefined,
        { timeout },
      ),
    );
    if (!loaded) {
      return `The logo image (${selector}) did not load.`;
    }
  } catch (error) {
    return isTimeout(error)
      ? `The logo image (${selector}) did not load within ${seconds(timeout)}.`
      : `The logo element (${selector}) could not be read: ${firstLine(error)}.`;
  }
  timeout = limit();
  await within(
    timeout,
    (async () => {
      await page.clock.install();
      await page.clock.pauseAt(Date.now() + 1_000);
    })(),
  ).catch(() => undefined);
  timeout = limit();
  try {
    await screenshotAlone(locator, path, timeout);
    return undefined;
  } catch (error) {
    return isTimeout(error)
      ? `The logo element (${selector}) did not settle within ${seconds(timeout)}.`
      : `The logo element (${selector}) could not be shot: ${firstLine(error)}.`;
  }
}

/**
 * The brand logo (ARCH §8): the page's logo element, else the icons the site declares (SVG first), else none. Each
 * operation waits at most `stepMs` and the whole step `budgetMs`; a logo never fails the capture (B7), the outcome
 * says where the logo came from and why the element (or each icon) was not used.
 */
async function captureLogo(
  page: Page,
  path: string,
  limits: { readonly stepMs: number; readonly budgetMs: number },
): Promise<{ readonly logoUrl?: string; readonly logo: LogoOutcome }> {
  const end = Date.now() + limits.budgetMs;
  const limit = (): number => Math.max(0, Math.min(limits.stepMs, end - Date.now()));
  const saved = pathToFileURL(path).toString();
  const notes: string[] = [];
  const because = (): { reason?: string } =>
    notes.length === 0 ? {} : { reason: notes.join(' ') };

  let element: Awaited<ReturnType<typeof findLogoElement>>;
  try {
    const timeout = limit();
    element = await within(timeout, findLogoElement(page, timeout));
  } catch (error) {
    notes.push(
      isTimeout(error)
        ? `Looking for the logo element took over ${seconds(limits.stepMs)}.`
        : `Looking for the logo element failed: ${firstLine(error)}.`,
    );
  }
  if (element === undefined) {
    if (notes.length === 0) {
      notes.push('The page has no logo element.');
    }
  } else {
    const failed = await shootLogoElement(page, element, path, limit);
    if (failed === undefined) {
      return { logoUrl: saved, logo: { source: 'element', from: element.selector } };
    }
    notes.push(failed);
  }

  let icons: string[] = [];
  try {
    icons = await within(limit(), declaredIcons(page));
    if (icons.length === 0) {
      notes.push('The site declares no icon.');
    }
  } catch (error) {
    notes.push(
      isTimeout(error)
        ? 'The declared icons could not be read in time.'
        : `The declared icons could not be read: ${firstLine(error)}.`,
    );
  }
  for (const url of icons) {
    if (limit() === 0) {
      notes.push(`The logo step ran out of time (${seconds(limits.budgetMs)}).`);
      break;
    }
    const failed = await captureIcon(page, url, path, limit());
    if (failed === undefined) {
      return { logoUrl: saved, logo: { source: 'icon', from: url, ...because() } };
    }
    notes.push(failed);
  }
  return { logo: { source: 'none', ...because() } };
}

/** Captures one page in desktop and mobile contexts. Returns the page or why it was blocked. */
async function capturePage(
  setup: Setup,
  options: CaptureOptions,
  url: string,
  dir: string,
): Promise<{ page: CapturedPage; desktop: Page; close: () => Promise<void> } | BlockedCapture> {
  const robots = await checkRobots(url, { userAgent: options.userAgent, guard: setup.guard });
  if (!robots.allowed) {
    return blocked(url, 'robots', { detail: robots.detail });
  }
  const desktopCtx = await openGuardedContext(setup.browser, {
    userAgent: options.userAgent,
    guard: setup.guard,
  });
  const opened = await openPage(desktopCtx.context, desktopCtx.refused, url);
  if ('status' in opened) {
    await desktopCtx.context.close();
    return opened;
  }
  const mobileCtx = await openGuardedContext(setup.browser, {
    userAgent: options.userAgent,
    guard: setup.guard,
    mobile: true,
  });
  const mobileOpened = await openPage(mobileCtx.context, mobileCtx.refused, url);
  if ('status' in mobileOpened) {
    await Promise.all([desktopCtx.context.close(), mobileCtx.context.close()]);
    return mobileOpened;
  }
  await mkdir(dir, { recursive: true });
  const screenshots = {
    desktop: join(dir, 'desktop.png'),
    mobile: join(dir, 'mobile.png'),
    fullPage: join(dir, 'full-page.png'),
  };
  await opened.page.screenshot({ path: screenshots.desktop });
  await fullPageScreenshot(opened.page, screenshots.fullPage);
  await mobileOpened.page.screenshot({ path: screenshots.mobile });
  await mobileCtx.context.close();
  return {
    page: {
      url: opened.page.url(),
      title: opened.title,
      text: await pageText(opened.page),
      ...(await pageCopy(opened.page)),
      screenshots,
    },
    desktop: opened.page,
    close: () => desktopCtx.context.close(),
  };
}

async function brandFrom(
  page: Page,
  desktopScreenshot: string,
  logoPath: string,
  logoLimits: { readonly stepMs: number; readonly budgetMs: number },
): Promise<{ brand: BrandKitCandidate; navLinks: readonly string[]; logo: LogoOutcome }> {
  const samples = await sampleBrand(page);
  // `origin` names where the colors came from (P0-5.2): 'url' = the page CSS, 'screenshot' = the desktop
  // screenshot's palette, 'default' = neither had a clear color.
  let colors = pickBrandColors(samples.colors);
  let origin: BrandKitCandidate['origin'] = 'url';
  if (colors.length === 0) {
    colors = await extractPalette([desktopScreenshot]);
    origin = colors.length > 0 ? 'screenshot' : 'default';
  }
  // Last: the logo step pauses the page clock (and nothing after it reads this page).
  const { logoUrl, logo } = await captureLogo(page, logoPath, logoLimits);
  const brand: BrandKitCandidate = {
    ...(logoUrl === undefined ? {} : { logoUrl }),
    colors: colors.length > 0 ? colors : [NEUTRAL_BRAND_COLOR],
    font: chooseBrandFont(
      samples.headingFont.length > 0 ? samples.headingFont : samples.bodyFont,
      googleFamiliesFromUrls(samples.stylesheetUrls),
    ),
    origin,
  };
  return { brand, navLinks: samples.navLinks, logo };
}

/** `ingest.url`: the product site's first page plus up to 4 same-origin header/nav pages. */
export async function captureProductUrl(
  url: string,
  options: CaptureOptions,
): Promise<ProductCapture> {
  const setup = await preflight(url, options);
  if ('status' in setup) {
    return setup;
  }
  try {
    const first = await capturePage(setup, options, url, join(options.outDir, 'page-1'));
    if ('status' in first) {
      return first;
    }
    let branded: Awaited<ReturnType<typeof brandFrom>>;
    try {
      branded = await brandFrom(
        first.desktop,
        first.page.screenshots.desktop,
        join(options.outDir, 'logo.png'),
        options.logoTimeouts ?? { stepMs: LOGO_STEP_TIMEOUT_MS, budgetMs: LOGO_BUDGET_MS },
      );
    } finally {
      await first.close();
    }
    const { brand, navLinks: links, logo } = branded;

    const pages: CapturedPage[] = [first.page];
    const skipped: BlockedCapture[] = [];
    const maxPages = Math.min(options.maxPages ?? MAX_PAGES, MAX_PAGES);
    for (const link of links) {
      if (pages.length >= maxPages) {
        break;
      }
      const result = await capturePage(
        setup,
        options,
        link,
        join(options.outDir, `page-${String(pages.length + 1)}`),
      );
      if ('status' in result) {
        skipped.push(result);
        continue;
      }
      await result.close();
      pages.push(result.page);
    }
    const parsed = UrlCaptureSchema.parse({ status: 'ok', url, pages, brand, skipped });
    return parsed.status === 'ok' ? { ...parsed, logo } : parsed;
  } finally {
    if (setup.ownsBrowser) {
      await setup.browser.close();
    }
  }
}

/** `ingest.reference`: one page → StyleParams and page text. No screenshots are kept as assets. */
export async function captureReference(
  url: string,
  options: CaptureOptions,
): Promise<ReferenceCapture> {
  const setup = await preflight(url, options);
  if ('status' in setup) {
    return setup;
  }
  try {
    const ctx = await openGuardedContext(setup.browser, {
      userAgent: options.userAgent,
      guard: setup.guard,
    });
    try {
      const opened = await openPage(ctx.context, ctx.refused, url);
      if ('status' in opened) {
        return opened;
      }
      const style = deriveStyleParams(await sampleReference(opened.page));
      const text = await pageText(opened.page);
      return ReferenceCaptureSchema.parse({ status: 'ok', url, title: opened.title, style, text });
    } finally {
      await ctx.context.close();
    }
  } finally {
    if (setup.ownsBrowser) {
      await setup.browser.close();
    }
  }
}
