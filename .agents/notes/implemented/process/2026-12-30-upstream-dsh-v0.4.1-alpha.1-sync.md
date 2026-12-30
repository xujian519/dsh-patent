# Agent Note: upstream dsh-v0.4.1-alpha.1 sync

Status: implemented

English | [中文](2026-12-30-upstream-dsh-v0.4.1-alpha.1-sync.zh.md)

## Problem

Upstream published `dsh-v0.4.1-alpha.1` on the fork's `dsh-v0.4.0-rc.2` merge base (329 upstream commits, 3,996 files, 15 deleted files, and three new packages). The release migrates Cordis to `ctx.use()` and fiber liveness accessors, replaces the five session modes with Agent Mode and an optional Chat/Legacy switch, requires explicit `FsWriteOptions` for file writes, returns browser workspace file bytes as `Blob`, splits auto-review into separate modules, adds local shell, Computer Use, and account-notification packages, removes the `cordis` preset, and retires the sidebar's standalone text preview. The fork has to merge forward while keeping its patent presets and capabilities and aligning fork-owned manifests to the release family.

## Decision

- **Merge forward once from rc.2.** `dsh-v0.4.0-rc.2` is an ancestor of fork master, so `sync/upstream-v0.4.1-alpha.1` merges `dsh-v0.4.1-alpha.1` in one merge commit without rebasing, squashing, or pushing tags. The PR to fork master must use a merge commit.
- **Resolve the 158 conflicts by keeping upstream behavior and fork-owned capabilities.** Accepted upstream removals are the `cordis` preset and its two generated patch entries, the standalone sidebar text body, the split auto-review implementation, and its Cordis API migration; fork formatting and platform capabilities stay intact, including the `patent`, `document`, `legal`, and `patent-flow` presets, rich Markdown editing and video previews, patent packages, desktop bridge and tray behavior, and history/deleted-file layouts. The web-app and sdk-preset bundles keep the four fork presets alongside upstream's `ptc`, `chat`, `standard`, and `minimal` presets and ship eight preset definitions total.
- **Align manifests, baselines, and derived artifacts.** All 63 fork-owned manifests move to `0.4.1-alpha.1`; release verification reports 515 members with zero unordered peer declarations. The Cordis catalog, tool and config catalogs, client slot catalog, SDK preset patches, module graph, translation pairing records, and pruned nested-ternary and typed-error baselines are regenerated. The new `fiber-state` baseline receives a recorded budget of 34 allowances; the preset-divergence baseline accepts upstream's `tool-cua` row (35 rows, 8 row sets), and the four fork delivery presets record why they omit `tool-cua`. The full-suite measurements record 261 skipped darwin cases and 307 skipped linux cases, so the skip-budget ceilings change from 257 to 261 on darwin and from 303 to 307 on linux. The vendor-rescope pass allowlists the new upstream Cordis alias tables and files that intentionally mention both package spellings, and its analyzer postcondition checks the preserved dual-name set.
- **Flush seeded Sessions explicitly before snapshot execution.** The `session-list-tools` fixture now calls `ctx.sessionPersistence.flush()` after creating its header-only seed Sessions, so their headers are materialized before the profile reads them instead of racing a background flush under concurrent snapshot load.
- **Refresh pinned snapshots and keep fork documentation accurate.** ACP snapshots update `agentInfo.version` to `0.4.1-alpha.1` in nine files; the creator bundle snapshot adopts the `ptc` preset and system-prompt changes while preserving the fork's provider/model descriptor fields. Fork docs keep `workflows-disabled/` links, the real fork benchmark and snapshot lanes, rich-editor/video semantics, and the fork preset lists.

## Alternatives considered

- **Squash or rebase onto `dsh-v0.4.1-alpha.1`.** Rejected: it breaks upstream ancestry and doubles conflicts in the next sync.
- **Take upstream files wholesale wherever they overlap fork work.** Rejected: it drops the fork's patent presets, rich editing and video experience, desktop bridges, and documented fork-only lanes.
- **Hand-edit generated catalogs and translation records.** Rejected: generators own those files, and stale baselines or pairing hashes fail repository gates.

## Consequences

The fork is connected to upstream through `dsh-v0.4.1-alpha.1` while retaining its patent and desktop capabilities. The upstream deletion audit found no references to deleted files from fork-only configurations. The fork's four delivery presets deliberately omit Computer Use and record that absence in `scripts/preset-mode-baseline.json`; adding it later requires a reviewed baseline update. Upstream breaking changes are documented under `docs/upgrade-guide/v0.4.1-alpha.1/`. The `patent-flow` preset remains in the repository; the local profile-patch hiding of `preset-patent-flow` is outside this sync and can still be revisited in a separate change.

## Testing

`pnpm run constraints` passes, and `pnpm exec tsx scripts/release/verify.ts --family dsh` reports 515 members at `0.4.1-alpha.1`. `pnpm run typecheck` passes 5 gates, `pnpm run lint` reports zero findings, `pnpm run build` passes 12 gates, `pnpm run hygiene` passes 42 gates, `pnpm run test:docs` passes 33 gates, and `pnpm run duplication` reports zero clones. ACP snapshot replay passes 16 tests after a full build, `pnpm run doc-sync` passes 55 gates, and `pnpm run test:snapshot` passes 345 tests with 3 skipped. Focused regression tests cover the merged document-preview, video-studio, preset, theme, and patent areas; the full unit suite and local environment caveats are recorded in the PR validation notes.
