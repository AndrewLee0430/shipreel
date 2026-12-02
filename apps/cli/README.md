# apps/cli — `@shipreel/cli`

The local pipeline CLI, the open-source product ([`docs/DESIGN.md`](../../docs/DESIGN.md)). On your own machine it runs the pure pipeline functions in order: `ingest.upload` (and `ingest.url` with `--url`) → `analyze` → `brief` → `storyboard` → `render` + `media.derive` → `copy`. The AI steps are answered by OpenRouter (the default) or by your own coding agent (`--brain agent`, no key); rendering needs ffmpeg and local Chromium.

```
pnpm cli kit --update notes.md --recording demo.webm [--masks masks.json] [--fact "…"] [--cta https://…] \
  [--video 16:9] [--carousel] [--gif] [--copy x,linkedin] [--changelog] [--locales en] [--template feature-drop] \
  [--yes | --autopilot] [--brain openrouter|agent] [--json] [--stills] [--from <step>] [--out <dir>]
pnpm cli edit --kit <dir> [--claim "…"] [--cta "…"] [--caption <sceneId>="…"]… [--hook <platform>=<1-3>]… \n  [--brain openrouter|agent] [--json]
pnpm cli doctor [--brain openrouter|agent] [--json]
pnpm cli schema <name> | --list
pnpm cli skill install (--claude | --codex | --all) (--project <dir> | --user) [--force]
pnpm cli research --url <product url> [--notes <file>] [--competitor <url>]…
pnpm cli matrix --kit out/kit-a --kit out/kit-b [--plan free]
pnpm cli help
```

`pnpm cli` builds the workspace packages it needs (the build log goes to stderr), then runs `apps/cli/dist/main.js` with `.env` loaded when present. Paths are relative to the repo root. `MOCK_LLM=true` replays recorded responses; set `MOCK_LLM=false` for real OpenRouter calls, and add `--record` to save them as replay fixtures.

## Making a kit

- **Confirmations:** without `--yes` or `--autopilot` the CLI prints the brief, then the storyboard, and asks before going on (it needs a terminal to ask in). `--yes` pre-confirms both, but red-flagged claims (unbacked numbers, comparisons, competitor names) still stop the run with exit code 3. `--autopilot` renders directly: no questions, a brief strict about facts, flags reported with the result.
- **Facts:** every sentence of the notes with a number, percentage, multiplier or comparison is a fact the kit may state, word for word (no model reads them out); guardrail 1 matches numbers by value, so "100,000" in the notes also backs "100k", and "3x" backs "3×". A number the notes do not hold stays flagged, and a comparison is backed only as the notes word it. `--fact` adds a fact the notes do not hold.
- **Changing the text:** `pnpm cli edit --kit <dir>` (next section). A hand edit of `steps/brief.json` or `steps/storyboard.json` followed by `--from storyboard` or `--from render` still works: earlier steps are loaded from their saved JSON and checked again (their schemas and the guardrails run on them as on fresh output), but nothing refuses a line over its limit.
- **Output folder** (`--out`, default `out/<kit id>`):
  - The selected deliverables only: `video-<ratio>-<locale>-<hash>.mp4`, `cover-…png`, `carousel-<locale>-<hash>-NN.png` + `.pdf`, `card-…png`, `clip-<hash>.gif` + `.mp4`, `copy-<platform>-<locale>.txt`, `changelog-<locale>.md`, `newsletter-<locale>.md` + `.html`.
  - `kit-args.json`: the kit command's arguments, written by the first run (a `--from` run keeps it), for `cli edit`.
  - `steps/<step>.json`: one envelope per step with prompt versions, models, template version and usage.
  - `cost.json`: wall and pipeline seconds per step, LLM calls by source, tokens and USD, render seconds and output bytes.
  - `work/`: normalized assets, frames and the watermark overlay, kept so the run can resume.
  - `handoff/` (`--brain agent`): the questions and your agent's answers. `stills/` (`--stills`): key stills and `contact-sheet.png`.
- **Masks:** `--masks` takes `{"assetFile": "<upload file name>", "masks": [[x, y, w, h]]}` or an array of such entries. Boxes are normalized to the frame and drawn as opaque blocks in every visual output (not in the frames the models read).
- **Brand:** colors are inferred from the frames, or from the product page with `--url`. `--brand-color` overrides them.

## Editing a finished kit

