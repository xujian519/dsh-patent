---
kind: upgrade-guide
description: "claim_chart_build now sends target text to the model and rejects coverage rows whose quote cannot be verified against that text."
---

# Claim-chart coverage requires evidence text

English | [中文](guide.zh.md)

## Change

`claim_chart_build` and the claim-chart workflow stage used `targets[].source_path` only to verify quotes after generation; the target text never entered the model request, and a `literal`, `anticipation`, or `literal-construction-dependent` row with an empty quote passed validation whenever no source file was configured.

Target text now reaches the prompt as one quarantined data block: either the `source_path` file or the new `targets[].text` inline field, with the file winning when both are given. A coverage row must carry a non-empty quote that occurs verbatim in that text, and a target without text can only map to `not-found` or `needs-evidence`. Quote and pin-cite checks run against the same fragment the prompt shows, so a truncated target never validates quotes from text the model did not see. The prompt budget comes from the new `evidence_char_limit` stage parameter (integer, 1–240000, default 24000 code points, shared across targets). Inline `text` is held to the same `chart_source_max_bytes` limit as a source file, and it is written into the chart document, so it persists in pipeline state and in the saved JSON. A target the workflow derives itself — an office-action citation (oa-response) or a filtered `prior_art` hit (patentability) — carries no text, so a stage run without explicit `chart_targets` can only produce `not-found` or `needs-evidence` rows. `patent_workflow_run` attaches `input` as inline evidence to product targets that carry neither `source_path` nor `text`.

A previously accepted chart with empty quotes on coverage rows now fails validation, is retried, and degrades when the retries also fail.

## Migration

1. Pass the comparison or product text with each `targets[]` entry: keep `source_path` for files or add `text` for inline material. Product targets in `patent_workflow_run` inherit `input` automatically.
2. Stages that derive targets from the office action or filtered prior art carry no text; pass `chart_targets` explicitly with `text` or `source_path` when the chart must decide coverage.
3. Re-run the chart. A coverage row that still fails names the unverifiable quote or the missing text; map targets you cannot supply text for to `not-found` or `needs-evidence`.
4. Raise `evidence_char_limit` in the stage parameters when long targets are truncated and quotes fall outside the fragment provided.
