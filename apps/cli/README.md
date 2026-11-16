# apps/cli — `@shipreel/cli`

The local pipeline CLI, the open-source product (ARCHITECTURE §4, ADR 20 and 27). On your own machine it runs the same pure pipeline functions the workers will wrap, in order: `ingest.upload` (and `ingest.url` with `--url`) → `analyze` → `brief` → confirm → `storyboard` → confirm → `render` + `media.derive` → `copy`. It needs only OpenRouter, ffmpeg and local Chromium.

```
pnpm cli kit --update notes.md --recording demo.webm [--masks masks.json] [--fact "…"] [--cta https://…] \
  [--video 16:9] [--carousel] [--gif] [--copy x,linkedin] [--changelog] [--locales en] [--template feature-drop] [--yes]
pnpm cli matrix --kit out/kit-a --kit out/kit-b [--plan free]
pnpm cli help
```

`pnpm cli` builds the workspace packages it needs, then runs `apps/cli/dist/main.js` with `.env` loaded when present. Paths are relative to the repo root. `MOCK_LLM=true` replays recorded responses; set `MOCK_LLM=false` for real OpenRouter calls, and add `--record` to save them as replay fixtures.

- **Confirm before render (PRD §2 principle 3):** the CLI prints the brief, then the storyboard, and asks before going on. `--yes` pre-confirms both, but red-flagged claims (unverified numbers, comparatives, competitor names) still stop the run with exit code 3. To change a brief or storyboard, edit `steps/brief.json` or `steps/storyboard.json`, then re-run with `--from storyboard` or `--from render`. Earlier steps are loaded from their saved JSON.
- **Output folder** (`--out`, default `out/<kit id>`):
  - The selected deliverables only: `video-<ratio>-<locale>-<hash>.mp4`, `cover-…png`, `carousel-<locale>-<hash>-NN.png` + `.pdf`, `card-…png`, `clip-<hash>.gif` + `.mp4`, `copy-<platform>-<locale>.txt`, `changelog-<locale>.md`, `newsletter-<locale>.md` + `.html`.
  - `steps/<step>.json`: one envelope per step with prompt versions, models, template version and usage.
  - `cost.json`: wall and pipeline seconds per step, LLM calls, tokens and USD, render seconds and output bytes. Phase 0 render compute costs US$0.
  - `work/`: normalized assets, frames and the watermark overlay, kept so the run can resume.
- **Masks:** `--masks` takes `{"assetFile": "<upload file name>", "masks": [[x, y, w, h]]}` or an array of such entries. Boxes are normalized to the frame and drawn as opaque blocks in every visual output.
- **Brand:** colors are inferred from the frames, or from the product page with `--url`. `--brand-color` overrides them.
- **`matrix`:** re-renders the confirmed storyboard of each kit folder under every template and ratio. It makes no LLM calls. It writes `matrix.md` and `matrix.json` with each video's size, length and render time. The default is the free plan, 720p with a watermark.

Exit codes: 0 done or declined, 1 failure, 2 bad arguments or input, 3 red flags under `--yes`, 4 OpenRouter credit limit.

Tests (`pnpm --filter @shipreel/cli test`) replay the demo responses on the fixture recording with real ffmpeg ingest and GIF output, and fake Remotion renderers.
