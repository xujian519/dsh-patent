# Agent Note: Versioned insight confirmation receipts for PFIE

Status: proposed

English | [中文](2027-01-02-pfie-insight-confirmation-receipt.zh.md)

## Problem

The [insight slot decision](../../implemented/architecture/2026-10-17-pfie-insight-slot-and-consistency-atom.md) records invention insight as an optional string on each PFIE unit. The [PFIE sidecar decision](../../implemented/architecture/2026-12-22-pfie-sidecars-and-targeted-pairing.md) keeps relation reviews, core summaries and exploration candidates read-only and versioned, and the disclosure skill requires every insight to be marked pending inventor confirmation. No state or event records that confirmation: `PFETriple.insight` is a bare string, `PFE_CANDIDATE_STATUS` is a single constant with no successor state, and exploration and TRIZ candidates have no promotion path into the fact layer. Across sessions an agent cannot tell from data which insight the inventor confirmed, while `claim-strategy` injects every `pfe_triples` entry, including unconfirmed insight, into its prompt and asks the model to cover each top-level unit's problem and insight. The skill discipline exists only in prose, and prompt-only obligations in this domain have measured a zero delivery-gate success rate.

## Proposal

Treat inventor confirmation as a signed sidecar receipt bound to the disclosure version and the exact confirmed insight content shown. The fact layer does not change: `PFETriple`, `parsePfeTriples` and `pfe-consistency` stay as they are. One receipt covers existing units of one PFIE snapshot, accepted exploration or TRIZ candidates, or both, and expires when the disclosure digest changes or a confirmed entry no longer matches its unit.

### Receipt content

Add `'insight-confirmation'` to `APPROVAL_SCOPE_NAMES` in `packages/patent/patent-core/src/figure/approval.ts` and one member to `ApprovalScopeDigest`:

```ts
export type ConfirmedInsightEntry = {
  readonly unitId: string
  readonly insight: string
}

export type InsightCandidateAcceptance = {
  readonly candidateId: string
  readonly sourceUnitId: string
  readonly candidateDigest: string
  readonly target:
    | { readonly kind: 'fill-insight'; readonly unitId: string }
    | { readonly kind: 'new-unit'; readonly parentId?: string; readonly resultUnitId: string }
  readonly insight: string
  readonly problem?: string
  readonly features?: readonly string[]
  readonly effects?: readonly string[]
}

export type InsightConfirmationPayload = {
  readonly scope: 'insight-confirmation'
  readonly pfeDigest: string
  readonly sourceDigest: string
  readonly confirmedUnits: readonly ConfirmedInsightEntry[]
  readonly acceptedCandidates: readonly InsightCandidateAcceptance[]
}
```

One receipt is one human decision. `pfeDigest`, `sourceDigest` and each `candidateDigest` are computed by the program from the canonical payload and are never taken from model input; each `confirmedUnits` entry records the insight text the inventor saw so the receipt is auditable on its own. `issuer`, `reviewer` and the timestamp are written by the host composition point. Signing, content-addressed storage and verification reuse the existing approval receipt path: `receiptRef`, `putApprovalReceiptInStore`, `readApprovalReceiptFromStore` and its case-directory wrapper take an artifact name parameter that defaults to `figure_review`, so existing callers stay unchanged; `ArtifactName` gains `insight_confirmation` (`json`, 64-hex digest) with refs shaped `insight_confirmation@<64hex>`; `verifyApprovalReceipt`'s `digestsMatch` gains an `insight-confirmation` branch. `validateApprovalReceipt` gets a dedicated `insight-confirmation` branch, like `filing-formal`, because `assertDigest` accepts only 64-hex strings: `pfeDigest` and `sourceDigest` must be 64-hex, `confirmedUnits` must have unique non-empty `unitId` and non-empty `insight` entries, every accepted candidate must be well formed with a 64-hex `candidateDigest`, and at least one of the two arrays must be non-empty; a `new-unit` candidate must also carry a non-empty `problem`, and two candidates may not share a `fill-insight` target. `putApprovalReceiptInStore` rejects an artifact name that does not match `approvalArtifactName(receipt.scope)`.

