import { copyFile, mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { chromium } from 'playwright';
import type { Page } from 'playwright';

import { startFixtureServer } from '../testing/fixture-server.js';

// Records the two extra media fixtures for the S5 stage exit (3 templates × 3 ratios × 3 fixtures), from the
// local fixture app only:
// - acme-slack-alerts.webm: a screen recording of connecting Slack (integration template)
// - acme-dark-mode-{1,2,3}.png: screenshots of the new dark theme (a screenshot-only kit, improvements template)
// Each comes with a masks file for the signed-in email (PII). The update texts are hand-written .md files.
// Run: pnpm --filter @shipreel/capture build && node packages/capture/dist/scripts/record-matrix-fixtures.js

const MEDIA_DIR = resolve(fileURLToPath(new URL('../../../../fixtures/media/', import.meta.url)));
type Box = [number, number, number, number];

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

/** The signed-in email, normalized to the viewport with a small margin. */
async function emailMask(page: Page, viewport: { width: number; height: number }): Promise<Box> {
  const email = await page.locator('#email').boundingBox();
  if (email === null) {
    throw new Error('#email is not visible');
  }
  const pad = 6;
  const box = [
    (email.x - pad) / viewport.width,
    (email.y - pad) / viewport.height,
    (email.width + 2 * pad) / viewport.width,
    (email.height + 2 * pad) / viewport.height,
  ].map((value) => Math.round(value * 10_000) / 10_000);
  return box as Box;
}

async function writeJson(name: string, value: unknown): Promise<void> {
  await writeFile(join(MEDIA_DIR, name), `${JSON.stringify(value, null, 2)}\n`);
}

async function recordSlack(origin: string): Promise<void> {
  const viewport = { width: 1280, height: 720 };
  const browser = await chromium.launch({ headless: true });
  const videoDir = await mkdtemp(join(tmpdir(), 'shipreel-record-'));
  try {
    const context = await browser.newContext({
      viewport,
      recordVideo: { dir: videoDir, size: viewport },
    });
    const page = await context.newPage();
    await page.goto(`${origin}/integrations.html`);
    await page.mouse.move(640, 600);
    await page.waitForTimeout(1200);
    await moveTo(page, '#slack-card');
    await page.waitForTimeout(900);
    await clickOn(page, '#connect');
    await page.waitForTimeout(1000);
    await clickOn(page, '#select');
    await page.waitForTimeout(800);
    await clickOn(page, '#opt-revenue');
    await page.waitForTimeout(1000);
    await clickOn(page, '#allow');
    await page.waitForTimeout(2600);
    await moveTo(page, '.link');
    await page.waitForTimeout(2200);
    const mask = await emailMask(page, viewport);
    const video = page.video();
    await context.close();
    if (video === null) {
      throw new Error('recording failed');
    }
    await copyFile(await video.path(), join(MEDIA_DIR, 'acme-slack-alerts.webm'));
    await writeJson('acme-slack-alerts.masks.json', {
      assetFile: 'acme-slack-alerts.webm',
      masks: [mask],
      note: 'Signed-in email in the top bar',
    });
  } finally {
    await browser.close();
  }
}

async function screenshotDarkMode(origin: string): Promise<void> {
  const viewport = { width: 1440, height: 900 };
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport });
    const shots = [
      { file: 'acme-dark-mode-1.png', query: '' },
      { file: 'acme-dark-mode-2.png', query: '?theme=dark&menu=open' },
      { file: 'acme-dark-mode-3.png', query: '?theme=dark' },
    ];
    const entries: { assetFile: string; masks: Box[]; note: string }[] = [];
    for (const shot of shots) {
      await page.goto(`${origin}/dashboard.html${shot.query}`);
      await page.waitForTimeout(300);
      await page.screenshot({ path: join(MEDIA_DIR, shot.file) });
      entries.push({
        assetFile: shot.file,
        masks: [await emailMask(page, viewport)],
        note: 'Signed-in email in the top bar',
      });
    }
    await writeJson('acme-dark-mode.masks.json', entries);
  } finally {
    await browser.close();
  }
}

async function main(): Promise<void> {
  const server = await startFixtureServer('acme-app');
  try {
    await mkdir(MEDIA_DIR, { recursive: true });
    await recordSlack(server.origin);
    await screenshotDarkMode(server.origin);
    console.log(`Recorded acme-slack-alerts.webm and acme-dark-mode-{1,2,3}.png into ${MEDIA_DIR}`);
  } finally {
    await server.close();
  }
}

await main();
