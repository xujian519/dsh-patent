# 专利附图总方案 — 实施任务清单与验收检查清单

- 日期：2026-12-05
- 版本：5.32（2026-12-17 R1-5 与 R1-6 完成：案级三项检查在验收写盘、成文门禁与最终交付核验落地并持久化权项绑定；升级指南、文档、tool-catalog 与快照同步；R-1 关闭）
- 上位方案：[2026-12-05-patent-figure-program-plan.md](2026-12-05-patent-figure-program-plan.md)（下称「总方案」）
- 配套文档：专利附图架构级重新设计（`.design/patent-figure-architecture-redesign.md`，仓外设计稿）、[专利附图标注优化方案](2026-12-05-patent-figure-annotation-optimization.md)
- 用途：把总方案 §6 的阶段、§7 的专项落点和 §8 的验收矩阵，拆成可派工、可独立验证、可回滚的任务；每项任务给出改动面、依赖和可观测的完成定义，每项验收给出命令或断言。

## 1. 执行基线

### 1.1 包与入口

| 包 | 职责 | 本方案涉及的主要入口 |
| --- | --- | --- |
| `packages/patent/patent-tools` | 附图生成、渲染、复核、标注 | `src/figure/`、`src/tool/generate-patent-figure.ts`、`src/tool/generate-structure-figure.ts`、`src/tool/verify-patent-figure.ts`、`src/wiring.ts`、`src/config.ts` |
| `packages/patent/patent-core` | 跨包数据契约、纯领域类型 | 新增 `src/figure/`；现有 `src/draft/assemble-disclosure.ts`、`src/claim-draft/index.ts` |
| `packages/patent/patent-workflow` | 制品存储、工作流合同、审批与接线 | `src/artifacts/store.ts`、`src/worker-contract.ts`、`src/workflow/manifests.ts` |
| `packages/patent/patent-filing` | 成文、成文门禁、最终核验 | `src/filing/engine.ts`、`src/filing/svg-caption.ts`、`src/tool/build-patent-filing.ts`、`src/tool/verify-patent-filing.ts` |

### 1.2 已核对的事实锚点

| 事实 | 证据 | 对任务的含义 |
| --- | --- | --- |
| `gateRenderedSvg` 当前返回 `Promise<void>`，只抛错、不产出哈希 | `packages/patent/patent-tools/src/figure/render-check-gate.ts:46` | T2-1 改返回报告与 `checkedSvgSha256`，两个生成工具同步 |
| `matchRegions` 是模块私有函数；材料区域谓词已抽到 `figure/material-region.ts` | `packages/patent/patent-tools/src/figure/section-source.ts:482` | M0-5 导出 `matchRegions` 并把锚点选择收进 Solver；严格谓词与引线起点的边界语义已由 T2-2 共用 |
| 标号表只保证进程内串行，跨进程并发未保证 | `packages/patent/patent-tools/src/figure/numeral-store.ts:9` | M0-3 增加跨进程原子分配与真实双进程测试 |
| 制品 ref 固定为 12 位摘要，正文固定 `.md` | `packages/patent/patent-workflow/src/artifacts/store.ts:48,189,220` | P0-5 增加 JSON 媒体类型与 64 位完整摘要 ref |
| `patent-filing` 已依赖 `patent-core`，未依赖 `patent-tools` | `packages/patent/patent-filing/package.json` | 成文重检必须走能力接口，不得直接 import 渲染器 |
| `PatentType` 当前只有 `invention` 与 `utility_model` | `packages/patent/patent-core/src/claim-draft/index.ts:16` | 外观设计不在本期；M2 只做申请类型规则裁剪 |
| 工具 schema 进入会话快照 | `snapshots/session/patent-oa-response/tool-schemas.expected.json` | 改工具参数、描述或输出 schema 时，必须刷新并复核该快照 |
| 附图基线语料没有现成清单，总方案要求 M0 前录制 | 总方案 §8 | P0-1 是 M0 与 M1 的硬前置 |

### 1.3 契约归属（已裁决：选项 A）

总方案 §4.4 的 `DrawingArtifact` 内联 `pdir: PdirSemantic`，原 §4.5 又将 PDIR 纯类型放在 `patent-tools`、artifact 与验收 schema 放在 `patent-core`。`patent-core` 当前不依赖 `patent-tools`，按原字面实施会让 core 的类型反向引用 tools。2026-12-05 裁决选 A：PDIR-S/G 与共享纯类型移到 `patent-core/src/figure/pdir.ts`；`patent-tools/src/figure/pdir.ts` 重导出这些类型，并持有 `compile()`、`projectLegacy()`、逐图型 payload schema 与投影。`DrawingStyle`、渲染器实现与坐标解析留在 `patent-tools`；artifact 需要的 `RendererAdapterId` 等纯联合类型随 artifact 放 `patent-core`。

| 选项 | 做法 | 结论 |
| --- | --- | --- |
| A | 把 PDIR-S/G、`Component`、`Relation`、`Annotation`、`DrawingView` 等纯类型移到 `patent-core/src/figure/pdir.ts`；`patent-tools` 重导出并实现编译与投影 | 采纳（2026-12-05） |
| B | `DrawingArtifact` 不内联 PDIR，改为 `pdirContent: SourceContentRef` 加 `pdirDigest` | 未采纳：会改 §4.4 的摘要范围与 artifact 快照语义 |
| C | artifact 类型留在 tools，core 只保存 JSON Schema 文本 | 未采纳：失去跨包共享的 TypeScript 类型 |

落地检查：`rg "@deepseek-ai/dsh-patent-tools" packages/patent/patent-core/src packages/patent/patent-core/package.json` 必须无命中；`patent-core` 的 PDIR 类型不引用渲染器实现。P0-0 的文档同步已完成，P0-2 按 A 实施。

### 1.4 阶段依赖与开工条件

| 阶段 | 前置 | 当前可否开工 |
| --- | --- | --- |
| T1a 状态语义 | 无 | 可以 |
| T1b 证据传输与审批 | T1a、P0-3 摘要工具、P0-4 能力接口、P0-5 制品存储 | 完成 P0 后可开工 |
| T2 端点与严格复核 | 无 | 可以 |
| T3 净距与关联 | T2 | T2 完成后 |
| M0 身份、标号事务与体例 | T1a、P0-0、P0-1、P0-2 | 完成 P0 后可开工 |
| M1 PDIR 影子 | M0、M1-0 覆盖矩阵 | 覆盖矩阵冻结后 |
| M2 语义与规划 | M1、语义审批通道 | M1 完成后 |
| M3 布局求解 | M1 | 可与 M2 并行 |
| M4 审计与证据 | T1b、T2、T3、M2、M3、工作流证据供给 | 进入条件全部满足后 |
| M5 标注桥 | M0、M1、M2、M3；正式交付另需 M4 | 研发可提前，交付必须等 M4 |

### 1.5 统一验收口径

- 阶段验收以总方案 §6.2、§6.3 与 §8 为权威；标注专项以标注方案 §9 为权威。两者冲突时，先改方案再改测试。
- M0/M1 的等价性只认 baseline corpus。未登记进 corpus 的入口不得宣称等价；不得用「spec 数量」或「全量测试通过」替代。
- 每个检查项必须有四态结果：`passed`、`failed`、`not_assessed`、`not_applicable`。`findings.length === 0` 不是通过依据。
- 证据强制按输入通路：旧 JSON 通路为 `advisory`，PDIR 通路为 `blocking`。M4 删除旧通路后只剩 `enforce`。
- 每个 PR 只做一个可独立回滚的切片；跨阶段共享代码（状态、证据、digest）先落，几何临时路径标 `@legacy` 并在 M3 删除。

### 1.6 命令基线

```sh
pnpm exec vitest run <spec 路径...>          # 聚焦用例
pnpm exec vitest run packages/patent/patent-tools/tests   # 单包全量
pnpm run typecheck
pnpm run lint
pnpm run build:artifacts && pnpm run build:check          # 类型与产物合同，阶段出口必跑
pnpm run test:snapshot -t patent-oa-response              # 工具 schema 变化时
pnpm run test:docs && pnpm run doc-sync                    # 文档变化时
git diff --check
```

证据要求：PR 描述附命令与关键输出；涉及哈希、artifactRef、receiptRef 的任务附一段可重算的示例值；涉及拒绝路径的任务附失败信息原文。

## 2. 任务清单

### 2.0 P0 前置任务

| ID | 任务 | 主要改动面 | 依赖 | 完成定义（可观测） |
| --- | --- | --- | --- | --- |
| P0-0 | 裁决 PDIR 与 artifact 的跨包类型归属 | 总方案 §4.4／§4.5、设计文档 §5、ADR-004 | 无 | 已完成（2026-12-05）：选 A；总方案、设计文档与 ADR-004 已同步；`pnpm run typecheck` 通过；core 仍不依赖 tools |
| P0-1 | 建立 baseline corpus 与回放入口 | 新增 `packages/patent/patent-tools/tests/fixtures/figure-baseline/`、清单 JSON、`figure-baseline.spec.ts` | 无 | 已完成（2026-12-05）：21 个用例覆盖四类入口各四级输入；`figure-baseline.spec.ts` 回放 25 项通过；录制含 FreeCAD 1.1.3 结构/剖切 fixture、Graphviz 16.1.0 WASM/CLI、Inkscape 1.4.4 文字转路径；同一用例连续运行两次逐字节比较；`pnpm run typecheck`、`pnpm run lint` 通过 |
| P0-2 | 冻结 PDIR 与体例纯类型 | `packages/patent/patent-core/src/figure/pdir.ts`、`packages/patent/patent-tools/src/figure/pdir.ts`、`packages/patent/patent-tools/src/figure/drawing-style.ts` | P0-0 | 已完成（2026-12-05）：PDIR-S/G、证据、几何与 branded id 在 core；tools 重导出并冻结 `FigureTypePlugin`／compile／projectLegacy／payload schema 槽位；`DrawingStyle`／`ResolvedStyle` 在 tools；`FigureTypePayloadFor` 对未注册图型解析为 `never` 并注明 fail loud；三文件均为 `import type` 与类型声明，无运行时行为；typecheck、lint、verify-export-jsdoc 通过。M1-1 细化槽位：`FigureTypeCompileResult` 增加提升后的 `components`／`relations`，`projectLegacy` 增加 `PdirDocument` 参数，均无既有消费方 |
| P0-3 | 增加 canonical JSON 与摘要工具 | `packages/patent/patent-core/src/figure/digest.ts` | P0-0 | 已完成（2026-12-05）：`canonicalJson` 固定键排序、数组顺序与数值格式，对象省略 `undefined`，拒绝非有限值、`bigint`、函数与环；`recordDigest`／`receiptRef`／`artifactRef` 只从顶层排除自身字段；`figureAcceptanceRef` 对完整验收文件取内容摘要；`figure-digest.spec.ts` 12 项通过 |
| P0-4 | 定义能力 seam 的纯接口 | `packages/patent/patent-core/src/figure/verification.ts` | P0-0 | 已完成（2026-12-05）：定义 `FigureVerification`、`AcceptanceArtifactReader`、`ApprovalReceiptVerifier` 的输入输出、`FigureCapabilityErrorCode` 与 `FigureCapabilityProviders`；模块 JSDoc 含类型级组合示例；`figure-contracts.spec.ts` 用模拟提供方通过类型检查；core 未新增 `patent-tools` 依赖 |
| P0-5 | 扩展制品存储的 JSON 类型与完整摘要 ref | `patent-workflow/src/artifacts/store.ts`、`artifacts-store.spec.ts` | 无 | 已完成（2026-12-05）：新增 `drawing_artifact`／`figure_acceptance` 两个 `.json` 制品名与 64 位 ref；旧 8 个名字继续使用 12 位 ref；短 ref 与旧名字的长 ref 在解析时拒绝；新写入正文 `chmod 0o444`；`artifacts-store.spec.ts` 18 项通过 |
| P0-6 | 冻结 M3 数值容差与体例初始参数 | `figure-baseline/manifest.json`、`docs/subsystems/patent-figures.md` | P0-1 | 已完成（2026-12-06）：`tests/fixtures/figure-baseline/manifest.json` 新增 `tolerances` 段，登记等价容差（直绘 1e-9 毫米、Graphviz 0.01 点、结构锚点 0.5 毫米、剖切来源 0 毫米）、端子尺寸（圆点 1.0、箭头长 3.0 宽 1.0、薄壁 3.0 毫米）与净距起点（引线标号容差 0.2 毫米、12 项按图型净距下限）。`BaselineManifest` 增加 `BaselineTolerances` 类型；新增 `figure-tolerances.spec.ts` 6 项把登记值与 `DEFAULT_TERMINAL_METRICS`、`MECHANICAL_TERMINAL_RULE`、`DEFAULT_LABEL_GAP_TOLERANCE_MM`、`RENDER_CLEARANCE_MM`、`STRUCTURE_ANCHOR_TOLERANCE_MM` 逐项核对；等价用例改为读取登记值，改容差必须同时改清单并评审。子系统文档双语新增「数值容差（P0-6）」小节。 |

### 2.1 T1a 状态语义

| ID | 任务 | 主要改动面 | 依赖 | 完成定义（可观测） |
| --- | --- | --- | --- | --- |
| T1a-1 | 增加四态、三档与聚合函数 | `patent-core/src/figure/status.ts`（或 tools 的 `figure/status.ts`）、`figure-comparison.ts`、`figure-set-consistency.ts` | P0-0 | 已完成（2026-12-05）：`aggregateFigureStatus` 覆盖 blocking→failed、manual→not_assessed、advisory 不改状态、全不适用→not_applicable；比对与跨图报告均输出 `status` |
| T1a-2 | `compare_patent_figure_analysis` 空期望加空识别 | `src/figure/figure-comparison.ts`、`src/tool/compare-patent-figure-analysis.ts` | T1a-1 | 已完成：两侧都空时 `status: 'not_assessed'`，`consistent: false`，工具文本明确「不等于通过」 |
| T1a-3 | 保留空集合的输入拒绝 | `src/tool/check-claim-figure-coverage.ts`、`src/tool/check-patent-figure-consistency.ts` | 无 | 已完成：空 `bindings` 与空 `figures` 的 `invalid_tool_input` 用例保留并通过；纯函数对空输入返回 `not_assessed`/`not_applicable` |
| T1a-4 | 明确缺陷与未量测并存 | `src/figure/figure-comparison.ts`、`src/figure/figure-set-consistency.ts` | T1a-1 | 已完成：比对与跨图各有用例，明确缺陷优先聚合成 `failed` |
| T1a-5 | 下游改读状态，保留旧布尔 | `src/atoms/figure-consistency.ts`、`src/atoms/legal-gaps.ts`、`src/tool/figure-delivery.ts` | T1a-1 | 已完成工作流部分：原子写 `figure_consistency_status`，`legal-gaps` 用 `statusKey` 优先读四态并映射；`figure_consistency_passed`／`consistent` 保留且有映射测试。交付渲染门禁的 `status` 依赖 T2-1 让 `gateRenderedSvg` 返回报告，本切片不改该返回值 |
| T1a-6 | 快照、文档与升级指南 | `snapshots/session/patent-oa-response/`、`docs/upgrade-guide/`、相关 README | T1a-2 至 T1a-5 | 已完成：工具描述快照刷新；`docs/subsystems/patent-figures.*` 与工具 README 写明四态；新增 upgrade guide `figure-status-semantics`（中英成对） |

### 2.2 T1b 证据传输与审批

| ID | 任务 | 主要改动面 | 依赖 | 完成定义（可观测） |
| --- | --- | --- | --- | --- |
| T1b-1 | 验收文件 schema 与写出 | `patent-core/src/figure/acceptance.ts`、`src/tool/verify-patent-figure.ts` | P0-3、P0-4 | 已完成（2026-12-05）：`verify_patent_figure` 新增 `acceptance_out`／`artifact_ref`／`case_id`，三项必须同时给出；从 `<caseDir>/artifacts/` 读取 artifact、重算 `artifactRef` 与 SVG 哈希后写出 `figure-acceptance.json`；`recordDigest` 可重算；未知版本 fail loud；`annotationCheck` 等四项保持 `not_assessed`；`figure-acceptance.spec.ts` 9 项与工具 4 项通过 |
| T1b-2 | LegacyDrawingArtifact v1 | `patent-core/src/figure/artifact.ts`、`src/figure/artifact.ts` | P0-3 | 已完成（2026-12-05）：core 持有 v1/v2 类型、版本分派、`artifactDigest` 重算与 JSON 校验；tools 构造 artifact 并按 canonical JSON 序列化；`artifactRef` 为完整 64 位摘要；不含 `pdir`；`legacySemanticDigest` 覆盖输入摘要与按 componentId 排序的标号；`inputContent` 由读取器重读并核对哈希 |
| T1b-3 | 两级只读引用读取 | `patent-workflow/src/artifacts/`、`patent-core` 的 `AcceptanceArtifactReader` | P0-5、T1b-1、T1b-2 | 已完成（2026-12-05）：`createAcceptanceArtifactReader` 按“验收 ref → 记录 → artifactRef → artifact”读取，逐级重算验收文件、artifact 与 `inputContent`／`supportingEvidence` 哈希；缺件、字节变化、跨案件、图号不符与 v2 未接入各有拒绝用例；`artifacts-acceptance-reader.spec.ts` 5 项通过 |
| T1b-4 | 审批内容与可信签发 | `patent-core/src/figure/approval.ts`、`patent-workflow/src/artifacts/review.ts`、`patent-tools/src/tool/record-figure-review.ts` | P0-3、P0-4 | 已完成（2026-12-05）：core 增加四类 scope 的 receipt 校验、版本分派与信封解析；workflow 增加 `figure_review` JSON 制品（64 位 ref）与 `putApprovalReceipt`／`readApprovalReceipt`／`createApprovalReceiptVerifier`，信封内容即 receipt，ref 可逐字节重算；`record_figure_review` 先向宿主审批服务提问，仅 `allowed-once` 后签发，签发方取 `Config.figureApprovalIssuer`，缺配置或审批服务报 `setup_required`，给出 `acceptance_out` 时回填 `approvalReceiptRef` 并重算记录与文件摘要；semantic scope 只给出 `semanticDigest`（旧通路为 `legacySemanticDigest`），不创建空 PDIR；跨案件、跨 scope、摘要不符、换 `deliveredSvgSha256`、未受信签发方与改写信封各有拒绝用例；`figure-approval.spec.ts` 5 项、`artifacts-review.spec.ts` 11 项、`figure-review-tool.spec.ts` 6 项通过 |
| T1b-5 | 三个能力的提供方与真实接线 | `patent-tools` 检查实现、`patent-workflow` 只读制品实现、`patent-filing` 消费侧 | T1b-3、T1b-4 | 已完成（2026-12-05）：`patent-tools` 新增 `createFigureVerification`（legacy v1 重读 `inputContent`、重算渲染检查与 `legacySemanticDigest`、逐项比对验收记录）与 `createFigureCapabilityProviders`；`wiring.ts` 按 `Config.provideFigureCapabilities` 在同一服务领域发布 `patentFigureCapabilities`；`build_patent_filing` 新增 `acceptance_ref`/`figure_number` 与 `Config.figureEvidenceGate`，经 `patent-filing/src/filing/figure-evidence.ts` 调用三项提供方并在 `figureEvidence` 报告；`patent` preset 把 `patent-filing` 移入 `patent-tools` 所在的 isolate 领域。真实 Loader 组合测试 6 项：有提供方时完成草稿成文并报告证据、替换验证提供方后结论从 passed/一致变为 failed/不一致、缺提供方且 `figureEvidenceGate: error` 报 `setup_required`；`patent-preset-mount.spec.ts` 在真实组合中解析到 `patentFigureCapabilities`；`figure-verification.spec.ts` 13 项覆盖重算、手写状态、改字节、标号摘要、存储引用、路径越界、无 SVG 与 v2 拒绝；`figure-evidence.spec.ts` 11 项覆盖门禁档位、缺提供方、读取/重算/审批失败、案卷目录解析与 v2 交付摘要 |
| T1b-6 | 成文门禁与最终核验 | `src/tool/build-patent-filing.ts`、`src/tool/verify-patent-filing.ts`、`src/filing/` | T1b-5 | 已完成（2026-12-05）：`figure-evidence` 按 artifactRef 重读检查，并按验收图号核对草案附图字节（SVG 认 delivered，位图认 `rasterSha256`）；`error` 门禁把未评估检查、待复核、源图不符与重算差异都转成阻断。`engine` 在给 `acceptance_ref` 时写盘后重开 DOCX、按 SHA-256 集合核对 `word/media` 与准备入文的位图，并写 `<输出名>.figure-delivery.json`。`verify_patent_filing` 新增 `acceptance_ref`/`case_id`/`figure_number`，沿验收引用重读 artifact、比对交付记录、整份 DOCX 与每一项媒体，结论在 `figureDelivery`。新增 `docx-media.spec.ts`、`delivery-manifest.spec.ts`、`delivery-verification.spec.ts`、`delivery-build.spec.ts`；`figure-evidence.spec.ts` 覆盖源图绑定与 `error` 门禁，`tools.spec.ts` 覆盖媒体替换与工具边界；`patent-filing` 15 套件 209 用例通过、逐文件覆盖率 100%。版本链的新 artifactRef、`recordDigest` 与 `parentRecordDigest` 仍按 M4-2/M4-5 落地 |
| T1b-7 | 工作流合同登记验收附件 | `patent-workflow/src/worker-contract.ts` | T1b-1 | 已完成（2026-12-05）：`patent-illustrator` 的输出增加 `figure-acceptance.json`（`format: 'json'`、hard、根键 `recordDigest`／`artifactRef`／`figures`／`case`），与 `figure-deliverable.md` 同在案卷输出目录；`validateWorkerOutput` 与 `workerDeliverables` 跳过 JSON 附件，附件结构由 `parseFigureAcceptanceJson` 与成文重读校验；内置目录经 `WorkerRegistry.verify()` 无缺陷；`worker-contract.spec.ts` 17 项、`role-contracts.spec.ts` 12 项通过，两文件逐文件覆盖率 100% |
| T1b-8 | 负向验收用例 | `patent-tools/tests/figure-verification.spec.ts`、`figure-evidence.spec.ts`、既有短 ref／SVG 字节／跨案件 receipt／`setup_required` 用例 | T1b-1 至 T1b-7 | 已完成（2026-12-05）：伪造 `generatedBy` 由 `figure-verification.spec.ts` 的「self-declared generatedBy」用例拒绝（检查按 artifact 重算）；手写 `approvalSource: 'user'` 由 `figure-evidence.spec.ts` 忽略并在 `error` 门禁拒绝；短摘要 ref 由 `figure-acceptance.spec.ts`、`artifacts-store.spec.ts` 与 `figure-verify-tool.spec.ts` 拒绝；换 SVG 字节由 `figure-verify-tool.spec.ts`、`figure-verification.spec.ts`、`figure-evidence.spec.ts` 与 `artifacts-review.spec.ts` 拒绝；跨案件 receipt 由 `artifacts-review.spec.ts` 的「reuse in another case」拒绝；`setup_required` 由 `figure-evidence.spec.ts`、`loader-composition.spec.ts` 与 `delivery-verification.spec.ts` 拒绝。`figure-evidence.spec.ts` 21 项、`figure-verification.spec.ts` 13 项通过；`figure-evidence.ts` 逐文件覆盖率 100% |
| T1b-9 | 升级指南与文档 | `docs/upgrade-guide/`、`docs/subsystems/patent-figures.md` | T1b-1 至 T1b-8 | 已完成（2026-12-05）：新增 upgrade guide `patent-figure-evidence`（中英成对，`guide.md` 499 词），写明 `drawing_artifact` v1 与 v2 分派、验收文件 v1 的 `recordDigest`／`parentRecordDigest`、四类审批 scope 与 `Config.figureApprovalIssuer`、成文新增 `acceptance_ref`／`figure_number`、`verify_patent_filing` 新增 `acceptance_ref`／`case_id`／`figure_number`、`figureEvidenceGate` 默认 `warning` 与 `error` 的 `figure_evidence_rejected` 拒绝语义、DOCX read-back 与 `<stem>.figure-delivery.json`。`docs/subsystems/patent-figures.*` 同步当前语义，并写明本期没有工具写出 artifact。`verify-upgrade-guides`、`verify-md-links`（4264 文件）、`verify-md-wrap`（4339 文件）、`test:docs`（30 项）与 `doc-sync`（53 项）通过 |
| T1b-10 | 真实组合与反向验收 | `patent-tools/tests/filing-evidence-composition.spec.ts`、`patent-tools/package.json`、`patent-core/src/index.ts`、`patent-tools/src/index.ts` | T1b-1 至 T1b-8 | 已完成（2026-12-05）：成文用例直接调用公开的 `buildFiling`，`figureCapabilities` 返回 `createFigureCapabilityProviders` 的真实组合（`createAcceptanceArtifactReader` + `createFigureVerification`），artifact 与验收文件由 `buildLegacyDrawingArtifact`／`serializeLegacyArtifact`／`buildFigureAcceptanceFile`／`writeFigureAcceptanceFile` 写出并存入真实制品库；不再注入假 `figureCapabilities`。3 项通过：真实读取器把验收引用接入 `figureEvidence`；artifact 正文非 canonical JSON 时按完整摘要拒绝；验收记录 `artifactDigest` 与工件不符时拒绝。反向验收：删除读取器的 canonical `artifactRef` 校验后第 2 项失败，删除 `artifactDigest` 绑定校验后第 3 项失败；两处均已恢复，3 项复跑通过。`patent-tools` 新增 `fflate ^0.8.2` devDependency 供 DOCX 读回夹具写 ZIP；`pnpm install --frozen-lockfile --offline` 报告已是最新。同批修复 hygiene 暴露的两处导出策略：`patent-core` 的 PDIR 星号导出改为逐名导出并给公开契约加 `@public`，`patent-tools` 入口不再导出 `createRecordFigureReviewTool`（同包测试直接引用内部模块）。`pnpm run typecheck`、`pnpm run hygiene`（32 项）、`pnpm run build:artifacts`（8 项）、`pnpm run build:check`（2 项）与 `run-oxlint.ts` 该文件通过 |

