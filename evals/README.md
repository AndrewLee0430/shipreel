# evals/ — evaluation working directory

The specification lives in `docs/EVALS.md` (single source of truth). This folder holds what the evaluation
process produces, not what it specifies.

```
evals/
├── README.md            # this file
├── runs/                # git-ignored. One folder per run: manifest.json, outputs/<caseId>/, results.jsonl, report.md
├── labels/              # committed. Human pass/fail labels per C criterion, used to calibrate the LLM judge
└── error-analysis/      # committed. Per-run notes: overall verdict per case + failure categories (EVALS §6.1 table)
```

- Code: `packages/evals/` (checks, metrics, judges, runner, review page, report).
- Dataset: `fixtures/eval/cases/` and `fixtures/eval/sets/`.
- Commands: `pnpm eval run --set smoke|full --name <ver>`, `pnpm eval compare <a> <b>`, `pnpm eval review <a> <b>`,
  `pnpm eval label <ver>`, `pnpm eval calibrate --judge <ID>`, `pnpm eval cost` (see `docs/EVALS.md` §10), plus
  `pnpm eval import` (kits made outside the runner) and `pnpm eval snapshot <case>` (see `packages/evals/README.md`).
- `labels/<criterion>.jsonl`: one line per judge verdict the founder agreed or disagreed with (`pnpm eval label`).
- `error-analysis/<run>.json`: the founder's overall verdict and problems per case (EVALS §6 step 4).
- Monthly API budget guard: `EVAL_MONTHLY_BUDGET_USD` (default 10).
