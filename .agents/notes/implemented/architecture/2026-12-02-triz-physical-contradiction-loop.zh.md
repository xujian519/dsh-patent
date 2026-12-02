# Agent Note: 物理矛盾经分离原理闭环

Status: implemented

[English](2026-12-02-triz-physical-contradiction-loop.md) | 中文

## 问题

TRIZ 链路只识别技术矛盾：改善一个参数的同时恶化另一个参数。`triz_contradiction_analysis` 也只向模型要这一种形状。物理矛盾——同一个参数在同一时刻被要求两个相反方向——没有入口，尽管 `@deepseek-ai/dsh-methodology` 随包提供了经典 TRIZ 用来化解它的 5 条分离原理。对角格技术矛盾被标成 `physical` 却不带任何原理，于是 `buildTrizCandidateUnits` 把它的每条方向都塞进 `candidate_skips`；分离原理数据只有手动调用 `triz(i, i)` 才能看到。

## 决策

抽取调用现在也识别 `physical_contradictions`：一个 1-39 的参数、两个相反的 `demand_a`/`demand_b` 与一段逐字 `evidence`。`buildTrizAnalysis` 用与技术矛盾相同的规则校验参数、两个要求与证据，参数名与分离原理名全部取自随包资产。方向与分离 id 的选择由后续的第二次调用完成（[两阶段生成](2026-12-02-triz-two-stage-directions.zh.md)）。

`TrizContradictionAnalysis` 增加 `physicalContradictions`；技术对角格保留 `matrixStatus: 'physical'`，并附带 5 条分离原理供展示。`buildTrizCandidateUnits(contradictions, physicalContradictions)` 只为选定了合法分离原理的物理方向折候选；候选的 `principles` 与 `separations` 是并列字段，恰好一个非空。没有合法选择的方向仍保留在 `physicalContradictions.solutionDirections` 中，并贡献一条 `TrizCandidateSkip`（`matrixStatus: 'physical'`，每条未支撑方向一条）。抽取调用本身仍是一次；方向生成后来拆成矩阵落格后的第二次调用（[两阶段生成](2026-12-02-triz-two-stage-directions.zh.md)）。

工具输出增加 `physical_contradictions` 与 `candidate_units[].separations`，物理段只渲染一次分离原理图例，摘要分别统计原理支撑、分离原理支撑与未折出候选方向。法定边界不变：物理矛盾与技术矛盾一样，绝不成为三步法第二步的问题表述。

## 备选方案

**方向没有选定分离原理时回退到全部 5 条。** 否决：这等于宣称 5 条都适用，而模型一条都没选，正是候选规则禁止的“换了名字的猜测”。方向保持可见，skip 计数让它保持诚实。

**把分离原理资产译成中文。** 本次否决：`methodology` 是公开发布的通用包，替换英文会损害非中文消费者。产品继续使用随包英文名称，直到设计出双语资产或 locale 资源。

**让模型自由填写分离原理名称。** 否决：模型会写出包内不存在的原理。它只能在 5 个 id 中选择，由代码校验成员资格并补全文本。

**用判别式把物理候选并进技术列表。** 否决：字段不同（一个参数加两个要求，对一个参数对），每个消费者都要分支。独立数组让两种形状都显式。

**在查表后增加第二次模型调用生成方向。** 推迟而非否决：物理矛盾的分离原理在抽取前已知，当前调用即可要求选择；技术矛盾仍在矩阵查表前生成方向，那一次重排留作单独改动。

## 影响

抽取提示增加物理矛盾契约；5 个分离 id 与方向生成后来移到第二次调用（[两阶段生成](2026-12-02-triz-two-stage-directions.zh.md)）。物理段每个结果只打印一次分离原理图例，而不是每条矛盾打印一次。未选定合法分离原理的方向不产候选并计入 `candidate_skips`；摘要现在把矩阵空缺与未选定分离原理分开计数。

`candidate_units[].principles` 与 `[].separations` 是并列数组，因此没有 `separations` 的旧候选值渲染结果与之前完全一致。公开的 `TrizCandidateUnit` 与 `TrizContradictionAnalysis` 增加必填字段，仓库内所有消费者同批更新。不改变 Session 事件、工作流阶段或阶段预算。

## 测试

`packages/patent/patent-core/tests/triz/extract.spec.ts` 固定只做识别的提示与 schema。`analysis.spec.ts` 覆盖合法物理矛盾、要求相同或缺失、参数非法、证据丢弃、非数组输入、对角格技术路径与未采纳顺序；方向单独附加。`candidates.spec.ts` 覆盖原理支撑与分离原理支撑候选、部分选定后候选与 skip 并存、旧对角格、名称回退、“恰好一类支撑”不变式与确定性。`packages/patent/patent-tools/tests/triz-contradiction-analysis.spec.ts` 覆盖两阶段工具路径（[两阶段生成](2026-12-02-triz-two-stage-directions.zh.md)）、物理与对角格 skip 路径、矩阵空缺路径、单次图例、候选支撑渲染、缺少 `separations` 的旧值与畸形条目渲染。