### 2.3 T2 端点与严格复核

| ID | 任务 | 主要改动面 | 依赖 | 完成定义（可观测） |
| --- | --- | --- | --- | --- |
| T2-1 | 门禁返回报告与哈希 | `src/figure/render-check-gate.ts` | 无 | 已完成（2026-12-05）：`gateRenderedSvg` 返回 `RenderCheckGateResult`，完成复核时为 `{ report, checkedSvgSha256 }`，哈希取落版 SVG（文字转路径之前）的完整 SHA-256；读失败与安全检查拒绝（ENTITY/CDATA）只记警告并返回两项 `undefined`，不把未复核当成通过；strict 的 `tool_execution_failed` 抛错语义与文案不变。`render-check-gate.spec.ts` 10 项通过，覆盖哈希与 `sha256Hex` 一致、同一文件两次复核哈希相同、读失败与不安全 SVG 的空结果；`figure-delivery.spec.ts` 14 项与 `structure-figure-tool.spec.ts` 84 项复跑通过。`pnpm run typecheck`、`pnpm run hygiene`（32 项）、`pnpm run build:artifacts`（8 项）、`pnpm run build:check`（2 项）与 `run-oxlint.ts` 两文件通过 |
| T2-2 | 剖视图显式锚点归属 | `src/figure/section-diagram.ts`、`src/figure/section-source.ts`、`src/figure/material-region.ts` | P0-1 | 已完成（2026-12-05）：材料区域判定收敛到 `figure/material-region.ts`——`insideMaterialRegion` 保留 `sections.source` 锚点的严格内部语义（`section-source.ts` 改用它并删除本地 `insideRegion`），`locateMaterialRegion` 供显式 `labels[].from` 做唯一归属：轮廓边与孔边算材料，孔内、所有零件之外、同时落在两个零件内均抛 `invalid_input`（工具层映射 `invalid_tool_input`）。`figure-section-diagram.spec.ts` 新增 5 项归属用例（区域外、孔内、跨两零件、孔边、唯一归属），`figure-vector-tool.spec.ts` 新增工具层错误码用例；`figure-section-diagram` 52、`figure-vector-figure-build` 23、`figure-section-source` 31、`figure-vector-tool` 41、`figure-generate-tool` 77、`figure-verify-tool` 23、`figure-render-regression` 15、`figure-baseline` 25、`figure-freecad-real-render` 31 项通过；`material-region.ts` 定向覆盖率 100%。`pnpm run typecheck` 5/5、`pnpm run hygiene` 32/32、`pnpm run test:docs` 30/30、`pnpm run build:artifacts` 8/8、`pnpm run build:check` 2/2 与 oxlint 通过；`docs/TECH_DEBT.md` 的 `section-diagram.ts` 接受上限 957 → 986，README 双语、工具目录与 `snapshots/session/patent-oa-response/tool-schemas.expected.json` 同步（该场景重放通过） |
| T2-3 | DOT 取消包围盒静默回退 | `src/figure/leader-line.ts`；`src/figure/dot-builder.ts` 无锚点回退，无需改动 | 无 | 已完成（2026-12-05）：`outlineAnchor` 在候选方向不与任何轮廓边相交时返回 `undefined`，删除 `bboxAnchor` 回退；正交或斜向候选因此为空时该标号不生成引线，写入结果新增的 `notAssessed`（节点 id、标号、原因）并内嵌告警，生成仍返回成功。`orthogonal-first` 一键回退顺序保留：正交锚点全失败时仍先让斜向扫描尝试真实轮廓。`figureLeaderGeometry` 的配置链路（`config.ts` → `wiring.ts` → 两个生成工具 / `add_patent_figure_references`）已存在，本次未改动。`figure-leader-line.spec.ts` 41 项通过：两种候选顺序各覆盖轮廓求交失败的 `not_assessed`、内嵌与无引线组，另有用例确认部分方向失败时仍用可命中的轮廓边放置引线；`figure-svg-annotate` 28、`figure-generate-tool` 77、`structure-figure-tool` 84、`figure-delivery` 14、`figure-verify-tool` 23、`figure-render-regression` 15、`figure-baseline` 25 项通过；`leader-line.ts` 定向覆盖率 100%。`pnpm run typecheck` 5/5、`pnpm run hygiene` 32/32、`pnpm run test:docs` 30/30、`pnpm run build:artifacts` 8/8、`pnpm run build:check` 2/2 与 oxlint 通过；`docs/TECH_DEBT.md` 的 `leader-line.ts` 接受上限 1194 → 1243，README 双语同步（严格交付门禁消费 `notAssessed` 在 T3/M4 的标注报告接入）。反向验证：临时恢复包围盒回退后该 2 项失败，恢复代码后 41 项通过 |
| T2-4 | FreeCAD 逐视图可见性测试缝 | `src/figure/freecad-renderer.ts`、新增 fake HLR fixture | P0-1 | 已完成（2026-12-05）：`renderStructureViews` 接受可选的 `visibilityProbe`（`StructureVisibilityProbe`），逐锚点询问并把 `view` 与 `visibility`（`visible`/`occluded`/`not_assessed`）回写 manifest；未注入证据时一律 `not_assessed` 并在该视图记警告，被遮挡的锚点另记「换点」警告，第二视图的遮挡不会静默通过。Python 脚本为每个锚点写入 `view` 与缺省 `not_assessed`，TS 侧再按证据覆盖。新增录制 HLR fixture `tests/fixtures/structure-hlr/two-view-occlusion.json`：同一 3D 锚点在 `iso` 可见、在 `front` 被遮挡。manifest 类型与输出 schema 增加可选 `view`/`visibility`，`readManifest` 对非法可见性值报 `tool_execution_failed`；真实 FreeCAD 用例的标号放置断言收窄为只拒「找不到不压盖位置」的降级警告。`figure-freecad-renderer.spec.ts` 40 项（新增 5 项：遮挡回写、无证据 `not_assessed`、无视图、非法 JSON、证据端口抛错）、`figure-freecad-structure-script.spec.ts` 31 项、`structure-figure-tool.spec.ts` 85 项、`figure-freecad-real-render.spec.ts` 31 项与 `figure-baseline.spec.ts` 通过；相关源码定向覆盖率 100%。`pnpm run typecheck` 5/5、`hygiene` 32/32、`test:docs` 30/30、`build:artifacts` 8/8、`build:check` 2/2、`doc-sync` 53/53（`verify-doc-graphs` 在默认 4 GB 堆下 OOM，`NODE_OPTIONS=--max-old-space-size=8192` 下通过）、oxlint 0 错误；README 双语与子系统文档双语同步并重录 i18n 配对；`patent-oa-response` 快照重放通过 |
| T2-5 | 两个生成工具接新返回 | `src/tool/figure-delivery.ts`、`src/tool/generate-structure-figure.ts` | T2-1 | 已完成（2026-12-05）：`render-check-gate.ts` 新增 `CheckedSvgRecord` 与 `recordCheckedSvg`；`generate_patent_figure` 在 `finishDirectRender` / `finishSvgChain` 成功时把门禁读取的落版 SVG 记为 `{ path, checkedSvgSha256 }` 写入结果 `checkedSvgs`，`generate_structure_figure` 逐视图记录。全链导出失败时哈希与暂存警告一起丢弃；门禁读失败或安全检查拒绝时只留警告，`checkedSvgs` 为空数组或缺失，调用方不得当作通过。两个输出 schema 增加该字段，面板合并与结构复用收据自然携带它。`render-check-gate.spec.ts` 12 项（新增 2 项：记录追加与未复核不写）、`figure-delivery.spec.ts` 15 项（新增直绘哈希用例，并断言全链成功后哈希等于转路径前字节、回退不写）、`figure-generate-tool.spec.ts` 77 项与 `structure-figure-tool.spec.ts` 86 项（新增逐视图哈希用例）通过；`patent-tools` 全包 2941 项通过，相关 7 个源码文件定向覆盖率 100%。反向验证：临时停用 `recordCheckedSvg` 后 4 项断言失败，恢复后 188 项聚焦用例通过。`figure-baseline` 因结果新增字段重录；`figure-render-regression` 的脚本全文摘要同步 T2-4 的 `view`/`visibility` 变更。`pnpm run typecheck` 5/5、`hygiene` 32/32、`build:artifacts` 8/8、`build:check` 2/2、`test:docs` 30/30、`doc-sync` 53/53（8 GB 堆）、oxlint 0 错误；`docs/TECH_DEBT.md` 的 `figure-input.ts` 接受上限 835 → 841；README 双语与子系统文档双语同步并重录 i18n；`patent-oa-response` 快照重放通过 |
| T2-6 | 端点用例与 `@legacy` 标记 | `figure-section-diagram.spec.ts`、`figure-dot-builder.spec.ts`、`figure-leader-line.spec.ts` | T2-2 至 T2-5 | 已完成（2026-12-05）：`figure-section-diagram.spec.ts` 新增「封闭空腔」用例——30×20 底板内挖 12×8 孔环，显式 `from` 落在空腔内报 `invalid_input` 且文案说明「孔里没有材料」；图外、孔内、跨两零件与孔边既有 5 项保持通过，共 53 项。`figure-leader-line.spec.ts` 的两种候选顺序求交失败、部分方向失败（41 项）与 `figure-dot-builder.spec.ts`（40 项，只生成 DOT、无轮廓锚点）复跑通过；`figure-freecad-renderer.spec.ts` 的第二视图遮挡用例由 T2-4 保留。「错误部件」在剖视图材料区域与 DOT 节点输入中都没有目标部件字段可错，按 `not_applicable` 记录；最接近的可判定路径是 `figure-section-source.spec.ts` 的「两个零件认领同一材料区域」拒绝与「区域顺序与 parts 顺序解耦」，由 anchor 唯一归属承担。临时几何路径已标 `@legacy`：`section-diagram.ts` 的 `assertLeaderOrigin` 与自动锚点用的 `polygonCentroid`、`leader-line.ts` 的 `outlineAnchor` 与 `annotateSvgWithLeaderLines` 放置几何；`figure-dot-builder.ts` 没有坐标决策，无需标记。反向验证：临时让 `assertLeaderOrigin` 忽略 `holes` 后孔内与空腔 2 项失败，恢复后 53 项通过。三文件 134 项、`patent-tools` 全包 2942 项通过；`pnpm run typecheck` 5/5、`verify-export-jsdoc`、oxlint 0 错误、`git diff --check` 通过 |

### 2.4 T3 净距与关联

| ID | 任务 | 主要改动面 | 依赖 | 完成定义（可观测） |
| --- | --- | --- | --- | --- |
| T3-1 | 源图毫米净距判定 | `src/figure/leader-line.ts`、`src/figure/render-check.ts` | T2 | 已完成（2026-12-05）：净距定义为引线非部件端到标号文字框边的最短距离。`annotateSvgWithLeaderLines` 新增 `labelGapMm`（源图毫米），经根元素视口换算成用户单位；正交四向与斜向候选的文字框都按 `glyph-box.ts` 的字形比例以引线端居中，端点至框边即配置值；下向标号的历史路径净距为 0，配置后按净距外移；画布尺寸不可知或净距非法时退回历史字号比例，未配置时既有输出逐字节不变。`render-check-findings.ts` 新增 `LabelGapMeasurement`、报告字段 `labelGaps`、`label-gap` 判据与 `DEFAULT_LABEL_GAP_TOLERANCE_MM = 0.2`：逐条引线取较近端点与最近文字框边，点落在框内按 0；给出 `labelGapMm` 后超出 `labelGapMm ± labelGapToleranceMm` 即报，不给定时只量测不判定。最近文字配对标 `@legacy`，M3-8 由 owner 关联替换；`render-check.ts` 再导出新类型与容差常量。`figure-render-check.spec.ts` 130 项：8 个方向（右/左/上/下与四个斜向）各 1 项、超容差、容差放宽/未配置、无引线、零缩放退化框、非法净距与容差；`figure-leader-line.spec.ts` 47 项：标号 `1`/`10`/`100`、下向、斜向与画布不可知回退。反向验证：让 `labelGapFindings` 恒返回空数组后 3 项失败；忽略 `labelGapMm` 后 5 项失败；恢复后 177 项通过。`patent-tools` 全包 2961 项通过、两文件定向覆盖率 100%。`pnpm run typecheck` 5/5、`build` 10/10、`test:docs` 30/30、`doc-sync` 53/53（8 GB 堆）、oxlint 0 错误、`verify-export-jsdoc` 与 `git diff --check` 通过。`docs/TECH_DEBT.md` 的 `leader-line.ts` 1249 → **1288**、`render-check-findings.ts` 1134 → **1246**，`structure.long-functions` 219 → **220**（`checkFigureRendering` 156 行）；Config 桥接与用户文档留给 T3-5 |
| T3-2 | 纸面值报告 | `src/figure/submission-sheet.ts`、`src/figure/render-check-gate.ts` | T3-1 | 已完成（2026-12-05）：`submission-sheet.ts` 新增 `PaperLabelGap`（`text`、`sourceMm`、`pageScale`、`paperMm`）与 `paperLabelGapMeasurements`，按 `paperMm = sourceMm × pageScale` 逐条换算。`SheetFigureInput` 与 `AbstractFigureInput` 新增可选 `labelGaps`（`checkFigureRendering` 的源图量测）；`FigureSheetResult` 与 `AbstractFigureResult` 都返回必需字段 `paperLabelGaps`：两图一页逐幅带 `figure` 序号（1 起）与各自 `pageScale`，摘要附图用缩略比；未给源图量测时为空数组。`render-check-gate.ts` 新增可选 `pageScale`，给出时结果附 `paperLabelGaps`，非正或非有限值退化为不报告；这一项只报告，不参与 `failOnFindings`。换算函数放在 `submission-sheet.ts`，门禁再导出，落版模块不反向依赖含 IO 的门禁。`render-check-gate.spec.ts` 16 项（新增换算、门禁报告、未给/非法比例 4 项），`figure-submission-sheet.spec.ts` 21 项（新增两图分别报告、摘要报告、缺省空数组 3 项）。反向验证：把 `paperMm` 改回 `gapMm` 后 4 项失败，恢复后 37 项通过；两文件定向覆盖率 100%。`patent-tools` 全包 2968 项通过。`pnpm run typecheck` 5/5、oxlint 0 错误、`git diff --check` 通过；M3 前不设 `paperGapMinMm` 下限，Config 桥接与工具接线留给 T3-5 |
| T3-3 | SVG 关联属性序列化 | 新增 `src/figure/svg-identity.ts`、`src/figure/vector-figure.ts`、`src/figure/leader-line.ts` | T2 | 已完成（2026-12-05）：新增 `svg-identity.ts` 作为唯一序列化入口，`LegacySvgIdentity` 用联合类型限定 component 与 annotation 两类旧通路身份；annotation 身份写 `data-dsh-entity`、`data-dsh-annotation` 与 `data-annotation-id`，且前两者恒等，其它 owner 不写标注两项；`withSvgIdentity` 把属性追加到既有开标签（含自闭合斜杠之前），已有同名属性保留原值，重复调用不重复写入，目标非开标签时抛 `SvgIdentityError('invalid_element')`。`leader-line.ts` 在命中的既有 `<g class="node">` 上写部件 id，不新增包装；标号与引线各写自己的 `data-dsh-annotation`，共享由节点 id 与标号派生的 `data-annotation-id`，标 `@legacy`（M0-2 接管身份、M3-8 删除）。`vector-figure.ts` 改为重导出同一序列化入口并把属性转义单源到 `svg-identity.ts`。直绘图型在旧通路没有稳定 id（ADR-003），留 M0-2。`figure-svg-identity.spec.ts` 13 项、`figure-leader-line.spec.ts` 新增 3 项（同号两节点分组、重跑不重复、引号转义），定向覆盖率 100%；反向验证：从序列化中删去 `data-annotation-id` 后 7 项失败，恢复后 63 项通过。四条默认引线的 baseline 用例按新属性重录，`figure-render-regression` 快照同步；`docs/subsystems/patent-figures` 双语补「关联标识」一节并重录配对摘要。`patent-tools` 全包 2984 项通过；`pnpm run typecheck` 5/5、`build:artifacts` 8/8、`build:check` 2/2、`hygiene` 32/32、`test:docs` 30/30、oxlint 0 错误、`verify-export-jsdoc`、`verify-tech-debt-counters`、`git diff --check` 通过 |
| T3-4 | 转路径与元数据第二路径 | `src/figure/svg-caption-metadata.ts`、`src/figure/inkscape-renderer.ts` | T3-3 | 已完成（2026-12-05）：新增 `figure/svg-identity-metadata.ts`：`svgIdentityMetadataElement` 把身份写成 `<metadata data-dsh-identity="map" …/>` 行，`readSvgIdentities` 合并元素属性与映射表；同一 `data-dsh-entity` 的类别、视图或组 id 不一致，或标注两项自相矛盾时抛 `SvgIdentityError('identity_mismatch')`。`outlineSvgText` 转换前读取源图两路（矛盾即在 spawn 前拒绝），转换后按转换前集合补写丢失身份；Inkscape 1.4.4 实测 `<g>`／`<line>` 属性保留、`<text>` 转 `<path>` 时标号属性丢失。产物改写或新增身份都报 `render_failed` 且原文件不变；已写映射表二次转换不累积。`svg-caption-metadata.ts` 抽出 `insertRootElement`，图号与映射表共用根落点；`svg-identity.ts` 增补 `svgOpenTagEnd` 与 `unescapeXmlAttribute`。`figure-svg-identity-metadata.spec.ts` 12 项、`figure-inkscape-renderer.spec.ts` 新增 6 项（丢属性回写、无丢失不写、源图两路冲突、产物改写、产物新增、二次转换）与真实 Inkscape 用例 1 项；定向覆盖率 100%。反向验证：停用补写分支后 3 项失败（假子进程 2 项、真实 Inkscape 1 项），恢复后 56 项通过；把真实用例源图的关联属性全部移除后，期望 3 条身份的断言失败。`docs/subsystems/patent-figures` 双语补文字转路径段并重录配对；`patent-tools` 全包 3003 项通过；`pnpm run typecheck` 5/5、oxlint 0 错误、`verify-tech-debt-counters`、`verify-export-jsdoc` 与 `git diff --check` 通过 |
| T3-5 | 配置桥接与用例 | `src/config.ts`、`src/wiring.ts`、`figure-leader-line.spec.ts`、`figure-submission-sheet.spec.ts` | T3-1 至 T3-4 | 已完成（2026-12-05）：`Config` 新增 `figureLeaderLabelGapMm` 与 `figureLeaderLabelGapToleranceMm`（`z.number().min(0)`，缺省不设置）；`wiring.ts` 把两项注入 `generate_patent_figure` 的 deps，净距单独注入 `add_patent_figure_references`。`resolveLeaderOptions` 未配置时不输出 `labelGapMm`（既有输出不变），配置后并入放置选项；`gateRenderedSvg` 接收净距与容差，`checkDeliveredSvg` 从 deps 透传，未配置时只量测。用例：`config.spec.ts` 3 项（缺省 undefined、显式 1/0.1 与 0、负数拒绝）；`wiring-composition.spec.ts` 缺省两项 undefined、显式 1/0.1 进入生成工具且净距进入补标号工具；`figure-leader-line.spec.ts` 的 `resolveLeaderOptions` 透传与经它放置后量测 1.0 毫米；`render-check-gate.spec.ts` 3 项（超容差 strict 失败并写明偏离、容差内与放宽通过、未配置只量测）；`figure-submission-sheet.spec.ts` 2 项用实测净距覆盖两图一页逐幅纸面值与摘要附图缩略比；`figure-generate-tool.spec.ts` 3 项（桥接门禁 1 毫米通过、2 毫米判负；`add_patent_figure_references` 的 `leader_lines` 按配置净距放置；转路径前复核哈希等于转换前含 `<text>` 产物的哈希）。反向验证：把 `checkDeliveredSvg` 的净距/容差透传临时改为空对象后，2 毫米判负用例失败，恢复后通过。`patent-tools` 全包 3014 项通过、4 项跳过；`config.ts`、`figure-render-plan.ts`、`render-check-gate.ts`、`figure-delivery.ts` 与 `add-patent-figure-references.ts` 定向覆盖率 100%。README 双语新增两项配置并重录配对，`docs/subsystems/patent-figures` 双语新增「标号净距」段并重录配对，`docs/config-catalog` 两语重新生成。`pnpm run typecheck` 5/5、`build:artifacts` 8/8、`build:check` 2/2、`hygiene` 32/32、`test:docs` 30/30、`doc-sync` 53/53（8 GB 堆）、oxlint 0 错误、`verify-export-jsdoc`、`verify-tech-debt-counters` 与 `git diff --check` 通过；`figure-input.ts` 841 → **848**、`wiring.ts` 862 → **865** 行 |

