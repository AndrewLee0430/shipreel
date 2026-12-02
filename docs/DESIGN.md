# ShipReel design

How the pipeline works, the principles and guardrails that shape it, how quality is measured, and the decisions
behind it with their trade-offs. This page was written in November 2026 from the internal design documents (a PRD,
an architecture document and an evaluation spec, in Traditional Chinese), which are not published. Code comments
cite those documents by section ("ARCHITECTURE §9", "PRD F-5", "EVALS §5.1", "ADR 26"); this page summarises what
they decide for the CLI and the pipeline packages.

## What the pipeline does

**Input:** release notes (Markdown or plain text, up to 5,000 characters) and a screen recording (up to 90 s) or
screenshots. Optional: the product's website, a logo, facts the copy may state (`--fact`), a call-to-action link,
privacy masks, competitor URLs (only to keep their names out).

**Output:** a kit folder with videos in 16:9, 9:16 and 4:5, a carousel (PNG pages and a PDF), image cards, a GIF and
a silent MP4 of the proof moment, posts for X, LinkedIn, Threads, Instagram and YouTube Shorts, a changelog entry and
a newsletter blurb; plus one JSON file per pipeline step and `cost.json`.

| Step | Done by | What it does | Saved as |
|---|---|---|---|
| `ingest.upload` | ffprobe, ffmpeg | Validates the upload, normalises it to 30 fps H.264, extracts up to 40 frames (scene changes and one every 2 s, 768 px wide) and a 10 fps screen timeline (frame difference, loading skeletons, text density) used to pick stable frames | normalised video, frames, timeline |
| `ingest.url` | Playwright | With `--url`: captures up to 5 public pages (desktop, mobile, full page), the logo, brand colours, fonts and the page text. A blocked page returns `blocked` and no screenshots | screenshots, brand kit, page text |
| `analyze` | vision model | Reads the frames and the notes: what changed, for whom, 3–5 key moments with screen regions | `ProductUnderstanding` |
| `brief` | writer model | The claim, the call to action, 3 hooks per selected platform and the text of every scene; then the guardrails | `Brief` and scene text, with flags |
| `storyboard` | code only | Template, scene lengths, shots from the shot library, zoom boxes from the key moments, clip starts on stable frames, a music track and its beat | `Storyboard` |
| `render` | Remotion, pdf-lib, ffmpeg | A silent video per ratio and language, carousel pages and cards as stills, the PDF, then the audio mix | media files |
| `media.derive` | ffmpeg | The GIF, the silent MP4 and the video covers | media files |
| `copy` | writer model | Posts per platform (one style rule per platform), the changelog entry, the newsletter blurb | text files |

Every step writes its output as JSON with the model, prompt version and template version that produced it, and
`cost.json` records tokens, US dollars and latency per model call plus render seconds. `--from <step>` re-runs from
a step and loads everything before it from the saved files: to change wording, edit `steps/brief.json` or
`steps/storyboard.json` and re-run with `--from storyboard`. Without `--yes` the CLI prints the brief and the
storyboard and asks before rendering. Measured on one 8 GB laptop, a kit took 3.4–4.3 minutes and US$0.04–0.06 in
model calls ([`evals/PUBLIC_RECORD.md`](../evals/PUBLIC_RECORD.md), section c).

| Package | Role |
|---|---|
| `packages/schema` | Zod schemas: the only definition of the kit input, brand kit, brief, storyboard and output types |
| `packages/config` | The only place that reads environment variables; fails fast naming a missing one |
| `packages/capture` | Website capture: SSRF guard, robots.txt, blocked-page detection, brand colours, logo, tagline |
| `packages/media` | ffprobe and ffmpeg: validation, frames, screen timeline, masks, GIF, logo clean-up |
| `packages/ai` | The model gateway (OpenRouter, or handoff files for your coding agent), versioned prompts, the `analyze`, `brief`, `storyboard` and `copy` steps, the guardrails |
| `packages/compositions` | Remotion templates (feature-drop, improvements, integration, changelog), the shot library, layout checks |
| `packages/audio` | The CC0 music and sound-effect library with beat data, and the ffmpeg mix |
| `packages/evals` | The eval runner, checks, LLM judges and the local review pages |
| `apps/cli` | The CLI: a thin wrapper that calls the pipeline functions in order |
| `apps/web`, `packages/db` | A local web app and its database layer, built before the project became a CLI; frozen, not developed further |

