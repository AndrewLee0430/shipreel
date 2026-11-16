import type { ResearchCost, ResearchDeps, ResearchOptions } from '@shipreel/cli';
import type { LaunchAngles } from '@shipreel/schema';

import { LOCAL_IDENTITY } from './local';
import { pipeline } from './pipeline';

// In-process Research jobs (PRD v1.8 F-4 Research mode): the page starts `runResearch` in the background, polls
// the snapshot, shows the Launch angles report, and "Use this angle" pre-fills the Quick form.

export type ResearchState = 'running' | 'done' | 'failed';

export interface ResearchSnapshot {
  readonly id: string;
  readonly state: ResearchState;
  readonly step?: 'ingest.url' | 'angles';
  readonly log: readonly string[];
  /** The inputs, so the report page can carry them into the Quick form. */
  readonly inputs: {
    /** Absent for angles from the notes and recording only. */
    readonly productUrl?: string;
    readonly referenceUrl?: string;
    readonly competitorUrls: readonly string[];
    readonly locale: string;
  };
  readonly angles?: LaunchAngles;
  readonly cost?: ResearchCost;
  readonly error?: string;
  readonly startedAt: string;
}

interface ResearchJob {
  readonly id: string;
  readonly options: ResearchOptions;
  readonly startedAt: Date;
  state: ResearchState;
  step?: 'ingest.url' | 'angles';
  readonly log: string[];
  angles?: LaunchAngles;
  cost?: ResearchCost;
  error?: string;
}

export type ResearchJobDeps = Omit<ResearchDeps, 'log' | 'now' | 'onStep'>;
export type ResearchStore = Map<string, ResearchJob>;

const GLOBAL_KEY = '__shipreelResearchByWorkspace';
const globalJobs = globalThis as typeof globalThis & {
  [GLOBAL_KEY]?: Map<string, ResearchStore>;
};

/** The research runs of one workspace (S7-W5); the UX3 founder tool's are the local dev workspace's. */
export function defaultResearchStore(
  workspaceId: string = LOCAL_IDENTITY.workspaceId,
): ResearchStore {
  const all = (globalJobs[GLOBAL_KEY] ??= new Map<string, ResearchStore>());
  let store = all.get(workspaceId);
  if (store === undefined) {
    store = new Map();
    all.set(workspaceId, store);
  }
  return store;
}

/** Forgets a deleted workspace's research runs. */
export function dropResearchStore(workspaceId: string): void {
  globalJobs[GLOBAL_KEY]?.delete(workspaceId);
}

function snapshot(job: ResearchJob): ResearchSnapshot {
  return {
    id: job.id,
    state: job.state,
    ...(job.step === undefined ? {} : { step: job.step }),
    log: [...job.log],
    inputs: {
      ...(job.options.productUrl === undefined ? {} : { productUrl: job.options.productUrl }),
      ...(job.options.referenceUrl === undefined ? {} : { referenceUrl: job.options.referenceUrl }),
      competitorUrls: [...job.options.competitorUrls],
      locale: job.options.locale,
    },
    ...(job.angles === undefined ? {} : { angles: job.angles }),
    ...(job.cost === undefined ? {} : { cost: job.cost }),
    ...(job.error === undefined ? {} : { error: job.error }),
    startedAt: job.startedAt.toISOString(),
  };
}

export function startResearch(
  options: ResearchOptions,
  deps: ResearchJobDeps,
  store: ResearchStore = defaultResearchStore(),
): ResearchSnapshot {
  const job: ResearchJob = {
    id: options.kitId,
    options,
    startedAt: new Date(),
    state: 'running',
    log: [],
  };
  store.set(job.id, job);
  void pipeline()
    .then(async ({ runResearch }) => {
      try {
        const report = await runResearch(options, {
          ...deps,
          log: (line) => {
            job.log.push(line);
          },
          now: () => new Date(),
          onStep: (step) => {
            job.step = step;
          },
        });
        job.angles = report.angles;
        job.cost = report.cost;
        job.state = 'done';
      } catch (error: unknown) {
        job.state = 'failed';
        job.error = error instanceof Error ? error.message : String(error);
        job.log.push(job.error);
      }
    })
    .catch((error: unknown) => {
      job.state = 'failed';
      job.error = error instanceof Error ? error.message : String(error);
    });
  return snapshot(job);
}

export function getResearch(
  id: string,
  store: ResearchStore = defaultResearchStore(),
): ResearchSnapshot | undefined {
  const job = store.get(id);
  return job === undefined ? undefined : snapshot(job);
}