### 2.5 M0 身份、标号事务与体例

| ID | 任务 | 主要改动面 | 依赖 | 完成定义（可观测） |
| --- | --- | --- | --- | --- |
| M0-1 | corpus 等价验收器 | 新增 `figure-baseline.spec.ts`、剥离器 | P0-1 | 已完成（2026-12-05）：`svg-identity.ts` 新增 `stripSvgIdentityAdditions`，只移除 `data-dsh-entity`／`data-dsh-view`／`data-dsh-annotation`／`data-dsh-role`／`data-annotation-id` 与因此失去全部属性的 `<g>` 包装；其它 `data-*`、布尔与无引号属性、未闭合输入保持原样。21 个 corpus 用例新增 `legacy.json`，冻结剥离后的产物摘要；`verifyLegacyBaselines` 在完整性用例一次校验全部用例与文件，`compareExpected` 在每次回放再校验一次。`figure-svg-identity.spec.ts` 21 项、`figure-baseline.spec.ts` 26 项通过；反向验证：从剥离集删去 `data-annotation-id` 后 5 项失败（1 项语料总校验 + 4 项回放），恢复后通过。`svg-identity.ts` 定向覆盖率 100%；`pnpm run typecheck` 5/5、`build:artifacts` 8/8、`build:check` 2/2、`test:docs` 30/30、`doc-sync` 53/53（8 GB 堆）、oxlint 0 错误。图元 owner 合法性与单图元无多余包装留 M0-2 |
| M0-2 | GeometryOwner 与类型化序列化 | `src/figure/geometry-owner.ts`、`svg-identity.ts` | P0-2 | 已完成（2026-12-05）：`SvgIdentity` 扩为 component／relation／view／figure／annotation 五类，`groupId` 只存在于 annotation 分支；`LegacySvgIdentity` 收敛为 component／annotation 子集并继续走同一序列化函数。新增 `geometry-owner.ts` 的 `svgIdentityForGeometry(geometry, annotations)`：entity 取 `owner.id`；annotation owner 必须找到同 id 的 `Annotation`，组 id 只取 `annotation.groupId`，缺失抛 `annotation_missing`；view owner 省略视图时补 owner id，声明不同视图抛 `view_mismatch`；其余 owner 透传可选 `viewId`。`withSvgIdentity` 对五类身份都写在既有单元素上。`figure-geometry-owner.spec.ts` 7 项覆盖五类派生、缺失标注、视图冲突、非 annotation 不带标注两项、单元素 `<g>` 计数为 0；`figure-svg-identity.spec.ts` 21 项、metadata 12 项与 baseline 26 项通过。反向验证：把组 id 改取 `owner.id` 后「标注 owner 只从 PDIR-S 标注派生组 id」失败，恢复后通过。两个源文件定向覆盖率 100%；`pnpm run typecheck` 5/5、`build:artifacts` 8/8、`build:check` 2/2、`doc-sync` 53/53（8 GB 堆）、oxlint 0 错误 |
| M0-3 | 跨进程原子标号分配 | `src/figure/numeral-store.ts`、`src/internal/index-store.ts` | 无 | 已完成（2026-12-05）：`index-store` 新增 `update(filePath, mutate)`，在 `<file>.lock` 内重读、改写、排序并提交，`upsert` 改为其特例；`mergeNumerals` 与新增的 `allocateNumerals` 都走该入口。`allocateNumerals` 锁内沿用已提交的 component id／唯一同名标签标号，模型显式标号可改号但不得与其它部件撞号，其余部件按系列起点与步进取空闲号；重复组件 id、空显式标号、显式冲突都失败，锁不可得直接抛 `FILE_LOCK_TIMEOUT`。返回值带 `assignments`、提交后的作用域全表与 `numeralAllocationDigest`（只取 scope 与按 componentId 排序的 numeral）。生成工具与面板路径在渲染前调用 `allocateFigureNumerals`：加锁或存储失败映射为 `tool_execution_failed` 并停止出图，标号冲突映射为 `invalid_tool_input`；`wiring.ts` 注入真实分配端口。`figure-numerals-wiring.spec.ts` 30 项（含两个真实 tsx 子进程同时分配不同部件、锁被存活进程占用时不出图、图面采用锁内新号而非旧种子）、`numeral-store.spec.ts` 41 项、`index-store.spec.ts` 31 项通过；反向验证：去掉 `update` 的文件锁后双进程用例丢失一个部件，恢复后通过；把已有标号匹配改为恒空后旧种子用例画出旧号 10，恢复后通过。三个源文件定向覆盖率 100%；`pnpm run typecheck` 5/5、`build:artifacts` 8/8、`build:check` 2/2、`doc-sync` 53/53（8 GB 堆）、oxlint 0 错误 |
| M0-4 | DrawingStyle 解析与校验 | 新增 `src/figure/style.ts`、`src/figure/style-io.ts`、`src/wiring.ts`、`src/config.ts` | P0-2、M0-5 | 已完成（2026-12-05）：`style.ts` 把内置法域基线（`cnipa-base`／`pct-base`／`uspto-base`，各版本 1）→ 图型默认 → 所级体例 → 案级白名单逐层深合并，端子尺寸按方案 A 冻结为圆点 1.0、箭头长 3.0、宽 1.0 毫米。`extends` 只命中内置或目录内已知 `{id, version}`；跨法域、循环／自引用、未知字段、非法取值、案级越权（`floors`／`terminal`／`types` 与引线三项）和低于法域页边距／最小字高都抛 `StyleError`，消息同时带文件与字段路径。案级覆盖只允许 `lineWidthsMm`、`fonts`、`hatch`、`leader` 五项与 `sheet.marginsMm`；`overrides` 只列实际变化的叶子路径，摘要取合并后 canonical JSON 的 SHA-256。`style-io.ts` 负责目录遍历、YAML 解析、`<office>.yml` 选择与案级文件读取；`Config` 新增 `figureStyleDir`（缺省 `data/figure-styles`，相对工作区根）。`figure-style.spec.ts` 44 项通过，全包 3115 项通过；`style.ts` 与 `style-io.ts` 在全包下覆盖率 100%；反向允许案级 `terminal` 时越权用例失败，恢复后通过。`wiring.ts` 870 行、`style.ts` 849 行按技术债表接受；`typecheck` 5/5、`build:artifacts` 8/8、`build:check` 2/2、`hygiene` 32/32、`test:docs` 30/30、`doc-sync` 53/53（8 GB 堆）、oxlint 0、`verify-export-jsdoc`、`verify-md-wrap` 与 `git diff --check` 通过 |
| M0-5 | 图型默认层与材料区域复用 | `src/figure/drawing-type.ts`、`section-source.ts` | P0-2 | 已完成（2026-12-05）：新增 `drawing-type.ts`，按 13 个规范图型 id 分别声明 `lineWidthsMm`、`fonts`、可选 `hatch` 与端子规则；剖视/装配/结构粗线 0.5、电路与流程 0.35、曲线图字号 3.2、时序图 3.5，单一线宽表无法表达这些差异。`material-region.ts` 把 `insideMaterialRegion` 收敛为 `insideRegion(point, RegionShape)`，孔环可缺省，`SectionPart` 与 `LocatedRegion` 都直接可用；`matchRegions` 移入该模块并返回 `{ ok, matches | failure }`，失败按位置（0 起）区分 `count`／`outside`／`ambiguous`／`claimed`，`section-source.ts` 只做错误码与文案翻译，原有 31 项剖切来源用例逐字通过。`drawing-type.spec.ts` 4 项、`figure-material-region.spec.ts` 10 项通过；定向覆盖率三个源文件 100%；薄壁阈值 `thinWallMaxMm` 按清单留到 M3-6 前由制图负责人冻结，本层不预设 |
| M0-6 | legacy artifact 补体例与环境摘要 | `src/figure/artifact.ts` | T1b-2、M0-4 | 已完成（2026-12-05）：`patent-core` 新增 `environmentDigest(engine)`，覆盖渲染器、`flavor`、版本、`postProcessors`、平台、可执行文件摘要与按 `family`／`sha256` 排序的字体文件清单；`fontDigestState(engine)` 在字体清单为空或任一项不是 64 位摘要时返回 `missing`。v1 构造器不再接受调用方传入 `environmentDigest`，改由 `engine` 派生；`recomputeLegacyArtifactDigest` 用派生值，`assertLegacyArtifact` 显式拒绝字段与 `engine` 不符。`buildLegacyFigureChecks(report, artifact?)` 在字体摘要缺失时把 `reproducibilityCheck` 标为 `not_assessed` 并说明「不能承诺字节级可复现」，摘要齐全时仍为 `not_assessed`（未重跑渲染）但说明已记录字体；验收写盘与成文重算都传入 artifact。v2 `DrawingArtifact` 类型保持冻结，构造器仍只产出 v1。`figure-acceptance.spec.ts` 新增同 family 不同字体、清单顺序、可执行文件、`flavor`／`postProcessors`、字段篡改、字体缺失／齐全文案与多图回填用例；`figure-verification.spec.ts` 的默认检查与无 SVG 用例改为传入 artifact。四个 patent 包 5846 项通过；`patent-core/src/figure/artifact.ts`、`patent-tools/src/figure/artifact.ts` 与 `acceptance.ts` 定向覆盖率 100%；反向去掉 `assertLegacyArtifact` 的环境摘要校验后篡改用例失败，恢复后通过。`typecheck` 5/5、`build:artifacts` 8/8、`build:check` 2/2、`hygiene` 32/32、`test:docs` 30/30、`doc-sync` 53/53（8 GB 堆）、oxlint 0、`verify-export-jsdoc`、`verify-md-wrap` 与 `git diff --check` 通过 |
| M0-7 | 体例与身份用例 | 新增 `figure-style.spec.ts`、`figure-numerals-wiring.spec.ts` | M0-2 至 M0-6 | 已完成（2026-12-05）：`figure-style.spec.ts` 新增「体例身份进入 artifact」3 项，把解析结果的 id／version／digest／chain／overrides 映射为 `DrawingStyleRef`，同一输入两次解析得到相同体例引用与相同 `artifactDigest`，案级字号变化同时改变体例摘要与 artifact 摘要，`drawingTypeDefaults` 的 canonical 摘要稳定且随图型变化。既有用例继续覆盖其余三项：`figure-style.spec.ts` 的「同一输入解析两次摘要相同」「循环继承」「自引用」「未知 id/版本」「跨法域」；`figure-baseline.spec.ts` 的剥离后逐字节一致（21 个 corpus 用例每次回放再校验）；`figure-numerals-wiring.spec.ts` 的两个真实 tsx 子进程并行分配不撞号与锁内标号覆盖旧种子。四项定向用例重跑通过；`figure-style.spec.ts` 47 项、四个 patent 包 5849 项通过；`typecheck` 5/5、oxlint 0；新增测试不改变产品文件覆盖率 |
| M0-8 | 升级指南与文档 | `docs/upgrade-guide/`、`docs/subsystems/patent-figures.md` | M0-4 | 已完成（2026-12-05）：新增 `docs/upgrade-guide/v0.2.3-alpha.3/patent-figure-drawing-style/` 的中英指南与配对记录，写明四层解析、`Config.figureStyleDir`（缺省 `data/figure-styles`）、所级 `<office>.yml` 与案级 `figure/style.yml` 位置、案级白名单、`styleRef` 摘要进入 artifact、`StyleError` 失败面、部署级 Config 下限的保留、逐法域确认步骤，以及删除配置或指向空目录的回滚方式。`docs/subsystems/patent-figures.md` 与中文版新增「Drawing style／附图体例」小节，并把指南加入相关页面。两对双语记录用 `verify-translation-pairing --write` 重录；`verify-upgrade-guides`、`verify-translation-pairing`、`verify-md-links`、`verify-md-wrap`（4341 文件）与 `test:docs` 30/30 通过；`doc-sync` 53/53（8 GB 堆）通过 |

### 2.6 M1 PDIR 影子

