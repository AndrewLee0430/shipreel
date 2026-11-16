# Judge prompts (EVALS §5.3)

One folder per criterion, one file per version (`v1.md`, `v2.md`, …). Any wording change bumps the version; a new
prompt version or a new `LLM_MODEL_JUDGE` means re-calibrating against the founder's labels in `evals/labels/`
(≥ 85% agreement).

Every file: the criterion (what passes, what fails), 2 pass and 2 fail examples, then the output format
`{ "reason": "one sentence", "verdict": "pass" | "fail" }` (B04 lists unbacked statements instead). The item to judge
is the user message.

The v1 examples are written by the developer and are provisional: replace them with cases the founder labelled
(`pnpm eval label <run>`) once there are some. Examples hold no numbers a user did not write.
