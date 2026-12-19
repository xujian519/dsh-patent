# 专利制图工作台：综合执行检查清单

**目标：** R0 只读工作台 + R1 受限编辑工作台

**基线：** `033282d6f51`

**状态跟踪文件：** 本文件（2026-12-19 已按个人使用轻量验收收尾，详见下方当前状态）

**当前状态（2026-12-19）：** 个人使用轻量验收。R0/R1 对应实现已落在 `feat/patent-figures-cnipa`（W0 `a8253ce21af`、W1 `cd70429ea25`、W2 `2b18135957b`，A2–A7 与 B1–B5 等提交见设计文档第 0 节收尾记录），相关测试与浏览器 e2e 用例已落地。个人使用不设正式签收人与 30 件基准台账；实际工作中发现问题时按需补记录、测试与修复。C1–C3 官方环境验收、C4 原生 XML 输出与 E3 外观设计分别列为远期/下阶段/延期。验证记录：相关测试 252 个文件 / 5079 项通过 / 6 项跳过；`typecheck`、`lint`、`duplication`、`build` 与 `git diff --check` 通过。

---

## 一、里程碑检查清单

### R0：只读工作台（W0 + W1 + A2–A7）

**交付能力：**
- [x] 三件贯穿案可打开、浏览、定位问题
- [x] 案件列表、PDIR 树、图面预览（原图/摘要/缩印）、问题面板
- [x] 图文双向定位（点击问题 → 高亮部件/区域 + 说明书段落）
- [x] 界面明确显示哪些能力具备/不具备
- [x] 只读模式，不调用任何写命令

**质量门槛：**
- [x] 确定性禁止事项漏拦：0 次（W0/W1 反例测试覆盖）
- [x] 历史版本可回读率：100%（W0 不可变来源与版本测试覆盖）
- [x] 旧版本摘要匹配率：100%（W0.4 测试覆盖）
- [x] 非法案号/路径穿越/跨案引用成功率：0%（W1 安全测试覆盖）

**测试覆盖：**
- [x] W0 相关测试（figure-evidence、figure-status、figure-pdir-artifact-build 等）
- [x] W1 相关测试（workbench-case-reader、workbench-reader-edge、workbench-view 等）
- [x] A 批相关测试与法源门禁已落地（A2–A7 对应提交）
- [x] 至少 1 条真实浏览器 e2e 用例已落地（apps/web/tests/patent-workbench.e2e.ts；个人使用按需运行）

**不得宣称（R0 阶段限制；后续 B3/B4/D4 与 W2 已实现，见设计文档第 0 节）：**
- [x] ❌ 不宣称 B3 缩印复核已完成（只是预览）
- [x] ❌ 不宣称 B4 成品复核已完成（未对比 DOCX）
- [x] ❌ 不宣称 D4 权项覆盖已完成（矩阵未实现）
- [x] ❌ 不宣称可编辑（W2 未完成）

**验收方式：** 个人使用轻量验收（无正式签收人）  **日期：** 2026-12-19

---

### R1：受限编辑工作台（R0 + W2）

**交付能力：**
- [x] R0 的所有能力
- [x] 移动标号、调整引线目标、受限改名与删号
- [x] 重算检查、生成新版本并重新审批
- [x] 旧版本并排回读
- [x] Stale 版本提示与冲突恢复

**质量门槛：**
- [x] 过期补丁成功写入：0 次（workbench-revision-writer 测试覆盖）
- [x] 越权补丁成功写入：0 次（如跨视图锚点；Host 校验测试覆盖）
- [x] 并发冲突可恢复率：100%（更新版本与冲突测试覆盖）
- [x] 幂等性：重复 requestId 返回首次结果（revision writer 测试覆盖）

**测试覆盖：**
- [x] R0 的所有测试
- [x] W2 相关测试（patent-workbench 命令服务/修订写入与标注桥测试等）
- [x] 至少 1 条真实浏览器编辑 e2e 用例已落地（apps/web/tests/patent-workbench-edits.e2e.ts；个人使用按需运行）

**明确排除范围：**
- [x] ❌ CAD 几何编辑
- [x] ❌ 自由 SVG 编辑
- [x] ❌ 原生 XML 输出
- [x] ❌ "可直接提交"宣称

**验收方式：** 个人使用轻量验收（无正式签收人）  **日期：** 2026-12-19

---

## 二、执行路线图

> 以下路线图与每日排期保留为历史执行模板；实际实施记录以分支提交、设计文档第 0 节与本文件“当前状态”为准，个人使用不再逐项填写。

