import type { CaptureBlockReason } from '@shipreel/schema';

// ARCHITECTURE §5, §10; PRD F-2: HTTP 403/503 or a bot-challenge page → `blocked`. We never try to get
// past it, and an error or challenge page never becomes an asset. Other error statuses (404, 500…) are
// not product pages either, so they are reported as `navigation_error`.

/** Titles of known bot-challenge and block pages. */
const CHALLENGE_TITLES: readonly RegExp[] = [
  /^just a moment/i,
  /attention required!? \| cloudflare/i,
  /^access denied/i,
  /verify you are (a )?human/i,
  /are you a robot/i,
  /checking your browser/i,
  /please wait while we (are )?check/i,
  /ddos-guard/i,
  /pardon our interruption/i,
  /^security check/i,
  /^robot check/i,
];

/** Markup left by challenge services (Cloudflare, Imperva, PerimeterX/HUMAN, DataDome, Sucuri, AWS WAF). */
const CHALLENGE_MARKERS: readonly RegExp[] = [
  /challenges\.cloudflare\.com\/cdn-cgi\/challenge-platform/i,
  /\/cdn-cgi\/challenge-platform\//i,
  /window\._cf_chl_opt/i,
  /id=["']challenge-form["']/i,
  /_Incapsula_Resource/i,
  /px-captcha/i,
  /captcha-delivery\.com/i,
  /sucuri_cloudproxy/i,
  /awswaf.*challenge/i,
];

export interface PageSignals {
  readonly httpStatus: number | undefined;
  readonly title: string;
  readonly html: string;
}

export interface BlockFinding {
  readonly reason: CaptureBlockReason;
  readonly detail: string;
}

export function detectBlocked(signals: PageSignals): BlockFinding | undefined {
  const { httpStatus, title, html } = signals;
  if (httpStatus === 403 || httpStatus === 503) {
    return { reason: 'http_status', detail: `HTTP ${String(httpStatus)}` };
  }
  const titleHit = CHALLENGE_TITLES.find((pattern) => pattern.test(title.trim()));
  if (titleHit !== undefined) {
    return { reason: 'challenge', detail: `challenge page title "${title.trim()}"` };
  }
  const markerHit = CHALLENGE_MARKERS.find((pattern) => pattern.test(html));
  if (markerHit !== undefined) {
    return { reason: 'challenge', detail: `challenge marker ${markerHit.source}` };
  }
  if (httpStatus !== undefined && httpStatus >= 400) {
    return { reason: 'navigation_error', detail: `HTTP ${String(httpStatus)}` };
  }
  return undefined;
}
