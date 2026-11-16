import type { KitEdits } from '@shipreel/cli';
import type { LaunchAngles, MusicMood, Ratio, TransitionLevel } from '@shipreel/schema';

import type { JobMusic, JobSnapshot } from './jobs';
import type { ResearchSnapshot } from './research';
import type { UploadChip } from './uploads';

// The thread model (UX3 Step 4), shared by the page and its tests: turns, the memory the thread keeps, the chips →
// outputs mapping and the composer's enabled rule. Pure data and functions; the page holds the state.

export interface ComposerChips {
  readonly videoRatios: readonly Ratio[];
  readonly carousel: boolean;
  readonly music: MusicMood;
}

export const DEFAULT_CHIPS: ComposerChips = {
  videoRatios: ['16:9'],
  carousel: true,
  music: 'upbeat',
};

/** What the thread remembers between turns (brand bar + last kit). */
export interface ThreadMemory {
  readonly website: string;
  readonly referenceUrl: string;
  readonly logo?: UploadChip;
  readonly lastKitId?: string;
  readonly lastChips: ComposerChips;
  /** Transition level chosen after a result ("Fewer transitions"), used by later create turns too (Q2). */
  readonly transitions: TransitionLevel;
}

export const EMPTY_MEMORY: ThreadMemory = {
  website: '',
  referenceUrl: '',
  lastChips: DEFAULT_CHIPS,
  transitions: 'default',
};

/** What a user turn asked for: a kit (the composer), angles, or a follow-up chip. */
export type TurnAction = 'create' | 'angles' | 'edit';

export interface UserTurn {
  readonly id: string;
  readonly role: 'user';
  readonly text: string;
  readonly attachments: readonly UploadChip[];
  readonly chips: ComposerChips;
  /** A follow-up chip or an angle pick, shown instead of typed text. */
  readonly label?: string;
  readonly action?: TurnAction;
}

/** Questions the assistant asks back (UX3.1: shown as a card with an inline action). */
export type AskQuestion = 'what' | 'no_kit' | 'no_site';

export interface AssistantTurn {
  readonly id: string;
  readonly role: 'assistant';
  readonly kind: 'create' | 'edit' | 'angles' | 'ask' | 'error';
  /** The status line (design: "Got it: 16:9 video · zh-TW · …"). */
  readonly status: string;
  readonly kitId?: string;
  readonly researchId?: string;
  readonly edit?: KitEdits;
  /** The job's record of this edit (each edit turn shows its own files). */
  readonly editId?: string;
  /** For a music edit: the track it picked, or why it kept the current one. */
  readonly music?: JobMusic;
  readonly question?: AskQuestion;
  /** A create turn's transition level (from the thread memory). */
  readonly transitions?: TransitionLevel;
  readonly error?: string;
  /** The user turn to retry after an error, or to run again after an ask's inline action. */
  readonly retryOf?: string;
}

export type Turn = UserTurn | AssistantTurn;

/** The composer's actions need something to work from (UX3 Step 2). */
export function composerReason(
  text: string,
  attachments: readonly UploadChip[],
  website: string,
): 'ready' | 'empty' {
  const hasRecording = attachments.some((chip) => chip.kind !== 'logo');
  return text.trim() !== '' || hasRecording || website.trim() !== '' ? 'ready' : 'empty';
}

export type FollowUpKey =
  | 'ratio-9:16'
  | 'ratio-4:5'
  | 'carousel'
  | 'calmer'
  | 'no-music'
  | 'post-x'
  | 'transitions-fewer'
  | 'transitions-default'
  | 'transitions-varied';

