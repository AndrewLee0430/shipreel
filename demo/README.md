# ShipReel demo kits

Generated on 2026-10-13 with `pnpm cli kit` on the founder's machine (Windows 11, Node 22.19, ffmpeg 9.0.2, real OpenRouter calls). `demo/input/` was empty, so the input is the fixture recording `fixtures/media/acme-export-demo.webm` (15.5 s, 1280×720, a scripted demo of one-click CSV export in a fictional analytics app) with the update text `fixtures/media/acme-export-demo.md`. Only this README is committed. The kit folders under `demo/` are git-ignored, so re-run the commands below to get the files.

## Commands

```
MOCK_LLM=false pnpm cli kit --update fixtures/media/acme-export-demo.md \
  --recording fixtures/media/acme-export-demo.webm --masks fixtures/media/acme-export-demo.masks.json \
  --fact "Exports handle up to 100,000 rows per report." --cta https://acme-demo.test/reports \
  --video 16:9 --carousel --gif --copy x,linkedin --changelog \
  --locales en --kit-id acme-export-demo-en --out demo/kits/acme-export-demo-en --yes --record
```

The zh-TW kit is the same command with `--locales zh-TW --kit-id acme-export-demo-zh-tw --out demo/kits/acme-export-demo-zh-tw`. `--yes` pre-confirms the brief and storyboard; without it the CLI prints both and asks before rendering.

## Time and cost per kit

| Measure | en | zh-TW |
|---|---|---|
| Pipeline time (ingest to last file) | 175.7 s | 181.4 s |
| Render and encode time (sum over files) | 114.2 s | 113.2 s |
| LLM calls | 4 | 4 |
| Tokens in / out | 16809 / 3347 | 17094 / 4697 |
| LLM cost | US$0.0425 | US$0.0559 |
| Render cost (local machine, Phase 0) | US$0 | US$0 |
| **Total cost per kit** | **US$0.0425** | **US$0.0559** |
| Output size | 3.91 MB | 3.72 MB |

Seconds per step:

| Step | en | zh-TW |
|---|---|---|
| ingest.upload | 9.7 s | 9.9 s |
| analyze | 17.4 s | 16.0 s |
| brief | 6.6 s | 11.8 s |
| storyboard | 3.6 s | 7.2 s |
| render | 130.0 s | 126.0 s |
| copy | 8.4 s | 10.5 s |

LLM cost per step (en): analyze US$0.0147 (google/gemini-3.8-flash), brief US$0.0097, storyboard US$0.0060, copy US$0.0120. Models: google/gemini-3.8-flash, anthropic/claude-sonnet-5.5. The render step is 15.8 s of setup (Remotion bundle and local asset server, once per run) plus the per-file times: the 16:9 video, the cover, the carousel pages, the PDF, the GIF and the silent MP4. Machine: Intel i5-8250U laptop, 4 cores / 8 threads.

## Output files

### English kit (`--locales en`)

Folder `demo/kits/acme-export-demo-en/` · template feature-drop@1.1.0 · plan team · locale en

| File | What it is | Size |
|---|---|---|
| `carousel-en-d1cb7e37bfac-01.png` | Carousel page (PNG 1080×1350) | 56.6 kB |
| `carousel-en-d1cb7e37bfac-02.png` | Carousel page (PNG 1080×1350) | 117.4 kB |
| `carousel-en-d1cb7e37bfac-03.png` | Carousel page (PNG 1080×1350) | 256.5 kB |
| `carousel-en-d1cb7e37bfac-04.png` | Carousel page (PNG 1080×1350) | 247.5 kB |
| `carousel-en-d1cb7e37bfac-05.png` | Carousel page (PNG 1080×1350) | 86.3 kB |
| `carousel-en-d1cb7e37bfac-06.png` | Carousel page (PNG 1080×1350) | 44.1 kB |
| `carousel-en-d1cb7e37bfac.pdf` | Carousel PDF | 615.6 kB |
| `changelog-en.md` | Changelog entry (Markdown) | 0.7 kB |
| `clip-7c1ea3c746c2.gif` | GIF of the proof moment | 519.8 kB |
| `clip-d7dedf180629.mp4` | Silent MP4 of the same clip | 100.7 kB |
| `copy-linkedin-en.txt` | LinkedIn post | 0.6 kB |
| `copy-x-en.txt` | X post | 0.3 kB |
| `cover-16x9-en-7fcb71e7d110.png` | Video cover (PNG) | 287.5 kB |
| `video-16x9-en-ecf3bdf9359e.mp4` | Video (H.264, silent) | 1.57 MB |

