# W4-3b 回源与修复记录：patent-teams 团队

- 日期：2026-12-15
- 分支：`fix/patent-w4-3b-teams`（基线 `origin/master`）
- 范围：`reports/patent-quality-wave4-plan.md` 顺序 6 的 W4-3 后半：`reports/patent-quality-w6-compliance.md` W6 S7 10 条（`S7-02/03/04/05/06/07/08/12/14/16`）、S8 10 条（`S8-02/03/04/05/06/07/08/09/10/11`）与 `G-W6-GAP-S8` 1 条，共 21 条。
- 口径：21 条全部回源并闭合（`S7-05` 为树上已有声明，本次核对双语 preset 说明；`G-W6-GAP-S8` 回源为有意公开能力而非绕过，服务写权限路径在 S7-16 同步收口；其余 19 条本次修复或补测试）。W4-3a（`patent-workflow`，18 条）另分支。

## 1. W6 S7：patent-teams 源码（10 条，全部 fixed）

| ID | 现状与证据 |
|---|---|
| S7-02 | fixed：`spawnMember` 不再用 `restrictableNames()` 过滤 deny，始终把完整 `MEMBER_DENIED_TOOLS` 交给 `startActivation.toolFilter`；`deny` 接受继承面尚未提供的工具名。更新 `members.spec.ts`「keeps every denied name even when the captain scope does not list it yet」与模块/README 双语说明。 |
| S7-03 | fixed：`atomicWriteText` 将 `directWriteFallback` 设为 `false`，锁住的目标在重试预算后直接失败，不再退化为非原子直写；补齐关键错误码与原子写注释，更新 README 双语状态模型。`state.spec.ts` 同步断言阻塞重命名时以 `EISDIR` 失败。 |
| S7-04 | fixed：`scanTeams` 对每个团队目录逐条捕获损坏记录并跳过，一个坏 `team.json` 不再让 workspace 全部团队查找失败；`state.spec.ts` 新增损坏/畸形目录与健康团队共存的查找用例。 |
| S7-05 | fixed（回源确认，树上已有声明）：`packages/bundle/web-app/presets/patent.md`、`patent.zh.md` 与 `packages/patent/patent-teams/README.md`、`README.zh.md` 已明确 `approveCreation`/`approveClosure` 在审批策略为 `never`（例如 `danger-full-access`）时自动拒绝建队与收口，要求开启开关的部署保持可交互审批模式；preset 两个开关均为 `true` 且 `patent-preset.spec.ts` 钉住。 |
| S7-06 | fixed：`settleMailboxDelivery` 接受投递改走 `markMailboxDelivered`，只清租约并写入 `deliveredAt`，`readAt` 留到接收方经 `status` 读取时由 `acknowledgeMailbox` 标记，中断的回合不再让消息从邮箱消失；`scheduler.ts` 回退投递跳过已接受消息，并在提示中加入持久消息 id；实时唤醒文本同样携带 `[message id=...]`，回退前读取成员实时会话按 id 去重，避免崩溃窗口重投。新增调度器回退/去重/实时会话去重用例与服务器投递未读可见用例。 |
| S7-07 | fixed：`delete` 在第一把锁后循环检查新增成员——第二把锁发现并发 `add_member` 落盘时将其标 removed、撤销任务能力并写入，再回到退休/中断/静默等待循环，直到名单稳定后才归档；`service.spec.ts` 新增删除等待期间新增成员仍被退休的用例。 |
| S7-08 | fixed：`buildTeamStatus` 移除 captain 视角的 `kickTeam` 调用及 scheduler 依赖，`patent_teams_status` 成为只读快照（仅确认展示的收件箱页面），`status` 的信号改为在读取与确认前显式检查；`service.spec.ts` 新增「status 不 kick、不唤醒、任务保持 pending」用例，README/JSDoc 同步。 |
| S7-12 | fixed：新增配置 `maxTaskOutputChars`（默认 100000，正整数，写入 cordis.yml 与 config-catalog 双语），`updateTask` 在写入状态/质量门禁前以 `OUTPUT_TOO_LARGE` 拒绝超长输出；`status-view.ts` 将状态载荷中的任务输出截断至 300 字符（与工具渲染一致）。补边界测试与配置校验测试。 |
| S7-14 | fixed：`removeMember` 在成员已标 removed 落盘后，退休索引写入与 quiescence 等待失败均捕获并 logger.warn，不再把已提交的移除返回失败导致重试二次错误；补 aborted signal 与 `whenIdle` reject 两个用例。 |
| S7-16 | fixed：审批门从工具层下沉到服务：`PatentTeamsConfig` 增加 `approveCreation`/`approveClosure`，`PatentTeamsService.create`/`delete` 在变更前调用 `requireTeamApproval`（工具转发 callId 与 signal，直接服务调用走同一门禁），工具注册移除 `PatentTeamsToolOptions` 与审批分支。`index.ts` 将配置传给服务；补服务级审批/无应答 fail-closed 用例与真实工具运行时不可用用例。 |