| ID | 任务 | 主要改动面 | 依赖 | 完成定义（可观测） |
| --- | --- | --- | --- | --- |
| M1-0 | 逐图型字段覆盖矩阵 | 新增 `docs/` 或 `figure/contracts/coverage-matrix.md` | M0 | 已完成（2026-12-05）：新增 `packages/patent/patent-tools/src/figure/contracts/coverage-matrix.md`，按公共字段与 11 个图型分段列出每个现行输入字段的目标（PDIR-S 组件/关系/视图/标注/payload、PDIR-G、`SourceContentRef`、`restored:` 或 `escape-hatch:`）、默认值处理（`input`/`expand`/`preserve`/`none`）与顺序策略（`preserve`/`set`/`sorted`/`n/a`）；`raw_dot` 的外部文件引用统一标 `rejected:external-file-reference`，不进入 PDIR。新增 `figure-coverage-matrix.spec.ts` 6 项：编译期用 `Exclude<keyof T, ...>` 证明顶层字段与各图型、嵌套字段清单穷尽，运行时解析矩阵并校验每个字段有目标、默认值与顺序策略，公共缺省字段必须 `expand` 或 `preserve`，有序数组必须 `preserve`。反向删除 `steps[].shape` 行后「covers every drawing-type field」失败并点名该字段，恢复后 6 项通过；四个 patent 包 5855 项通过；`typecheck` 5/5、oxlint 0 |
| M1-1 | 软件与系统图型 payload | `software.flow`、`software.state`、`system.block`、`system.hierarchy`、`software.sequence` | M0、M1-0 | 已完成（2026-12-05）：新增 `src/figure/pdir/{payload,schema,shared,software-system,index}.ts`。五个规范图型各登记 `version: 1` 的 TypeScript payload、JSON Schema、`compile()` 与 `projectLegacy()`；payload 只保存组件与关系装不下的图型语义（节点符号、状态类型、块类型、消息类型与激活标记、时序布局提示），节点名、标号、关系端点与标签只存在 `Component`／`Relation`。`compile()` 同时返回提升后的组件与关系；`projectLegacy(figure, document)` 从 PDIR 重建旧输入，槽位随 P0-2 的冻结草案细化（无既有消费方）。Schema 校验器只实现登记 schema 实际使用的关键字，未知关键字与未知 type fail loud。`figure-pdir-software-system.spec.ts` 16 项与 `figure-pdir-schema.spec.ts` 9 项覆盖：五种图型往返后 DOT／SVG 等价、变异 PDIR 后投影随之改变（证明未原样返回旧输入）、矩阵 payload 目标与 schema 字段集合逐项对齐、缺省展开、非法输入与不一致 PDIR 拒绝、schema 关键字与失败路径。反向删除 `flowchart.steps[].shape` 的 schema 属性后矩阵用例失败并点名该字段，恢复后 25 项通过。四个 patent 包 5880 项通过；`src/figure/pdir` 五个文件定向覆盖率 100%；`typecheck` 5/5、`build:artifacts` 8/8、`build:check` 2/2、`hygiene` 32/32、oxlint 0、`verify-export-jsdoc` 与 `git diff --check` 通过。`patent-tools` 新增 `@deepseek-ai/dsh-brand` 依赖与 tsconfig project reference |
| M1-2 | 电气与机械图型 payload | `electrical.circuit`、`mechanical.plot`、`mechanical.section`、`mechanical.structure` | M0、M1-0 | 已完成（2026-12-05）：新增 `src/figure/pdir/{payload-electrical-mechanical,electrical-mechanical}.ts`，并扩展 `shared.ts`、`schema.ts` 与 `pdir/index.ts`。四个规范图型各登记 `version: 1` 的 TypeScript payload、JSON Schema、`compile()` 与 `projectLegacy()`：电路保留符号、网格与导线；曲线保留序列、轴标目/单位/范围/刻度与网格；剖视保留顶层轮廓、逐零件轮廓/锚点/孔/剖面线段/剖面线/线宽、CAD 来源（模型路径、媒体类型、剖切平面、比例、包围盒）、引线标号、中心线、剖切标记、断裂线与字号，正文标签写 `annotation(numeral/text)`；结构线稿保留模型路径顺序、请求视图、投影比例、隐藏线与线宽档、分解开关、件号 3D 锚点/零件下标、局部放大与视图中心线。`projectLegacy()` 只从 PDIR 重建旧输入：标号与部件名取自 `Component`，件号标号取 `Component.numeral`。schema 校验器新增 `oneOf`（恰好一个子 schema 匹配），并补共享数值/点/定长向量读取器。覆盖矩阵同步修正：曲线 `marker` 缺省为 `circle`；剖视 `labels[].text/at/from` 落 payload 并由注释镜像，`label_font_size_mm` 落 `labelFontSizeMm`，来源模型路径落 `source.modelPath` 并新增派生 `mediaType`，补 `centerlines[].from/to` 与 `hatchSegments[].from/to` 行；新增 `structure` 段。模型字节摘要不在影子编译中伪造，留给 M1-4/M2 登记到案件级 `sources`。`figure-pdir-electrical-mechanical.spec.ts` 19 项与 `figure-pdir-schema.spec.ts` 新增 `oneOf` 用例覆盖：四类往返、缺省展开、CAD 来源、标注、变异 PDIR 后投影随之改变、非法输入、schema 拒绝、矩阵叶子字段对齐与共享读取器分支。三个 PDIR 用例文件 45 项通过；`patent-tools` 3179 项通过、4 项跳过；`src/figure/pdir` 七个文件定向覆盖率 100%；`typecheck` 5/5、`build:artifacts` 8/8、`build:check` 2/2、`hygiene` 32/32、oxlint 0、`verify-export-jsdoc` 与 `git diff --check` 通过 |
| M1-3 | 外观与 escape hatch payload | `appearance.view`、`template.generic`、`dot.raw` | M0、M1-0 | 已完成（2026-12-05）：新增 `src/figure/pdir/{payload-appearance,payload-escape-hatch,appearance-escape}.ts`，并扩展 `shared.ts` 与 `pdir/index.ts`。外观图型登记 `version: 1` 的 TypeScript payload 与 JSON Schema：基本视图与附加视图按 `PdirFigure.views` 顺序保存原始宽高，视图名留在 `DrawingView.name`，调用方矢量片段写成自包含 `data:image/svg+xml;base64` 的 `SourceContentRef`（完整 SHA-256 可重算），视图注记写成 `annotation(text)`，视图名字高落 `payload.appearance.captionFontMm`；基本视图为 `primary`、附加视图为 `auxiliary`，`first_angle: false` 产生 `unsupported` advisory 并明确旧通路按第一角投影。`dot.raw` 与 `template.generic` 保留 opaque payload，插件标 `escapeHatch: true`；`dot.raw` 编译拒绝 `image`／`shapefile`／`fontpath` 等宿主文件引用，外部引用不进入 PDIR。覆盖矩阵把 `appearance_views.caption_font_mm` 的目标改为 `payload.appearance.captionFontMm`，并继续用机械对齐用例约束 schema 与矩阵叶子字段。新增 `figure-pdir-appearance-escape.spec.ts` 12 项覆盖：外观视图顺序/名称/来源/注记/字高往返、可选字段省略、第三角提示、20 类非法输入、投影时摘要/来源/计数/重复注记不一致拒绝、非 text 与 figure 目标注记忽略、矩阵对齐、raw DOT 与模板往返、escape hatch 标记、外部文件引用拒绝、模板来源引用 schema。四个 PDIR 用例文件 57 项通过；`patent-tools` 3191 项通过、4 项跳过；`src/figure/pdir` 文件定向覆盖率 100%；`typecheck` 5/5、`build:artifacts` 8/8、`build:check` 2/2、`hygiene` 32/32、oxlint 0、`verify-export-jsdoc` 与 `git diff --check` 通过 |
| M1-4 | `compile(input)` 生成 PDIR-S | 新增 `src/figure/pdir/compile.ts` | M1-1 至 M1-3 | 已完成（2026-12-05）：新增 `src/figure/pdir/compile.ts` 并从 `pdir/index.ts` 导出。`compilePdirFigure()` 解析旧工具名或规范 id，校验输入的 `figure_type` 与请求一致后分派 M1-1 至 M1-3 的插件；`assemblePdir()` 是唯一案件级提升点：组件与关系按 `id` 合并，同 id 必须逐字段 canonical JSON 相等，否则报出首次出现图号；图 id 与图号必须唯一；文档关系端点必须登记，图引用的组件与关系必须存在，图内关系的端点必须属于该图组件集合。`compilePdir()` 串起逐图编译与合并，并透传已提交标号表。`PdirDocument.sources` 收集组件/关系 evidence、视图 `sourceContent` 与模板 payload `sourceContent`，按 `ref` 首次出现顺序去重，同 ref 的摘要或媒体类型冲突时失败；CAD 模型字节摘要仍留给读取文件的后续阶段。`applyNumerals()` 按清洗后的 `componentId` 对齐标号表：补缺失标号、保留一致值，空标号、同组件冲突、与输入显式标号冲突都失败，表内跨图其它组件条目忽略。`PDIR_FIGURE_PLUGINS` 登记 12 个 M1 插件；`mechanical.assembly` 尚无插件，按未登记 fail loud。新增 `figure-pdir-compile.spec.ts` 12 项覆盖：别名与规范 id、单图提升、跨面板共享组件合并、重复图 id/图号、跨图组件与关系冲突、图引用与端点缺失、标号表按清洗 id 对齐与五类标号冲突、视图来源去重与摘要/媒体类型冲突、组件/关系 evidence 与模板 payload 来源登记、空图列表、未知与不一致图型。五个 PDIR 用例文件 69 项通过；`patent-tools` 3203 项通过、4 项跳过；`src/figure/pdir` 文件定向覆盖率 100%；`typecheck` 5/5、`build:artifacts` 8/8、`build:check` 2/2、`hygiene` 32/32、oxlint 0、`verify-export-jsdoc` 与 `git diff --check` 通过 |
| M1-5 | PDIR-S 投影回旧 DOT/JSON | 各图型 `projectLegacy()` | M1-4 | 已完成（2026-12-05）：新增 `src/figure/pdir/project.ts`。`projectPdirFigure()` 经图型插件重建 `figure_type` 与载荷；`projectPdirNumerals()` 从案件组件读取显式标号；`projectPdirInput()` 合并图号、显式视图名、标号表与覆盖矩阵的 `restored:` 字段。还原字段走白名单，`steps`／`sections`／`figure_number`／`view_name` 等语义键被拒绝，图型载荷不能从旧输入旁路；`caption`、`leader_lines` 与 `target_office` 在影子阶段尚无 PDIR 载体，暂按还原字段回放，待成文批注、渲染期引线与 artifact 体例落点接管。各图型在显式 `view_name` 时写一条 `view-name` 注解（`shared.ts` 的 `viewAnnotations()`），投影据此回写 `view_name`；缺省视图名不产生注解，直绘图型不会多画标题。`figure-baseline-harness.ts` 新增 `loadCaseInput()` 与 `replayCaseWithInput()`：重建输入复用原工具装配、连续两次确定性检查、值／错误／aux／文件摘要与字节比较。新增 `figure-pdir-roundtrip.spec.ts` 26 项：19 个可编译 corpus 用例逐字节一致（含 panels、家族续号、Graphviz CLI、文字转路径、结构三视图、剖切来源与 structure／section 两个非法输入的同一错误码和诊断）；`vector-sequence-invalid`（未知消息端点）与 `dot-raw-invalid`（DOT 外部文件引用）被 PDIR 契约在编译期拒绝，记 `not_applicable`，旧通路错误码与诊断仍由 baseline 回放覆盖；另有用例证明投影随 PDIR 变异变化、缺省视图名不下发、白名单拒绝语义键、两个编译期拒绝是唯一例外。六个 PDIR 用例文件 94 项通过、2 项跳过，`src/figure/pdir` 定向覆盖率 100%；`patent-tools` 全包 3229 项通过、6 项跳过；`typecheck` 5/5、`build:artifacts` 8/8、`build:check` 2/2、`hygiene` 32/32、oxlint 0、`verify-export-jsdoc` 与 `git diff --check` 通过 |
| M1-6 | 期望清单投影与标号对齐 | `projectExpectation(pdir, figureNumber)` | M1-4 | 已完成（2026-12-05）：`patent-core/src/figure/expectation.ts` 定义 `FigureExpectationManifest` 纯类型；`patent-tools/src/figure/pdir/expectation.ts` 的 `projectExpectation()` 只读 PDIR-S，按图引用顺序投影组件、关系、图注与评估问题，`refNumber` 直接取组件 `numeral`（缺省为空串），标号表经 `compilePdir` 对齐后进入清单；escape hatch 标 `unavailable`，带 `unsupported`／`missing-capability`／`invalid-input` 事项标 `partial`，其余 `complete`；不设 `LegacyExpectation` 或独立提取器。同时导出 `figureTypeRef()`、`caseSemanticDigest()`、`figureSourceDigest()`：前者取插件 id、版本与载荷 schema 的 canonical 摘要；案件摘要排除 `semanticConfirmation` 后覆盖整案 PDIR-S；单图摘要覆盖图型、载荷、已带完整摘要的来源引用与按 `componentId` 排序的标号，图号、图 id、输出路径与索引时间不进入摘要。`figureSourceDigest` 只绑定 PDIR 已有的 `SourceContentRef`；结构线稿与剖视的文件内容绑定留给来源完整性阶段补齐。新增 `figure-pdir-expectation.spec.ts` 19 项：组件／关系／图注投影、标号表对齐、多图隔离、未知图号、escape hatch、结构性问题、未登记组件与关系、摘要稳定性、审批字段排除、标号／图注／来源变化、图号与 id 独立性、重复来源去重与冲突拒绝、`typeRef` 旧名解析。`src/figure/pdir/expectation.ts` 定向覆盖率 100%；七个 PDIR 用例文件 114 项通过、2 项跳过；`patent-tools` 全包 3248 项通过、6 项跳过；`typecheck` 5/5、`build` 10/10、`hygiene` 32/32、oxlint 0、`verify-export-jsdoc` 与 `git diff --check` 通过 |
| M1-7 | 影子 artifact v2 | `src/figure/artifact.ts` | M1-4、M0-6 | 已完成（2026-12-05）：`patent-tools/src/figure/artifact.ts` 新增 `buildDrawingArtifactV2()`、`isShadowDrawingArtifact()`、`drawingArtifactRef()`、`assertDrawingArtifactV2()`、`serializeDrawingArtifactV2()` 与 `DrawingArtifactV2BuildInput`。构造器只接受 PDIR 快照与外部体例／环境／配置／交付链，`caseId`、`figureId`、`figureNumber` 与 `typeRef` 全部由 PDIR 派生，三份语义摘要不接受调用方代填；`artifactDigest` 按总方案覆盖 `caseSourceDigest`、`caseSemanticDigest`、`figureSourceDigest`、`typeRef`、`styleRef`、`configDigest`、`environmentDigest`、渲染器与后处理器、`ruleVersion` 与完整 `pdir`，不覆盖 `chain`；`artifactRef` 对完整 artifact 计算，`chain` 变化只改引用。`patent-core` 新增 `recomputeDrawingArtifactDigest()`，`FigureArtifactError` 增加 `digest-mismatch` 分类；`caseSourceDigest()` 加入 `pdir/expectation.ts`，对 `document.sources` 去重、按 `ref` 排序并拒绝同引用摘要冲突。缺少 `semanticConfirmation` 时 `isShadowDrawingArtifact()` 为 true，M1 不生成验收记录或交付审批；该字段存在也不等于审批可信，正式门禁仍由后续审批 receipt 与重算检查实施。新增 `figure-artifact-v2.spec.ts` 13 项：完整实例化、字节稳定与无时间戳、chain 只改引用、多图快照选择、缺失图 id、几何与证据引用、影子状态、来源摘要排序／去重／冲突、标号变化、`pdir` 进入摘要、身份与摘要篡改、哈希格式拒绝、legacy 版本拒绝。`artifact.ts` 与 `expectation.ts` 在全包测试下定向覆盖率 100%；`patent-tools` 全包 3261 项通过、6 项跳过；`typecheck` 5/5、`build` 10/10、`hygiene` 32/32、oxlint 0、`verify-export-jsdoc` 与 `git diff --check` 通过 |
| M1-8 | 往返与摘要用例 | 各图型 `pdir-*.spec.ts`、`figure-baseline.spec.ts` | M1-1 至 M1-7 | 已完成（2026-12-05）：新增 `figure-pdir-digest.spec.ts` 5 项。corpus 19 个可编译用例各重复编译两次，`canonicalJson`、`caseSourceDigest`、`caseSemanticDigest` 与逐图 `figureSourceDigest` 完全一致，两个非法输入仍只在编译期被 PDIR 契约拒绝；`software.state`、`software.sequence`、`appearance.view`、`dot.raw`、`template.generic` 五个 corpus 未覆盖图型单独重复编译，摘要同样稳定；合并 corpus 与内联输入后覆盖全部 12 个登记图型，与 `PDIR_FIGURE_PLUGINS` 逐一对应。对全部图型各构造两次 v2 影子制品，`artifactDigest`、`artifactRef` 与序列化文本一致。标号表索引只改 `updatedAt` 时，载入的分配不变，案件／单图摘要与 `artifactRef` 均不变；改标号后 `caseSemanticDigest` 变化，证明摘要消费的是分配而非索引时间戳。覆盖矩阵用例 6 项继续通过（每个现行字段有目标、默认值与顺序策略，无 `unmapped`）。四个相关用例文件 56 项通过、2 项跳过；`typecheck` 5/5、oxlint 0、`git diff --check` 通过 |
| M1-9 | 升级指南与文档 | `docs/upgrade-guide/`、`docs/subsystems/patent-figures.md` | M1-7 | 已完成（2026-12-05）：新增 `docs/upgrade-guide/v0.2.3-alpha.3/patent-figure-shadow-artifact/{guide.md,guide.zh.md,guide.i18n.yaml}`，写明 v2 制品在本版本是影子记录：`isShadowDrawingArtifact` 在缺 `semanticConfirmation` 时为 true，字段存在不等于审批；没有生成工具写 v2，`verify_patent_figure` 与验收读取器以 `artifact-version-unsupported` 拒绝，`figure-acceptance.json` 保持版本 1；迁移要求 v2 不进入 `artifacts/`、不作为 `artifact_ref`、不写进验收文件，确认方式是同一输入两次编译摘要相同且 v2 被交付读取器拒绝。`docs/subsystems/patent-figures.md` 与中文版新增「PDIR shadow stage／PDIR 影子阶段」一节，并在相关页面加入指南链接；`packages/patent/patent-tools/README.md` 与中文版在入口说明中列出 `compilePdir`、`projectPdirInput`、`projectExpectation`、`buildDrawingArtifactV2` 及 v2 仅用于复核的限制。同步把 `verification.ts` 与 `acceptance-reader.ts` 中「v2 由 M1 接入」的过时诊断改为「影子制品不得交付／尚无交付读取器」。`docs/TECH_DEBT.md` 补两项 >800 行裁定（`pdir/electrical-mechanical.ts` 1001 行、`patent-core/src/index.ts` 803 行），计数 `structure.large-files` 113 → **115**、`structure.patent-large-files` 14 → **16**。验证：`pnpm run test:docs` 30/30；`verify-upgrade-guides`、`verify-translation-pairing`（2038 对）、`verify-md-links`（4268 个文件）、`verify-doc-budgets` 与 `verify-tech-debt-counters` 通过；两个受诊断改动影响的用例文件 18 项通过；`typecheck` 5/5、oxlint 0 |

### 2.7 M2 语义与规划

| ID | 任务 | 主要改动面 | 依赖 | 完成定义（可观测） |
| --- | --- | --- | --- | --- |
| M2-1 | 复用章节切分抽取部件与关系 | `patent-core/src/draft/assemble-disclosure.ts`、新增 `src/figure/semantics/extract.ts` | M1 | 已完成（2026-12-05）：把 `sectionBodies` 从 `patent-tools/src/tool/spec-placeholder.ts` 移到 `patent-core/src/draft/sections.ts`，返回项新增 `partId`，`spec-placeholder.ts` 只再导出；`assemble-disclosure.ts` 导出 `specPartOfHeading()` 供标题到五部分 id 的单一映射。`figure-marks.ts` 新增 `extractNameNumeralPairMatches()`，返回按原文偏移排序的名称/标号对，旧 `extractNameNumeralPairs()` 行为不变。新增 `patent-tools/src/figure/semantics/extract.ts` 的 `extractFigureSemantics()`：按 `SPEC_PART_ORDER` 顺序扫描 `sectionBodies` 段落与分句，部件按标号去重并合并跨章节证据；关系只在同一分句恰好解析出两个不同部件且命中一个关系动词时生成，动词按具体优先（`电连接` 先于 `连接`、`转动连接` 先于 `转动`），对称关系把标号排序后合并反向表述。每个 Component／Relation 都带 `source: 'specification'` 的 `EvidenceRef`（原文分句、`章节#段落`、全文摘要与 `SourceContentRef`）；无章节、无标号与标号同名冲突写成 `PdirIssue.unsupported`（blocking），不生成无证据对象。新增 `figure-semantics-extract.spec.ts` 14 项覆盖顺序、证据、关系优先级、对称合并、三部件不猜测、冲突、空章节与空标号、空段落与重复证据、偏移排序与标题映射。定向覆盖率 `extract.ts`、`sections.ts`、`figure-marks.ts`、`spec-placeholder.ts`、`assemble-disclosure.ts` 均为 100%；`patent-core` 与 `patent-tools` 全包 5363 项通过、6 项跳过；`typecheck` 5/5、`build` 10/10、`hygiene` 32/32、oxlint 0；`SpecSectionBody` 在核心入口标 `@public`（`verify-patent-core-exports`） |
| M2-2 | 来源完整性检查 | 新增 `src/figure/evidence/source-integrity.ts` | M2-1 | 已完成（2026-12-05）：新增 `verifyEvidenceSource()` 与 `SourceContentReader`。按 `sourceContent` 重读正文并重算完整 SHA-256，分别核对 `sourceContent.sha256` 与 `documentDigest`；`quote` 须逐字存在；`specification`／`claims`／`abstract` 的 `章节#序号`（标题下非空块序号）或 `[0012]` 定位必须解析，且片段须落在该段内；`drawing`／`cad-model` 的 `locator` 须在内容中逐字出现；`user-confirmed` 只核对内容与片段。无读取器记 `not_assessed`（`reader-absent`）；读不到内容、摘要／片段／定位不符记 `failed`；全部满足记 `passed`。抽取侧段落编号下沉为 `semantics/paragraphs.ts` 的 `specificationParagraphs()`，抽取与复核对同一标题的编号一致。同一切片把 M2-1 的 `documentDigest` 从 canonical JSON 摘要改为原文 `sha256Hex`，与 `sourceContent.sha256` 及既有 `inputContent` 口径一致。新增 `figure-source-integrity.spec.ts` 19 项；`source-integrity.ts`、`extract.ts`、`paragraphs.ts` 逐文件覆盖率 100%；`patent-tools` 与 `patent-core` 5382 项通过、6 项跳过；`typecheck` 5/5、`lint` 0、`verify-tech-debt-counters` 通过 |
| M2-3 | 逐对象证据评估进验收 | `patent-core/src/figure/acceptance.ts`、`src/figure/evidence/` | M2-2 | 已完成（2026-12-05）：`patent-core/src/figure/acceptance.ts` 新增 `evidenceDigest()`，对排除 `confirmationReceiptRef` 的 canonical 证据计算完整 SHA-256，并从核心与 tools 入口导出。新增 `patent-tools/src/figure/evidence/check.ts` 的 `buildEvidenceCheck()`：按部件、关系、图号排序的视图与标注收集对象，每条证据写入 `evidenceDigest`、`sourceIntegrity`（复用 M2-2）、`semanticSupport` 与可选 `approvalReceiptRef`；语义结论只接受注入的 `EvidenceSemanticAssessor`，未注入记 `not_assessed`。来源失败与语义拒绝产生 `blocking` 发现，来源未评估、语义待定与对象缺证据记 `assessmentIssues`；空 PDIR 为 `not_applicable`，全部完成为 `passed`。报告即验收记录的 `checks.evidenceCheck`，验收写盘与成文重算共用同一构造；v2 交付读取器仍按 M4 接线。新增 `figure-evidence-check.spec.ts` 11 项；`check.ts` 逐文件覆盖率 100%；`patent-tools` 与 `patent-core` 5393 项通过、6 项跳过；`typecheck` 5/5、`lint` 0、`build` 10/10、`hygiene` 32/32、`test:docs` 30/30、`verify-export-jsdoc` 与 `git diff --check` 通过 |
| M2-4 | 图型注册表与旧名别名 | 新增 `src/figure/registry.ts` | M1 | 已完成（2026-12-05）：新增 `registry.ts`，规范 id 直接来自 `DRAWING_TYPE_IDS`（13 个），11 个旧工具名登记为别名；`resolveDrawingType()` 是纯函数并返回 `{ ok, type }` 或 `{ ok: false, code }`，未知名为 `unknown-type`，`planning: true` 时 `dot.raw`／`template.generic` 报 `escape-hatch`。`listDrawingTypes()` 按 id 的 UTF-16 码元升序返回新数组，规划模式排除两项 escape hatch。`DRAWING_TYPE_REGISTRY_VERSION = 1`；`DrawingTypeRef` 增加 `registryVersion`，`figureTypeRef()` 写入该字段并把版本计入 `typeRef.digest`。`pdir/compile.ts` 删除本地别名表，改由注册表解析；`mechanical.assembly` 等尚无编译插件的图型仍在插件查找处按 `PdirCompileError` 拒绝。新增 `figure-registry.spec.ts` 17 项；`registry.ts` 逐文件覆盖率 100%；四个专利包 6048 项通过、6 项跳过；`typecheck` 5/5、`lint` 0、`build` 10/10、`hygiene` 32/32、`test:docs` 30/30、`verify-export-jsdoc` 与 `git diff --check` 通过 |
| M2-5 | FigurePlan 与规划审批 | 新增 `src/figure/plan.ts`、`record_figure_review` | M2-4、T1b-4 | 已完成（2026-12-05）：新增 `plan.ts`。`FigurePlan` 只含版本、案件、申请类型、规划项与排除项；`planDigest` 对排除 `planDigest` 与 `approvalReceiptRef` 的 canonical 规划计算，追加审批引用不改变摘要。`readFigurePlanDraft()` 拒绝自带摘要或回执、空目的／空依据／空排除理由、重复或非正图号、旧图型名与 escape hatch、未知字段；`readFigurePlan()` 重算摘要并校验回执引用；`createFigurePlan()` 签发带一致摘要的规划。`record_figure_review` 的 `figure-plan` scope 改为直接接收 `plan`，工具校验后计算并返回 `plan_digest`，单独 `plan_digest` 与自带摘要都被拒绝；审批提示列出图号、图型、目的与排除理由，并明确规划审批不等于语义获批。`acceptance_out` 只允许 `figure-delivery`，规划、语义与证据审批都拒绝回填单图验收记录。新增 `figure-plan.spec.ts` 16 项与审批工具 19 项（缺 agent、审批异常、取消／never／unavailable、跨 scope 摘要、空排除、回执回填与回执读取失败）；`plan.ts` 与 `record-figure-review.ts` 逐文件覆盖率 100%；`packages/patent` 8924 项通过、6 项跳过；`typecheck` 5/5、`lint` 0 错误、`build` 10/10、`hygiene` 32/32、`test:docs` 30/30、`verify-tool-catalog`、`verify-export-jsdoc`、`verify-tech-debt-counters` 与 `git diff --check` 通过；`patent-oa-response` 会话快照回放通过。README、子系统文档、升级指南与工具目录同步，四份双语配对已重录 |
| M2-6 | 语义审批门禁 | `src/figure/semantics/approval.ts`、工具执行路径 | M2-5 | 已完成（2026-12-05）：新增 `semantics/approval.ts`。`verifySemanticApproval()` 按 `caseSemanticDigest` 调用注入的 `ApprovalReceiptVerifier`，scope 固定 `figure-semantic`，并拒绝提供方回传的另一引用；`approveSemanticPdir()` 校验后把确认写入新的 PDIR，已有确认不同则报 `confirmation-conflict`，不静默覆盖；`assertSemanticApproved()` 供渲染前检查缺少确认、引用格式与摘要过期。制品入口新增 `buildApprovedDrawingArtifactV2()`：未通过宿主校验不产生制品，通过后不再标记为影子；`buildDrawingArtifactV2()` 与 `assertDrawingArtifactV2()` 同时拒绝过期或格式错误的 `semanticConfirmation`。按已确认范围，本期门禁落在 PDIR 制品入口；M3 渲染器在出图前调用 `assertSemanticApproved`。新增 `figure-semantic-approval.spec.ts` 12 项（验证请求绑定、确认写入不改输入、非法引用、提供方拒绝、回传引用不一致、幂等与冲突、过期确认、非影子制品、未审批仍为影子、错误不产生制品）；更新两处确认夹具为完整引用。`approval.ts` 定向覆盖率 100%，`artifact.ts` 在全包测试下 100%；`packages/patent` 8936 项通过、6 项跳过；`typecheck` 5/5、`lint` 0 错误、`build` 10/10、`hygiene` 32/32、`test:docs` 30/30、`verify-export-jsdoc`、`verify-tech-debt-counters` 与 `git diff --check` 通过；README、子系统文档与影子制品升级指南同步并重录配对 |
| M2-7 | 按输入通路强制证据 | `src/figure/evidence/enforce.ts`、`figurePlanning` 开关 | M2-3、M2-6 | 已完成（2026-12-05）：新增 `evidence/enforce.ts`。`enforceFigureEvidence()` 按 `Config.figurePlanning` 解析通路：`legacy` 把缺证据、来源失败、语义未批与 PDIR 事项一律降为 `advisory`，全部对象进入 `renderable`；`ir` 把同样的缺口升为 `blocking`，受影响对象进入 `blocked`，缺 `semanticConfirmation` 或逐对象证据检查时 `renderable` 为空。阻断事项按 `componentId`／`relationId`／`figureId` 定位，未定位时阻断全部；对象遍历复用 `listEvidenceObjects()`，阻断与放行顺序与 PDIR 遍历一致。语义审批新增非抛错的 `findSemanticApprovalProblem()`，与 `assertSemanticApproved()` 共用同一套检查。`Config.figurePlanning` 取 `'legacy'`（缺省）／`'ir'`。新增 `figure-evidence-enforce.spec.ts` 18 项与 Config 2 项；`enforce.ts`、`approval.ts` 定向覆盖率 100%；`packages/patent` 8956 项通过、6 项跳过；`typecheck` 5/5、`lint` 0、`build` 10/10、`hygiene` 32/32、`test:docs` 30/30、`doc-sync` 53/53、`verify-config-catalog`、`verify-export-jsdoc`、`verify-tech-debt-counters`、`verify-tool-catalog` 与 `git diff --check` 通过；README、子系统文档与影子制品升级指南同步并重录配对 |
| M2-8 | 申请类型规则裁剪 | 类型注册表、`PatentType` | M2-4 | 已完成（2026-12-05）：`registry.ts` 新增申请类型规则裁剪。`APPLICATION_TYPES` 只含 `invention`／`utility_model`，`isApplicationType()` 作为 JSON 边界判定；`drawingRuleSet()`／`figureRuleVerdict()` 按类型返回 `FigureRuleId`（`figure-photo`、`figure-plot-only`、`figure-shape-structure`）的 `allowed`／`advisory`／`blocking` 结论：发明分别为 advisory／allowed／advisory，实用新型三项均 blocking。交付复核的 `figure-photo` 级别改由注册表给出，`FigurePlan` 的 applicationType 校验改用 `isApplicationType()`；`PatentType` 保持两值，未加入外观设计。`DRAWING_TYPE_REGISTRY_VERSION` 升为 2，版本进入 `typeRef`。`figure-registry.spec.ts` 新增 4 项；`registry.ts`、`delivery-review.ts` 定向覆盖率 100%；`packages/patent` 8960 项通过、6 项跳过；`typecheck` 5/5、`lint` 0、`build` 10/10、`hygiene` 32/32、`test:docs` 30/30、`doc-sync` 53/53、`verify-export-jsdoc`、`verify-tech-debt-counters`、`verify-tool-catalog`、`verify-config-catalog` 与 `git diff --check` 通过；README、子系统文档与影子制品升级指南同步并重录配对 |
| M2-9 | 语义、证据与注册表用例 | 新增 `figure-evidence.spec.ts`；注册表用例并入既有 `figure-registry.spec.ts` | M2-1 至 M2-8 | 已完成（2026-12-05）：新增 `figure-evidence.spec.ts` 2 项跨模块用例。第一项从真实说明书抽出「壳体1与底座2固定连接」，再把这句真实原文改挂到壳体1与电机3的关系上：`buildEvidenceCheck` 对该关系的 `sourceIntegrity` 仍为 `passed`，但 `caseSemanticDigest` 变化使 `findSemanticApprovalProblem` 返回 `digest-mismatch`、`assertSemanticApproved` 抛错；`figurePlanning: ir` 下 `renderable` 为空、`blocked` 覆盖全部对象。第二项用 `createApprovalReceiptVerifier` 校验绑定 `case-a + evidenceDigest` 的 `evidence-confirmation` receipt：同案同摘要通过，换 `case-b` 报 `case-mismatch`，同案换证据摘要报 `digest-mismatch`；把该回执交给 `buildEvidenceCheck` 的语义评估时对象记 `sourceIntegrity: passed`、`semanticSupport: rejected`，整体 `failed`。旧名解析已在 `figure-registry.spec.ts` 覆盖，未另建 `drawing-type-registry.spec.ts` 以避免同一注册表事实两处维护；补 11 项「旧名经 `figureTypeRef` 归一为规范 id 与当前注册表版本」，该文件共 32 项。反向验证：临时停用语义摘要比较后第一项失败，临时停用 receipt 的 `caseId` 比较后第二项失败；两处恢复后 34 项聚焦用例通过。`packages/patent` 8973 项通过、6 项跳过；`typecheck` 5/5、`hygiene` 32/32、oxlint 0 错误、`git diff --check` 通过 |

