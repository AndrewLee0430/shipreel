import type {
  LlmCall,
  LlmCallSource,
  OutputSelection,
  PlanId,
  RenderedFile,
} from '@shipreel/schema';

// cost.json (CLAUDE.md: record actual cost per kit — tokens, render seconds, storage). Phase 0 renders on the
// founder's machine, so render compute costs nothing in USD (ARCHITECTURE §14.1); only LLM calls are paid.

export interface StepTiming {
  readonly seconds: number;
  /** Loaded from a saved step JSON instead of running (`--from`). */
  readonly reused: boolean;
}

export interface LlmTotals {
  readonly calls: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly usd: number;
}

export interface KitCost {
  readonly kitId: string;
  readonly createdAt: string;
  readonly mockLlm: boolean;
  /**
   * Who answered the AI steps (D48). A kit made in handoff mode (`agent`) is never quoted in EVALS.md numbers
   * (ARCHITECTURE §9.3).
   */
  readonly brain: 'openrouter' | 'agent';
  readonly template: string;
  readonly plan: PlanId;
  readonly selection: OutputSelection;
  /** Wall-clock time of this run, including confirmations. */
  readonly wallSeconds: number;
  /** Wall-clock time of the confirmations (waiting for a human), excluded from `pipelineSeconds`. */
  readonly confirmSeconds: number;
  readonly pipelineSeconds: number;
  readonly steps: Readonly<Record<string, StepTiming>>;
  readonly llm: LlmTotals & {
    readonly models: readonly string[];
    readonly byStep: Readonly<Record<string, LlmTotals>>;
    /** Calls per answer source; agent answers carry no tokens or USD. Calls logged before T41 count as `unknown`. */
    readonly bySource: Readonly<Partial<Record<LlmCallSource | 'unknown', number>>>;
  };
  readonly render: {
    /** Sum of per-file render and encode seconds (reused files count 0). */
    readonly seconds: number;
    readonly files: number;
    readonly reusedFiles: number;
  };
  readonly storage: { readonly outputBytes: number };
  readonly usd: { readonly llm: number; readonly render: number; readonly total: number };
}

const round = (value: number, digits: number): number => {
  const scale = 10 ** digits;
  return Math.round(value * scale) / scale;
};

export function llmTotals(calls: readonly LlmCall[]): LlmTotals {
  return {
    calls: calls.length,
    inputTokens: calls.reduce((sum, call) => sum + call.inputTokens, 0),
    outputTokens: calls.reduce((sum, call) => sum + call.outputTokens, 0),
    usd: round(
      calls.reduce((sum, call) => sum + call.costUsd, 0),
      6,
    ),
  };
}

export function buildCost(options: {
  kitId: string;
  createdAt: string;
  mockLlm: boolean;
  brain?: 'openrouter' | 'agent';
  template: string;
  plan: PlanId;
  selection: OutputSelection;
  wallSeconds: number;
  confirmSeconds: number;
  steps: Readonly<Record<string, StepTiming>>;
  callsByStep: Readonly<Record<string, readonly LlmCall[]>>;
  rendered: readonly RenderedFile[];
  textBytes: number;
}): KitCost {
  const allCalls = Object.values(options.callsByStep).flat();
  const totals = llmTotals(allCalls);
  const outputBytes =
    options.rendered.reduce((sum, file) => sum + file.bytes, 0) + options.textBytes;
  return {
    kitId: options.kitId,
    createdAt: options.createdAt,
    mockLlm: options.mockLlm,
    brain: options.brain ?? 'openrouter',
    template: options.template,
    plan: options.plan,
    selection: options.selection,
    wallSeconds: round(options.wallSeconds, 2),
    confirmSeconds: round(options.confirmSeconds, 2),
    pipelineSeconds: round(options.wallSeconds - options.confirmSeconds, 2),
    steps: Object.fromEntries(
      Object.entries(options.steps).map(([step, timing]) => [
        step,
        { ...timing, seconds: round(timing.seconds, 2) },
      ]),
    ),
    llm: {
      ...totals,
      models: [...new Set(allCalls.map((call) => call.model))],
      byStep: Object.fromEntries(
        Object.entries(options.callsByStep).map(([step, calls]) => [step, llmTotals(calls)]),
      ),
      bySource: allCalls.reduce<Partial<Record<LlmCallSource | 'unknown', number>>>(
        (counts, call) => {
          const source = call.source ?? 'unknown';
          counts[source] = (counts[source] ?? 0) + 1;
          return counts;
        },
        {},
      ),
    },
    render: {
      seconds: round(
        options.rendered.reduce((sum, file) => sum + file.seconds, 0),
        2,
      ),
      files: options.rendered.length,
      reusedFiles: options.rendered.filter((file) => file.reused).length,
    },
    storage: { outputBytes },
    usd: { llm: totals.usd, render: 0, total: totals.usd },
  };
}
