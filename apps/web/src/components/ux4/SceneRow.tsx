'use client';

import type { ReactNode } from 'react';

import type { SceneRow as SceneModel } from '../../lib/working';
import { clock } from '../../lib/working';
import type { Strings } from '../../strings/index';

// One scene of the kit's text, shared by the working page's 20 s preview and the results page's "Edit wording"
// (S7-W4 U4): its number, kind and time range, then its lines. On the results page the kind block is a button that
// shows the scene in the video (S7-W5 C5: paused where its lines are fully on screen), and the lines sit side by side.

type WorkingStrings = Strings['ux4']['working'];

const thumbClass: Readonly<Record<string, string>> = {
  hook: 'bg-[#5850ec] text-white',
  chapter: 'bg-[#5850ec] text-white',
  showcase: 'bg-ground text-ink border border-line',
  claim: 'bg-ink text-white',
  cta: 'bg-accent-soft text-accent-strong',
};

export function SceneRow({
  scene,
  s,
  children,
  layout = 'stack',
  onSelect,
  selectLabel,
  note,
}: {
  scene: SceneModel;
  s: WorkingStrings;
  /** The scene's line editors. */
  children: ReactNode;
  /** `row`: the lines side by side (results page); `stack`: one under the other (working page). */
  layout?: 'stack' | 'row';
  /** Shows the scene in the video (results page). */
  onSelect?: () => void;
  selectLabel?: string;
  /** Shown instead of the time range: the scene is not in the open video (results page). */
  note?: string;
}) {
  const block = `box-border h-[52px] rounded-[8px] p-[6px] text-left text-[10px] font-extrabold ${thumbClass[scene.kind] ?? ''}`;
  const kind = (
    <>
      {s.kinds[scene.kind]}
      <br />
      <span className="font-semibold opacity-80">
        {note ?? `${clock(scene.startSeconds)}–${clock(scene.endSeconds)}`}
      </span>
    </>
  );
  return (
    <li className="grid grid-cols-[28px_92px_1fr] items-center gap-[10px]" data-scene={scene.id}>
      <span className="text-[12px] font-extrabold text-muted">{scene.number}</span>
      {onSelect === undefined ? (
        <div className={block}>{kind}</div>
      ) : (
        <button
          type="button"
          aria-label={selectLabel}
          onClick={onSelect}
          className={`${block} cursor-pointer hover:opacity-90`}
        >
          {kind}
        </button>
      )}
      <div
        className={
          layout === 'row'
            ? 'grid min-w-0 items-start gap-3 md:grid-cols-[repeat(auto-fit,minmax(220px,1fr))]'
            : 'flex min-w-0 flex-col gap-[6px]'
        }
      >
        {scene.kind === 'claim' ? (
          <span className="text-[12px] text-muted">{s.usesClaim}</span>
        ) : scene.kind === 'cta' ? (
          <span className="text-[12px] text-muted">{s.usesCta}</span>
        ) : null}
        {children}
      </div>
    </li>
  );
}
