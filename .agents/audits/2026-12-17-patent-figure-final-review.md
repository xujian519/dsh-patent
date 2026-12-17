# 专利附图总方案最终复核记录

日期：2026-12-17。范围：`2026-12-05-patent-figure-program-plan` 与 `2026-12-05-patent-figure-execution-checklist`（v5.34）的全部外部可感知变化、升级指南、文档、工具 schema 快照与验证结果。只读复核与收尾补录，未改动业务逻辑。

## 一、复核结论

- 清单 88 项全部完成（`M4-8` ① 旧布尔删除与 ② 最终复核记录已补齐）；`R-1`、`R-2`、`R-3`、`R-4` 全部关闭。
- 总方案 §4.5 要求的升级指南条目逐项有落点，见下表。图型别名策略与审批回执引用属于 `v0.2.3-alpha.3` 已落地的行为，由该版本文档与子系统文档/工具目录承载；旧 `figure_type` 名称仍作为输入别名接受，无需迁移，不在 `v0.3.0-rc.2` 重复写指南（该目录只描述 rc.2 之后的增量）。
- 工具输出中的旧布尔 `consistent`（`compare_patent_figure_analysis`、`check_patent_figure_consistency`）与 `covered`（`check_claim_figure_coverage`）已删除，输出 schema 不再接受这两个字段。
- 明确保留的范围限制：案级三项检查均为确定性检查，`semanticReviewStatus` 缺省仍为 `not_assessed`，单图语义审批由 `buildPdirFigureChecks` / `evaluateFigureEvidence` 承担；`mechanical.structure` 与 `mechanical.assembly` 尚无 PDIR 求解器，`build_pdir_figure_artifact` 保持拒绝正式构建。

## 二、升级指南覆盖核对（总方案 §4.5）

| 总方案条目 | 指南落点 | 状态 |
| --- | --- | --- |
| `figure-acceptance.json` | `v0.2.3-alpha.3/patent-figure-evidence`；`v0.3.0-rc.2/patent-figure-case-checks` | 已覆盖 |
| legacy artifact v1 与 PDIR v2 | `v0.2.3-alpha.3/patent-figure-shadow-artifact`；`v0.2.3-alpha.3/patent-figure-formal-delivery` | 已覆盖 |
| 验收记录 `artifactRef` | `v0.2.3-alpha.3/patent-figure-evidence`；`v0.2.3-alpha.3/patent-figure-shadow-artifact` | 已覆盖 |
| delivery receipt `deliveredSvgSha256` | `v0.2.3-alpha.3/patent-figure-annotation-bridge`；`v0.2.3-alpha.3/patent-figure-evidence` | 已覆盖 |
| `figure_type` → 注册表 id 别名策略 | `v0.2.3-alpha.3/patent-figure-shadow-artifact`（注册表 v2 与 `typeRef`）；子系统文档与工具目录（旧名称保留为输入别名，无需迁移） | 已记录 |
| 体例配置迁移（Config → `DrawingStyle`） | `v0.2.3-alpha.3/patent-figure-drawing-style`；`v0.2.3-alpha.4/patent-figure-layout-provider-style` | 已覆盖 |
| 四态状态替代 `consistent`/`covered` | `v0.2.3-alpha.3/figure-status-semantics`；`v0.3.0-rc.2/patent-figure-legacy-booleans-removal` | 已覆盖 |
| `not_assessed` 替代 `unassessed` | `v0.2.3-alpha.3/figure-status-semantics`；`v0.2.3-alpha.4/patent-figure-evidence-gates` | 已覆盖 |
| `generate_patent_figure` 逐部件 evidence | `v0.2.3-alpha.3/patent-figure-evidence`；`v0.2.3-alpha.3/patent-figure-formal-delivery` | 已覆盖 |
| 审批自述字段改为 `approvalReceiptRef` | `v0.2.3-alpha.3/patent-figure-evidence`（`manualReview` 与 receipt 校验）；子系统文档与工具目录（`manualReview.approved` 需可校验回执引用） | 已覆盖 |
| 单源摘要拆为案件／单图摘要 | `v0.2.3-alpha.3/patent-figure-shadow-artifact` | 已覆盖 |
| 最终验收文件版本链与完整摘要 ref | `v0.2.3-alpha.3/patent-figure-evidence`；`v0.2.3-alpha.3/patent-figure-formal-delivery` | 已覆盖 |
| 程序后续新增：关系词汇与案级检查 | `v0.3.0-rc.2/patent-figure-relation-vocabulary`；`v0.3.0-rc.2/patent-figure-case-checks` | 已覆盖 |
| 程序后续新增：`mechanical.assembly` | `v0.3.0-rc.2/patent-figure-assembly-type` | 已覆盖 |

## 三、当前验证记录

在全部改动之后执行：

| 检查 | 结果 |
| --- | --- |
| `pnpm exec vitest run packages/patent/patent-tools/tests packages/patent/patent-core/tests packages/patent/patent-workflow/tests packages/patent/patent-filing/tests` | 370 文件、7269 项通过（6 跳过，另 2 文件仅 CI） |
| `pnpm run typecheck` | 5 项门禁通过 |
| `pnpm run lint` | 0 警告、0 错误 |
| `pnpm run duplication` | 0 克隆 |
| `pnpm run test:snapshot -t patent-oa-response` | 通过 |
| `pnpm run verify-patent-figure-renderers` | 8 个渲染器通过 |
| `pnpm run verify-upgrade-guides` | 升级指南符合规范 |
| `pnpm run verify-tool-catalog` | `docs/tool-catalog.md` 最新 |
| `pnpm run verify-md-links` | 3764 个文件链接全部可解析 |
| `pnpm run verify-translation-pairing`（改动文档与指南） | 全部配对一致 |
| `git diff --check` | 通过（exit 0） |
