import { access } from 'node:fs/promises';

import type { Browser, BrowserContext, Page } from 'playwright';
import { chromium } from 'playwright';

import type { UrlCheck } from './ssrf.js';

// ARCHITECTURE §10: fixed, identifiable user agent; no spoofing, no proxies, no challenge solving.
// Every request (main document, redirects, subresources) passes the SSRF guard; service workers and
// WebSockets are blocked so nothing can bypass it.

export const DESKTOP_VIEWPORT = { width: 1440, height: 900 } as const;
export const MOBILE_VIEWPORT = { width: 390, height: 844 } as const;
export const PAGE_TIMEOUT_MS = 30_000;
/** Full-page screenshots are cut at this height so endless pages stay bounded. */
export const FULL_PAGE_MAX_HEIGHT = 12_000;

export interface GuardedContext {
  readonly context: BrowserContext;
  /** URLs the guard refused during this context's lifetime. */
  readonly refused: string[];
}

/**
 * Whether Playwright's Chromium is installed (T42 `pnpm cli doctor`): its executable exists. Launches nothing. Only
 * `--url` and `--reference` captures need it.
 */
export async function chromiumInstalled(): Promise<boolean> {
  try {
    await access(chromium.executablePath());
    return true;
  } catch {
    return false;
  }
}

export async function launchBrowser(): Promise<Browser> {
  return chromium.launch({ headless: true });
}

export async function openGuardedContext(
  browser: Browser,
  options: {
    userAgent: string;
    guard: (url: string) => Promise<UrlCheck>;
    mobile?: boolean;
  },
): Promise<GuardedContext> {
  const mobile = options.mobile ?? false;
  const context = await browser.newContext({
    userAgent: options.userAgent,
    viewport: mobile ? MOBILE_VIEWPORT : DESKTOP_VIEWPORT,
    deviceScaleFactor: mobile ? 2 : 1,
    isMobile: mobile,
    hasTouch: mobile,
    serviceWorkers: 'block',
    acceptDownloads: false,
    colorScheme: 'light',
    reducedMotion: 'reduce',
    locale: 'en-US',
  });
  const refused: string[] = [];
  await context.route('**/*', async (route) => {
    const url = route.request().url();
    const check = await options.guard(url);
    if (check.ok) {
      await route.continue();
      return;
    }
    refused.push(url);
    await route.abort('blockedbyclient');
  });
  await context.routeWebSocket(/.*/, async (ws) => {
    await ws.close();
  });
  return { context, refused };
}

export type LoadResult =
  | {
      readonly ok: true;
      readonly httpStatus: number | undefined;
      readonly title: string;
      readonly html: string;
    }
  | { readonly ok: false; readonly error: string; readonly refusedByGuard: boolean };

/** Navigates with the 30 s budget, then waits briefly for the network to settle. */
export async function loadPage(
  page: Page,
  url: string,
  refused: readonly string[],
): Promise<LoadResult> {
  try {
    const response = await page.goto(url, { waitUntil: 'load', timeout: PAGE_TIMEOUT_MS });
    await page.waitForLoadState('networkidle', { timeout: 3000 }).catch(() => undefined);
    return {
      ok: true,
      httpStatus: response?.status(),
      title: await page.title(),
      html: await page.content(),
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      error: message.split('\n')[0] ?? message,
      refusedByGuard: message.includes('ERR_BLOCKED_BY_CLIENT') || refused.includes(url),
    };
  }
}

/** Visible text of the page, whitespace-normalized and capped. */
export async function pageText(page: Page, maxChars = 20_000): Promise<string> {
  const text = await page.evaluate(() => document.body.innerText);
  return text
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim()
    .slice(0, maxChars);
}

/** Buttons, links and navigation: their text is a call to action or a menu, never a tagline (B6). */
export const CONTROL_SELECTOR = 'button, a, nav, [role="button"]';

/**
 * The meta description, the first h1/h2 headings in page order outside any control (Q4: own-site tagline
 * candidates), and the controls' text lines (B6: a body line equal to one is not a tagline either).
 */
export async function pageCopy(
  page: Page,
  maxHeadings = 6,
  maxControls = 300,
): Promise<{ description?: string; headings: string[]; controls: string[] }> {
  const copy = await page.evaluate(
    ({ max, controlMax, controlSelector }) => {
      const meta = document.querySelector('meta[name="description"]')?.getAttribute('content');
      const headings = Array.from(document.querySelectorAll('h1, h2'))
        .filter((element) => element.closest(controlSelector) === null)
        .map((element) => (element as HTMLElement).innerText.replace(/\s+/g, ' ').trim())
        .filter((text) => text !== '' && text.length <= 200)
        .slice(0, max);
      const lines = Array.from(document.querySelectorAll(controlSelector)).flatMap((element) =>
        (element as HTMLElement).innerText
          .split('\n')
          .map((line) => line.replace(/\s+/g, ' ').trim())
          .filter((line) => line !== '' && line.length <= 200),
      );
      return {
        description: meta?.replace(/\s+/g, ' ').trim() ?? '',
        headings,
        controls: [...new Set(lines)].slice(0, controlMax),
      };
    },
    { max: maxHeadings, controlMax: maxControls, controlSelector: CONTROL_SELECTOR },
  );
  return {
    ...(copy.description === '' ? {} : { description: copy.description }),
    headings: copy.headings,
    controls: copy.controls,
  };
}

/** Full-page screenshot, cut at FULL_PAGE_MAX_HEIGHT. */
export async function fullPageScreenshot(page: Page, path: string): Promise<void> {
  const height = await page.evaluate(() => document.documentElement.scrollHeight);
  if (height <= FULL_PAGE_MAX_HEIGHT) {
    await page.screenshot({ path, fullPage: true });
    return;
  }
  await page.screenshot({
    path,
    fullPage: true,
    clip: { x: 0, y: 0, width: DESKTOP_VIEWPORT.width, height: FULL_PAGE_MAX_HEIGHT },
  });
}
