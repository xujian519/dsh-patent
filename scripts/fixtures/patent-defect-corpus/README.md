# Patent deterministic-rule regression corpus

English | [中文](README.zh.md)

`subset.jsonl` is a synthetic, reviewed slice for `scripts/patent-defect-eval.ts`. It fixes the inputs, expected rules, severities and locators for the deterministic gates `spec-check` (mode=spec) and `figure-consistency`. The expectations are frozen from the current rules' actual output, so a full score means regression consistency, not rule correctness or coverage. It is not a production accuracy benchmark: do not infer production precision or recall from it, and do not tune thresholds with it.

## Files

- `subset.jsonl` — one JSON case per line.
- `rules.json` — the rule-ID allowlist. `specCheck` is compared with the `rule: '...'` literals in `packages/patent/patent-tools/src/tool/spec-*.ts` and `validate-specification.ts`; `figureConsistency` is the closed finding union.

## Case fields

| Field | Meaning |
| --- | --- |
| `id` | Stable case id; unique in the file. |
| `domain` | IPC section letter; descriptive grouping only. |
| `section` | Section the defect was injected into; `baseline` for a clean case. |
| `gates` | Gates that run and score for this case. Undeclared gates are not run. |
| `input` | Handler input fields; see the adapter rules. |
| `expected` | Expected findings: `gate`, `rule`, `severity`, optional `locator`. |

Only declared gates run, so a figure case cannot be polluted by `spec-check` findings and a spec case cannot be polluted by figure findings. A case may declare both gates when it has expectations for both or is a clean baseline for both.

## Adapter rules

- `spec-check`: project `specification`, `claims`, `title`, `abstract`, `tech_domain`, `patent_type`, `has_drawings`, `drawing_count`, `abstract_figure_number` and `figure_analysis`; map `figure_numerals.numerals` to `numeral_table`. Do not pass the fixture-only `figure_numerals` field itself.
- `figure-consistency`: project only `specification`, `has_drawings`, `figure_analysis` and `drawing_count`. Never pass `title`, `invention_title` or `caseId`: they are scope candidates, and once a candidate exists the single-table fallback stops and the gate becomes `not_assessed`.

## Matching

- A finding matches only when `(gate, rule)` is equal and, when the expectation declares `locator`, the locator is a literal substring of the message.
- Locator expectations match first; one finding matches at most one expectation.
- Zero candidates is FN. More than one candidate, or one finding claimed by more than one locator expectation, is a corpus error and stops the run before a report is written.
- Two no-locator expectations for one `(gate, rule)` key are a corpus error; add a locator.
- Expectations on `not_assessed` or `degraded` gates are reported as unassessed expectations and excluded from the recall denominator. An expectation on a `not_applicable` gate is a corpus error.

## Corpus composition

- 10 clean baselines, one without drawings whose figure gate is `not_applicable`.
- 17 `spec-check` defect cases with 20 expectations.
- 9 `figure-consistency` defect cases with 9 expectations.
- Total: 36 cases, 30 expectations.

Clean baselines must not declare `expected`. Any real finding on a clean baseline is FP and belongs in the known-issue list, never in `expected`; turning a known false positive into an expectation would turn an FP into a TP.

## Case-derived fixtures (Q0)

`cases/` holds sanitized, read-only fixtures derived from three drafting cases: a utility model, a second utility model whose figures were outlined to paths, and an invention. `cases/manifest.json` records each draft, figure set, matter-log excerpt and defect pair. Applicant, inventor and agent fields are replaced with `待补录`; case numbers use `fixture-*` ids; absolute figure paths are replaced with local basenames; only the listed minimal artifacts are copied.

The defect pairs provide a hit and a clean control for the quality-gate work: an abstract with and without a keyword line, an outlined SVG (no `<text>`) against a text-bearing SVG, and a claims-spec excerpt with review-version markers against a clean excerpt. The Q1a checks consume the abstract keyword-line pair; the remaining pairs are not scored by `patent-defect-eval.ts` and await their named tasks. `scripts/patent-quality-fixtures.spec.ts` validates the manifest, sanitization and controls.

## Commands

```sh
pnpm exec tsx scripts/patent-defect-eval.ts --write
pnpm exec tsx scripts/patent-defect-eval.ts --check
pnpm exec vitest run scripts/patent-defect-eval.spec.ts
```
