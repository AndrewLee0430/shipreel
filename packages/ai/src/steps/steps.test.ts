import type { Frame, ProductUnderstanding } from '@shipreel/schema';
import { describe, expect, it } from 'vitest';

import { createFakeClient } from '../testing/fake-client.js';
import { analyze, analyzeResponseSchema } from './analyze.js';
import type { BriefInput } from './brief.js';
import { brief, briefResponseSchema } from './brief.js';
import { toBox } from './common.js';

const frames: Frame[] = [0, 2000, 4000, 6000].map((atMs, index) => ({
  assetId: 'rec_1',
  atMs,
  path: `frame-${String(index)}.jpg`,
  width: 768,
  height: 432,
  reason: 'interval',
}));

const moment = (frameIndex: number, reason: string) => ({
  frameIndex,
  box: { x: 0.6, y: 0.1, w: 0.3, h: 0.2 },
  reason,
});

const analyzeAnswer = {
  summary: 'Reports gain an Export menu with one-click CSV export.',
  audienceGuess: 'existing_users',
  keyMoments: [
    moment(3, 'Download toast'),
    moment(1, 'Export menu opens'),
    moment(2, 'Export dialog'),
  ],
};

describe('toBox', () => {
  it('clamps wire boxes inside the frame', () => {
    expect(toBox({ x: 0.5, y: 0.5, w: 0.7, h: 0.2 })).toEqual([0.5, 0.5, 0.5, 0.2]);
    expect(toBox({ x: -0.1, y: 1.2, w: 0.3, h: 0.3 })).toEqual([0, 1, 0.3, 0]);
    expect(toBox({ x: 0.33335, y: 0, w: 0.66665, h: 1 })).toEqual([0.3334, 0, 0.6666, 1]);
  });
});

describe('analyze', () => {
  it('resolves frame indexes to asset times, sorts moments and clamps boxes', async () => {
    const client = createFakeClient({ analyze: analyzeAnswer });
    const result = await analyze({ updateText: 'CSV export', frames, locale: 'en' }, { client });
    expect(result.data.keyMoments.map((m) => [m.assetId, m.atMs, m.reason])).toEqual([
      ['rec_1', 2000, 'Export menu opens'],
      ['rec_1', 4000, 'Export dialog'],
      ['rec_1', 6000, 'Download toast'],
    ]);
    const request = client.requests[0];
    expect(request).toMatchObject({ task: 'analyze', role: 'vision', promptVersion: 'v1' });
    expect(request?.system).toContain('pick 3 to 5 moments');
    expect(request?.user.filter((item) => item.type === 'image')).toHaveLength(4);
    expect(request?.fingerprint).toEqual({
      updateText: 'CSV export',
      pageText: null,
      frames: frames.map(({ assetId, atMs }) => ({ assetId, atMs })),
      locale: 'en',
    });
    expect(result.calls).toHaveLength(1);
  });

  it('returns no key moments for a text-only (L0) kit', async () => {
    const client = createFakeClient({ analyze: analyzeAnswer });
    const result = await analyze(
      { updateText: 'CSV export', frames: [], locale: 'zh-TW' },
      { client },
    );
    expect(result.data.keyMoments).toEqual([]);
    expect(client.requests[0]?.system).toContain('return an empty list');
    expect(client.requests[0]?.system).toContain('Traditional Chinese');
  });

  it('rejects unknown frame indexes and fewer than 3 moments, so the gateway retries', () => {
    const schema = analyzeResponseSchema(frames);
    const unknown = schema.safeParse({
      ...analyzeAnswer,
      keyMoments: [moment(9, 'x'), moment(1, 'y'), moment(2, 'z')],
    });
    expect(unknown.success).toBe(false);
    expect(unknown.error?.issues[0]?.message).toMatch(/frameIndex 9 does not exist/);
    expect(
      schema.safeParse({ ...analyzeAnswer, keyMoments: [moment(1, 'x'), moment(2, 'y')] }).success,
    ).toBe(false);
  });
});

const understanding: ProductUnderstanding = {
  summary: 'Reports gain an Export menu with one-click CSV export.',
  audienceGuess: 'existing_users',
  keyMoments: [
    { assetId: 'rec_1', atMs: 2000, box: [0.6, 0.1, 0.3, 0.2], reason: 'Export menu opens' },
    { assetId: 'rec_1', atMs: 4000, box: [0.3, 0.3, 0.4, 0.4], reason: 'Export dialog' },
    { assetId: 'rec_1', atMs: 6000, box: [0.7, 0.8, 0.25, 0.15], reason: 'Download toast' },
  ],
};