### 2.8 M3 布局求解

| ID | 任务 | 主要改动面 | 依赖 | 完成定义（可观测） |
| --- | --- | --- | --- | --- |
| M3-1 | Solver 核心与 PDIR-G 合同 | 新增 `src/figure/solver/` | M1 | 已完成（2026-12-05）：新增 `solver/contracts.ts`、`validate.ts`、`solve.ts` 与入口 `index.ts`。`solveFigure(pdir, figureId, provider)` 是 `PdirGeometry` 的唯一构造入口：先确认图存在、提供方 `typeId` 与图一致、`assertSemanticApproved` 通过，再运行提供方的纯布局并校验。校验覆盖正有限画布、非空图元、图元 id 唯一、owner id 非空且在本图登记（component／relation／view／figure／annotation 五类）、视图内图元必须有本图视图、视图 owner 的 `viewId` 等于自身、图 owner 等于本图且不带 `viewId`、标注图元与标注目标的视图或图一致、坐标与半径有限且半径为正、路径与文字非空、锚点 id 非空且 `view + component + anchor` 三元组唯一、锚点视图与部件在本图登记。输出保留提供方的毫米图元、五类 owner 与逐视图 anchors，携带结构化 shape 与 `AppearanceRef`，不产生 SVG 文本；`figure/index.ts` 导出 `solveFigure`、`assertFigureLayout`、`FigureSolverError` 及合同类型。本切片只落核心合同，尚无产品图型提供方；`figureLayoutSolver` 开关随 M3-2 的渲染器接线加入。新增 `figure-solver.spec.ts` 35 项，四个源文件逐文件覆盖率 100%（入口为重导出，无语句）；`packages/patent` 9008 项通过、6 项跳过；`typecheck` 5/5、`build` 10/10、`hygiene` 32/32、`test:docs` 30/30、`doc-sync` 53/53、oxlint 0 错误、`verify-export-jsdoc`、`git diff --check` 通过。反向验证：临时删除 `assertFigureLayout` 调用后 30 项失败，恢复后 35 项通过。README 双语与子系统文档双语同步并重录配对 |
| M3-2 | 直绘图型迁入 Solver | 电路、曲线、剖视、时序、外观 | M3-1 | 已完成（2026-12-05）：新增 `src/figure/vector-layout.ts` 作为五类直绘图的毫米布局中间层，图元只描述几何与样式片段，`renderVectorLayout()` 负责旧 SVG 序列化；电路、曲线、剖视、时序、外观的 `build*Diagram` 改为「布局 + 序列化」，现有 SVG 输出逐字节不变（电路符号内部片段用 `inline` 容器保持无换行拼接，纵向符号用旋转组）。新增 `src/figure/solver/providers/`：五类 `FigureLayoutProvider` 从 PDIR-S 载荷与案件级组件/关系/标注重建图型输入，附属到共用布局函数，再由 `toFigureLayout()` 映射为 PDIR-G；电路符号与走线归部件/关系，剖视轮廓与剖面线归部件、图级标号归标注，时序参与者与消息归部件/关系，曲线轴刻度与数据归图级，外观单元格与视图名归视图，视图外部片段只记录落版外框。`layoutProviderFor(typeId)` 按规范 id 解析，`VECTOR_LAYOUT_PROVIDERS` 为五类注册表。等价用例 `figure-solver-providers.spec.ts` 19 项：编译旧 JSON → 语义审批 → 求解，画布尺寸零容差相等，旧 SVG 的线段/圆/路径/文字计数与 PDIR-G 逐项相等，矩形/多边形/折线统一落为折线；另覆盖纵向电感旋转路径、未审批拒绝、owner 越界、缺关系/缺零件轮廓/缺参与者/缺消息文字/外观来源或名称不符等失败路径，以及五类归属与锚点断言。`vector-layout.ts`、`solver/**` 定向覆盖率 100%；`packages/patent` 9027 项通过、6 项跳过。`figureLayoutSolver` 开关本切片未加：工具层尚无消费 PDIR-G 的渲染入口，开关随 M3-3 的渲染器接线加入；旧 SVG 通路保持默认，回滚即为删除提供方与布局中间层。README 双语与子系统文档双语同步并重录配对 |
| M3-3 | Graphviz 图型坐标收口 | DOT/流程图/状态图/框图/层级图 | M3-1 | 已完成（2026-12-05）：新增 `figure/graphviz-layout.ts` 解析 Graphviz `json` 绘制指令，读取 `bb`、节点/边、多边形/开口折线/椭圆/贝塞尔/文字，保留点单位与 y 轴向上；未知指令（颜色、线型、字体、填充）忽略，已知指令缺字段或类型不符 fail loud。新增 `figure/solver/providers/graphviz-dot.ts` 从 PDIR-S 重建同一份 DOT：流程图、状态图、框图按 payload 顺序还原符号与关系标签，层级图按组件 `parent` 还原树，显式标号、字体与字号进入构造器；父组件越界或循环使部分组件无法从根到达时失败。新增 `figure/solver/providers/graphviz.ts` 把节点轮廓、圆/椭圆、圆角框与圆柱贝塞尔、箭头、文字基线从点换算为毫米并翻转 y 轴，节点归部件、边归关系、节点中心登记为逐视图锚点；点坐标取文字框左边缘，`closed` 由几何类型表达。四类来源登记为 `GRAPHVIZ_LAYOUT_SOURCES`，`graphvizLayoutSourceFor(typeId)` 解析；模板与原始 DOT 没有组件语义，保持不透明通路。新增 `figure/solver/graphviz.ts` 的 `solveGraphvizFigure(pdir, figureId, options, render)`：语义审批 → 重建 DOT → 注入的 `json` 渲染器 → 解析 → 回写 → `solveFigure()` 统一校验，失败不产生部分几何。`figure-solver-graphviz.spec.ts` 21 项：同一 DOT 的 json 布局与 SVG 节点多边形逐点一致（0.01 pt，SVG 重复首点按 `closed` 归一）、画布与 `bb` 同值、四类图型的 owner/锚点/形状、初态与双圆终态、圆角框与圆柱贝塞尔、并行边各绑定一条关系、左右对齐文字、短贝塞尔退化为折线，以及非 JSON/非对象/非法 bb/非法节点与边/未登记组件与关系/图外父组件/渲染与解析失败的边界。四个新源文件逐文件覆盖率 100%；`packages/patent` 9048 项通过、6 项跳过。`figureLayoutSolver` 开关本切片仍未加入：LeaderSolver（M3-4）尚未消费 PDIR-G，工具层也没有 PDIR-S 入口；开关随 M3-4 的引线求解接线与 M4 的证据供给加入，旧 SVG 通路保持默认。回滚为删除布局解析器、两个 provider 文件、求解入口及其导出。README 双语与子系统文档双语同步并重录配对 |
| M3-4 | LeaderSolver 唯一化 | 新增 `src/figure/solver/leader.ts`、删除旧放置分支 | M3-1 | 已完成（2026-12-05）：新增 `figure/solver/leader.ts`，把标号落点、引线候选、逐级外推、碰撞判定与放置顺序收敛为唯一实现；`figure/leader-line.ts` 删除原放置函数，只解析节点组与边占用、调用 `solveLeaderPlacements` 并序列化结果。目标以调用方给出的 `groupId` 关联标号与引线；求解器拒绝空或重复的组 id，放置结果让两个图元共用同一 id，SVG 通路据此写 `data-annotation-id`。`figure-solver-leader.spec.ts` 17 项：斜向与正交顺序、角点锚点、外推、线条避让、净距、`no-space`、两阶段的 `anchor-unavailable`、椭圆、组身份与重复拒绝、文字框度量。`leader-line.ts` 1323 → 985 行、新文件 662 行，两文件定向覆盖率 100%；`packages/patent` 9065 项通过、6 项跳过。放置按调用方单位计算（PDIR-G 用毫米、SVG 适配器用用户单位）；PDIR-G 的标号/引线图元输出与 `figureLayoutSolver` 开关随 M3-5/M4 的渲染器接线加入，旧 SVG 通路保持默认。回滚为恢复 `leader-line.ts` 的原放置函数并删除新模块 |
| M3-5 | 逐视图锚点与 FreeCAD 可见性 | `src/figure/solver/anchors.ts`、FreeCAD 适配器 | M3-1 | 已完成（2026-12-05）：新增 `figure/solver/anchors.ts`，由视图、部件与候选序号派生 anchorId，`buildViewAnchors` 保留每个候选的观测值（缺省记 `not_assessed`），`selectVisibleAnchor` 只在同一视图与部件内取第一个可见锚点，没有可见候选即返回 `not_assessed`，不复用遮挡点。`providers/common.ts` 的直绘锚点改用同一 id 派生，同一部件在两个视图得到不同身份。新增 `figure/solver/providers/freecad.ts`，把结构 manifest 的逐视图锚点映射为 PDIR-G：视图名与零件下标必须已登记，`model: null`、越界下标或非法 `point2d` 均 fail loud；每个视图独立生成 id 与可见性，不从其他视图读取结论。`figure-solver-anchors.spec.ts` 13 项：跨视图身份、候选编号、缺省观测、遮挡换点、无可见候选、跨部件隔离、manifest 双视图、同部件多件号、来源透传、空锚点视图与四类映射错误。两个新文件定向覆盖率 100%；求解器与 FreeCAD 相关 163 项通过；`typecheck` 5/5、`lint` 0、`build` 10/10、`hygiene` 32/32、`test:docs` 30/30、`doc-sync` 53/53；README 双语与子系统文档双语同步并重录配对。`duplication` 仍报告 4 个前序切片遗留克隆，本轮两个新文件不参与任何克隆对。自动锚点仍由 FreeCAD 脚本在首个视图选点一次，逐视图候选生成与 PDIR-G 生产接线随 M4 的证据供给加入；本切片只提供按视图解析与选择的合同。回滚为删除两个新文件并恢复 `providers/common.ts` 的旧 id 拼接 |
| M3-6 | 端子按材料区域求解 | `src/figure/solver/terminal.ts`、`svg-emitter`、Graphviz 后处理、FreeCAD | M3-1、M0-5 | 已完成（2026-12-06）：薄壁阈值经确认冻结为 3.0 毫米，写入 `MECHANICAL_TERMINAL_RULE`。新增 `figure/solver/terminal.ts`（**482** 行），按涂黑→薄壁→图型默认的顺序选型，图型无规则时用体例 `fallback`；内部点按两倍最近边界距离测厚，边界点沿内法向量投射到对侧边界。圆点要求落在材料上且不在空腔内；箭头尖要求落在材料上、箭尾离开材料；两者都避开其它零件轮廓与标号文字框；越轮廓、落空腔、反向箭头分别返回稳定失败类别。`section-diagram.ts` 在直绘通路输出实心圆/箭头并写 `data-dsh-role="terminal"`，端子失败转成生成警告；FreeCAD 结构脚本按 `mechanical.structure` 默认规则画圆点，端子样式与尺寸进入 payload；渲染复核把端子排除在线条角度、贯穿、净距与轮廓叠压之外。四类 Graphviz 图型的端子规则均为 `none`，无需后处理；非 none 的机械图型已绑定直绘/FreeCAD 通路。剖视输入目前没有涂黑填充字段，生产剖面按 `blackened: false` 处理；`blackened → arrow` 由 `figure-terminal.spec.ts` 直接覆盖，待填充输入接入。`figure-terminal.spec.ts` 25 项覆盖选型、厚度、空腔、越界、压轮廓、压标号、反向箭头与输入校验；剖视集成 7 项、FreeCAD 脚本 1 项。`packages/patent-tools` 3543 项通过、6 项跳过；`terminal.ts`、`section-diagram.ts`、`geometry.ts`、`freecad-structure-script.ts`、`render-check-findings.ts`、`render-check-scan.ts`、`vector-figure-build.ts`、`drawing-style.ts`、`drawing-type.ts` 定向覆盖率 100%；附图基准与 D12 快照已按新产物重录；`typecheck` 5/5、`lint` 0、`build` 10/10、`hygiene` 32/32、`test:docs` 30/30、`doc-sync` 53/53。`duplication` 仍报告 4 个前序切片遗留克隆，本轮文件不参与任何克隆对。回滚为删除 `terminal.ts`、恢复 `section-diagram.ts` 的端子输出与 FreeCAD payload/摘要快照 |
| M3-7 | 纸面净距下限 | `src/figure/submission-sheet.ts`、验收记录 | M3-4、T3-2 | 已完成（2026-12-06）：`submission-sheet.ts` 新增 `judgePaperLabelGaps()` 与 `layoutArtifact()`；`FigureSheetInput`／`AbstractFigureInput` 接受 `paperGapMinMm`，主附图低于下限返回 `failed`（发现 `blocking`），摘要附图返回 `advisory` 且状态保持 `passed`；未设置下限只报告，没有任何量测返回 `not_assessed`。两个版式各返回落版 SVG 的完整 SHA-256，同一源图用于拼版页与摘要附图时 `layoutArtifact.sha256` 不同。`acceptance.ts` 的 `buildLegacyFigureChecks()` 接受 `PaperGapCheck` 并写入 `annotationCheck`：主附图的阻断发现记 `failed`，摘要附图与无量测保持 `not_assessed`；标注几何、关联与锚点仍未评估。新增 5 项拼版／摘要用例与 1 项验收映射用例；`submission-sheet.ts`、`acceptance.ts` 定向覆盖率 100%；`packages/patent-tools` 3549 项通过、6 项跳过；`typecheck` 5/5、`lint` 0、`build` 10/10、`hygiene` 32/32、`test:docs` 30/30、`doc-sync` 53/53、`verify-export-jsdoc` 与 `git diff --check` 通过；`duplication` 仍只报告 4 个前序切片遗留克隆。 |
| M3-8 | 删除 T2/T3 临时几何路径 | T2/T3 的 `@legacy` 代码 | M3-2 至 M3-7 | 已完成（2026-12-06）：渲染复核的标号净距改为按 `data-annotation-id` 配对引线与标号，组内取最近文字，删除「最近文字」猜测；`render-check-scan.ts` 在图形与文字上记录该属性，没有属性的外部 SVG 保持未量测。`leader-line.ts` 直接使用五类 `SvgIdentity`；`LegacySvgIdentity` 改名为 `SvgIdentityRecord`，只表示属性回读子集（非标注身份按 component 记录），序列化仍只有 `svg-identity.ts` 一处。`section-diagram.ts` 的重心锚点与显式起点归属是 `layoutSectionDiagram` 的唯一实现，旧 SVG 与 PDIR-G 提供方共用，删除过时的 `@legacy` 标记；`outlineAnchor` 与旧放置几何已在 M3-4 删除。新增 3 项配对用例与 1 项端点落框用例；`packages/patent-tools` 3554 项通过、6 项跳过；`render-check-scan.ts`、`render-check-findings.ts`、`leader-line.ts`、`svg-identity.ts`、`svg-identity-metadata.ts`、`vector-figure.ts`、`section-diagram.ts` 定向覆盖率 100%。 |
| M3-9 | 渲染器无坐标决策检查 | 新增脚本或单测 | M3-1 | 已完成（2026-12-06）：新增 `scripts/verify-patent-figure-renderers.ts` 与 14 项用例，按三类 `RendererAdapterId`（`svg-emitter`、`graphviz`、`freecad-techdraw`）与共享子进程样板列出 8 个渲染器模块。门禁拒绝四类信号：导入布局或求解模块（`solver/`、`*-layout`、`*-diagram`、`vector-figure-build`、`submission-*`、`drawing-type`、`drawing-style`、`geometry-owner`）、声明页边距／字号／页面／缩放常量、对图元位置字段（`x`/`y`/`cx`/`cy`/`x1`/`y1`/`widthMm`/`heightMm` 等）做算术、就地写出数值坐标对；把已求解值读进 `fmt()` 或模板仍合法。原在 `vector-figure.ts` 的视图名页眉版式（字号、间距、居中与画布扩宽）移入 `figure/vector-view-name.ts`，`vector-figure.ts` 196 → 161 行只保留 SVG 外壳，旧 SVG 产物逐字节不变。门禁接入 `hygiene` 的共享静态组；清单文件缺失或为空即失败。反向验证：在 `vector-layout.ts` 临时追加布局常量与 `origin.x + 2` 后门禁报两处并退出 1，恢复后 8 个模块通过。`figure-vector-figure-build.spec.ts` 23 项、`figure-baseline.spec.ts` 26 项通过；`typecheck` 5/5、`lint` 0、`verify-export-jsdoc`、`verify-tech-debt-counters` 通过。 |
| M3-10 | 等价、端子、锚点用例 | 各图型规格、新增 `figure-solver.spec.ts`、`figure-terminal.spec.ts` | M3-1 至 M3-8 | 已完成（2026-12-06）：P0-6 容差表登记后，等价用例从清单读取口径：`figure-solver-providers.spec.ts` 的五类直绘图型按 `vectorMm`（1e-9 毫米）比较画布，`figure-solver-graphviz.spec.ts` 的节点坐标从 2 位小数的 0.005 毫米收紧为登记的 0.01 点（0.0035 毫米），画布仍与 json 布局同值。`figure-solver-leader.spec.ts` 的多标号分组用例新增断言：同一轮廓上两个不同 `groupId` 的标号文本框互不重叠，`groupId` 与标号逐字保留；空与重复 `groupId` 继续失败。端子六种情形由 `figure-terminal.spec.ts` 25 项覆盖：材料内部 `dot`、薄壁与涂黑 `arrow`、规则 `none`、越轮廓与落空腔、反向箭头各自断言；锚点遮挡由 `figure-solver-anchors.spec.ts` 13 项覆盖：同一部件跨视图不共享结论、遮挡时换用同一视图另一可见候选并换 id、没有可见候选返回 `not_assessed`、跨部件不顶替。`figure-tolerances.spec.ts` 6 项；全包 3561 项通过、6 项跳过；`typecheck`、`lint`、`doc-sync` 通过。 |

