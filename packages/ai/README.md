# packages/ai — `@shipreel/ai`

The LLM layer (ARCHITECTURE §9): one gateway, versioned prompts, the pure pipeline steps and the deterministic guardrails.

- **Gateway:** `createOpenRouterClient` is the only transport. It uses OpenRouter chat completions with `response_format: json_schema` (strict), and every request sends `provider: { data_collection: "deny", require_parameters: true }`. Responses are validated with Zod; on failure the error goes back to the model, at most 2 retries. 402 raises `credit_limit`, and 429, 5xx and network errors retry twice. Each call reports model, prompt version, tokens, USD, latency and attempts as an `LlmCall`.
- **MOCK_LLM:** `createLlmClient(config)` returns `createReplayClient` when `MOCK_LLM=true`. It replays fixtures from `fixtures/llm/<task>/<version>/<role>-<hash>.json`, keyed by a stable fingerprint of the step input (asset ids and timestamps, never image bytes). Real runs record fixtures with `recordDir`. No test calls the network.
- **Request schemas:** each step asks the model for a wire shape and then transforms and pipes it into the canonical `@shipreel/schema` type. Boxes are `{x,y,w,h}`, frames and key moments are referenced by index, and nullable fields replace optional ones. Domain rules (claim length, 3–5 key moments, 3 hooks) are enforced by the canonical schema and fed back as retry messages.
- **Prompts:** `prompts/<task>/<version>.md`, loaded with `loadPrompt` and filled with `renderPrompt`. Any wording change bumps the version.
- **Steps:** `analyze` turns frames and update text into `ProductUnderstanding` (vision model). `brief` produces a `Brief` with 3 hooks per selected platform (writer model). Guardrails flag or fix the result. `storyboard` asks the writer for captions and clip choices, then builds the scenes deterministically: durations follow reading speed (en 17, zh-TW 9 characters per second), the total stays within 15–30 s, footage starts within 3 s, zoom boxes come from the key moments and operator masks are copied into every scene that shows the asset. Showcases of one recording play in time order without replaying footage; with footage timelines, clip starts move to a settled frame, each scene gets a key still (`Scene.still`, the first settled frame after its moment), a continued clip keeps the camera's box and the camera pulls back when the moment ends early. `shots.ts` picks the shot library recipes from a generator seeded by kitId + templateId (calm only for `close`, bold allowed for `creative`); full-bleed showcases get the emptier caption band by text density or fall back to framed; `pickMusic` chooses a CC0 track whose drop lands on the claim. `copy` makes one writer call per locale for the selected platforms, changelog and newsletter, runs the guardrails, shortens with the cheap model (task `shorten`, at most 2 passes), adds UTM to links and keeps Instagram link-free. Flags go beside the outputs as `OutputFlag`.
- **Guardrails** (`src/guardrails/`) are pure:
  1. `findUnverifiedClaims` compares numbers by value against the facts.
  2. `competitorTerms` and `removeCompetitors` handle competitor names.
  3. `measureLength` and `enforceLength` handle length; X uses weighted counting.
  4. `findSimplifiedChinese` uses a list of simplified-only characters.
  5. `findBannedWords` checks banned words.
  6. `enforceInstagramRules` handles Instagram captions.
  7. `findReferenceLeak` and `removeReferenceLeaks` catch 8+ English words or 12+ Chinese characters copied from a reference page.

  `applyTextGuardrails` runs rules 1, 2, 4, 5 and 7 on one field.

Real demo run: `pnpm --filter @shipreel/ai build`, then `node --env-file=.env packages/ai/dist/scripts/run-brief-demo.js en`. This times recording → frames → analyze → brief and re-records the demo fixtures.
