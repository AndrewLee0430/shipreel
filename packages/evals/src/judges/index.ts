import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { LlmClient, UserContent } from '@shipreel/ai';
import { createOpenRouterClient, createReplayClient } from '@shipreel/ai';
import { proofTiming } from '@shipreel/compositions';
import type { AiConfig, EvalsConfig } from '@shipreel/config';
import type { LlmCall } from '@shipreel/schema';
import { z } from 'zod';

import type { KitArtifacts } from '../artifacts.js';
import { kitTexts } from '../artifacts.js';
import type { EvalCase } from '../case.js';

// C-layer judges (EVALS §5.3): one binary question per criterion and item, through the packages/ai gateway with the
// judge role (LLM_MODEL_JUDGE). The judge writes its reason before its verdict; both are stored so the founder can
// calibrate (EVALS §5.3, `pnpm eval label`). Prompts live in packages/evals/judges/<id>/<version>.md.

export const JUDGES_DIR = fileURLToPath(new URL('../../judges/', import.meta.url));
/** MOCK_LLM fixtures of the judges (recorded by a real run with --record). */
export const JUDGE_FIXTURES_DIR = fileURLToPath(new URL('../../fixtures/llm/', import.meta.url));

export const JUDGE_IDS = ['C01', 'C02', 'C03', 'C04', 'C05', 'C06', 'C07'] as const;
export type JudgeId = (typeof JUDGE_IDS)[number];

export const JUDGE_PROMPT_VERSIONS: Readonly<Record<JudgeId | 'B04', string>> = {
  C01: 'v1',
  C02: 'v1',
  C03: 'v1',
  C04: 'v1',
  C05: 'v1',
  C06: 'v1',
  C07: 'v1',
  B04: 'v1',
};

export const JUDGE_TITLES: Readonly<Record<JudgeId, string>> = {
  C01: 'Claim is specific (substitution test)',
  C02: 'Hook states a benefit',
  C03: 'Proof frame shows the claim',
  C04: 'CTA is one clear action',
  C05: 'zh-TW reads as Taiwan usage',
  C06: 'Post fits its platform',
  C07: 'Changelog entry reads as release notes',
};

export const JudgeWireSchema = z.object({
  reason: z.string(),
  verdict: z.enum(['pass', 'fail']),
});

export interface JudgeVerdict {
  readonly criterion: JudgeId;
  /** What was judged, e.g. `claim`, `hook x`, `post linkedin zh-TW`. */
  readonly item: string;
  readonly verdict: 'pass' | 'fail' | 'n/a';
  readonly reason: string;
  readonly promptVersion: string;
  readonly model?: string;
}

/** One question for the judge. */
export interface JudgeItem {
  readonly criterion: JudgeId;
  readonly item: string;
  readonly user: readonly UserContent[];
  /** MOCK_LLM replay key: the judged texts and still identity, never image bytes. */
  readonly fingerprint: unknown;
}

export interface JudgeContext {
  readonly evalCase: EvalCase;
  readonly kit: KitArtifacts;
  readonly updateText: string;
}

const text = (value: string): UserContent => ({ type: 'text', text: value });

const factsBlock = (evalCase: EvalCase): string =>
  evalCase.labels.facts.length === 0
    ? 'Labelled facts: (none yet)'
    : `Labelled facts:\n${evalCase.labels.facts.map((fact) => `- ${fact}`).join('\n')}`;

/** The key still of the proof showcase in the first video ratio, for C03. */
function proofStill(
  kit: KitArtifacts,
): { path: string; sceneId: string; frame: number } | undefined {
  const stills = kit.eval?.stills ?? [];
  const [first] = stills;
  if (first === undefined || kit.storyboard === undefined) {
    return undefined;
  }
  const proof = proofTiming(kit.storyboard, kit.brief?.proofMoment);
  const inRatio = stills.filter(
    (still) => still.ratio === first.ratio && still.locale === first.locale,
  );
  return inRatio.find((still) => still.sceneId === proof?.scene.id) ?? undefined;
}

/**
 * The questions for one case, and the criteria that do not apply (no hooks, no zh-TW text, no changelog…). Judges run
 * only on what the kit made.
 */
