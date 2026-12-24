---
kind: upgrade-guide
description: "The patent workbench DTO is now `WORKBENCH_DTO_V2` with version `2`; coverage matrices may carry verified immutable geometry-fact references and summaries."
---

# Patent workbench DTO moves to version 2

English | [中文](guide.zh.md)

## Change

`WorkbenchDtoVersion` in `@deepseek-ai/dsh-patent-core` now resolves to `WORKBENCH_DTO_V2` (`2`); `WORKBENCH_DTO_V1` remains exported as historical vocabulary. `CaseSummary`, `FigureCaseSnapshot`, `FigureIssue`, `AnnotationPatchRequest`, `AnnotationPatchResult`, and their project-scoped variants now carry `version: 2` in requests and results. Code that compared the workbench `version` field with `1` or constructed requests with `version: 1` must use `WORKBENCH_DTO_V2`.

The V2 coverage-matrix types add optional `geometryFactRefs` on features and optional `geometryFacts` observation summaries on rows. Workbench readers resolve those facts from the current artifact's verified immutable document sources; callers no longer supply a `geometryFacts` payload in the Remote request. Rows remain driven by the existing five-state rules, and missing or unverified fact sources stay `not_assessed`.

## Migration

1. Import `WORKBENCH_DTO_V2` and use it for every workbench request and version assertion; keep `WORKBENCH_DTO_V1` only for historical vocabulary or migration fixtures.
2. Update workbench clients and snapshots that assert `version === 1` to expect `2`, including project-scoped requests and annotation or approval results.
3. Remove client-supplied `geometryFacts` arrays from `readCoverageMatrix` and `readProjectCoverageMatrix` requests; keep immutable geometry-fact refs on features and make the referenced JSON facts available through the artifact's verified sources.
4. Run `pnpm run typecheck` and the affected workbench tests; verify coverage rows in legacy and project reads report `not_assessed` unless the fact source is present and digest-verified.
