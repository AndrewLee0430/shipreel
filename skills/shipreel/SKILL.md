---
name: shipreel
description: Make a release kit with the local ShipReel CLI from a product screen recording (or screenshots) and the user's release notes - launch videos in 16:9, 9:16 and 4:5, a carousel (PNG pages and a PDF), image cards, a GIF, posts for X, LinkedIn, Threads, Instagram and Shorts, a changelog entry and a newsletter blurb. Use it when the user asks for launch or release assets, a product-update video, social posts or a changelog entry from a recording or notes. It runs without an API key - you answer ShipReel's AI questions yourself (the agent brain).
---

# ShipReel: a release kit from a recording and notes

**The ShipReel clone:** `<shipreel-clone>` (written by `pnpm cli skill install`; a copy made by hand still shows a
placeholder here: use the folder ShipReel was cloned into). Every command below runs ShipReel from that folder:

```bash
pnpm -s -C "<shipreel-clone>" cli <command> …
```

ShipReel resolves relative paths against its clone, not against the user's project, so **give every file and
`--out` as an absolute path** (forward slashes work on Windows too). Keep `-s`: with `--json`, stdout then carries only the one JSON document.

## What a kit is

ShipReel turns one product update into ready-to-post files. Language models write only structured text (JSON);
every pixel comes from the user's recording or screenshots, laid out by code (Remotion and ffmpeg), so the same
answers always render the same video. Deterministic guardrails check every line: numbers, comparisons and
competitor names the notes do not back, and each line's length limit.

**Inputs** (`pnpm -s -C "<shipreel-clone>" cli help` lists every option):

| Flag | What | Limits |
|---|---|---|
| `--update <file>` | The release notes (markdown or plain text), required. The only source of what the product does, and of its facts: each sentence with a number, percentage, multiplier or comparison may be stated in the kit | at most 5,000 characters |
| `--recording <file>` | A screen recording of the product; repeatable | mp4, mov or webm, at most 90 s and 500 MB; 1920 px wide or more looks sharp (narrower works, with a warning) |
| `--screenshot <file>` | Screenshots; repeatable | png or jpg, at most 10 |
| `--fact "<text>"` | A sentence with a number or comparison that the user told you and the notes do not hold; repeatable. The notes' own numbers need none | word for word from the user (see Rules) |
| `--cta <url>` | The call-to-action link (default: `--url`). A link the user gives for the kit goes here | http(s) |
| `--url <url>` | The product's public website, only to capture its colours, logo and name | needs `CAPTURE_USER_AGENT` in the clone's `.env` (the user sets it) and Playwright Chromium; doctor checks both |
| `--masks <file>` | Boxes to black out: `{"assetFile": "<the recording's or screenshot's file name, e.g. demo.webm>", "masks": [[x, y, w, h]]}` (0–1 of the frame), or an array of these; other keys (a `note`) are ignored | |
| `--competitor <url>` | A rival's website, only so ShipReel removes its name from the kit; repeatable | at most 3 |
| `--logo <file>` | The logo | png or svg |
| `--kit-id <id>` | The kit's name, also the posts' `utm_campaign` (default: the notes file name) | letters, digits, dashes |

Without a recording or screenshots only the text formats can be made. Without `--url` the brand line of a
changelog video names the product after the `--cta` link's host (`acme-demo.test` → `Acme-demo`, shown on the
intro as `ACME-DEMO · CHANGELOG`).

