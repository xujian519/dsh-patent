# 确定性规则回归评测

语料 `scripts/fixtures/patent-defect-corpus/subset.jsonl`：36 个 case（10 个干净基线），30 条期望；评测 `spec-check`（mode=spec）与 `figure-consistency`。本报告只描述本语料上的观察值，不推断生产准确率，也不给出收紧或放宽阈值的建议；期望项按当前规则的实际输出人工固化，100% 只表示与当前规则回归一致，不表示规则正确或覆盖面充分。后续动作限定为修复规则、补充语料、继续观察。

## 观察值

| 指标 | 值 |
| --- | --- |
| TP | 30 |
| FP | 0 |
| FN | 0 |
| 未评估期望数 | 0 |
| 未评估 gate 数 | 0 |
| error 级未检出数 | 0 |
| 降级（期望 error、实得 warning） | 0 |
| 升级（期望 warning、实得 error） | 0 |
| 召回 | 100.0% |
| 精确率 | 100.0% |
| 误报发现占比 | 0.0% |
| 干净稿误报总数 | 0 |
| 每份干净稿平均误报数 | 0.00 |

## 分 gate

| gate | case 数 | TP | FP | FN | 未评估期望 |
| --- | --- | --- | --- | --- | --- |
| spec-check | 27 | 21 | 0 | 0 | 0 |
| figure-consistency | 19 | 9 | 0 | 0 | 0 |

## 逐案

| case | gate 状态 | TP | FP | FN | 未评估期望 |
| --- | --- | --- | --- | --- | --- |
| clean-001 | spec-check:assessed；figure-consistency:assessed | 0 | 0 | 0 | 0 |
| clean-002 | spec-check:assessed；figure-consistency:assessed | 0 | 0 | 0 | 0 |
| clean-003 | spec-check:assessed；figure-consistency:assessed | 0 | 0 | 0 | 0 |
| clean-004 | spec-check:assessed；figure-consistency:assessed | 0 | 0 | 0 | 0 |
| clean-005 | spec-check:assessed；figure-consistency:assessed | 0 | 0 | 0 | 0 |
| clean-006 | spec-check:assessed；figure-consistency:assessed | 0 | 0 | 0 | 0 |
| clean-007 | spec-check:assessed；figure-consistency:assessed | 0 | 0 | 0 | 0 |
| clean-008 | spec-check:assessed；figure-consistency:assessed | 0 | 0 | 0 | 0 |
| clean-009 | spec-check:assessed；figure-consistency:not_applicable | 0 | 0 | 0 | 0 |
| clean-010 | spec-check:assessed；figure-consistency:assessed | 0 | 0 | 0 | 0 |
| def-spec-001 | spec-check:assessed | 1 | 0 | 0 | 0 |
| def-spec-002 | spec-check:assessed | 1 | 0 | 0 | 0 |
| def-spec-004 | spec-check:assessed | 2 | 0 | 0 | 0 |
| def-spec-005 | spec-check:assessed | 1 | 0 | 0 | 0 |
| def-spec-006 | spec-check:assessed | 1 | 0 | 0 | 0 |
| def-spec-007 | spec-check:assessed | 2 | 0 | 0 | 0 |
| def-spec-008 | spec-check:assessed | 1 | 0 | 0 | 0 |
| def-spec-009 | spec-check:assessed | 2 | 0 | 0 | 0 |
| def-spec-010 | spec-check:assessed | 1 | 0 | 0 | 0 |
| def-spec-011 | spec-check:assessed | 1 | 0 | 0 | 0 |
| def-spec-012 | spec-check:assessed | 1 | 0 | 0 | 0 |
| def-spec-013 | spec-check:assessed | 1 | 0 | 0 | 0 |
| def-spec-014 | spec-check:assessed | 1 | 0 | 0 | 0 |
| def-spec-015 | spec-check:assessed | 2 | 0 | 0 | 0 |
| def-spec-016 | spec-check:assessed | 1 | 0 | 0 | 0 |
| def-spec-017 | spec-check:assessed | 1 | 0 | 0 | 0 |
| def-spec-019 | spec-check:assessed | 1 | 0 | 0 | 0 |
| def-fig-001 | figure-consistency:assessed | 1 | 0 | 0 | 0 |
| def-fig-002 | figure-consistency:assessed | 1 | 0 | 0 | 0 |
| def-fig-003 | figure-consistency:assessed | 1 | 0 | 0 | 0 |
| def-fig-004 | figure-consistency:assessed | 1 | 0 | 0 | 0 |
| def-fig-005 | figure-consistency:assessed | 1 | 0 | 0 | 0 |
| def-fig-006 | figure-consistency:assessed | 1 | 0 | 0 | 0 |
| def-fig-007 | figure-consistency:assessed | 1 | 0 | 0 | 0 |
| def-fig-008 | figure-consistency:assessed | 1 | 0 | 0 | 0 |
| def-fig-009 | figure-consistency:assessed | 1 | 0 | 0 | 0 |

## Known issues

无。干净基线没有产生未登记发现。

## 口径

TP 是匹配成功的期望项；FP 是未匹配任何期望项的实际发现；FN 是未匹配实际发现的期望项。未评估 gate 上的期望单列为“未评估期望”，不进入召回分母；`not_applicable` gate 上出现期望按语料错误处理。期望 error、实得 warning 记“降级”，仍算 TP，但另计入该列；期望 warning、实得 error 记“升级”。召回、精确率与误报发现占比的分母为零时报告 `null`，不写作 0 或 100%。

分母：召回 = TP + FN = 30；精确率与误报发现占比 = TP + FP = 30。

规则允许清单为 `scripts/fixtures/patent-defect-corpus/rules.json`；`--check` 会重新扫描源码的 `rule: '...'` 字面量，清单漂移或期望引用未知规则都会在评分前失败。
