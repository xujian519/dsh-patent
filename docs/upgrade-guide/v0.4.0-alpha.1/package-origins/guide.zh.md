---
kind: upgrade-guide
description: "宿主持有的包来源记录与 ctx.packageOrigins 只读复核资格服务。"
---

# 宿主包来源与复核资格

[English](guide.md) | 中文

## 变更

`runProfile()` 现在会在 runtime resolution 之后、profile 行加载之前挂载来自 `@deepseek-ai/dsh-app-boot` 的 `ctx.packageOrigins`。这个只读服务记录每个已安装包的版本、安装根、来源类型（`official-release`、`local-build` 或 `third-party`）、发行渠道、信任类、安装摘要，以及单调递增的 generation。它把索引持久化到 `<profile>/package-origins.json`，在 `PluginPackages.replace()` 发布后继代或配置重载改变已记录事实时重建索引，并发出 `package-origins/changed`。`PluginPackages.replace()` 现在会发出 `plugin-packages/replaced`。本变更不填充可选发布证据字段，持久化来源状态中形似证据的值会在加载时丢弃。

发行策略来自 `RunProfileOptions.distributionPolicy`，或来自冻结启动环境变量 `DSH_DISTRIBUTION_CHANNEL` 与 `DSH_TRUSTED_RELEASE_CHANNELS`。Desktop 默认把打包时的 `dshDesktopUpdateChannel` 作为渠道传入并信任该打包渠道。没有策略时，宿主以空的受信渠道列表 fail closed：`reviewEligibility()` 拒绝每个包，`reviewPolicyReady` 为 false。源码检出以及本地链接或文件属于 `local-build`；注册表、git 与 URL profile 包属于 `third-party`；二者都会使进程 taint，只要它们仍在 resolution 中就不能授予 `release-reviewed`。包清单不能自行声明渠道、信任类或发布证据。发布证据验证仍属独立变更：策略检查通过后，`reviewEligibility()` 以 `no-release-evidence` 拒绝受信发行包，`evidenceCoveredPackages` 为空，`missingReleaseEvidencePackages` 列出当前每个包。

## 迁移

1. 为 CLI 与 Web 部署设置 `DSH_DISTRIBUTION_CHANNEL` 和 `DSH_TRUSTED_RELEASE_CHANNELS`（逗号分隔），或由应用持有的启动器传入 `distributionPolicy`。Desktop 默认将打包渠道同时用于二者；运维显式提供发行渠道后会覆盖打包标记，因此如需信任该渠道，必须显式设置 `DSH_TRUSTED_RELEASE_CHANNELS`。
2. `release-reviewed` 的消费方必须在授予资格时调用 `ctx.packageOrigins.reviewEligibility(packageId)`，并把 `record.generation` 与 `snapshot().generation` 比较（或调用 `isCurrent()`）；不要在 `package-origins/changed` 之间缓存资格。仅有 `trusted-release` 来源不会授予任何资格：在独立的宿主专属验证器提供已认证证据事实前，每个包都以 `no-release-evidence` 拒绝。快照提供 `reviewPolicyReady`、`evidenceCoveredPackages` 与 `missingReleaseEvidencePackages`，不能替代逐包检查。
3. 不需要持久化数据迁移。不兼容的 `<profile>/package-origins.json` 会被忽略并在下次启动时重新生成；已有状态文件中的形似证据字段会被丢弃，已安装包保持不变。
4. 使用 `pnpm run typecheck`、`pnpm run verify-export-jsdoc`、`pnpm run doc-sync` 和 `pnpm run build:check` 验证。
