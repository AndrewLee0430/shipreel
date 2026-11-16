# apps/worker — `@shipreel/worker`

Placeholder (S8). BullMQ workers with one entry point each: `capture-worker` (Playwright, built as its own Docker image with no database credentials), `media-worker` (ffmpeg), `ai-worker` (LLM steps and guardrails) and `render-worker` (Remotion, pdf-lib, audio mix). Workers are thin wrappers around the pure pipeline functions in `packages/*`, drive the kit state machine and use idempotent job keys `kit:{kitId}:{step}:{inputVersion}`. Spec: ARCHITECTURE §2, §4, §5.
