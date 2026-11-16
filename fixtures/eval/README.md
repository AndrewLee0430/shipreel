# fixtures/eval/

The evaluation golden dataset (EVALS §4). Each case lives in `cases/<id>/` with a `case.json` that follows `EvalCase` (EVALS §4.3 v1.9, Zod schema in `packages/evals/src/case.ts`): the input including the expected chips (`selection`, `musicMood`, `transitions`), consent, tags, and the founder's labels (key moments, PII boxes, facts, acceptable and unacceptable claims). Input paths are relative to the case folder. Labels start empty: the founder writes them (`pnpm eval label <run>` or by hand, EVALS §4.4); unlabelled cases show "n/a (unlabelled)" in the B metrics.

Capture snapshots sit in `cases/<id>/capture/<slot>/` (`product`, `reference`, `competitor-N`) with a `capture.json` whose paths are relative to that folder. They are taken once with `pnpm eval snapshot <id>` (needs `CAPTURE_USER_AGENT`); eval runs replay them and never capture a live site (EVALS §3.6).

`sets/smoke.json` and `sets/full.json` list the cases a run uses. Dataset version `2026-10-19`:

| Case | Input | Tags |
|---|---|---|
| `c001-acme-export-csv` | S5 fixture recording (email in the top bar), CTA link; 16:9 + carousel + GIF + X/LinkedIn + changelog | b2b-dashboard, pii, gif, changelog, no-url |
| `c002-acme-slack-alerts` | S5 fixture recording; 16:9 + carousel + X/LinkedIn | b2b-dashboard, no-url |
| `c003-acme-dark-mode` | three S5 fixture screenshots; 16:9 + carousel + X/LinkedIn | b2b-dashboard, dark-ui, screenshots-only, no-url |
| `c004-vela-search-zh-tw` | the founder's Vela recording and notes (zh-TW); same formats as the 1.1.0 kit `demo/kits/real-zh-tw` | zh-TW, gif, changelog, no-url |
| `c005-vela-angles-notes` | Find angles without a website: the Vela notes and recording | zh-TW, angles-notes, no-url |
| `c006-vela-bold-site` | Vela with its website (snapshot), varied transitions, upbeat music; 16:9 + carousel | zh-TW, varied-transitions |
| `c007-vela-search-en` | the Vela notes with "Make this kit in English."; same formats as the 1.1.0 kit `demo/kits/real-en` | gif, changelog, no-url |

The run report lists the §4.2 tags with fewer than 3 cases instead of faking them.