### Core functions

New pure module `packages/patent/patent-core/src/pfie/insight-confirmation.ts`:

```ts
export type InsightCandidateInput = {
  readonly candidateId: string
  readonly sourceUnitId: string
  readonly target:
    | { readonly kind: 'fill-insight'; readonly unitId: string }
    | { readonly kind: 'new-unit'; readonly parentId?: string }
  readonly insight: string
  readonly problem?: string
  readonly features?: readonly string[]
  readonly effects?: readonly string[]
}

export function buildInsightConfirmationPayload(input: {
  readonly triples: readonly PFETriple[]
  readonly sourceText: string
  readonly unitIds: readonly string[]
  readonly candidates?: readonly InsightCandidateInput[]
}): PfeParseResult<InsightConfirmationPayload>

export function insightCandidateDigest(
  candidate: Omit<InsightCandidateAcceptance, 'candidateDigest'>,
): string

export type ConfirmedInsightView = {
  readonly unitId: string
  readonly insight: string
  readonly receiptRef: string
  readonly reviewer: string
  readonly confirmedAt: string
}

export function resolveConfirmedInsights(
  receipts: readonly ApprovalReceipt[],
  triples: readonly PFETriple[],
  sourceText: string,
): {
  readonly confirmed: readonly ConfirmedInsightView[]
  readonly staleReceiptCount: number
  readonly ignoredEntryCount: number
}

export function applyConfirmedCandidates(
  triples: readonly PFETriple[],
  accepted: readonly InsightCandidateAcceptance[],
): PfeParseResult<readonly PFETriple[]>
```

### Match and expiry rules

- A receipt applies only while `sourceDigest` equals the current `pfeDigests(triples, sourceText).sourceDigest`; otherwise the whole receipt is ineffective and increments `staleReceiptCount`.
- A direct `confirmedUnits` entry applies when a current unit has the same id and identical insight text.
- An accepted `fill-insight` candidate applies when the current unit named by `target.unitId` carries the receipt's insight text verbatim; a `new-unit` candidate applies when a current unit with id `target.resultUnitId` carries the same insight text with a matching `parentId`. The consumer recomputes `insightCandidateDigest` and ignores an entry whose digest does not match.
- Entries that match no current unit, carry different text, or fail the digest check contribute nothing and increment `ignoredEntryCount`; entries of a receipt already counted in `staleReceiptCount` are not counted again.
- Applying accepted candidates changes `pfeDigest` but leaves the matches above valid, so one receipt can confirm existing units and accept candidates in the same decision.
- `pfeDigest` records the snapshot the inventor saw and appears in the audit and the confirmation output; a difference does not invalidate an entry whose source and content still match.
- `buildInsightConfirmationPayload` fails on duplicate unit or candidate ids, a `fill-insight` target that is missing, already has an insight, or is claimed by two candidates in the batch, a `new-unit` missing a non-empty `problem`, or a `new-unit` `parentId` that is absent from the input; it allocates each `new-unit` `resultUnitId` in candidate order from the largest numeric `T` suffix in the input plus one, or from `T1` when the input has none.
- `applyConfirmedCandidates` treats a `fill-insight` target whose insight already equals the receipt text as a no-op success for idempotent retries and fails on a different non-empty insight, treats a `new-unit` whose `resultUnitId` already names a unit with the same insight text and `parentId` as a no-op success and fails on a `resultUnitId` that names different content, requires every applied `new-unit` candidate to have a non-empty `problem` and `parentId` to exist in the input, and returns a new array.

### Tool and approval path

