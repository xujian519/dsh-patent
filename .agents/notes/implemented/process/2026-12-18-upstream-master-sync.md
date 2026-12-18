# Agent Note: upstream master sync (2026-12-18)

Status: implemented

English | [中文](2026-12-18-upstream-master-sync.zh.md)

## Problem

The fork's `master` carried the `dsh-v0.3.0-rc.4` sync and patent work while `upstream/master` advanced by 258 commits: the rc.4 release sync, removal of the workflow and Ralph tools (#10511), the Host/Client compiler split (#10674), allowed-hosts and remote workspaces work, the plugin-manager redesign, and shortened module comments. Merging `upstream/master` required combining those changes with fork-owned packages, presets, and desktop shell work.

## Decision

- **Accept the upstream removal of workflow and Ralph packages.** `dsh-workflow`, `workflow-ptc`, `tool-workflow`, `tool-ralph`, `ui-workflow-run`, and `ralph-bundle` stay deleted; their references leave fork presets, compositions, manifests, scripts, and generated catalogs. The patent `patent_workflow_run` pipeline is a separate patent capability and stays.
- **Flatten the fork presets' `delegation` group and add `progress-updates`.** The patent, legal, document, and patent-flow presets use standalone `tool-subagent-control`, `tool-subagent`, and `tool-subagent-fork` rows, matching the upstream preset structure; the divergence and mode baselines are re-recorded.
- **Keep the `self-evolve-basic` optional L3 workflow smoke seam.** A local minimal `workflowEngine` declaration replaces the deleted workflow package, with a Cordis catalog exemption; the smoke run still yields null when no engine is mounted.
- **Merge the Desktop shell changes.** Fork menu/tray localization, bridge tray initialization, and pure tray helpers stay, while upstream Linux AppImage, tray, caption, and close behavior is adopted.
- **Merge `EmptyHero` state and slots.** Per-session headline rotation and the cold-start mark-only state stay alongside upstream's standalone headline slot.
- **Treat generated artifacts as generated.** Catalogs, baselines, translation-pairing records, and snapshots are regenerated or re-recorded instead of hand-merged; shortened upstream module comments are kept where both sides edited comments.

## Alternatives considered

- **Preserve the fork's generic workflow plugins to avoid editing presets.** Rejected: keeping upstream-deleted packages would contradict their retired session events, compiler split, and refreshed fixtures.
- **Keep the fork's `delegation` group.** Rejected: upstream split delegation into direct rows, and the preset divergence and mode-baseline gates require one structure across presets.

## Consequences

Fork `master` incorporates `upstream/master` (the release rc.4 sync from PR #10732) with upstream history connected. Generic workflow and Ralph tools are absent from every shipped composition; patent and document presets keep `patent_workflow_run` and gain the progress-updates reminder. `verify-export-jsdoc` and `verify-package-paths` still fail on pre-existing fork findings unrelated to the merge.

## Testing

`pnpm run typecheck` passes 5 gates; `pnpm run build` passes 11 gates; `pnpm run hygiene` passes 38 gates; `pnpm run lint` and `pnpm run duplication` report no findings; `pnpm run test:docs` passes 31 gates; `pnpm run constraints` passes. Session snapshot replay passes 355 tests with 2 skipped after refresh; the 13 affected Web snapshot test files pass in refresh mode (55 passed, 2 skipped). Targeted Desktop, preset, plugin-manager, self-evolve, and script suites pass. `pnpm run doc-sync` passes 51 gates and fails 2; the two failures are the same pre-existing `verify-export-jsdoc` and `verify-package-paths` findings that exist on fork `master` before the merge.
