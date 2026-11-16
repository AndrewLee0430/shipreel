'use client';

import { useEffect, useRef, useState } from 'react';

import type { AssetMasks, Box } from '@shipreel/schema';

import type { KitFrames } from '../../lib/jobs';
import { boxOf, maskChanges, pointIn } from '../../lib/masks';
import { msClock } from '../../lib/results';
import { fill, Spinner, useStrings } from '../ui';
import type { ChangeAnswer } from './PolishBar';
import { getJson } from './state';
import { Button } from './ui/button';
import { Card } from './ui/card';

// Review masks (PRD F-5, S7-W2 R1): the kit's ingest frames per asset (a screenshot is its own frame) with the asset's
// boxes drawn on every frame, since one set of boxes covers the whole recording. Drag on the frame to add a box, × to
// remove one; Apply sends the changed assets as one mask edit, which re-renders every output of that asset with no AI
// call. The dialog reminds the user that masks are a help, not a guarantee.

interface Point {
  readonly x: number;
  readonly y: number;
}

export function MaskDialog({
  id,
  onClose,
  onApply,
}: {
  id: string;
  onClose: () => void;
  onApply: (masks: AssetMasks) => Promise<ChangeAnswer>;
}) {
  const { t } = useStrings();
  const s = t.ux4.maskDialog;
  const [data, setData] = useState<KitFrames | undefined>();
  const [failed, setFailed] = useState<string | undefined>();
  const [boxes, setBoxes] = useState<AssetMasks>({});
  const [assetId, setAssetId] = useState<string | undefined>();
  const [frame, setFrame] = useState(0);
  const [drag, setDrag] = useState<{ readonly from: Point; readonly to: Point } | undefined>();
  const [applying, setApplying] = useState(false);
  const canvas = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let stopped = false;
    void (getJson(`/api/kits/${encodeURIComponent(id)}/frames`) as Promise<KitFrames | undefined>)
      .then((next) => {
        if (stopped) {
          return;
        }
        if (next === undefined) {
          setFailed('404');
          return;
        }
        setData(next);
        setBoxes(next.masks);
        setAssetId(next.assets.find((asset) => asset.frames.length > 0)?.id);
      })
      .catch((error: unknown) => {
        if (!stopped) {
          setFailed(error instanceof Error ? error.message : String(error));
        }
      });
    return () => {
      stopped = true;
    };
  }, [id]);

  const asset = data?.assets.find((candidate) => candidate.id === assetId);
  const shown = asset?.frames[Math.min(frame, (asset.frames.length || 1) - 1)];
  const own: readonly Box[] = assetId === undefined ? [] : (boxes[assetId] ?? []);
  const changes = data === undefined ? {} : maskChanges(data.masks, boxes);

  const at = (event: React.MouseEvent): Point | undefined => {
    const rect = canvas.current?.getBoundingClientRect();
    return rect === undefined ? undefined : pointIn(rect, event.clientX, event.clientY);
  };
  const finish = (): void => {
    if (drag !== undefined && assetId !== undefined) {
      const box = boxOf(drag.from, drag.to);
      if (box !== undefined) {
        setBoxes((current) => ({ ...current, [assetId]: [...(current[assetId] ?? []), box] }));
      }
    }
    setDrag(undefined);
  };
  const remove = (index: number): void => {
    if (assetId !== undefined) {
      setBoxes((current) => ({
        ...current,
        [assetId]: (current[assetId] ?? []).filter((_, at) => at !== index),
      }));
    }
  };
  const draft = drag === undefined ? undefined : boxOf(drag.from, drag.to);
  const place = (box: Box) => ({
    left: `${String(box[0] * 100)}%`,
    top: `${String(box[1] * 100)}%`,
    width: `${String(box[2] * 100)}%`,
    height: `${String(box[3] * 100)}%`,
  });

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[rgba(21,24,30,0.45)] p-4">
      <Card
        role="dialog"
        aria-modal="true"
        aria-labelledby="mask-dialog-title"
        className="box-border max-h-[95vh] w-full max-w-[960px] gap-3 overflow-y-auto p-[18px]"
      >
        <div id="mask-dialog-title" className="text-[18px] font-extrabold">
          {s.title}
        </div>
        <p className="m-0 text-[13px] text-muted">{s.intro}</p>
        <p
          role="note"
          className="m-0 rounded-[10px] border border-note-line bg-note px-3 py-2 text-[13px] font-semibold text-note-ink"
        >
          {s.reminder}
        </p>
        {failed !== undefined ? (
          <p role="alert" className="m-0 rounded-[10px] bg-red-50 px-3 py-2 text-[13px] text-warn">
            {fill(s.failed, { error: failed })}
          </p>
        ) : data === undefined ? (
          <div className="flex items-center gap-2 text-[13px] text-muted">
            <Spinner /> {s.loading}
          </div>
        ) : asset === undefined || shown === undefined ? (
          <p className="m-0 text-[13px] text-muted">{s.noFrames}</p>
        ) : (
          <>
            {data.assets.length > 1 ? (
              <div className="flex flex-wrap gap-2">
                {data.assets.map((candidate) => (
                  <Button
                    key={candidate.id}
                    variant={candidate.id === assetId ? 'accent' : 'outline'}
                    size="sm"
                    aria-pressed={candidate.id === assetId}
                    onClick={() => {
                      setAssetId(candidate.id);
                      setFrame(0);
                    }}
                  >
                    {candidate.name}
                  </Button>
                ))}
              </div>
            ) : null}
            <div
              ref={canvas}
              data-testid="mask-canvas"
              aria-label={s.canvas}
              className="relative w-full cursor-crosshair overflow-hidden rounded-[10px] bg-ink select-none"
              style={{ aspectRatio: `${String(shown.width)} / ${String(shown.height)}` }}
              onMouseDown={(event) => {
                const point = at(event);
                if (point !== undefined) {
                  setDrag({ from: point, to: point });
                }
              }}
              onMouseMove={(event) => {
                const point = at(event);
                if (drag !== undefined && point !== undefined) {
                  setDrag({ from: drag.from, to: point });
                }
              }}
              onMouseUp={finish}
              onMouseLeave={finish}
            >
              <img
                src={`/api/kits/${encodeURIComponent(id)}/frames/${String(shown.index)}`}
                alt={fill(s.frameAt, { time: msClock(shown.atMs) })}
                draggable={false}
                className="pointer-events-none absolute inset-0 h-full w-full"
              />
              {own.map((box, index) => (
                <div
                  key={`${box.join(',')}-${String(index)}`}
                  data-box={index}
                  className="absolute border-2 border-white bg-ink"
                  style={place(box)}
                >
                  <button
                    type="button"
                    aria-label={fill(s.remove, { n: index + 1 })}
                    onMouseDown={(event) => {
                      event.stopPropagation();
                    }}
                    onClick={() => {
                      remove(index);
                    }}
                    className="absolute -top-3 -right-3 flex h-6 w-6 cursor-pointer items-center justify-center rounded-full border border-line bg-white text-[13px] font-extrabold text-ink"
                  >
                    ×
                  </button>
                </div>
              ))}
              {draft === undefined ? null : (
                <div
                  data-testid="mask-draft"
                  className="absolute border-2 border-dashed border-accent bg-[rgba(63,58,214,0.25)]"
                  style={place(draft)}
                />
              )}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] text-muted">
              <span>
                {fill(s.frameOf, {
                  n: asset.frames.indexOf(shown) + 1,
                  count: asset.frames.length,
                })}
                {' · '}
                {fill(s.frameAt, { time: msClock(shown.atMs) })}
              </span>
              <span data-testid="mask-boxes">{fill(s.boxes, { count: own.length })}</span>
            </div>
            {asset.frames.length > 1 ? (
              <div className="flex gap-2 overflow-x-auto pb-1">
                {asset.frames.map((candidate, index) => (
                  <button
                    key={candidate.index}
                    type="button"
                    aria-pressed={candidate === shown}
                    aria-label={fill(s.frameAt, { time: msClock(candidate.atMs) })}
                    onClick={() => {
                      setFrame(index);
                    }}
                    className={`relative h-[54px] flex-none cursor-pointer overflow-hidden rounded-[6px] border-2 p-0 ${candidate === shown ? 'border-accent' : 'border-transparent'}`}
                    style={{
                      aspectRatio: `${String(candidate.width)} / ${String(candidate.height)}`,
                    }}
                  >
                    <img
                      src={`/api/kits/${encodeURIComponent(id)}/frames/${String(candidate.index)}`}
                      alt=""
                      className="h-full w-full"
                    />
                    {own.map((box, at) => (
                      <span key={at} className="absolute bg-ink" style={place(box)} />
                    ))}
                  </button>
                ))}
              </div>
            ) : null}
          </>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="outline" size="sm" onClick={onClose}>
            {s.cancel}
          </Button>
          <Button
            size="sm"
            disabled={applying || Object.keys(changes).length === 0}
            aria-busy={applying || undefined}
            onClick={() => {
              setApplying(true);
              void onApply(changes).then((answer) => {
                setApplying(false);
                if (answer.ok) {
                  onClose();
                }
              });
            }}
          >
            {applying ? <Spinner /> : null}
            {s.apply}
          </Button>
        </div>
      </Card>
    </div>
  );
}
