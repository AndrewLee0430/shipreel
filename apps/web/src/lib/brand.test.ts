import { describe, expect, it } from 'vitest';

import type { UrlCapture } from '@shipreel/schema';

import type { BrandSnapshot, BrandStore } from './brand';
import { brandLogoUrl, getBrand, startBrandCapture } from './brand';

// The brand bar's website capture (PRD §6, F-1, F-2) with fake captures: it runs in the background, reports the
// colors and the logo, and a blocked site is reported as blocked, never worked around.

async function settled(id: string, store: BrandStore): Promise<BrandSnapshot | undefined> {
  for (let i = 0; i < 100; i += 1) {
    const snapshot = getBrand(id, store);
    if (snapshot?.state !== 'running') {
      return snapshot;
    }
    await new Promise((done) => setTimeout(done, 10));
  }
  return getBrand(id, store);
}

describe('brand capture', () => {
  it('starts in the background and reports the captured colors and logo', async () => {
    const store: BrandStore = new Map();
    const seen: string[] = [];
    const first = startBrandCapture(
      'https://acme.example',
      (url, outDir) => {
        seen.push(url, outDir);
        return Promise.resolve<UrlCapture>({
          status: 'ok',
          url,
          pages: [
            {
              url,
              title: 'Acme',
              text: 'Acme',
              screenshots: { desktop: 'd', mobile: 'm', fullPage: 'f' },
            },
          ],
          brand: {
            colors: ['#5850ec', '#15181e'],
            logoUrl: 'file:///tmp/logo.png',
            font: { family: 'Inter', source: 'google' },
            origin: 'url',
          },
          skipped: [],
        });
      },
      '/out',
      store,
    );
    expect(first).toMatchObject({ state: 'running', url: 'https://acme.example', colors: [] });
    expect(await settled(first.id, store)).toMatchObject({
      state: 'captured',
      colors: ['#5850ec', '#15181e'],
      logo: true,
    });
    expect(seen[0]).toBe('https://acme.example');
    expect(seen[1]).toContain(first.id);
    expect(brandLogoUrl(first.id, store)).toBe('file:///tmp/logo.png');
  });

  it('reports a blocked site with its reason, and a failed capture with its error', async () => {
    const store: BrandStore = new Map();
    const blocked = startBrandCapture(
      'https://walled.example',
      (url) => Promise.resolve<UrlCapture>({ status: 'blocked', url, reason: 'challenge' }),
      '/out',
      store,
    );
    expect(await settled(blocked.id, store)).toMatchObject({
      state: 'blocked',
      reason: 'challenge',
      colors: [],
      logo: false,
    });
    const failed = startBrandCapture(
      'https://down.example',
      () => Promise.reject(new Error('browser crashed')),
      '/out',
      store,
    );
    expect(await settled(failed.id, store)).toMatchObject({
      state: 'failed',
      error: 'browser crashed',
    });
    expect(getBrand('nope', store)).toBeUndefined();
  });
});
