---
kind: upgrade-guide
description: "成员的 patent_teams_update_task 调用现在必须携带任务当前的 attempt_id；由旧记录认领的任务会在下一次 claim 时获得能力。"
---

# 成员更新任务必须携带当前 attempt_id

[English](guide.md) | 中文

## 变更

`patent_teams_update_task` 现在拒绝没有携带任务当前 `attempt_id` 的成员调用。缺少能力报 `ATTEMPT_REQUIRED`；能力被重试、改派或调度器重新派发取代后报 `STALE_ATTEMPT`。改动之前，磁盘记录里没有 `attemptId` 的任务会跳过校验，成员因此可以在没有能力的情况下更新它——包括队长已经把任务改派出去之后。

队长调用不变：队长只更新自己名下任务，成员任务仍须先 `reassign_task` 到 `captain`。终态结果的幂等重放同样对成员保持可用、且不要求能力，因为它不改变任何状态，而 `claim_task` 也无法打开终态任务。

本版本创建的团队不受影响。已由旧记录认领的任务保留其状态、负责人、attempt 计数与已记录输出；对它下一次调用 `patent_teams_claim_task` 会发放能力并持久化。调度器的下一次派发也会为这类任务开启一个新 attempt。

## 迁移

1. 升级。不需要改文件，也不需要批量迁移命令：能力在任务首次使用时按任务发放。
2. 对旧版本创建团队里的每个在办任务调用一次 `patent_teams_claim_task`。成员为自己的任务调用；队长可代传 `assignee`。调用返回 `attempt_id`，任务状态保持不变。
3. 之后该任务的每次成员 `patent_teams_update_task` 都带上这个 `attempt_id`。若调用报 `ATTEMPT_REQUIRED`，再次调用 `patent_teams_claim_task` 取回当前 id。
4. 确认：`patent_teams_status` 中该任务的 `attempt_id` 非空，并且带该 id 的更新成功。

归档团队无需迁移：其任务保留归档时撤销能力后的形态，团队工具也不会再寻址到它们。
