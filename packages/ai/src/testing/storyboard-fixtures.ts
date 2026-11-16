import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { Brief, Locale, ProductUnderstanding, TemplateId } from '@shipreel/schema';

import { DEFAULT_FIXTURES_DIR } from '../replay.js';
import type { StoryboardInput } from '../steps/storyboard.js';

// Every recorded storyboard fixture with the kit input it replays under (T16 split test, S7-W1.2 limit invariant).

/** The part of a storyboard request a fixture is keyed on. */
export interface StoryboardFingerprint {
  readonly brief: Brief;
  readonly understanding: ProductUnderstanding;
  readonly updateText: string;
  readonly templateId: Exclude<TemplateId, 'kinetic-text'>;
  readonly locales: Locale[];
  readonly mode: 'close' | 'creative';
}

export interface StoryboardFixture {
  /** `<prompt version>/<file>`, e.g. "v3/writer-51319b380856417e.json". */
  readonly name: string;
  readonly version: string;
  readonly fingerprint: StoryboardFingerprint;
}

const dir = join(DEFAULT_FIXTURES_DIR, 'storyboard');

export async function storyboardFixtures(): Promise<StoryboardFixture[]> {
  const out: StoryboardFixture[] = [];
  for (const version of (await readdir(dir)).sort()) {
    for (const file of (await readdir(join(dir, version))).sort()) {
      const fixture = JSON.parse(await readFile(join(dir, version, file), 'utf8')) as {
        fingerprint: StoryboardFingerprint;
      };
      out.push({ name: `${version}/${file}`, version, fingerprint: fixture.fingerprint });
    }
  }
  return out;
}

/** The kit inputs a fixture's fingerprint leaves out, filled the same way for every fixture. */
export function fixtureInput(version: string, fingerprint: StoryboardFingerprint): StoryboardInput {
  const assets: StoryboardInput['assets'] = Object.fromEntries(
    fingerprint.understanding.keyMoments.map((moment) => [
      moment.assetId,
      {
        kind: 'recording',
        durationMs:
          Math.max(
            ...fingerprint.understanding.keyMoments
              .filter((other) => other.assetId === moment.assetId)
              .map((other) => other.atMs),
          ) + 15_000,
        width: 1920,
        height: 1080,
      },
    ]),
  );
  const changelog = fingerprint.templateId === 'changelog';
  return {
    kitId: `split-${version}`,
    brandKitId: 'brand-split',
    brief: fingerprint.brief,
    understanding: fingerprint.understanding,
    updateText: fingerprint.updateText,
    templateId: fingerprint.templateId,
    templateVersion: '9.9.9',
    locales: fingerprint.locales,
    mode: fingerprint.mode,
    assets,
    competitorUrls: ['https://rival.example'],
    ...(changelog
      ? {
          storyboardPrompt: version === 'v2' ? ('v2' as const) : ('v3' as const),
          productName: 'Acme',
          tagline: 'Simple reports for busy teams',
          ownSiteText: 'Acme\nSimple reports for busy teams\nStart free',
          release: { year: 2026, month: 11 },
        }
      : {}),
  };
}
