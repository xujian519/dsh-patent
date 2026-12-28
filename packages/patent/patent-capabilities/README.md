---
description: "Neutral capability contracts, proof levels, and presentation keys shared by patent-filing, patent-tools, and their proof-reporting consumers."
kind: "package-reference"
---

# @deepseek-ai/dsh-patent-capabilities

English | [中文](README.zh.md)

## Summary

This package owns the neutral service keys, structural contracts, proof levels, and presentation keys shared by patent filing, patent tools, and their proof-reporting consumers. It lets filing resolve a managed host and figure providers through injected contracts without importing the tools plugin and gives legal authorities, delivery approvals, and page-count reports one deterministic proof presentation. It registers no service, tool, prompt section, or model-visible text.

## Table of Contents

- [Package surface](#package-surface)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

<a id="package-surface"></a>
## Package surface

`PATENT_FILING_MANAGED_SERVICE` and `PATENT_FIGURE_CAPABILITIES_SERVICE` are the two Cordis service keys. `PatentFilingManagedHost` and its `ManagedFilingInputCheckResult`, request, validation, and scope records define what a provider must return. `FigureCapabilityProviders` is re-exported from `patent-core`, which owns the figure verification vocabulary. The `DeliveryProfile` type keeps the shared `review` and `formal` values in one place.

`readFilingDraftArguments()` extracts the shared `caseId`, `draft_resource_id`, and `draft_revision_id` arguments while preserving whether each draft identifier was supplied. `parseFilingReviewRequest()` converts those identifiers into the admission record for a filing review operation. Filing and workflow tools pass their own draft domain type, so both use the same argument rules without importing each other; draft-save admission uses the same reader to distinguish a new resource from an explicit base revision.

Providers, case storage, figure verification, and receipt checks remain with their owning plugins. A consumer may inject an independent provider in tests or compose the tools provider in production.

`TrustMode` is the closed deployment mode (`minimal` or `strong`), and `ProofLevel` is the closed record strength (`internal-recorded`, `release-reviewed`, or `externally-verifiable`). `ProofMetadata` groups the two fields for reports and receipts; the types describe proof strength only and implement no signature, trusted time, or key management.

`projectProofPresentation()` is a pure, deterministic, IO-free projection. Given `trustMode`, `proofLevel`, a `ProofScenario` (`legal-authority`, `delivery-approval`, or `page-count`), and optional `allowedLevels` containing the levels the caller's evidence supports, it returns `allowed`, stable semantic keys for the mode, level, and scenario, and the `limitationKeys` that must be rendered beside the claim. It returns no localized text: each CLI or UI resolves the keys through its own locale dictionary. `allowedLevels` can narrow the evidence scope but cannot widen what the active trust mode and scenario permit:

| Scenario | `minimal` | `strong` |
|---|---|---|
| `legal-authority` | `internal-recorded`, `release-reviewed` | all three levels |
| `delivery-approval` | `internal-recorded` | all three levels |
| `page-count` | `internal-recorded`, `release-reviewed` | all three levels |

`internal-recorded` requires `patent.proof.limitation.internal-record-only`, `patent.proof.limitation.no-tamper-resistance`, `patent.proof.limitation.no-offline-verification`, and `patent.proof.limitation.scope-bound-to-content`. `release-reviewed` requires the no-tamper-resistance, no-offline-verification, and scope-bound-to-content keys. `externally-verifiable` requires `patent.proof.limitation.scope-bound-to-content`. A rejected projection keeps the claimed level's limitation keys and adds a stable `rejectionKey` from `PROOF_PRESENTATION_KEYS.rejection`; consumers must not render a rejected claim as a permissible proof level.

## Model Experience

None, as this package registers no tools, prompt sections, or model-visible text.

#### KV Cache effect

Independent; no request content or reusable prefix changes.

## Known Limitations and Deferred Work

- **Service realm matters** — providers must be published in the same Cordis service realm expected by their consumers.
- **Proof metadata only** — this package describes proof levels and presentation keys; it does not sign records, establish trusted time, manage keys, resist local tampering, or provide localized copy.

### Dev Note

None.