Also in the folder: `cost.json`, `steps/` (one JSON per step: ingest.upload, analyze, brief, storyboard, render, media.derive, copy) and `work/` (normalized recording, frames).

### Traditional Chinese kit (`--locales zh-TW`)

Folder `demo/kits/acme-export-demo-zh-tw/` · template feature-drop@1.1.0 · plan team · locale zh-TW

| File | What it is | Size |
|---|---|---|
| `carousel-zh-TW-5ae5e7024fd0-01.png` | Carousel page (PNG 1080×1350) | 57.2 kB |
| `carousel-zh-TW-5ae5e7024fd0-02.png` | Carousel page (PNG 1080×1350) | 114.1 kB |
| `carousel-zh-TW-5ae5e7024fd0-03.png` | Carousel page (PNG 1080×1350) | 254.0 kB |
| `carousel-zh-TW-5ae5e7024fd0-04.png` | Carousel page (PNG 1080×1350) | 256.1 kB |
| `carousel-zh-TW-5ae5e7024fd0-05.png` | Carousel page (PNG 1080×1350) | 58.9 kB |
| `carousel-zh-TW-5ae5e7024fd0-06.png` | Carousel page (PNG 1080×1350) | 47.5 kB |
| `carousel-zh-TW-5ae5e7024fd0.pdf` | Carousel PDF | 605.7 kB |
| `changelog-zh-TW.md` | Changelog entry (Markdown) | 0.6 kB |
| `clip-0ad3333301b9.gif` | GIF of the proof moment | 519.8 kB |
| `clip-3c494271435e.mp4` | Silent MP4 of the same clip | 100.7 kB |
| `copy-linkedin-zh-TW.txt` | LinkedIn post | 0.7 kB |
| `copy-x-zh-TW.txt` | X post | 0.3 kB |
| `cover-16x9-zh-TW-571e2d789035.png` | Video cover (PNG) | 147.9 kB |
| `video-16x9-zh-TW-4ab008384ed7.mp4` | Video (H.264, silent) | 1.55 MB |

Also in the folder: `cost.json`, `steps/` (one JSON per step: ingest.upload, analyze, brief, storyboard, render, media.derive, copy) and `work/` (normalized recording, frames).

## More fixtures and the S5 stage-exit matrix

Two more fixtures were recorded from the local fixture app (`pnpm --filter @shipreel/capture build && node packages/capture/dist/scripts/record-matrix-fixtures.js`) and run as default kits (16:9 video, carousel, X and LinkedIn copy):

| Kit | Input | Template | Pipeline time | Cost |
|---|---|---|---|---|
| `acme-slack-alerts` | recording, 15.4 s | integration@1.1.0 | 158.7 s | US$0.0367 |
| `acme-dark-mode` | 3 screenshots | improvements@1.1.0 | 117.7 s | US$0.0285 |

`pnpm cli matrix` re-rendered each kit's confirmed storyboard under every template and ratio: 3 fixtures × 3 templates × 3 ratios = 27 videos. Every video was checked with ffprobe. It ran on the free plan (720p with watermark) to keep the run short. Output is in `demo/matrix/` (`matrix.md` lists every video).

| Measure | Value |
|---|---|
| Videos rendered | 27 of 27 |
| Render time per video | 22.4 s to 47.6 s, mean 37.2 s |
| Whole matrix, wall clock | 17.4 min (tests ran on the same machine at the same time) |
| Sizes | 16:9 1280×720, 9:16 720×1280, 4:5 720×900 |

## What to look at

- **Claims:** every number in the copy comes from the one `--fact`. Neither run raised a guardrail flag.
- **Masks:** the signed-in email in the top bar is covered by an opaque block in the video, the GIF and the silent MP4. No carousel page shows the top bar.
- **Audio:** videos are silent until a music library is licensed (BACKLOG H7).
- **Brand colors** are inferred from the frames. The Slack kit picked the Slack purple from the recording; `--brand-color` overrides it.
- **Zoom:** each showcase zooms to its key moment and stays there. When the moment ends early in the clip (the last showcase), the rest of the scene stays zoomed on a screen that has moved on.
- **Key-moment timing** comes from frames taken at scene changes and every 2 s, so a carousel still can show the step just before or after the described state.


