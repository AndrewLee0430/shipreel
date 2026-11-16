import robotsParserModule from 'robots-parser';

import type { UrlCheck } from './ssrf.js';

// robots-parser's typings declare an ES default export, but the package is CommonJS and its module
// export is the function itself (verified at runtime). Under NodeNext the default import is that value.
const robotsParser = robotsParserModule as unknown as typeof robotsParserModule.default;

// ARCHITECTURE §10: respect robots.txt. Follows Google's handling: 2xx → parse the rules;
// 4xx → no rules (allowed); 5xx or a network error → treat the whole site as disallowed.

const MAX_REDIRECTS = 3;
const ROBOTS_TIMEOUT_MS = 10_000;

export type RobotsVerdict =
  { readonly allowed: true } | { readonly allowed: false; readonly detail: string };

export interface RobotsOptions {
  readonly userAgent: string;
  readonly guard: (url: string) => Promise<UrlCheck>;
  readonly fetchImpl?: typeof fetch;
}

/** Fetches robots.txt through the SSRF guard (every redirect hop is checked) and returns its text. */
async function fetchRobots(
  robotsUrl: string,
  options: RobotsOptions,
): Promise<{ status: number; body: string } | { error: string }> {
  const fetchImpl = options.fetchImpl ?? fetch;
  let current = robotsUrl;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const check = await options.guard(current);
    if (!check.ok) {
      return { error: check.reason };
    }
    let response: Response;
    try {
      response = await fetchImpl(current, {
        redirect: 'manual',
        headers: { 'user-agent': options.userAgent },
        signal: AbortSignal.timeout(ROBOTS_TIMEOUT_MS),
      });
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) };
    }
    const location = response.headers.get('location');
    if (response.status >= 300 && response.status < 400 && location !== null) {
      current = new URL(location, current).toString();
      continue;
    }
    return { status: response.status, body: response.status < 300 ? await response.text() : '' };
  }
  return { error: 'too many redirects' };
}

/** Whether robots.txt allows `pageUrl` for our user agent. */
export async function checkRobots(pageUrl: string, options: RobotsOptions): Promise<RobotsVerdict> {
  const robotsUrl = new URL('/robots.txt', pageUrl).toString();
  const result = await fetchRobots(robotsUrl, options);
  if ('error' in result) {
    return { allowed: false, detail: `robots.txt could not be read: ${result.error}` };
  }
  if (result.status >= 500) {
    return { allowed: false, detail: `robots.txt returned HTTP ${String(result.status)}` };
  }
  if (result.status >= 400) {
    return { allowed: true };
  }
  const rules = robotsParser(robotsUrl, result.body);
  return rules.isAllowed(pageUrl, options.userAgent) === false
    ? { allowed: false, detail: 'robots.txt disallows this page for our user agent' }
    : { allowed: true };
}