/** The edit a follow-up chip sends. Music is relative to the kit's current track (UX3.1). */
export function followUpEdit(key: FollowUpKey): KitEdits {
  switch (key) {
    case 'ratio-9:16':
      return { videoRatios: ['9:16'] };
    case 'ratio-4:5':
      return { videoRatios: ['4:5'] };
    case 'carousel':
      return { carousel: true };
    case 'calmer':
      return { music: 'calm' };
    case 'no-music':
      return { music: 'none' };
    case 'post-x':
      return { copyPlatforms: ['x'] };
    case 'transitions-fewer':
      return { transitions: 'fewer' };
    case 'transitions-default':
      return { transitions: 'default' };
    case 'transitions-varied':
      return { transitions: 'varied' };
  }
}

const TRANSITION_CHIPS = [
  ['fewer', 'transitions-fewer'],
  ['default', 'transitions-default'],
  ['varied', 'transitions-varied'],
] as const;

/** The transition chips under a video card: the two levels it is not at, in the order fewer, default, varied (Q2). */
export function transitionFollowUps(level: TransitionLevel | undefined): FollowUpKey[] {
  return TRANSITION_CHIPS.filter(([chip]) => chip !== (level ?? 'default')).map(([, key]) => key);
}

/**
 * Follow-up chips a finished kit offers: what it does not have yet, calmer music while it has music (the edit says
 * so when it is already the calmest), and the X post.
 */
export function followUpsFor(job: JobSnapshot): FollowUpKey[] {
  const ratios = job.selection?.videoRatios ?? [];
  const chips: FollowUpKey[] = [];
  if (!ratios.includes('9:16')) {
    chips.push('ratio-9:16');
  } else if (!ratios.includes('4:5')) {
    chips.push('ratio-4:5');
  }
  if (job.selection?.carousel !== true) {
    chips.push('carousel');
  }
  if (ratios.length > 0 && job.music?.trackId !== undefined) {
    chips.push('calmer');
  }
  chips.push('post-x');
  return chips;
}

/** The chip an edit reply offers when the music could not move: "No music" at the calm end, "Calmer" at the top. */
export function musicEdgeFollowUp(music: JobMusic | undefined): FollowUpKey | undefined {
  switch (music?.unchanged) {
    case 'calmest':
      return 'no-music';
    case 'liveliest':
      return 'calmer';
    default:
      return undefined;
  }
}

/** Text the "Make the kit" button of an angle card sends (the angle as the brief hint). */
export function textForAngle(notes: string, angles: LaunchAngles, index: number): string {
  const angle = angles.angles[index];
  if (angle === undefined) {
    return notes;
  }
  return [notes.trim(), angle.claim, angle.hook, `Tone: ${angle.tone}.`]
    .filter((line) => line !== '')
    .join('\n');
}

/** The chip summary under a user bubble ("16:9 + Carousel · Upbeat"); an angles turn says so instead. */
export function chipSummary(
  chips: ComposerChips,
  labels: { carousel: string; music: Record<MusicMood, string>; angles?: string },
  action?: TurnAction,
): string {
  if (action === 'angles' && labels.angles !== undefined) {
    return labels.angles;
  }
  const formats = [...chips.videoRatios, ...(chips.carousel ? [labels.carousel] : [])];
  return `${formats.join(' + ') || '—'} · ${labels.music[chips.music]}`;
}

/** The research snapshot's angles, when it finished. */
export function anglesOf(research: ResearchSnapshot | undefined): LaunchAngles | undefined {
  return research?.state === 'done' ? research.angles : undefined;
}

/** A key that changes whenever the thread grows or a result arrives, so the page can scroll to the newest turn. */
export function threadProgressKey(
  turns: readonly Turn[],
  busy: boolean,
  jobs: Readonly<Record<string, JobSnapshot>>,
  research: Readonly<Record<string, ResearchSnapshot>>,
): string {
  const jobStates = Object.values(jobs).map(
    (job) => `${job.id}:${job.state}:${job.edits.map((edit) => edit.state).join(',')}`,
  );
  const researchStates = Object.values(research).map((r) => `${r.id}:${r.state}`);
  return [String(turns.length), busy ? 'busy' : 'idle', ...jobStates, ...researchStates].join('|');
}
