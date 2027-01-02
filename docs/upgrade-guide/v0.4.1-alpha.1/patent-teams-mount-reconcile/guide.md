---
kind: upgrade-guide
description: "The patent-teams plugin reconciles persisted teams at mount: dead reassignment flags are cleared and cleaned teams kick once when their captain resumes; the new autoReconcileOnMount key turns it off."
---

# Patent teams reconcile cold-recovery leftovers at mount

English | [中文](guide.zh.md)

## Change

Previously, a team persisted with a `reassigning` flag whose process died mid-handoff stayed unschedulable until a captain happened to call `patent_teams_reassign_task` on that exact task, and open tasks recovered nothing after a restart until the captain created a task, sent a message, or triggered another mutation. `patent_teams_status` and `patent_teams_wait` stay read-only in every case.

Now, when the `patent-teams` plugin mounts, it sweeps every persisted team under an absolute `stateDir` once: a `reassigning` flag whose handoff id is not tracked in the current process is cleared and the task returns to a dispatchable `pending` (keeping a directed assignee whose member still exists), and an open task owned by a removed member returns to the shared pool. Each cleaned team is armed so its captain's first live turn runs one more reconcile that kicks the scheduler. A handoff this process is still settling and archived teams are never touched. Deployments with a relative `stateDir` keep the previous behavior because no workspace is known at mount.

Captains and operators who relied on a dead handoff staying frozen until a manual reassignment observe the change; teams created fresh in a process are unaffected.

## Migration

1. Read the new key in the `patent-teams` row of `cordis.yml` or your preset patch: `autoReconcileOnMount` defaults to `true`. Set it to `false` only if your deployment must keep dead handoffs frozen until a captain intervenes.
2. After upgrading, restart `dsh` once with the same state root. Confirm reconciliation by reading the team: `patent_teams_status` no longer lists a dead reassignment among `lifecycle_warnings`, and recovered `pending` tasks dispatch to idle members without any captain mutation.