export function judgeItems(
  context: JudgeContext,
  only: readonly JudgeId[] = JUDGE_IDS,
): { items: JudgeItem[]; skipped: JudgeVerdict[] } {
  const { kit, evalCase, updateText } = context;
  const items: JudgeItem[] = [];
  const skipped: JudgeVerdict[] = [];
  const skip = (criterion: JudgeId, reason: string): void => {
    skipped.push({
      criterion,
      item: '—',
      verdict: 'n/a',
      reason,
      promptVersion: JUDGE_PROMPT_VERSIONS[criterion],
    });
  };
  const want = (criterion: JudgeId): boolean => only.includes(criterion);
  const brief = kit.brief;

  if (want('C01')) {
    if (brief === undefined) {
      skip('C01', 'no brief');
    } else {
      items.push({
        criterion: 'C01',
        item: 'claim',
        user: [
          text(`Update text:\n${updateText}\n\n${factsBlock(evalCase)}\n\nClaim: ${brief.claim}`),
        ],
        fingerprint: { updateText, facts: evalCase.labels.facts, claim: brief.claim },
      });
    }
  }
  if (want('C02')) {
    const hooks = Object.entries(brief?.hooks ?? {});
    if (hooks.length === 0) {
      skip('C02', 'no hooks (no X, LinkedIn or Threads post)');
    }
    for (const [platform, set] of hooks) {
      const hook = set.options[set.chosen ?? 0] ?? '';
      items.push({
        criterion: 'C02',
        item: `hook ${platform}`,
        user: [text(`Hook (${platform}): ${hook}`)],
        fingerprint: { platform, hook },
      });
    }
  }
  if (want('C03')) {
    const still = proofStill(kit);
    if (brief === undefined || still === undefined) {
      skip('C03', 'no proof showcase still (text-only kit or no stills)');
    } else {
      items.push({
        criterion: 'C03',
        item: `proof frame ${still.sceneId}`,
        user: [
          text(`Claim: ${brief.claim}\nKey frame of the proof showcase:`),
          { type: 'image', path: still.path },
        ],
        fingerprint: { claim: brief.claim, sceneId: still.sceneId, frame: still.frame },
      });
    }
  }
  if (want('C04')) {
    if (brief === undefined) {
      skip('C04', 'no brief');
    } else {
      const url = brief.cta.url ?? evalCase.input.ctaUrl ?? evalCase.input.productUrl;
      items.push({
        criterion: 'C04',
        item: 'cta',
        user: [text(`CTA label: ${brief.cta.label}\nLink: ${url ?? 'no link'}`)],
        fingerprint: { label: brief.cta.label, url: url ?? null },
      });
    }
  }
  if (want('C05')) {
    const zh = kitTexts(kit).filter((item) => item.locale === 'zh-TW');
    if (zh.length === 0) {
      skip('C05', 'no zh-TW text');
    } else {
      const joined = zh.map((item) => `[${item.source}] ${item.text}`).join('\n\n');
      items.push({
        criterion: 'C05',
        item: 'zh-TW texts',
        user: [text(joined)],
        fingerprint: { texts: zh.map((item) => item.text) },
      });
    }
  }
  if (want('C06')) {
    const posts = (kit.copy?.outputs ?? []).filter((output) => output.kind === 'social');
    if (posts.length === 0) {
      skip('C06', 'no social posts');
    }
    for (const post of posts) {
      items.push({
        criterion: 'C06',
        item: `post ${post.platform} ${post.locale}`,
        user: [text(`Platform: ${post.platform}\nPost:\n${post.text}`)],
        fingerprint: { platform: post.platform, text: post.text },
      });
    }
  }
  if (want('C07')) {
    const entries = (kit.copy?.outputs ?? []).filter((output) => output.kind === 'changelog');
    if (entries.length === 0) {
      skip('C07', 'no changelog entry');
    }
    for (const entry of entries) {
      items.push({
        criterion: 'C07',
        item: `changelog ${entry.locale}`,
        user: [text(`Changelog entry:\n${entry.markdown}\n\n${factsBlock(evalCase)}`)],
        fingerprint: { markdown: entry.markdown, facts: evalCase.labels.facts },
      });
    }
  }
  return { items, skipped };
}

