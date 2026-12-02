import { z } from 'zod';

import { IdSchema } from './primitives.js';

// ARCHITECTURE §15.2 #2, EVALS §3: every step's output is saved as JSON with the prompt version, model and
// template version, so any step can be re-run from saved upstream outputs.

/** Fixed step / job names (ARCHITECTURE §5). */
export const StepNameSchema = z.enum([
  'intent',
  'angles',
  'ingest.url',
  'ingest.reference',
  'ingest.upload',
  'analyze',
  'brief',
  'storyboard',
  'render',
  'media.derive',
  'copy',
  'finalize',
]);
export type StepName = z.infer<typeof StepNameSchema>;

export const LlmRoleSchema = z.enum(['vision', 'writer', 'cheap', 'judge']);
export type LlmRole = z.infer<typeof LlmRoleSchema>;

export const LlmCallSourceSchema = z.enum(['openrouter', 'mock', 'agent']);
export type LlmCallSource = z.infer<typeof LlmCallSourceSchema>;

/** One LLM call as logged by the gateway (ARCHITECTURE §9: model, prompt version, tokens, USD, latency). */
export const LlmCallSchema = z.object({
  task: z.string().min(1),
  role: LlmRoleSchema,
  model: z.string().min(1),
  promptVersion: z.string().min(1),
  inputTokens: z.int().min(0),
  outputTokens: z.int().min(0),
  costUsd: z.number().min(0),
  latencyMs: z.int().min(0),
  /** 1 + validation retries (at most 3). */
  attempts: z.int().min(1),
  /** True when replayed from a recorded fixture (MOCK_LLM). */
  mocked: z.boolean(),
  /**
   * Who answered (D48): OpenRouter, a recorded fixture, or the user's own agent in handoff mode (ARCHITECTURE §9.3;
   * no tokens or USD). Absent in step files saved before T41.
   */
  source: LlmCallSourceSchema.optional(),
});
export type LlmCall = z.infer<typeof LlmCallSchema>;

/**
 * How a render step ran: the memory and CPUs it saw, the Remotion settings it chose from them, the
 * downscaled footage copies videos rendered from, and the outputs retried after a compositor frame error.
 */
export const RenderRunSchema = z.object({
  freeMemoryBytes: z.int().min(0),
  cpuCount: z.int().positive(),
  concurrency: z.int().positive(),
  offthreadVideoCacheSizeInBytes: z.int().positive(),
  renderCopies: z.array(
    z.object({
      assetId: IdSchema,
      width: z.int().positive(),
      height: z.int().positive(),
      sourceWidth: z.int().positive(),
      sourceHeight: z.int().positive(),
    }),
  ),
  retries: z.array(z.object({ file: z.string().min(1), error: z.string() })),
});
export type RenderRun = z.infer<typeof RenderRunSchema>;

export const StepUsageSchema = z.object({
  llmCalls: z.array(LlmCallSchema),
  /** Wall-clock seconds spent rendering (Remotion or ffmpeg), when the step renders. */
  renderSeconds: z.number().min(0).optional(),
  /** Render settings and retries, for steps that run Remotion. */
  render: RenderRunSchema.optional(),
});
export type StepUsage = z.infer<typeof StepUsageSchema>;

/** Envelope for one saved step output, generic over the step's data schema. */
export function stepOutputSchema<T extends z.ZodType>(data: T) {
  return z.object({
    step: StepNameSchema,
    kitId: IdSchema,
    createdAt: z.iso.datetime(),
    /** Prompt version(s) used, e.g. "brief/v1". Absent for steps without an LLM. */
    promptVersions: z.array(z.string().min(1)),
    /** Model id(s) used. */
    models: z.array(z.string().min(1)),
    /** Template version, for storyboard and render steps. */
    templateVersion: z.string().min(1).optional(),
    usage: StepUsageSchema,
    data,
  });
}

export type StepOutput<T> = Omit<z.infer<ReturnType<typeof stepOutputSchema>>, 'data'> & {
  data: T;
};

/** Builds an envelope from a step result. `createdAt` is passed in so steps stay deterministic. */
export function toStepOutput<T>(options: {
  step: StepName;
  kitId: string;
  createdAt: string;
  data: T;
  llmCalls?: readonly LlmCall[];
  renderSeconds?: number;
  render?: RenderRun;
  templateVersion?: string;
}): StepOutput<T> {
  const calls = [...(options.llmCalls ?? [])];
  return {
    step: options.step,
    kitId: options.kitId,
    createdAt: options.createdAt,
    promptVersions: [...new Set(calls.map((call) => `${call.task}/${call.promptVersion}`))],
    models: [...new Set(calls.map((call) => call.model))],
    ...(options.templateVersion === undefined ? {} : { templateVersion: options.templateVersion }),
    usage: {
      llmCalls: calls,
      ...(options.renderSeconds === undefined ? {} : { renderSeconds: options.renderSeconds }),
      ...(options.render === undefined ? {} : { render: options.render }),
    },
    data: options.data,
  };
}
