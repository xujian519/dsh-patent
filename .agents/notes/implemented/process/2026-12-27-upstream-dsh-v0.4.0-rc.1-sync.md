# Agent Note: upstream dsh-v0.4.0-alpha.3 and rc.1 sync

Status: implemented

English | [中文](2026-12-27-upstream-dsh-v0.4.0-rc.1-sync.zh.md)

## Problem

Upstream published `dsh-v0.4.0-alpha.3` and `dsh-v0.4.0-rc.1` after the fork's `dsh-v0.4.0-alpha.1` merge base, while the skipped `dsh-v0.4.0-alpha.2` release was still unmerged. Directly taking the latest release would leave alpha.2 unavailable to the release history, and overwriting shared packages would drop fork capabilities in workspace files, Typert analysis, desktop packaging, document and video previews, and patent tooling. The merged client graph also exposes fork client imports of Host Cordis Context declarations that must be routed through shared type-safe subpaths.

## Decision

- **Merge forward through every skipped release.** The fork merges `dsh-v0.4.0-alpha.2`, `dsh-v0.4.0-alpha.3`, and `dsh-v0.4.0-rc.1` as separate merge commits on the sync branch, without rebasing, squashing, or pushing tags. The final PR to fork master must use a merge commit.
- **Absorb upstream interfaces while retaining fork behavior.** `workspace-files` adopts `WorkspaceLocation` and `WorkspaceFileScope` while keeping fork `writeBytes`, host-scoped authorization, and local-only `fs/observed` events. Typert adopts upstream `compiler/analyzer.ts` and `source/*` modules, removes the fork's duplicate root analyzer modules, and retains fork invocation identity validation through an exported helper. Test callers migrate from removed `AgentLoop.create` to `createTestAgent`; the desktop CUA helper keeps the fork release-to-dev application fallback.
- **Reconcile alpha.3 and rc.1 client changes.** Fork document preview, video studio, ui-tool file host injection, and conversation layout remain intact while adopting upstream location and reference types. Welcome copy keeps the `DSH Patent` brand with upstream's version-neutral wording. All 63 fork-owned manifests and the upstream manifests align to `0.4.0-rc.1`; catalogs, module graph, and translation pairing records are regenerated.
- **Route client imports through client-safe surfaces.** Client and parity tests import `ToolCallId`, `LlmAttemptId`, and session predicates through `/types`, `/src/brand.ts`, and `/src/types.ts` as appropriate; `HarnessError` comes from `@deepseek-ai/dsh-error`. `patent-case` moves index snapshot types into its client-safe `/types` module, and `video-mode` extracts project grammar and store names into `grammar.ts`. Intentional fork errors and Markdown rhythm selectors carry local gate exceptions where their existing behavior is required.
- **Keep only semantic snapshot changes.** Refreshing updates ACP agent versions, `subagent_fork` tool schema descriptions, and image attachment `coordinateSpace`; 27 files whose diffs contain only timing, duration, or creation-time noise are reverted.

## Alternatives considered

- **Take only the latest release or rebase onto it.** Rejected: skipping alpha.2 breaks the release ancestry and leaves the next sync with a disconnected merge base.
- **Resolve conflicts by taking upstream files wholesale.** Rejected: it removes fork workspace write, analyzer identity, desktop helper, document/video preview, and patent behaviors.
- **Refresh and commit every generated snapshot.** Rejected: timing-only snapshot churn adds noise without changing behavior.

## Consequences

The fork is connected to upstream through `dsh-v0.4.0-rc.1` with fork capabilities preserved. Fork-only and upstream manifests share the release version, client code no longer pulls Host Cordis Context declarations into the client graph, and repeated hygiene exceptions document intentional fork behavior locally. Upstream guides in `docs/upgrade-guide/v0.4.0-alpha.2/` and `docs/upgrade-guide/v0.4.0-alpha.3/` cover released breaking changes.

## Testing

`pnpm run typecheck` passes all 5 gates, `pnpm run lint` reports zero findings, `pnpm run build` passes all 12 gates, `pnpm run hygiene` passes all 40 gates, `pnpm run test:docs` passes all 33 gates, `pnpm run duplication` reports zero clones, and `pnpm run test:snapshot` passes 341 tests with 3 skipped. Focused affected tests report 969 passed; two 5-second timeouts pass when rerun individually, and one patent-writing managed-path assertion differs only by macOS `/var` to `/private/var` canonicalization. ACP snapshots replay successfully after a full build.
