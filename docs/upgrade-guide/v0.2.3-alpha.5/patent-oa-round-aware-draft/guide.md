---
kind: upgrade-guide
description: "The office-action draft guidance now distinguishes a first response from a revision round: a first response drafts normally and may amend with recorded support, while a revision round without oa_previous_claims still states that the claims are unamended."
---

# Round-aware office-action drafting

English | [中文](guide.zh.md)

## Change

The `draft` guidance in `patent_oa_response_v1` previously told every run without an `oa_previous_claims@digest` artifact reference to state that the claims were unamended, restate claim 1, and close with `缺少上一轮交付物，修改事实未核对`. That rule was written for revision rounds, but it also reached the first response, so a first response could not amend claims even when the original application supported the amendment.

The rule is now round-aware. A first response — a task text that carries no `【再审查意见】` and no `第…次审查意见通知书` heading — drafts normally and may amend claims when every amendment names its support in the original specification or original claims. A revision round without the artifact reference keeps the previous behavior: state that the claims are unamended, restate claim 1, and add the missing-previous-deliverable line; it still may not infer amendments from `claims` numbering or invent the previous round's content.

Tool schemas, run records, `SessionEventMap`, and `SESSION_FORMAT_VERSION` are unchanged. Only the guidance text the draft stage receives is affected.

## Migration

1. Callers that relied on every response leaving the claims untouched will now see amendments in first responses when the material supports them. Review the `修改后权利要求` section and its recorded support before shipping the response.
2. Callers that pass `oa_previous_claims@digest` for revision rounds keep the same rule: the amendment is compared with the injected previous claims, and unsupported amendments are removed.
3. A revision round that still starts without the artifact reference keeps the unmodified statement and the `缺少上一轮交付物，修改事实未核对` line.

Confirm: a first-response `patent_oa_response_v1` run can contain an amended claim 1 with a recorded original-application basis; a revision round without `oa_previous_claims@digest` still states that the claims are unamended and carries the missing-deliverable line.