### 2.9 M4 审计与证据

| ID | 任务 | 主要改动面 | 依赖 | 完成定义（可观测） |
| --- | --- | --- | --- | --- |
| M4-1 | 门禁接入四态与三档 | `src/figure/render-check-gate.ts`、`render-check-findings.ts`、`figure-delivery.ts` | T1a、T2、T3 | 已完成（2026-12-06）：`render-check-findings.ts` 新增 `renderCheckReport()`，`blocking` 判 `failed`、`advisory` 不改状态、`not-measured` 记入 `assessmentIssues` 并判 `not_assessed`；`manual` 沿 `aggregateFigureStatus` 判 `not_assessed`。`RenderCheckGateResult` 增加 `status`，strict 只按 `status === 'failed'` 抛错，未量测放行生成但不计通过；`acceptance.ts` 删除本地映射并复用同一函数。新增 2 项门禁用例与 1 项验收映射用例；`packages/patent-tools` 3563 项通过、6 项跳过；`typecheck` 5/5、lint 0、`verify-export-jsdoc` 与 `git diff --check` 通过。 |
| M4-2 | 验收版本链与追加语义 | `patent-core` 验收类型、`patent-tools` 写出、`patent-filing` 追加 | T1b、M3 | 已完成（2026-12-06）：`appendArtifactChain()` 在 artifact 副本上追加交付链哈希，`artifactDigest` 不变、`artifactRef` 随内容更新，空追加与覆盖既有哈希 fail loud。`buildFigureAcceptanceFile()` 接受 `parent` 并写入文件与图记录两级 `parentRecordDigest`；`appendFigureAcceptanceVersion()` 沿用检查与人工复核结论产生新记录；`applyApprovalReceipt()` 改为产生带父指针的新版本。`assertFigureAcceptanceChain()` 逐对校验文件摘要、案件与同图号父记录，原样带入的记录保留更早父指针。旧 artifact 与旧验收对象未被修改。新增 5 项追加与链校验用例；`figure-acceptance.spec.ts` 26 项、`figure-artifact-v2.spec.ts` 14 项通过；`typecheck` 5/5、lint 0。`patent-filing` 的最终写盘与内容寻址输出由 M4-5 接线。 |
| M4-3 | 工作流 JSON 校验与原子状态 | `patent-workflow` manifest 与 atoms、`patent-tools/src/atoms/` | M4-1 | 已完成（2026-12-06）：`figure-analysis` 原子按新增 `FIGURE_ANALYSIS_JSON_SCHEMA` 校验 sub_agent 的附图分析 JSON，只接受 `figureNumber`／`usable`／`components[].refNumber`；未知字段、空标号与非法类型降级，默认 `requireAllSteps` 的工作流判未完成（`figure_analysis_parse` 进入 `degradedSteps`），不会带未校验分析继续。通用校验入口是 `figure/pdir/schema.ts` 新增的 `assertJsonMatchesSchema()`，图型 payload 的 `assertPayloadMatchesSchema()` 错误前缀不变。`figure-consistency` 的 `figure_consistency_scope` 改写 `not_assessed`／`not_applicable`；`legal-gaps` 在一个发布周期内同时读取旧拼写 `unassessed`／`not-applicable`，四态 `status` 仍优先于旧布尔。新增 3 项断言（schema 漂移、旧拼写回读、工作流未完成）；四条改动源文件定向覆盖率 100%；`patent-tools` 3572 项通过、6 项跳过；`typecheck`、`lint`、`verify-tech-debt-counters` 通过。验收 JSON 的 schema／摘要读取仍由 T1b 的 `AcceptanceArtifactReader` 负责，M4-4 接入成文重检。 |
| M4-4 | 成文重检并删除旧 JSON 通路 | `patent-filing` 能力调用、`figurePlanning` | T1b、M2、M3 | 已完成（2026-12-06）：`patent-core` 新增 `assertDrawingArtifact()` 与 `parseDrawingArtifactJson()`，校验 v2 身份、形状、来源引用、`environmentDigest` 与 `artifactDigest`；`patent-workflow` 的验收读取器按 `version` 分派 v1/v2，并对 v2 的 `geometryContent` 与 `supportingEvidence` 逐项重算摘要。`createFigureVerification` 对 v2 先做形状与摘要校验，再用 `caseSourceDigest`／`caseSemanticDigest`／`figureSourceDigest` 重算；渲染检查取与 `chain.checkedSvgSha256` 或 `deliveredSvgSha256` 一致的 SVG，证据检查用 `buildEvidenceCheck` 重读逐条来源；不可读的来源不使复核崩溃，渲染检查记 `not_assessed`，证据来源记 `failed`。`build_patent_filing` 的 `figureEvidenceGate: error` 以 `figure_evidence_rejected` 拒绝 legacy v1，并拒绝既无 `geometryContent` 又无 `supportingEvidence` 的 v2；`warning` 继续服务草稿与迁移。标注几何与分析比对仍为 `not_assessed`，正式 v2 交付还需验收写出侧评估这两项，记录在 §3.11。用例：`figure-artifact.spec.ts` 68 项、`figure-verification.spec.ts` 21 项、`artifacts-acceptance-reader.spec.ts` 8 项、`figure-evidence.spec.ts` 25 项与 `delivery-build.spec.ts` 7 项；四个 patent 包 6376 项通过、6 项跳过；`figure-artifact.ts`、`verification.ts` 与 `figure-evidence.ts` 定向覆盖率 100%。`typecheck` 5/5、`build:artifacts` 8/8、`build:check` 2/2、`lint` 0 错误、`test:docs` 30/30；README 双语、子系统文档与 `patent-figure-evidence` 升级指南同步并重录配对。 |
| M4-4a | 清理 M4-4 已知限制 | `patent-tools/src/figure/`、`verify_patent_figure`、`patent-core` legacy 解析、验收读取器 | M4-4 | 已完成（2026-12-06）：新增 `figure/pdir/geometry.ts`，按 JSON 边界校验 PDIR-G 的形状、唯一 id、锚点三元组、坐标有限性与图内引用；新增 `figure/annotation-check.ts`，逐条核对标号文字、声明锚点、引线端点归属与目标可见性，并把 PDIR-S 期望标号与图面文字做确定性比对。新增 `figure/pdir-checks.ts` 承载 v2 五项检查，验收写盘与成文复核共用同一组判据；`verify_patent_figure` 按版本分派解析，v2 记录由 `buildPdirFigureChecks` 重算标注、分析、可复现与证据检查；`createFigureVerification` 接受部署 `minFontMm`，`createFigureCapabilityProviders` 与 wiring 透传该配置。`patent-core` 的 `parseLegacyArtifactJson` 补字段形状校验，缺字段的 artifact 返回 `LegacyArtifactError` 而不是 TypeError。验收读取器补齐错误分支用例并达到逐文件 100% 覆盖；`acceptance.ts` 的写盘构造支持直接传入 v2 检查。用例：`figure-pdir-geometry.spec.ts` 10 项、`figure-annotation-check.spec.ts` 29 项、`figure-verification.spec.ts` 27 项、`figure-verify-tool.spec.ts` 27 项、`figure-acceptance.spec.ts` 30 项、`artifacts-acceptance-reader.spec.ts` 19 项；四个 patent 包 6440 项通过、6 项跳过；`figure/pdir/geometry.ts`、`annotation-check.ts`、`pdir-checks.ts`、`acceptance.ts`、`verification.ts`、`tool/verify-patent-figure.ts`、`capabilities.ts`、`acceptance-reader.ts` 与 `patent-core/src/figure/artifact.ts` 定向覆盖率 100%。`typecheck` 5/5、`lint` 0 错误、`build` 通过；README 双语、子系统文档与 `patent-figure-evidence` 升级指南同步并重录配对。 |
| M4-5 | 最终核验与内容寻址交付引用 | `verify_patent_filing`、交付清单 | M4-4 | 已完成（2026-12-06）：`FigureCapabilityProviders.deliveries` 增加交付记录器，`preview` 重算新 `drawing_artifact` 引用、`record` 写入内容寻址存储；`build_patent_filing` 接受 `delivery_pdf`，把 DOCX、交付记录与可选 PDF 摘要追加到 artifact 链并报告 `figureDeliveryRef`／`figureDeliveryManifestSha256`；`verify_patent_filing` 重算同一引用、核对同目录 PDF 与交付记录，报告 `deliveryArtifactRef`／`deliveryManifestSha256`／`pdfSha256`，`error` 门禁下缺少记录器为 `setup_required`。`figure-delivery-recorder.spec.ts` 覆盖 preview/record、幂等、PDF 与链冲突；`delivery-build.spec.ts` 覆盖 PDF 入链、替换 PDF、记录器缺失与写入失败；`delivery-verification.spec.ts` 覆盖交付引用、PDF 不可读/不符与链冲突。 |
| M4-6 | 工作流证据供给进入条件 | 制图员路径、证据供给接口 | M2 | 已完成（2026-12-06）：新增 `figure/pdir/evidence-supply.ts`，按标号匹配部件、按端点与关系类别匹配关系，并把证据传播到视图与标注；新增 `preparePdirFigure`／`buildPdirFigureArtifact` 与模型面工具 `build_pdir_figure_artifact`，`prepare` 返回 `semanticDigest` 与缺口，`build` 要求证据完整、`figure-semantic` receipt 通过、经 Solver 出 PDIR-G 并只从 PDIR-G 序列化 SVG。制图员 worker 的工具白名单加入 `build_pdir_figure_artifact`、`verify_patent_figure` 与 `record_figure_review`。`figure-pdir-evidence-supply.spec.ts`、`figure-pdir-artifact-build.spec.ts`、`figure-pdir-artifact-tool.spec.ts` 覆盖匹配、缺口、审批拒绝与两条构建通路；缺证据时拒绝正式构建，旧预览通路保留。 |
| M4-7 | 删除临时开关 | `figurePlanning`、`figureLayoutSolver` | M4-4 | 已完成（2026-12-07 回写）：`figureLayoutSolver` 从未加入代码；`Config.figurePlanning` 与 `figure/evidence/enforce.ts` 已由修复附图正式交付链路审查问题的提交删除，`patent-figure-formal-delivery`／`patent-figure-shadow-artifact` 升级指南与子系统文档已改为「PDIR 通路是唯一正式通路」。当前 master 对 `figurePlanning`／`enforceFigureEvidence` 的命中只剩文档说明，无代码引用。 |
| M4-8 | 快照、文档与升级指南 | `snapshots/`、`docs/`、`docs/upgrade-guide/` | M4-1 至 M4-7 | 部分完成（2026-12-07 回写）：工具 schema 快照、配置目录、工具目录、子系统文档与 `patent-figure-formal-delivery`／`patent-figure-shadow-artifact` 升级指南已更新；重复代码门禁 0 克隆并重录基线。仍待：① 旧布尔 `consistent`／`covered` 仍与四态 `status` 并存（`figure-comparison.ts`、`figure-set-consistency.ts` 注释写明保留一个发布周期），仅作展示；② 全部外部可感知变化的最终复核尚未留下记录。 |

### 2.10 M5 标注桥

| ID | 任务 | 主要改动面 | 依赖 | 完成定义（可观测） |
| --- | --- | --- | --- | --- |
| M5-1 | AnnotationPatch 合同 | `patent-core/src/figure/annotation-patch.ts` | M0、M1 | 已完成（2026-12-06）：`patent-core` 新增纯类型 `AnnotationPatch`、`AnnotationPatchOp`（`move-annotation`／`relabel`／`remove-numeral`／`set-view-name`）、`AnnotationMoveTarget`、`AnnotationSpace`、`UnresolvedAnnotation` 与 `SpecLinkFinding`。补丁绑定 `artifactRef` 与 `artifactDigest`，`unresolved` 为必填数组；操作联合中没有新增图、增删零件或改归属的成员。`AnnotationSpace` 描述 viewBox、画布、surface 像素、缩放、平移与旋转。核心入口导出这些类型；本切片不含标注界面与 SVG 改写。 |
| M5-2 | 三级坐标换算 | `src/figure/annotation/coordinates.ts` | M5-1 | 已完成（2026-12-06）：新增 `createCoordinateSpace` 与 `pxToUserUnit`／`userUnitToMm`／`pxToMm` 及其逆函数。按 `meet` 适配计算内容原点，支持 `zoom`、`panPx` 与 90 度整数倍旋转；非有限数、非正尺寸与非法旋转抛 `AnnotationCoordinateError`。`figure-annotation-coordinates.spec.ts` 7 项覆盖无缩放、缩放加平移、四分之一转往返、负角归一与错误输入；定向覆盖率 100%。 |
| M5-3 | Bridge 与 patch 校验 | 新增 `src/figure/annotation/bridge.ts` | M5-1、M5-2 | 已完成（2026-12-06）：`bridgeAnnotationHints` 校验标注 SVG 哈希等于 artifact 的 checked／delivered 哈希，按 `annotationId`、唯一 `groupId` 或像素邻近解析标注；解析失败写入 `unresolved`，不伪造目标。`assertAnnotationPatch` 重算 `artifactRef`／`artifactDigest`，拒绝重复操作、未知标注／部件／组／视图、改目标视图、跨视图锚点、错部件锚点与遮挡锚点。`applyAnnotationPatch` 只改 PDIR-S，任何操作都会清除旧语义确认。原子锚点与非有限提示各有拒绝用例。 |
| M5-4 | 经 Solver 重渲染 | `src/figure/annotation/render.ts` | M3、M5-3 | 已完成（2026-12-06）：新增 `solveAnnotationPatch`（`figure/solver/annotation.ts`）与 `renderAnnotatedFigure`。再求解保留全部非标注图元对象与顺序，按目标锚点或位置提示平移标号组，删除操作只移除目标组，并再次执行 `assertFigureLayout`；`renderPdirGeometry` 只按体例指针序列化 PDIR-G，不读旧 SVG。用例断言移动后标号仍为 12、目标部件不变、轮廓对象同一、引线端点更新；路径与无原点组被拒绝。 |
| M5-5 | 新 artifact 与重新审批 | `patent-tools`、`patent-filing` | M5-4、M4 | 已完成（2026-12-06）：新增 `buildPatchedDrawingArtifact`、`buildApprovedPatchedArtifact` 与 `patchedArtifactRef`。新制品要求 `geometryContent.sha256` 与 PDIR-G 正文一致、`supportingEvidence` 含交付 SVG，并以新 checked／delivered 哈希构造；补丁清除旧语义确认，`buildApprovedPatchedArtifact` 重新校验 `figure-semantic` receipt。用例用真实 `putApprovalReceipt` 与 `createApprovalReceiptVerifier` 证明旧 `figure-delivery` receipt 对新制品报 `digest-mismatch`；`patent-filing` 现有交付门禁按新摘要重算，无需新增旁路。 |
| M5-6 | 说明书联动建议 | `src/figure/annotation/spec-link.ts` | M5-4 | 已完成（2026-12-06）：新增 `findSpecLinkFindings`。按五部分段落抽取名称／标号对，报告 `numeral-missing-in-spec`、`numeral-missing-in-figure`、`name-mismatch` 与 `figure-ref-mismatch`；定位串为 `章节#段落`，严重度按阻断／提示分级。函数只读正文并返回发现；用例断言正文对象与字符串未被改写。 |
| M5-7 | 窄 patch 演示模式 | 工具参数与文档 | M5-4 | 已完成（2026-12-06）：`renderAnnotatedFigure` 接受 `mode: full | narrow`。窄模式拒绝 `move-annotation` 与 `remove-numeral`，只允许 `relabel` 与 `set-view-name`，返回 `deliveryReceiptEligible: false`，并在 JSDoc、README 与升级指南中明确不承诺几何稳定、不产生正式交付凭证。标注界面仍不在本期。 |
| M5-8 | 标注桥用例与文档 | 新增 `figure-annotation-bridge.spec.ts` | M5-1 至 M5-7 | 已完成（2026-12-06）：新增 `figure-annotation-bridge.spec.ts` 48 项与 `figure-annotation-coordinates.spec.ts` 7 项，覆盖移动（锚点与位置提示）、改名、删除标号、改视图名、窄模式、未解析提示、跨视图／错部件／遮挡拒绝、旧 artifactRef／digest 与旧 receipt 拒绝、PDIR-G 非标注图元逐字节不变、新 artifact 引用、说明书段落定位与正文不改写。新增源文件定向覆盖率 100%；双语子系统文档、README 与新升级指南同步。 |

### 2.11 复核回写（2026-12-17）

对照当前 `master` 代码、git 历史与聚焦测试回写；本节是 2026-12-07 之后的现行状态，与前面任务行的历史记载冲突时以本节为准。

任务计数：88 项中 87 项已完成、1 项部分完成（`M4-8`，其 ①② 仍开放）；`R-1` 已在 §2.12 实施完成，`R-2` 为清单外已登记缺口。

| ID | 项目 | 现状 | 判定与证据 |
| --- | --- | --- | --- |
| R-1 | A3 关系比对与案级检查（总方案 §4.4 `CaseCheckName`、§6.4；标注方案 §6.5） | 已完成（2026-12-17：§2.12 的 R1-0 至 R1-6 全部完成）：关系词汇与输入、A3 比对、权项三状态、多图验收聚合、案级三项检查与门禁、升级指南与文档均已落地；`verify_patent_figure` 写验收时计算并持久化 `case.checks` 与 `case.claimBindings`，`build_patent_filing`／`verify_patent_filing` 重算并在 error 门禁下拒绝 `failed`/`not_assessed`/不一致 | 已关闭；任务与证据见 §2.12 |
| R-2 | `mechanical.assembly` 正式通路 | 13 个规范图型中唯一无生成/渲染与 PDIR 编译插件；`tests/fixtures/figure-baseline/coverage.json:97` 标 `gap`，`pdir/compile.ts:97` 说明按未登记 fail loud；基线 spec 断言仅此一型为缺口 | 已登记缺口；需裁定补插件或正式降为范围外 |
| R-3 | `M4-8` ① 旧布尔保留 | `consistent` 仍随工具输出（`figure-comparison.ts:56,61,167`、`figure-set-consistency.ts:53-54,142`），门禁与工作流已改读 `status`；`claim-figure-coverage.ts:60,129` 只有 `covered`，无四态字段（`M4-8` 原文「并存」为措辞不精确） | 仍开放（计划保留一个发布周期） |
| R-4 | `M4-8` ② 最终复核记录 | `.agents/audits`、`docs/`、`.agents/notes/` 未找到该程序最终复核记录 | 仍开放 |
| R-5 | 清单/方案文字漂移 | T1b-9 的 `figureEvidenceGate` 自 2026-12-12 起默认 `error`（`patent-filing/src/index.ts:90`，`df0480c380`）；M4-1 的 strict 复核对 `not_assessed` 也抛错（`render-check-gate.ts:141`）；M2-7 的 `evidence/enforce.ts` 与 `figurePlanning` 开关已删除（见 M4-7） | 本节与 §5／§7 已修正；旧任务行保留当时实施记录 |
| R-6 | 聚焦验证（2026-12-17） | `patent-tools/tests/figure-*.spec.ts` 100 文件 2228 项通过（6 项跳过：2 项非法输入编译拒绝、4 项仅 CI 的 CAD/Graphviz 信号）；三包聚焦 27 文件 636 通过（2 跳过）；`patent-core`/`patent-workflow`/`patent-filing` 18 文件 375 通过；真实渲染 3 文件 44 通过；`test:snapshot -t patent-oa-response` 通过；`verify-patent-figure-renderers` 8 个渲染器通过 | 主体已落地；以 R-1 至 R-4 为未闭环项 |

### 2.12 R-1 补拆任务（2026-12-17）

状态：R1-0 至 R1-6 全部完成（2026-12-17），R-1 关闭。R-1 分两条线：A3 关系比对（R1-1 至 R1-3）与案级检查落地（R1-4 至 R1-5）；R1-4 多图验收聚合是案级检查的硬前置（现行 `buildFigureAcceptanceFile` 恒写单图，`parent` 只支持已有图号，文件级多图只在测试中手工拼装）。

已完成记录（2026-12-17）：

