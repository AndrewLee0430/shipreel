import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { Brief, SceneTextScene } from '@shipreel/schema';
import { measureReading } from '@shipreel/schema';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { HandoffRequest } from '../handoff.js';
import { createHandoffClient } from '../handoff.js';
import type { CopyInput } from './copy.js';
import { copy } from './copy.js';
import { fitSceneLines } from './storyboard.js';

// T42: the independent questions of one step are all written before handoff mode stops (exit code 5 in the CLI), so
// one round answers them. Same prompts, fingerprints and checks as one question at a time.

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'shipreel-batch-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const requests = async (): Promise<string[]> =>
  (await readdir(dir)).filter((name) => name.endsWith('.request.json')).sort();

const answerAll = async (answer: (request: HandoffRequest) => unknown): Promise<void> => {
  for (const name of await requests()) {
    const request = JSON.parse(await readFile(join(dir, name), 'utf8')) as HandoffRequest;
    await writeFile(
      join(dir, request.answerFile),
      JSON.stringify({ fingerprint: request.fingerprint, answer: answer(request) }),
    );
  }
};

const scene = (id: string, kind: SceneTextScene['kind'], text: string): SceneTextScene => ({
  id,
  kind,
  durationFrames: 45,
  captions: { en: text },
  limits: { captions: { en: 25 } },
});

describe('fitSceneLines in handoff mode (T42)', () => {
  it('asks every over-limit line in one round, then applies the answers', async () => {
    const scenes = [
      scene(
        'showcase-1',
        'showcase',
        'Filters stay exactly as you set them in every export you make',
      ),
      scene('showcase-2', 'showcase', 'Pick the columns you want and the order they come out in'),
      scene('showcase-3', 'showcase', 'Short line'),
      // The brief's own claim is never shortened.
      scene(
        'claim',
        'claim',
        'A claim that is far longer than its scene could ever show on screen',
      ),
    ];
    await expect(fitSceneLines(scenes, createHandoffClient({ dir }), 'en')).rejects.toMatchObject({
      code: 'answer_needed',
    });
    expect(await requests()).toEqual(['shorten-1.request.json', 'shorten-2.request.json']);

    const short: Record<string, string> = {
      'Filters stay exactly as you set them in every export you make': 'Filters kept',
      'Pick the columns you want and the order they come out in': 'Pick columns',
    };
    await answerAll((request) => {
      const part = request.user[0];
      return { text: short[part?.type === 'text' ? part.text : ''] ?? 'x' };
    });
    const fitted = await fitSceneLines(scenes, createHandoffClient({ dir }), 'en');
    expect(fitted.scenes.map((entry) => entry.captions.en)).toEqual([
      'Filters kept',
      'Pick columns',
      'Short line',
      'A claim that is far longer than its scene could ever show on screen',
    ]);
    expect(fitted.calls).toHaveLength(2);
    for (const entry of fitted.scenes.slice(0, 3)) {
      expect(measureReading(entry.captions.en ?? '', entry.durationFrames, 'en').ok).toBe(true);
    }
  });
});

describe('copy in handoff mode (T42)', () => {
  it('asks every locale in one round', async () => {
    const brief = {
      audience: 'developers',
      claim: 'Exports keep your filters',
      cta: { label: 'Try it', url: 'https://acme-demo.test' },
      hooks: {},
      userProvidedFacts: [],
      flags: [],
    } as unknown as Brief;
    const input: CopyInput = {
      kitId: 'k',
      brief,
      updateText: 'Exports now keep filters.',
      platforms: [],
      changelog: true,
      newsletter: false,
      locales: ['en', 'zh-TW'],
    };
    await expect(copy(input, { client: createHandoffClient({ dir }) })).rejects.toMatchObject({
      code: 'answer_needed',
    });
    expect(await requests()).toEqual(['copy-1.request.json', 'copy-2.request.json']);

    await answerAll(() => ({
      social: [],
      changelog: {
        title: 'Exports keep filters',
        paragraphs: ['Your filters now carry into every export.'],
      },
      newsletter: null,
    }));
    const result = await copy(input, { client: createHandoffClient({ dir }) });
    expect(result.data.outputs.map((output) => `${output.kind}:${output.locale}`)).toEqual([
      'changelog:en',
      'changelog:zh-TW',
    ]);
    expect(result.calls.map((call) => call.task)).toEqual(['copy', 'copy']);
  });
});