New tool `record_insight_confirmation` in `packages/patent/patent-tools/src/tool/record-insight-confirmation.ts`, built like `record_figure_review` with a host-injected approval service lookup, issuer, signing key and clock. Its input is `case_id`, `text`, `pfe_triples`, `unit_ids`, optional `candidates` with id, source unit, target, insight, problem, features and effects, plus optional `reviewer` and `note`. Execution order: trim `text` and fail when empty so the source digest matches the trimmed `source_text` consumers read; parse and validate triples and candidates; build the payload; compute the derived promoted snapshot with `applyConfirmedCandidates` so an invalid promotion fails before asking; resolve issuer and signing key as a required pair; ask the deployment approval service with a question that opens with the case id, `pfeDigest` and `sourceDigest` and then lists every confirmed unit (id, problem, insight) and every accepted candidate (id, target, insight, problem, features, effects) in full; a batch whose full list exceeds the question bound fails before asking instead of truncating. Only `allowed-once` constructs the receipt and writes it; refusal, cancellation and a missing service fail without writing a receipt. The output returns `confirmation_ref`, both digests, confirmed ids, accepted candidate ids, and the derived `promoted_pfe_triples` snapshot. A deployment config key `pfieInsightConfirmationEnabled` (default `false`) registers the tool through `config.ts`, `wiring/workflow-tools.ts` and `managed-declarations.ts`, and the issuer and signing key come from `pfieInsightConfirmationIssuer` and `pfieInsightConfirmationKey`; the shipped `patent` preset enables it for the controlled pilot and sets the issuer, while the key must come from the deployment environment. The idempotent retry rule belongs to `applyConfirmedCandidates` only: calling the tool again against the promoted snapshot fails payload building for an already-filled `fill-insight` candidate target, because another confirmation requires a new human decision and a new receipt.

### Consumer isolation

`claim-strategy`, `enablement-report` and `claim-breadth` add `insight_confirmations` to their `inputSchema` and share `buildPfeReference` in `packages/patent/patent-core/src/pfie/prompt-reference.ts`. The helper parses `pfe_triples`, keeps only receipts that pass full `assertApprovalReceipt` shape validation with scope `insight-confirmation` and decision `approved`, calls `resolveConfirmedInsights` against the state's `pfe_triples` and `source_text`, and strips `insight` from every unit not covered by a current receipt; problem, features and effects stay. The `claim-strategy` prompt states that only confirmed insight may be treated as the inventor's statement and that unconfirmed insight cannot justify an independent claim. Without receipts, every insight is unconfirmed. When `pfe_triples` fails `parsePfeTriples`, the reference falls back to `features` or `merge_result` rather than echoing raw entries, because raw entries may carry unconfirmed insight. This matches the skill rule that unconfirmed insight must not enter claim argument or specification reasoning; the cost is that a first straight run of `patent_disclosure_v1` gives these stages no insight until a confirmation receipt exists for that fact version. Other internal readers of `pfe_triples` keep the raw `insight` text: `search` formats it into the search prompt and `draft-review` may read the triples; they are internal aids rather than claim or specification reasoning, and only these three stages consume the confirmed set.

### Workflow carriers

Confirmation acts on one fact version, so the design adds an explicit carrier instead of relying on state surviving between calls.

- `flexible_plan` `run` gains two optional inputs: `pfeTriples`, validated by `parsePfeTriples` and seeded as state key `pfe_triples`, and `insightConfirmations`, whose receipt refs are verified at the tool boundary (case, scope, trusted issuer, signature) and seeded as `insight_confirmations`. When `insightConfirmations` is non-empty, `pfieInsightConfirmationIssuer` and `pfieInsightConfirmationKey` must both be configured through `resolveApprovalSignerSettings`, or the run fails with `setup_required`. Stage `params` drop the reserved key `insight_confirmations` when a stage is created or added and when a persisted plan is loaded, so the executor never receives it; ignoring this no-effect value keeps compatibility with plans accepted by the released version (G.9), while model-supplied params cannot inject or override receipts outside the verified `insightConfirmations` path. With the existing `inputText` mapped to `input` and `source_text`, a plan whose stages start at `claim_strategy` runs on the exact snapshot the inventor saw; every `run` rebuilds the workflow context, so the seed is the carrier. The design covers a plan whose first stage is `claim_strategy`; later drafting stages run on keys produced inside the same plan run, and `title`, `tech_domain` and `prior_art` stay optional inputs of that plan. A plan that includes `extract` or `merge` stages overwrites the seeded `pfe_triples` when `merge` runs.
- `patent_workflow_run` takes no `insightConfirmations` parameter and `patent_disclosure_v1` gains no mid-run gate: the only shipped manifest with a `claim_strategy` stage runs it before its single approval gate, so a fresh run re-extracts `pfe_triples` and invalidates earlier receipts, while a resumed paused run never re-executes `claim_strategy`. Manifest validation also rejects a rewind that crosses an approval gate, and `legal_gaps` rewinds to `extract_problem`.
- Promotion uses the same carrier: the caller passes `promoted_pfe_triples` as `pfeTriples` together with the same `confirmation_ref`.