- `R1-0`：D1–D4 按推荐项定案，见本节末尾“已定案”。
- `R1-1`：新增 `figure/relations.ts`（12 种权威词汇、旧连接词别名、默认方向、框图/剖视允许子集）；`connections[].kind` 与 `sections.relations` 进入输入 schema、PDIR 编译/投影与覆盖矩阵；`analyze_patent_figure` 关系输出统一为 12 种 `RelationKind` + `unknown`，方向可选；`projectExpectation` 增加 `relationsStatus`（剖视无关系为 `not_assessed`，不按无关系处理）。
- `R1-2`：`figure-comparison.ts` 扩关系比对与五类发现；`compare_patent_figure_analysis` 接 `relations`/`figureNumber` 并单独输出 `relationStatus`；识图缺方向或类型 unknown 记未评估。
- `R1-3`：`claim-figure-coverage.ts` 与工具输出 `referenceStatus`/`relationStatus`/`semanticReviewStatus`；binding 支持 `figure_number` 与 `relation`；`figures[].relations` 仅通过 `figureMarkListParameter(..., true)` 进入 `check_claim_figure_coverage`，`check_patent_figure_consistency` 输入 schema 保持不变；`semanticReviewStatus` 由调用方注入已校验结论，工具缺省 `not_assessed`。
- `R1-4`：`buildFigureAcceptanceFile` 支持合并父文件（同图号替换并写记录级 parent、新图号追加、其它图保留、按图号排序）；`assertFigureAcceptanceChain` 校验新增图与防丢图；`verify_patent_figure` 新增 `parent_acceptance_ref` 并返回新的 `figure_acceptance@` 引用；单图路径兼容。
- 验证（R1-0 至 R1-4 阶段记录）：`patent-tools` 194 文件 4135 项通过（6 跳过）；`patent-core`/`patent-workflow`/`patent-filing` 175 文件 3123 项通过；`patent-oa-response` 快照通过；`typecheck` 5 项门禁通过；`lint` 0 警告 0 错误；`duplication` 0 克隆。
- `R1-5`：新增 `figure/case-checks.ts`（权项正文推导 `claimBindings`、`computeCaseChecks`、`figureMarkEntriesFromArtifacts`、`verifyCaseChecksForAcceptance`）；`CaseAcceptanceRecord` 增加可选 `claimBindings`；`verify_patent_figure` 带 `claims` 写验收时计算 `setConsistency`/`claimReferenceCheck`/`claimRelationCheck` 并持久化绑定，后续合并沿用父文件绑定；`FigureCapabilityProviders` 增加 `caseChecks`，`createFigureCapabilityProviders` 发布真实实现；`build_patent_filing` 的 `resolveFigureEvidence` 与 `verify_patent_filing` 重算案级检查，`figureEvidenceGate: error` 下拒绝 `failed`/`not_assessed`/与记录不一致；`semanticReviewStatus` 仍由确定性层记为 `not_assessed`，`figure-semantic` 审批校验继续由单图 `evidenceCheck` 承担。
- `R1-6`：新增升级指南 `docs/upgrade-guide/v0.3.0-rc.2/patent-figure-case-checks/`（中英与配对）；更新 `docs/subsystems/patent-figures.*`、`packages/patent/patent-tools/README.*`、`packages/patent/patent-filing/README.*`、`docs/tool-catalog.*` 与双语配对；刷新 `snapshots/session/patent-oa-response/tool-schemas.expected.json`；关闭 R-1 与 §2.11 对应行。
- 验证：`patent-tools`/`patent-core`/`patent-workflow`/`patent-filing` 全量测试 370 文件 7267 项通过（6 跳过，另 2 文件仅 CI）；`pnpm run typecheck`、`pnpm run lint`、`pnpm run duplication`、`pnpm run test:snapshot -t patent-oa-response`、`verify-upgrade-guides`、`verify-tool-catalog`、双语配对校验与 `git diff --check` 通过。

| ID | 任务 | 依赖 | 主要改动面 | 完成定义（可观测） |
| --- | --- | --- | --- | --- |
| R1-0 | 冻结 R-1 契约与四个待拍板项（S0） | 无 | 本清单、升级指南草案 | 四项决策有记录：D1 案级检查计算位置；D2 多图聚合入口形态；D3 `analyze_patent_figure` 关系输出是否升级模型可见 schema；D4 `semanticReviewStatus` 数据源。同时冻结旧 4 类连接词到 12 种 `RelationKind` 的映射、`sections.relations` 与 `connections[].kind` 字段语义；未拍板不开 R1-1 |
| R1-1 | 关系输入与词汇统一（S1） | R1-0 | `figure-input.ts`、`dot-builder.ts`、`vector-figure-build.ts`、`pdir/payload-electrical-mechanical.ts`、`pdir/compile.ts`、`analyze-patent-figure.ts`、`contracts/coverage-matrix.md`、baseline corpus | 新增可选 `sections.relations`（缺省时剖视关系检查为 `not_assessed`，不得当无关系）与 `connections[].kind`（缺省 `data_flow`）；`analyze_patent_figure` 关系输出按统一词汇规范化；coverage matrix 无 `unmapped`；roundtrip、coverage-matrix、analyze spec 通过；工具 schema 快照刷新 |
| R1-2 | A3 关系比对引擎（S2） | R1-1 | `figure-comparison.ts`、`compare-patent-figure-analysis.ts` | `FigureComparisonSide` 扩 relations；新增 `missing-relation`、`unexpected-relation`、`reversed-relation`、`relation-kind-mismatch`、`relation-figure-mismatch` 五类发现；比对键为 `figureNumber + source + target + kind + direction`；方向或类型无法判断记 `not_assessed`；单测与工具 schema 快照通过 |
| R1-3 | 权项三状态（S3） | R1-1 | `claim-figure-coverage.ts`、`check-claim-figure-coverage.ts` | binding 增可选 `figure_number` 与 `relation`；输出拆出 `referenceStatus`、`relationStatus`、`semanticReviewStatus`；`covered` 保留一个发布周期仅展示；无关系来源的图型记 `not_applicable` 或 `not_assessed`；单测、工具 schema 快照与升级指南通过 |
| R1-4 | 多图验收文件聚合与链校验（S4-P，案级检查前置） | R1-0 | `patent-tools/src/figure/acceptance.ts`、`verify-patent-figure.ts`、`patent-core/src/figure/acceptance.ts`、`figure-acceptance.spec.ts` | 扩展 `buildFigureAcceptanceFile` 或新增 upsert：已有图号写新版本并保留其它图与 `case.figures` 条目，新图号追加记录且记录级 `parentRecordDigest` 留空；重算文件级 `parentRecordDigest` 与 `recordDigest`；`verify_patent_figure` 接收上一版验收引用并返回新的 `figure_acceptance@` 引用；单图路径兼容；修复 `resolveFigureEvidence` 按 1..figureCount 读取多图文件失败的路径；用例覆盖两图聚合、追加第 2 图后第 1 图字节不变、替换保留其它图、`record_figure_review` 选图；快照与升级指南同步 |
| R1-5 | 案级检查落地与门禁（S4） | R1-2、R1-3、R1-4 | `patent-tools/src/figure/acceptance.ts`、`capabilities.ts`、`patent-filing/src/filing/figure-evidence.ts`、`verify-patent-filing.ts` | `setConsistency` 复用 `checkFigureSetConsistency`，`claimReferenceCheck` 用 R1-3 的 `referenceStatus`，`claimRelationCheck` 用 R1-3 的 `relationStatus`；写入 `CaseAcceptanceRecord.checks`，不再固定 `not_assessed`；`figure-evidence` 与 `verify_patent_filing` 重算并拒绝 `failed`/`not_assessed`（`figureEvidenceGate: error`）；明确全案权项输入来源（persist `bindings` 或从 claims 正文推导，随 D1 一并记录）；三图 + 权项组合用例与门禁阻断用例通过 |
| R1-6 | R-1 收尾（S5） | R1-1 至 R1-5 | `docs/upgrade-guide/`、`docs/subsystems/patent-figures.*`、`snapshots/session/patent-oa-response/`、本清单 R-1 | 三个模型可见工具 schema 变化与 `verify_patent_figure` 新参数各有升级指南；子系统文档同步；`test:snapshot -t patent-oa-response` 通过；`test:docs` 与 `git diff --check` 通过；关闭 R-1/§2.11 对应行并回写状态 |

顺序：`R1-0 → R1-1 → R1-2 ∥ R1-3 → R1-4 → R1-5 → R1-6`（R1-4 只依赖 R1-0，可与 R1-1 至 R1-3 并行推进）。

已定案（2026-12-17，按推荐项）：

- **D1 案级检查在哪算、写在哪**：成文前 `build_patent_filing` 的 `resolveFigureEvidence`（figure-evidence 阶段）用草案 claims 与全部图 artifact 重算并复核（`FilingContent.claims` 是 `string[]`，含权项正文；`engine.ts:429` 的 `claims` 数字只是报告计数）；`verify_patent_filing` 以同判据复核；`failed` 或 `not_assessed` 在 `figureEvidenceGate: error` 下拒绝，验收记录与重算不一致也拒绝。成文层不写验收文件，`case.checks` 生产者候选是 `verify_patent_figure` 聚合写盘或独立案级验收写盘步骤。R1-5 开工前还需定死三处：① 案级检查生产者及 `verify_patent_figure` 的 claims/bindings 入参；② `claimRelationCheck` 的关系声明来源（持久化 `claim_bindings` 或从 claims 抽取）；③ `setConsistency` 跨图读取全部 artifact（含 v1/v2 混合）组件与关系的路径及可用性信号。R1-5 实施。
- **D2 多图聚合入口形态**：扩展 `verify_patent_figure` 新增 `parent_acceptance_ref` 入参，合并写出案级多图文件并返回新的 `figure_acceptance@` 引用；不新增独立聚合工具。R1-4 已实施。
- **D3 `analyze_patent_figure` 关系输出**：升级为模型可见 schema，统一到 12 种 `RelationKind`（无法判断用 `unknown`），旧连接词作为迁移别名；`connections[].direction` 可选，缺省按未评估处理。R1-1 已实施。
- **D4 `semanticReviewStatus` 数据源**：绑定 `figure-semantic` 审批 receipt 与 `caseSemanticDigest`，不得与确定性覆盖结果混写。R1-3 保留注入点且工具缺省 `not_assessed`；R1-5 明确暂缓案级引用该状态：`CaseCheckName` 三项均为确定性检查，单图的 `figure-semantic` receipt 校验已由 `buildPdirFigureChecks`/`evidenceCheck` 与 `evaluateFigureEvidence` 承担，案级检查不重复签发、也不从确定性结果推定语义通过；若后续新增案级语义复核，再落地由验收记录持久化的校验结论。

## 3. 可验证检查清单

### 3.1 每个 PR 的通用门禁

- [ ] 改动范围的聚焦用例通过：`pnpm exec vitest run <本 PR 涉及的 spec>`，输出附在 PR。
- [ ] `pnpm run typecheck` 通过。
- [ ] `pnpm run lint` 通过。
- [ ] 改了包导出、类型或构建输入时，按顺序跑 `pnpm run build:artifacts` 与 `pnpm run build:check`，两者都通过。
- [ ] 改了工具参数、工具描述或输出 schema 时，跑 `pnpm run test:snapshot -t patent-oa-response`；差异逐条确认属于本 PR。
- [ ] 改了 `docs/`、README 或升级指南时，跑 `pnpm run test:docs`；跨文档引用跑 `pnpm run doc-sync`。
- [ ] `git diff --check` 无输出，文件以一个换行结束。
- [ ] 新增代码没有 `as unknown`；没有无理由的 `any`；部署可变参数进 Config 或样式数据，没有新增硬编码常量。
- [ ] 新增错误路径使用 `PatentToolError` 或对应 typed error，错误码与消息可定位。
- [ ] 行为变化有测试描述行为；删除或改写旧测试时，PR 说明原因。

### 3.2 P0 出口检查

- [x] P0-0：总方案 §4.4／§4.5 与 ADR-004 已更新；`rg "@deepseek-ai/dsh-patent-tools" packages/patent/patent-core/src packages/patent/patent-core/package.json` 无命中；PDIR 纯类型在 core，tools 只重导出并实现编译与投影。
- [x] P0-1：`pnpm exec vitest run packages/patent/patent-tools/tests/figure-baseline.spec.ts` 通过（25 项：3 项清单完整性 + 1 项 WASM 版本 + 21 项回放）；清单包含四类入口且每类四级输入；删掉任一类用例或录制 fixture 后同一 spec 失败。
- [x] P0-2：typecheck 通过；新增类型模块没有运行时 import 渲染器；`FigureTypePayloadMap` 可由图型插件 declaration merging 扩充，未注册成员解析为 `never` 并在 `FigureTypePayloadFor` 上注明 fail loud。
- [x] P0-3：`figure-digest.spec.ts` 覆盖键排序、数组顺序、数值格式、顶层排除与自排除；同一输入重复摘要相同，改一个字段摘要变化；非有限值、`bigint`、函数与环被拒。
- [x] P0-4：`patent-core` 的能力接口可被 `patent-filing` 类型引用；`figure-contracts.spec.ts` 以模拟提供方验证三项 seam 可组合；core 的 `package.json` 没有新增 `patent-tools` 依赖。
- [x] P0-5：`artifacts-store.spec.ts` 覆盖 JSON 写入、64 位 ref、旧 12 位 ref 读取、短 ref 拒绝与只读权限（`0o444`）。
- [x] P0-6：M3 容差表已登记；修改任一容差需要在 PR 中说明并得到评审。`manifest.json` 的 `tolerances` 段登记等价、端子与净距三类数值，`figure-tolerances.spec.ts` 与代码常量逐项核对；等价用例直接读取登记值。

### 3.3 T1a 出口检查

- [x] 空期望加空识别：`compare-figure-analysis-tool.spec.ts` 断言 `status === 'not_assessed'` 且 `consistent === false`。
- [x] 明确缺陷加未量测：`figure-comparison.spec.ts` 与 `figure-set-consistency.spec.ts` 各有用例，总状态为 `failed` 且 findings/冲突非空。
- [x] 空 `bindings` 与空 `figures`：`check-claim-figure-coverage-tool.spec.ts` 与 `check-figure-consistency-tool.spec.ts` 仍断言 `invalid_tool_input`。
- [x] 下游状态：`figure-consistency.spec.ts` 覆盖 `not_assessed`、`not_applicable`、`failed`、`passed` 四态；`legal-gaps.spec.ts` 覆盖 `status` 优先于旧布尔。
- [x] 反例：把 `manual` 的聚合改回 `passed`，`figure-status.spec.ts` 的 manual 用例会失败。
- [x] 快照：工具描述变化后 `patent-oa-response` 快照已更新；旧 `consistent` 字段仍在。

### 3.4 T1b 出口检查

- [x] 验收文件：`figure-verify-tool.spec.ts` 覆盖 `acceptance_out` 写出与 `recordDigest` 重算；未知版本与短 ref 被拒；工具输出 schema 已刷新快照。
- [x] legacy artifact：`inputContent` 可重读；`legacySemanticDigest` 重算一致；artifact 不含 `pdir`；`artifactRef` 为 64 位摘要且链变化时更新。
- [x] 两级引用：`artifacts-acceptance-reader.spec.ts` 覆盖「验收 ref 到 artifactRef 到 artifact」；删掉中间一级、改 artifact 字节或改来源字节都失败。
- [x] 审批：跨案件、跨 scope、旧 semanticDigest、换 `deliveredSvgSha256` 已在 `artifacts-review.spec.ts` 覆盖（T1b-4）；手写 `approvalSource` 由 `figure-evidence.spec.ts` 的「ignores a handwritten approvalSource string」覆盖，伪造 `generatedBy` 由 `figure-verification.spec.ts` 的「self-declared generatedBy」覆盖（T1b-8）。
- [x] 真实接线：`packages/patent/patent-filing/tests/loader-composition.spec.ts` 在真实 Loader 下跑通草稿成文（6 项）；移除提供方且 `figureEvidenceGate: error` 时报 `setup_required`；替换验证提供方后 `figureEvidence` 从 `passed/一致` 变为 `failed/不一致`。`packages/bundle/web-app/tests/patent-preset-mount.spec.ts` 在真实 preset 组合中解析到 `patentFigureCapabilities`。
- [x] 成文：`figure-evidence.spec.ts` 覆盖草案源图哈希不符拒绝；`delivery-build.spec.ts` 与 `tools.spec.ts` 覆盖 DOCX 媒体替换后最终核验失败、写盘读回与交付记录；build 后新 artifactRef 与 parent 留 M4-2/M4-5（版本链追加语义）。
- [x] 合同：`worker-contract.spec.ts` 断言 `figure-acceptance.json` 已登记且与 `figure-deliverable.md` 同级（T1b-7）。
- [x] 反例：`filing-evidence-composition.spec.ts` 的成文用例走真实 `buildFiling` + 真实 `createFigureCapabilityProviders`（含真实读取器），不注入假提供方。实测删除 `acceptance-reader.ts` 的 canonical `artifactRef` 校验后「artifact 正文不是 canonical JSON」用例失败；删除 `artifactDigest` 绑定校验后「验收记录声明的 artifactDigest 与工件不符」用例失败；两处均已恢复并复跑 3 项通过。此前另测得关闭 `figure-evidence.ts` 的 `error` 抛出后 `figure-evidence.spec.ts` 6 项失败、关闭 `store.ts` 的摘要校验后 `artifacts-acceptance-reader.spec.ts` 的「stored bytes changed」失败，均已恢复。生成侧工具写出 legacy artifact 仍不在本期，留 M0。

### 3.5 T2 出口检查

- [x] `render-check-gate.spec.ts` 断言门禁返回报告与 `checkedSvgSha256`（T2-1，10 项）；同一 SVG 两次哈希相同。
- [x] `figure-section-diagram.spec.ts` 覆盖图外、孔内、封闭空腔、跨两区域与孔边算材料，均为 `invalid_tool_input`（T2-2 与 T2-6，6 项）；材料区域没有「错误部件」字段可错，唯一归属由区域判定承担。
- [x] T2 临时几何路径已标 `@legacy`：`section-diagram.ts` 的 `assertLeaderOrigin` 与自动锚点用的 `polygonCentroid`、`leader-line.ts` 的 `outlineAnchor` 与 `annotateSvgWithLeaderLines` 放置几何，M3-8 按标记删除；`figure-dot-builder.ts` 只生成 DOT，无坐标决策，无需标记。
- [x] `figure-leader-line.spec.ts` 覆盖求交失败（T2-3，两种候选顺序各一项 + 部分方向失败一项），状态为 `not_assessed`，结果无引线组且内嵌标号；`figure-dot-builder.spec.ts` 只建 DOT、不解析轮廓锚点，无包围盒回退可删。
- [x] `figure-freecad-renderer.spec.ts` 覆盖第二视图遮挡（T2-4，5 项）：同一 3D 锚点在 `iso` 回写 `visible`、在 `front` 回写 `occluded` 并告警；无证据时全部 `not_assessed` 并告警；非法 manifest 与证据端口抛错均归入 `render_failed`。fake HLR fixture 为 `tests/fixtures/structure-hlr/two-view-occlusion.json`。
- [x] `figure-leader-line.spec.ts` 覆盖 `orthogonal-first` 回退（T2-3，求交失败用例按两种顺序参数化）。
- [x] 两个生成工具的 `checkedSvgs` 与复核一致（T2-5）：直绘、全链与结构逐视图均在落版后、转路径前记录 `{ path, checkedSvgSha256 }`；全链回退不写，未复核时为空数组或缺失且警告说明原因；门禁单测覆盖记录与不记录两条路径。
- [x] 反例：恢复包围盒回退后 `figure-leader-line.spec.ts` 的「轮廓求交失败」2 项失败；删掉 `assertLeaderOrigin` 调用后 `figure-section-diagram.spec.ts` 的「引线起点的材料区域归属」3 项失败；临时让 `visibilityProbe` 失效后 `figure-freecad-renderer.spec.ts` 的「第二个视图被遮挡」1 项失败；三处均已恢复，渲染器 40 项复跑通过。

### 3.6 T3 出口检查

- [x] 标号 `1`、`10`、`100` 在源图口径落入容差；每个方向至少一个用例（T3-1）：放置后经 `checkFigureRendering` 量测均为 1.0 毫米；右、左、上、下与四个斜向共 8 项量测用例。
- [x] 两图一页与摘要附图分别输出源图值、`pageScale`、纸面值（T3-2）：拼版结果逐幅带 `figure` 序号，摘要附图用缩略比；换算函数与两处结果字段各有断言，门禁的 `pageScale` 报告不参与阻断。
- [x] 文字转路径后，元素属性或根 `<metadata>` 仍能关联标号、引线与部件（T3-4）：真实 Inkscape 1.4.4 转换后 `readSvgIdentities` 仍返回部件、引线与标号三条身份；标号属性随 `<text>` 变 `<path>` 丢失，由根 `<metadata data-dsh-identity="map" …/>` 映射表补回。
- [x] 新增属性没有引入新的组包装；唯一例外是标注跨多图元（T3-3）：部件身份写在既有 `<g class="node">` 上，标号与引线直接写各自元素，`svg-identity` 用例断言 `<g>` 计数不变。
- [x] 配置缺省时不判定；显式设置后生效；`figureLeaderLabelGapMm` 出现在 Config schema（T3-5）：`config.spec.ts` 断言缺省两键均为 `undefined`、显式值可用、负数被 schema 拒绝；`wiring-composition.spec.ts` 断言缺省不注入、显式值进入两个附图工具；`render-check-gate.spec.ts` 的未配置用例在 strict 下也不产生 `label-gap`，配置 2 毫米时同一张 1 毫米图判负。
- [x] 反例：把关联属性从元素与 metadata 同时移除，转路径用例必须失败（T3-4）：真实 Inkscape 用例的源图去掉全部 `data-dsh-*` 后，`readSvgIdentities` 返回空数组，期望三条身份的断言失败；恢复后通过。

### 3.7 M0 出口检查

