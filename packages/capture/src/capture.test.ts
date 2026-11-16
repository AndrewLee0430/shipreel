import { readdir, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';

import { BrandKitCandidateSchema } from '@shipreel/schema';
import type { Browser } from 'playwright';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { launchBrowser } from './browser.js';
import { captureProductUrl, captureReference } from './capture.js';
import { pickTagline } from './tagline.js';
import type { FixtureServer } from './testing/fixture-server.js';
import { startFixtureServer } from './testing/fixture-server.js';

const UA = 'ShipReelBot/0.1 (+https://shipreel.example/bot)';
const TEST_POLICY = { allowLoopback: true };

let browser: Browser;
const servers: FixtureServer[] = [];

async function serve(site: string): Promise<FixtureServer> {
  const server = await startFixtureServer(site);
  servers.push(server);
  return server;
}

async function outDir(name: string): Promise<string> {
  return join(await mkdtemp(join(tmpdir(), 'shipreel-capture-')), name);
}

async function filesIn(dir: string): Promise<string[]> {
  try {
    return await readdir(dir, { recursive: true });
  } catch {
    return [];
  }
}

beforeAll(async () => {
  browser = await launchBrowser();
});

afterAll(async () => {
  await browser.close();
  await Promise.all(servers.map((server) => server.close()));
});

describe('captureProductUrl', () => {
  it('captures up to 5 same-origin pages with desktop, mobile and full-page screenshots', async () => {
    const server = await serve('acme');
    const dir = await outDir('acme');
    const result = await captureProductUrl(`${server.origin}/`, {
      outDir: dir,
      userAgent: UA,
      policy: TEST_POLICY,
      browser,
    });
    expect(result.status).toBe('ok');
    if (result.status !== 'ok') {
      return;
    }
    expect(result.pages.map((page) => new URL(page.url).pathname)).toEqual([
      '/',
      '/features.html',
      '/pricing.html',
    ]);
    const first = result.pages[0];
    expect(first?.title).toBe('Acme Analytics — reports your team actually reads');
    expect(first?.text).toContain('Reports your team actually reads');
    // Q4: meta description and headings, and the own-site tagline they give.
    expect(first?.description).toBe(
      'Acme Analytics turns product data into reports your whole team reads.',
    );
    expect(first?.headings?.[0]).toBe('Reports your team actually reads');
    expect(pickTagline(result.pages)).toEqual({
      text: 'Reports your team actually reads',
      url: first?.url,
      from: 'heading',
    });
    expect(await sharp(first?.screenshots.desktop).metadata()).toMatchObject({
      width: 1440,
      height: 900,
    });
    expect(await sharp(first?.screenshots.mobile).metadata()).toMatchObject({
      width: 780,
      height: 1688,
    });
    const full = await sharp(first?.screenshots.fullPage).metadata();
    expect(full.width).toBe(1440);
    expect(full.height).toBeGreaterThanOrEqual(900);

    // Disallowed by robots.txt and HTTP 403 pages are skipped, never captured.
    expect(result.skipped.map((skip) => [new URL(skip.url).pathname, skip.reason])).toEqual([
      ['/private/roadmap.html', 'robots'],
      ['/__status/403', 'http_status'],
    ]);
    expect(server.requests.some((request) => request.path === '/private/roadmap.html')).toBe(false);
    // Only our identifiable user agent is sent.
    expect(new Set(server.requests.map((request) => request.userAgent))).toEqual(new Set([UA]));
  });

  it('extracts a brand kit candidate: logo, colors and font', async () => {
    const server = await serve('acme');
    const result = await captureProductUrl(`${server.origin}/`, {
      outDir: await outDir('brand'),
      userAgent: UA,
      policy: TEST_POLICY,
      browser,
      maxPages: 1,
    });
    expect(result.status).toBe('ok');
    if (result.status !== 'ok') {
      return;
    }
    expect(result.pages).toHaveLength(1);
    expect(BrandKitCandidateSchema.safeParse(result.brand).success).toBe(true);
    expect(result.brand.origin).toBe('url');
    expect(result.brand.colors[0]).toBe('#4f46e5');
    // P0-5.2: the small amber badge passes the 1 % floor. A window-control blocklist would have dropped it
    // (Tailwind amber is 47 RGB units from #febc2e).
    expect(result.brand.colors).toContain('#f59e0b');
    expect(result.brand.font).toEqual({ family: 'Inter', source: 'google' });
    const logo = fileURLToPath(result.brand.logoUrl ?? '');
    expect((await stat(logo)).size).toBeGreaterThan(0);
    expect(await sharp(logo).metadata()).toMatchObject({ width: 32, height: 32 });
  });

  // P0-5.2: kit-b took #ff5f57 and #febc2e from usefathom.com's CSS-drawn window controls.
  it('keeps window-control dots out of the brand colors', async () => {
    const server = await serve('brand-mockup');
    const result = await captureProductUrl(`${server.origin}/`, {
      outDir: await outDir('brand-mockup'),
      userAgent: UA,
      policy: TEST_POLICY,
      browser,
      maxPages: 1,
    });
    expect(result.status).toBe('ok');
    if (result.status !== 'ok') {
      return;
    }
    expect(result.brand.colors).toEqual(['#6a51ec']);
    expect(result.brand.origin).toBe('url');
  });

  /** Alpha of the logo screenshot at (x, y). */
  async function logoAlpha(logo: string, x: number, y: number): Promise<number> {
    const { data, info } = await sharp(logo)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    return data[(y * info.width + x) * 4 + 3] ?? -1;
  }

  // Q3 A3: Plausible's header paints a pale gradient behind its logo, which the screenshot used to keep (a white
  // box in every scene). The logo is captured without its ancestors' backgrounds.
  it('captures a header logo without the header background behind it', async () => {
    const server = await serve('brand-header');
    const result = await captureProductUrl(`${server.origin}/`, {
      outDir: await outDir('brand-header'),
      userAgent: UA,
      policy: TEST_POLICY,
      browser,
      maxPages: 1,
    });
    expect(result.status).toBe('ok');
    if (result.status !== 'ok') {
      return;
    }
    const logo = fileURLToPath(result.brand.logoUrl ?? '');
    expect(await sharp(logo).metadata()).toMatchObject({ width: 160, height: 40 });
    // Between the mark and the wordmark: see-through. Inside the mark and the wordmark: opaque.
    expect(await logoAlpha(logo, 39, 20)).toBe(0);
    expect(await logoAlpha(logo, 155, 39)).toBe(0);
    expect(await logoAlpha(logo, 4, 30)).toBe(255);
    expect(await logoAlpha(logo, 100, 20)).toBe(255);
  });

  it('falls back to the icons the site declares (SVG first) when the page has no logo element', async () => {
    const server = await serve('brand-icon');
    const result = await captureProductUrl(`${server.origin}/`, {
      outDir: await outDir('brand-icon'),
      userAgent: UA,
      policy: TEST_POLICY,
      browser,
      maxPages: 1,
    });
    expect(result.status).toBe('ok');
    if (result.status !== 'ok') {
      return;
    }
    const logo = fileURLToPath(result.brand.logoUrl ?? '');
    const meta = await sharp(logo).metadata();
    expect(meta.width).toBeGreaterThanOrEqual(64);
    // A circle: transparent corners, opaque centre.
    expect(await logoAlpha(logo, 0, 0)).toBe(0);
    expect(await logoAlpha(logo, Math.floor(meta.width / 2), 20)).toBe(255);
    expect(server.requests.some((request) => request.path === '/icon.svg')).toBe(true);
  });

  // B7: ragic.com and airtable.com (2026-11-10) moved their logo without end; Playwright's element shot waited 30 s
  // for it to settle and the timeout failed the whole capture. The logo step now stands alone.
  describe('a logo that will not hold still (B7)', () => {
    const SHORT = { stepMs: 2_000, budgetMs: 6_000 };

    it('pauses the page clock, so a logo moved on every animation frame is still shot from the page', async () => {
      const server = await serve('brand-moving');
      const result = await captureProductUrl(`${server.origin}/`, {
        outDir: await outDir('brand-moving'),
        userAgent: UA,
        policy: TEST_POLICY,
        browser,
        maxPages: 1,
      });
      expect(result.status).toBe('ok');
      if (result.status !== 'ok') {
        return;
      }
      expect(result.logo).toEqual({ source: 'element', from: 'header a[href="/"] svg' });
      const logo = fileURLToPath(result.brand.logoUrl ?? '');
      expect(await sharp(logo).metadata()).toMatchObject({ width: 160, height: 40 });
      // Inside the mark and the wordmark: opaque; the gap between them: see-through.
      expect(await logoAlpha(logo, 4, 30)).toBe(255);
      expect(await logoAlpha(logo, 100, 20)).toBe(255);
      expect(await logoAlpha(logo, 39, 20)).toBe(0);
      expect(server.requests.some((request) => request.path === '/icon.svg')).toBe(false);
    });

    it('falls back to the declared SVG icon when the logo keeps moving, and says why', async () => {
      const server = await serve('brand-moving');
      const started = Date.now();
      const result = await captureProductUrl(`${server.origin}/saved-frame.html`, {
        outDir: await outDir('brand-moving-saved-frame'),
        userAgent: UA,
        policy: TEST_POLICY,
        browser,
        maxPages: 1,
        logoTimeouts: SHORT,
      });
      expect(result.status).toBe('ok');
      if (result.status !== 'ok') {
        return;
      }
      expect(result.logo.source).toBe('icon');
      expect(result.logo.from).toBe(`${server.origin}/icon.svg`);
      expect(result.logo.reason).toMatch(/header a\[href="\/"\] svg.*did not settle within 2 s/);
      const logo = fileURLToPath(result.brand.logoUrl ?? '');
      const meta = await sharp(logo).metadata();
      expect(meta.width).toBeGreaterThanOrEqual(64);
      expect(await logoAlpha(logo, Math.floor(meta.width / 2), 20)).toBe(255);
      // Everything else completes: screenshots, text, colours.
      expect(result.pages[0]?.text).toContain('Dashboards that move with you');
      expect((await stat(result.pages[0]?.screenshots.desktop ?? '')).size).toBeGreaterThan(0);
      expect(result.brand.colors.length).toBeGreaterThan(0);
      expect(Date.now() - started).toBeLessThan(30_000);
    });

    it('completes with no logo when neither the logo image nor the declared icon ever loads', async () => {
      const server = await serve('brand-moving');
      const result = await captureProductUrl(`${server.origin}/stuck.html`, {
        outDir: await outDir('brand-moving-stuck'),
        userAgent: UA,
        policy: TEST_POLICY,
        browser,
        maxPages: 1,
        logoTimeouts: SHORT,
      });
      expect(result.status).toBe('ok');
      if (result.status !== 'ok') {
        return;
      }
      expect(result.brand.logoUrl).toBeUndefined();
      expect(result.logo.source).toBe('none');
      expect(result.logo.reason).toMatch(/header a\[href="\/"\] img.*did not load within 2 s/);
      expect(result.logo.reason).toMatch(/__hang\/icon\.svg did not load within 2 s/);
      expect(result.brand.colors.length).toBeGreaterThan(0);
      expect(result.pages[0]?.headings).toContain('Dashboards that move with you');
      expect((await stat(result.pages[0]?.screenshots.mobile ?? '')).size).toBeGreaterThan(0);
    });
  });

  it('keeps headings inside links, buttons and nav out, records their text, and finds no tagline (B6)', async () => {
    const server = await serve('cta-only');
    const result = await captureProductUrl(`${server.origin}/`, {
      outDir: await outDir('cta-only'),
      userAgent: UA,
      policy: TEST_POLICY,
      browser,
      maxPages: 1,
    });
    expect(result.status).toBe('ok');
    if (result.status !== 'ok') {
      return;
    }
    const home = result.pages[0];
    // The h1 inside a link and the h2 inside the nav are not headings; the CTA h2 is, and is rejected later.
    expect(home?.headings).toEqual(['Start your free trial today']);
    expect(home?.controls).toEqual(
      expect.arrayContaining([
        'Release notes and changelog',
        'Start free trial',
        'Every release on schedule',
        'Watch the two minute tour',
        'Book a demo',
      ]),
    );
    expect(pickTagline(result.pages)).toBeUndefined();
  });
});

describe('captureReference', () => {
  it('derives StyleParams and keeps the page text', async () => {
    const server = await serve('reference');
    const result = await captureReference(`${server.origin}/`, {
      outDir: await outDir('reference'),
      userAgent: UA,
      policy: TEST_POLICY,
      browser,
    });
    expect(result.status).toBe('ok');
    if (result.status !== 'ok') {
      return;
    }
    expect(result.style).toMatchObject({
      fontClass: 'serif',
      theme: 'dark',
      radius: 'large',
      density: 'airy',
    });
    expect(result.style.palette[0]).toBe('#0b1020');
    expect(result.style.palette).toContain('#14b8a6');
    expect(result.text).toContain('Write slowly. Publish proudly.');
  });
});

describe('blocked pages (PRD F-2, EVALS A16)', () => {
  it.each([
    ['acme', '/__status/403', 'http_status', 403],
    ['acme', '/__status/503', 'http_status', 503],
    ['challenge', '/', 'challenge', 200],
    ['challenge', '/marker.html', 'challenge', 200],
  ] as const)('%s%s → blocked (%s) with no screenshots', async (site, path, reason, httpStatus) => {
    const server = await serve(site);
    const dir = await outDir('blocked');
    const result = await captureProductUrl(`${server.origin}${path}`, {
      outDir: dir,
      userAgent: UA,
      policy: TEST_POLICY,
      browser,
    });
    expect(result).toMatchObject({ status: 'blocked', reason, httpStatus });
    expect(await filesIn(dir)).toEqual([]);
  });

  it('reports the challenge title', async () => {
    const server = await serve('challenge');
    const result = await captureReference(`${server.origin}/`, {
      outDir: await outDir('challenge'),
      userAgent: UA,
      policy: TEST_POLICY,
      browser,
    });
    expect(result).toMatchObject({
      status: 'blocked',
      reason: 'challenge',
      title: 'Just a moment...',
    });
  });

  it('never loads a site whose robots.txt disallows us', async () => {
    const server = await serve('robots-deny');
    const dir = await outDir('robots');
    const result = await captureProductUrl(`${server.origin}/`, {
      outDir: dir,
      userAgent: UA,
      policy: TEST_POLICY,
      browser,
    });
    expect(result).toMatchObject({ status: 'blocked', reason: 'robots' });
    expect(server.requests.map((request) => request.path)).toEqual(['/robots.txt']);
    expect(await filesIn(dir)).toEqual([]);
  });

  it('refuses loopback under the production policy', async () => {
    const server = await serve('acme');
    const result = await captureProductUrl(`${server.origin}/`, {
      outDir: await outDir('strict'),
      userAgent: UA,
      browser,
    });
    expect(result).toMatchObject({ status: 'blocked', reason: 'unsafe_url' });
    expect(server.requests).toEqual([]);
  });
});