const briefInput: BriefInput = {
  understanding,
  updateText: 'Reports now export to CSV in one click. Exports handle up to 100,000 rows.',
  hookPlatforms: ['x', 'linkedin'],
  locale: 'en',
  userProvidedFacts: ['Exports handle up to 100,000 rows per report.'],
  ctaUrl: 'https://acme.example/reports',
};

const briefAnswer = {
  audience: 'existing_users',
  audienceNote: null,
  claim: 'Export any report to CSV in one click',
  proofMomentIndex: 1,
  ctaLabel: 'Try the export',
  hooks: [
    {
      platform: 'x',
      options: [
        'CSV export is here.',
        'Export reports in one click.',
        'Up to 100,000 rows per export.',
      ],
    },
    {
      platform: 'linkedin',
      options: [
        'Report data to a spreadsheet in one step.',
        'Filters stay in the file.',
        'Column names become headers.',
      ],
    },
  ],
};

describe('brief', () => {
  it('assembles the canonical Brief: proof moment by index, CTA URL and facts from the input', async () => {
    const client = createFakeClient({ brief: briefAnswer });
    const result = await brief(briefInput, { client });
    expect(result.data).toMatchObject({
      audience: 'existing_users',
      claim: 'Export any report to CSV in one click',
      proofMoment: understanding.keyMoments[1],
      cta: { label: 'Try the export', url: 'https://acme.example/reports' },
      userProvidedFacts: briefInput.userProvidedFacts,
      flags: [],
    });
    expect(result.data.hooks.x?.options).toHaveLength(3);
    expect(result.data).not.toHaveProperty('audienceNote');
    const request = client.requests[0];
    expect(request).toMatchObject({ task: 'brief', role: 'writer' });
    expect(request?.system).toContain('- Exports handle up to 100,000 rows per report.');
    expect(request?.system).toContain('x, linkedin');
  });

  it('flags unverified numbers and comparatives, removes competitor names and reference leaks', async () => {
    const reference = 'every pane folds away until you need it so nothing distracts you';
    const client = createFakeClient({
      brief: {
        ...briefAnswer,
        claim: 'Export reports 2x faster than Rivalytics',
        hooks: [
          {
            platform: 'x',
            options: [
              '40% less clicking.',
              'every pane folds away until you need it so exports stay tidy',
              'CSV is here.',
            ],
          },
          briefAnswer.hooks[1],
        ],
      },
    });
    const result = await brief(
      { ...briefInput, competitorUrls: ['https://rivalytics.com'], referenceText: reference },
      { client },
    );
    expect(result.data.claim).toBe('Export reports 2x faster than');
    expect(result.data.hooks.x?.options[1]).toBe('exports stay tidy');
    expect(result.data.flags).toEqual([
      { field: 'claim', text: 'Rivalytics', reason: 'competitor_name' },
      { field: 'claim', text: '2x', reason: 'comparative' },
      { field: 'claim', text: 'faster', reason: 'comparative' },
      { field: 'hooks.x.0', text: '40%', reason: 'unverified_number' },
      {
        field: 'hooks.x.1',
        text: 'every pane folds away until you need it so',
        reason: 'reference_leak',
      },
    ]);
  });

  it('rejects missing platforms, wrong option counts, long claims and bad proof indexes', () => {
    const schema = briefResponseSchema(briefInput);
    const firstHook = briefAnswer.hooks[0];
    expect(
      schema.safeParse({ ...briefAnswer, hooks: firstHook === undefined ? [] : [firstHook] }).error
        ?.issues[0]?.message,
    ).toMatch(/missing for: linkedin/);
    const twoOptions = [{ platform: 'x', options: ['a', 'b'] }, briefAnswer.hooks[1]];
    expect(
      schema.safeParse({ ...briefAnswer, hooks: twoOptions }).error?.issues[0]?.message,
    ).toMatch(/exactly 3/);
    const long = schema.safeParse({
      ...briefAnswer,
      claim: 'one two three four five six seven eight nine ten eleven',
    });
    expect(long.error?.issues[0]?.message).toMatch(/11 words; the limit is 10/);
    expect(
      schema.safeParse({ ...briefAnswer, proofMomentIndex: 7 }).error?.issues[0]?.message,
    ).toMatch(/proofMomentIndex/);
    expect(
      schema.safeParse({
        ...briefAnswer,
        hooks: [...briefAnswer.hooks, { platform: 'threads', options: ['a', 'b', 'c'] }],
      }).success,
    ).toBe(false);
  });

  it('strictFacts: a claim or hook with an unbacked number is invalid, so the gateway asks again', () => {
    const strict = briefResponseSchema({ ...briefInput, strictFacts: true });
    expect(strict.safeParse(briefAnswer).success).toBe(true);
    const claim = strict.safeParse({ ...briefAnswer, claim: 'Export reports 2x faster' });
    expect(claim.success).toBe(false);
    expect(claim.error?.issues[0]?.message).toMatch(/claim states "2x", "faster"/);
    const hook = strict.safeParse({
      ...briefAnswer,
      hooks: [
        { platform: 'x', options: ['CSV is here.', '40% less clicking.', 'Done.'] },
        briefAnswer.hooks[1],
      ],
    });
    expect(hook.error?.issues[0]?.path).toEqual(['hooks', 0, 'options', 1]);
    // Without strictFacts the same answer passes and is flagged afterwards.
    expect(
      briefResponseSchema(briefInput).safeParse({
        ...briefAnswer,
        claim: 'Export reports 2x faster',
      }).success,
    ).toBe(true);
  });

  it('D36: on the preview path a claim still unbacked after the retries is kept and flagged; otherwise it fails', async () => {
    const unbacked = { ...briefAnswer, claim: 'Export reports 2x faster' };
    await expect(
      brief(
        { ...briefInput, strictFacts: true },
        { client: createFakeClient({ brief: unbacked }) },
      ),
    ).rejects.toMatchObject({ code: 'invalid_output' });
    const kept = await brief(
      { ...briefInput, strictFacts: true, flagAfterRetries: true },
      { client: createFakeClient({ brief: unbacked }) },
    );
    expect(kept.data.claim).toBe('Export reports 2x faster');
    expect(
      kept.data.flags.filter((flag) => flag.field === 'claim').map((flag) => flag.text),
    ).toEqual(['2x', 'faster']);
    // Without strictFacts there are no retries to run out, so nothing changes.
    const client = createFakeClient({ brief: briefAnswer });
    await brief({ ...briefInput, flagAfterRetries: true }, { client });
    expect(client.requests[0]?.fallback).toBeUndefined();
  });

  it('appends tone hints to the tone line and keys the fixture on them only when present', async () => {
    const plain = createFakeClient({ brief: briefAnswer });
    await brief(briefInput, { client: plain });
    expect(plain.requests[0]?.fingerprint).not.toHaveProperty('toneHints');
    const hinted = createFakeClient({ brief: briefAnswer });
    await brief({ ...briefInput, toneHints: ['X style', ' punchy '] }, { client: hinted });
    expect(hinted.requests[0]?.system).toContain('The user asked for: X style; punchy.');
    expect(hinted.requests[0]?.fingerprint).toMatchObject({ toneHints: ['X style', ' punchy '] });
  });

  describe('a kit started from an angle (T30)', () => {
    const angle = {
      source: 'research-1#2',
      claim: 'Reports export to CSV in one click',
      hook: 'Your report, now a spreadsheet.',
      tone: 'calm and practical',
    };

    it('uses the angle claim verbatim and its hook as option 1 of every platform; options 2–3 stay generated', async () => {
      const client = createFakeClient({
        brief: {
          ...briefAnswer,
          hooks: [
            {
              platform: 'x',
              // The model may echo the fixed hook; it is not kept twice.
              options: ['Your report, now a spreadsheet', 'CSV export is here.', 'One click.'],
            },
            briefAnswer.hooks[1],
          ],
        },
      });
      const result = await brief({ ...briefInput, angle }, { client });
      expect(result.data.claim).toBe(angle.claim);
      expect(result.data.hooks.x?.options).toEqual([
        angle.hook,
        'CSV export is here.',
        'One click.',
      ]);
      expect(result.data.hooks.linkedin?.options).toEqual([
        angle.hook,
        'Report data to a spreadsheet in one step.',
        'Filters stay in the file.',
      ]);
      expect(result.data.flags).toEqual([]);
      expect(result.angle).toEqual({ ...angle, claimUse: 'verbatim' });
      const request = client.requests[0];
      expect(request?.system).toContain('The user asked for: calm and practical.');
      const text = request?.user.map((part) => (part.type === 'text' ? part.text : '')).join('\n');
      expect(text).toContain(`Claim (fixed; return it unchanged as "claim"): ${angle.claim}`);
      expect(text).toContain(`Hook (fixed as option 1 of every platform): ${angle.hook}`);
      // Keyed on the angle's text, never on its source (a research id differs between runs).
      expect(request?.fingerprint).toMatchObject({
        angle: { claim: angle.claim, hook: angle.hook, tone: angle.tone },
      });
      expect(JSON.stringify(request?.fingerprint)).not.toContain(angle.source);
    });

    it('writes its own claim from an over-limit angle claim and records why', async () => {
      const long = {
        ...angle,
        claim: 'Every report you build now exports to a CSV file in one single click',
      };
      const client = createFakeClient({ brief: briefAnswer });
      const result = await brief({ ...briefInput, angle: long }, { client });
      expect(result.data.claim).toBe(briefAnswer.claim);
      expect(result.angle).toEqual({
        ...long,
        claimUse: 'rewritten',
        reason: "The angle's claim is 14 words; the limit is 10 words (PRD F-4)",
      });
      const text = client.requests[0]?.user
        .map((part) => (part.type === 'text' ? part.text : ''))
        .join('\n');
      expect(text).toContain(`Claim idea: ${long.claim}`);
      expect(text).toContain('14 words; the limit is 10 words. Write a claim within the limit');
      // zh-TW counts characters: 16 Han characters are over the 15-character limit.
      const zh = await brief(
        {
          ...briefInput,
          locale: 'zh-TW',
          angle: { ...angle, claim: '每一份報表現在都能一鍵匯出成試算表檔' },
        },
        { client: createFakeClient({ brief: briefAnswer }) },
      );
      expect(zh.angle).toMatchObject({ claimUse: 'rewritten' });
      expect(zh.angle?.reason).toMatch(/characters; the limit is 15 characters/);
    });

    it('needs two generated openings besides the angle hook, so the gateway asks again', () => {
      const schema = briefResponseSchema({ ...briefInput, angle });
      const echoed = schema.safeParse({
        ...briefAnswer,
        hooks: [
          { platform: 'x', options: [angle.hook, `${angle.hook}!`, 'CSV is here.'] },
          briefAnswer.hooks[1],
        ],
      });
      expect(echoed.error?.issues[0]?.message).toMatch(/2 openings other than the angle's hook/);
    });

    it('keeps an unbacked number of the angle flagged: never a fact, never retried away (D36)', async () => {
      const numbered = {
        ...angle,
        claim: 'Reports export 2x faster now',
        hook: '40% fewer clicks per export.',
      };
      // The preview path: the strict retries skip the angle's own text, the guardrails flag it, the preview pauses.
      const client = createFakeClient({ brief: briefAnswer });
      const kept = await brief(
        { ...briefInput, angle: numbered, strictFacts: true, flagAfterRetries: true },
        { client },
      );
      expect(client.requests).toHaveLength(1);
      expect(kept.data.claim).toBe(numbered.claim);
      expect(kept.data.userProvidedFacts).toEqual(briefInput.userProvidedFacts);
      expect(kept.data.flags).toEqual([
        { field: 'claim', text: '2x', reason: 'comparative' },
        { field: 'claim', text: 'faster', reason: 'comparative' },
        { field: 'hooks.x.0', text: '40%', reason: 'unverified_number' },
        { field: 'hooks.linkedin.0', text: '40%', reason: 'unverified_number' },
      ]);
      // The schema itself accepts the angle's text under strict facts: only the model's own lines are retried.
      expect(
        briefResponseSchema({ ...briefInput, angle: numbered, strictFacts: true }).safeParse(
          briefAnswer,
        ).success,
      ).toBe(true);
      // Autopilot without a preview fails, as for any unbacked claim (D36), before spending a call.
      const autopilot = createFakeClient({ brief: briefAnswer });
      await expect(
        brief({ ...briefInput, angle: numbered, strictFacts: true }, { client: autopilot }),
      ).rejects.toMatchObject({
        code: 'invalid_output',
        message: /angle's claim states "2x", "faster"/,
      });
      expect(autopilot.requests).toHaveLength(0);
    });

    it('leaves the request of a kit without an angle as it was', async () => {
      const client = createFakeClient({ brief: briefAnswer });
      const result = await brief(briefInput, { client });
      expect(client.requests[0]?.fingerprint).not.toHaveProperty('angle');
      expect(client.requests[0]?.user).toHaveLength(2);
      expect(result.angle).toBeUndefined();
    });
  });

  it('keeps an audience note for role briefs', () => {
    const parsed = briefResponseSchema(briefInput).parse({
      ...briefAnswer,
      audience: 'role',
      audienceNote: 'Finance analysts',
    });
    expect(parsed.audienceNote).toBe('Finance analysts');
  });
});