By default, models are set by environment variables and reached only through OpenRouter, with
`data_collection: "deny"` on every request: a vision model for `analyze`, a writer model for the brief, scenes and
posts, a cheap model for routing, translation and shortening, and a judge model (a different family from the
writer) used only by the evals.
Recordings stay on your machine; the models receive extracted frames, screenshots, the notes and captured page text.
With `--brain agent` ShipReel calls no model: each question goes to a file that the user's own coding agent
answers, through the same schemas and guardrails, so the frames and text go to that agent's model provider instead
([`skills/shipreel/SKILL.md`](../skills/shipreel/SKILL.md)).

## Principles

Four product principles decide most trade-offs. Breaking one counts as a bug, not a judgment call.

1. **No canvas editor.** People change words (the claim, the call to action, each scene's caption) and privacy
   masks. Scene order, clips, zoom boxes, timing and template are decided by code; there is no timeline and no
   keyframes. Variety comes from templates and the shot library, not from manual editing.
2. **Product pixels are real.** Every piece of product UI in a video comes from the user's recording or screenshots,
   or from a captured public page. No model ever generates UI.
3. **Render directly; results are editable.** The pipeline has no approval gate: once the brief exists it renders,
   and changes re-render only what they affect. The one exception is a line that guardrail 1 or 2 still flags after
   the retries (an unbacked number or comparison, a competitor name): it is never rendered. The CLI has no preview,
   so such a line fails the step. A flagged hook is never used; a platform whose three hooks are all flagged gets no
   post. The CLI can still pause for an operator to read the brief and storyboard; `--yes` and `--autopilot` skip
   that pause, never the flags.
4. **No fabricated claims.** Kit copy never contains numbers, comparisons or competitor names the user gave no basis
   for. The one exception: the video's closing tagline may quote the user's own website word for word (the hero
   heading or subheading, the meta description, or the page title after the brand name; 2–10 words; no question
   mark, URL, button or navigation text, call-to-action phrase or comparing line such as "alternative to" or "vs").
   With no such line, the closing scene shows only the brand.

## Determinism

- **Models write structured data, code draws pixels.** Model output is JSON validated against the Zod schemas; a
  failed validation is retried with the error, at most twice, then the step fails.
- **Same storyboard, same video.** The same storyboard JSON and template version render the same output. Output
  files are named by a hash of the storyboard, template version, output spec, brand kit, assets, music, transition
  level and mix version, so an unchanged output is reused instead of rendered again; covers, carousel pages and the
  GIF leave music and transitions out of their hash, so a music change re-renders only the videos.
- **Choices are written down.** Shots are picked from the shot library with a seed of `hash(kitId + templateId)` and
  stored in the storyboard; a larger library later does not change an old storyboard.
- **Audio is fixed.** The music and sound effects are CC0 files. Remotion renders silent video; ffmpeg mixes with
  fixed parameters and two-pass loudness normalisation, and any change to the mix bumps `MIX_VERSION`.
- **A fixed workflow.** The step order is code. Models produce data at fixed points (`analyze`, `brief` with the
  scene text, `copy`, the cheap model's shortening, the optional `--intent` router and `research` angles); they never
  choose the next step.

## Guardrails

Deterministic checks run after every model call that writes kit text (`packages/ai/src/guardrails`); none of them
asks the model to behave. Each result is recorded as a flag with its rule.

1. **Unbacked claims.** A number, percentage or comparative word ("faster", "best", "2×") that is not in the facts
   the user provided is flagged. The own-site tagline (principle 4) counts as backed only when it appears verbatim in
   the captured page text and no other rule flags or changes it.
2. **Competitor names.** Names and domains from `--competitor` are removed from every output and flagged.
3. **Length.** Every format has a length limit, and every scene line a reading budget from one function,
   `measureReading` (English ≤ 17 characters per second, Traditional Chinese ≤ 9 characters per second, over the
   scene's duration). A line over its limit goes to the cheap model to be shortened, then is checked again, at most
   twice; if it is still over, it is kept and flagged `length`.
4. **Simplified Chinese** in Traditional Chinese output is flagged.
5. **Banned words** from a list are flagged.
6. **Instagram captions** carry no URL; one found is removed and the call to action rewritten.
7. **Reference leak.** A run of 8 English words or 12 Chinese characters shared with a reference site's text is
   removed and flagged.

When the brief or a scene line breaks rule 1 or 2, the call is repeated with the failure fed back, at most twice;
in the CLI a line still flagged after that fails the step (exit code 3 under `--yes`).

Capture follows its own rules: an identifiable user agent with a contact URL, robots.txt respected, http and https
only, private, loopback, link-local and cloud-metadata addresses refused, 30 s per page and at most 5 pages. A 403,
a 503 or a bot-challenge page marks the site `blocked`; the user uploads screenshots instead.

## Evaluation

Most of a kit has a right answer; only a small part is taste. The evals split them into layers and never ask for a
1–10 score, only pass or fail and "which of two is better".

| Layer | Question | Method | State |
|---|---|---|---|
| A | Is anything objectively wrong? | 19 deterministic checks (A01–A19): unbacked claims, PII under masks, lengths, safe areas, contrast, pacing, reading speed, render sizes, capture and router checks. The text checks are the guardrail functions themselves | Measured |
| B | Are the intermediate answers right (key moments, facts, masks)? | Metrics against human labels (B01–B08) | Not measured: no labels exist |
| C | Is it good, and is the new version better? | 7 pass/fail criteria (C01–C07) judged by a model from a different family than the writer, and blind pairwise comparison of the rendered videos by a person | Judges ran once, **uncalibrated**; pairwise on 1–4 cases |
| D | Do people use and post the kits? | Product usage data | Not applicable: there is no hosted product |

- The **safety class** of A (A01 claims, A02 PII, A03 length, A12 render, A15–A19) must pass 100 % before a version
  replaces the current one; the same functions run inside the pipeline.
- The runner calls the same pure functions and the same template choice as the CLI, so an eval cannot drift from the
  product (an early round that did not was thrown away; see the record).
- Cost is capped: a run is estimated from measured costs first and refused over the monthly budget, and every model
  call is appended to a spend ledger as it happens. `pnpm eval help` lists the commands.
- The judges were meant to be calibrated against human labels. That labelling round was dropped, so judge verdicts
  are reported as the judge's own and uncalibrated.

Results, with run names, dates, sample sizes and limits: [`evals/PUBLIC_RECORD.md`](../evals/PUBLIC_RECORD.md).

## Key decisions

The numbers are the internal decision records (ADRs) that code comments cite.

**1. Code renders the pixels, not a generative video model (ADR 1).** Templates in Remotion lay out the user's own
footage. Trade-off: the UI shown is real, on brand and reproducible, but a kit can only do what the templates do,
and it needs footage or screenshots. Rejected: generative video models, which invent UI.

**2. Steps are pure functions; the CLI is a thin wrapper (ADRs 2 and 20).** `analyze`, `brief`, `storyboard` and
`copy` are `(input, config) => output` functions in packages; the CLI calls them in order in one process, and the
hosted design would have wrapped the same functions in queue workers, never inside an HTTP request. Trade-off: one
kit runs for minutes on one machine with no queue, but every step can be run, tested and evaluated on its own.
Rejected: serverless or edge orchestration of long jobs; building the hosted parts before the pipeline was proven.

**3. Guardrails are deterministic checks (ADR 7).** Rules run as code after generation. Trade-off: they are
predictable and testable, and the evals reuse them, but they are literal: a number the user wrote in the notes can
still be flagged unless it is also passed with `--fact`. Rejected: asking the model not to fabricate.

**4. A fixed workflow, not an agent (ADR 13).** The path is always capture, analysis, brief, storyboard, render,
copy; the only loops are bounded retries. Trade-off: predictable cost and latency, failures that point to one step,
and per-step evals, at the price of a path that cannot adapt to an unusual input. Rejected: letting a model plan the
pipeline. An agent-edited video is used only as an eval benchmark.

**5. Pass/fail criteria and pairwise comparison, no scores (ADR 14).** Trade-off: people and models answer binary
and pairwise questions consistently, while 1–10 scores drift; but pairwise needs a person and rendered videos, and
the judges stay uncalibrated without labels. Rejected: 1–10 ratings by an LLM.

**6. Creativity from template variants and prompts, not temperature (ADR 16).** `--creative` picks bolder shots and
asks for bolder hooks; `--transitions fewer|default|varied` is a deterministic render-time plan that re-renders only
the videos. Trade-off: temperature only changes text, raises unbacked content and invalid JSON (more retries, more
cost), and some reasoning models do not expose it. Rejected: temperature as the creativity knob.

**7. A blocked capture is not bypassed (ADR 17).** An identifiable user agent, robots.txt, and `blocked` on 403, 503
or a challenge page; the user uploads screenshots instead. Trade-off: some sites give no capture, in exchange for no
legal or terms-of-service risk and no arms race; uploads are the main path anyway. Rejected: disguised browsers,
residential proxies, solving challenges.

**8. Variety from a seeded shot library (ADR 21).** Shots are chosen with `hash(kitId + templateId)` as the seed and
written into the storyboard. Trade-off: kits do not all look alike and a storyboard always renders the same video,
but variety is bounded by the library. Rejected: picking at random at render time (not reproducible); three fixed
motion styles (every kit looks the same).

**9. Settings come from explicit controls, not from parsed text (ADR 24).** Formats, ratios and music mood come from
flags. Free text goes only to a cheap router model (`--intent`) that reads the language and the facts quoted
verbatim. Trade-off: faster (3.1 s for the router against 9.9 s when one model parsed every setting from the text)
and formats are never misread, but people must use the flags. Rejected: parsing every setting from free text;
letting an agent decide what to make.

**10. Better rules before a bigger model (ADR 26).** In blind reviews (one reviewer, 4 cases each, October 2026) a
stronger writer won 37.5 % of comparisons at 1.48× the cost, while new storyboard rules (v3 against v2, same writer)
won 75 % at about the same cost. The structure an agent-edited video used (a set-up before the proof, short labels,
context shots) was written into the changelog template and storyboard v3 as rules. Trade-off: the writer stays the
cheaper model and the gap to the agent-edited video is not closed. Rejected: switching to the stronger writer; an
agent editing videos inside the pipeline.

**11. A local open-source pipeline (ADR 27).** The CLI, the pipeline packages and the eval record are the project;
the hosted service that was designed around them (queue workers, accounts, short links) was not built and stays a
design. Trade-off: anyone can run and inspect it, but every user brings their own model key, ffmpeg and machine.
Rejected: continuing to build the hosted service; publishing a reduced version with a single template.

## Not built

- OCR mask suggestions: masks come only from the operator (`--masks`).
- Fetching update text from changelog or release URLs: the CLI needs the notes as a file.
- The hosted pieces: `apps/worker`, `apps/links` and `infra/` are empty shells.
- Brand fonts outside the bundled set (Inter, Noto Serif, JetBrains Mono, Noto Sans TC) fall back to their class.
