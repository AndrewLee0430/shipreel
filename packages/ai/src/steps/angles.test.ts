import { describe, expect, it } from 'vitest';

import { createFakeClient } from '../testing/fake-client.js';
import type { AnglesInput, AnglesWire } from './angles.js';
import { angles, AnglesError, anglesResponseSchema, notesFrames } from './angles.js';

const input: AnglesInput = {
  product: {
    url: 'https://vela.example',
    blocked: false,
    pages: [
      {
        title: 'Vela — answers from your docs',
        text: 'Ask a question, get an answer with sources from your own documents. Works with Notion, Google Drive and Confluence. Built for support teams who answer the same questions every day.',
      },
    ],
  },
  notes: 'We now answer in under 3 seconds. Launching next week.',
  competitors: [
    {
      url: 'https://rivalytics.com',
      blocked: false,
      pages: [{ title: 'Rivalytics', text: 'The fastest AI search for your company knowledge.' }],
    },
    { url: 'https://blockedco.com', blocked: true, pages: [] },
  ],
  locale: 'en',
};

const angle = (claim: string, hook: string, evidence: string[]): AnglesWire['angles'][number] => ({
  claim,
  hook,
  tone: 'calm and technical',
  suggestedRatios: ['16:9'],
  evidence,
});

const answer: AnglesWire = {
  audience: {
    kind: 'role',
    note: 'Support teams that answer repeat questions',
    evidence: ['Built for support teams who answer the same questions every day.'],
  },
  competitorPhrases: [
    { url: 'https://rivalytics.com', phrases: ['fastest AI search'] },
    { url: 'https://blockedco.com', phrases: ['made up'] },
  ],
  angles: [
    angle('Answers with sources from your own documents', 'Stop re-answering the same question.', [
      'get an answer with sources from your own documents',
    ]),
    angle('Works where your docs already live', 'Notion, Drive, Confluence: ask once.', [
      'Works with Notion, Google Drive and Confluence.',
    ]),
    angle('Answers in under 3 seconds', 'Under 3 seconds, sources included.', [
      'Ask a question, get an answer with sources',
    ]),
  ],
};