**Outputs**, chosen by flags (no format flag: a 16:9 video, the carousel, X and LinkedIn posts; any format flag
replaces that default, so only the formats you name are made):
`--video 16:9,9:16,4:5` · `--carousel` · `--card 16:9,4:5` · `--gif` (needs a recording) ·
`--copy x,linkedin,threads,instagram,shorts` · `--changelog` · `--newsletter` · `--locales en` (or `zh-TW`, or
`en,zh-TW`). Each video also gets a cover PNG. The kit folder (`--out`) gets the files, one JSON file per pipeline
step in `steps/`, the questions you answered in `handoff/`, `cost.json` (the last run's cost) and `work/`
(ShipReel's working copies, including the unmasked frames: leave `work/` out when the kit folder is shared).

## Setup (once)

Needs Node.js 22 (`>=22.19 <23`), pnpm 12 (`corepack enable` picks the version) and ffmpeg plus ffprobe on `PATH`.
Check the machine (if this first command fails because the dependencies are missing, for example `turbo` is not
found, run `pnpm -C "<shipreel-clone>" install` and try again):

```bash
pnpm -s -C "<shipreel-clone>" cli doctor --brain agent --json
```

`ready: true` means a kit can be made; each `checks[]` entry with `status` `warn` or `fail` has a `fix`. Every
`pnpm cli` call builds the packages first (only the first build takes a while; its log goes to stderr), and the
first render downloads Chrome Headless Shell once (about 120 MB; it needs the network), which makes that render a
minute or so longer. A render takes about 1–4 minutes; with little free memory it runs in one browser tab and is
2–3× slower (doctor's `memory` check warns about it). Without a `.env` every run prints `.env not found. Continuing
without it.` on stderr: with `--brain agent` none is needed.

## Two brains

- **`--brain agent` (use this):** ShipReel calls no model and needs no key. Each AI step writes a question file for
  you; you answer it and run the kit again. **Where the data goes:** you read the frames ShipReel extracts from the
  recording (at most 40, in the `analyze` request), the screenshots and the notes, so they go to your own model
  provider under your own terms; the OpenRouter setting `data_collection: "deny"` does not apply. The recording
  itself stays on the machine. Masks black out boxes in the outputs only: the frames you read are not masked. Tell
  the user this before the first run if the recording may show private data (for example a signed-in email).
- **`--brain openrouter` (the default):** ShipReel calls models through OpenRouter with `data_collection: "deny"`.
  It needs `LLM_API_KEY` (and the model variables) in `<shipreel-clone>/.env`, which the user sets; never read or
  print that file.

## Make a kit

1. **Agree on the kit.** The notes file, the recording or screenshots, the formats, the link, the output folder,
   and the facts: the notes' sentences with a number or comparison are facts already; a number or comparison the
   user tells you in the chat, and the notes do not hold, goes in a `--fact`, word for word (or ask them to add it to
   the notes). The run's stderr says `Facts the kit may state: <n>` and the `brief` request lists them. To show a
   fact the user wants on screen, put it in a scene's main line (a showcase caption, or a card's title): a changelog
   video (16:9, two or more key moments) shows no claim, only scene lines. Render only when the user asked for a video, carousel, card or GIF in this
   conversation; if they asked only for posts, a changelog entry or a newsletter blurb, pass only `--copy`,
   `--changelog` or `--newsletter` (no render runs).
2. **Run it** with `--brain agent --autopilot --json` (and `--stills` when there is a video). `--autopilot` skips
   the confirmation prompts (without it or `--yes` the run stops at the first confirmation with exit 2: there is no
   terminal to answer in) and makes the brief strict about facts. Example:

   ```bash
   pnpm -s -C "<shipreel-clone>" cli kit --brain agent --autopilot --json --stills \
     --update /abs/notes.md --recording /abs/demo.webm \
     --video 16:9 --carousel --copy x,linkedin --changelog \
     --out /abs/project/kits/export-csv
   ```

   A kit with a video goes analyze → brief → storyboard and copy (asked together) → render: the run after your
   storyboard and copy answers renders (after any `shorten` requests), and takes several minutes. If your shell
   tool moves it to the background, wait for it to finish; never start a second run of the same kit meanwhile.

3. **Read stdout** (one JSON document, `kind: "shipreel.kit.result"`; schema:
   `pnpm -s -C "<shipreel-clone>" cli schema result`) and act on `status`:

| `status` (exit code) | What to do |
|---|---|
| `answer_needed` (5) | Answer every file in `pending[]` (next section), then run the newest `continue.command` with `<shipreel-clone>` as the working directory, e.g. `cd "<shipreel-clone>" && <continue.command>`. It is your command with `--from <step>` set (`continue.argv` is the same as an array): the step the run resumes at, which can stay the same from one round to the next (saved answers are reused). Repeat until another status. A kit takes about 4–5 rounds. pnpm also prints an `ELIFECYCLE` line ending in `exit code 5` on stderr: that is this status, not a failure |
| `done` (0) | Open `contactSheet` (one image of each scene's key still) and look at it: every line fully shown, the footage showing what its caption says. For detail open the full-size stills in `stills[]` (`<ratio>-<locale>-<nn>-<sceneId>.png`). Then report `files[]` (absolute paths), every `flags[]` entry with `red: true` and every `skipped[]` post, and say what looks wrong on the sheet. Only text can be changed (below): footage and framing cannot, so report a scene whose footage misses its caption; do not re-run hoping for another cut |
| `red_flags` (3, or 1 on a resumed run) | Stop. Tell the user each `flags[]` entry: the `text`, where it is (`output`, `field`) and the `reason` (an unbacked number, comparison or competitor name). Ask them to reword it, or to state the fact so you can pass it with `--fact`. Never work around it |
| `bad_input` (2) | Arguments, an input file, the environment or a saved step file is wrong; `message` names it. Fix the command, or tell the user |
| `failed` (1, or 4: OpenRouter credit limit) | Report `message`. If it says an answer is still invalid after 2 retries, it names the request and answer files to delete to ask again |
| `declined` (0) | A confirmation was answered no; nothing more to do |

## Answering a request

Each `pending[]` entry is `<out>/handoff/<task>-<n>.request.json`. Read the whole file
([reference/requests.md](reference/requests.md) has every field and the tasks you will see):

1. Look at every image in `images` (absolute paths of frames); the `user` parts say which frame is which.
2. Follow `system` and `user` exactly: they are ShipReel's prompt, the same one a model gets.
3. Write one JSON value that matches `responseSchema` (the same as
   `pnpm -s -C "<shipreel-clone>" cli schema answer.<schemaName>`). ShipReel checks more than the schema says
   (lengths, indexes, facts); a rejected answer comes back as the same request with `attempt` + 1 and the reason in
   `lastError`, up to `maxAttempts` (3).
4. Keep scene lines short. Each must be readable in its scene's time: about 17 characters a second in English, 9
   in zh-TW, spaces not counted (the prompt counts words; the check counts characters). The request gives no
   durations: a scene's length follows its lines, up to about 3–4 s for a card (intro, chapter, claim, outro) and
   6 s for a showcase. So in English keep each line on a card under about 50 characters and a showcase caption
   under about 100 (zh-TW: about 27 and 54). Every line on screen is checked: titles, captions, chapter
   descriptions, subtitles and eyebrows. A longer line comes back as a `shorten` request, which costs a round.
5. Write `answerFile` in the same folder as the request: `{"fingerprint": "<the request's fingerprint>", "answer":
   <your JSON value>}`. The answer is a JSON value, not a string holding JSON.

Answer every pending request before continuing. Never edit a request file.

## Rules

- **Render only on request.** A video, carousel, card or GIF render runs only when the user asked for one in this
  conversation; never start one on your own to "check" something.
- **No made-up claims.** A number, percentage, comparison ("faster", "2×", "best") or customer name reaches the
  kit only from the user: the notes (each of their sentences with one is a fact, listed in the `brief` request), a
  `--fact` with a sentence the user told you, word for word, or a number the user types in `cli edit`. A number
  is matched by value ("100,000" also backs "100k"); a comparison only as the user worded it. Never invent one or
  make it stronger, and never put one in an answer that is not among the request's facts. The notes' own wording
  (such as "in one click") is fine; a figure the notes do not hold is not, however it is written.
- **Never name a competitor.** ShipReel removes only the names of sites passed with `--competitor`; when the user
  names rivals, pass their sites. A product the notes themselves name (an export to Google Sheets, for example)
  has the notes as its basis.
- **Never get past a check by hand.** Do not edit `steps/*.json` to remove `flags`, add to `userProvidedFacts` or
  slip a line past a check, and do not rename, delete or rewrite files in `handoff/` other than the answers you
  write (or the files a ShipReel message tells you to delete). A red flag goes to the user.
- **Secrets stay put.** Never read, print or copy `.env`.

## Changing a line after the result

When the user wants different wording in the video or carousel (the claim, the call to action or a scene's
line), or a post that opens with another of its hooks, use `cli edit`. Never edit `steps/brief.json` by hand.

1. **List the lines:** `pnpm -s -C "<shipreel-clone>" cli edit --kit /abs/kit --json`. `lines[]` holds each line
   you can change, in the kit's first locale: `field` (`claim`, `cta`, or `caption` with its `sceneId`; on an intro
   or chapter card the caption is the card's title), its `text` and its `limit` (characters, spaces not counted; a claim also has at most 10 words, or 15 characters in
   Chinese). A `limit` of `null` means no frame shows the line (a changelog video has no claim scene). Only each
   scene's main line can change: a subtitle, a chapter's description or an eyebrow cannot, so tell the user if they
   ask for one. `hooks[]` holds each post's 3 hooks: `n` (1–3), the `chosen` one (a post opens with it; by default
   the first without a red flag), and `red` for one that cannot be chosen. Listing saves and renders nothing
   (`status` `done`, `changed: false`). The listing does not say what a scene shows: when the user names a scene by
   what is on screen ("the one with the Export menu"), find it in the stills (`stills[]` file names carry the scene
   id), not by matching words; a chapter card's title can share words with the showcase that shows it.
2. **Change only what the user asked for:**

   ```bash
   pnpm -s -C "<shipreel-clone>" cli edit --kit /abs/project/kits/export-csv \
     --caption showcase-2="Filters stay on" --json
   ```

   `--claim "<text>"`, `--cta "<text>"` (the button text), `--caption <sceneId>="<text>"` (repeatable),
   `--hook <platform>=<n>` (that post is written again, opening with hook n). Quote each text as one shell
   argument. The edit uses the brain the kit was made with (`--brain` overrides it); a number the user typed in the
   new line counts as theirs. A text edit renders the video again, which takes as long as the kit's render: run it
   in the foreground with a long timeout.
3. **Act on `status`** (schema: `pnpm -s -C "<shipreel-clone>" cli schema edit`):

| `status` (exit code) | What to do |
|---|---|
| `done` (0) | With `changed: true` the text is saved as version `briefVersion` (`false`: it already read so). `files[]` were rendered or written again: a text edit renders the videos, carousel, cards and GIF again and leaves the posts as they are; a hook switch writes only that post. These are the current files; an older file with another hash in its name is the previous version, left in place (report the new one, and delete an old one only if the user asks). With `--stills` in the kit command `stills[]` and `contactSheet` are cut again: look at the sheet. `cost.json` now holds this edit's run (its `llm` totals also count the answers saved with the reused steps; the result's `cost` counts only this run) |
| `rejected` (2) | Nothing saved. `rejected[]` names the line and why: `over_limit` (with its `limit`), `empty` (only a showcase line can be emptied), `not_editable` (no such scene); `message` says it in words. Write a shorter line or ask the user |
| `red_flags` (3) | Nothing saved: the new line has a comparison the notes do not word, or a competitor name (`flags[]`). Tell the user and ask for other wording |
| `answer_needed` (5) | A kit with two locales needs the line translated (`translate` request), or a hook switch needs the post (`copy` request). Answer `pending[]` as above, then run `continue.command` (the same edit) from `<shipreel-clone>` |
| `bad_input` (2), `failed` (1) | `message` names it (a kit folder made before `cli edit` has no `kit-args.json`: it says how to add one) |

To have a post written again with the same hook, ask the user first, then delete its copy answer file
(`handoff/copy-<n>.answer.json`) and run the kit command with `--from copy`: you get the copy request again. The
posts, the changelog entry and the newsletter blurb are plain text files; ShipReel does not check a hand edit of
them.

## Licences

- ShipReel is licensed under Apache-2.0.
- It renders video with **Remotion, which is source-available, not open source**: free for individuals and
  organisations of up to 3 people; larger companies need a Remotion Company License
  (https://www.remotion.dev/license). Whoever runs ShipReel must meet Remotion's terms; tell the user if their
  organisation may be larger.
- The music and sound effects are CC0.
