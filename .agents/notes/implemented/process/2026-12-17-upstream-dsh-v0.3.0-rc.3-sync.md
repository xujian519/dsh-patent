# Agent Note: upstream dsh-v0.3.0-rc.3 sync

Status: implemented

English | [中文](2026-12-17-upstream-dsh-v0.3.0-rc.3-sync.zh.md)

## Problem

Upstream published `dsh-v0.3.0-rc.3` on 2026-12-16, 98 commits and 713 changed files after the fork's `dsh-v0.3.0-rc.2` base. The release enables the Computer Use plugin by default, adds the virtual pointer preview and app-cast overlay seam, and fixes chat mode tool selection and Windows/macOS CUA capture behavior.

The fork also has open pull request #1215 for formal abstract-figure font enforcement, which shares `docs/config-catalog.md` with this release. Waiting for that pull request would block the sync on its human print-proof review, while its overlap with the upstream change is limited to a generated file whose conflict already exists between fork master and the upstream tag.

## Decision

- **Merge forward in one content merge from the rc.2 merge base.** The merge base equals the `dsh-v0.3.0-rc.2` tag, so one merge keeps upstream ancestry reachable without a squash or a second-hop merge.
- **Resolve the 15 conflicts by keeping fork-side formatting and descriptions while adopting the rc.3 version.** Seven package manifests keep fork descriptions and multiline `publishConfig` with version `0.3.0-rc.3`; `sdk-preset` keeps both `dsh-working-directory-context` and `dsh-writing-patterns`; `tsconfig.base.json` keeps the fork aliases plus `dsh-cua-animations/client`; `app-cast/src/client/display.ts` combines the upstream `FrameRx` import with the fork `errorMessage` import; `api-catalog.ts` merges both generated entries; `docs/config-catalog.md` and its Chinese pair drop the now-config-bearing `tool-registry-native` row; `pnpm-lock.yaml` keeps both added workspace links.
- **Bump the 52 fork-owned manifests to `0.3.0-rc.3`.** Workspace constraints require every manifest to match the root version; the lockfile is unchanged after the bump.
- **Re-record generated and test baselines instead of hand-editing them.** Translation pairing for `docs/capability-seams.md` and `packages/bundle/web-app/README.md` records the merged sections; ACP handshake snapshots refresh the pinned `agentInfo.version`; the tech-debt ledger records `structure.long-functions` growing from 242 to 243 for the upstream anonymous callback in `packages/computer-use/cua/src/application-access.ts`.
- **Leave pre-existing master gate failures out of the sync.** `verify-export-jsdoc` (pending fixes in #1215), `verify-package-paths` (stale link in a historical persistence note), and `verify-client-catalog` (stale after the rich-editor slot change) fail on fork master before this merge and stay unchanged here.

## Alternatives considered

- **Wait for #1215 to merge before syncing.** Rejected: #1215 awaits a human print-proof checklist and does not touch patent packages changed by rc.3, so waiting adds delay without reducing the 15-file conflict set.
- **Squash or rebase the upstream release onto fork master.** Rejected: a squash breaks the upstream merge base and forces a second historical merge on the next release.

## Consequences

The fork tracks `dsh-v0.3.0-rc.3` with upstream history connected. Open PR #1215 will need one branch update against the new master and a regenerated `docs/config-catalog.md` conflict resolution; no patent runtime code is affected by the upstream release. The ledger's long-function count rises by one to reflect upstream code and is documented under the structural-debt rulings.

## Testing

`pnpm run constraints` passes with all 531 workspace projects aligned. `pnpm run typecheck` passes all 5 gates. `pnpm run build` passes all 11 gates. `pnpm run hygiene` passes all 38 gates. `pnpm run lint` reports zero findings. `pnpm run duplication` reports zero clones. `pnpm run test:docs` passes all 31 gates. `pnpm run test:snapshot` replays all 354 tests (2 skipped) after refreshing the nine ACP handshake snapshots. The full unit run passes 86,412 of 86,660 tests; the 5 failures under parallel load each pass when run alone (`scripts/report-structure.spec.ts`, `scripts/doc-typecheck.spec.ts`, `scripts/verify-suppression-reasons.spec.ts`, and `packages/subprocess/subprocess-local/tests/spawn-runner.spec.ts` with `NoDefaultCurrentDirectoryInExePath` unset), and `pnpm run verify-test-skips --report /tmp/vitest-report.json` reports 243 skipped cases within the darwin budget. `pnpm run doc-sync` passes 51 of 54 gates; the three failures are the pre-existing ones named above. Web snapshots pass `video-preset.snapshot.ts` and both non-browser tests of `chat-preset.snapshot.ts`; its browser test and the pre-existing `legal-preset.e2e.ts` composition golden could not run locally (missing Playwright Chromium and known golden drift).
