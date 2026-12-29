# Agent Note: upstream dsh-v0.4.0-rc.2 sync

Status: implemented

English | [中文](2026-12-29-upstream-dsh-v0.4.0-rc.2-sync.zh.md)

## Problem

Upstream published `dsh-v0.4.0-rc.2` on the fork's `dsh-v0.4.0-rc.1` merge base (27 upstream commits, 300 files). The release adds host-umask-aware `0644` defaults for new text files, structured CI evidence workflow artifacts, sidebar and layout performance fixes, and a ui-chat turn-tail branch gate change. The fork has to merge the release forward without losing fork capabilities and keep fork-owned manifests aligned to the release version family.

## Decision

- **Merge forward once from rc.1.** `dsh-v0.4.0-rc.1` is an ancestor of fork master, so the sync branch merges `dsh-v0.4.0-rc.2` in one merge commit without rebasing, squashing, or pushing tags. The PR to fork master must use a merge commit.
- **Resolve manifest conflicts by keeping fork formatting.** The four conflicted manifests (`ui-sidebar-documentpreview`, `authentication-desktop`, `tool-lsp`, `subprocess`) keep fork descriptions and formatting and take version `0.4.0-rc.2`. All 63 fork-owned manifests align to `0.4.0-rc.2`; release verification reports 512 members with zero unordered peer declarations.
- **Absorb upstream behavior and keep fork layout.** Upstream file-permission defaults and its `docs/upgrade-guide/v0.4.0-rc.2/` guide, the CI evidence action (`.github/actions/ci-results`), sidebar/layout performance fixes, and the turn-tail branch behavior are adopted. Upstream workflow edits land in the `.github/workflows-disabled/` archive; only the active `ci-standby.yml` changed. Fork packages, `dsh-timeout-guard`, desktop bridges, and patent tooling stay intact.
- **Regenerate derived artifacts and refresh pinned snapshots.** The config catalog, Cordis API catalog, module graph, client slot catalog, and translation pairing records report no drift. ACP snapshots refresh `agentInfo.version` from `0.4.0-rc.1` to `0.4.0-rc.2` in 9 files; the session snapshot suite has no semantic changes.

## Alternatives considered

- **Squash or rebase onto rc.2.** Rejected: it breaks upstream ancestry and doubles conflicts in the next sync.
- **Take upstream manifests wholesale on conflict.** Rejected: it drops fork manifest formatting and descriptions, and leaves fork-owned manifests outside the release version family.

## Consequences

The fork is connected to upstream through `dsh-v0.4.0-rc.2` while fork capabilities stay intact. Upstream deleted no files, added no packages, and left `pnpm-lock.yaml` unchanged, so no fork-only configuration becomes orphaned. Upstream's new upgrade guide documents the text-file permission default.

## Testing

`pnpm run constraints` passes, and release verification reports 512 members at `0.4.0-rc.2`. `pnpm run typecheck` passes 5 gates, `pnpm run lint` reports zero findings, `pnpm run build` passes 12 gates, `pnpm run hygiene` passes 41 gates, `pnpm run test:docs` passes 33 gates, `pnpm run doc-sync` passes 55 gates, and `pnpm run duplication` reports zero clones. `pnpm run test:snapshot` passes 344 tests with 3 skipped. ACP snapshots replay after a full build. Fork-specific static gates (package metadata, client domain graph, IPC standards, patent law and rule checks, self-evolve eval) pass. The full unit suite reports 92,228 cases: 91,958 passed, 256 skipped, and 14 failed; 10 failures pass on isolated rerun (parallel-load timeouts), and 4 failures in `ptc-runtime` and the two `dot-text-to-path` figure baselines are pre-existing local Electron/dot environment differences (rc.2 changes only manifest versions in those areas). The darwin skip budget is refreshed to 92,228 cases and 256 skipped, and `verify-test-skips` passes.
