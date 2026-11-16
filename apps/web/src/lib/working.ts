import type {
  Brief,
  BriefFlag,
  BriefFlagReason,
  Locale,
  OutputFlag,
  SceneKind,
  SceneText,
  SceneTextField,
  TextEdits,
} from '@shipreel/schema';
import { allowsEmpty, measureClaim, readingLength, VIDEO_FPS } from '@shipreel/schema';

import type { JobSnapshot } from './jobs';

// The UX4 working page (PRD §6 製作中, F-5, design/ux4-working.html) as data, shared by the page and its tests. Pure:
// no Node imports. The 20 s preview shows the claim, the CTA and each scene's lines with their limits (scene length ×
// reading speed, EVALS A09; the claim also counts against PRD F-4, S7-W1.2); the checks here mirror the server's
// (`applyTextEdits`) so counts and messages update as the user types, and only edits the server would take are sent.
// Scene count, order, length and footage are read-only (PRD §2.3).

/** `claim`, `cta`, or a scene field `scenes.<id>.<captions|subtitle|eyebrow>`. */
export type LineKey = string;

export interface PreviewLine {
  readonly key: LineKey;
  readonly kind: 'claim' | 'cta' | 'scene';
  readonly sceneId?: string;
  readonly sceneKind?: SceneKind;
  readonly field?: SceneTextField;
  /** The current text in the primary locale. */
  readonly text: string;
  /** Characters without whitespace; absent: the line is not editable (code text, the own-site tagline). */
  readonly limit?: number;
  /** Length of the line's scene, for "too long to read in N s". */
  readonly seconds?: number;
}

export interface SceneRow {
  readonly id: string;
  readonly kind: SceneKind;
  readonly number: number;
  readonly startSeconds: number;
  readonly endSeconds: number;
  /** The editable lines of the scene; the claim and CTA scenes' main lines are the claim and CTA rows above. */
  readonly lines: readonly PreviewLine[];
}

export interface PreviewModel {
  readonly locale: Locale;
  readonly claim: PreviewLine;
  readonly cta: PreviewLine;
  readonly scenes: readonly SceneRow[];
}

const FIELDS: readonly SceneTextField[] = ['eyebrow', 'captions', 'subtitle'];

const round1 = (value: number): number => Math.round(value * 10) / 10;

export function previewModel(brief: Brief, sceneText: SceneText | undefined): PreviewModel {
  const locale = sceneText?.locales[0] ?? 'en';
  const claimScene = sceneText?.scenes.find((scene) => scene.kind === 'claim');
  const ctaScene = sceneText?.scenes.find((scene) => scene.kind === 'cta');
  let frames = 0;
  const scenes = (sceneText?.scenes ?? []).map((scene, index): SceneRow => {
    const start = frames;
    frames += scene.durationFrames;
    const seconds = round1(scene.durationFrames / VIDEO_FPS);
    const lines = FIELDS.flatMap((field): PreviewLine[] => {
      const text = scene[field]?.[locale];
      const limit = scene.limits[field]?.[locale];
      const main = field === 'captions' && (scene.kind === 'claim' || scene.kind === 'cta');
      if (main || (text === undefined && limit === undefined)) {
        return [];
      }
      return [
        {
          key: `scenes.${scene.id}.${field}`,
          kind: 'scene',
          sceneId: scene.id,
          sceneKind: scene.kind,
          field,
          text: text ?? '',
          ...(limit === undefined ? {} : { limit }),
          seconds,
        },
      ];
    });
    return {
      id: scene.id,
      kind: scene.kind,
      number: index + 1,
      startSeconds: start / VIDEO_FPS,
      endSeconds: frames / VIDEO_FPS,
      lines,
    };
  });
  const mainLimit = (scene: typeof claimScene): Pick<PreviewLine, 'limit' | 'seconds'> => {
    const limit = scene?.limits.captions?.[locale];
    return {
      ...(limit === undefined ? {} : { limit }),
      ...(scene === undefined ? {} : { seconds: round1(scene.durationFrames / VIDEO_FPS) }),
    };
  };
  return {
    locale,
    claim: { key: 'claim', kind: 'claim', text: brief.claim, ...mainLimit(claimScene) },
    cta: { key: 'cta', kind: 'cta', text: brief.cta.label, ...mainLimit(ctaScene) },
    scenes,
  };
}

