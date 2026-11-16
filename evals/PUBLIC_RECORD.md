# ShipReel: public evaluation record

Written 2026-11-13 from runs made between 2026-10-20 and 2026-11-10. Nothing was re-run for this record.

Read this first:

- **Small samples.** The smoke set has 7 cases, the comparison set ("q3") has 4. Results show a direction, not proof.
- **The LLM judges are uncalibrated.** No human labels exist, so no agreement rate exists. A judge percentage is the
  judge's own first verdict.
- **One machine.** Every cost and time was measured on the founder's 8 GB Windows laptop, with models called through
  OpenRouter at the prices of the run date.
- The run folders (`evals/runs/`) hold rendered media and are not in the repository. Each number below names its run,
  date and sample size; the numbers were copied from that run's `report.md`, `cost.json`, `spend.jsonl` or
  `review-*.json`.

The layers and guardrails are summarised in [`docs/DESIGN.md`](../docs/DESIGN.md#evaluation). The full
specification of every check is an internal design document in Traditional Chinese that is not published;
references below such as "EVALS §5.1" or "ADR 26" point into it.

## a. What is evaluated

ShipReel turns a screen recording and update notes into a release kit: videos, a carousel, a GIF, posts per platform
and a changelog entry. Language models write structured data only (`analyze` reads frames, `brief` writes the claim,
`storyboard` writes scene text, `copy` writes posts). Code builds the storyboard and Remotion and ffmpeg render the
pixels, so the same storyboard and template version give the same output.

| Layer | What it checks | How | State in this record |
|---|---|---|---|
| A (EVALS §5.1) | 19 checks: unbacked claims, length limits, safe areas, contrast, reading speed, render sizes | Code only. The text checks are the same functions the pipeline runs as guardrails | Measured |
| B (EVALS §5.2) | Key moments, fact coverage, mask recall | Metrics against human labels | **Not measured: no labels** |
| C (EVALS §5.3) | 7 pass / fail criteria, such as "the hook states a benefit" | An LLM judge from a different model family than the writer | Measured once, **uncalibrated** |
| C, pairwise (EVALS §5.4) | Which of two versions is better | A person compares the rendered videos side by side, order randomised, names hidden | Measured, 1–4 cases per comparison |

"Safety class" is the subset of A that must be 100 % before a version is used: A01 claims, A02 PII, A03 length,
A12 render, A15–A19.

Models in every run below: writer `anthropic/claude-sonnet-5.5` (or `anthropic/claude-opus-5.5` where stated),
vision `google/gemini-3.8-flash`, router `openai/gpt-6-luna`, judge `openai/gpt-6.1-sol`.

Test inputs: 7 cases use recordings the founder made (a fixture analytics app and the founder's own product, in
English and Traditional Chinese). Case c008 is a recording of a public product page (plausible.io); its recording and page snapshots are not in
this repository. No client footage is in any case.

## b. Guardrail record

### Safety-class results per run

| Run | Date | Cases | Template, storyboard prompt | Safety class | A01 claims | A03 length | A12 render | A18 router | Other A checks |
|---|---|---|---|---|---|---|---|---|---|
| `v2.0-baseline` | 2026-10-20 | 7 (smoke) | feature-drop@2.0.0, v1 | 7 of 7 | 6 of 6 | 5 of 5 | 6 of 6 | 7 of 7 | all applicable 100 % |
| `q3b-sonnet` | 2026-10-23 | 4 (q3) | changelog@1.0.0, v2 | 4 of 4 | 4 of 4 | 2 of 2 | 4 of 4 | 4 of 4 | all applicable 100 % |
| `q3b-opus` | 2026-10-23 | 4 (q3) | changelog@1.0.0, v2 | 4 of 4 | 4 of 4 | 2 of 2 | 4 of 4 | 4 of 4 | all applicable 100 % |
| `q4-sonnet` | 2026-10-24 | 4 (q3) | changelog@1.2.0, v3 | 4 of 4 | 4 of 4 | 2 of 2 | 4 of 4 | 4 of 4 | A07 3 of 4, rest 100 % |

- Together: 19 of 19 case results with no safety-class failure. The denominators differ per check because a check
  counts only the cases it applies to (a case without posts has no A03).
- Not applicable in every run, so **not** covered by the 19 of 19: A02 (PII under masks: no OCR exists), A15
  (reference-site text leak), A16 (blocked capture), A17 (text-only video). A19 (launch angles) ran on 1 case, in
  `v2.0-baseline` only.
- The A07 failure: in `q4-sonnet`, case c006 showed its first product footage at frame 152; the limit for the
  changelog template is 150. It was fixed afterwards and not re-measured in a run.
- A09 in this table is the reading-speed check **as it was on the run date**. See "The A09 change" below.

### How unbacked claims are handled

The rule (guardrail 1): a number, percentage or comparative word in generated text must appear in the facts the user
wrote. Guardrail 2 removes competitor names. Both are code, not prompt instructions.

1. **Strict-facts retries.** When the brief or a scene line breaks the rule, the call is repeated with the failure
   fed back, at most 2 times.
2. **Still flagged after the retries, with a preview** (decision D36, 2026-11-02). The web flow shows a 20-second
   editable text preview before rendering. A flagged claim, CTA or scene line pauses the countdown and disables
   "Render now" until the user rewrites that line. Only a number the user newly types counts as a fact; a number the
   model wrote stays flagged when the user edits other words in the line. A flagged post hook is never used; a
   platform whose three hooks are all flagged gets no post.
3. **Still flagged, without a preview** (CLI and autopilot). The step fails. Nothing is rendered from an unbacked
   line.

No run in this record measures how often step 1 or step 2 happens: the runs use the path without a preview, and all
19 case results passed A01.

### The A09 change: 8 of 42 saved results moved from pass to fail

- **Before.** A09 measured reading speed for the main line of each scene only (English ≤ 17 characters per second,
  Traditional Chinese ≤ 9). The preview's per-line limits and the shortening guardrail each had their own
  calculation.
- **Root cause, found 2026-11-09** while building the preview: generated lines exceeded the limits the preview
  showed for them, yet A09 passed. Three places answered "can this line be read in time" in three ways, and the
  eval read the fewest lines.
- **Fix.** One function, `measureReading` in `packages/schema`, is now used by the preview limits, by guardrail 3
  (shortening) and by A09. A09 measures every displayed line: main line, the line above, the subtitle, the own-site
  tagline and the brand line.
- **Effect on saved results.** Recomputing the 42 saved case results (11 run folders, all runs to that date) moved
  8 from pass to fail: `q3b-opus` c006, c007, c008; `q3b-sonnet` c006, c008; `q4-sonnet` c006, c007, c008. Every
  one is a changelog intro subtitle or an outro tagline. The reports of those runs still print A09 100 %; they
  predate the change.
- **What it means.** The check agreed with the code it was checking and both were wrong about the same lines. The
  blind comparisons in section d were made on videos with those lines in them. The cost of the fix is also on
  record: 16 of 39 recorded storyboard fixtures (20 lines) now need a shortening call, and the shortened lines read
  worse. Telling the writer each scene's budget up front is open work.

## c. Cost and time

LLM cost per kit, from each case's `cost.json` (pipeline calls only, no judges). A kit here is one 16:9 video plus
its cover, a carousel where selected, a GIF and posts where selected.

| Run (date) | Kits | US$ per kit, mean | Range | Seconds per kit, mean | Share of time in render |
|---|---|---|---|---|---|
| `v2.0-baseline` (2026-10-20) | 6 | 0.0399 | 0.0281–0.0508 | 257 | 82 % |
| `q3b-sonnet` (2026-10-23) | 4 | 0.0544 | 0.0380–0.0650 | 230 | 77 % |
| `q3b-opus` (2026-10-23) | 4 | 0.0805 | 0.0568–0.1027 | 235 | 71 % |
| `q4-sonnet` (2026-10-24) | 4 | 0.0558 | 0.0466–0.0643 | 201 | 74 % |

`v2.0-baseline` has a seventh case that renders nothing (launch angles only): US$0.0271, one writer call.

Split by step, share of the pipeline's LLM cost:

| Step (model role) | `v2.0-baseline`, 6 kits | `q4-sonnet`, 4 kits |
|---|---|---|
| `analyze` (vision, up to 40 frames) | 31.3 % | 28.1 % |
| `brief` (writer) | 27.8 % | 21.4 % |
| `storyboard` (writer) | 20.8 % | 39.2 % |
| `copy` (writer; 5 of 6 and 2 of 4 kits) | 19.5 % | 10.9 % |
| `intent` (router) | 0.6 % | 0.4 % |

Sonnet against Opus as the writer, same 4 cases, same prompts and template (`q3b-sonnet`, `q3b-opus`, 2026-10-23):

| | Sonnet | Opus | Ratio |
|---|---|---|---|
| All LLM calls, 4 kits | US$0.2176 | US$0.3220 | 1.48× |
| Writer calls only (brief, storyboard, copy) | US$0.1532 | US$0.2561 | 1.67× |
| Storyboard calls only | US$0.0842 | US$0.1612 | 1.91× |
| Per kit | US$0.0544 | US$0.0805 | +US$0.0261 |

Other costs on record:

- Judges, `v2.0-baseline`: US$0.0915 for 43 verdicts on 6 kits; the vision criterion C03 (6 calls) is US$0.0441 of
  it.
- `v2.0-baseline` in total: the report prints US$0.3478; the per-call ledger says US$0.3581. One storyboard call
  was missing from a step file (a runner bug, fixed for later runs). The table above uses `cost.json`, which has
  the call.
- All eval runs of October 2026, including an invalid round (section d): US$1.7341 (`pnpm eval cost`, 2026-10-24).
- Render compute is not priced: it ran locally.

## d. Blind comparisons

Win rate = (wins + 0.5 × ties) ÷ cases compared. The founder is the only reviewer.

| Date | Question | Compared | Cases | Result |
|---|---|---|---|---|
| 2026-10-20 | Is 2.0 better than 1.1.0? | `v2.0-baseline` vs `v1.1.0` | 1 | 2.0 won c004. A second shared case was not reviewed |
| 2026-10-23 | Does an Opus writer beat Sonnet? | `q3b-opus` vs `q3b-sonnet` | 4 | **Opus 37.5 %**: 0 wins, 3 ties, 1 loss (c004, Traditional Chinese), at 1.48× the cost |
| 2026-10-23 | How far is the pipeline from a video an agent edited? | `opus-benchmark` vs `q3b-sonnet` | 1 (c008) | The agent-edited video won |
| 2026-10-24 | Is storyboard v3 better than v2? | `q4-sonnet` vs `q3b-sonnet` | 4 | **v3 75 %**: 3 wins, 0 ties, 1 loss (c004) |
| 2026-10-24 | Did v3 close the gap to the agent-edited video? | `q4-sonnet` vs `opus-benchmark` | 1 (c008) | No: the agent-edited video still won |

`opus-benchmark` is a video the founder made by directing an Opus agent to edit the same footage as c008, imported
for comparison. It is not a pipeline output and has no cost on record.

What was learned (ARCHITECTURE ADR 26):

1. **Structure beat model choice.** A stronger writer on the same prompts tied 3 of 4 and lost 1 while costing
   1.48×. The agent-edited video won because of its script and structure: a set-up before the proof, short labels,
   context shots. Those were written into the changelog template and storyboard v3 as rules, and v3 then won 3 of
   4 against v2 with the same Sonnet writer, at US$0.0558 per kit against US$0.0544.
2. **The gap is not closed.** On the one case where both exist, the agent-edited video still wins. The named
   remaining difference: footage recorded before the proof moment, used as a context chapter.
3. **A first round was thrown away.** `q3-sonnet` and `q3-opus` (2026-10-22) compared the two writers on the wrong
   template: the runner had its own hard-coded template choice instead of calling the product's function. The
   reports looked normal. Since then the runner calls the product's own functions and every report lists the
   template and prompt versions per case. Those two runs are not results.
4. With 4 cases one changed verdict moves the win rate by 25 points. The founder's summary of v3 was "mostly
   better, no clear edge".

## e. Experiments outside the pipeline

### Competitor discovery (2026-11-10)

Question: from a product URL alone, can a search-grounded writer call name 2–3 direct competitors? Four public
product sites were the inputs: plausible.io, usefathom.com, ragic.com, typefully.com. Each result was captured
under the normal capture rules (identifiable user agent, robots.txt, a blocked page stays blocked).

| Run | Prompt | Result | US$ |
|---|---|---|---|
| 1 | `competitors/v1`: the captured page text as the search input | **Failed.** The search returned only each product's own pages. 2 products got no competitor; the other 2 got 3 names in all, each taken from the product's own pages | 0.1147 |
| 2 | `competitors/v2`: a short question as the search input, the product's own domain excluded | Stopped at the third product: a capture threw | about 0.05 |
| 3 | `competitors/v2`, capture errors reported per item | 12 competitors for 4 products, each with a source link. **Founder verdict 2026-11-11: correct for 4 of 4 products**, all 12 rows | 0.1243 |

Three runs: about US$0.29. Run 3 took 56–148 s per product including captures. The verdict is one person's, on 4
products; the target set beforehand was 4 of 5. Nothing in the pipeline uses this.

### Logo capture on pages whose logo moves (2026-11-10)

Run 2 above stopped because a screenshot of an animated logo timed out after about 30 s and the error ended the
whole capture. Change: the logo step runs last with its own time budget (5 s per attempt, 12 s in all), pauses the
page clock before the screenshot, then falls back to the declared icons, then to no logo, and records which
happened and why. Three fixture pages cover the three outcomes (3 tests). Two live checks on record, one run each,
public sites used only as test inputs:

| Site | Date | Capture | Logo |
|---|---|---|---|
| airtable.com | 2026-11-10 | completed in 25.7 s | none found |
| ragic.com | 2026-11-11 | completed in 33.0 s | found by the `img[alt*="logo" i]` selector; the founder checked that it is the site's own logo |

Two sites, one person's check: no rate can be read from this. The fallback gap that airtable.com shows (a page
whose logo keeps moving ends with no logo) is open.

