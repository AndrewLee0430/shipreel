import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import type { LlmCall } from '@shipreel/schema';
import { z } from 'zod';

import type { LlmClient, LlmRequest, LlmResult } from './client.js';
import { AiError } from './client.js';
import { describeIssues, fingerprintHash, toResponseSchema } from './json-schema.js';
import { parseJsonContent } from './openrouter.js';

// Handoff mode (ARCHITECTURE v1.28 §9.3, D48): ShipReel calls no model. Each question is written to
// `<dir>/<task>-<n>.request.json` for the user's own coding agent, which writes `<task>-<n>.answer.json` and re-runs
// the same command. An answer takes the path an OpenRouter reply takes: the request's Zod schema (strict facts
// included), its D36 fallback after the retries, and then the step's own guardrails. Nothing here trusts the agent.

/** The answer envelope: the request's fingerprint (so a stale answer is never applied) and the JSON itself. */
export const HandoffAnswerSchema = z.object({
  fingerprint: z.string().min(1),
  answer: z.unknown(),
});

/** One attempt counts the first answer; ARCHITECTURE §9 allows 2 retries after it. */
const MAX_ATTEMPTS = 3;

export type HandoffUserPart =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'image'; readonly path: string };

/** What the agent reads: everything the OpenRouter request would carry, with frames as absolute file paths. */
export interface HandoffRequest {
  readonly kind: 'shipreel.handoff.request';
  readonly task: string;
  readonly promptVersion: string;
  /** The model tier the prompt was written for (vision reads the frames). */
  readonly role: string;
  /**
   * The question's number among the task's files (`<task>-<n>`): the first free one when it was first asked. A question
   * asked again (the next run, a retry) finds its files by fingerprint, so a batch of questions keeps its numbers
   * whatever order the run asks them in (T42).
   */
  readonly call: number;
  /** 1 for the first question; a retry after an invalid answer counts up to `maxAttempts`. */
  readonly attempt: number;
  readonly maxAttempts: number;
  /** `fingerprintHash` of the request inputs; copy it into the answer. */
  readonly fingerprint: string;
  readonly answerFile: string;
  readonly instructions: string;
  readonly system: string;
  /** The user message in order: text parts and frames (absolute paths; look at them). */
  readonly user: readonly HandoffUserPart[];
  readonly images: readonly string[];
  readonly schemaName: string;
  /** JSON Schema of `answer` (the wire format; Zod checks more than it states, e.g. lengths and facts). */
  readonly responseSchema: Record<string, unknown>;
  /** Why the previous answer was rejected; null on the first attempt. */
  readonly lastError: string | null;
}

export interface HandoffOptions {
  /** The handoff folder, `<out>/handoff/` for a kit. */
  readonly dir: string;
  readonly onCall?: (call: LlmCall) => void;
}

/** Request and answer file names of a task's question number n. */
export function handoffFiles(task: string, call: number): { request: string; answer: string } {
  const base = `${task}-${String(call)}`;
  return { request: `${base}.request.json`, answer: `${base}.answer.json` };
}

const FILE_NAME = /^(.+)-(\d+)\.(request|answer)(\.[\w-]+)?\.json$/;
const FingerprintOnDiskSchema = z.object({ fingerprint: z.string() });

/**
 * The handoff folder's questions: per task, the numbers in use (any file) and the number of each fingerprint, from the
 * request files first, then from answer files whose request is gone.
 */
async function scanFolder(
  dir: string,
): Promise<Map<string, { numbers: Set<number>; byFingerprint: Map<string, number> }>> {
  const tasks = new Map<string, { numbers: Set<number>; byFingerprint: Map<string, number> }>();
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return tasks;
  }
  const entries = names.flatMap((name) => {
    const match = FILE_NAME.exec(name);
    return match === null
      ? []
      : [{ name, task: match[1] ?? '', n: Number(match[2]), kind: match[3], extra: match[4] }];
  });
  for (const entry of entries) {
    const task = tasks.get(entry.task) ?? { numbers: new Set(), byFingerprint: new Map() };
    tasks.set(entry.task, task);
    task.numbers.add(entry.n);
  }
  // Request files win over answer files: an answer may carry a wrong fingerprint (that one is stale, below).
  for (const kind of ['request', 'answer']) {
    for (const entry of entries.filter((e) => e.kind === kind && e.extra === undefined)) {
      const parsed = FingerprintOnDiskSchema.safeParse(
        parseOrNull(await readText(join(dir, entry.name))),
      );
      const task = tasks.get(entry.task);
      if (
        parsed.success &&
        task !== undefined &&
        !task.byFingerprint.has(parsed.data.fingerprint)
      ) {
        const owned = [...task.byFingerprint.values()].includes(entry.n);
        if (!owned) {
          task.byFingerprint.set(parsed.data.fingerprint, entry.n);
        }
      }
    }
  }
  return tasks;
}

const RequestOnDiskSchema = z.object({
  fingerprint: z.string(),
  attempt: z.int().min(1),
});

async function readText(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, 'utf8');
  } catch {
    return undefined;
  }
}

function parseOrNull(raw: string | undefined): unknown {
  try {
    return raw === undefined ? null : (JSON.parse(raw) as unknown);
  } catch {
    return null;
  }
}

/**
 * The key-free brain (D48): an `LlmClient` that hands every question to the user's agent through files. A missing
 * answer writes the request and throws `AiError('answer_needed')`; the CLI then stops with exit code 5.
 */
