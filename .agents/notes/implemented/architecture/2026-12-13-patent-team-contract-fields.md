# Agent Note: Team quality gates name their contract fields and accept a task-level override

Status: implemented

English | [中文](2026-12-13-patent-team-contract-fields.zh.md)

## Problem

A worker contract checks literal fields in the completed output, but the assignment prompt never named them. In one drafting run nine of nine completions bounced with "契约缺字段"; the member learned the field names only from the rejection. Some tasks cannot satisfy the worker's canonical fields at all: a search-planning task is forbidden to search, so it cannot produce a publication date, yet the same worker contract requires one. Separately, members completed tasks directly from `claimed`, which the state machine rejected even though the gate-bounce path already fell back to `in_progress`.

## Decision

The scheduler's assignment prompt lists the effective hard fields (the task's override, else the worker contract's hard `requiredFields`) and says to state why a field is out of scope when the task cannot produce it. `patent_teams_create_task` accepts `contract_fields`: omitted keeps the worker contract, an empty list disables the literal-field check for that task, and a non-empty list replaces it. The quality gate and the recorded contract verdict use the same effective list. `claimed → completed` is legal; `in_progress` remains available for progress display, and a bounced submission still falls back to it.

`patent_teams_status` reports `lifecycle_warnings` for captain-owned claims whose dependencies are complete and for ready tasks still pending, so a claimed gate blocking a downstream delivery task is visible.

## Alternatives considered

**Remove the literal-field gate.** It is the only worker-level contract check on a free-text work product; removing it loses the signal instead of making it discoverable.

**Have the scheduler inject the missing sections.** A generated heading can satisfy the substring check without the member doing the work the field stands for; naming the fields keeps the obligation with the member.

**Keep `claimed → completed` illegal.** The gate-bounce path already performs the intermediate transition; forcing members to do it adds three recoverable errors per run and can wedge a member when the gate wording says to resubmit completed.

## Consequences

Members see the acceptance fields before they work, and a captain can mark a task as intentionally not producing the worker's canonical fields. The default gate is unchanged for tasks without an override. Status now names stuck lifecycle states instead of leaving them implicit.
