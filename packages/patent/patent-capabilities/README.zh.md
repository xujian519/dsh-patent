---
description: "专利消费者共享的中立能力契约、法务资产证明记录、证明等级与呈现键。"
kind: "package-reference"
---

# @deepseek-ai/dsh-patent-capabilities

[English](README.md) | 中文

## 概述

本包拥有专利消费者共享的中立服务键、结构契约、法务资产来源与维护记录、证明等级与呈现键，使成文环节可以通过注入契约获得托管宿主与附图提供方而无需导入工具插件，也能校验随包法务来源与复核记录，并为法务来源、交付审批和页数报告提供统一的确定性证明呈现。本包不注册服务、工具、提示词段落或模型可见文本。

## 目录

- [包接口](#package-surface)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)

<a id="package-surface"></a>
## 包接口

`PATENT_FILING_MANAGED_SERVICE` 与 `PATENT_FIGURE_CAPABILITIES_SERVICE` 是两个 Cordis 服务键。`PatentFilingManagedHost` 及其 `ManagedFilingInputCheckResult`、请求、校验与 scope 类型定义提供方必须返回的结构。`FigureCapabilityProviders` 从 `patent-core` 重导出，附图校验词汇仍归该包所有。`DeliveryProfile` 统一保存共享的 `review` 与 `formal` 取值。

`readFilingDraftArguments()` 提取共享的 `caseId`、`draft_resource_id` 与 `draft_revision_id` 参数，并保留每个草稿标识是否由调用方提供。`parseFilingReviewRequest()` 把这些标识转换为申请文件审核操作的准入记录。申请文件插件与工作流工具各自传入草稿域类型，因此共用同一套参数规则而无需相互导入；草稿保存准入也使用同一个读取函数区分新建资源与显式基版本。

提供方、案件存储、附图校验与回执检查仍归各自的插件所有。消费者可以在测试中注入独立提供方，也可以在生产组合中接入 tools 提供方。

`TrustMode` 是闭合的部署模式（`minimal` 或 `strong`），`ProofLevel` 是闭合的记录强度（`internal-recorded`、`release-reviewed` 或 `externally-verifiable`）。`ProofMetadata` 把这两个字段成组提供给报告与回执；这些类型只描述证明强度，不实现签名、可信时间或密钥管理。

`projectProofPresentation()` 是无 IO、纯确定的呈现投影。输入 `trustMode`、`proofLevel`、`ProofScenario`（`legal-authority`、`delivery-approval` 或 `page-count`），以及可选的 `allowedLevels`（调用方证据实际支持的等级集合），它返回是否允许（`allowed`）、模式、等级与场景的稳定语义键，以及必须随声明一起展示的限制键 `limitationKeys`。它不返回本地化文案：各 CLI 或 UI 通过自己的 locale 字典渲染这些键。`allowedLevels` 只能收窄证据范围，不能突破当前 `TrustMode` 与场景允许的上限：

| 场景 | `minimal` | `strong` |
|---|---|---|
| `legal-authority` | `internal-recorded`、`release-reviewed` | 全部三级 |
| `delivery-approval` | `internal-recorded` | 全部三级 |
| `page-count` | `internal-recorded`、`release-reviewed` | 全部三级 |

`internal-recorded` 必须携带 `patent.proof.limitation.internal-record-only`、`patent.proof.limitation.no-tamper-resistance`、`patent.proof.limitation.no-offline-verification` 与 `patent.proof.limitation.scope-bound-to-content`；`release-reviewed` 必须携带 no-tamper-resistance、no-offline-verification 与 scope-bound-to-content 三个键；`externally-verifiable` 必须携带 `patent.proof.limitation.scope-bound-to-content`。被拒绝的投影保留所声明等级的限制键并附加来自 `PROOF_PRESENTATION_KEYS.rejection` 的稳定 `rejectionKey`；消费者不得把被拒绝的声明渲染为允许的证明等级。

`loadLegalAssetRecords()` 读取包自有的 `assets/source-records.json`，校验精确字段、包内来源文件、SHA-256 摘要、有效区间、具名复核以及复核记录与来源摘要和版本的绑定。`loadLegalAssetMaintenance()` 读取 `assets/maintenance.json`，检查版本化输入、生成输出、发布窗口、官方检查、回执摘要、有效期、维护所有者和复核期限。记录缺失或无效时保留明确问题，使消费者按失败关闭处理。

`resolveLegalAssetProof()` 与 `createLegalAssetProofResolver()` 只评估一次调用实际使用的事实。只有每项事实都受当前具名复核和当前维护状态覆盖，传入的 `PackageOrigins` 记录与包版本、安装摘要、发布证据引用、签名包完整性、渠道及 generation 一致，并且宿主仍认为该包可用时，结果才能达到 `release-reviewed`。解析器每次调用都重新读取宿主资格。宿主证据缺失或任一条件不满足都会产生带稳定原因的 `internal-recorded`，并让 `formalUseAllowed` 保持 false；本模块不实现发布证据验证器。

<a id="model-experience"></a>
## 模型体验

无；本包不注册工具、提示词段落或模型可见文本。

#### KV Cache 影响

独立；不会改变请求内容或可复用前缀。

<a id="known-limitations-and-deferred-work"></a>
## 已知限制与后续工作

- **没有默认法务数据所有者** — 本包校验法务资产插件提供的清单，不随包携带法律事实、复核人或默认宿主提供方。
- **服务领域相关** — 提供方必须在消费者所预期的同一 Cordis 服务领域中发布。
- **只有证明元数据** — 本包校验随包摘要、维护窗口与宿主资格，不负责验证签名发布证据、建立可信时间、管理密钥、抵抗本机篡改或提供本地化文案。

### 开发备注

无。
