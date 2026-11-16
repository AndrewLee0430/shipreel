import type { Locale } from '@shipreel/schema';

// Guardrail 6 (ARCHITECTURE §9; PRD F-8; EVALS A14): Instagram captions carry no URL (links are not clickable);
// URLs are removed and the CTA points to the link in bio.

export const LINK_IN_BIO: Record<Locale, string> = {
  en: 'Link in bio.',
  'zh-TW': '連結在個人簡介',
};

/** Full URLs, www. hosts, any host followed by a path, and bare hosts on common TLDs. */
const URLS =
  /(?:\bhttps?:\/\/\S+|\bwww\.\S+|\b[a-z0-9-]+(?:\.[a-z0-9-]+)+\/\S*|\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|io|app|dev|ai|co|net|org|tw|so|xyz|me|tech|tools|link|ly)\b)/giu;

const MENTIONS_BIO = /link in (?:my |our )?bio|連結在個人簡介|個人簡介的連結|看個人簡介/iu;

/** Removes URLs; when any were removed, or no CTA mentions the bio link, appends the link-in-bio line. */
export function enforceInstagramRules(
  text: string,
  locale: Locale,
): { text: string; removedUrls: string[] } {
  const removedUrls: string[] = [];
  let result = text.replace(URLS, (url) => {
    removedUrls.push(url);
    return '';
  });
  result = result
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\(\s*\)|:\s*$/gm, '')
    .trim();
  if (removedUrls.length > 0 || !MENTIONS_BIO.test(result)) {
    if (!MENTIONS_BIO.test(result)) {
      result = `${result}\n\n${LINK_IN_BIO[locale]}`;
    }
  }
  return { text: result, removedUrls };
}

export function hasUrl(text: string): boolean {
  return new RegExp(URLS.source, 'iu').test(text);
}
