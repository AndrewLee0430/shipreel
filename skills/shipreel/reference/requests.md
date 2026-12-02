# ShipReel handoff requests (agent brain)

With `--brain agent`, each question an AI step would send to a model is written to
`<out>/handoff/<task>-<n>.request.json`, and the run stops with exit code 5 (`status: "answer_needed"`). This file
describes those requests. The schemas are printed by `pnpm -s -C "<shipreel-clone>" cli schema --list`.

## The request file

| Field | Meaning |
|---|---|
| `kind` | Always `shipreel.handoff.request` |
| `task`, `promptVersion` | The step and its prompt, e.g. `brief` and `v1` |
| `role` | The model tier the prompt was written for: `vision` (reads frames), `writer` or `cheap` |
| `call` | The `<n>` of the file name. A question keeps its number across runs (it is found by `fingerprint`); a new question takes the first free number |
| `attempt`, `maxAttempts` | 1 for a new question; a rejected answer comes back with `attempt` + 1, up to `maxAttempts` (3) |
| `fingerprint` | Copy it into the answer. It changes when the question's inputs change |
| `answerFile` | The file name to write, in the same folder as the request |
| `instructions` | The answer format, in one sentence |
| `system` | The prompt's rules |
| `user` | The message in order: `{"type": "text", "text"}` parts and `{"type": "image", "path"}` parts (absolute paths) |
| `images` | Every image path of `user`; look at each one before answering |
| `schemaName`, `responseSchema` | The JSON Schema your `answer` must match (also `cli schema answer.<schemaName>`) |
| `lastError` | Why the previous answer was rejected; `null` on attempt 1 |

## The answer file

```json
{"fingerprint": "7cfe4b13a21d3fdd", "answer": {"…": "one JSON value matching responseSchema"}}
```

- `answer` is the JSON value itself (usually an object), never a string holding JSON.
- ShipReel checks the answer with the step's full schema, which is stricter than `responseSchema`: character
  limits, numbers that must point at something that exists (a key moment, for example), and (with `--autopilot`)
  no number or comparison outside the facts the request lists. Then the step's guardrails run, as on a model's
  reply.
- A rejected answer is kept as `<task>-<n>.answer.rejected-<k>.json` and the request is written again with
  `lastError`; read it, fix that point and write the answer file again.
- An answer whose `fingerprint` no longer matches (the inputs changed since) is never used: it is renamed
  `<task>-<n>.answer.stale.json` and the question is asked again.
- After the third rejected attempt the step fails (`status: "failed"`), unless the step can keep the answer as
  it is; the message names the two files to delete to ask again.

## The tasks you will see

| `task` (`schemaName`) | Role | What it asks |
|---|---|---|
| `analyze` (`product_understanding`) | vision | What changed, read from the notes and the frames: the key moments (which frame, where on screen: boxes are 0–1 of the frame, whatever the size of the frame image you read) |
| `brief` (`messaging_brief`) | writer | The audience, the claim, the call to action, the hooks of the selected platforms, the proof moment. Its facts are the notes' sentences with a number or comparison and every `--fact`: only those may be stated |
| `storyboard` (`storyboard_text`, or `changelog_text` for the changelog template) | writer | Each scene's lines. Its prompt gives word limits; the check counts characters: about 17 a second of the scene in English, 9 in zh-TW, spaces not counted (scene lengths: SKILL.md, "Answering a request"). It is asked inside the brief step, so `cost.json` books it under `brief` |
| `copy` (`release_copy`) | writer | The posts, the changelog entry and the newsletter blurb; one request per locale |
| `shorten` (`shortened_text`) | cheap | A line over its limit, shorter, with the same meaning |
| `intent` (`thread_intent`) | cheap | Only with `--intent`: the language and the verbatim facts of the notes |
| `translate` (`translated_texts`) | cheap | Only from `cli edit` of a kit with two locales: the edited line (`key`, e.g. `claim` or `scenes.<sceneId>.captions`) in the other locale, within the character limit the request gives; one `items[]` entry per key and locale |

`cli edit` asks these requests too (`translate`, or `copy` after `--hook`): answer them the same way, then run the same edit again.

Several requests can be pending at once (each locale's `copy`, the `copy` beside the `storyboard`, a batch of
`shorten`): answer all of them, then continue once.

**The changelog template.** A kit with a 16:9 video and two or more key moments uses the changelog template,
which shows the key moments in recording order. Its brief must pick a proof moment
that is not the first of the recording (another key moment must come before it, or be on another upload);
otherwise the brief answer is rejected, and `lastError` lists the moments to pick from.
