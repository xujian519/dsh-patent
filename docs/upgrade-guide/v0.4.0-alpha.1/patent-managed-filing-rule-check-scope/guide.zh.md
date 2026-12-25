---
kind: upgrade-guide
description: "受管成文现在要求覆盖 patent-drafting 规则域的 rule_check 校验记录，默认 patent scope 或缺少 scope 令牌的旧记录不再放行 build_patent_filing。"
---

# 受管成文要求覆盖成文规则域的 rule_check

[English](guide.md) | 中文

## 变更

受管 `build_patent_filing` 过去接受绑定当前草案全文的 `rule_check` 记录，但不检查该次运行评估了哪些规则域。省略 `scope` 的 `rule_check`（默认 `patent` 只加载四条通用合规规则），或缺少 `scope` 输入令牌的旧 `case.validation` 记录，因此能在未检查撰写规则的情况下满足成文门禁。现在门禁还要求记录的输入令牌携带 `patent-drafting` scope 令牌；`rule_check` 会在 `patent-drafting` 以及评估全部成文规则域的每个 scope 上记录该令牌：`patent-full`、领域 scope（`patent-electrical`、`patent-mechanical`、`patent-chemical`、`patent-software`、`patent-medical`、`patent-legal`），以及答复、无效与复审类作业 scope。默认 `patent` scope 与 `pack` 不满足。

双输入规则按所属域判定。内置答复双输入规则（`PR-OA-008`、`PR-OA-009`）属于 `patent_oa_response`，不在成文域内；覆盖成文域的 scope 把它们列入 `dualInputSkipped`（无论是否带 `dualInputNoticeIssue`）时仍记为 `passed`。跳过的双输入规则所属域在成文域内时，登记为 `not_assessed` 并附 `dual-input-unassessed`。

## 迁移

1. 对每个待成文的受管草案，用精确全文以 `scope: "patent-drafting"`（或上述其他 scope，如本作业的领域 scope）运行 `rule_check`，再对同一文本运行 `law_verify`。
2. 不要沿用本变更前创建的 `case.validation` 记录或省略 `scope` 的调用记录；改为对当前草案重跑两项检查。
3. 确认：以 `DEPENDENCY_STALE` 点名 `rule_check` 失败的 `build_patent_filing`，在两项重跑后成功；仍依赖默认 `patent` scope 的成文保持被拒。