export type LineProblem =
  | { readonly kind: 'empty' }
  | {
      readonly kind: 'over_limit';
      readonly limit: number;
      readonly seconds: number;
      /**
       * The line as generated is over its limit too (guardrail 3 could not shorten it; it carries a `length` flag), so
       * there is no older line that fits for the scene to keep (S7-W1.2).
       */
      readonly generated: boolean;
    }
  | { readonly kind: 'claim_words' | 'claim_chars'; readonly limit: number };

/** What the server would refuse in this text (`applyTextEdits` step 2), or undefined when it would take it. */
export function lineProblem(line: PreviewLine, text: string): LineProblem | undefined {
  const trimmed = text.trim();
  if (trimmed === '') {
    const emptiable =
      line.kind === 'scene' &&
      line.sceneKind !== undefined &&
      line.field !== undefined &&
      allowsEmpty(line.sceneKind, line.field);
    return emptiable ? undefined : { kind: 'empty' };
  }
  if (line.kind === 'claim') {
    const measure = measureClaim(trimmed);
    if (measure.count > measure.limit) {
      return {
        kind: measure.script === 'cjk' ? 'claim_chars' : 'claim_words',
        limit: measure.limit,
      };
    }
  }
  if (line.limit !== undefined && readingLength(trimmed) > line.limit) {
    return {
      kind: 'over_limit',
      limit: line.limit,
      seconds: line.seconds ?? 0,
      generated: readingLength(line.text) > line.limit,
    };
  }
  return undefined;
}

export interface LineCount {
  readonly count: number;
  readonly limit: number;
  readonly unit: 'characters' | 'words';
  readonly over: boolean;
}

/**
 * The count shown next to a line (S7-W1.2): the claim against PRD F-4 (words in English, characters in zh-TW,
 * `measureClaim`, as the server checks it); the other lines in characters without whitespace against their scene's
 * limit; undefined for a line without a limit.
 */
export function countOf(line: PreviewLine, text: string): LineCount | undefined {
  if (line.kind === 'claim') {
    const measure = measureClaim(text.trim());
    return {
      count: measure.count,
      limit: measure.limit,
      unit: measure.script === 'cjk' ? 'characters' : 'words',
      over: measure.count > measure.limit,
    };
  }
  if (line.limit === undefined) {
    return undefined;
  }
  const count = readingLength(text);
  return { count, limit: line.limit, unit: 'characters', over: count > line.limit };
}

/** The line a guardrail flag belongs to: the claim, the CTA, or a scene field (the claim and CTA scenes map up). */
export function lineOfFlag(
  flag: BriefFlag | OutputFlag,
  sceneText: SceneText | undefined,
): LineKey | undefined {
  if (flag.field === 'claim' || flag.field === 'cta.label') {
    return flag.field === 'claim' ? 'claim' : 'cta';
  }
  const match = /^scenes\.([^.]+)\.(captions|subtitle|eyebrow)(?:\.|$)/.exec(flag.field);
  if (match === null) {
    return undefined;
  }
  const [, id = '', field = ''] = match;
  const kind = sceneText?.scenes.find((scene) => scene.id === id)?.kind;
  if (field === 'captions' && (kind === 'claim' || kind === 'cta')) {
    return kind;
  }
  return `scenes.${id}.${field}`;
}