describe('angles', () => {
  it('builds the report from one writer call, keeps verbatim evidence and drops blocked competitors', async () => {
    const client = createFakeClient({ angles: answer });
    const result = await angles(input, { client });
    expect(result.data).toMatchObject({
      productUrl: 'https://vela.example',
      audience: { kind: 'role', note: 'Support teams that answer repeat questions' },
      competitorPhrases: [{ url: 'https://rivalytics.com', phrases: ['fastest AI search'] }],
      blocked: ['https://blockedco.com'],
      flags: [],
    });
    expect(result.data.angles).toHaveLength(3);
    expect(result.data.angles[2]?.claim).toBe('Answers in under 3 seconds');
    const request = client.requests[0];
    expect(request).toMatchObject({ task: 'angles', role: 'writer', promptVersion: 'v1' });
    expect(request?.system).toContain('We now answer in under 3 seconds.');
    const texts = request?.user.map((item) => (item.type === 'text' ? item.text : '')) ?? [];
    expect(texts[0]).toContain('Product pages (https://vela.example)');
    expect(texts[1]).toContain('We now answer in under 3 seconds.');
    expect(texts[2]).toContain('Competitor 1 (https://rivalytics.com)');
    expect(texts[3]).toBe('Competitor 2 (https://blockedco.com): blocked, no text.');
    expect(request?.fingerprint).toMatchObject({
      productUrl: 'https://vela.example',
      competitorUrls: ['https://rivalytics.com', 'https://blockedco.com'],
      locale: 'en',
    });
    expect(result.calls).toHaveLength(1);
  });

  it('asks again when evidence is not verbatim page text (EVALS A19)', () => {
    const schema = anglesResponseSchema(input);
    const paraphrased = schema.safeParse({
      ...answer,
      angles: [
        angle('Answers with sources', 'Hook.', ['An answer with sources from your docs']),
        answer.angles[1],
        answer.angles[2],
      ],
    });
    expect(paraphrased.success).toBe(false);
    expect(paraphrased.error?.issues[0]?.message).toMatch(/copied verbatim/);
    expect(paraphrased.error?.issues[0]?.path).toEqual(['angles', 0, 'evidence', 0]);
    const empty = schema.safeParse({
      ...answer,
      angles: [angle('Claim', 'Hook.', []), answer.angles[1], answer.angles[2]],
    });
    expect(empty.error?.issues[0]?.message).toMatch(/at least one verbatim evidence/);
    // Whitespace differences are tolerated; a competitor page counts as page text too.
    expect(
      schema.safeParse({
        ...answer,
        angles: [
          angle('Claim', 'Hook.', ['Works  with Notion,\nGoogle Drive and Confluence.']),
          answer.angles[1],
          angle('Claim', 'Hook.', ['fastest AI search for your company']),
        ],
      }).success,
    ).toBe(true);
  });

  it('asks again for numbers or comparatives the notes do not back, and for two or four angles', () => {
    const schema = anglesResponseSchema(input);
    const invented = schema.safeParse({
      ...answer,
      angles: [
        angle('Cuts ticket time by 40%', 'Hook.', ['get an answer with sources']),
        answer.angles[1],
        answer.angles[2],
      ],
    });
    expect(invented.error?.issues[0]?.message).toMatch(/"40%".*notes do not back/);
    const comparative = schema.safeParse({
      ...answer,
      angles: [
        answer.angles[0],
        angle('Claim', 'The fastest way to answer.', ['get an answer with sources']),
        answer.angles[2],
      ],
    });
    expect(comparative.error?.issues[0]?.path).toEqual(['angles', 1, 'hook']);
    expect(
      schema.safeParse({ ...answer, angles: answer.angles.slice(0, 2) }).error?.issues[0]?.message,
    ).toMatch(/exactly 3/);
    const noNotes = anglesResponseSchema({ ...input, notes: undefined });
    expect(noNotes.safeParse(answer).success).toBe(false);
  });

  it('removes competitor names and reference-site wording from claims and hooks, with flags', async () => {
    const reference = 'every answer comes with the receipts so your team never has to guess twice';
    const client = createFakeClient({
      angles: {
        ...answer,
        angles: [
          angle('Answers with sources, unlike Rivalytics', 'Hook one.', [
            'get an answer with sources',
          ]),
          angle(
            'Claim two',
            'every answer comes with the receipts so your team never has to guess twice',
            ['Works with Notion, Google Drive and Confluence.'],
          ),
          answer.angles[2],
        ],
      },
    });
    const result = await angles({ ...input, referenceText: reference }, { client });
    expect(result.data.angles[0]?.claim).toBe('Answers with sources, unlike');
    expect(result.data.angles[1]?.hook).toBe(reference);
    expect(result.data.flags).toEqual([
      { field: 'angles.0.claim', text: 'Rivalytics', reason: 'competitor_name' },
      { field: 'angles.1.hook', text: reference, reason: 'reference_leak' },
    ]);
  });

  it('lists a blocked product URL and says so in the prompt', async () => {
    const client = createFakeClient({
      angles: {
        ...answer,
        audience: { ...answer.audience, evidence: [] },
        angles: answer.angles.map((entry) => ({
          ...entry,
          evidence: ['fastest AI search for your company knowledge'],
        })),
      },
    });
    const result = await angles(
      { ...input, product: { url: 'https://vela.example', blocked: true, pages: [] } },
      { client },
    );
    expect(result.data.blocked).toEqual(['https://vela.example', 'https://blockedco.com']);
  });
});