### Ownership and flow

| State | Owner |
|---|---|
| PFIE facts | extraction and merge (`pfe_triples`) |
| Human decision | deployment approval service audit plus signed content-addressed receipt |
| Current confirmed insights | pure `resolveConfirmedInsights`, computed on read and never stored as authority |
| Promoted facts | pure `applyConfirmedCandidates`, passed forward explicitly by the caller |
| Consumer view | verified receipts under state key `insight_confirmations`; `claim_strategy` reads only the derived set |

- Run extraction to obtain `pfe_triples`, for example a flexible plan whose stages stop after `consistency` or the `merge` stage output of a disclosure run, and present the PFIE table to the inventor.
- Call `record_insight_confirmation` with the triples, confirmed unit ids and accepted candidates, and receive `confirmation_ref` plus optional `promoted_pfe_triples`.
- Run a follow-up `flexible_plan` `run` containing `claim_strategy` and later drafting stages, with `inputText`, `pfeTriples` set to the confirmed or promoted snapshot, and `insightConfirmations: [ref]`; `claim_strategy` resolves the receipts against the seeded version and keeps only confirmed insight.
- A straight `patent_workflow_run` manifest run strips unconfirmed insight and takes no confirmation input; the seeded flexible plan is the only path on which confirmed insight reaches `claim_strategy`.

### Implementation map

- `packages/patent/patent-core/src/figure/approval.ts` and `digest.ts`: new scope, validation branch, artifact name parameter.
- `packages/patent/patent-core/src/pfie/insight-confirmation.ts` and `index.ts`: pure functions and exports.
- `packages/patent/patent-core/src/pfie/prompt-reference.ts`: shared confirmed-insight prompt filter.
- `packages/patent/patent-workflow/src/artifacts/store.ts` and `review.ts`: artifact name on write and read, scope/artifact match check, digest branch.
- `packages/patent/patent-tools/src/tool/record-insight-confirmation.ts`, `config.ts`, `wiring/workflow-tools.ts`, `managed-declarations.ts`: tool and registration.
- `packages/patent/patent-tools/src/tool/patent-flexible-plan.ts`: `pfeTriples` and `insightConfirmations` inputs, reserved stage-param rejection, receipt verification and state seeding.
- `packages/patent/patent-core/src/atoms/handlers/builtin/claim-strategy.ts`, `quote-stage.ts`, `claim-breadth.ts`, `enablement-report.ts`: input keys and prompt filtering.
- `packages/patent/patent-case-tools/src/artifact-records.ts`: JSON media type for `insight_confirmation`.
- Bundled preset, disclosure skill, design doc, generated tool catalog and tests.

## Alternatives considered

**Store confirmation state on the fact layer.** Add `insightStatus` to `PFETriple` or an `insight_status` state key. It pollutes the fact digest, makes every sidecar result stale after a confirmation, keeps state per run or per session, and lets model-supplied input self-certify a human decision. The live approval gate already records that a model-supplied whitelist is not a human decision, and `record_figure_review` established that only the host approval service can issue a receipt.

**Add a separate insight confirmation receipt type.** Sharing only the signing primitive would leave two receipt types and two verification paths for one question, who approved what and when. Extending the existing approval scope keeps one proof mechanism at the cost of a non-figure scope living in the `figure/` module.