## 2. W6 S8：patent-teams 测试（10 条，全部 fixed）

| ID | 现状与证据 |
|---|---|
| S8-02 | fixed：补审批 fail-closed 的行为测试——服务级 `create` 无批准应答者返回 `unavailable`（`approval-service` 用例），真实工具运行时经 `apply` 挂载 `approveCreation`/`approveClosure` 为 true 且无 `approval` 时 create/delete 均为错误结果（`tool-contract.spec.ts`）；出厂 preset 两开关由既有 `patent-preset.spec.ts` 钉住。 |
| S8-03 | fixed：`state.spec.ts` 新增损坏 `team.json` 目录不阻塞健康团队查找（覆盖 `findTeamByCaptain`/`findTeamByParticipant`），`service.spec.ts` 补损坏状态隔离可用行为不再触及全部工具。 |
| S8-04 | fixed：新增 `team-lock-atomic.spec.ts` 模块 mock 共享 `writeFileAtomic`，逐个断言 `mode`、`createParentDirectories: false` 与 `directWriteFallback: false`，本包不再只外包给共享库。 |
| S8-05 | fixed：`service.spec.ts` 补提交后失败语义用例（`removeMember` 已落盘后 quiescence 失败返回成功并告警、delete 既有 quiescence 失败用例与本次退休索引写入失败告警仍归档用例）。 |
| S8-06 | fixed：`delete` 增加可选 `teamId`（工具 `patent_teams_delete` 同步可选 `team_id` 参数与目录/双语说明），先校验团队存在与调用者为队长，一队长多队不再无法收口；补双队按 `team_id` 先关一队再关另一队、以及他人/未知团队拒绝用例。 |
| S8-07 | fixed：`status` 读即 ack 写入 README 双语状态模型（并明确 status 是只读快照、不 kick 不唤醒、只确认展示页面）；既有 ack 用例保留，新增 delivered-but-unread 经 status 读取后 `readAt` 置位的用例与 status 无调度副作用用例。 |
| S8-08 | fixed：`scheduler.spec.ts` 新增 `untrackMember` 丢弃陈旧快路径后重新扫描成员的真实状态事件用例；派发副作用继续由派发/回滚/成员 working 状态用例断言，并新增 status 零派发副作用用例。 |
| S8-09 | fixed：`service.spec.ts` 新增覆盖 9 类 `patent-teams/*` 事件的发射点用例（team-created/member-added/member-removed/task-created/task-updated/task-validated/task-gated/message-sent/team-deleted），并断言 task-gated/task-validated 载荷关键字段。 |
| S8-10 | fixed：`tool-contract.spec.ts` 扩展真实 ToolRuntime 用例，依次成功执行全部 12 个 `patent_teams_*` 工具（含 add/remove member、wait、archive、delete），并断言结果字段。 |
| S8-11 | fixed：`tool-contract.spec.ts` 参数化 12 个工具各传非法/缺失参数均被真实工具运行时拒绝（`isError: true`），覆盖 schema 必填、类型与参数对象校验。 |

## 3. G-W6-GAP-S8：总览与明细差（1 条，回源确认非缺陷路径）

- 结论：fixed（回源确认，不改变公开能力）。
- 证据：`claimTask(captain, { task_id, assignee })` 是工具 `patent_teams_claim_task` 的参数 `assignee` 明确公开的能力（工具说明写明 captain 可为成员认领，用于共享池/具名任务进入 claimed 并由成员随后 `update_task` 提交 attempt_id），`service-coverage-members.spec.ts` 钉住的是该工具路径，不存在绕过工具层审批的第二个未公开入口；审批开关只约束案件级 create/delete，本身不约束 claimTask。S7-16 已将 create/delete 审批下沉到服务，claimTask 的权限与 attempt 能力校验仍在同一服务方法内完成；`update_task` 仍要求成员 attempt_id 才可推进，因此 captain 代认领不能伪造完成。

## 4. 验证

- `pnpm run typecheck`：通过（5 gates，0 failed）。
- 测试：`pnpm vitest run packages/patent/patent-teams/tests` 21 文件 / 387 用例通过；`packages/bundle/web-app/tests/patent-preset.spec.ts` 37 用例通过。
- 覆盖率：`pnpm vitest run packages/patent/patent-teams/tests --coverage --coverage.include='packages/patent/patent-teams/src/**/*.ts'` 文件全部 100%（statements 1383/1383、branches 1080/1080、functions 321/321、lines 1224/1224）。
- 门禁：`pnpm run lint`（含 contracts-ready）、`pnpm run duplication`（0 clones）、`pnpm run test:docs`（31/31）、`pnpm run verify-export-jsdoc`、`pnpm run verify-tool-catalog`、`pnpm run verify-config-catalog`、`pnpm run verify-no-new-deprecated-api-uses`、`pnpm run build:check` 通过；`verify-translation-pairing --write` 已重录 `patent-teams/README` 与 `docs/tool-catalog` 配对。
