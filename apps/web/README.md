# apps/web — `@shipreel/web`

**Frozen at S7-W5 (2026-11-13, D44).** ShipReel is now an open-source local pipeline (CLI + packages + evals + docs);
this app stays in the repo for local demos and gets no new work. `/` redirects to `/create`, the UX4 home (sign-in
first when signed out). The local founder page (RUN UX3) is on `/local`: one thread that runs kits on this machine
with the same `runKit` and `runResearch` the CLI uses (`@shipreel/cli`), in the server process, with no sign-in.

```
pnpm build        # once, and again after changing any package: the web app loads the packages' dist/
pnpm dev          # only this app, on http://localhost:3000 (reads the repo-root .env)
```

`pnpm dev` stops with the variable's name when `CLERK_PUBLISHABLE_KEY` or `CLERK_SECRET_KEY` is missing from `.env`
(the proxy needs them on every request, also for `/local`).

**Sign-in and workspaces (S7-W5, the UX4 pages).** `/create`, `/angles/:id`, `/kits/:id`, `/kits/:id/results` and every
API route they call need a signed-in user with an active workspace (a Clerk Organization): `src/proxy.ts` sends a
signed-out page to `/sign-in` and answers a signed-out API call with 401; `/welcome` gives a new user
"<first name>'s workspace"; the header has Clerk's workspace switcher and user menu. Each API route runs inside
`scoped` (`src/lib/scope.ts`), so it reaches only the active workspace's kits, uploads, captures and research runs
(`uploads/<workspace>/…` in storage, `out/workspaces/<workspace>/` on disk); another workspace's ids answer 404.
Deleting a workspace in Clerk deletes its rows, objects and folder: by webhook (`POST /api/webhooks/clerk`, needs
`CLERK_WEBHOOK_SIGNING_SECRET` and a reachable URL), or, locally without one, when one of its former members next loads
a page. The founder page (`/local`) and its routes (`/api/local/*`, which include `turns`, `uploads` and `env`) stay
unauthenticated and use the local dev workspace `ws_dev` only.

Everything of the founder page lives on `/local` (design: `design/ux3-chat.html`; Manrope, #3F3AD6 accent). One thread: describe, attach,
pick chips, get the kit; research inline. No tabs, no second route, no confirmation step.

- **Header**: wordmark, interface language, "+ New thread" (clears the thread and its memory). The env banner shows
  only when `.env` lacks something (`GET /api/local/env`) or recorded answers are being replayed.
- **Brand bar** (`BrandBar.tsx`): the website, set once per thread (https:// added), the captured logo and accent
  swatches once a kit ran, "Style like <reference>", and Change. An uploaded logo overrides the captured one and is
  remembered for the thread.
- **Composer** (`Composer.tsx`, sticky): "What did you ship?" (CRLF normalised server-side), the Recording /
  Screenshots / Logo buttons (each file goes to `POST /api/local/uploads`, is validated with `packages/media` and comes
  back as a removable chip with its duration or size), the format chips (16:9 / 9:16 / 4:5 / Carousel PDF, multi;
  16:9 + Carousel pressed by default), the music chips (Upbeat / Calm / None), and the two actions "Find angles"
  and "Create kit ~3 min". Both are disabled, with one reason line, until there is text, a recording or screenshot,
  or a website. Chips are authoritative: they become `--video`, `--carousel` and `--music` (`src/lib/form.ts`).
- **Turns** (`Thread.tsx`, `Turns.tsx`): the user's bubble with its attachment chips and a chip summary; the
  assistant's status line, then the result cards. `POST /api/local/turns` routes one turn (`src/lib/turns.ts`): a create
  turn runs the `intent` router (one cheap call; kind, locale, verbatim facts; latency in `steps/intent.json`), then
  starts the kit, applies an edit to the last kit, starts the angles research, or answers with a question. The
  thread's memory (website, style reference, logo, last kit, last chips, music mood) lives in the page's state.
- **Result cards**: a video card per ratio (inline player with the cover as poster, "Download MP4", "What it says"
  expands the claim, opening line and the posts with Copy), a carousel card (page thumbnails, "Download PDF",
  "PNG pages"), then follow-up chips "Also make 9:16" / "Also make 4:5", "Add a carousel PDF", "Calmer music",
  "Write the X post". Each sends an edit turn: only the needed phases run and the kit folder is reused
  (`src/lib/jobs.ts`: music → re-pick the track and render the videos; a ratio → that ratio only; carousel → the
  stills; a post → copy only). The edit's status line names the reused steps. Progress shows the step names with the
  elapsed time; errors are an assistant turn with Retry.
- **Find angles**: the `angles` step on the thread's website (competitor domains typed in the text are read), three
  angle cards, "Make the kit with this angle" fills the composer with the notes + claim + hook + tone and presses the
  angle's ratios. The empty state offers a "Find angles" chip once a website is set.
- **Jobs**: in memory (`src/lib/jobs.ts`, `src/lib/research.ts`, `src/lib/uploads.ts`), lost when the dev server
  restarts. Kits are written to `apps/web/out/<kit id>/`, uploads to `apps/web/out/uploads/`; `GET …/files/<name>`
  serves only the job's reported files; `GET …/logo` the kit's brand logo.
- **Strings:** `src/strings/en.ts` first, `src/strings/zh-TW.ts` second. **Styling:** Tailwind v4 with the design
  tokens in `src/app/globals.css`; `src/app/styles.test.ts` compiles the stylesheet and fails when a component
  utility is missing.

Tests (`pnpm --filter @shipreel/web test`): the thread model (`thread.test.ts`), uploads against real ffprobe
(`uploads.test.ts`), the job store and the turn router against the real runners with replayed LLM calls (MOCK_LLM
fixtures), real ffmpeg and fake renderers (`jobs.test.ts`, `research.test.ts`); the composer in jsdom
(`composer.dom.test.tsx`); and `src/e2e.test.ts`, one MOCK_LLM thread through the real dev server in Chromium with
real renders: Create kit → video + carousel cards → "More varied transitions" adds one card without re-running ingest or
analyze (minutes; left out of `test:unit`). `pnpm typecheck` resolves workspace packages from their built `dist`, so
build them first.
