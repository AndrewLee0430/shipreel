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
`--out` as an absolute path**. Keep `-s`: with `--json`, stdout then carries only the one JSON document.

## What a kit is

ShipReel turns one product update into ready-to-post files. Language models write only structured text (JSON);
every pixel comes from the user's recording or screenshots, laid out by code (Remotion and ffmpeg), so the same
answers always render the same video. Deterministic guardrails check every line: numbers, comparisons and
competitor names the notes do not back, and each line's length limit.

**Inputs** (`pnpm -s -C "<shipreel-clone>" cli help` lists every option):

| Flag | What | Limits |
|---|---|---|
| `--update <file>` | The release notes (markdown or plain text), required. The only source of what the product does | at most 5,000 characters |
| `--recording <file>` | A screen recording of the product; repeatable | mp4, mov or webm, at most 90 s and 500 MB; 1920 px wide or more looks sharp (narrower works, with a warning) |
| `--screenshot <file>` | Screenshots; repeatable | png or jpg, at most 10 |
| `--fact "<text>"` | A sentence with a number or comparison the kit may state; repeatable. Without it the kit states none, even when the notes do | word for word from the notes or the user (see Rules) |
| `--cta <url>` | The call-to-action link (default: `--url`) | http(s) |
| `--url <url>` | The product's public website: its colours, logo and name are captured | needs `CAPTURE_USER_AGENT` in the clone's `.env` (the user sets it) and Playwright Chromium; doctor checks both |
| `--masks <file>` | Boxes to black out: `{"assetFile": "<upload file name>", "masks": [[x, y, w, h]]}` (0–1 of the frame), or an array of these | |
| `--logo <file>` | The logo | png or svg |

Without a recording or screenshots only the text formats can be made. Without `--url` the brand line of a
changelog video names the product after the `--cta` link's host (`acme-demo.test` → `Acme-demo`).

**Outputs**, chosen by flags (no format flag: a 16:9 video, the carousel, X and LinkedIn posts):
`--video 16:9,9:16,4:5` · `--carousel` · `--card 16:9,4:5` · `--gif` (needs a recording) ·
`--copy x,linkedin,threads,instagram,shorts` · `--changelog` · `--newsletter` · `--locales en` (or `zh-TW`, or
`en,zh-TW`). The kit folder (`--out`) gets the files, one JSON file per pipeline step in `steps/`, the questions you
answered in `handoff/`, and `cost.json`.

## Setup (once)

Needs Node.js 22 (`>=22.19 <23`), pnpm 12 (`corepack enable` picks the version) and ffmpeg plus ffprobe on `PATH`.
Check the machine (if this first command fails because the dependencies are missing, for example `turbo` is not
found, run `pnpm -C "<shipreel-clone>" install` and try again):

```bash
pnpm -s -C "<shipreel-clone>" cli doctor --brain agent --json
```

