---
description: "Durable multi-agent teams for patent workflow: one captain-led team of continuable subagents with dependency-aware tasks, mailbox messaging, and an event-driven shared-task scheduler. A formal workspace port of the upstream `@nanmicoder/dsh-agent-teams` plugin, re-scoped to the patent domain (`patent_teams_*` tools, `.patent-teams/` state directory, `patent-teams/*` session events) and shaped as a Service Definition (`ctx.patentTeams`) with the tools as its sole Consumer."
kind: "package-reference"
---

# dsh-patent-teams

English | [中文](README.zh.md)

## Summary

Durable multi-agent teams for patent workflow: one captain-led team of continuable subagents with dependency-aware tasks, mailbox messaging, and an event-driven shared-task scheduler. A formal workspace port of the upstream `@nanmicoder/dsh-agent-teams` plugin, re-scoped to the patent domain (`patent_teams_*` tools, `.patent-teams/` state directory, `patent-teams/*` session events) and shaped as a Service Definition (`ctx.patentTeams`) with the tools as its sole Consumer.

## Table of Contents

- [What it mounts](#what-it-mounts)
- [Configuration](#configuration)
- [State model](#state-model)
- [Session events](#session-events)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

## What it mounts

- `ctx.patentTeams` — the `PatentTeamsService`: team CRUD, task state machine with attempt revocation, member lifecycle (spawn/interrupt/retire), mailbox persistence, archive-on-delete, and scheduler kicks.
- Twelve `patent_teams_*` tools: `create`, `add_member`, `remove_member`, `create_task`, `reassign_task`, `claim_task`, `update_task`, `send_message`, `wait`, `status`, `archive`, `delete`.
- One system-prompt usage section (`patent-teams:usage`, default order 117) teaching the captain protocol.

When `patentCasePolicy` is mounted, `apply()` declares all twelve `patent_teams_*` tools as managed coordination tools and disposes those declarations when the plugin unloads. The tools touch only device-local team directories and mailboxes; they do not read or write `_patent-case`, and model requests still pass through the case request-admission hook. This package does not own case records or figure projections.

## Configuration

```yaml
- id: patent-teams
  config:
    stateDir: ''                 # empty → <DSH_HOME>/patent-teams (outside the workspace)
    memberProvider: spawn        # ctx.subagents provider (continuable + persona + toolFilter)
    memberModel: deepseek-v4     # optional model override for every member
    memberMaxDepth: 1            # member delegation depth cap (0 forbids delegation)
    maxMembers: 8                # team size cap
    promptSectionOrder: 117      # usage-section order
    qualityGate: false           # run the composite quality gate on worker completions
    passThreshold: 0.7           # advisory composite-score threshold (0.01..1)
    mailboxDeliveryLeaseMs: 60000 # live-delivery lease before a claimed message is retried
    maxTaskOutputChars: 100000   # maximum accepted task output length in characters
    approveCreation: false       # ask the approval answerers before creating a team
    approveClosure: false        # ask the approval answerers before archiving the team
    staleTaskWarningMs: 120000   # age after which a claimed/in-progress task whose member is not running is reported stale
    gateRejectionWarningThreshold: 3 # gate rejections after which an unfinished task is reported
    autoReconcileOnMount: true   # sweep persisted teams once at mount for cold-recovery leftovers
    lazyMemberStart: true        # start a member's child only on its first ready task or message
    roleModelRoutes: {}          # per-role default member routes; keys are registered role ids
```

Two of the twelve tools decide the case rather than the work inside it: `patent_teams_create` opens a team, and `patent_teams_delete` closes it. With `approveCreation` or `approveClosure` on, the service asks the deployment's `approval` service for one decision before the mutation runs (the tools forward the exact call and cancellation, and direct callers of `ctx.patentTeams.create`/`delete` are gated the same way), so a user decision stands between the captain and both ends of a case — the captain leads the work but does not decide alone that a team should exist or that the case is finished. The request names the tool, the exact call, and the reason (the team name and goal on create; the closure on delete), and the approval service writes its own audit pair. A deployment that turns a switch on without an answerer is refused rather than waved through: the seam raises `TeamApprovalError` naming the outcome (`rejected`, `cancelled`, or `unavailable`), and the model sees the failed call. A refusal under a `never` approval policy names the policy as an automatic rejection rather than a user decision. Both switches default to `false`; the patent preset turns both on.

The default root is outside the workspace. A member keeps `write`/`edit`/`bash`, and the workspace-write sandbox bounds those tools to the workspace, so a state root inside it would let a member edit `team.json` and bypass attempt capabilities and the quality gate. An absolute `stateDir` is used as-is; a relative one still resolves under the workspace for compatibility. A deployment that kept teams in the old `<workspace>/.patent-teams` must move that directory to the new root; a lookup that misses the configured root but finds the old one names it in the error. `DSH_PERMISSION_MODE=danger-full-access` removes the sandbox, so the protection depends on the workspace-write default.

`qualityGate` is opt-in and applies only to tasks created with a `worker` contract. A completion must carry output (submitted now or stored by an earlier update); a missing contract field, insufficient content, or a rule-gate hit bounces the task back to the member with feedback. The assignment prompt names the worker’s literal hard fields, and `contract_fields` may override them per task; an empty list disables the literal-field check for a task whose deliverable is intentionally not the worker’s canonical one. Task-level overrides use the same placeholder-aware field declaration check as worker contracts, so placeholder or negated values such as “not done this round” still count as missing. `passThreshold` controls only when the advisory composite score is called out, not whether the gate bounces.

With `lazyMemberStart` on (the default), `patent_teams_add_member` registers the member — route, role, and admission persisted, session id empty — without spawning it; the scheduler starts the child when the member first has a ready task or an undelivered mailbox message, and that work's text is the child's first prompt instead of an idle welcome turn (set `lazyMemberStart: false` to restore spawn-on-add). The member-added session event rides that first spawn, so session-event readers never see an empty session id, while `patent_teams_status` shows the registered member with `activity: 'unspawned'`. A spawn that loses a race (the member was removed, or another writer filled its id) retires the orphan child and rolls the claimed work back; each member then runs as a continuable child of the captain on the same preset generation. Its tool surface is the shared member baseline (file, shell, job, delegation, team-channel, and validator tools), the `mcp__cnlaw__*` tools the composition mounts, the role's declared tools that exist there, and the four coordination tools (`claim_task`, `update_task`, `send_message`, `status`); the captain-only mutators and the generic `send_message` are denied. A member without a role, or a composition without cnlaw, keeps the deny-only surface. The allow list is resolved against the captain's session context, so the tools the preset itself registers reach the child; the complete deny list is passed at every member start because `deny` accepts names the inherited surface does not yet carry, and an unknown allowed name still fails member creation.

`roleModelRoutes` gives review-type roles a deployment-configured default route, applied when the `patent_teams_add_member` call names no route of its own: the member call's explicit `provider`/`model`/`reasoning_effort` wins, then the role's configured route, then the deployment-wide `memberModel`, then the captain's current route. Keys must name registered role ids (unknown keys fail the mount), `model` may stand alone (the captain's provider is kept), and a `provider` requires its `model`. A route that changes the model does not inherit the captain's reasoning effort unless the route configures its own, so the resolved route — visible verbatim in `patent_teams_status` — always matches what the child runs on.

## State model

Team state lives under `<stateDir>/<teamId>/` (the default root is `<DSH_HOME>/patent-teams`; a relative `stateDir` resolves under the captain's workspace):

- `team.json` — the durable `TeamState` record (members, tasks, task sequence).
- `inbox/<agentKey>.jsonl` — one JSONL mailbox per agent (`captain` or a member name).

A root-level `<stateDir>/retired-members.json` records the retired member session ids; the mount-time guard filters them from agent listings and rejects resuming them.

Team-record mutations run inside an in-process per-team lock and persist through the shared `dsh-atomic-write` writer (same-directory `wx` temp, fsync, rename, with no non-atomic direct-write fallback: a target still held after the retry budget fails the mutation). The parent team directory must already exist, so a mistyped path fails instead of creating a second tree; mailbox appends are single-line `O_APPEND` writes, and `add_member` registers the member and resolves its route inside the lock without spawning (lazy start); the lazy spawn runs inside the member's own serialize queue, outside the team lock, so one spawn never stalls the team's tools. A live-delivery claim records `deliveryClaimedAt` and a per-claim token on the messages it leases; an unexpired lease (`mailboxDeliveryLeaseMs`, default 60 s) is skipped by later claims, and settlement or release only changes a message that still carries the claiming token, so a stale attempt cannot settle or release a successor claim. A lease written without a token remains effective until its lease expires, and the next claim after expiry assigns a token. An accepted live or fallback delivery records `deliveredAt` only; `readAt` is set when the recipient reads the message through `patent_teams_status`, so a message whose turn was interrupted stays unread and visible until then, live wake and fallback prompts carry the durable message id, and a retry is skipped when the member's live session already carries that id. `patent_teams_status` is a read-only snapshot: it never kicks the scheduler or wakes a member, and it acknowledges only the inbox page it shows. `patent_teams_status` counts those leased messages separately from the ones a delivery attempt may take now (`captain_inbox_leased`, and `leased` on each member inbox; `count` holds the deliverable unread), so a captain can tell an empty inbox from a backlog the live-delivery path has not released yet. `patent_teams_add_member` rejects a role id that `role-contracts.ts` does not register, so a misspelled role cannot spawn a member with no contract. Task status transitions are validated by `TASK_TRANSITIONS`, and a refused transition names the statuses that are allowed next, so a caller that jumped to an undeclared status (for example `claimed → pending`) learns the legal next statuses instead of retrying blind; `claimed → completed` is legal because members often finish without a separate start, and a bounced submission still falls back to `in_progress`; every claim carries an `attempt_id` capability that becomes stale after retry or reassignment, so late member updates are rejected; a member update without the current capability is refused with `ATTEMPT_REQUIRED`, and a task claimed by a record written before attempt ids existed receives its capability from the next `patent_teams_claim_task` (or the scheduler's next dispatch). While a handoff is in flight the task rejects claims and updates; a `reassigning` flag left by a crashed process is recoverable through `patent_teams_reassign_task`, because only handoffs active in this process are tracked. `patent_teams_delete` archives the team directory under `archive/` instead of deleting it, retaining tasks and mailboxes for later review (and accepts `team_id` to close one explicitly when a captain session is recorded against multiple active teams); `patent_teams_archive` reads that archive back (workspace-wide listing plus one-team detail, read-only). An archived team name stays reserved: creating another team with the same name is refused with `TEAM_NAME_ARCHIVED`, so a later delete cannot overwrite the earlier archive.

Task output longer than `maxTaskOutputChars` (default 100000) is refused with `OUTPUT_TOO_LARGE` before the quality gate runs; status and archive payloads truncate stored task output to 300 characters. `patent_teams_status` also reports `lifecycle_warnings`, one human-readable line per stuck task: a failed or cancelled task and the whole downstream it pins are named, an unfinished reassignment is called out for a retry, a captain-owned claim with complete dependencies and a ready task still pending are named, a claimed or in-progress task whose member has not been running past `staleTaskWarningMs` is reported stale, and an unfinished task the quality gate has rejected at least `gateRejectionWarningThreshold` times is reported with the last gate feedback — so a stuck DAG (a claimed gate blocking a downstream delivery task) and a member circling on rework are visible instead of silent. Members receive `compress` in their baseline when the composition mounts it, and the persona tells them to fold a completed task before starting the next one. `patent_teams_archive` rows and details carry a reproducible run summary (task counters, both completion ratios, attempt and gate-rejection sums, and the wall-clock duration from team creation — approval waits included), and `patent_teams_status` accepts `include_summary: true` for the same counters; both default off the time-dependent fields so a plain read stays byte-stable.

A process restart cannot know which handoffs were still settling, so mount time reconciles what it can: with `autoReconcileOnMount` on (the default) and an absolute `stateDir`, the plugin sweeps every persisted team once and clears a `reassigning` flag whose handoff id is not tracked in this process (a handoff this process is still settling is never touched), restores the task to a dispatchable `pending` while keeping a directed assignee whose member still exists, and returns open tasks owned by removed members to the shared pool; each cleaned team is then armed so the captain's first live turn in the new process runs one more reconcile that kicks the scheduler, letting recovered work dispatch without the captain mutating anything first. `patent_teams_status` and `patent_teams_wait` stay read-only — they never trigger this reconciliation — and a relative `stateDir` is skipped by the mount sweep because no workspace is known yet (cold recovery for such deployments still happens through the team lock's crash-recovery paths). Archived teams are never swept back into the active set, and cleanup never opens a new task attempt; the scheduler's next claim does.

## Session events

Every state mutation appends one `patent-teams/*` event to the captain's session (types and payloads in `event-types.ts`): `team-created`, `member-added`, `member-removed`, `task-created`, `task-updated`, `task-validated`, `task-gated`, `message-sent`, `team-deleted`. Events are informational records marked `ignorable: true`; durable team state remains authoritative.

## Model Experience

### Request context and condition

#### What the model sees

The usage section is a fixed system-prompt contribution whenever this plugin is mounted, plus the twelve tool schemas in the [generated tool catalog](../../../docs/tool-catalog.md).

##### Verbatim text for this field, when needed

```markdown
When the user asks to run something with PatentTeams (e.g. "use PatentTeams to do X"), you are the captain of a multi-agent team. Follow this protocol:
1. Call patent_teams_create with a team name and the goal as description. You become the captain and may lead one team at a time.
2. Call patent_teams_add_member once per role the goal needs, using a registered role id (researcher, drafter, illustrator, ...). Members are durable subagents registered without a running session: each starts automatically on its first ready task or message, with that work as its first turn. By default a member on your current provider/model snapshots your current reasoning effort; a member routed to a different provider or model automatically uses that target model's default effort. Never ask the user to choose these per member; only pass provider/model when the user explicitly requests a different route for that role, and reasoning_effort only when the user explicitly requests a particular effort ("default" explicitly selects the target model's default).
3. Break the goal into tasks with patent_teams_create_task and wire dependencies. Assign role-specific work when useful; unassigned ready work belongs to the shared pool. The scheduler automatically claims one ready task for each truly idle member and wakes it, including across later rounds.
4. Lead by delegation: assign work with patent_teams_create_task, send guidance with patent_teams_send_message, and let idle teammates execute ready work. Then wait with patent_teams_wait and re-read patent_teams_status when it returns — the wait blocks until a task moves, a teammate reports, or a member starts or stops working, so never sleep, poll, or loop on status to pass the time. Do not duplicate a teammate's work merely because its turn is slow. When the next step needs every member's result settled, pass until="members-idle" to the same wait: it blocks until no member is mid-turn, then read status once.
5. If work is blocked, stale, or needs takeover, always call patent_teams_reassign_task first. Reassign to another idle member, or use assignee=captain before doing it yourself. Reassignment revokes the old attempt and waits for that member to quiesce, preventing late results from overwriting the new attempt.
6. Tasks carry attempt_id capabilities. Members must use the current attempt_id for updates; STALE_ATTEMPT errors mean ownership changed. Keep dispatching and waiting until every required task is terminal and every member is idle/ready.
7. Present the team's results to the user, then patent_teams_delete the team unless the user wants to keep working with it. Deleted teams stay reviewable read-only through patent_teams_archive.

Tools: patent_teams_create, patent_teams_add_member, patent_teams_remove_member, patent_teams_create_task, patent_teams_reassign_task, patent_teams_claim_task, patent_teams_update_task, patent_teams_send_message, patent_teams_wait, patent_teams_status, patent_teams_archive, patent_teams_delete
```

#### Token effect

Fixed: one usage section (approximately 2.7 KB) plus the twelve tool schemas. Data-dependent parts (team status payloads, assignment prompts, member reports) are bounded: status renders up to 10 mailbox warnings and at most 10 inbox messages per viewer (the captain inbox and a member's own inbox show full message text; a captain's cross-member preview is truncated to 200 characters), and task output is truncated to 300 characters in status and archive renders (`patent_teams_status` with `detail: "compact"` omits the static per-role role_contract and per-task contract_fields and shortens output previews to 120 characters, keeping every state-machine field; mailbox read and acknowledgement semantics do not change).

#### KV Cache effect

Prefix-stable: the usage section is constant for a given mount, so it does not invalidate the system-prompt prefix. Session events and team state never enter the prompt; only tool results do, on demand.

## Known Limitations and Deferred Work

- **Web UI is a separate projection** — the upstream plugin's activity-panel and artwork routes are not ported; `dsh-client-ui-patent-teams` folds the `patent-teams/*` session events into a chat card and the Teams view, and the on-disk files plus `patent_teams_status` remain the authoritative inspection paths.
- **Single-process serialization** — state is file-backed and serialized within one DSH process; concurrent processes editing the same team are not coordinated. The member status observer keeps an in-process membership index (fed by `add_member`, `remove_member`, and `delete`) so unrelated agents' status events do not rescan the state directory.
- **One active team per captain** — a captain must end its current team before creating another.
- **Live delivery is best-effort** — if the recipient agent is offline, messages stay durable in the mailbox and are retried at the next status boundary.
- **Waits are in-process** — `patent_teams_wait` observes changes announced by this process only, so a team edited by another DSH process wakes the waiter on its own timeout instead. Nothing about a wait is durable; the call ends with its process, and the caller re-reads team state after it returns either way.
- **An approval switch is only as available as the deployment's answerer** — with `approveCreation` or `approveClosure` on, a deployment that mounts no answerer, or whose approval policy is `never`, refuses the gated call (`unavailable` / `rejected`) instead of creating or closing the team. That is the fail-closed direction on purpose, and it is the reason both switches ship off: a deployment that turns one on must also compose an answerer.

### Dev Note

None.
