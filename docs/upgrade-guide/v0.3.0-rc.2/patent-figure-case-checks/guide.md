---
kind: upgrade-guide
description: "Figure acceptance and filing gates now compute and enforce case-level consistency and claim checks."
---

# Figure acceptance and filing enforce case-level checks

English | [中文](guide.zh.md)

## Change

`verify_patent_figure` with `claims` now derives claim bindings, computes `setConsistency`, `claimReferenceCheck`, and `claimRelationCheck` from all case figure artifacts, writes them into `figure-acceptance.json`'s `case.checks`, and persists the bindings in `case.claimBindings`. Without `claims` on the first figure write, the three checks stay `not_assessed` as before; later merges reuse the persisted bindings.

`build_patent_filing` and `verify_patent_filing` now recompute those three checks through `patentFigureCapabilities.caseChecks`. Under `figureEvidenceGate: error`, a `failed`, `not_assessed`, or record-mismatched case check rejects the call; under `warning` the findings appear in warnings or `figureDelivery.issues`. Case checks require claims text for the build and persisted claim bindings for final verification.

`FigureCapabilityProviders` gains `caseChecks`; custom providers without it report `setup_required` under the error gate. Acceptance files gain optional `case.claimBindings`.

## Migration

1. When writing acceptance for a case, pass `claims` to `verify_patent_figure` on the first (or last) write so `case.checks` and `case.claimBindings` are populated; pass `parent_acceptance_ref` as before for multi-figure aggregation.
2. Ensure the filing draft's `claims` match the claims used to write the acceptance file, or the case checks will differ and `figureEvidenceGate: error` rejects.
3. If you supply custom `patentFigureCapabilities`, add a `caseChecks` verifier; otherwise formal builds fail with `setup_required`.
4. Refresh snapshots that pin the changed tool descriptions.

Confirm: the stored acceptance file has `case.checks` passed and `case.claimBindings` present; `build_patent_filing` and `verify_patent_filing` pass under the error gate; changing a claim mark or removing a relation makes the corresponding check fail and the gate reject.
