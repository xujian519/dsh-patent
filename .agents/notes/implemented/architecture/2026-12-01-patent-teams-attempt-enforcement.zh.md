# Agent Note: 专利团队成员更新必须携带当前 attempt 能力

Status: implemented

[English](2026-12-01-patent-teams-attempt-enforcement.md) | 中文

## Problem

`updateTask` 在任务记录没有 `attemptId` 时整体跳过能力校验。attempt id 出现之前写下的记录——上游 AgentTeams 格式与手改的 `team.json`——没有该字段，成员因此能在没有能力的情况下更新自己认领的任务，改派保证也只对本包写出的记录成立。同一个缺口还让成员可以经服务把分配给自己的 `pending` 任务直接置为 `claimed`，却不开启 attempt。

审阅发现 F-PAT-119 保留了跳过，因为缺少迁移路径时强制会让旧记录无路可走：`claim_task` 对已认领任务直接早返回，从不发放 id，成员拿不到更新所要求的能力。

## Decision

成员更新总是携带任务当前的 attempt 能力。`claimTask` 是唯一发放能力的地方；它的幂等分支对已 claimed 或 in_progress 的任务补上缺失的 id、持久化并返回，任务的状态、负责人、attempt 计数与输出都保持不变。重复 claim 返回同一个 id，因此迁移是幂等的，不需要批量命令或停机窗口。

`updateTask` 在任务没有能力、以及调用方未传 `attempt_id` 两种情况下都以 `ATTEMPT_REQUIRED` 拒绝；`STALE_ATTEMPT` 收窄为“能力已被重试、改派或调度器重新派发取代”。终态不可变分支排在能力校验之前，因为它不写盘：attempt id 出现之前记录下来的结果仍可由成员幂等重放，而 `claim_task` 无法打开终态任务来发放能力。队长路径不变——队长只写自己名下任务，成员任务先经 `reassign_task(assignee="captain")` 改派。

## Alternatives considered

**在加载期修复每条记录。** 否决：`readTeam` 在发现路径上运行于团队锁之外，读路径内写盘需要第二套加锁纪律；只在内存里生成则会让发出去的 id 从未持久化，下一次访问又会生成另一个。让 `status` 写盘同样会把读变成变更。

**新增 `patent_teams_migrate` 工具。** 否决：它增加第十三个模型可见工具及其目录、locale 条目，而且队长不运行它就仍有团队未迁移。`claim_task` 本来就拥有能力发放职能，成员与队长都可用，并且天然幂等。

**先发布迁移、下个版本再强制。** 否决：“旧记录不再需要写入”没有可观察的判定点，而按需迁移会在该任务的下一次成员写入之前按任务完成，强制不会让有自救路径的记录陷入死局。

**队长也必须携带能力。** 否决：队长是单一会话，没有需要区分的竞争 attempt，它对自己任务的更新不可能是被撤销负责人的迟到写入。

## Consequences

持有旧记录在办任务的成员会看到一次 `ATTEMPT_REQUIRED`，调用一次 `claim_task` 后即可继续；调度器下一次派发也会开启新的 attempt。归档团队不迁移：`delete` 已撤销全部能力，归档也经团队查找不可达，记录保持归档时的形态。

持久记录仍把 `attemptId` 保持为可选：改派时任务处于 pending 会清空它，从未开启 attempt 的任务也没有。错误码联合新增 `ATTEMPT_REQUIRED`。`patent-teams/task-updated` 会话事件及其持久化 schema 不变。

## Testing

`packages/patent/patent-teams/tests/service.spec.ts` 覆盖旧记录经 claim 补能力、重复 claim、缺少参数与缺少能力的两种拒绝、服务层拒绝 pending 直接置 claimed、改派撤销迁移出的能力，以及终态重放。`packages/patent/patent-teams/tests/state.spec.ts` 钉住 `ensureTaskAttempt` 只补能力字段。
