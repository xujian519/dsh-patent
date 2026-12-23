# Agent Note: upstream dsh-v0.3.0-rc.5 sync

Status: implemented

English | [中文](2026-12-23-upstream-dsh-v0.3.0-rc.5-sync.zh.md)

## Problem

Upstream published `dsh-v0.3.0-rc.5` on 2026-12-23, seven commits and 472 changed files after the fork's `dsh-v0.3.0-rc.4` base. Besides the release version bump, the release lets the pwsh tool accept an omitted display-only `description` at execution while keeping the model schema strict, extends the Web terminal-card one-shot recognition to pwsh results with recorded cwd, and keeps a foreground shell result that outlived its timeout and continues as a background job generic in the terminal card.

## Decision

- **Merge forward in one content merge from the rc.4 merge base.** The merge base equals the `dsh-v0.3.0-rc.4` tag, so one merge keeps upstream ancestry reachable without a squash or a second-hop merge.
- **Resolve the 17 conflicts by keeping fork-side manifests and regenerated translation hashes.** Fifteen package manifests keep fork names, descriptions, and formatting with version `0.3.0-rc.5`; the two README records (`ui-tool`, `webworker-runtime`) pair their auto-merged README bodies via `verify-translation-pairing --write`.
- **Bump the 55 remaining `0.3.0-rc.4` manifests to `0.3.0-rc.5`.** Workspace constraints require every workspace manifest to match the root version; the lockfile is unchanged after the bump. The 55 include the 15 conflicting manifests.
- **Refresh the nine ACP handshake snapshots.** Their pinned `agentInfo.version` moves to `0.3.0-rc.5`.
- **Adapt the new `pwsh-omitted-description` fixture to the retired workflow tool.** Fork master removed the workflow tool in upstream PR #10511, so the rc.5 release fixture's `tool:workflow` system section is dropped and the following section index stays contiguous.
- **Leave pre-existing master gate failures out of the sync.** `verify-tool-catalog`, `verify-plugin-packages`, and `verify-repository-references` fail on fork master before this merge and stay unchanged here.

## Alternatives considered

- **Squash or rebase the upstream release onto fork master.** Rejected: a squash breaks the upstream merge base and forces a second historical merge on the next release.
- **Hand-edit the two README `.i18n.yaml` records.** Rejected: the merged README bodies already contain both upstream and fork edits, so the pairing hashes must be recomputed from the merged content.

## Consequences

The fork tracks `dsh-v0.3.0-rc.5` with upstream history connected. No patent runtime code is affected by the upstream release; the pwsh acceptance fix and the statusless shell card behavior reach fork users through the shared packages.

## Testing

`pnpm run constraints` passes with all workspace projects aligned. `pnpm run typecheck` passes all 5 gates. `pnpm run build` passes all 11 gates. `pnpm run hygiene` passes all 38 gates. `pnpm run lint` reports zero findings. `pnpm run duplication` reports zero clones. `pnpm run test:snapshot` replays 360 passing and 3 skipped tests; the `pwsh`-platform scenarios skip locally without PowerShell, while `pwsh-omitted-description` passes a lib-mode replay under a temporary `pwsh` probe shim after the fixture fix. The targeted pwsh, bash, terminal-card, and webworker fixture suites pass 1045 of 1053 tests (8 skipped). `pnpm run test:docs` passes 30 of 31 gates; `pnpm run doc-sync` passes 50 of 53 gates. The failures are the three pre-existing master issues named above; `verify-repository-references` fails only on pre-existing untracked `deliverables/` and `review-inputs/` files in the working tree.
