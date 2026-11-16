import type { KitEdits, KitOptions, ResearchOptions } from '@shipreel/cli';
import type { Intent, LlmCall } from '@shipreel/schema';
import { IntentEditsSchema } from '@shipreel/schema';

import type { JobDeps, JobMusic, JobSnapshot, JobStore } from './jobs';
import { applyEdits, getJob, kitNotesSource, startJob } from './jobs';
import { pipeline } from './pipeline';
import type { ResearchJobDeps, ResearchSnapshot } from './research';
import { competitorsIn, linesOf, text } from './form';
import type { NotesSource, TurnInputs } from './form';

// One thread turn, server side (UX3 Steps 3–6): route it, then do the one thing it asks for. The router runs only
// for a "create" action with text; follow-up chips ("edit") and "Find angles" are explicit and need no model.
// "Find angles" without a website (UX3.1) reads the turn's text or the last kit's notes, and the recording attached
// to the turn or the last kit's frames; with nothing to read at all it asks for the website.

export type TurnResult =
  | { readonly kind: 'create'; readonly intent?: Intent; readonly job: JobSnapshot }
  | {
      readonly kind: 'edit';
      readonly intent?: Intent;
      readonly kitId: string;
      readonly edit: KitEdits;
      /** The edit's record in the job (each thread turn follows its own edit). */
      readonly editId: string;
      /** For a music edit: the track it picked, or why it kept the current one. */
      readonly music?: JobMusic;
    }
  | { readonly kind: 'angles'; readonly intent?: Intent; readonly research: ResearchSnapshot }
  | {
      readonly kind: 'ask';
      readonly intent?: Intent;
      readonly question: 'what' | 'no_kit' | 'no_site';
    };

export interface TurnDeps {
  readonly outRoot: string;
  readonly kitDeps: (options: Pick<KitOptions, 'productUrl' | 'referenceUrl'>) => Promise<JobDeps>;
  readonly researchDeps: (options: ResearchOptions) => Promise<ResearchJobDeps>;
  readonly turnInputs: (form: FormData) => TurnInputs;
  readonly kitOptionsFromTurn: (
    inputs: TurnInputs,
    intent: Intent | undefined,
    outRoot: string,
    now?: Date,
    routerCalls?: readonly LlmCall[],
  ) => Promise<KitOptions>;
  readonly researchOptionsFromTurn: (
    inputs: TurnInputs,
    competitors: readonly string[],
    outRoot: string,
    now?: Date,
    source?: NotesSource,
  ) => Promise<ResearchOptions>;
  readonly startResearch: (options: ResearchOptions, deps: ResearchJobDeps) => ResearchSnapshot;
  /** Where kits live (S7-W3); the dev server's database unless a test supplies another. */
  readonly store?: JobStore;
  /** The router; the real one unless a test supplies another. */
  readonly route?: (input: {
    text: string;
    hasPreviousKit: boolean;
    hasVisuals: boolean;
  }) => Promise<RouterResult>;
}

/** Turns the router's edits into a KitEdits the job store applies. */
export function kitEditsFromIntent(intent: Intent): KitEdits {
  const edits = IntentEditsSchema.parse(intent.edits ?? {});
  return {
    ...(edits.music === undefined ? {} : { music: edits.music }),
    ...(edits.transitions === undefined ? {} : { transitions: edits.transitions }),
    ...(edits.addRatios === undefined || edits.addRatios.length === 0
      ? {}
      : { videoRatios: edits.addRatios }),
    ...(edits.carousel === undefined ? {} : { carousel: edits.carousel }),
    ...(edits.copyPlatforms === undefined || edits.copyPlatforms.length === 0
      ? {}
      : { copyPlatforms: edits.copyPlatforms }),
  };
}

const editResult = (outcome: {
  readonly editId: string;
  readonly music?: JobMusic;
}): { editId: string; music?: JobMusic } => ({
  editId: outcome.editId,
  ...(outcome.music === undefined ? {} : { music: outcome.music }),
});

export interface RouterResult {
  readonly data: Intent;
  readonly calls: readonly LlmCall[];
}

async function realRoute(input: {
  text: string;
  hasPreviousKit: boolean;
  hasVisuals: boolean;
}): Promise<RouterResult> {
  const { intent, createLlmClient, loadConfig } = await pipeline();
  const { ai } = loadConfig(['ai']);
  return intent(input, { client: createLlmClient(ai) });
}