export function createHandoffClient(options: HandoffOptions): LlmClient {
  let folder: ReturnType<typeof scanFolder> | undefined;
  /** The question's number: its files' number when the folder has them, else the first number no file uses. */
  const numberOf = async (task: string, fingerprint: string): Promise<number> => {
    folder ??= scanFolder(options.dir);
    const tasks = await folder;
    // Synchronous from here, so questions asked side by side never take the same number.
    const entry = tasks.get(task) ?? {
      numbers: new Set<number>(),
      byFingerprint: new Map<string, number>(),
    };
    tasks.set(task, entry);
    const known = entry.byFingerprint.get(fingerprint);
    if (known !== undefined) {
      return known;
    }
    let n = 1;
    while (entry.numbers.has(n)) {
      n += 1;
    }
    entry.numbers.add(n);
    entry.byFingerprint.set(fingerprint, n);
    return n;
  };
  return {
    async complete<T>(request: LlmRequest<T>): Promise<LlmResult<T>> {
      const fingerprint = fingerprintHash(request.fingerprint);
      const call = await numberOf(request.task, fingerprint);
      const files = handoffFiles(request.task, call);
      const requestPath = join(options.dir, files.request);
      const answerPath = join(options.dir, files.answer);

      const ask = async (attempt: number, lastError: string | null): Promise<never> => {
        const user = request.user.map((part): HandoffUserPart =>
          part.type === 'text'
            ? { type: 'text', text: part.text }
            : { type: 'image', path: resolve(part.path) },
        );
        const body: HandoffRequest = {
          kind: 'shipreel.handoff.request',
          task: request.task,
          promptVersion: request.promptVersion,
          role: request.role,
          call,
          attempt,
          maxAttempts: MAX_ATTEMPTS,
          fingerprint,
          answerFile: files.answer,
          instructions: `Follow "system" and "user" (look at every image path). Write ${files.answer} next to this file as {"fingerprint": "${fingerprint}", "answer": <one JSON value matching responseSchema>}, then re-run the command ShipReel printed.`,
          system: request.system,
          user,
          images: user.flatMap((part) => (part.type === 'image' ? [part.path] : [])),
          schemaName: request.schemaName,
          responseSchema: toResponseSchema(request.schema),
          lastError,
        };
        await mkdir(options.dir, { recursive: true });
        await writeFile(requestPath, `${JSON.stringify(body, null, 2)}\n`);
        throw new AiError(
          'answer_needed',
          `${request.task}: answer needed in ${answerPath} (request ${requestPath})`,
        );
      };

      const onDisk = RequestOnDiskSchema.safeParse(parseOrNull(await readText(requestPath)));
      // The attempt count belongs to this question only: a request file left from other inputs starts again at 1.
      const attempt =
        onDisk.success && onDisk.data.fingerprint === fingerprint ? onDisk.data.attempt : 1;
      const raw = await readText(answerPath);
      if (raw === undefined) {
        return ask(attempt, null);
      }

      let envelope: z.infer<typeof HandoffAnswerSchema> | undefined;
      let problem: string;
      try {
        const parsed = HandoffAnswerSchema.safeParse(parseJsonContent(raw));
        envelope = parsed.success ? parsed.data : undefined;
        problem = parsed.success
          ? ''
          : `The answer file must be {"fingerprint": "${fingerprint}", "answer": <JSON>}:\n${describeIssues(parsed.error)}`;
      } catch {
        problem = 'The answer file is not valid JSON.';
      }
      if (envelope !== undefined && envelope.fingerprint !== fingerprint) {
        // Written for other inputs (an earlier answer or the update text changed): never applied, asked again.
        await rename(
          answerPath,
          join(options.dir, `${files.answer.replace(/\.json$/, '')}.stale.json`),
        );
        return ask(1, null);
      }

      const accept = (data: T): LlmResult<T> => {
        const record: LlmCall = {
          task: request.task,
          role: request.role,
          model: 'agent',
          promptVersion: request.promptVersion,
          inputTokens: 0,
          outputTokens: 0,
          costUsd: 0,
          latencyMs: 0,
          attempts: attempt,
          mocked: false,
          source: 'agent',
        };
        options.onCall?.(record);
        return { data, call: record };
      };
      if (envelope !== undefined) {
        const strict = request.schema.safeParse(envelope.answer);
        if (strict.success) {
          return accept(strict.data);
        }
        problem = describeIssues(strict.error);
      }
      if (attempt < MAX_ATTEMPTS) {
        // A retry is a new question carrying the error (§9: at most 2); the rejected answer is kept beside it.
        await rename(
          answerPath,
          join(
            options.dir,
            `${files.answer.replace(/\.json$/, '')}.rejected-${String(attempt)}.json`,
          ),
        );
        return ask(attempt + 1, problem);
      }
      // D36: after the retries, an answer that only breaks the strict checks is kept when the request allows it.
      const kept =
        envelope === undefined ? undefined : request.fallback?.safeParse(envelope.answer);
      if (kept?.success === true) {
        return accept(kept.data);
      }
      throw new AiError(
        'invalid_output',
        `${request.task}: the agent's answer is still invalid after ${String(MAX_ATTEMPTS - 1)} retries (${answerPath}):\n${problem}\nDelete ${files.request} and ${files.answer} to ask again.`,
      );
    },
  };
}