## UX1 real runs (2026-10-15, through the local web app)

Both kits ran from `/quick` of `apps/web` (`MOCK_LLM=false pnpm dev`, posted the way the page posts): `--intent --autopilot`, no confirmation stop, the text decides the outputs. Input: the Vela recording `demo/input/research-demo.mp4` (13.8 s, 1440×828), website `https://vela.an-tho.com` (3 pages captured, logo captured), reference `https://posthog.com` (captured: sans, light, small radius, compact), notes `demo/input/update.md` (zh-TW). Folders are git-ignored; each holds the page's snapshot as `ux1-snapshot.json`.

### `ux1-quick` — the notes plus one line of request

Text = the notes + 「做 16:9 和 9:16 影片、carousel 和 GIF，X 和 LinkedIn 文案，加 changelog。」, no chips, language "same as the text".

| Measure | Value |
|---|---|
| Intent (gpt-6-luna) | 16:9 + 9:16, carousel, GIF, X + LinkedIn, changelog, zh-TW, feature-drop, confidence 0.96; 1 fact copied from the text |
| Pipeline time | 331.0 s (intent 9.9, ingest + capture 35.5, analyze 13.8, brief 8.4, storyboard 4.5, render 248.3, copy 10.5) |
| Render and encode (sum over files) | 206.9 s, 13 files, 2.2 GB free memory |
| LLM | 5 calls, 15,620 in / 4,479 out tokens, US$0.0476 (intent 0.0004, analyze 0.0127, brief 0.0123, storyboard 0.0079, copy 0.0142) |
| Output | 16 files, 12.3 MB |
| Logo | captured from the website (`work/capture/logo.png`), shown in the hook (top right) and the CTA |
| Stills (B1) | showcases at 9.4 s, 9.4 s, 10.0 s: the two early moments borrow the first settled frame, so no carousel page shows the loading skeleton |
| Brief | claim 「自然語言查詢，附可驗證來源」, audience new users, proof moment 10.0 s (the references panel); no flags |

### `ux1-research` — Research mode, angle 1

`pnpm cli research --url https://vela.an-tho.com --notes demo/input/update.md --competitor https://www.openevidence.com --competitor https://consensus.app --reference https://posthog.com --locale zh-TW --record` (57.8 s: capture 44.7 s, angles 13.0 s; 1 writer call, 3,789 in / 1,321 out tokens, US$0.0208; the response is now the `angles` MOCK fixture). Both competitor sites answered with a bot challenge, so they were skipped without bypass and the report lists them under "blocked"; a second run with two other competitors was stopped by the machine running out of memory and was not repeated. The report (`demo/kits/ux1-research/research/steps/angles.json`):

- Audience: 以非英語工作的醫療專業人員，需要快速查到可查證的臨床與藥品資料。
- Angle 1 「答案附上可驗證的資料來源」, hook 「醫療問題的答案，不只要說得通，更要查得到出處。」, tone 沉穩、可信、專業, ratios 16:9 + 4:5, evidence "Vela cites every source and flags where local guidance may differ."
- Angle 2 「用自然語言查臨床文獻」 (9:16 + 16:9), angle 3 「用母語提問，也能得到證據」 (4:5 + 9:16); every evidence line is verbatim page text; no flags.

"Use this angle" on angle 1 fills the Quick form with the notes + claim + hook + "Tone: …" and the ratio chips 16:9 + 4:5, and submits:

