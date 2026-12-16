# 专利确定性规则回归语料

[English](README.md) | 中文

`subset.jsonl` 是 `scripts/patent-defect-eval.ts` 使用的合成、经复核切片。它固定两个确定性 gate `spec-check`（mode=spec）与 `figure-consistency` 的输入、期望规则、严重级与定位串。期望项按当前规则的实际输出固化，因此满分只表示与当前规则回归一致，不表示规则正确或覆盖面充分。它不是生产准确率基准：不要用它推断生产精确率或召回率，也不要用它调整阈值。

## 文件

- `subset.jsonl` — 一行一个 JSON case。
- `rules.json` — 规则号允许清单。`specCheck` 与 `packages/patent/patent-tools/src/tool/spec-*.ts` 及 `validate-specification.ts` 中的 `rule: '...'` 字面量比对；`figureConsistency` 是封闭的发现规则联合。

## Case 字段

| 字段 | 含义 |
| --- | --- |
| `id` | 稳定 case id；文件内唯一。 |
| `domain` | IPC 大类字母；只用于描述性分组。 |
| `section` | 注入缺陷所在章节；干净基线写 `baseline`。 |
| `gates` | 本 case 实际运行并计分的 gate；未声明的 gate 不运行。 |
| `input` | handler 输入字段；见适配规则。 |
| `expected` | 期望发现：`gate`、`rule`、`severity`，可选 `locator`。 |

只运行声明的 gate，因此附图 case 不会被 `spec-check` 的发现污染，spec case 也不会被附图发现污染。一个 case 可以声明两个 gate，前提是两边都有期望或两边都是干净基线。

## 适配规则

- `spec-check`：投影 `specification`、`claims`、`title`、`abstract`、`tech_domain`、`patent_type`、`has_drawings`、`drawing_count`、`abstract_figure_number` 与 `figure_analysis`；把 `figure_numerals.numerals` 映射为 `numeral_table`。不要把夹具专用的 `figure_numerals` 字段本身透传。
- `figure-consistency`：只投影 `specification`、`has_drawings`、`figure_analysis` 与 `drawing_count`。**不得传 `title`、`invention_title` 或 `caseId`**：它们是作用域候选，一旦存在候选，单表回退失效，gate 会变成 `not_assessed`。

## 匹配

- 只有 `(gate, rule)` 相同，且期望声明了 `locator` 时该串逐字出现在 message 中，发现才算匹配。
- 带定位的期望先匹配；一个发现最多匹配一个期望。
- 候选为零记 FN。候选多于一个，或一个发现被多条带定位期望争用，判语料错误，在写报告前停止。
- 同一 `(gate, rule)` 键存在两个无定位期望判语料错误；请补定位串。
- `not_assessed` 或 `degraded` gate 上的期望记“未评估期望”，不进入召回分母。`not_applicable` gate 上出现期望判语料错误。

## 语料构成

- 10 份干净基线，其中一份无附图，其附图 gate 为 `not_applicable`。
- 17 个 `spec-check` 缺陷 case，共 20 条期望。
- 9 个 `figure-consistency` 缺陷 case，共 9 条期望。
- 合计：36 个 case，30 条期望。

干净基线不得声明 `expected`。干净基线上的真实发现一律计 FP，列入 known-issue 清单，绝不写进 `expected`；把已知误报写成期望会把 FP 变成 TP。

## 案例来源夹具（Q0）

`cases/` 保存三件撰写案（一件实用新型、一件图形已转路径的实用新型、一件发明）脱敏后的只读夹具。`cases/manifest.json` 记录每案的草案、附图、案卷日志摘录与缺陷对。申请人、发明人、代理机构统一替换为 `待补录`；案号使用 `fixture-*` 标识；绝对附图路径替换为本地文件名；只复制列出的最小产物。

缺陷对为质量门任务提供命中与干净对照：带与不带关键词行的摘要、无 `<text>` 的转路径 SVG 与带文字元素的 SVG、带审阅版标记的 claims-spec 摘录与干净摘录。摘要关键词行对由 Q1a 规则消费；其余缺陷对尚未纳入 `patent-defect-eval.ts` 评分，等待各自列明的后续任务。`scripts/patent-quality-fixtures.spec.ts` 校验清单、脱敏与对照。

## 命令

```sh
pnpm exec tsx scripts/patent-defect-eval.ts --write
pnpm exec tsx scripts/patent-defect-eval.ts --check
pnpm exec vitest run scripts/patent-defect-eval.spec.ts
```
