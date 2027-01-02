---
kind: upgrade-guide
description: "The claim-strategy, enablement-report and claim-breadth atoms withhold PFIE insight unless an insight-confirmation receipt matches the current PFIE and source text."
---

# PFIE prompt stages withhold unconfirmed insight

English | [中文](guide.zh.md)

## Change

The `claim-strategy`, `enablement-report` and `claim-breadth` atoms previously sent every `pfe_triples` entry, `insight` included, to the model. They now share one filter that omits `insight` from every node that the supplied `insight_confirmations` receipts do not confirm for the current `pfe_triples` and source text. Only confirmed insights may be treated as inventor statements; unconfirmed nodes remain visible to the model without their `insight` field. Malformed `pfe_triples` no longer reach the prompt raw: the atoms fall back to `features` or `merge_result`.

Host plugins and deployments that inject `pfe_triples` with insights are affected: their model prompts lose those insights until valid receipts are supplied.

## Migration

1. Enable `pfieInsightConfirmationEnabled` and configure both `pfieInsightConfirmationIssuer` and `pfieInsightConfirmationKey` on `@deepseek-ai/dsh-patent-tools` so `record_insight_confirmation` is registered.
2. Call `record_insight_confirmation` to obtain an `insight_confirmation@<digest>` reference for the nodes or candidates the inventor confirmed. Receipts are stored under `<caseDir>/artifacts/` and bind the trimmed source text, so pass the same text that the workflow will use.
3. Pass the reference in `flexible_plan` `run` as `insightConfirmations`, together with the current `pfe_triples` as `pfeTriples`. `patent_workflow_run` has no confirmation input and cannot carry receipts. Stage `params` cannot carry `insight_confirmations`; `flexible_plan` strips and ignores that reserved key.
4. Confirm the rendered prompts keep `insight` on confirmed nodes, omit it on unconfirmed nodes, and ignore a receipt issued for different source text.