| Measure | Value |
|---|---|
| Intent | 16:9 + 4:5 (chips), carousel, X + LinkedIn, zh-TW, feature-drop, tone hint 「沉穩、可信、專業」, confidence 0.95, no facts |
| Pipeline time | 286.6 s (intent 5.8, ingest + capture 37.4, analyze 20.9, brief 10.8, storyboard 6.7, render 197.4, copy 7.8) |
| Render and encode | 191.8 s, 11 files |
| LLM | 5 calls, 15,629 in / 5,126 out tokens, US$0.0520 (intent 0.0002, analyze 0.0148, brief 0.0144, storyboard 0.0113, copy 0.0113) |
| Output | 13 files, 10.4 MB |
| Logo | captured from the website; hook and CTA |
| Stills | 9.4 s, 9.4 s, 10.0 s (B1) |
| Brief | claim 「醫療問題的答案，附上可查證出處」 (the angle's claim, reworded within 15 characters), audience new users, proof 10.0 s; no flags |

Total spend for the UX1 runs: US$0.1204 (two kits US$0.0996, research US$0.0208).

## UX2 real runs (2026-10-15, the one-page app)

Posted to the page's API with the same form the page sends (the page itself was driven once in Chromium by `apps/web/src/e2e.test.ts` with MOCK_LLM, 276 s). Inputs as in UX1: `demo/input/research-demo.mp4`, website `https://vela.an-tho.com`, style reference `https://posthog.com`, notes `demo/input/update.md` (zh-TW). The page's default chips (16:9 + Carousel) were left as they are.

### `ux2-quick`

| Measure | Value |
|---|---|
| Intent | 16:9 + carousel (chips), X + LinkedIn, zh-TW, feature-drop, confidence 0.98, no facts |
| Pipeline time | 293.5 s (intent 5.4, ingest + capture 51.2, analyze 13.7, brief 13.3, storyboard 7.3, render 195.1, copy 7.4) |
| Render and encode | 177.7 s, 9 files, about 0.9 GB free memory at the start |
| LLM | 5 calls, 15,352 in / 4,344 out tokens, US$0.0494 (intent 0.0002, analyze 0.0124, brief 0.0162, storyboard 0.0098, copy 0.0107) |
| Output | 11 files, 8.3 MB |
| Logo | captured from the website; hook and CTA |
| Stills | 9.4 s, 9.4 s, 10.0 s |
| Brief | claim 「自然語言查文獻，來源可驗證」, audience a role, proof 10.0 s; no flags |

### Find angles → Use this angle → Create

Research with competitors `https://elicit.com` and `https://scite.ai` (117.4 s: capture 102.9 s, angles 14.5 s; 1 writer call, 4,752 in / 1,871 out tokens, US$0.0282). scite.ai answered with a bot challenge and was skipped; elicit.com was captured and its five taglines are listed as phrases to avoid ("AI for research & decision-making", "the most accurate AI product for scientific research", …). The report came back in English: the page sent "same as the text" and the research form fell back to the CLI's English default. Fixed the same day (the form now follows the notes' script); this report was not re-run.

- Audience: healthcare professionals who need medical answers in languages other than English.
- Angle 1 "Every answer comes with sources you can verify." (16:9 + 4:5), angle 2 "Ask in plain language and Vela searches drug labels." (9:16 + 4:5), angle 3 "Medical search built for clinicians working beyond English." (9:16 + 4:5 + 16:9); every evidence line is verbatim page text; no flags.

"Use this angle" on angle 1 fills "What to say" with the notes + claim + hook + "Tone: Calm, credible, precise." and presses the 16:9 and 4:5 chips; Create ran straight through (`ux2-research`):

