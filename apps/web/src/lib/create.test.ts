import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { kitOptionsFromHome, researchOptionsFromHome } from './create';
import { FormError } from './form';
import { KitRequestSchema } from './home';
import type { KitRequest } from './home';
import type { UploadRecord } from './uploads';

// The UX4 home → run options through the CLI's own parser (as the UX3 thread does): the 5 chips, the router as a
// step of the run, the brand bar's website, colors and logo, the competitors, and an angle's claim, hook and tone.

const ROOT = resolve(import.meta.dirname, '../../../..');
const RECORDING = join(ROOT, 'fixtures', 'media', 'acme-export-demo.webm');
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);
const NOW = new Date('2026-11-02T09:30:00Z');

async function setup(): Promise<{ outRoot: string; store: Map<string, UploadRecord> }> {
  const outRoot = await mkdtemp(join(tmpdir(), 'shipreel-web-'));
  const logo = join(outRoot, 'acme-logo.png');
  await writeFile(logo, PNG);
  const store = new Map<string, UploadRecord>([
    [
      'rec-1',
      {
        id: 'rec-1',
        kind: 'recording',
        name: 'demo.webm',
        path: RECORDING,
        bytes: 1,
        durationMs: 14_000,
      },
    ],
    [
      'logo-1',
      { id: 'logo-1', kind: 'logo', name: 'acme-logo.png', path: logo, bytes: PNG.length },
    ],
  ]);
  return { outRoot, store };
}

const parse = (request: KitRequest) => KitRequestSchema.parse(request);

describe('kit options from the UX4 home', () => {
  it('maps the chips, the brand bar and the competitors onto one autopilot run with the router', async () => {
    const { outRoot, store } = await setup();
    const options = await kitOptionsFromHome(
      parse({
        text: 'Export any report to CSV.\r\nFilters stay on.',
        website: 'acme.example',
        referenceUrl: 'linear.app',
        uploadIds: ['rec-1'],
        logoId: 'logo-1',
        brandColors: ['#112233', '#5850ec'],
        formats: ['16:9', '9:16', 'carousel', 'posts'],
        competitorUrls: ['rival.example'],
      }),
      outRoot,
      store,
      NOW,
    );
    expect(options.kitId).toBe('20261102-093000-export-any-report-to');
    expect(options.autopilot).toBe(true);
    // The router runs as the first step of the run (locale and verbatim facts), not inside the request.
    expect(options.intent).toEqual({ locales: false });
    expect(options.from).toBeUndefined();
    expect(options.selection).toMatchObject({
      videoRatios: ['16:9', '9:16'],
      carousel: true,
      copyPlatforms: ['x', 'linkedin'],
      gif: false,
      changelog: false,
      newsletter: false,
    });
    expect(options.productUrl).toBe('https://acme.example');
    expect(options.referenceUrl).toBe('https://linear.app');
    expect(options.competitorUrls).toEqual(['https://rival.example']);
    expect(options.brandColors).toEqual(['#112233', '#5850ec']);
    expect(options.logoFile).toMatch(/logo-acme-logo\.png$/);
    expect(options.musicMood).toBe('upbeat');
    expect(options.uploads).toHaveLength(1);
    expect(options.uploads[0]?.kind).toBe('recording');
    expect(options.toneHints).toBeUndefined();
    expect(options.angle).toBeUndefined();
    expect(await readFile(options.updateFile, 'utf8')).toBe(
      'Export any report to CSV.\nFilters stay on.\n',
    );
  });

  it('carries an angle as the typed brief input and keeps the text as it was (the only fact source)', async () => {
    const { outRoot, store } = await setup();
    const angle = {
      source: 'research-1#2',
      claim: 'Exports keep your filters',
      hook: 'What you see is what you get.',
      tone: 'calm',
    };
    const options = await kitOptionsFromHome(
      parse({ text: 'Export any report to CSV.', uploadIds: ['rec-1'], formats: ['16:9'], angle }),
      outRoot,
      store,
      NOW,
    );
    expect(options.angle).toEqual(angle);
    // No prompt hints any more (T30): the angle is a typed input, not text appended to the tone line.
    expect(options.toneHints).toBeUndefined();
    expect(await readFile(options.updateFile, 'utf8')).toBe('Export any report to CSV.\n');
    expect(options.selection).toMatchObject({
      videoRatios: ['16:9'],
      carousel: false,
      copyPlatforms: [],
    });
  });

  it('makes a text-only kit from the posts chip alone and refuses an unknown upload', async () => {
    const { outRoot, store } = await setup();
    const options = await kitOptionsFromHome(
      parse({ text: 'Dark mode for every chart.', formats: ['posts'] }),
      outRoot,
      store,
      NOW,
    );
    expect(options.selection).toMatchObject({
      videoRatios: [],
      carousel: false,
      copyPlatforms: ['x', 'linkedin'],
    });
    expect(options.productUrl).toBeUndefined();
    await expect(
      kitOptionsFromHome(
        parse({ text: 'x', uploadIds: ['gone'], formats: ['posts'] }),
        outRoot,
        store,
        NOW,
      ),
    ).rejects.toBeInstanceOf(FormError);
  });

  it('finds angles from the website and its competitors, or from the notes and the recording', async () => {
    const { outRoot, store } = await setup();
    const site = await researchOptionsFromHome(
      parse({
        text: 'Export any report to CSV.',
        website: 'acme.example',
        uploadIds: ['rec-1'],
        formats: ['16:9'],
        competitorUrls: ['rival.example', 'other.example'],
      }),
      outRoot,
      store,
      NOW,
    );
    expect(site).toMatchObject({
      productUrl: 'https://acme.example',
      competitorUrls: ['https://rival.example', 'https://other.example'],
      locale: 'en',
    });
    expect(site.recordings ?? []).toEqual([]);
    const notes = await researchOptionsFromHome(
      parse({
        text: 'Export any report to CSV.',
        uploadIds: ['rec-1'],
        formats: ['16:9'],
        competitorUrls: ['rival.example'],
      }),
      outRoot,
      store,
      new Date('2026-11-02T09:31:00Z'),
    );
    expect(notes.productUrl).toBeUndefined();
    expect(notes.competitorUrls).toEqual([]);
    expect(notes.recordings).toEqual([RECORDING]);
    expect(notes.notesFile).toMatch(/notes\.md$/);
  });
});
