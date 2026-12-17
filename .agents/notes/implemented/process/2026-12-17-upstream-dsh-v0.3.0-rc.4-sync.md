# Agent Note: upstream dsh-v0.3.0-rc.4 sync

Status: implemented

English | [中文](2026-12-17-upstream-dsh-v0.3.0-rc.4-sync.zh.md)

## Problem

Upstream published `dsh-v0.3.0-rc.4` on 2026-12-17, four commits and 462 changed files after the fork's `dsh-v0.3.0-rc.3` base. Besides the release version bump, the release backports optional runtime descriptions for the bash tool to the 0.3.0 line and updates the terminal card model to recognize one-shot bash calls from recorded cwd metadata.

## Decision

- **Merge forward in one content merge from the rc.3 merge base.** The merge base equals the `dsh-v0.3.0-rc.3` tag, so one merge keeps upstream ancestry reachable without a squash or a second-hop merge.
- **Resolve the six conflicts by keeping fork-side formatting and descriptions while adopting the rc.4 version.** Six package manifests keep fork descriptions and multiline `publishConfig` with version `0.3.0-rc.4`.
- **Restore the `ParsedToolCall` export in `raw-tool-call.ts`.** The fork's earlier file-local export cleanup removed the export, while the upstream terminal card model now imports the type; restoring the export resolves the client compiler failure without changing behavior.
- **Bump the 52 fork-owned manifests to `0.3.0-rc.4`.** Workspace constraints require every manifest to match the root version; the lockfile is unchanged after the bump.
- **Re-record generated baselines instead of hand-editing them.** Nine ACP handshake snapshots refresh the pinned `agentInfo.version`.
- **Leave pre-existing master gate failures out of the sync.** `verify-export-jsdoc`, `verify-package-paths`, and `verify-client-catalog` fail on fork master before this merge and stay unchanged here.

## Alternatives considered

- **Squash or rebase the upstream release onto fork master.** Rejected: a squash breaks the upstream merge base and forces a second historical merge on the next release.
- **Duplicate the parsed tool call shape in the terminal card model.** Rejected: restoring the single exported type keeps one declaration shared by every card model.

## Consequences

The fork tracks `dsh-v0.3.0-rc.4` with upstream history connected. No patent runtime code is affected by the upstream release.

## Testing

`pnpm run constraints` passes with all 531 workspace projects aligned. `pnpm run typecheck` passes all 5 gates. `pnpm run build` passes all 11 gates. `pnpm run hygiene` passes all 38 gates. `pnpm run lint` reports zero findings. `pnpm run duplication` reports zero clones. `pnpm run test:docs` passes all 31 gates. `pnpm run test:snapshot` replays 354 passing and 2 skipped tests after refreshing the nine ACP handshake snapshots. The targeted bash tool and terminal card suites pass 206 of 206 tests. `pnpm run doc-sync` passes 51 of 54 gates; the three failures are the pre-existing ones named above.
