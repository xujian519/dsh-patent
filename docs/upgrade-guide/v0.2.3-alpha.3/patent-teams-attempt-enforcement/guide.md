---
kind: upgrade-guide
description: "A member's patent_teams_update_task call now requires the task's current attempt_id, and a task claimed by a record written before attempt ids existed receives one from the next claim."
---

# Member task updates require the current attempt_id

English | [中文](guide.zh.md)

## Change

`patent_teams_update_task` now refuses a member call that does not present the task's current `attempt_id`. A missing capability fails with `ATTEMPT_REQUIRED`; a capability superseded by a retry, reassignment, or scheduler re-dispatch fails with `STALE_ATTEMPT`. Before this change, a task whose on-disk record carried no `attemptId` skipped the check, so a member could update it without a capability — including after the captain reassigned the work.

Captain callers are unchanged: a captain updates only its own task and still reassigns member-owned work to `captain` before touching it. A terminal result's idempotent replay also stays available to its member without a capability, because it changes nothing and `claim_task` cannot open a terminal task.

Tasks in a team created by this version are unaffected. A task that was already claimed by a record written before attempt ids existed keeps its status, owner, attempt counter, and recorded output; the next `patent_teams_claim_task` for it issues the capability and persists it. The scheduler's next dispatch issues a fresh attempt for such a task as well.

## Migration

1. Upgrade. No file edits and no batch migration run: the capability is issued per task on first use.
2. For each in-flight task in a team created before this version, call `patent_teams_claim_task` once. A member calls it for its own task; the captain may pass `assignee` on the member's behalf. The call returns `attempt_id` and keeps the task's state.
3. Include that `attempt_id` in every member `patent_teams_update_task` call for the task. If a call fails with `ATTEMPT_REQUIRED`, call `patent_teams_claim_task` again; it returns the current id.
4. Confirm: `patent_teams_status` lists a non-empty `attempt_id` for the task, and an update with that id succeeds.

Archived teams need no migration: their tasks keep the revoked capability the archive recorded and are not addressable by the team tools.
