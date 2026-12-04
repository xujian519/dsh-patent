---
kind: upgrade-guide
description: "patent_fees 以新增的 changeType 入参按档计价，单一著录项目变更费条目拆为当事人（200 元）与代理机构（0 元）两档。"
---

# 著录项目变更费按档计价

[English](guide.md) | 中文

## 变更

`patent_fees` 原先对任何著录项目变更只报一条 `record-change-fee`（200 元），于是专利代理机构、代理人委托关系变更也按 200 元报价，而该档自 2018-08-01 起已停征（财税〔2018〕37号第三项、国家知识产权局公告第272号第一项）。现在调用给出档位，费用索引按档各列一条。

入参与条目字段，变更前 → 变更后：

```text
changeType                   (absent)          -> "party" | "agency"
lines[].id  record-change-fee (200)             -> record-change-fee-party (200)
                                                -> record-change-fee-agency (0, suspended)
lines[].notes                []                 -> repeats the index item's note
pending[].requiredInput      (other facts)      -> "changeType" when the band is missing
```

`changeType: "party"` 计价发明人、申请人、专利权人的变更；`"agency"` 计价专利代理机构、代理人委托关系的变更，金额 0 元，条目在 `notes` 中带停征说明。只点名 `record-change` 而未给 `changeType` 时，报告不列著录项目变更费：`pending` 下列出 `record-change-fee` 且 `requiredInput` 为 `"changeType"`，合计被扣留。两档不会相加，也不猜档。`@deepseek-ai/dsh-patent-fees` 导出 `RecordChangeType` 与 `RECORD_CHANGE_TYPES`。

费用索引现有 20 条，其中 18 条带已转录并核验的金额。

## 迁移

1. 所有 `triggers` 含 `record-change` 的 `patent_fees` 调用补上 `changeType: "party"` 或 `"agency"`；缺省时报待补输入且不给出合计。
2. 匹配 `record-change-fee` 条目 id 的消费方改读两个档位 id：`record-change-fee-party` 或 `record-change-fee-agency`。`record-change-fee` 现在只是待补输入的 id。
3. 重新录制固定费种条数（`19` → `20`、已核验 `17` → `18`）或固定了代理机构单变更 200 元报价的期望输出。
4. 确认方式：`pnpm exec vitest run packages/patent/patent-fees/tests` 通过；`triggers: ["record-change"]` 且不带 `changeType` 的调用在待补输入中列出 `changeType`，带 `"agency"` 的调用报 0.00 并带停征说明。
