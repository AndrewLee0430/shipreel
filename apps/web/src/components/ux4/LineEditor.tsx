'use client';

import type { PreviewLine } from '../../lib/working';
import { countOf, lineProblem } from '../../lib/working';
import type { Strings } from '../../strings/index';
import { fill } from '../ui';
import { Input } from './ui/input';

// One editable line of the kit's text (claim, CTA or a scene line) with its live count against its limit, the reason
// the server would refuse it, its red flags and the reason an edit was kept back. The 20 s preview (working page) and
// the results page's text editor use the same limits and messages (PRD F-5, S7-W2).

type WorkingStrings = Strings['ux4']['working'];

/** A quiet counter shows from this share of the limit on (S7-W4 U4). */
export const NEAR_LIMIT = 0.8;

export function LineEditor({
  line,
  label,
  value,
  flags,
  rejected,
  s,
  onChange,
  emphasis = false,
  visibleLabel,
  quiet = false,
}: {
  line: PreviewLine;
  label: string;
  value: string;
  flags: readonly { reason: string; text: string }[];
  rejected?: string | undefined;
  s: WorkingStrings;
  onChange: (value: string) => void;
  emphasis?: boolean;
  /** The field's name shown above the field (the results page; the working page names it for screen readers only). */
  visibleLabel?: string | undefined;
  /** The count shows only near or over the limit (the results page). */
  quiet?: boolean;
}) {
  const problem = lineProblem(line, value);
  const count = countOf(line, value);
  const flagged = flags.length > 0;
  const invalid = problem !== undefined || flagged;
  const message =
    problem === undefined
      ? undefined
      : problem.kind === 'empty'
        ? s.empty
        : problem.kind === 'over_limit'
          ? // A line generated over its limit has no older line that fits (S7-W1.2).
            fill(problem.generated ? s.overLimitGenerated : s.overLimit, {
              seconds: problem.seconds,
            })
          : fill(problem.kind === 'claim_words' ? s.claimWords : s.claimChars, {
              limit: problem.limit,
            });
  if (line.limit === undefined && line.kind === 'scene') {
    return (
      <div className="flex min-w-0 flex-col gap-1" data-line={line.key}>
        {visibleLabel === undefined ? null : (
          <span className="text-[12px] font-semibold text-muted">{visibleLabel}</span>
        )}
        <div className="text-[14px] text-muted">{value}</div>
      </div>
    );
  }
  const showCount =
    count !== undefined &&
    (!quiet || count.over || count.count >= Math.ceil(count.limit * NEAR_LIMIT));
  const countText =
    count === undefined
      ? undefined
      : fill(
          line.kind !== 'claim'
            ? s.count
            : count.unit === 'words'
              ? s.claimCountWords
              : s.claimCountChars,
          { count: count.count, limit: count.limit },
        );
  return (
    <div className="flex min-w-0 flex-col gap-1" data-line={line.key}>
      {visibleLabel === undefined ? null : (
        <span className="text-[12px] font-semibold text-muted">{visibleLabel}</span>
      )}
      <div className="flex items-center gap-2">
        <Input
          aria-label={label}
          aria-invalid={invalid || undefined}
          className={`min-h-[42px] ${emphasis ? 'text-[15px] font-extrabold' : ''} ${flagged || problem !== undefined ? 'border-flag' : ''}`}
          value={value}
          onChange={(event) => {
            onChange(event.target.value);
          }}
        />
        {count === undefined || !showCount ? null : (
          <span
            data-count={line.key}
            className={`shrink-0 text-[12px] font-semibold ${count.over ? 'text-flag' : 'text-muted'}`}
          >
            {countText}
          </span>
        )}
      </div>
      {message === undefined ? null : <span className="text-[12px] text-flag">{message}</span>}
      {flags.map((flag) => (
        <span key={`${flag.reason}:${flag.text}`} className="text-[12px] font-semibold text-flag">
          {fill(s.flag[flag.reason as keyof WorkingStrings['flag']], { text: flag.text })}
        </span>
      ))}
      {rejected === undefined || message !== undefined ? null : (
        <span className="text-[12px] text-note-ink">{rejected}</span>
      )}
    </div>
  );
}
