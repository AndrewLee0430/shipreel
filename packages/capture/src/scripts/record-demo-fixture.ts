import { copyFile, mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { chromium } from 'playwright';
import type { Page } from 'playwright';

import { startFixtureServer } from '../testing/fixture-server.js';

// Records fixtures/media/acme-export-demo.webm: a scripted screen recording of the local fixture app
// (fixtures/sites/acme-app) showing the new one-click CSV export. It stands in for a user's upload in
// tests and the demo. Run: pnpm --filter @shipreel/capture build && node packages/capture/dist/scripts/record-demo-fixture.js

const MEDIA_DIR = resolve(fileURLToPath(new URL('../../../../fixtures/media/', import.meta.url)));
const VIEWPORT = { width: 1280, height: 720 };

async function center(page: Page, selector: string): Promise<{ x: number; y: number }> {
  const box = await page.locator(selector).boundingBox();
  if (box === null) {
    throw new Error(`${selector} is not visible`);
  }
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

async function moveTo(page: Page, selector: string): Promise<void> {
  const { x, y } = await center(page, selector);
  await page.mouse.move(x, y, { steps: 28 });
  await page.waitForTimeout(250);
}

async function clickOn(page: Page, selector: string): Promise<void> {
  await moveTo(page, selector);
  await page.mouse.down();
  await page.mouse.up();
}

async function main(): Promise<void> {
  const server = await startFixtureServer('acme-app');
  const browser = await chromium.launch({ headless: true });
  const videoDir = await mkdtemp(join(tmpdir(), 'shipreel-record-'));
  try {
    const context = await browser.newContext({
      viewport: VIEWPORT,
      recordVideo: { dir: videoDir, size: VIEWPORT },
    });
    const page = await context.newPage();
    await page.goto(`${server.origin}/`);
    await page.mouse.move(700, 420);
    await page.waitForTimeout(1200);

    await clickOn(page, '#r2');
    await page.waitForTimeout(1400);
    await clickOn(page, '#export');
    await page.waitForTimeout(900);
    await clickOn(page, '#csv');
    await page.waitForTimeout(1200);
    await clickOn(page, '#go');
    await page.waitForTimeout(2300);
    await clickOn(page, '#go');
    await page.waitForTimeout(2600);

    const email = await page.locator('#email').boundingBox();
    const video = page.video();
    await context.close();
    if (video === null || email === null) {
      throw new Error('recording failed');
    }
    await mkdir(MEDIA_DIR, { recursive: true });
    await copyFile(await video.path(), join(MEDIA_DIR, 'acme-export-demo.webm'));

    // Mask box for the signed-in email (PII), normalized to the frame with a small margin.
    const pad = 6;
    const box = [
      (email.x - pad) / VIEWPORT.width,
      (email.y - pad) / VIEWPORT.height,
      (email.width + 2 * pad) / VIEWPORT.width,
      (email.height + 2 * pad) / VIEWPORT.height,
    ].map((value) => Math.round(value * 10_000) / 10_000);
    await writeFile(
      join(MEDIA_DIR, 'acme-export-demo.masks.json'),
      `${JSON.stringify({ assetFile: 'acme-export-demo.webm', masks: [box], note: 'Signed-in email in the top bar' }, null, 2)}\n`,
    );
    console.log(`Recorded ${join(MEDIA_DIR, 'acme-export-demo.webm')}`);
  } finally {
    await browser.close();
    await server.close();
  }
}

await main();
