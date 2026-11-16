# packages/capture — `@shipreel/capture`

Playwright capture for `ingest.url` and `ingest.reference` (ARCHITECTURE §5, §10; PRD F-1, F-2, F-15). It runs in its own process and holds no database credentials.

- **`captureProductUrl(url, options)`** captures the page plus up to 4 same-origin header or nav links, at most 5 pages. Each page gets a desktop screenshot at 1440×900, a mobile one at 390×844, a full-page screenshot and its page text. The result also includes a `BrandKitCandidate` with a logo, 1–3 colors and a font (Google Fonts family, or the closest open font).
- **`captureReference(url, options)`** returns `StyleParams` (palette, font class, theme, radius, density) and the page text for guardrail 7. It keeps no screenshots.
- **Blocked results:** a capture returns `{ status: 'blocked', reason }` instead of assets in five cases: HTTP 403 or 503, a bot-challenge page (by title or markers), robots.txt disallowing us, an unsafe URL, or a navigation error. Blocked pages never produce screenshots.
- **SSRF guard:** `checkUrl` and `createUrlGuard` allow only http and https. They resolve DNS and block private, loopback, link-local, metadata and reserved ranges, including IPv4-mapped and NAT64 addresses. The guard runs on the page URL, on robots.txt redirects, and on every browser request. Service workers and WebSockets are blocked.
- **Not bypassing protection:** the user agent comes from `CAPTURE_USER_AGENT` and is never spoofed. robots.txt is respected. No proxies, and no challenge solving.

Tests run only against local sites in `fixtures/sites/`, served on loopback through `src/testing/fixture-server.ts`. They are the only callers of `{ allowLoopback: true }`; production code uses `STRICT_POLICY`. Setup, once per machine: `pnpm --filter @shipreel/capture exec playwright install chromium`.

`src/scripts/record-demo-fixture.ts` re-records `fixtures/media/acme-export-demo.webm` and its mask file from the local fixture app. `src/scripts/record-matrix-fixtures.ts` records the two other demo fixtures: a Slack-integration recording (`acme-slack-alerts.webm`) and three dark-mode screenshots (`acme-dark-mode-{1,2,3}.png`), each with a mask file.
