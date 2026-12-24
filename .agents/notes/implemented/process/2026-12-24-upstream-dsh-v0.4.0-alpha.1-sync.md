# Agent Note: upstream dsh-v0.4.0-alpha.1 sync

Status: implemented

English | [中文](2026-12-24-upstream-dsh-v0.4.0-alpha.1-sync.zh.md)

## Problem

Upstream published `dsh-v0.4.0-alpha.1` on 2026-12-24, a release that replaces Cordis associate keys with colon-joined keys, retires the workflow and Ralph tools, changes the subagent descriptor surface, updates pi-ai to 1.11, and adds new PDF, code-viewer, auxiliary-model, session-environment, and worktree packages. The fork carried its own documentation-preview, system-prompt, llm admission, and subagent features in the same packages, so a straight overwrite would drop fork capabilities.

## Decision

- **Merge forward from fork master in one content merge.** Fork master is the merge base; the merge commit keeps the `dsh-v0.4.0-alpha.1` release reachable without a squash.
- **Resolve the 152 conflicts by keeping fork capabilities while adopting upstream interfaces.** `ui-sidebar-documentpreview` keeps the fork Rich Markdown editor and video preview while adopting the upstream PDF.js viewer and `ui-code-viewer` CodeMirror code view. `system-prompt` keeps the fork stable prefix cache and persona while adopting upstream `includeHarnessIdentity`, `includeRuntimeContext`, and `toolOrder`. `llm` keeps the fork request admission and `diagnostic` path alongside upstream `traceId` and `fitOutputCap`. `subagent` keeps the fork `toolFilter` and `persona` while removing the upstream-deleted `outputSchema` and `structured` fields.
- **Adapt fork-owned packages to the upstream breaking changes.** Fork client plugins use colon-joined service keys such as `remote:patentWriting`; the self-evolve listener migrates from `agent/request-error` to `agent/request-finish`; CI keeps the fork `workflows-disabled` layout with the workflow test adapted. Desktop keeps fork branding, icons, LibreOffice side-loading, and packaging patches while adopting upstream Windows ARM64 target support.
- **Align versions and regenerate derived files.** Fork-owned workspace manifests move to `0.4.0-alpha.1`; catalogs, persistence schema, tool and config catalogs, i18n pairing records, and snapshots are regenerated. Twenty-six snapshot files whose diff was limited to time or `durationMs` noise are reverted, so only semantic snapshot changes remain.

## Alternatives considered

- **Squash or rebase the upstream release onto fork master.** Rejected: that breaks the upstream merge base and leaves the next release needing a second historical merge.
- **Take upstream packages wholesale where they overlap fork features.** Rejected: it removes the fork Rich Markdown editor, video preview, prompt prefix cache, request admission, and subagent filtering that fork users rely on.

## Consequences

The fork tracks `dsh-v0.4.0-alpha.1` with upstream history connected. Fork capabilities remain reachable through the shared packages, and fork-only packages adopt the new colon-joined Cordis service keys. Upstream's `docs/upgrade-guide/v0.4.0-alpha.1` guides cover the released breaking changes.

## Testing

`pnpm run typecheck` passes all 5 gates, `pnpm run build` passes all 11 gates, `pnpm run hygiene` passes all 39 gates, `pnpm run test:docs` passes all 31 gates, `pnpm run lint` reports zero findings, `pnpm run duplication` reports zero clones, `pnpm run constraints` passes, `pnpm install --frozen-lockfile` succeeds, and `pnpm run test:snapshot` passes 363 tests with 3 skipped. The last full `pnpm run test` run reports 43 failures, all from FreeCAD real-render subprocesses and 5-second timeout cases under high local Spotlight CPU load; the affected tests pass when rerun individually. Web snapshot replay passes locally (11 files, 32 tests) and the Patent teams panel scenario passes (3 tests); the browser e2e entry `document-preview.e2e.ts` and WebKit lanes remain for later verification.