- [x] `figure-baseline.spec.ts`：剥离新增属性与包装后逐字节一致；corpus 四类入口齐全。21 个用例都有冻结的 `legacy.json`，`verifyLegacyBaselines` 与每次回放都校验剥离摘要；反向删去一个待剥离属性即 5 项失败。
- [x] `svg-identity` 用例：每个图元 owner 合法；annotationId 只从 annotation owner 派生；单图元没有多余 `<g>`。五类 owner 各有派生与序列化断言；组 id 改取 `owner.id` 时用例失败；五类身份写入单元素后 `<g>` 计数均为 0。
- [x] `figure-numerals-wiring.spec.ts`：两个真实 tsx 子进程在共享文件上同时分配不同部件，最终表同时保留两条且标号不同；锁被存活进程占用时生成返回 `tool_execution_failed` 且不写出 SVG；渲染前读到的旧种子 10 被锁内已提交的 20 覆盖。分配摘要与提交后的作用域表可由 `numeralAllocationDigest` 重算。
- [x] 图型默认层：13 个规范图型各有独立线宽与字号默认，剖视 0.5 与电路/流程 0.35 并存；`insideRegion` 接受缺省孔环的 `RegionShape`，`matchRegions` 以 `{ ok, matches | failure }` 返回 `count`／`outside`／`ambiguous`／`claimed`，`section-source` 只翻译错误文案。反向把剖视线宽改成 0.35 时图型默认用例失败，恢复后通过。
- [x] `figure-style.spec.ts`：解析顺序、深合并、`extends`（含自引用与多级链）、跨法域、未知字段、案级越权、法域下限、摘要稳定与临时目录 IO 各有断言；反向允许案级 `terminal` 时越权用例失败，恢复后通过。
- [x] 字体环境：同 family 不同字体文件产生不同 `environmentDigest`；缺字体摘要时 `reproducibilityCheck` 为 `not_assessed`。字体清单顺序不影响摘要，`flavor`、`postProcessors` 与可执行文件摘要都会改变摘要；字体齐全时状态仍为 `not_assessed`，原因改为未重跑渲染。
- [x] legacy artifact：`styleRef`、`typeRef`、`environmentDigest` 进 v1；v2 schema 存在但无实例化路径。`environmentDigest` 由 `engine` 派生，字段被篡改时 `assertLegacyArtifact` 拒绝。
- [x] 反例：允许案级覆盖 `terminal` 或 `paperGapMinMm`，体例用例必须失败。M0-4 已做 `terminal` 反向验证：临时允许案级 `terminal` 时越权用例失败，恢复后 44 项通过。
- [x] 体例身份进入 artifact：解析结果可直接映射为 `DrawingStyleRef`；同一输入两次构造的 `styleRef` 与 `artifactDigest` 相同，案级字号变化使两者同时变化；`drawingTypeDefaults` 的 canonical 摘要随图型变化。

### 3.8 M1 出口检查

- [x] 覆盖矩阵：每个现行字段有映射；矩阵中不存在空白的「还原字段」列。M1-0 的 `figure-coverage-matrix.spec.ts` 6 项（编译期字段穷尽、运行时目标／默认值／顺序策略校验）。
- [x] 每个图型：`compile()` 与 `projectLegacy()` 有往返用例；corpus 输入往返后逐字节一致。M1-1 至 M1-5 覆盖 12 个图型；19 个 corpus 用例逐字节一致，2 个 PDIR 不兼容的非法输入在编译期被拒绝。
- [x] 期望清单：只从 `projectExpectation` 生成；不存在 `LegacyExpectation` 或第二套提取器。M1-6 的 `figure-pdir-expectation.spec.ts` 19 项。
- [x] 摘要：同输入重复编译，`caseSourceDigest`、`caseSemanticDigest`、`figureSourceDigest` 不变；索引时间变化不影响摘要。M1-8 的 `figure-pdir-digest.spec.ts` 5 项。
- [x] artifact v2：`pdir` 为完整案件快照；`artifactRef` 指向 v2；未审批时只作影子制品。M1-7 的 `figure-artifact-v2.spec.ts` 13 项与 M1-9 的升级指南。
- [x] 反例：在 `compile()` 中直接保存并返回旧输入，覆盖矩阵或往返用例必须失败。M1-5 的「rebuilds shape and labels from mutated PDIR instead of the stored input」在投影改读旧输入时失败。

### 3.9 M2 出口检查

- [x] 语义抽取：每个 Component 与 Relation 有 `EvidenceRef`；空证据对象进 `unsupported`。`figure-semantics-extract.spec.ts` 断言证据字段、`sourceContent` 摘要与 `documentDigest` 一致；无章节、无标记与同号异名冲突各记 `unsupported`（blocking）。
- [x] 来源完整性：改一个字节、改一个引号字符、改段落号，各自失败。`figure-source-integrity.spec.ts` 覆盖 `content-digest-mismatch`、`document-digest-mismatch`、`quote-missing` 与 `quote-outside-paragraph`。
- [x] 语义支持：真实原文挂到错误关系时不通过；只有 `figure-semantic` receipt 覆盖 `caseSemanticDigest` 才出图。`figure-evidence.spec.ts` 断言摘要变化后 `findSemanticApprovalProblem` 返回 `digest-mismatch`、`assertSemanticApproved` 抛错；`figure-pdir-artifact-build.spec.ts` 断言缺证据时拒绝正式构建。
- [x] 逐对象评估：`evidenceCheck.objects[]` 每条有 `evidenceDigest`、来源状态、receipt ref；成文可重算。`figure-evidence-check.spec.ts` 断言 64 位 `evidenceDigest`、排除 `confirmationReceiptRef`、记录 `sourceIntegrity`／`semanticSupport`／`approvalReceiptRef`。
- [x] 通路差异（已废止，`not_applicable`）：`Config.figurePlanning` 与 `enforceFigureEvidence` 已由修复附图正式交付链路审查问题的提交删除，PDIR 通路成为唯一正式通路；原「旧 JSON 缺证据为 `advisory`」表述不再适用，缺证据时 `build_pdir_figure_artifact` 直接拒绝正式构建，预览通路保留。
- [x] 注册表：旧名解析到规范 id；`escapeHatch` 不出现在新案规划；排序确定。`figure-registry.spec.ts` 覆盖 `flowchart → software.flow`、`unknown-type`、规划模式排除两项 escape hatch 与 `listDrawingTypes` 的确定性排序。
- [x] 反例：把 `user-confirmed` receipt 的 `caseId` 改掉，验证必须失败。`figure-evidence.spec.ts` 覆盖同案同摘要通过、换 `case-b` 报 `case-mismatch`、同案换证据摘要报 `digest-mismatch`。

### 3.10 M3 出口检查

- [x] Solver：PDIR-G 全毫米；每个图元有五类 owner 之一；渲染器模块没有坐标计算。`figure-solver.spec.ts` 35 项断言五类 owner 与全毫米坐标；M3-9 的 `verify-patent-figure-renderers` 对 8 个渲染器模块拒绝布局导入、版式常量、坐标算术与数值坐标对。
- [x] 等价：各图型新旧模式在 P0-6 容差内；容差没有被临时放宽。直绘按 1e-9 毫米、Graphviz 按 0.01 点，两个 spec 从 `manifest.json` 读取登记值；结构线稿与剖切来源由 baseline corpus 逐字节回放。
- [x] 锚点：同一部件两个视图各自 anchorId；遮挡换点或 `not_assessed`；不共享结论。`figure-solver-anchors.spec.ts` 13 项，含换点后 id 与坐标同时改变。
- [x] 端子：`dot`、`arrow`、`none` 各自由图型与材料区域命中；越轮廓、落空腔、反向箭头为 `failed`。`figure-terminal.spec.ts` 25 项覆盖六种情形。
- [x] 净距：主附图低于下限为 `failed`；摘要附图为 `advisory`；同一图两版式各自 artifact。`figure-submission-sheet.spec.ts` 的新增 5 项断言两种版式的判定与警告，并断言同一源图的 `layoutArtifact.sha256` 不同；`figure-acceptance.spec.ts` 断言 `annotationCheck` 的 `failed`／`advisory`／`not_assessed` 映射。
- [x] T2/T3 临时路径已删除；全量附图用例通过。标号净距按 `data-annotation-id` 配对，`LegacySvgIdentity` 已改为回读专用的 `SvgIdentityRecord`；`packages/patent-tools` 3554 项通过、6 项跳过，改动文件定向覆盖率 100%。
- [x] 反例：让渲染器重新计算一个坐标，M3-9 检查必须失败。在 `vector-layout.ts` 临时追加 `const PROBE_LABEL_OFFSET_MM = 2` 与 `const probeShift = origin.x + PROBE_LABEL_OFFSET_MM` 后，门禁点名两处并退出 1；恢复后通过。

### 3.11 M4 出口检查

- [x] 四态：空输入、未量测、跳过检查各自 `not_assessed`；`manual` 不计通过；`advisory` 可 `passed`。`figure-status.spec.ts` 与 `render-check-gate.spec.ts` 覆盖聚合与三档；`figure-verification.spec.ts` 的未评估分支保持 `not_assessed`。
- [x] 版本链：build 追加哈希后产生新 artifactRef、新 `recordDigest` 与新 parent；旧版本只读且未改。`figure-acceptance.spec.ts` 的追加与链校验用例覆盖；M4-5 的交付记录器沿用同一追加语义。
- [x] 工作流：schema 不匹配阻断；`figure_consistency_scope` 使用 `not_assessed`／`not_applicable`；旧字段仅展示。M4-3 的 schema 漂移、旧拼写回读与工作流未完成用例覆盖。
- [x] 成文：正式档只接受 v2（`figure-evidence.spec.ts` 的 legacy v1 与无 `geometryContent`／`supportingEvidence` 两项拒绝）；旧 JSON 通路在 `error` 门禁报 `figure_evidence_rejected`；v2 语义摘要过期由 `assertDrawingArtifactV2` 拒绝；最终 DOCX read-back 由 T1b-6 的 `delivery-build.spec.ts` 覆盖。
- [x] 标注几何与分析比对可按 PDIR-G 重算：`figure-annotation-check.spec.ts` 覆盖文字、锚点、引线归属、遮挡与标号差异；`figure-verification.spec.ts` 覆盖 v2 重算与 `minFontMm`；`figure-verify-tool.spec.ts` 覆盖 v2 验收写盘。缺 `geometryContent` 时两项仍为 `not_assessed`，不会被读成通过。
- [x] 交付：`verify_patent_filing` 输出内容寻址引用；替换内嵌媒体后失败。`delivery-build.spec.ts` 覆盖 DOCX/媒体替换、PDF 入链与 `deliveryArtifactRef`；`delivery-verification.spec.ts` 覆盖记录/PDF/链冲突。
- [x] 进入条件：工作流缺 evidence、来源复核或语义审批时，M4 不删除旧通路，记录为未满足。`build_pdir_figure_artifact` 缺证据时拒绝正式构建，预览通路保留；制图员白名单加入构建、复核与审批工具。
- [x] 反例：`manual` 不计通过由 M4-1 的聚合用例覆盖；让 legacy v1 通过正式成文由 `figure-evidence.spec.ts` 的「rejects a legacy v1 artifact under the formal gate」拒绝。

### 3.12 M5 出口检查

- [x] patch：四类 op 各有成功与越界用例；新增图、增删零件、改部件归属被拒。`figure-annotation-bridge.spec.ts` 覆盖移动、改名、删除与改视图名，并拒绝未知标注／部件／组／视图与重复操作；操作联合本身没有新增图或增删零件成员。
- [x] 坐标：px 到 user unit 到 mm 往返一致；缩放后仍一致。`figure-annotation-coordinates.spec.ts` 覆盖 `zoom`、`panPx`、90 度旋转、负角归一与错误输入。
- [x] 重渲染：移动标号 12 的引线到同一部件另一可见锚点；标号仍为 12；目标部件不变；其余图元逐字节不变。`solveAnnotationPatch` 保留非标注对象同一引用，移动用例断言标号文字、目标组件锚点与轮廓对象；`renderAnnotatedFigure` 只序列化新 PDIR-G。
- [x] 审批：产生新 artifactRef 与 deliveredSvgSha256；旧 receipt 失效；重新取得语义与交付审批。`buildPatchedDrawingArtifact` 与 `buildApprovedPatchedArtifact` 用例断言新引用、新 SVG 哈希、旧 `figure-delivery` receipt 报 `digest-mismatch`。
- [x] 说明书：`SpecLinkFinding` 可定位未同步段落；正文未被改写。`findSpecLinkFindings` 用例断言 `具体实施方式#1` 定位与输入字符串不变。
- [x] 窄模式：只改文字或视图名；不签发正式 delivery receipt。`renderAnnotatedFigure({ mode: 'narrow' })` 拒绝移动与删除，改名用例返回 `deliveryReceiptEligible: false`。
- [x] 反例：让 patch 直接改 SVG 文本，重渲染用例必须失败。`renderAnnotatedFigure` 不接收 SVG 输入；唯一渲染入口是 `renderPdirGeometry(geometry, ...)`。绕过 `solveAnnotationPatch` 直接改 SVG 时，新 artifact 的 `supportingEvidence` 摘要与 `deliveredSvgSha256` 校验会拒绝。

### 3.13 跨阶段与最终交付检查

- [x] 成文写盘后替换 DOCX 内嵌图片，最终 `verify_patent_filing` 媒体核验失败。`delivery-build.spec.ts` 的替换媒体用例与 `delivery-verification.spec.ts` 的 DOCX 摘要对照覆盖。
- [x] 同一 `artifactDigest` 下更换交付 SVG 字节，旧 delivery receipt 失败。`figure-annotation-bridge.spec.ts` 用真实 receipt 验证旧 `figure-delivery` 报 `digest-mismatch`。
- [x] 验收 ref 指向的 artifact 与验收记录中的 artifactDigest 不一致时拒绝。`artifacts-acceptance-reader.spec.ts` 的摘要绑定用例覆盖。
- [x] 正式成文拒绝 legacy v1；草稿与迁移通路仍可读。`figure-evidence.spec.ts` 的 legacy v1 与无证据 v2 两项拒绝覆盖；`warning` 门禁保留草稿通路。
- [x] 所有新增外部可感知变化都有升级指南；中英文成对。新增 `patent-figure-formal-delivery` 指南，覆盖新工具、`figureFontFiles`、PDF 入链与交付引用；`test:docs` 30/30。
- [x] 重复代码：`pnpm run duplication` 报告 0 克隆；`scripts/duplication-baseline.json` 重录为 136 个同域对与 12 个跨域对。

## 4. 追溯矩阵

| 总方案条款 | 任务 | 主要检查 |
| --- | --- | --- |
| §4.1 PDIR-S | P0-0、P0-2、M1-1 至 M1-4 | 3.8 |
| §4.2 PDIR-G 与关联标识 | P0-2、M0-2、T3-3、M3-1、M3-5 | 3.6、3.7、3.10 |
| §4.3 DrawingStyle | P0-2、M0-4、M0-5、M3-6 | 3.7、3.10 |
| §4.4 DrawingArtifact 与验收 | P0-3、T1b-1 至 T1b-3、T1b-6、M1-7、M4-2 | 3.4、3.8、3.11 |
| §4.5 契约放置与能力 seam | P0-0、P0-4、T1b-5、M4-4 | 3.4、3.11 |
| §5 状态、权限与证据 | T1a-1 至 T1a-5、M2-2 至 M2-7、M4-1 | 3.3、3.9、3.11 |
| §6.2 T1a | T1a-1 至 T1a-6 | 3.3 |
| §6.2 T1b | T1b-1 至 T1b-9 | 3.4 |
| §6.2 T2 | T2-1 至 T2-6 | 3.5 |
| §6.2 T3 | T3-1 至 T3-5 | 3.6 |
| §6.3 M0 | M0-1 至 M0-8 | 3.7 |
| §6.3 M1 | M1-0 至 M1-9 | 3.8 |
| §6.3 M2 | M2-1 至 M2-9 | 3.9 |
| §6.3 M3 | M3-1 至 M3-10 | 3.10 |
| §6.3 M4 | M4-1 至 M4-8 | 3.11 |
| §6.3 M5 | M5-1 至 M5-8 | 3.12 |
| §7.1 端点归属 | T2-2、T2-4、M3-5 | 3.5、3.10 |
| §7.2 净距 | T3-1、T3-2、M3-7 | 3.6、3.10 |
| §7.3 关联标识 | T3-3、T3-4、M0-2 | 3.6、3.7 |
| §7.4 端子 | M0-5、M3-6 | 3.7、3.10 |
| §8 测试矩阵 | 全部阶段 | 3.2 至 3.13 |

## 5. 建议 PR 切分

| PR | 任务 | 出口门禁 | 回滚 |
| --- | --- | --- | --- |
| PR-0 契约与语料 | P0-0 至 P0-6 | 3.2 | 删除新增文件；不影响运行时 |
| PR-1 状态语义 | T1a-1 至 T1a-6 | 3.3 | 保留旧布尔一个版本 |
| PR-2 验收与制品 | T1b-1 至 T1b-3 | 3.4 前三条 | 删除写出路径；旧制品可读 |
| PR-3 审批与接线 | T1b-4、T1b-5 | 3.4 审批与真实接线 | receipt 不可验证时按草稿处理 |
| PR-4 成文门禁 | T1b-6 至 T1b-9 | 3.4 后四条 | 按旧构建处理草稿 |
| PR-5 端点复核 | T2-1 至 T2-6 | 3.5 | DOT 配置回退；严格门禁可关 |
| PR-6 净距与关联 | T3-1 至 T3-5 | 3.6 | 删除新增字段回到现状 |
| PR-7 身份与标号 | M0-1 至 M0-3、M0-7 | 3.7 前三条 | 关闭新增属性；锁失败停止生成 |
| PR-8 体例 | M0-4 至 M0-6、M0-8 | 3.7 后四条 | 关闭体例解析并恢复常量 |
| PR-9 PDIR 基础 | P0-0 定案后的 M1-0、M1-4 至 M1-7 | 3.8 | 删除双写调用 |
| PR-10 图型 payload A | M1-1 | 3.8 | 删除对应图型双写 |
| PR-11 图型 payload B | M1-2 | 3.8 | 同上 |
| PR-12 图型 payload C | M1-3、M1-8、M1-9 | 3.8 | 同上 |
| PR-13 语义与证据 | M2-1 至 M2-3、M2-7 | 3.9 | 无（`figurePlanning` 已删除，见 M4-7） |
| PR-14 注册表与规划 | M2-4 至 M2-6、M2-8、M2-9 | 3.9 | 无（无运行时开关） |
| PR-15 Solver 基础与直绘 | M3-1、M3-2、M3-9 | 3.10 | 无（`figureLayoutSolver` 从未加入，见 M4-7） |
| PR-16 LeaderSolver 与锚点 | M3-4、M3-5 | 3.10 | 无（无开关，见 M4-7） |
| PR-17 端子与净距 | M3-6、M3-7 | 3.10 | 无（无开关，见 M4-7） |
| PR-18 Graphviz 与清理 | M3-3、M3-8、M3-10 | 3.10 | 回退到 M3 提交（T2/T3 临时几何已随 M3-8 删除） |
| PR-19 审计与证据 | M4-1 至 M4-3 | 3.11 | 保留旧验收字段一个版本 |
| PR-20 成文切换 | M4-4 至 M4-8 | 3.11 | 回退 M4 提交（旧 JSON 通路已删除，见 M4-4／M4-7） |
| PR-21 标注桥 | M5-1 至 M5-5 | 3.12 | 删除 bridge 调用 |
| PR-22 联动与窄模式 | M5-6 至 M5-8 | 3.12 | 删除联动建议 |

## 6. 停止条件与升级条件

- baseline corpus 缺任一类入口：M0 与 M1 停止，先补语料。
- 覆盖矩阵出现未映射字段、默认值差异或数组顺序差异：M1 停止，不得用旧输入旁路。
- `patent-core` 的 PDIR 或 artifact 类型出现对 `patent-tools` 的引用：停止并改回 A 的归属。
- 跨进程标号锁失败：停止新生成，不以警告代替一致性。
- 体例解析出现未知字段、循环继承或跨法域继承：加载失败，修正配置后再出图。
- PDIR 往返不一致：停止 M1，修正编译或还原后重跑 corpus。
- 渲染器仍写坐标：M3 不完成，先收回 Solver。
- 工作流不能提供证据、来源复核与语义审批：M4 顺延，不删除旧 JSON 通路。
- FreeCAD 逐视图可见性没有测试缝：不宣称完成，按 `not_assessed` 报告。
- 任一阶段出现伪造审批、短摘要 ref 或哈希不符却放行：停止该阶段，先修门禁。

## 7. 实施前必须冻结的参数

| 参数 | 归属 | 冻结时点 | 当前建议 |
| --- | --- | --- | --- |
| M3 逐图型等价容差 | 制图负责人与工程负责人 | M3 开工前 | 已冻结（P0-6，2026-12-06）：vector 1e-9 mm／dot 0.01 pt／structureAnchor 0.5 mm／sectionSource 0 mm，登记于 manifest.json 的 tolerances 段 |
| 源图净距 `labelGapMm` | 制图负责人 | T3 开工前 | 已冻结：容差 0.2 mm（`render-check-findings.ts:134`）与 12 项按图型净距下限；`labelGapMm` 由 `Config.figureLeaderLabelGapMm` 给出，缺省只量测 |
| 端子尺寸 `dotDiameterMm`、`arrowLengthMm`、`arrowWidthMm` | 制图负责人 | M0-4 前 | 已冻结：圆点 1.0／箭头长 3.0／宽 1.0 mm（M0-4，`manifest.json` 的 `tolerances.terminal`） |
| 薄壁阈值 `thinWallMaxMm` | 制图负责人 | M3-6 前 | 已冻结：3.0 毫米（2026-12-06 确认） |
| 字体文件清单与平台 | 部署负责人 | M0-6 前 | 已落地：`Config.figureFontFiles` 进入 `environmentDigest`；缺摘要时 `reproducibilityCheck` 为 `not_assessed`（M0-6） |
| corpus 入口清单 | 工程负责人 | M0 开工前 | 已建立：四类入口各最小、完整、边界、非法四项（P0-1；manifest 现 26 例） |

## 8. 勾选记录模板

执行时在 PR 或任务卡中复制下表，逐项填写证据。

| 任务 ID | 状态 | 命令或证据 | 备注 |
| --- | --- | --- | --- |
|  |  |  |  |
|  |  |  |  |