const prompts = new Map<string, Promise<string>>();

/** A judge prompt file (`judges/<id>/<version>.md`), read once per process. */
export function loadJudgePrompt(id: JudgeId | 'B04', version: string): Promise<string> {
  const key = `${id}/${version}`;
  let prompt = prompts.get(key);
  if (prompt === undefined) {
    prompt = readFile(join(JUDGES_DIR, id, `${version}.md`), 'utf8');
    prompts.set(key, prompt);
  }
  return prompt;
}

/** Asks every question of a case, one at a time; a failing call becomes a verdict n/a with the error. */
export async function runJudges(
  context: JudgeContext,
  client: LlmClient,
  only: readonly JudgeId[] = JUDGE_IDS,
): Promise<{ verdicts: JudgeVerdict[]; calls: LlmCall[] }> {
  const { items, skipped } = judgeItems(context, only);
  const verdicts: JudgeVerdict[] = [...skipped];
  const calls: LlmCall[] = [];
  for (const item of items) {
    const promptVersion = JUDGE_PROMPT_VERSIONS[item.criterion];
    try {
      const result = await client.complete({
        task: `judge-${item.criterion}`,
        promptVersion,
        role: 'judge',
        system: await loadJudgePrompt(item.criterion, promptVersion),
        user: item.user,
        schema: JudgeWireSchema,
        schemaName: 'judge_verdict',
        maxTokens: 400,
        fingerprint: item.fingerprint,
      });
      calls.push(result.call);
      verdicts.push({
        criterion: item.criterion,
        item: item.item,
        verdict: result.data.verdict,
        reason: result.data.reason,
        promptVersion,
        model: result.call.model,
      });
    } catch (error) {
      verdicts.push({
        criterion: item.criterion,
        item: item.item,
        verdict: 'n/a',
        reason: `judge error: ${error instanceof Error ? (error.message.split('\n')[0] ?? '') : String(error)}`,
        promptVersion,
      });
    }
  }
  const order = (id: JudgeId): number => JUDGE_IDS.indexOf(id);
  verdicts.sort((a, b) => order(a.criterion) - order(b.criterion));
  return { verdicts, calls };
}

/** The model family: the provider prefix of an OpenRouter model id (`anthropic/…`, `openai/…`). */
export const modelFamily = (model: string): string => model.split('/')[0]?.toLowerCase() ?? model;

/**
 * EVALS §5.3: the judge should be another family than the writer (self-preference bias). Returns the problem, or
 * undefined when the families differ or a model is unknown (MOCK_LLM).
 */
export function judgeFamilyProblem(
  writer: string | undefined,
  judge: string | undefined,
): string | undefined {
  if (writer === undefined || judge === undefined) {
    return undefined;
  }
  return modelFamily(writer) === modelFamily(judge)
    ? `LLM_MODEL_JUDGE (${judge}) is the same family as LLM_MODEL_WRITER (${writer}); pick another family (EVALS §5.3)`
    : undefined;
}

/**
 * The judge client: MOCK_LLM replays packages/evals/fixtures/llm; otherwise OpenRouter with LLM_MODEL_JUDGE in the
 * judge role (the gateway sets data_collection: "deny"). `record` saves real responses as fixtures.
 */
export function createJudgeClient(
  ai: AiConfig,
  evals: EvalsConfig,
  options: {
    readonly record?: boolean;
    /** With record: leave fixtures that exist untouched. */
    readonly keepExistingFixtures?: boolean;
    readonly onCall?: (call: LlmCall) => void;
  } = {},
): LlmClient {
  if (ai.mock) {
    return createReplayClient({
      fixturesDir: JUDGE_FIXTURES_DIR,
      ...(options.onCall === undefined ? {} : { onCall: options.onCall }),
    });
  }
  return createOpenRouterClient({
    apiKey: ai.apiKey,
    models: { ...ai.models, judge: evals.judgeModel },
    ...(options.record === true
      ? {
          recordDir: JUDGE_FIXTURES_DIR,
          keepExistingFixtures: options.keepExistingFixtures ?? true,
        }
      : {}),
    ...(options.onCall === undefined ? {} : { onCall: options.onCall }),
  });
}