`ready: true` means a kit can be made; each `checks[]` entry with `status` `warn` or `fail` has a `fix`. Every
`pnpm cli` call builds the packages first (only the first build takes a while; its log goes to stderr), and the
first render downloads Chrome Headless Shell once (it needs the network). A render takes about 1–4 minutes; with
little free memory it runs in one browser tab and is 2–3× slower (doctor's `memory` check warns about it).

## Two brains

- **`--brain agent` (use this):** ShipReel calls no model and needs no key. Each AI step writes a question file for
  you; you answer it and run the kit again. **Where the data goes:** you read the frames ShipReel extracts from the
  recording (at most 40, in the `analyze` request), the screenshots and the notes, so they go to your own model
  provider under your own terms; the OpenRouter setting `data_collection: "deny"` does not apply. The recording
  itself stays on the machine. Masks black out boxes in the outputs only: the frames you read are not masked. Tell
  the user this before the first run if the recording may show private data.
- **`--brain openrouter` (the default):** ShipReel calls models through OpenRouter with `data_collection: "deny"`.
  It needs `LLM_API_KEY` (and the model variables) in `<shipreel-clone>/.env`, which the user sets; never read or
  print that file.

## Make a kit

1. **Agree on the kit.** The notes file, the recording or screenshots, the formats, the link, the output folder,
   and the facts: each sentence of the notes (or of the chat) with a number or comparison the user wants in the kit
   goes in a `--fact`, word for word. Render only when the user asked for a video, carousel, card or GIF in this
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

   A run that renders takes several minutes. If your shell tool moves it to the background, wait for it to
   finish; never start a second run of the same kit meanwhile.

3. **Read stdout** (one JSON document, `kind: "shipreel.kit.result"`; schema:
   `pnpm -s -C "<shipreel-clone>" cli schema result`) and act on `status`:

| `status` (exit code) | What to do |
|---|---|
| `answer_needed` (5) | Answer every file in `pending[]` (next section), then run `continue.command` with `<shipreel-clone>` as the working directory, e.g. `cd "<shipreel-clone>" && <continue.command>`. It is your command with `--from <step>` set (`continue.argv` is the same as an array). Repeat until another status. A kit takes about 4–5 rounds |
| `done` (0) | Open `contactSheet` (one image of each scene's key still) and look at it: every line fully shown, the footage showing what its caption says. Then report `files[]` (absolute paths), every `flags[]` entry with `red: true` and every `skipped[]` post, and say what looks wrong on the sheet. Only text can be changed (below): footage and framing cannot, so report a scene whose footage misses its caption; do not re-run hoping for another cut |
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
   in zh-TW, spaces not counted (the prompt counts words; the check counts characters). A longer line comes back
   as a `shorten` request, which costs a round.
5. Write `answerFile` in the same folder as the request: `{"fingerprint": "<the request's fingerprint>", "answer":
   <your JSON value>}`. The answer is a JSON value, not a string holding JSON.

Answer every pending request before continuing. Never edit a request file.

## Rules

- **Render only on request.** A video, carousel, card or GIF render runs only when the user asked for one in this
  conversation; never start one on your own to "check" something.
- **No made-up claims.** A number, percentage, comparison ("faster", "2×", "best") or customer name reaches the
  kit only through `--fact`; the notes alone are not enough. Pass each such sentence the user wrote in the notes or
  told you, word for word, when they want it in the kit; never invent one or make it stronger, and never put one in
  an answer that is not among the request's facts. Never name a competitor.
- **Never get past a check by hand.** Do not edit `steps/*.json` to remove `flags`, add to `userProvidedFacts` or
  slip a line past a check, and do not rename, delete or rewrite files in `handoff/` other than the answers you
  write (or the files a ShipReel message tells you to delete). A red flag goes to the user.
- **Secrets stay put.** Never read, print or copy `.env`.

## Changing a line after the result

When the user wants different wording in the video or carousel (the claim, the call to action or a scene's line):

1. Open `<out>/steps/brief.json`. Its `data` holds the current text at the top level: `claim`, `cta.label`, and
   each scene's lines in `sceneText.scenes[]` (`captions`, `subtitle`, `eyebrow`, each keyed by locale, e.g.
   `"en"`). Leave `versions`, `flags` and `userProvidedFacts` alone.
2. Change only the line the user asked for. Keep a scene line within its `limits.<field>.<locale>` (characters,
   spaces not counted): nothing shortens a hand-edited line, so a longer one renders too long to read in time and
   carries a `length` flag.
3. Run the same kit command with `--from storyboard` (no other change). The guardrails check the file again: a
   number or comparison that no `--fact` backs stops the run as `red_flags`; a broken file stops it as `bad_input`.
   The storyboard is rebuilt in code and the kit renders again; a question whose inputs changed (the posts, after
   a new claim) is asked again with `answer_needed`. Answer it as before.

The posts, the changelog entry and the newsletter blurb are plain text files in the kit; ShipReel does not check a
hand edit of them. To have a post written again instead, ask the user first, then delete the copy answer file
(`handoff/copy-<n>.answer.json`) and run the kit with `--from copy`: you get the copy request again.

## Licences

- ShipReel is licensed under Apache-2.0.
- It renders video with **Remotion, which is source-available, not open source**: free for individuals and
  organisations of up to 3 people; larger companies need a Remotion Company License
  (https://www.remotion.dev/license). Whoever runs ShipReel must meet Remotion's terms; tell the user if their
  organisation may be larger.
- The music and sound effects are CC0.