### 关键路径（串行依赖）

```
W0（5–8 人日）
  ↓
W1（4–6 人日）→ R0 验收
  ↓
W2（6–11 人日）→ R1 验收

A2–A7（5–8 人日）可与 W0/W1 并行，R0 验收前汇合
```

### 并行工作安排

| 阶段 | 可并行任务 | 汇合点 | 阻塞条件 |
|---|---|---|---|
| **第 1–5 天** | W0.1–W0.5（案件与来源）<br>A2（整案复核，反例可提前）<br>A3（法源，可独立开始） | W0 汇合 | 法规负责人签收 A3 |
| **第 3–8 天** | W1.1–W1.6（只读工作台）<br>W2.1–W2.2（命令服务开发）<br>A4–A5（申请类型与图号） | W1 汇合 | W0 完成 |
| **第 6–10 天** | W2.3–W2.6（编辑界面）<br>A7（能力预检） | W2 汇合 | W1 完成（发布依赖） |

### 检查点（Go/No-go 决策）

| 时间 | 检查点 | 判据 | Go → | No-go → |
|---|---|---|---|---|
| **第 5 天** | W0 汇合 | 三件案可重复生成相同证据？ | 继续 W1 | 诊断聚合/artifact 写入 |
| **第 8 天** | W1 真实案件联调 | 真实案件可打开并定位问题？ | R0 候选签收 | 诊断 RPC/DTO/状态管理 |
| **第 10 天** | W2 编辑 e2e | 移动标号 → 新版本成功？ | R1 候选签收 | 诊断幂等性/原子发布 |

---

## 三、每日检查清单

### 第 1–2 天：准备与冻结

**测试负责人：**
- [ ] 阅读[子系统说明](../docs/subsystems/patent-figures.zh.md)
- [ ] 阅读[既有审计](../reports/patent-quality-figure-p2-audit.md)
- [ ] 创建 W0.1 三件贯穿案反例
- [ ] 建立 Q1 验收记录表（30 件基准集框架）

**K/T/W 负责人：**
- [ ] 冻结工作台 DTO（W0.2）
- [ ] 明确版本号与废弃策略
- [ ] 开始 W0.3 聚合逻辑收尾

**法规负责人：**
- [ ] 确认法源入口可访问（专利法、实施细则、审查指南）
- [ ] 记录现行版本号与修订生效日
- [ ] 开始 A3 法源校正

**客户端负责人：**
- [ ] 搭建三栏只读壳（固定夹具）
- [ ] 实现键盘导航框架

---

### 第 3–5 天：W0 汇合

**T/F 负责人：**
- [ ] 完成 W0.3 聚合逻辑收尾
- [ ] 完成 W0.4 不可变 artifact 来源
- [ ] 运行 W0 相关测试文件（5 个）→ 全部通过

**测试负责人：**
- [ ] 补齐 W0.5 反例测试
- [ ] 复核 W0.3/W0.4 先失败后通过
- [ ] 记录首案差异

**法规负责人：**
- [ ] 完成 A3 法源校正
- [ ] 签收法源、适用条件、版本和原文定位

**检查点（第 5 天）：**
- [ ] 三件贯穿案可从同一输入重复生成相同预期证据？
- [ ] 两等级均不吞交付失败，已确定失败优先于未评估？
- [ ] 旧版本全部来源可重读且摘要匹配？
- **结果：** Go / No-go _______

---

### 第 6–8 天：W1 真实案件联调

**Host 负责人：**
- [ ] 完成 W1.1 Host 只读案件服务
- [ ] 实现 RPC 端点并注册
- [ ] 完成安全检查（非法案号、路径穿越、跨案引用）

**客户端负责人：**
- [ ] 完成 W1.2 三栏布局
- [ ] 完成 W1.3 图文双向定位
- [ ] 完成 W1.4 窄屏与本地化

**测试负责人：**
- [ ] 完成 W1.5 真实浏览器 e2e（至少 1 条）
- [ ] 完成 W1.6 错误处理测试

**T/F 负责人：**
- [ ] 完成 A2 整案复核与图序解耦
- [ ] 完成 A4 申请类型与图形内容
- [ ] 完成 A5 图号与图序

**检查点（第 8 天）：**
- [ ] 真实案件可打开并显示版本、图序、部件/关系、逐项检查？
- [ ] 每个可定位问题能到正确图、视图/区域和正文来源？
- [ ] 全流程无案件写入？
- **结果：** Go / No-go _______

---

### 第 9–10 天：R0 候选与 W2 并行

