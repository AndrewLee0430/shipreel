import { appendFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { LlmCall } from '@shipreel/schema';

// The eval spend ledger (EVALS §9.1): one line per LLM call, appended the moment the gateway reports it (onCall), into
// evals/runs/<run>/spend.jsonl. A run that is killed half-way still counts in `pnpm eval cost`.

export const SPEND_FILE = 'spend.jsonl';

export interface SpendEntry {
  readonly at: string;
  readonly task: string;
  readonly role: string;
  readonly model: string;
  readonly usd: number;
  readonly mocked: boolean;
}

/** Collects the calls of the clients it is wired into (`onCall`) once a run folder is open. */
export class SpendLedger {
  private path: string | undefined;
  private readonly now: () => Date;

  constructor(now: () => Date = () => new Date()) {
    this.now = now;
  }

  /** Start writing into `<runDir>/spend.jsonl` (appending to what a resumed run wrote before). */
  open(runDir: string): void {
    this.path = join(runDir, SPEND_FILE);
  }

  /** The gateway's onCall: written synchronously, so nothing is lost when the process dies right after. */
  readonly record = (call: LlmCall): void => {
    if (this.path === undefined) {
      return;
    }
    const entry: SpendEntry = {
      at: this.now().toISOString(),
      task: call.task,
      role: call.role,
      model: call.model,
      usd: call.costUsd,
      mocked: call.mocked,
    };
    appendFileSync(this.path, `${JSON.stringify(entry)}\n`);
  };
}

export async function readSpend(runDir: string): Promise<SpendEntry[]> {
  try {
    return (await readFile(join(runDir, SPEND_FILE), 'utf8'))
      .split('\n')
      .filter((line) => line.trim() !== '')
      .map((line) => JSON.parse(line) as SpendEntry);
  } catch {
    return [];
  }
}
