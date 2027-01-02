---
kind: upgrade-guide
description: "patent_teams_add_member registers a member without spawning it; the child starts on its first ready task or message and that work is its first prompt. The new lazyMemberStart key restores spawn-on-add."
---

# Patent team members start lazily on their first work item

English | [中文](guide.zh.md)

## Change

Previously `patent_teams_add_member` spawned the member's child immediately, so every member burned one idle welcome turn before any work existed, and the `member-added` session event carried a real session id right away.

Now the member is registered with an empty session id: no child session exists until the scheduler first has a ready task or an undelivered mailbox message for that member, and that work's text is the child's first prompt instead of the welcome. The `member-added` session event is deferred to that first spawn, so a registered-but-unstarted member never appears in session-event projections; `patent_teams_status` shows it with `activity: 'unspawned'`. `patent_teams_add_member` returns `member_id: ''` and its result text says the member starts on its first work item. `patent_teams_remove_member` and `patent_teams_delete` handle an unstarted member without interrupting or retiring a session. Set the new `lazyMemberStart` key to `false` in the `patent-teams` row to restore spawning on add.

Captains that read `member_id` from `patent_teams_add_member` to open the member's session, scripts asserting the welcome turn or an immediate `member-added`, and Web team views that count members from session events are affected.

## Migration

1. Update callers that use `patent_teams_add_member`'s `member_id` as a session id: treat `''` as not-started and resolve the member by name through `patent_teams_status` after dispatch instead.
2. If a deployment must keep spawn-on-add, set `lazyMemberStart: false` in the `patent-teams` row of `cordis.yml` or your preset patch.
3. Confirm the change by adding a member with no ready task: `patent_teams_status` reports the member with `activity: 'unspawned'`, no child session appears in the subagent listing, and creating a ready task for it starts the child with the assignment as its first turn.