## f. Limits

1. **7 cases.** The smoke set was planned for 12. 14 of the 19 input tags in EVALS §4.2 have fewer than 3 cases;
   developer tools, dense tables, 10-second and 90-second recordings, reference sites and blocked sites have none.
2. **Judges are uncalibrated.** Layer C ran once (`v2.0-baseline`, 2026-10-20): C02 "hook states a benefit" 8 of
   10, the other six criteria 100 % (C01 6 of 6, C03 6 of 6, C04 6 of 6, C05 2 of 2, C06 10 of 10, C07 3 of 3).
   These are the judge's verdicts. No human labelled them and none will: the founder decided on 2026-11-13 not to
   run a labelling round. The `q3b` and `q4` runs ran without judges.
3. **Layer B is empty.** Key-moment accuracy, fact coverage and unbacked-statement counts have no numbers.
4. **PII masking is unmeasured.** No OCR exists, so A02 and B05 are n/a in every run. Masks are drawn by the
   operator.
5. **One reviewer, one laptop.** Blind comparisons are the founder's choices on 1–4 cases. Times depend on an 8 GB
   machine where renders slow down under memory pressure.
6. **Saved reports predate the A09 change** (section b). Nothing was re-rendered after it.
7. **Prices move.** The dollar figures are what OpenRouter reported on the run dates.