/** Starts "Find angles": from the website when the thread has one, else from the notes and recording. */
async function anglesTurn(
  inputs: TurnInputs,
  competitors: readonly string[],
  lastKitId: string | undefined,
  deps: TurnDeps,
  intent?: Intent,
): Promise<TurnResult> {
  const routed = intent === undefined ? {} : { intent };
  let source: NotesSource = {};
  if (inputs.productUrl === '') {
    const recordings = inputs.uploads
      .filter((upload) => upload.kind === 'recording')
      .map((upload) => upload.path);
    const kit =
      recordings.length === 0 && lastKitId !== undefined
        ? await kitNotesSource(lastKitId, deps.store)
        : undefined;
    if (inputs.text === '' && recordings.length === 0 && kit === undefined) {
      return { kind: 'ask', ...routed, question: 'no_site' };
    }
    source = { ...(recordings.length === 0 ? {} : { recordings }), ...(kit ?? {}) };
  } else if (inputs.text === '' && lastKitId !== undefined) {
    // With a website and an empty composer, the thread's last notes still say what shipped and in which language
    // (UX3.1 real run: the angles came back in English for a zh-TW thread).
    const notes = (await kitNotesSource(lastKitId, deps.store))?.notes;
    source = notes === undefined ? {} : { notes };
  }
  const options = await deps.researchOptionsFromTurn(
    inputs,
    inputs.productUrl === '' ? [] : competitors,
    deps.outRoot,
    new Date(),
    source,
  );
  return {
    kind: 'angles',
    ...routed,
    research: deps.startResearch(options, await deps.researchDeps(options)),
  };
}

export async function routeTurn(form: FormData, deps: TurnDeps): Promise<TurnResult> {
  const action = text(form.get('action')) || 'create';
  const inputs = deps.turnInputs(form);
  const lastKitId = text(form.get('lastKitId')) || undefined;
  const competitors = [
    ...linesOf(form.get('competitorUrls')),
    ...competitorsIn(inputs.text, inputs.productUrl),
  ].slice(0, 3);

  if (action === 'edit') {
    const raw = text(form.get('edit'));
    const edit = raw === '' ? {} : (JSON.parse(raw) as KitEdits);
    if (lastKitId === undefined || (await getJob(lastKitId, deps.store)) === undefined) {
      return { kind: 'ask', question: 'no_kit' };
    }
    const outcome = await applyEdits(lastKitId, edit, deps.store);
    if (!outcome.ok) {
      throw new Error(outcome.error);
    }
    return { kind: 'edit', kitId: lastKitId, edit, ...editResult(outcome) };
  }

  if (action === 'angles') {
    return anglesTurn(inputs, competitors, lastKitId, deps);
  }

  // "create": the router decides what the text is.
  const hasVisuals = inputs.uploads.length > 0 || inputs.productUrl !== '';
  const routed = await (deps.route ?? realRoute)({
    text: inputs.text,
    hasPreviousKit: lastKitId !== undefined,
    hasVisuals,
  });
  const intent = routed.data;
  if (intent.kind === 'edit') {
    if (lastKitId === undefined) {
      return { kind: 'ask', intent, question: 'no_kit' };
    }
    const edit = kitEditsFromIntent(intent);
    if (Object.keys(edit).length === 0) {
      return { kind: 'ask', intent, question: 'what' };
    }
    const outcome = await applyEdits(lastKitId, edit, deps.store);
    if (!outcome.ok) {
      throw new Error(outcome.error);
    }
    return { kind: 'edit', intent, kitId: lastKitId, edit, ...editResult(outcome) };
  }
  if (intent.kind === 'angles') {
    return anglesTurn(inputs, competitors, lastKitId, deps, intent);
  }
  if (intent.kind === 'ask') {
    return { kind: 'ask', intent, question: 'what' };
  }
  const options = await deps.kitOptionsFromTurn(
    inputs,
    intent,
    deps.outRoot,
    new Date(),
    routed.calls,
  );
  const job = await startJob(options, await deps.kitDeps(options), deps.store, inputs.logo?.name);
  return { kind: 'create', intent, job };
}
