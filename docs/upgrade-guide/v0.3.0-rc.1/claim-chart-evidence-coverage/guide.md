---
kind: upgrade-guide
description: "claim_chart_build now sends target text to the model and rejects coverage rows whose quote cannot be verified against that text."
---

# Claim-chart coverage requires evidence text

English | [中文](guide.zh.md)

## Change

`claim_chart_build` and the claim-chart workflow stage used `targets[].source_path` only to verify quotes after generation; the target text never entered the model request, and a `literal`, `anticipation`, or `literal-construction-dependent` row with an empty quote passed validation whenever no source file was configured.

Target text now reaches the prompt as one quarantined data block: either the `source_path` file or the new `targets[].text` inline field, with the file winning when both are given. A coverage row must carry a non-empty quote that occurs verbatim in that text, and a target without text can only map to `not-found` or `needs-evidence`. The prompt budget comes from the new `evidence_char_limit` stage parameter (default 24000 code points, shared across targets); a truncated target is marked in the data block and its quotes must stay inside the fragment provided. `patent_workflow_run` attaches `input` as inline evidence to product targets that carry neither `source_path` nor `text`.

A previously accepted chart with empty quotes on coverage rows now fails validation, is retried, and degrades when the retries also fail.

## Migration

1. Pass the comparison or product text with each `targets[]` entry: keep `source_path` for files or add `text` for inline material. Product targets in `patent_workflow_run` inherit `input` automatically.
2. Re-run the chart. A coverage row that still fails names the unverifiable quote or the missing text; map targets you cannot supply text for to `not-found` or `needs-evidence`.
3. Raise `evidence_char_limit` in the stage parameters when long targets are truncated and quotes fall outside the fragment provided.
