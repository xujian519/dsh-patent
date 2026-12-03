---
kind: upgrade-guide
description: "search 原子可跑多轮，报告四个确定性覆盖维度，并接入 warn 级 legal-gaps 检查项；新增 Config 字段默认保持单轮行为。"
---

# 检索多轮与覆盖度

[English](guide.md) | 中文

## 变更

`search` 现在在命中列表旁报告覆盖度。四个维度均为确定性判定：`keyword-family`（至少两个查询词出现在标题或摘要中）、`source-diversity`（至少两个专利局前缀或 URL 主机）、`time-spread`（至少两个公开年份）与 `assignee`（至少两个申请人）。命中普遍缺少某字段时该维度记 `notAssessed` 并退出分母，因此不返回 `assignee` 的 provider 不会拉低得分。`assessCoverage(hits, query)` 是由 `@deepseek-ai/dsh-patent-core` 导出的纯函数。

三个 `Config` 字段以工作流状态键进入原子：`maxSearchRounds`（含首轮的硬上限）、`coverageThreshold`（停止循环所需满足的维度数）与 `maxResultsPerRound`（每轮命中上限；未设置时沿用本次运行的 `maxResults`）。两者默认关闭（`1` 与 `0`）：只发起一次检索，`search_summary` 与改前逐字节一致。`coverageThreshold: 0` 时写入 `search_coverage_assessed: false`。

启用后，原子保留首轮查询，再依次尝试 `keywords` 条目与逐级上位形式，直到达标或到达上限。每轮查询、命中数与得分都写进 `search_summary`。后续轮失败时保留已收集的命中并记录错误；首轮失败仍按原行为降级。

`disclosure` 与 `patentability` 的 `legal-gaps` 清单新增 warn 级 `search-coverage` 检查项。未达门槛只点名缺失维度，不翻转 `legal_gaps_passed`。覆盖度报告缺失时发出 `search-coverage` 回退信号；披露链把该信号路由到 `search`，其余缺口的 `rewindTo` 仍为 `extract_problem`。随包 preset 启用三轮检索与门槛 2。

nuo provider 现在映射源命中的 `assignee`；源为空时不写该可选字段。

## 迁移

1. 不改配置即保持旧行为：`maxSearchRounds: 1` 与 `coverageThreshold: 0` 仍是默认值，调用次数与摘要都不变。
2. 要启用多轮检索，把 `maxSearchRounds` 设为大于 1、`coverageThreshold` 设为 1–4。`maxResultsPerRound` 独立于工具的 `maxResults` 限制每轮条数。
3. `legal_gaps_items` 新增 `search-coverage`：`not-applicable` 表示部署关闭了门槛，`failed` 是不阻断交付的警告，`not-assessed` 表示检索阶段没有产出报告。
4. 把 `search_summary` 中的覆盖度段与逐轮行视为可选追加，只有 `coverageThreshold` 非零时才出现。
5. `patent_workflow_run` 与 `flexible_plan` 的状态携带 `search_max_rounds` 与 `coverage_threshold`；钉住完整状态的记录会显示这两个键，未启用门槛的运行不受其取值影响。

确认：未配置时只发起一次检索且 `search_coverage_assessed` 为 false；配置 `maxSearchRounds: 3` 与 `coverageThreshold: 2` 后，首轮满足两维时只调用一次，首轮不满足时跑到三轮并记录每轮查询；命中集缺少 `assignee` 时该维度记为未评估且不计入得分。
