---
kind: upgrade-guide
description: "`patent_workflow_run` 的 `rejectionDecisionDate` 改名为 `rejectionDecisionDeliveryDate`，明确该值是驳回决定的送达日。"
---

# `rejectionDecisionDeliveryDate` 取代 `rejectionDecisionDate`

[English](guide.md) | 中文

## 变更

`patent_workflow_run` 的复审入参原先叫 `rejectionDecisionDate`，而受理条件阶段一直把它读作驳回决定的送达日，并从该日起算三个月的复审请求期限。该字段现改名为 `rejectionDecisionDeliveryDate`，描述明确它是申请人收到决定的日期：电子送达取决定进入电子系统之日。

期限算术不变：起算日不计入，届满日为三个月后的对应日，落在休息日时顺延到下一个工作日。本工具不代算纸件邮寄决定的 15 日推定收到；传折算后的视为收到日。

受影响：传入 `rejectionDecisionDate` 的提示词、agent 配置、脚本与已保存的工具调用。

## 迁移

1. 把每个运行 `patent_reexamination_v1` 的 `patent_workflow_run` 调用中的入参改名：

   ```json
   {
     "manifestId": "patent_reexamination_v1",
     "rejectionDecisionDeliveryDate": "2026-03-16",
     "requestDate": "2026-06-16"
   }
   ```

2. 传送达日。电子送达取决定进入电子系统之日；纸件邮寄决定取发出日加 15 日，或举证的实际收到日。

3. 升级前暂停的复审运行把日期存在旧 state 键下。恢复时重新传入 `rejectionDecisionDeliveryDate`，让受理条件阶段重新评估期限。

4. 确认 `patent_workflow_run` 的 schema 已列出 `rejectionDecisionDeliveryDate`，且受理条件阶段报告了预期的届满日。
