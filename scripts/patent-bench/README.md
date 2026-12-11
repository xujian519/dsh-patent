# PatentBench evaluation set

English | [中文](README.zh.md)

`run.ts` scores ranked retrieval output against the public PatentBench datasets
published by PatSnap. It implements the metric definitions shipped with each
dataset so a result is comparable with the PatentBench leaderboard, and it does
not download anything: the data stays in the operator's checkout.

The datasets are released under **CC BY-NC 4.0** (non-commercial). They must not
be committed to this repository.

## Datasets

| `--dataset` | Task | Ground truth | Metrics |
| --- | --- | --- | --- |
| `novelty` | Novelty search | `pn_x ∪ pn_family_x`, or the family-expanded union with `--collapsed` | `top@K`, `recall@K` |
| `fto` | Freedom to operate | `related_patent_detail[].apno` | `hit rate@K`, `PRES@N` |
| `invalidity` | Invalidity evidence search | `invalid_evidence_patent` (complete) and `invalid_evidence_patent_role.primary_reference` (core) | `Hit`/`Recall` at K and over the full list, per set |

Default cutoffs follow each release: novelty at K = 1, 3, 5, 10, 20, 50, 100;
FTO at K = N = 200; invalidity at K = 5.

## Data placement

Download a dataset JSONL into the ignored working directory:

```sh
mkdir -p .dsh-work/patent-bench/novelty
curl -L -o .dsh-work/patent-bench/novelty/test.jsonl \
  https://huggingface.co/datasets/PatSnap/novelty-search-bench/resolve/main/data/test.jsonl
```

`--data-dir` picks a different directory; `--file` points at a file directly.
The repository provides no download step, so a run never reaches the network.

## Results file

Any system under test produces one JSON object keyed by sample id:

```json
{
  "1": ["CN123456A", "US7654321B2"],
  "2": ["EP3456789A1"]
}
```

The sample id is the record's `id` for novelty (falling back to `pn`, then the
line position), `case_id` for FTO, and `data_id` for invalidity. Identifiers are
trimmed, upper-cased, and de-duplicated before matching.

## Running

```sh
pnpm exec tsx scripts/patent-bench/run.ts \
  --dataset novelty \
  --results .dsh-work/patent-bench/results.json \
  --out .dsh-work/patent-bench/novelty-report.json
```

Use `--format json` to print the report as JSON instead of Markdown. `--k`
overrides the cutoffs: a comma list for novelty, one value for FTO and
invalidity. `--pres-depth` changes the FTO PRES depth.

## Scoring modes

The default is strict, matching the leaderboard protocol: a sample with no
ranked result scores 0 for every applicable metric, so the denominator is the
full set of samples that carry ground truth. `--allow-partial` averages only
over submitted samples and is for debugging; do not report those numbers.

A case with no core reference is excluded from the core denominators, as the
invalidity release specifies. An empty returned list scores 0 for every
applicable metric.

## Claim charting

`claim-charting.ts` scores the three metrics from PatentAgentBench appendix D.6
— SP-F1, CP-F1, and PB-AC — from predictions keyed by `data_id`:

```sh
pnpm exec tsx scripts/patent-bench/claim-charting.ts \
  --results .dsh-work/patent-bench/claim-charting-results.json
```

Each case maps to a list of `{ claim_num, target_feature, compare_feature, is_public }`.
`--matcher exact` (the default) requires normalized string equality;
`--matcher token --threshold 0.8` aligns by token overlap instead. The benchmark
does not publish its reference matcher, so scores produced by different matchers
are not comparable, and exact matching is a lower bound.

Case scores are averaged over scored cases and reported on a 0-100 scale; a case
with no prediction scores 0 unless `--allow-partial` is set.

## Generating a submission

`draft.ts` runs a DSH profile with the case's own `task_instruction` and the
disclosure text, adding only the delivery path:

```sh
pnpm exec tsx scripts/patent-bench/draft.ts --case PD-0005
```

No structural requirement is added to the prompt: the rubric scores what the
case asked for, so injecting an outline here would grade the harness rather
than the model. `--print-prompt` prints the exact prompt without running.

`--repair` is opt-in. After the first generation it runs the deterministic P0
checks on the delivered Markdown — claim reference-basis errors plus the
invention-summary, title and abstract rules — sends one repair prompt that
lists only those issues, and writes `<case>.check.json` with the before/after
lists. The checks are Chinese-only, so an English deliverable is skipped.
Without `--repair`, the runner adds no checks or structure.

## Drafting and Office Action response

`rubric.ts` aggregates judge scores with the weights each suite publishes:

```sh
pnpm exec tsx scripts/patent-bench/rubric.ts --dataset oar --scores .dsh-work/patent-bench/oar-scores.json
pnpm exec tsx scripts/patent-bench/rubric.ts --dataset drafting --scores .dsh-work/patent-bench/drafting-scores.json
```

Scores are `{ "<case id>": { "<rubric_name or metric_id>": 0 | 0.5 | 1 | null } }`,
where `null` marks a criterion as not applicable. Every criterion must appear: a
missing key means the case was not scored, and an unscored case counts as not
passing.

- Drafting applies Eq. 18 with each criterion's published weight. The release
  does not publish a pass threshold, so pass rate appears only when
  `--threshold` is given.
- OAR applies Eq. 19 with the published pools (25% foundation, 20% amendment,
  55% argument) and redistributes an inapplicable pool proportionally. Argument
  weight splits equally across applicable objection types, then equally across
  their criteria, because no finer weights are published. Its pass threshold is 80.

`judge.ts` produces that scores file through the DeepSeek Messages API:

```sh
pnpm exec tsx scripts/patent-bench/judge.ts --dataset drafting --case PD-0005 \
  --submissions .dsh-work/patent-bench/submissions \
  --model deepseek-flash --out .dsh-work/patent-bench/judge-drafting.json
```

- `--submissions <dir>` holds one `<case id>.md` deliverable per judged case.
- OAR also needs `--materials <dir>` with `<case id>.md` extracted Office Action
  text, because the release ships the Office Action as a PDF.
- `--case` or `--limit` is required: each judged case is one billed request.
- `DEEPSEEK_API_KEY` is required; `DEEPSEEK_BASE_URL` overrides the endpoint.

The judge answers `{"scores": [0.5, 1, null, ...]}` with one value per criterion in
the listed order, so it never has to echo long criterion names. A wrong array
length or an out-of-range value fails that case instead of being guessed, and
the run exits non-zero when any case failed.

A human reviewer can write the same file; the aggregation does not care which
judge produced it.

## Known limitations

- The public releases are 30–80 cases. They support regression and comparison,
  not training or fine-tuning.
- Novelty, FTO, and invalidity measure retrieval recall, which depends on the
  reachable patent corpus as much as on reasoning. Report the data source
  alongside the score.
- Patent translation needs the Python metric stack the official scorer uses
  (`sacrebleu`, `spacy`, `rouge`), which this repository does not ship, so it is
  not scored here.