/** The red flags (rule 1 or 2) per line. */
export function flagsByLine(
  blockers: readonly (BriefFlag | OutputFlag)[],
  sceneText: SceneText | undefined,
): Map<LineKey, { readonly reason: BriefFlagReason; readonly text: string }[]> {
  const byLine = new Map<LineKey, { reason: BriefFlagReason; text: string }[]>();
  for (const flag of blockers) {
    const key = lineOfFlag(flag, sceneText);
    if (key !== undefined) {
      byLine.set(key, [...(byLine.get(key) ?? []), { reason: flag.reason, text: flag.text }]);
    }
  }
  return byLine;
}

/** The edit to send: drafts that differ from the current text and that the server would take. */
export function editsOf(model: PreviewModel, drafts: ReadonlyMap<LineKey, string>): TextEdits {
  const lines = [model.claim, model.cta, ...model.scenes.flatMap((scene) => scene.lines)];
  const edits: {
    claim?: string;
    cta?: string;
    scenes?: Record<string, Partial<Record<SceneTextField, Partial<Record<Locale, string>>>>>;
  } = {};
  for (const line of lines) {
    const draft = drafts.get(line.key);
    if (draft === undefined || draft.trim() === line.text.trim() || lineProblem(line, draft)) {
      continue;
    }
    if (line.kind === 'claim') {
      edits.claim = draft.trim();
    } else if (line.kind === 'cta') {
      edits.cta = draft.trim();
    } else if (line.sceneId !== undefined && line.field !== undefined && line.limit !== undefined) {
      edits.scenes ??= {};
      edits.scenes[line.sceneId] = {
        ...edits.scenes[line.sceneId],
        [line.field]: { [model.locale]: draft.trim() },
      };
    }
  }
  return edits;
}

export const hasEdits = (edits: TextEdits): boolean =>
  edits.claim !== undefined ||
  edits.cta !== undefined ||
  Object.keys(edits.scenes ?? {}).length > 0;

/** How many lines an edit changes (results-page Apply, S7-W4 U4). */
export function editCount(edits: TextEdits): number {
  const scenes = Object.values(edits.scenes ?? {}).flatMap((fields) =>
    Object.values(fields).flatMap((locales) => Object.values(locales)),
  );
  return (edits.claim === undefined ? 0 : 1) + (edits.cta === undefined ? 0 : 1) + scenes.length;
}

/** "0:03" */
export function clock(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  return `${String(Math.floor(whole / 60))}:${String(whole % 60).padStart(2, '0')}`;
}

/** The 4 steps of PRD §6 製作中. */
export const WORK_STEPS = ['reading', 'brief', 'planning', 'rendering'] as const;
export type WorkStep = (typeof WORK_STEPS)[number];

const STEP_OF: Readonly<Record<string, WorkStep>> = {
  intent: 'reading',
  'ingest.upload': 'reading',
  'ingest.url': 'reading',
  analyze: 'brief',
  brief: 'brief',
  previewing: 'brief',
  storyboard: 'planning',
  preview: 'planning',
  render: 'rendering',
  'media.derive': 'rendering',
  copy: 'rendering',
};

export interface WorkProgress {
  /** Index of the step in progress; 4 when done. */
  readonly current: number;
  /** The 20 s preview is open: the user's turn, between the brief and planning. */
  readonly yourTurn: boolean;
  /** 0–100 for the bar. */
  readonly percent: number;
}

export function workProgress(job: Pick<JobSnapshot, 'state' | 'step' | 'preview'>): WorkProgress {
  if (job.state === 'done') {
    return { current: WORK_STEPS.length, yourTurn: false, percent: 100 };
  }
  const yourTurn = job.preview !== undefined && job.preview.state !== 'closed';
  const step = job.step === undefined ? 'reading' : (STEP_OF[job.step] ?? 'reading');
  // The preview closed but the storyboard has not started yet: planning is next.
  const current =
    job.preview?.state === 'closed' && step === 'brief'
      ? WORK_STEPS.indexOf('planning')
      : WORK_STEPS.indexOf(step);
  const percent = yourTurn ? 45 : Math.round(((current + 0.5) / WORK_STEPS.length) * 100);
  return { current, yourTurn, percent };
}
