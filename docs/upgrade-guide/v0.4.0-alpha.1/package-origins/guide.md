---
kind: upgrade-guide
description: "Host-owned package origins and read-only review eligibility via ctx.packageOrigins."
---

# Host package origins and review eligibility

English | [中文](guide.zh.md)

## Change

`runProfile()` now mounts `ctx.packageOrigins` from `@deepseek-ai/dsh-app-boot` after the runtime resolution and before profile rows. The read-only service records each installed package's version, install root, origin type (`official-release`, `local-build`, or `third-party`), distribution channel, trust class, install digest, and a monotonic generation. It persists the index to `<profile>/package-origins.json`, replaces it when `PluginPackages.replace()` publishes a successor or a config reload changes recorded facts, and emits `package-origins/changed`. `PluginPackages.replace()` now emits `plugin-packages/replaced`. Optional release-evidence fields remain absent in this change, and evidence-shaped values in persisted origin state are discarded when loaded.

Distribution policy is read from `RunProfileOptions.distributionPolicy`, or from the frozen launch environment variables `DSH_DISTRIBUTION_CHANNEL` and `DSH_TRUSTED_RELEASE_CHANNELS`. Desktop passes its packaged `dshDesktopUpdateChannel` as the default channel and trusts that packaged channel. Without a policy, the host fails closed with an empty trusted-channel list: `reviewEligibility()` refuses every package and `reviewPolicyReady` is false. Source checkouts and local links or files are `local-build`; registry, git, and URL profile packages are `third-party`; both taint the process so `release-reviewed` proof cannot be granted while they remain in the resolution. Package manifests cannot declare their own channel, trust class, or release evidence. Release-evidence verification remains separate: after the policy checks, `reviewEligibility()` refuses trusted-release packages with `no-release-evidence`, `evidenceCoveredPackages` is empty, and `missingReleaseEvidencePackages` lists every current package.

## Migration

1. Set `DSH_DISTRIBUTION_CHANNEL` and `DSH_TRUSTED_RELEASE_CHANNELS` (comma-separated) for CLI and Web deployments, or pass `distributionPolicy` from an application-owned launcher. Desktop uses its packaged channel as both values by default; an operator-supplied distribution channel overrides the packaged marker, so set `DSH_TRUSTED_RELEASE_CHANNELS` explicitly when that channel should be trusted.
2. Consumers of `release-reviewed` must call `ctx.packageOrigins.reviewEligibility(packageId)` at the point of grant and compare `record.generation` with `snapshot().generation` (or call `isCurrent()`); do not cache eligibility across `package-origins/changed`. A `trusted-release` origin alone grants nothing: every package is refused with `no-release-evidence` until a separate host-only verifier supplies authenticated evidence facts. The snapshot exposes `reviewPolicyReady`, `evidenceCoveredPackages`, and `missingReleaseEvidencePackages`; it never replaces per-package checks.
3. No persisted data migration is needed. An incompatible `<profile>/package-origins.json` is ignored and regenerated on the next boot; evidence-shaped fields in an existing state file are discarded, and installed packages stay unchanged.
4. Verify with `pnpm run typecheck`, `pnpm run verify-export-jsdoc`, `pnpm run doc-sync`, and `pnpm run build:check`.
