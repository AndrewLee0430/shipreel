import type { CapturedPage } from '@shipreel/schema';
import { isVerbatimIn, ownSiteText } from '@shipreel/schema';

// Own-site tagline (Q4, founder 2026-10-23): a line quoted verbatim from the user's OWN website may close a
// changelog video. Only `captureProductUrl` pages are passed here, never reference or competitor captures. B6
// (founder 2026-10-24): no repeated-slogan fallback; on plausible.io every line repeated across pages was site
// chrome (buttons, menus, footer) or a testimonial byline, and "Start free trial" closed the q4 kit.

/** Lines that compare (often naming a competitor, "… Google Analytics alternative") never become the tagline. */
export const COMPARING = /\b(alternative|vs\.?|versus|than|compared|replacement)\b/i;

/**
 * Calls to action never become the tagline (B6): a line opening with an imperative such as start, get, try, sign up,
 * book, buy, join, learn more, see or view, in English or zh-TW, case-insensitive.
 */
export const CALL_TO_ACTION =
  /^(?:(?:start|get|try|sign\s*up|sign\s*in|log\s*in|book|buy|join|learn\s+more|see|view|watch|request|schedule|download|subscribe|register|contact)\b|立即|馬上|免費試用|開始|註冊|登入|預約|購買|加入|了解更多|瞭解更多|查看|下載|試用|申請|訂閱|聯絡)/iu;

/** At most this many words (a Han character counts as one word). */
export const TAGLINE_MAX_WORDS = 10;
const MIN_WORDS = 2;

export interface OwnSiteTagline {
  readonly text: string;
  /** The page it was quoted from. */
  readonly url: string;
  readonly from: 'heading' | 'subheading' | 'description' | 'title';
}

/** Words for the length limit: Han characters one by one, any other word whole. */
function words(text: string): number {
  return (text.match(/\p{Script=Han}|[\p{L}\p{N}]+(?:['’.-][\p{L}\p{N}]+)*/gu) ?? []).length;
}

function usable(text: string): boolean {
  const count = words(text);
  return (
    count >= MIN_WORDS &&
    count <= TAGLINE_MAX_WORDS &&
    !COMPARING.test(text) &&
    !CALL_TO_ACTION.test(text) &&
    !text.includes('?') &&
    !/https?:\/\/|www\./i.test(text)
  );
}

/** The comparable form of a line: lower case, no edge punctuation or arrows, single spaces. */
function key(text: string): string {
  return text
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
}

/** The title's part after the name ("Name | Tagline"). */
function titleTagline(title: string): string | undefined {
  const [, ...rest] = title.split(/\s+[|–—:-]\s+/).map((part) => part.trim());
  const tagline = rest.join(' ').trim();
  return tagline === '' ? undefined : tagline;
}

/**
 * The tagline candidate from the own site's first page: the hero heading, its subheading, the meta description, the
 * title's tagline part; 2–10 words, not comparing, no call to action, not the text of a button, link or nav (B6,
 * `CapturedPage.controls`), and verbatim in the captured text. Undefined when nothing qualifies: the outro then
 * shows the brand line alone, never button text.
 */
export function pickTagline(pages: readonly CapturedPage[]): OwnSiteTagline | undefined {
  const home = pages[0];
  if (home === undefined) {
    return undefined;
  }
  const haystack = ownSiteText(pages);
  const controls = new Set(pages.flatMap((page) => (page.controls ?? []).map(key)));
  const candidates: { text: string | undefined; from: OwnSiteTagline['from'] }[] = [
    { text: home.headings?.[0], from: 'heading' },
    { text: home.headings?.[1], from: 'subheading' },
    { text: home.description, from: 'description' },
    { text: titleTagline(home.title), from: 'title' },
  ];
  for (const candidate of candidates) {
    const text = candidate.text?.replace(/\s+/g, ' ').trim();
    if (
      text !== undefined &&
      usable(text) &&
      !controls.has(key(text)) &&
      isVerbatimIn(text, haystack)
    ) {
      return { text, url: home.url, from: candidate.from };
    }
  }
  return undefined;
}
