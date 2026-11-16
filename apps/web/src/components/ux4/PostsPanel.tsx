'use client';

import { useEffect, useState } from 'react';

import type { Brief, CopyPlatform, SkippedPost } from '@shipreel/schema';

import { baseName, fileUrl, hookChoices, isText, postPlatform } from '../../lib/results';
import type { Strings } from '../../strings/index';
import { fill } from '../ui';
import { Badge } from './ui/badge';
import { Button } from './ui/button';

// The Posts & changelog tab of the results page (PRD §6, F-4, D35, S7-W2): the selected version's posts, changelog
// entry and newsletter blurb, each to copy or download. On the newest version a platform with hooks offers its other
// opening lines without a rule 1 or 2 flag (a switch re-writes that post with one copy call); a post added later for
// a platform without hooks has no switch (R3); a platform whose hooks were all flagged says why it has no post.

type ResultsStrings = Strings['ux4']['results'];

const ORDER = ['copy-', 'changelog-', 'newsletter-'];

/** The text files to show: posts, then the changelog entry, then the blurb (its HTML is a download only). */
function shownTexts(files: readonly string[]): string[] {
  const rank = (name: string): number =>
    ORDER.findIndex((prefix) => baseName(name).startsWith(prefix));
  return files
    .filter((name) => isText(name) && !name.endsWith('.html'))
    .sort((a, b) => rank(a) - rank(b) || baseName(a).localeCompare(baseName(b)));
}

export function PostsPanel({
  id,
  files,
  brief,
  skipped,
  canSwitch,
  busy,
  s,
  onSwitch,
}: {
  id: string;
  files: readonly string[];
  brief: Brief | undefined;
  skipped: readonly SkippedPost[];
  /** Hook switches apply to the kit as it is now: offered on the newest version only. */
  canSwitch: boolean;
  busy: boolean;
  s: ResultsStrings;
  onSwitch: (platform: CopyPlatform, index: number) => void;
}) {
  const shown = shownTexts(files);
  const [texts, setTexts] = useState<ReadonlyMap<string, string>>(new Map());
  const [copied, setCopied] = useState<string | undefined>();
  const key = shown.join('|');

  useEffect(() => {
    let stopped = false;
    void Promise.all(
      shown.map(async (name) => {
        try {
          const response = await fetch(fileUrl(id, name));
          return [name, response.ok ? await response.text() : ''] as const;
        } catch {
          return [name, ''] as const;
        }
      }),
    ).then((entries) => {
      if (!stopped) {
        setTexts(new Map(entries));
      }
    });
    return () => {
      stopped = true;
    };
    // `key` stands for `shown`, which is a new array each render.
  }, [id, key]);

  const titleOf = (name: string): string => {
    const platform = postPlatform(name);
    if (platform !== undefined) {
      return s.platforms[platform];
    }
    return baseName(name).startsWith('changelog-') ? s.changelogTitle : s.newsletterTitle;
  };
  const html = (name: string): string | undefined => {
    const twin = name.replace(/\.md$/, '.html');
    return twin !== name && files.includes(twin) ? twin : undefined;
  };

  return (
    <div className="flex flex-col gap-3" data-testid="posts">
      {shown.length === 0 && skipped.length === 0 ? (
        <p className="m-0 text-[14px] text-muted">{s.noPosts}</p>
      ) : null}
      {skipped.map((post) => (
        <p
          key={post.platform}
          role="note"
          data-skipped={post.platform}
          className="m-0 rounded-[10px] bg-red-50 px-3 py-2 text-[13px] text-flag"
        >
          {fill(s.noSafeHook, { platform: s.platforms[post.platform] })}
        </p>
      ))}
      {shown.map((name) => {
        const platform = postPlatform(name);
        const choices =
          platform === undefined || brief === undefined ? undefined : hookChoices(brief, platform);
        const text = texts.get(name) ?? '';
        const twin = html(name);
        return (
          <section
            key={name}
            data-post={baseName(name)}
            className="flex flex-col gap-2 rounded-[12px] border border-line p-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Badge variant="muted">{titleOf(name)}</Badge>
              <div className="flex gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    // No clipboard outside a secure context (or in jsdom): the download stays.
                    const clipboard = (navigator as { clipboard?: Clipboard }).clipboard;
                    void clipboard?.writeText(text).then(() => {
                      setCopied(name);
                    });
                  }}
                >
                  {copied === name ? s.copied : s.copy}
                </Button>
                <Button variant="outline" size="sm" asChild>
                  <a href={fileUrl(id, name)} download={baseName(name)}>
                    {s.download}
                  </a>
                </Button>
                {twin === undefined ? null : (
                  <Button variant="outline" size="sm" asChild>
                    <a href={fileUrl(id, twin)} download={baseName(twin)}>
                      HTML
                    </a>
                  </Button>
                )}
              </div>
            </div>
            <div className="text-[14px] leading-[1.5] whitespace-pre-wrap">{text}</div>
            {choices === undefined || !canSwitch || platform === undefined ? null : (
              <div className="flex flex-col gap-1 border-t border-line pt-2">
                <span className="text-[12px] font-bold text-muted">{s.hookTitle}</span>
                {choices.map((choice) => (
                  <div
                    key={choice.index}
                    data-hook={`${platform}-${String(choice.index)}`}
                    className="flex items-center justify-between gap-2 text-[13px]"
                  >
                    <span className={choice.chosen ? 'font-semibold' : 'text-muted'}>
                      {choice.text}
                    </span>
                    {choice.chosen ? (
                      <Badge variant="ok">{s.currentHook}</Badge>
                    ) : (
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={busy}
                        onClick={() => {
                          onSwitch(platform, choice.index);
                        }}
                      >
                        {s.useHook}
                      </Button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}
