import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { BriefFlagReasonSchema } from './brief.js';
import type { LlmCall, RenderRun } from './step-output.js';
import { RenderRunSchema, stepOutputSchema, toStepOutput } from './step-output.js';
import { ProductUnderstandingSchema } from './understanding.js';

const call = (overrides: Partial<LlmCall> = {}): LlmCall => ({
  task: 'analyze',
  role: 'vision',
  model: 'google/gemini-3.8-flash',
  promptVersion: 'v1',
  inputTokens: 12_000,
  outputTokens: 800,
  costUsd: 0.012,
  latencyMs: 9000,
  attempts: 1,
  mocked: false,
  ...overrides,
});

const understanding = {
  summary: 'Reports gain a one-click CSV export.',
  audienceGuess: 'existing_users' as const,
  keyMoments: [],
};

describe('toStepOutput and stepOutputSchema', () => {
  it('records prompt versions, models and usage alongside the data', () => {
    const output = toStepOutput({
      step: 'analyze',
      kitId: 'kit_1',
      createdAt: '2026-10-13T12:00:00.000Z',
      data: understanding,
      llmCalls: [call(), call({ attempts: 2, costUsd: 0.02 })],
    });
    expect(output.promptVersions).toEqual(['analyze/v1']);
    expect(output.models).toEqual(['google/gemini-3.8-flash']);
    expect(output.usage.llmCalls).toHaveLength(2);
    expect(stepOutputSchema(ProductUnderstandingSchema).safeParse(output).success).toBe(true);
  });

  it('carries a template version and render seconds for render steps', () => {
    const output = toStepOutput({
      step: 'render',
      kitId: 'kit_1',
      createdAt: '2026-10-13T12:00:00.000Z',
      data: { files: 3 },
      templateVersion: 'feature-drop@1.0.0',
      renderSeconds: 42.5,
    });
    expect(output).toMatchObject({
      templateVersion: 'feature-drop@1.0.0',
      usage: { renderSeconds: 42.5 },
    });
    expect(output.promptVersions).toEqual([]);
  });

  it('records how the render ran: memory seen, settings chosen, render copies and retries', () => {
    const render: RenderRun = {
      freeMemoryBytes: 1_700_000_000,
      cpuCount: 8,
      concurrency: 1,
      offthreadVideoCacheSizeInBytes: 425_000_000,
      renderCopies: [
        { assetId: 'rec-1', width: 1920, height: 1080, sourceWidth: 3840, sourceHeight: 2160 },
      ],
      retries: [{ file: 'video-16x9-en-abc.mp4', error: 'Compositor error: No frame found' }],
    };
    const output = toStepOutput({
      step: 'render',
      kitId: 'kit_1',
      createdAt: '2026-10-13T12:00:00.000Z',
      data: [],
      renderSeconds: 42.5,
      render,
    });
    expect(output.usage.render).toEqual(render);
    expect(stepOutputSchema(z.array(z.never())).safeParse(output).success).toBe(true);
    expect(RenderRunSchema.safeParse({ ...render, concurrency: 0 }).success).toBe(false);
  });

  it('rejects unknown step names and bad timestamps', () => {
    const schema = stepOutputSchema(ProductUnderstandingSchema);
    const valid = toStepOutput({
      step: 'analyze',
      kitId: 'k',
      createdAt: '2026-10-13T12:00:00.000Z',
      data: understanding,
    });
    expect(schema.safeParse({ ...valid, step: 'ingest' }).success).toBe(false);
    expect(schema.safeParse({ ...valid, createdAt: 'yesterday' }).success).toBe(false);
  });
});

describe('BriefFlagReasonSchema', () => {
  it('covers the guardrail findings that can land on a brief', () => {
    expect(BriefFlagReasonSchema.options).toEqual([
      'unverified_number',
      'comparative',
      'competitor_name',
      'reference_leak',
      'banned_word',
      'simplified_chinese',
      'length',
    ]);
  });
});