`pnpm cli edit --kit <dir>` applies the 20 s preview's and the results page's rules (PRD F-4, F-5) to a kit folder. With no edit flag it lists the editable lines (the claim, the CTA, each scene's line by scene id, with its limit in characters, spaces not counted) and each post's 3 hooks.

- `--claim`, `--cta`, `--caption <sceneId>=<text>` change lines in the kit's first locale. A line over its limit (or a claim over 10 words, 15 characters in Chinese), or a main line emptied, is refused with the limit (exit 2, `rejected`); a comparison the notes do not word, or a competitor name, is refused (exit 3, `red_flags`); nothing is saved then. A number typed in the edit is the user's own and counts as a fact. An accepted edit is a new version of `steps/brief.json` with its edit distance; in a kit with two locales one translation call carries it into the other (through the chosen brain). Then the storyboard is rebuilt in code and the videos, carousel, cards and GIF render again (files whose inputs did not change are reused). Posts are not rewritten.
- `--hook <platform>=<n>` makes the post of that platform open with its hook n (1–3, as listed); a hook with a red flag cannot be chosen. Only that post is written again (one `copy` call).
- `--brain`: who makes those calls (default: the brain the kit was made with). Under `--brain agent` an edit that needs one stops with exit 5 like a kit; answer the request and run the same edit again. Running the same edit again also finishes one that failed.
- `--json`: one JSON document (`pnpm cli schema edit`): `status` (`done`, `answer_needed`, `rejected`, `red_flags`, `failed`, `bad_input`), `briefVersion`, `changed`, `editDistance`, `rejected`, `lines`, `hooks`, the `files` rendered or written again (an older file with another hash in its name stays as the previous version), `flags`, `stills` and `contactSheet` (cut again when the kit was made with `--stills`), `pending` and `continue`, `cost`.
- The kit's arguments come from its `kit-args.json`, so the notes, recording and logo are read again from where the kit command found them. A kit folder made before `cli edit` has none: run its kit command once with `--from copy` (nothing renders; the posts are written again).

## Agents

- **`--brain agent`:** ShipReel calls no model and needs no key. Each AI step writes `<out>/handoff/<task>-<n>.request.json` (the prompt, the frame paths, the JSON Schema of the answer) and the run stops with exit code 5. The agent writes `<task>-<n>.answer.json` beside it as `{"fingerprint": "…", "answer": …}` and runs the printed command, which resumes with `--from`. Answers pass the same schemas and guardrails as a model's reply; a rejected one comes back with `lastError` (3 attempts). The frames and text go to the agent's own model provider, so OpenRouter's `data_collection: "deny"` does not apply.
- **`--json`:** one JSON document on stdout (`pnpm cli schema result`), every log line on stderr: `status` (`done`, `answer_needed`, `red_flags`, `declined`, `failed`, `bad_input`), `exitCode`, `files`, `pending` and `continue` on exit 5, `flags`, `skipped`, `stills`, `contactSheet`, `cost`. Run it as `pnpm -s cli …` so pnpm adds nothing to stdout.
- **`--stills`:** after the render, each video's key stills (every scene with its lines fully shown) and one contact sheet in `<out>/stills/`.
- **`doctor`:** can this machine make a kit with the chosen brain? Node, ffmpeg, the render browser, the music files, disk, free memory (below about 2.3 GB renders use one browser tab and run 2–3× slower), the brain's variables (set or missing, never their values). Exit 0, or 2 when a check fails.
- **`schema <name>`:** the JSON Schema of a handoff answer (`answer.<schemaName>`), a step file (`step.<step>`), the `--json` result of `kit` (`result`) or `edit` (`edit`), or `doctor`; `--list` names them.
- **`skill install`:** copies the agent skill (`skills/shipreel/`) into Claude Code's (`.claude/skills/shipreel`) or Codex's (`.agents/skills/shipreel`) skills folder, in a project (`--project <dir>`) or your home folder (`--user`), with this clone's absolute path written in so its commands run from any project. A folder holding something else stops the install unless `--force`.

## Other commands

- **`research`:** a Launch angles report from the product page, competitors and notes (PRD F-4).
- **`matrix`:** re-renders the confirmed storyboard of each kit folder under every template and ratio. It makes no LLM calls. It writes `matrix.md` and `matrix.json` with each video's size, length and render time. The default is the free plan, 720p with a watermark.

Exit codes: 0 done or declined, 1 failure (or a red flag on a resumed `--autopilot` run), 2 bad arguments or input (or an edit refused for its limit), 3 red flags under `--yes` (or in an edit), 4 OpenRouter credit limit, 5 answer needed (`--brain agent`).

Tests (`pnpm --filter @shipreel/cli test`) replay the demo responses on the fixture recording with real ffmpeg ingest and GIF output, and fake Remotion renderers.