**所有人：**
- [ ] R0 候选回归（W0 + W1 + A 批测试全部通过）
- [ ] 补录快照：工作台只读界面、案件列表、PDIR 树、问题面板
- [ ] 完成无障碍测试（键盘导航、屏幕阅读器）
- [ ] 完成窄屏测试（iPhone SE 尺寸 375px）

**R0 签收（所有项通过后）：**
- [ ] 交付能力：三件案可打开、浏览、定位
- [ ] 质量门槛：4 项全部满足
- [ ] 测试覆盖：23+ 测试文件 + 1 条 e2e
- [ ] 不得宣称：4 项明确排除
- **签收人：** ____________  **日期：** ____-____-____

**W2 并行开发（开始于第 6 天，不阻塞 R0）：**
- [ ] W2.1 Host 命令服务基础
- [ ] W2.2 接入 annotation bridge

---

### 第 11–15 天：W2 完成与 R1 验收

**Host/T/W 负责人：**
- [ ] 完成 W2.3 命令应用与新版本生成
- [ ] 完成 A7 能力预检和首案回归

**客户端负责人：**
- [ ] 完成 W2.4 客户端编辑界面
- [ ] 完成 W2.6 无障碍与窄屏收尾

**测试负责人：**
- [ ] 完成 W2.5 真实浏览器编辑 e2e（至少 1 条）
- [ ] 运行 W2 相关测试文件（6 个）→ 全部通过

**检查点（第 15 天）：**
- [ ] 移动标号 → 重算 → 新版本成功？
- [ ] 旧版本可并排回读？
- [ ] 并发冲突可恢复？
- **结果：** Go / No-go _______

**R1 签收（所有项通过后）：**
- [ ] 交付能力：R0 能力 + 受限编辑
- [ ] 质量门槛：4 项全部满足
- [ ] 测试覆盖：R0 测试 + 6 个 W2 测试文件 + 1 条编辑 e2e
- [ ] 明确排除：4 项不支持
- **签收人：** ____________  **日期：** ____-____-____

---

## 四、测试执行索引

### W0 相关测试

```sh
pnpm exec vitest run \
  packages/patent/patent-core/tests/figure-status.spec.ts \
  packages/patent/patent-tools/tests/filing-artifact-acceptance.spec.ts \
  packages/patent/patent-filing/tests/figure-evidence.spec.ts \
  packages/patent/patent-filing/tests/formal-delivery.spec.ts \
  packages/patent/patent-filing/tests/manifest-rollback.spec.ts \
  packages/patent/patent-tools/tests/figure-pdir-artifact-build.spec.ts \
  packages/patent/patent-tools/tests/figure-pdir-digest.spec.ts \
  packages/patent/patent-tools/tests/figure-verification.spec.ts
```

**预期：** 全部通过，0 跳过

---

### W1 相关测试

```sh
pnpm exec vitest run \
  packages/patent/patent-workbench/tests/workbench-case-reader.spec.ts \
  packages/patent/patent-workbench/tests/workbench-reader-edge.spec.ts \
  packages/patent/patent-workbench/tests/workbench-capability-contract.spec.ts \
  packages/client/ui-patent-workbench/tests/workbench-view.client.spec.tsx

# Web e2e 需先构建客户端产物（pnpm run build）
pnpm exec vitest run --config vitest.web.config.ts \
  apps/web/tests/patent-workbench.e2e.ts
```

**预期：** 全部通过，至少 1 条 e2e

---

### A 批相关（15 个测试文件 + 2 个门禁）

```sh
# A2
pnpm exec vitest run \
  packages/patent/patent-tools/tests/figure-case-checks.spec.ts \
  packages/patent/patent-filing/tests/delivery-verification.spec.ts \
  packages/patent/patent-filing/tests/filing-preflight.spec.ts

# A3
pnpm exec vitest run \
  packages/patent/patent-tools/tests/claim-figure-coverage.spec.ts \
  packages/patent/patent-tools/tests/figure-consistency-unification.spec.ts \
  packages/patent/patent-tools/tests/validate-specification.spec.ts

pnpm run verify-patent-rule-citations
pnpm run verify-patent-rule-alignment

# A4
pnpm exec vitest run \
  packages/patent/patent-tools/tests/spec-description-extras.spec.ts \
  packages/patent/patent-tools/tests/spec-blocking.spec.ts \
  packages/patent/patent-tools/tests/figure-delivery.spec.ts \
  packages/patent/patent-filing/tests/engine.spec.ts

# A5
pnpm exec vitest run \
  packages/patent/patent-filing/tests/svg-caption.spec.ts \
  packages/patent/patent-tools/tests/figure-submission-sheet.spec.ts \
  packages/patent/patent-filing/tests/docx-media.spec.ts

# A7
pnpm exec vitest run \
  packages/patent/patent-tools/tests/figure-pdir-artifact-tool.spec.ts \
  packages/patent/patent-filing/tests/loader-composition.spec.ts
```