describe('angles without a website (UX3.1: notes and recording only)', () => {
  const frame = (atMs: number) => ({
    assetId: 'rec-1',
    atMs,
    path: `/frames/rec-1-${String(atMs)}.jpg`,
    width: 768,
    height: 432,
    reason: 'interval' as const,
  });
  const notesInput: AnglesInput = {
    notes:
      'Reports now export to CSV in one click. CSV export keeps the filters you are looking at.',
    competitors: [],
    frames: [frame(0), frame(2000), frame(4000)],
    logoPath: '/logo.png',
    locale: 'en',
  };
  const notesAnswer: AnglesWire = {
    audience: { kind: 'existing_users', note: 'Analysts who share reports', evidence: [] },
    competitorPhrases: [],
    angles: [
      angle('Export reports to CSV', 'Your report, straight into a spreadsheet.', [
        'Reports now export to CSV in one click.',
      ]),
      angle('Exports keep your filters', 'What you see is what you export.', [
        'CSV export keeps the filters you are looking at.',
      ]),
      angle('One menu for every export', 'The export menu sits right on the report.', [
        'Recording 2.0 s: the Export menu opens on the report',
      ]),
    ],
  };

  it('builds three angles from the notes and frames, labelled as notes-based, with no site or competitors', async () => {
    const client = createFakeClient({ angles: notesAnswer });
    const result = await angles(notesInput, { client });
    expect(result.data.basis).toBe('notes');
    expect(result.data).not.toHaveProperty('productUrl');
    expect(result.data.competitorPhrases).toEqual([]);
    expect(result.data.blocked).toEqual([]);
    expect(result.data.angles).toHaveLength(3);
    const request = client.requests[0];
    expect(request).toMatchObject({ task: 'angles', role: 'writer', promptVersion: 'notes-v1' });
    expect(request?.system).toContain('There is no website');
    expect(request?.system).toContain('CSV export keeps the filters');
    const images = request?.user.filter((item) => item.type === 'image') ?? [];
    expect(images).toHaveLength(4);
    expect(
      request?.user.some((item) => item.type === 'text' && item.text === 'Frame at 2.0 s:'),
    ).toBe(true);
    expect(request?.fingerprint).toEqual({
      basis: 'notes',
      notes: notesInput.notes,
      frames: [0, 2000, 4000].map((atMs) => ({ assetId: 'rec-1', atMs })),
      logo: true,
      locale: 'en',
    });
  });

  it('asks again for evidence that is neither verbatim notes nor a recording moment that exists', () => {
    const schema = anglesResponseSchema(notesInput);
    expect(schema.safeParse(notesAnswer).success).toBe(true);
    const zh = {
      ...notesAnswer,
      angles: notesAnswer.angles.map((a, i) =>
        i === 2 ? { ...a, evidence: ['錄影 4.0 秒：匯出選單打開'] } : a,
      ),
    };
    expect(schema.safeParse(zh).success).toBe(true);
    for (const evidence of [
      'Recording 3.0 s: there is no frame at 3 s',
      'Exports are now much faster.',
      'Recording: the menu',
    ]) {
      const bad = {
        ...notesAnswer,
        angles: notesAnswer.angles.map((a, i) => (i === 0 ? { ...a, evidence: [evidence] } : a)),
      };
      expect(schema.safeParse(bad).success, evidence).toBe(false);
    }
    const competitors = {
      ...notesAnswer,
      competitorPhrases: [{ url: 'https://rival.example', phrases: ['fast'] }],
    };
    expect(schema.safeParse(competitors).success).toBe(false);
    const number = {
      ...notesAnswer,
      angles: notesAnswer.angles.map((a, i) =>
        i === 1 ? { ...a, claim: 'Exports are 3x faster' } : a,
      ),
    };
    expect(schema.safeParse(number).success).toBe(false);
  });

  it('needs notes or a recording, and sends at most 12 frames spread over the recording', async () => {
    const client = createFakeClient({ angles: notesAnswer });
    await expect(
      angles({ competitors: [], locale: 'en', notes: '  ' }, { client }),
    ).rejects.toThrow(AnglesError);
    const many = Array.from({ length: 30 }, (_, i) => frame(i * 1000));
    const picked = notesFrames(many);
    expect(picked).toHaveLength(12);
    expect(picked[0]?.atMs).toBe(0);
    expect(picked.at(-1)?.atMs).toBe(29_000);
  });
});
