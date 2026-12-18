---
kind: upgrade-guide
description: "`@deepseek-ai/dsh-patent-core` removes ten unimported root-barrel exports after adjudicating its `@public` markers."
---

# Patent core adjudicates its public root-barrel exports

English | [中文](guide.zh.md)

## Change

`@deepseek-ai/dsh-patent-core` audited its 62 `@public` root-barrel exports and removed ten that no outside package imports and that do not complete an imported API:

- Ground identification: `detectPatentSubject`, `identifyDesignGrounds`, `identifyInvalidationGrounds`, and `identifyReexaminationGrounds` are no longer root-barrel exports. The `v0.2.1-rc.2` upgrade guide already listed them as removed runtime symbols; the module keeps them for the `grounds` builtin handler and `derivePlanSignal`.
- Plan digests: `digestPlan` and `digestSignal` stay internal to the plan compiler. `compilePlan` returns `selection.signalDigest` and `digest`.
- Version readers: `readFigureAcceptanceVersion` and `readApprovalReceiptVersion` stay inside the acceptance and approval validators. The `FigureAcceptanceVersion` and `ApprovalReceiptVersion` types remain exported.
- Internal helpers: `runeSlice` (text utilities used by the anti-slop engine) and `resolveTrimmedKey` (stage-state reader used by builtin handlers) stay in their defining modules.

The remaining 52 markers now name the imported API whose contract each type or value completes, or the released guide that documents it, and the export budget drops from 63 to 52.

Anyone importing one of the ten names from `@deepseek-ai/dsh-patent-core` is affected.

## Migration

1. Rebuild against `@deepseek-ai/dsh-patent-core`; a missing name was removed from `packages/patent/patent-core/src/index.ts`.
2. For ground identification, use the `grounds` builtin handler registered by `registerBuiltinAtoms()`, or `derivePlanSignal(program, text, source)` when you need the plan signal. The ground types (`GroundFinding`, `InvalidationGround`, `ReexaminationGround`, `DesignInvalidationGround`, `SharedGround`, `PatentSubject`) remain exported.
3. For a plan digest, read `selection.signalDigest` or `digest` from the `CompiledPlan` returned by `compilePlan`.
4. For acceptance or approval versions, call `parseFigureAcceptanceJson`/`assertFigureAcceptanceFile` or `assertApprovalReceiptEnvelope`/`parseApprovalReceiptEnvelopeJson`, which apply the version checks. Keep using the exported `FigureAcceptanceVersion` and `ApprovalReceiptVersion` types.
5. For trimmed state keys, use the exported `readStateText` and `resolveKeyList`; there is no root-barrel replacement for `runeSlice`.
6. Run `pnpm run verify-patent-core-exports`. A new root-barrel name needs an importer outside the package or a `@public` marker that names the imported API or released guide it serves.
