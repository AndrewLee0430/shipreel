import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { KeyMoment, ProductUnderstanding } from '@shipreel/schema';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { HandoffRequest } from '../handoff.js';
import { createHandoffClient } from '../handoff.js';
import { createOpenRouterClient } from '../openrouter.js';
import type { BriefInput } from './brief.js';
import { brief, briefResponseSchema } from './brief.js';
import { changelogProofFits } from './changelog.js';

// BACKLOG B12: a changelog storyboard (v3) ends on the brief's proof moment after at least one other moment, in
// recording order, so a brief whose proof is the earliest moment is sent back with the reason, by either brain.

const moment = (assetId: string, atMs: number, reason: string): KeyMoment => ({
  assetId,
  atMs,
  box: [0.6, 0.1, 0.3, 0.2],
  reason,
});

const understanding: ProductUnderstanding = {
  summary: 'Reports gain an Export menu with one-click CSV export.',
  audienceGuess: 'existing_users',
  keyMoments: [
    moment('rec_1', 2000, 'Export menu opens'),
    moment('rec_1', 4000, 'Export dialog'),
    moment('rec_1', 6000, 'Download toast'),
  ],
};

const input: BriefInput = {
  understanding,
  updateText: 'Reports now export to CSV in one click.',
  hookPlatforms: ['x'],
  locale: 'en',
  userProvidedFacts: [],
  ctaUrl: 'https://acme.example/reports',
};
const changelog: BriefInput = { ...input, changelogProof: true };

const answer = (proofMomentIndex: number | null) => ({
  audience: 'existing_users',
  audienceNote: null,
  claim: 'Export any report to CSV in one click',
  proofMomentIndex,
  ctaLabel: 'Try the export',
  hooks: [{ platform: 'x', options: ['CSV export is here.', 'One click.', 'Filters kept.'] }],
});

const RULE = /changelog template.*recording order.*ends on the proof moment/;

describe('changelogProofFits', () => {
  const [first, second, third] = understanding.keyMoments as [KeyMoment, KeyMoment, KeyMoment];

  it('rejects the earliest moment of a single recording, accepts any later one', () => {
    expect(changelogProofFits(understanding.keyMoments, first)).toBe(false);
    expect(changelogProofFits(understanding.keyMoments, second)).toBe(true);
    expect(changelogProofFits(understanding.keyMoments, third)).toBe(true);
  });

  it('accepts the earliest moment when another asset can play before it, or with one moment only', () => {
    const shot = moment('shot_1', 9000, 'Settings screenshot');
    expect(changelogProofFits([first, second, shot], first)).toBe(true);
    expect(changelogProofFits([first], first)).toBe(true);
    // A moment at the same time may play before it (time order is not strict).
    expect(changelogProofFits([first, { ...second, atMs: first.atMs }], first)).toBe(true);
  });
});

describe('brief: changelog proof moment (B12)', () => {
  it('names the rule and the moments to pick instead; null and later moments pass', () => {
    const schema = briefResponseSchema(changelog);
    const parsed = schema.safeParse(answer(0));
    expect(parsed.success).toBe(false);
    const issue = parsed.error?.issues[0];
    expect(issue?.path).toEqual(['proofMomentIndex']);
    expect(issue?.message).toMatch(RULE);
    expect(issue?.message).toMatch(/Pick a later key moment as the proof: 1, 2$/);
    expect(schema.safeParse(answer(1)).success).toBe(true);
    expect(schema.safeParse(answer(null)).success).toBe(true);
  });

  it('a feature-drop kit takes the same brief', () => {
    expect(briefResponseSchema(input).safeParse(answer(0)).success).toBe(true);
  });

  it('the D36 fallback keeps the check: no changelog storyboard could follow', () => {
    const strict = { ...changelog, strictFacts: true, flagAfterRetries: true };
    // brief() builds the fallback as the schema without strict facts; the proof check stays in it.
    expect(
      briefResponseSchema({ ...strict, strictFacts: false }).safeParse(answer(0)).success,
    ).toBe(false);
  });
});

describe('brief: B12 through each brain', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'shipreel-b12-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('handoff: a proof at the first moment is rejected and the rewritten request carries the rule as lastError', async () => {
    const client = createHandoffClient({ dir });
    await expect(brief(changelog, { client })).rejects.toMatchObject({ code: 'answer_needed' });
    const path = join(dir, 'brief-1.request.json');
    const first = JSON.parse(await readFile(path, 'utf8')) as HandoffRequest;
    const write = (value: unknown) =>
      writeFile(
        join(dir, first.answerFile),
        JSON.stringify({ fingerprint: first.fingerprint, answer: value }),
      );

    await write(answer(0));
    await expect(brief(changelog, { client })).rejects.toMatchObject({ code: 'answer_needed' });
    const again = JSON.parse(await readFile(path, 'utf8')) as HandoffRequest;
    expect(again.attempt).toBe(2);
    expect(again.lastError).toMatch(/proofMomentIndex/);
    expect(again.lastError).toMatch(RULE);
    expect(again.lastError).toMatch(/1, 2/);
    // The question itself is unchanged (same fingerprint, same prompt): only the answer's check differs.
    expect(again.fingerprint).toBe(first.fingerprint);
    expect(again.system).toBe(first.system);
    expect(await readdir(dir)).toContain('brief-1.answer.rejected-1.json');

    await write(answer(2));
    const result = await brief(changelog, { client });
    expect(result.data.proofMoment).toEqual(understanding.keyMoments[2]);
    expect(result.calls[0]).toMatchObject({ source: 'agent', attempts: 2 });
  });

  it('handoff: the same answer passes for a feature-drop kit', async () => {
    const client = createHandoffClient({ dir });
    await expect(brief(input, { client })).rejects.toMatchObject({ code: 'answer_needed' });
    const request = JSON.parse(
      await readFile(join(dir, 'brief-1.request.json'), 'utf8'),
    ) as HandoffRequest;
    await writeFile(
      join(dir, request.answerFile),
      JSON.stringify({ fingerprint: request.fingerprint, answer: answer(0) }),
    );
    const result = await brief(input, { client });
    expect(result.data.proofMoment).toEqual(understanding.keyMoments[0]);
  });

  it('OpenRouter: the retry carries the rule and the model recovers', async () => {
    const bodies: { messages: { role: string; content: unknown }[] }[] = [];
    const replies = [answer(0), answer(1)];
    const fetchImpl: typeof fetch = (_url, init) => {
      bodies.push(JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as never);
      return Promise.resolve(
        new Response(
          JSON.stringify({
            model: 'w/model',
            choices: [
              { finish_reason: 'stop', message: { content: JSON.stringify(replies.shift()) } },
            ],
            usage: { prompt_tokens: 100, completion_tokens: 20, cost: 0.001 },
          }),
          { status: 200 },
        ),
      );
    };
    const client = createOpenRouterClient({
      apiKey: 'k',
      models: { vision: 'v/model', writer: 'w/model', cheap: 'c/model', judge: undefined },
      fetchImpl,
      sleep: () => Promise.resolve(),
    });
    const result = await brief(changelog, { client });
    expect(result.data.proofMoment).toEqual(understanding.keyMoments[1]);
    expect(result.calls[0]?.attempts).toBe(2);
    const retry = bodies[1]?.messages.at(-1)?.content;
    expect(typeof retry === 'string' ? retry : '').toMatch(RULE);
  });
});