| Measure | Value |
|---|---|
| Intent | 16:9 + 4:5 (chips), carousel, X + LinkedIn, zh-TW, feature-drop, tone hint "Calm, credible, precise.", confidence 0.95; 3 passages copied as facts (none holds a number; harmless) |
| Pipeline time | 481.2 s (intent 9.2, ingest + capture 55.9, analyze 11.7, brief 8.5, storyboard 4.0, render 386.6, copy 5.3) |
| Render and encode | 369.3 s for two 1080p videos + carousel with under 1 GB free memory (UX1's same selection took 191.8 s with 2.2 GB free) |
| LLM | 5 calls, 15,725 in / 3,594 out tokens, US$0.0377 |
| Output | 13 files, 11.8 MB |
| Logo | captured from the website |
| Brief | claim 「用自然語言查文獻，答案附來源」, audience new users; no flags |

Total spend for the UX2 runs: US$0.1153 (Quick 0.0494, research 0.0282, angle kit 0.0377).

## UX3 real runs (2026-10-18, the thread)

Driven through the thread's API with the same forms the page sends (`POST /api/uploads`, then `POST /api/turns` three times; the page itself was driven in Chromium by `apps/web/src/e2e.test.ts` with MOCK_LLM). Inputs: `demo/input/research-demo.mp4` (13.8 s, 2.3 MB) attached with the Recording button, `demo/input/update.md` (zh-TW) as the text, website `https://vela.an-tho.com` in the brand bar, no style reference, the default chips 16:9 + Carousel and Upbeat. About 1 GB free memory.

### `ux3-create` — the create turn

| Measure | Value |
|---|---|
| Upload | validated with ffprobe in 0.3 s (chip: research-demo.mp4 · 13.8 s) |
| Router | `create`, zh-TW, no facts, confidence 0.99; 3,144 ms model latency, 3.5 s for the turn request (`steps/intent.json`) |
| Pipeline time | 169.9 s (ingest + capture 34.8, analyze 15.7, brief 10.8, storyboard 6.3, render 96.5, copy 5.8); 174.8 s wall from the turn to `done` |
| Render and encode | 90.7 s, 9 files |
| LLM | 4 calls after the router, 14,148 in / 3,478 out tokens, US$0.0421 (analyze 0.0126, brief 0.0137, storyboard 0.0098, copy 0.0060); the router's own call is not in this kit's `cost.json` (fixed the same day: a create turn now loads `steps/intent.json` as a reused step, so its call counts) |
| Output | 11 files, 8.1 MB: 16:9 MP4, cover, 6 carousel PNG + PDF, X + LinkedIn posts |
| Music | Upbeat → "Motivation To Wake Up" (pro-sensory), drop on the claim, −14 LUFS |
| Logo | captured from the website; accent #ff8e6e (low confidence) |
| Brief | claim 「用自然語言查醫療文獻並附來源」, audience new users, CTA 「試用文獻查詢」 → the website; no flags |

### "Calmer music" — an edit turn on the same kit

| Measure | Value |
|---|---|
| Phases | `videos` only; reused ingest.upload, analyze, brief, storyboard (the log says so; no model call) |
| Time | 69.2 s (render 16:9 again with the calm track), 69.5 s wall |
| Music | Calm → "Advertisements" (holizna); same storyboard, drop on the claim |
| Files | the 16:9 MP4 and cover replaced (new hashes), the carousel and posts kept; still 11 files |
| Cost | US$0 (no model call); kit total still US$0.0421 |

### "Find angles" — on the same thread

Research on the website with the notes as text and no competitors (36.7 s wall: capture 23.9 s, angles 12.1 s; 1 writer call, 3,219 in / 1,362 out tokens, US$0.0201). Report in zh-TW (follows the notes' script): audience a role (「以英語以外語言執業的醫療專業人員」), angle 1 「每個答案都附可驗證的來源」 (16:9 + 4:5), angle 2 「用自然語言查最新臨床文獻」 (9:16 + 4:5), angle 3 「用母語提問，用母語得到答案」 (9:16 + 16:9); every evidence line is verbatim page text; no flags, nothing blocked. "Make the kit with this angle" fills the composer and presses the angle's ratios; not run this time.

Total spend for the UX3 runs: US$0.0622 (kit 0.0421, research 0.0201) plus the router's cheap call. The `ux3-create` folder also holds `ux3-summary.json` with the three turns' snapshots.

## UX3.1 real runs (2026-10-19, the thread in Chrome)

The page itself, driven in Chrome (Claude in Chrome) on `http://localhost:3000` with `MOCK_LLM=false pnpm dev`. Inputs: `demo/input/research-demo.mp4` (13.8 s, 1440×828, 2.3 MB) with the Recording button, the zh-TW text of `demo/input/update.md`, chips 16:9 + Carousel PDF and Calm, no website until the last two turns. About 1.9 GB free memory. Folders: `demo/kits/ux31-thread` (the kit, with every turn's `snap-*.json`), `ux31-angles-notes`, `ux31-angles-site` (git-ignored).

Startup: the first `GET /api/env` answered in 1.6 s (the founder saw 44 s on 2026-10-18), the next in 0.04 s (cached). `curl -r 0-99` on a video answered `206 Partial Content`, `content-range: bytes 0-99/5196469`, `accept-ranges: bytes`.

| Turn | Wall time (click → done) | Model calls | Cost | Result |
|---|---|---|---|---|
| Create kit | 180 s (pipeline 173.8 s: ingest 7.6, analyze 14.9, brief 8.7, storyboard 5.7, render 132.2, copy 4.6) | router + 4 | US$0.0401 | 11 files, 7.7 MB, all `-zh-TW-`; calm track "Advertisements"; claim 「用自然語言查醫療問題並附來源」; router zh-TW, confidence 0.99, 4.3 s |
| Calmer music | 66 s (job 64.9 s) | 0 | US$0 | "Advertisements" → "Beautiful City"; videos only (ingest, analyze, brief, storyboard reused); cover `ad93ea600d61` and carousel kept |
| Calmer music | 69 s (65.0 s) | 0 | US$0 | "Beautiful City" → "Day Jobs", the calmest track; a third press answers "Already the calmest track" with "No music" |
| Bolder motion | 60 s (58.2 s) | 0 | US$0 | video 17.5 → 17.8 s; cuts on the 171.4 BPM beat, anchored at the claim; bolder entrances, cameras and transitions; the cover scene keeps its shot, so the cover is reused |
| Find angles, no website | 18 s (15.8 s) | 1 (5,080 in / 1,744 out) | US$0.0276 | three zh-TW angles from the notes and 7 recording frames, each card "Based on your notes only"; evidence = verbatim notes or "Recording 10.0 s: …" |
| Find angles, website set | 40 s (37.7 s: capture 27.4, angles 10.3) | 1 (2,979 / 1,094) | US$0.0169 | angles in English: the composer was empty, so no notes reached the research (bug, fixed the same day) |
| Find angles, website, after the fix | 49 s (34.5 s: capture 22.7, angles 11.8) | 1 (3,219 / 1,339) | US$0.0198 | three zh-TW angles from the site, with the thread's notes; evidence verbatim page text; nothing blocked |

Total spend: US$0.1044 (kit 0.0401, angles 0.0276 + 0.0169 + 0.0198). Found during the run and fixed: the page's running spend added the reused steps' model calls again on every edit; the kit card's "Done in" showed the latest edit's time; auto-scroll left the newest cards under the sticky composer.

## Q2 real run (2026-10-21, the CLI): transition levels and the CTA fade

`MOCK_LLM=false pnpm cli kit --update demo/input/update.md --recording demo/input/research-demo.mp4 --intent --autopilot --out demo/kits/q2-transitions`, then the same with `--from render --transitions varied`, then `--from render --transitions fewer --video 16:9 --copy none` (video only, the web chip's edit). Folder `demo/kits/q2-transitions` (git-ignored). zh-TW (router), 16:9 + carousel + X and LinkedIn; the storyboard picked the new calm track "A cup of tea" (TAD), drop on the claim. Laptop: Intel i5-8250U, 8 GB.

| Render | Wall time | Video file | New model calls | Video | Audio (after AAC) |
|---|---|---|---|---|---|
| default (create) | 249.7 s (intent 3.7, ingest 8.0, analyze 11.7, brief 9.6, storyboard 5.0, render 202.6, copy 9.1) | 133.1 s | router + 4: 14,306 in / 4,117 out, US$0.0469 | `e004f5e52e8b`, 17.5 s; cut, push-up, diagonal-wipe, push-up, diagonal-wipe, iris | −14.2 LUFS, −1.6 dBTP; fade from the CTA at 15.0 s; last 0.5 s 50.6 dB under the body |
| More varied transitions | 212 s (render 149.4 s; `--from render` also re-wrote the posts) | 149.4 s | 1 copy call, US$0.0111 (none in the web edit, which renders videos only) | `00984884063d`, 19.1 s (cuts on the 69.8 BPM beat, anchored at the claim); cut, barn-door, whip, push-up (cover scene, kept), blinds, sweep-cut; jump-in/punch cameras | −14.1 LUFS, −1.9 dBTP; fade from 16.6 s; last 0.5 s 51.0 dB under |
| Fewer transitions | 175 s (render 120.1 s) | 120.1 s | 0 | `a011195b27d9`, 17.5 s; cut then crossfades only, flyover → glide | −14.2 LUFS, −1.6 dBTP; fade from 15.0 s; last 0.5 s 50.6 dB under |

The cover (`1d92525f8d69`) and the carousel were reused by both edits. `cost.json` after the edits still lists the reused steps' calls (US$0.0457, then US$0.0347): that is BACKLOG T15, decided for S9. Before Q2, the same measurement on the UX3.1 kit `ux31-thread` (Day Jobs, 1 s fade) gave −14.2 LUFS, **0.0 dBTP**, and a last half second only 14.7 dB under the body; re-mixing that kit's video with the Q2 mix gave −14.5 LUFS, −1.5 dBTP, 54.9 dB.
