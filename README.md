# ShipReel

**Turn a screen recording and your release notes into a ready-to-post release kit, on your own machine:** videos in
16:9, 9:16 and 4:5, a carousel (PNG and PDF), an image card, a GIF, posts for each platform, a changelog entry and a
newsletter blurb.

[![ShipReel demo: a release video for Acme Analytics, a made-up product](docs/demo.gif)](https://www.andrewlee.dev/lab/shipreel/)

Made from a 15-second silent recording. [Watch the full video with sound.](https://www.andrewlee.dev/lab/shipreel/)

```mermaid
flowchart LR
  IN["Recording or screenshots<br/>+ release notes<br/>(+ optional website)"] --> ING["ingest<br/>ffmpeg, Playwright"]
  ING --> AN["analyze<br/>vision model, ≤ 40 frames"]
  AN --> BR["brief + scene text<br/>writer model"]
  BR --> GR{"guardrails<br/>deterministic checks"}
  GR --> SB["storyboard<br/>code only"]
  SB --> RE["render<br/>Remotion + ffmpeg"]
  GR --> CO["copy<br/>posts, changelog, newsletter"]
  RE --> KIT["kit folder<br/>+ cost.json"]
  CO --> KIT
```

Language models only write structured text (JSON). Every pixel comes from your recording or screenshots and is laid
out by code, so the same storyboard always renders the same video. Deterministic guardrails flag numbers,
comparisons and competitor names that your notes do not back, and they check every line against its length limit.

Known gap: numbers written in Chinese characters and some Chinese comparisons are not caught yet.

## Measured, not promised

From [`evals/PUBLIC_RECORD.md`](evals/PUBLIC_RECORD.md): eval runs on one 8 GB Windows laptop, October 2026, with
models called through OpenRouter at that month's prices. The samples are small: read the record's limits first.

| What | Result | Basis |
|---|---|---|
| LLM cost per kit | **US$0.04–0.06** with the default writer (Claude Sonnet) | 14 kits in 3 runs, 2026-10-20 to 10-24 (run means US$0.0399, 0.0544, 0.0558). With Claude Opus as the writer: US$0.0805 (4 kits) |
| Time per kit | **3.4–4.3 min**, 71–82 % of it rendering | 18 kits in 4 runs (run means 201–257 s), one 16:9 video plus the selected formats |
| A stronger writer vs. better rules | A stronger writer model (Opus vs. Sonnet) won **37.5 %** of blind comparisons at **1.48×** the cost. Storyboard rules (v3 vs. v2, same writer) won **75 %** at about the same cost (US$0.0558 vs. 0.0544 per kit) | 4 cases each, one reviewer (the founder), 2026-10-23 and 10-24 |

The automated LLM judges in the record are uncalibrated (no human labels exist); the comparisons above are human
blind reviews, and with 4 cases one changed verdict moves a win rate by 25 points.

## Licence and Remotion

- ShipReel is licensed under the [Apache License 2.0](LICENSE). Copyright 2026 Andrew Lee.
- **Remotion is source-available, not open source.** ShipReel renders video with
  [Remotion](https://www.remotion.dev), which is installed from npm under its own licence. Organisations of
  **4 or more people need a Remotion Company License**; individuals and teams of up to 3 may use it for free. If you
  run ShipReel, you must meet Remotion's terms yourself: see the
  [Remotion license](https://www.remotion.dev/license) and [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).
- The three music tracks and the sound effects are CC0 1.0; their sources and hashes are in
  [`packages/audio/ATTRIBUTION.md`](packages/audio/ATTRIBUTION.md).

## Status

- **A reference implementation, not a product with a roadmap.** It is published as it is; no features, releases or
  support are promised.
- **The CLI (`apps/cli`) and the pipeline packages are the project.** `apps/web` (a local web app) and `packages/db`
  are frozen: kept so the design can be read and demoed locally, not developed further. `apps/worker`,
  `apps/links` and `infra/` are empty shells for a hosted version that was designed but never built.
- [`docs/DESIGN.md`](docs/DESIGN.md) explains the pipeline, its guardrails, the evals and the main design decisions.
  Code comments cite internal design documents by section ("ARCHITECTURE §9", "ADR 26"); those documents are not
  published, and DESIGN.md summarises what they decide.

## Quick start (CLI)

Requirements:

- Node.js 22 (`>=22.19 <23`) and pnpm 12.11.2 (`corepack enable` picks the version from `package.json`)
- ffmpeg and ffprobe on your `PATH`
- Internet access for the install. On its first render, Remotion downloads Chrome Headless Shell (about 120 MB,
  once).
- For a real run: one [OpenRouter](https://openrouter.ai) API key, or a coding agent that answers the AI steps
  itself ([below](#use-it-from-your-coding-agent)). The demo below needs neither.

```bash
git clone https://github.com/AndrewLee0430/shipreel.git
cd shipreel
pnpm install
pnpm build
```

**Demo with no API key.** `MOCK_LLM=true` replays recorded model responses for the fixture recording in
`fixtures/media/` (a made-up analytics app), so this run makes no network call to a model and costs nothing. It
still renders for real: about 5 minutes on an 8 GB laptop the first time, browser download included.

```bash
MOCK_LLM=true pnpm cli kit \
  --update fixtures/media/acme-export-demo.md \
  --recording fixtures/media/acme-export-demo.webm \
  --masks fixtures/media/acme-export-demo.masks.json \
  --cta https://acme-demo.test/reports \
  --locales en --kit-id acme-export-demo-en \
  --video 16:9 --carousel --gif --copy x,linkedin --changelog \
  --yes --out out/acme-export-demo-en
```

In PowerShell, set the variable first: `$env:MOCK_LLM = "true"`, then run the same command on one line (or with
`` ` `` at each line end instead of `\`). Two notices are expected: `.env not found` (the demo needs none) and a
warning that the fixture recording is 1280 px wide (record at 1920 px or wider for sharp output). The kit lands in
`out/acme-export-demo-en/`: a 29 s 1080p video, its cover, six carousel pages and a PDF, a GIF and a silent MP4
clip, the X and LinkedIn posts, the changelog entry, one JSON file per pipeline step and `cost.json`. The notes'
sentence "Exports handle up to 100,000 rows per report." is a fact the kit may state: every sentence of the notes
with a number or comparison is (`--fact` adds one the notes do not hold).

**Your own recording.** Copy `.env.example` to `.env` and set `LLM_API_KEY` to your OpenRouter key; the models are
preset there. Then:

```bash
pnpm cli kit --update notes.md --recording demo.mp4
```

Without `--yes` the CLI prints the brief and the storyboard and asks before rendering. `pnpm cli help` lists every
option (more ratios, a carousel, posts per platform, locales en and zh-TW, masks, a logo, music mood). Capturing
your website with `--url` also needs `CAPTURE_USER_AGENT` in `.env` and a one-time
`pnpm --filter @shipreel/capture exec playwright install chromium`.

Checks: `pnpm typecheck`, `pnpm lint` and `pnpm test:unit` (the unit tests; `pnpm test` adds real renders and takes
about 11 minutes).

## Use it from your coding agent

ShipReel ships an agent skill, [`skills/shipreel/SKILL.md`](skills/shipreel/SKILL.md), for Claude Code and Codex.
Install it into a project, or into your home folder for every project:

```bash
pnpm cli skill install --claude --project /path/to/your/project   # --codex or --all; --user instead of --project
```

Then ask your agent for a release kit from your recording and notes. With `--brain agent` the agent answers
ShipReel's AI steps itself, so no OpenRouter key is needed; the extracted frames, the screenshots and the notes then
go to your agent's model provider under its terms (OpenRouter's `data_collection: "deny"` does not apply). The agent
drives the CLI only through its JSON output (`--json`, `pnpm cli doctor`, `pnpm cli schema`, `--stills`); every
answer passes the same schemas and guardrails as a model's reply. The skill tells it to render only when you ask
and to state no number or comparison your notes do not back. The video still renders on your machine with Remotion
(see the licence note above).

## Where to read more

- [`docs/DESIGN.md`](docs/DESIGN.md): what the pipeline does, the principles and
  [guardrails](docs/DESIGN.md#guardrails) that shape it, [how quality is measured](docs/DESIGN.md#evaluation) and
  the [key decisions](docs/DESIGN.md#key-decisions) with their trade-offs.
- [`evals/`](evals/): the [public evaluation record](evals/PUBLIC_RECORD.md) and the experiment reports.
- [`apps/cli/README.md`](apps/cli/README.md): every CLI option and the output folder.
- How it was built: one founder working with Claude Code.