**Trigger a workflow rewind from a relation review gap.** Model semantic verdicts stay advisory and non-blocking by the [sidecar decision](../../implemented/architecture/2026-12-22-pfie-sidecars-and-targeted-pairing.md), and they do not become a confirmation or a rework trigger here.

**Add a confirmation gate inside `patent_disclosure_v1` before `claim_strategy`.** Manifest validation rejects every rewind that crosses an approval gate (`packages/patent/patent-core/src/workflow/manifest.ts`), and `legal_gaps` rewinds to `extract_problem`; the deployment approval service also returns only `allowed-once`, so one gate cannot record which units the inventor selected. The flexible-plan carrier keeps the shipped manifest and its rewind graph unchanged.

**Accept confirmations on `patent_workflow_run`.** The only shipped manifest with a `claim_strategy` stage runs it before its single approval gate, so a fresh run re-extracts and invalidates prior receipts while a resumed run never re-executes `claim_strategy`; the parameter would have no reachable consumer.

## Acceptance criteria

- A receipt is issued only after the deployment approval service returns `allowed-once`; refusal, cancellation and an unavailable service write nothing.
- At the `flexible_plan` boundary, signature, issuer trust, case id, scope and receipt shape checks reject forged, untrusted, malformed or cross-case receipts with a tool error; a receipt that passes those checks but no longer matches the current disclosure digest or confirmed content is downgraded to unconfirmed by `resolveConfirmedInsights` and never fails the run.
- Changing the disclosure digest makes the confirmation stale; a unit or insight text mismatch leaves the entry unconfirmed; no fuzzy matching applies.
- Accepted candidates promote only into their declared target kind and never overwrite an existing insight.
- Reapplying an accepted `fill-insight` to a snapshot that already carries the same insight succeeds without change, and a snapshot with a different existing insight fails.
- Reapplying an accepted `new-unit` to a snapshot whose `resultUnitId` already carries the same insight text and `parentId` succeeds without change, and a unit at that id with different insight text or `parentId` fails.
- `claim-strategy`, `enablement-report` and `claim-breadth` remove unconfirmed insight from their prompt while keeping problem, features and effects; a run without receipts has no confirmed insight; malformed `pfe_triples` containing insight falls back to `features` or `merge_result` without leaking the raw entries.
- `flexible_plan` drops the reserved `insight_confirmations` key from stage `params` on `create`, `add` and plan load without failing, so only verified `insightConfirmations` refs reach the state key.
- `flexible_plan` `run` rejects invalid `pfeTriples` and forged or untrusted receipt refs before executing any stage, and a plan whose first stage is `claim_strategy` resolves confirmed insight only against the seeded snapshot.
- An approval request that lists more units or candidates than the question bound allows fails before asking the approval service.
- A receipt that both confirms existing units and accepts candidates still covers the confirmed units after `applyConfirmedCandidates` produces the promoted snapshot.
- Tests cover receipt scope validation and signing, disclosure digest expiry, confirmation survival across promotion, promotion retry idempotency for both targets, both candidate targets, ignored-entry diagnostics, tool refusal paths, workflow input verification and the claim-strategy prompt assertion.

## Risks

- Confirmation matches the disclosure digest plus each entry's id and insight text; a re-extraction that changes either stops matching, and the interactive flow depends on the caller passing the same snapshot explicitly, with a mismatch degrading to unconfirmed rather than failing the run.
- Long confirmation batches can exceed a readable approval question; the tool rejects oversized batches instead of truncating.
- The strict default removes insight from first-pass claim strategy prompts, so recorded snapshots and prompt-size assertions for claim strategy change.
- Extending `ApprovalReceipt` with array fields widens validation and verification code shared with figure approvals, so a defect there affects both features.
- The tool relies on the agent passing the same `pfe_triples` the inventor saw; a mismatch is treated as unconfirmed rather than confirmed, which is safe but can look like a failed confirmation to the user.