**预期：** 全部通过，2 个门禁通过

---

### W2 相关测试

```sh
pnpm exec vitest run \
  packages/patent/patent-workbench/tests/workbench-revision-writer.spec.ts \
  packages/patent/patent-workbench/tests/workbench-reader-edge.spec.ts \
  packages/patent/patent-workbench/tests/workbench-version-review.spec.ts \
  packages/patent/patent-tools/tests/figure-annotation-bridge.spec.ts \
  packages/patent/patent-tools/tests/figure-version-review.spec.ts

# Web e2e 需先构建客户端产物（pnpm run build）
pnpm exec vitest run --config vitest.web.config.ts \
  apps/web/tests/patent-workbench-edits.e2e.ts
```

**预期：** 全部通过，至少 1 条编辑 e2e

---

### 合并前检查（每个 PR）

```sh
# 类型检查
pnpm run typecheck

# 构建
pnpm run build

# 受影响的测试（按改动范围选择上述命令）
# 不默认跑全库全套

# 尾随空白
git diff --check

# 文档同步（如有文档变更）
pnpm run test:docs
```

---

## 五、质量门槛汇总

| 指标 | R0 目标 | R1 目标 | 验证方式 |
|---|---|---|---|
| 确定性禁止事项漏拦 | 0 次 | 0 次 | W0 反例用例 |
| 历史版本可回读率 | 100% | 100% | 三件案 × 2 次修订 |
| 旧版本摘要匹配率 | 100% | 100% | W0.4 测试 |
| 非法案号/路径穿越成功率 | 0% | 0% | W1.1 安全测试 |
| 过期补丁成功写入 | N/A | 0 次 | W2.1 验证测试 |
| 越权补丁成功写入 | N/A | 0 次 | W2.2 权限测试 |
| 并发冲突可恢复率 | N/A | 100% | W2.5 e2e |
| 幂等性 | N/A | 100% | W2.1 requestId 测试 |

个人使用轻量验收：以上指标由现有测试覆盖，不单独建立 30 件基准统计与正式签收。

---

## 六、风险与应对

| 风险 | 概率 | 影响 | 应对措施 | 负责人 |
|---|---|---|---|---|
| 法规签收延迟 | 中 | A3 阻塞 | A3 可独立开始，不阻塞 W0/W1 | 法规负责人 |
| annotation bridge 不可用 | 低 | W2 阻塞 | 提前在第 1 天验证可调用 | T 负责人 |
| 真实浏览器 e2e 不稳定 | 中 | R0/R1 验收延迟 | 增加重试机制，记录 flake 判据 | 测试负责人 |
| 并发冲突测试复杂 | 高 | W2 实现延迟 | 提前设计幂等性方案（requestId） | Host 负责人 |
| 窄屏适配工作量超预期 | 中 | W1/W2 延迟 | 先完成桌面版，窄屏作为独立 PR | 客户端负责人 |

---

## 七、完成标准

> 个人使用收尾：实现、相关测试与文档更新已完成；快照补录与合并到 master 按后续实际需要处理，不作为本次收尾阻塞项。

### R0 完成标准
- [ ] 所有 R0 验收项通过
- [ ] 文档已更新（`docs/subsystems/patent-figures.zh.md`）
- [ ] 快照已补录（工作台只读界面）
- [ ] 无障碍测试通过
- [ ] 合并到 master 分支

### R1 完成标准
- [ ] 所有 R1 验收项通过
- [ ] 文档已更新（新增编辑能力说明）
- [ ] 快照已补录（编辑界面、操作历史）
- [ ] 无障碍测试通过
- [ ] 合并到 master 分支

---

## 八、下一步（R1 后可选）

**按实际需求排期，不阻塞 R0/R1：**
- [x] B1/B2：PDIR-G 呈现属性与统一落版
- [x] B3/B4：真实缩印与成品回读
- [x] D1–D4：FreeCAD 专业图与覆盖矩阵
- [x] E2：版本与补正复核
- [ ] C1–C4：电子交付与 XML 输出（C1–C3 实现与标准档案已完成，官方环境验收转远期；C4 原生 XML 输出列为下阶段）

---

**本文件持续更新，记录每个检查项的完成状态。**
