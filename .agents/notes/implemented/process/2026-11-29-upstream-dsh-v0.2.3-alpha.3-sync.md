# Agent Note: upstream dsh-v0.2.3-alpha.3 sync

Status: implemented

English | [中文](2026-11-29-upstream-dsh-v0.2.3-alpha.3-sync.zh.md)

## Problem

Upstream published `dsh-v0.2.3-alpha.3` on 2026-11-28, 1150 commits and 6033 changed files after the fork's `dsh-v0.2.3-alpha.2` base. The release is a feature release, not a version bump: it upgrades the Client to React 19, replaces the tool executor packages with `tool-registry-native` and `tool-registry-ptc`, requires a root registry in `ctx.tools`, renames `tool-office` to `tool-document`, adds the IM host, speech, shared-texture, environment, and connector packages, and moves Client packages to `/client` subpath imports.

The fork carries patent, legal, law, document, self-evolve, video, image, Synapse, and brand packages that compose those seams. Every conflict on a shared seam therefore has a working fork consumer behind it, and the tool registry change invalidates the test compositions that mounted `ToolRuntime` alone.

## Decision

- **Merge forward in one content merge and land the pull request as a merge commit.** The merge base is the alpha.2 tag, so the alpha.3 tag stays reachable and the next release merges without ancestry repair.
- **Adopt the upstream package reorganizations and runtime rule.** `tool-executor-native`/`tool-executor-ptc` become `tool-registry-native`/`tool-registry-ptc`, `tool-office` becomes `tool-document`, and every test or fixture composition that queries `ctx.tools` mounts a registry root. Fork presets and snapshot profiles patch the base row instead of inserting a duplicate `agent-preset-registry` entry.
- **Keep fork-owned packages and their behavior.** Patent, legal, law, document, self-evolve, video, desktop bridge, and brand layers stay. Their imports move to `/client`, and their tests use the new registry root and `projectToolSchema`.
- **Rename the fork's optional IM bundle.** Upstream now owns `@deepseek-ai/dsh-im` for the IM host; the fork's static `@xmanrui/dsh-im` patch carrier becomes `@deepseek-ai/dsh-im-xmanrui-bundle` so both can coexist.
- **Move the whole workspace to `0.2.3-alpha.3` and React 19.** The root and all fork manifests follow the release; the six fork Client packages that still pinned React 18 move to 19.3.1.
- **Re-acknowledge the four message-bearing persistence roots.** The merge relinked the fork history against upstream records for `event:agent/inbox/spliced`, `event:developer/message`, `event:session/title-llm-request`, and `event:user/message`; the alpha.1 sync record is updated in place with the current tree and a same-version decision.
- **Re-record generated baselines instead of hand-editing.** ACP handshakes, session snapshots, the client slot catalog, config/tool/persistence catalogs, the tool-package list, translation pairing, preset divergence, duplication, and tech-debt counters are regenerated from their owners.

## Alternatives considered

- **Skip the release and stay on alpha.2.** Rejected: React 19, the tool registry split, and the `/client` import rule are load-bearing for every later release, and the fork's packages would drift further from the seams they consume.
- **Keep both IM packages named `@deepseek-ai/dsh-im`.** Rejected: the workspace resolver rejects duplicate package names, and the generated tsconfig aliases cannot disambiguate a name claimed by two directories.
- **Mount the native registry only in production.** Rejected: `ctx.tools` now fails loud without a selected root, so the hundreds of fork tests that query it must compose a root to exercise the same rule as a deployment.
- **Leave the persistence fork for a later sync.** Rejected: `verify-persistence-changes` rejects two records with the same predecessor, and the merged tree needs one linear acknowledgement of the message sources it actually carries.

## Consequences

The fork tracks the alpha.3 tag. Any new test composition that calls `ctx.tools` must mount a registry root, and any shared client package must import Slot and primitive types from `/client`. The fork's IM patch carrier has a new package name; its preset/docs references follow. Generated catalogs now include the fork's tool packages and their Chinese translations.

## Testing

`pnpm run typecheck` passes all five gates. `pnpm run build` passes all ten gates. `pnpm run test` passes 3888 files and 78,743 tests with 205 skipped. `pnpm run test:snapshot` replays 4 files and 338 tests after refreshing the ACP handshakes and session expectations. `pnpm run doc-sync` passes all 53 gates, including persistence history, translation pairing, and the generated catalogs. `pnpm run hygiene` passes all 31 gates, `pnpm run lint` reports zero findings, and `pnpm run duplication` reports zero clone pairs.
