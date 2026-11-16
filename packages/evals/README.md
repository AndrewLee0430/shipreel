# packages/evals — `@shipreel/evals`

Quality evaluation (spec: `docs/EVALS.md`). The runner calls the same pipeline functions as the CLI and the web app
(`runKit`, `runResearch` from `@shipreel/cli`), replays capture snapshots instead of live sites, renders the key stills
of each video ratio instead of videos, and scores every case:

- `src/checks/` A layer (EVALS §5.1): one file per check, A01–A19, wrapping the single implementations in
  `packages/ai` (guardrails 1–7, intent helpers) and `packages/compositions` (`checkLayout`, timing). A02 (no OCR)
  and A11 (no embeddings) report n/a in v0.
- `src/metrics/` B layer (§5.2): B01–B05 and B07 against the founder's labels; unlabelled cases are
  "n/a (unlabelled)" and never fail. B04 asks the judge. B06/B08 are separate live tests.
- `src/judges/` + `judges/<id>/<version>.md` C layer (§5.3): binary judge questions through the `packages/ai` gateway
  with `LLM_MODEL_JUDGE` (another family than the writer); MOCK_LLM replays `fixtures/llm/`.
- `src/runner/` the CLI (`pnpm eval …`), budget guard (§9.1) and import of existing kits.
- `src/report/` `report.md` (§7.3).
- `src/review/` local pages on 127.0.0.1: pairwise review (§5.4), labels, overall verdicts and judge calibration.

```
pnpm eval run --set smoke --name <run> [--videos] [--judges C01,C04|all|none] [--case <id>] [--compare <run>]
pnpm eval run --set smoke --name <run> --from-step copy --reuse <run>   # reuse earlier steps (§3.3)
pnpm eval cost                     # month-to-date spend vs EVAL_MONTHLY_BUDGET_USD
pnpm eval compare <A> <B>          # B's report against A
pnpm eval rescore <run>            # re-run A checks + B metrics on saved outputs, keep judge verdicts (no LLM, no render)
pnpm eval review <A> <B>           # pairwise page (A = current, B = candidate)
pnpm eval label <run>              # labels, overall verdicts, judge calibration
pnpm eval calibrate [--judge C01]  # agreement with the founder's labels
pnpm eval import --name <run> --kit <case id>=<kit dir>   # kits made outside the runner
pnpm eval snapshot <case id>       # capture a case's URLs once (dataset creation)
pnpm baselines [--update-baselines]   # golden still baselines (packages/compositions, T6)
```

A run over the month's budget is refused (exit 3) unless `--force`; MOCK_LLM runs cost nothing. Every LLM call's cost is
appended to `evals/runs/<run>/spend.jsonl` as it happens, so a killed run still counts in `pnpm eval cost`; the same
command with `--resume` continues it from the first case without a result. `--record` saves only fixtures that do not
exist yet (`--overwrite-fixtures` replaces them). Runs live in
`evals/runs/<run>/` (git-ignored); labels and error analysis in `evals/labels/` and `evals/error-analysis/`
(committed); the dataset in `fixtures/eval/`.
