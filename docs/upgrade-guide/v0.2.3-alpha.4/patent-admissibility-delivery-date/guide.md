---
kind: upgrade-guide
description: "`patent_workflow_run` renames `rejectionDecisionDate` to `rejectionDecisionDeliveryDate`, making explicit that the value is the rejection decision's delivery date."
---

# `rejectionDecisionDeliveryDate` replaces `rejectionDecisionDate`

English | [中文](guide.zh.md)

## Change

The `patent_workflow_run` tool's reexamination inputs exposed `rejectionDecisionDate`, while the admissibility stage always read it as the decision's delivery date and started the three-month reexamination-request period there. The field is now `rejectionDecisionDeliveryDate`, and its description states the value is the date the applicant received the decision: for electronic delivery, the date the decision entered the electronic system.

The period arithmetic is unchanged. The start day is not counted, the period ends on the corresponding day three months later, and an end date on a rest day rolls to the next working day. The tool does not add the 15-day presumed-receipt period for a mailed decision; pass the date deemed received.

Affected: prompts, agent configurations, scripts, and saved tool calls that pass `rejectionDecisionDate`.

## Migration

1. Rename the argument in every `patent_workflow_run` call that runs `patent_reexamination_v1`:

   ```json
   {
     "manifestId": "patent_reexamination_v1",
     "rejectionDecisionDeliveryDate": "2026-03-16",
     "requestDate": "2026-06-16"
   }
   ```

2. Pass the delivery date. For electronic delivery, use the date the decision entered the electronic system. For a mailed decision, pass the send date plus 15 days, or the proven actual receipt date.

3. A reexamination run paused before the upgrade stored the date under the old state key. Pass `rejectionDecisionDeliveryDate` again when resuming it, so the admissibility stage assesses the period.

4. Confirm the `patent_workflow_run` schema lists `rejectionDecisionDeliveryDate` and the admissibility stage reports the expected period end.
