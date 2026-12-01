# Agent Note: Patent team member updates require the current attempt capability

Status: implemented

English | [中文](2026-12-01-patent-teams-attempt-enforcement.zh.md)

## Problem

`updateTask` skipped the capability check whenever a task record carried no `attemptId`. Records written before attempt ids existed — the upstream AgentTeams format and hand-edited `team.json` — have no such field, so a member could update its claimed task without the capability, and the reassignment guarantee held only for records this package wrote. The same skip let a member move an assigned pending task to `claimed` through the service without opening an attempt.

Review finding F-PAT-119 kept the skip because enforcing it without a migration path would strand an old record: `claim_task` returned early for an already-claimed task and never issued an id, so the member had no way to obtain the capability the update would demand.

## Decision

A member update always presents the task's current attempt capability. `claimTask` is the single place that issues one; its idempotent branch backfills a missing id on an already-claimed or in-progress task, persists it, and returns it, leaving the task's status, owner, attempt counter, and output untouched. Repeated claims return the same id, so the migration is idempotent and needs no batch command or shutdown window.

`updateTask` refuses a member call when the task has no capability and when the argument is absent, both with `ATTEMPT_REQUIRED`; `STALE_ATTEMPT` narrows to a capability superseded by retry, reassignment, or scheduler re-dispatch. The terminal-immutability branch runs before the capability check because it writes nothing: an idempotent replay of a result recorded before attempt ids existed stays available, and `claim_task` cannot open a terminal task to issue one. The captain path is unchanged — a captain writes only its own task, and member-owned work goes through `reassign_task(assignee="captain")` first.

## Alternatives considered

**Repair every record at load time.** Rejected: `readTeam` runs outside the team lock in discovery paths, so writing during a read needs a second locking discipline; minting only in memory would hand out an id that was never persisted, and the next access would mint a different one. Making `status` write would turn a read into a mutation.

**Add a `patent_teams_migrate` tool.** Rejected: it adds a thirteenth model-visible tool, its catalog and locale entries, and still leaves a team unmigrated until the captain runs it. `claim_task` already owns capability issuance, is available to members and captains, and is naturally idempotent.

**Ship migration first and enforce in a later release.** Rejected: "the old records no longer need writing" has no observable check, and the on-demand migration completes per task before that task's next member write, so enforcement cannot strand a record that has a recovery path.

**Require the capability from captains too.** Rejected: a captain is a single session with no competing attempt to distinguish, and its update of its own task cannot be a late write from a revoked owner.

## Consequences

A member holding an in-flight task from an old record sees one `ATTEMPT_REQUIRED` and continues after one `claim_task`; the scheduler's next dispatch also opens a fresh attempt. Archived teams are not migrated: `delete` revokes every capability and the archive is unreachable through the team lookups, so the recorded state stays as archived.

The durable record keeps `attemptId` optional: reassignment clears it while the task is pending, and a task that never opened an attempt has none. The error-code union gains `ATTEMPT_REQUIRED`. The `patent-teams/task-updated` session event and its persistence schema are unchanged.

## Testing

`packages/patent/patent-teams/tests/service.spec.ts` covers the legacy backfill through claim, repeated claims, the missing-argument and missing-capability refusals, the service-level pending-to-claimed refusal, reassignment revoking a migrated capability, and the terminal replay. `packages/patent/patent-teams/tests/state.spec.ts` pins `ensureTaskAttempt` to the capability alone.
