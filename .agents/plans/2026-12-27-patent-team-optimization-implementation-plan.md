# 实施方案 V1.1：专利团队完成率、协作质量与资源效率优化

**依据**：前一轮只读检查结论（仓库内代码、测试、preset、技能与录制快照；不使用 TNI 或真实运行遥测），叠加对 V1 的独立评审意见（基于 2026-12-27 当时的 HEAD 逐条核对源码、快照 harness、差异审计与门禁脚本）。

**原则**：先建立可回放的基线，再修复完成率缺口，最后做成本与延迟优化；每个工作包独立成 PR、可单独回滚；不削弱人工决策点、不绕过质量门禁和法条核验；动手前先核对本仓已有实现与上游差异审计，不把已有能力当缺口重造；共享校验规则收敛为纯函数，不在脚本与运行时各写一套。

**V1.1 相对 V1 的主要修订**

1. **纠正过时的基线判断**：`legal_gaps` 的 `search-coverage → search` 定向路由已存在（`packages/patent/patent-workflow/src/workflow/manifests.ts:382`）；`resumePaused` 的参数说明、顶层 `DESCRIPTION` 与工具结果中断提示均已存在（`patent-workflow-run.ts:590,403,1246`）；成员丢轮次 open 任务的 attempt 重开与重投已存在于 `claimDispatchTicket`（`scheduler.ts:280,290`）。
2. **收窄或移出高风险大工程**：通用阶段结果缓存（原 4b 后半）与带持久化游标的增量状态读取（原 WP-8 前半）移出本期、另行立项；4b 改为现有回退路由与回退范围的诊断及定向修正。原 WP-4c 文案纠错与 4a 提到第一批立即落地，不等待缓存工作。
3. **WP-3 改为“回补上游懒启动”**：按差异审计既定建议移植上游 `dispatchMember` 行为与测试，并补齐 `member.id` 非空约束、邮箱兜底投递顺序、`member-added` 事件与 `ui-patent-teams` 客户端投影链路。
4. **WP-1 / WP-2 重新对准真实缺口**：stale 告警改为基于实时 `activity` 与可配置宽限期的纯投影判据，打回阈值告警直接由既有 `gateRejections` 计算、不新增 session 事件；WP-2 聚焦死进程遗留 `reassigning` handoff 与重启后首次 kick，消除“无条件重派 open 任务”与“重复调用幂等”的矛盾。
5. **WP-5 保证审批载荷与落盘内容一致**：删除“`create` 前持久化团队记录”（不可行）和无约束的“计划摘要”字段；拆为 5a 确认分级文案（先行）与 5b 结构化 `create` 原子建队（审批载荷即持久化输入，放在 WP-3 之后）。
6. **WP-7 按技能表格真实形态重写并提前**：处理 4 列/5 列差异、依赖单元格中文括注、`manifestId` 单行引用与 stage 序列引用的差异、可选成员与别名；排在 WP-5 改表格之前。
7. **补齐快照回放机制细节与 CI 门禁**：WP-0 明确 `replay.override.json` + `{{fromRequest:...}}` 动态参数替换、审批开关隔离与子会话规模控制；统一验收补单文件覆盖率门禁、`gen-sdk-preset-patches`、`gen-tool-catalog` 与升级指南必做项。

## 一、实施顺序与 PR 切分

| 批次 | 工作包 | 对应建议 | 依赖 | 风险/规模 | 主要交付 |
|---|---|---|---|---|---|
| 第一批（可并行） | WP-0 团队录制快照基线 | #2 | 无 | 中/中 | 最小团队完成链路与失败分支的 keyless 快照 |
| 第一批（可并行） | WP-4c 返工表述纠错 | #5 | 无 | 低/极小 | 消除 `SKILL.md:84` 与 `:212` 的直接矛盾 |
| 第一批（可并行） | WP-4a 后台审批门前台续跑文案与约束 | #5 | 无（与 WP-4c 同批） | 低/小 | 技能写明 `caseId + resumePaused` 续跑与 `artifacts` 互斥 |
| 第一批（可并行） | WP-7 场景与任务 DAG 门禁扩展 | #9 | 无 | 低/中 | 7 个场景的 DAG、负责人、人数与 manifestId 校验 |
| 第二批 | WP-1 生命周期告警与质量门打回阈值提示 | #1、#11 | WP-0 | 低/小 | 失败依赖、宽限期 stale、`reassigning` 卡死、打回阈值告警 |
| 第二批 | WP-2 冷恢复对账 | #4 | WP-0、WP-1 告警口径（对齐 stale 定义） | 中/中 | 死 `reassigning` 清理与重启后受约束 reconcile |
| 第二批 | WP-5a 确认分级文案与去重确认 | #7（文案部分） | WP-7（若同步改动任务表） | 中/小 | “阻塞决策 / 非阻塞异步展示”分级文本与单次执行点审批口径 |
| 第三批 | WP-3 成员懒启动（回补上游） | #3 | WP-0 | 中/中 | 移植上游懒启动，首个任务或未读邮箱才启动成员 |
| 第三批 | WP-6 角色默认路由与运行摘要 | #8、#10 | WP-0 | 中/小 | 按角色路由配置（默认空）与纯投影运行摘要 |
| 第三批 | WP-8 紧凑状态载荷与受控并发 kick | #12 | WP-0、WP-3（联调懒启动成员状态展示） | 中/小 | 无状态字段裁剪；`allSettled` 并发派发 |
| 第三批 | WP-5b 结构化 `create` 原子建队 | #7（载荷部分） | WP-3、WP-7 共享 DAG 校验规则、产品确认 | 高/大 | `create` 一次携带成员与 DAG，审批载荷与原子落盘一致 |

说明：

- **移出本期、另行立项**：通用阶段结果缓存与跨 run 阶段复用（原 4b 后半）、基于持久化单调游标的增量状态读取（原 WP-8 后半）。两者分别涉及交付溯源/回执契约与持久化状态版本号语义，先单独写契约评审再排期。
- WP-4b（收窄后的回退路由诊断）无独立排期阻塞，若诊断发现纯配置/信号映射小修可在第二批顺带做；若需改回退状态键语义则单独立 PR 评审。
- 不要在同一条 PR 中混合状态模型、审批语义与调度并发改动；WP-5b 默认需产品确认后才开工，未确认前不阻塞 WP-3、WP-6、WP-8。

## 二、逐工作包设计

### WP-0：团队录制快照与基线口径

**目标**：在任何行为改动前先钉住团队协议、状态文本、失败路径的当前行为，产出后续 WP 可对照的 keyless 回放基线。

**改动范围与场景最小集**

- 在 `snapshots/session/` 新增 `patent-team-*` 场景（`profile: headless`，场景目录内用 `cordis.yml` 挂载补丁），最小集合控制在 **1 队长 + 1～2 个成员**，不录 5～7 人并发大场景：
  - `patent-team-basic`（正常链路）：`create → add_member（1 人）→ create_task → 成员 claim → 成员 update(completed) → 队长 wait/status → delete`。
  - `patent-team-blocked-failure`（失败依赖）：`t1` 失败（或取消）导致依赖它的 `t2` 阻塞，队长 `status` 观察当前 `lifecycle_warnings`。
  - `patent-team-gate-bounce`（质量门打回）：带 `worker` 契约的任务提交缺硬字段或低于阈值的 output，`completed` 被打回为 `in_progress` 且 `gateRejections` 自增，再次提交合规 output 后完成。
  - `patent-team-create-rejected`（建队审批被拒）：开启 `approveCreation` 并挂载拒绝应答者，`create` 以 `rejected` 失败关闭且不落团队目录。
  - `patent-team-seeded-stale`（预置 stale 任务，**不模拟两进程并发**）：通过场景本地预置 fixture（在 `dsh` 插件挂载阶段向配置的 `stateDir` 预写一份合法的 `team.json` 与目录）放入 `claimed`/`in_progress` 记录后冷启动队长会话，观察重启后首次 `status` 的呈现；真正的 service 重建恢复测试放 WP-2 单测。
- **遵守 `snapshots/AGENTS.md`**：只通过 `dsh` profile 启动与公开协议/工具驱动；预置 fixture 若不可避免，只负责在测试进程内预置磁盘状态，不新增 CLI 入口、隐藏模式或独立可执行场景驱动器；如需 commit 工作区产物才设 `workspace.final`，团队默认 `stateDir` 不在工作区，不设该项。

**必须显式处理的回放机制（方案实施的硬性前置）**

1. **`attempt_id` 动态能力值替换**：成员 `update_task` 强校验 `args.attempt_id === task.attemptId`（`packages/patent/patent-teams/src/task-ops.ts:621`），而运行时每次 `beginTaskAttempt` 都生成新 UUID（`state.ts:102`）。录制参数里的旧 UUID 在回放时会触发 `STALE_ATTEMPT`。所有含成员 `claim/update` 的场景使用场景本地 `replay: override: true` + `replay.override.json`（参照 `snapshots/session/patent-plantask-recovery/snapshot.yml` 与 `replay.override.json`），在队长与成员子会话的脚本中用 `llm-replay` 的 `{{fromRequest:<regex>}}` 占位符从实时请求消息（派工 prompt 的 `Attempt id: ...` 行或 `claim_task` 工具结果 JSON）提取当前 `attempt_id` 并填入 `update_task` 参数（机制见 `packages/test-support/llm-replay/src/index.ts:618-668`）。**不修改正常化器掩盖差异。**
2. **审批开关隔离**：patent 预设默认 `approveCreation: true`、`approveClosure: true`（`packages/bundle/web-app/presets/patent.patch.yml:387-388`），无应答者或 `never` 策略下会 fail-closed（`README.zh.md:119`）。因此：
   - 除 `patent-team-create-rejected` 外的场景，在 `cordis.yml` 显式关闭 `approveCreation` 与 `approveClosure`（或显式挂载放行应答者，优先后者以贴近真实部署语义；若选关闭须在 `snapshot.yml` 场景说明中注明）。
   - `patent-team-create-rejected` 保留 `approveCreation: true` 并挂载确定性拒绝应答者，断言失败关闭。
3. **工作区与状态目录**：`patent-teams` 默认 `stateDir` 为 `join(resolveDshHome(), 'patent-teams')`（`src/index.ts:130`），落在快照 harness 的临时 DSH home 下、不进工作区；`stateRootOf` 支持绝对路径（`team-lock.ts:91`）。场景 patch 不要把 `stateDir` 指到相对 cwd 的目录，否则触发 `a changed workspace requires workspace.final`（`packages/test-support/session-snapshot/src/suite.ts:1608`），且 `team.json` 内含 `Date.now()` 与 `randomUUID()` 无法逐字节比对。
4. **多子会话绑定与 sidecar 归属**：成员是独立子会话（child role，`session.<ordinal>.jsonl`）。兄弟角色按目录顺序绑定，子会话 `createdAt` 并列顺序存在专门回归测试（`snapshots/session/headless.snapshot.ts:1333`）。把成员数限制在 1～2 个以降低并发边沿交错不确定性；`snapshot.yml` 配好 `header.class`/`pin` 以及子会话 prompt、工具 schema 的 `systemPromptSource`/`toolSchemasSource` 归属（参照现有含子会话的场景）。成员 persona/welcome 在子会话首条 user prompt 与系统提示中，快照比对覆盖子会话日志与请求头。
5. **预设默认单会话约束**：patent persona 默认走单会话、团队流程需用户明确指示（`patent-preset.spec.ts:836` 附近锚点测试，preset 自述无录制会话回放 persona 文本与技能文本）。WP-0 场景的用户输入必须**明确指示组建专利团队并使用 `patent_teams_*` 工具**，或在场景 patch 中显式挂载所需团队工具行，避免模型脚本与 persona 路由规则冲突。
6. **原 `#2` 观察口径保留**：`snapshots/session/` 当前无包含 `patent_teams_` 工具调用的用例（`team-*` 前缀场景属于 `packages/team` 的另一套团队实现，不是 `patent-teams`）；录制完成后把“已有 `patent-teams` 会话回放基线”写回 README/技能测试注释，修正 `patent-preset.spec.ts:835,863` 处“No recorded session replays...”的适用说明（若新增了 persona/技能回放场景则同步更新测试断言口径，否则保留原 persona 锚点测试并注明工具链路已有回放覆盖）。

**验收**

- `pnpm run test:snapshot -t patent-team` 在无 API key 下回放通过（测试名形如 `replay patent-team-... through dsh --profile headless`，见 `snapshots/session/headless.snapshot.ts:1471`）。
- 故意改动成员 welcome 提示（`members.ts:377`）、`status` 状态渲染或 `lifecycleWarningsFor` 告警文本时，至少一条快照 diff 失败，证明快照约束模型可见行为。
- `replay` 模式重跑两次结果一致，无时间戳/UUID/子会话顺序抖动。

---

### WP-1：生命周期告警与质量门打回阈值提示（纯投影，不新增事件）

**目标**：把“任务卡死但没人知道”变成 `patent_teams_status` 上可操作的告警，同时避免把正常调度瞬态报成异常。

**改动范围**

- `packages/patent/patent-teams/src/status-view.ts` 的 `lifecycleWarningsFor`（现 `:54-65`）扩展为纯函数告警投影：
  - 保留并优化现有两类：队长持有且依赖已完成的 `claimed` 任务、依赖已满足但仍 `pending` 的就绪任务。
  - 点名 `failed` / `cancelled` 终态任务，以及对每个受阻后代列出阻塞链（`t2` 因 `t1 (failed)` 受阻），提示可执行动作：`patent_teams_reassign_task` 重试失败/取消任务（终态任务唯一重开路径，`task-ops.ts:610`）或取消下游。注意 `lifecycleWarningsFor` 现有 `continue`（`status-view.ts:57`）会跳过依赖未满足任务，需先计算失败/取消集合，再单独推导受阻后代闭包，不能被该 `continue` 短路。
  - 点名 `reassigning === true` 的卡死候选：仅做状态呈现（`reassigning` 持续存在本身需结合 WP-2 对账恢复，文案提示“存在未完成改派，可重试 reassign 或走恢复对账”，不在 `status` 内做任何状态修复）。
  - 新增 **stale 开放任务告警（纯投影 + 可配置宽限期）**：任务为 `claimed` / `in_progress`、`reassigning !== true`，且该 assignee 成员**实时活动非 `'running'`**、**距 `task.updatedAt` 已超过宽限期 `staleTaskWarningMs`**。实时活动来自 `memberActivity`（返回值 `'running' | 'idle' | 'ready'`，不在内存为 `'ready'`，`members.ts:612-623`；`status-view.ts:101` 已把该值放进 `member.activity`），**不单独使用持久 `member.status`**（它只是 `agent/status` 边沿镜像，且成员收工时会先落盘 `'idle'` 再 kick，`scheduler.ts:447-451`）。告警文案提示“可等待调度重试或用 `reassign_task` 改派”。
  - 移除原提议中“成员已移除但仍有 open `claimed` 任务”的常规分支：`removeMember` 已在团队锁内把所有非终态任务 `invalidateTaskAttempt` 退回 `pending`（`member-runtime.ts:251-259`），正常路径不会产生该组合。
  - 新增 **质量门打回阈值告警（纯投影）**：当 `task.status !== 'completed' && (task.gateRejections ?? 0) >= gateRejectionWarningThreshold` 时输出告警并附最近 `gateFeedback` 摘要。**不新增 session 事件类型、不改持久化字段**（`gateRejections` 已在 `task-ops.ts:648` 持久化并已在 status 输出 `gate_rejections`）。保留现有 `patent-teams/task-gated` 事件与 `task-gated` 后的状态流不变。
- **可配置项（遵守“插件内不硬编码可调参数”）**：在 `patent-teams` 的 `Config` 增加经过校验的字段，例如：
  - `staleTaskWarningMs`（正整数毫秒，默认值如 `120_000`，schema 校验 `z.number().int().positive()`）；
  - `gateRejectionWarningThreshold`（正整数，默认值如 `3`）。经 `StatusViewHost` 显式传入 `status-view.ts`（与现有 `deliveryLeaseMs` 传参模式一致），不在 `lifecycleWarningsFor` 内写死魔数。
- 更新 `README.md` / `README.zh.md` 与 `README.i18n.yaml`（状态载荷字段与告警说明、固定渲染长度说明——注意 `lifecycle_warnings` 条数若新增上限需在 README 同步），以及 preset 相关告警文案锚点测试（若技能提及告警处置则同步技能，但不改变确认门与质量门判定）。

**证据锚点（已复核行号）**

- 依赖仅以 `completed` 为满足条件：`state.ts:38-41`；`failed`/`cancelled` 无出边：`state.ts:47-55`；`reassign_task` 是 failed/cancelled 的重试路径：`task-ops.ts:610`、`reassignTask` 仅拒 `completed`（`task-ops.ts:398`）。
- 现有 `lifecycleWarningsFor` 跳过 `reassigning` 与依赖未满足任务：`status-view.ts:54-63`。
- `removeMember` 退回非终态任务：`member-runtime.ts:251-259`；持久 `member.status` 镜像更新顺序：`scheduler.ts:441-451`。

**验证方法**

- 单测：`t1` failed，`t2` 依赖 `t1`、`t3` 依赖 `t2`，断言 `lifecycle_warnings` 点名 `t1` 并列出受阻后代 `t2`、`t3`；`reassign_task` 重试 `t1` 完成后对应告警消失。
- 单测（宽限期 fake clock 控制 `Date.now`）：任务刚 `claimed`/`in_progress` 且成员 `idle` 时不报 stale；超过 `staleTaskWarningMs` 且实时 `activity` 非 `'running'` 才报；`activity === 'running'` 不报。成员被移除后任务回 `pending` 不误报旧 stale 文案。
- 单测：连续打回第 `threshold - 1` 次无阈值告警，第 `threshold` 次出现；提交合规 output 完成 `completed` 后阈值告警消失（未完成任务打回计数仍在时告警保留或按方案定义说明，二选一写死并测试）。
- 配置校验测试：非法阈值（0、负数、非整数）在加载时 fail-loud。补对应快照刷新（`test:snapshot:refresh` 仅限预期内文本 diff）。

**回滚**：纯状态投影与告警增强，无持久化 schema、无新 session 事件、无审批契约变更，可直接 revert PR。

---

### WP-2：冷恢复对账（聚焦死 `reassigning` 与重启后首次 kick）

**目标**：进程重启或队长会话冷恢复后，团队能在不依赖“队长碰巧发起新任务/发消息”的情况下恢复推进，并自动清理死进程遗留的改派中间态；不破坏 `status`/`wait` 只读契约。

**已核对的现状（避免重复造已有能力）**

- **成员 open 任务丢轮次重投已存在**：`claimDispatchTicket` 优先取 `memberOpenTask(fresh, currentMember.name)`，找不到才取 `nextReadyTask`，随后 `beginTaskAttempt`（attempt +1、换 `attemptId`）投递（`scheduler.ts:280-290`；已有测试 `scheduler.spec.ts:332` `prefers an owned open task when an idle member lost its turn`）。
- **离线成员不是投递障碍**：`isMemberAvailable` 对不在 `ctx.agents` 的成员返回 `true`（`scheduler.ts:142`），`deliverToMember` 经 `ctx.subagents.sendMessage` 投递 continuable 子代理（`members.ts:489`）；`memberIndex` 未命中时会回退 `findTeamByParticipant` 扫描并回填缓存（`scheduler.ts:454-477`）。
- **真正的缺口有两个**：
  1. 死进程留下的 `reassigning: true` handoff：`activeHandoffs` 是进程内 Set（`task-ops.ts:158`），不在集合中的持久 `reassigning` 允许被 `reassignTask` 恢复（`task-ops.ts:401-403`）；但调度器 `nextReadyTask` 跳过 `reassigning === true`（`scheduler.ts:147`），`claimDispatchTicket` 取的 `memberOpenTask` 也不会处理 pending+`reassigning` 的自动清锁——于是死进程遗留的改派中间态**永远不会被调度器自动推进**，除非队长恰好手动 `reassign_task` 该任务。
  2. 重启后 `status` 只读不 kick（`status-view.ts:9`、`service.ts:471` 注释），`wait` 只监听本进程广播（`README.zh.md:118`）；若没有新任务/新消息触发 `kickTeam`/`kickMember`，已就绪任务和可恢复的改派就停着不动。

**改动范围**

- **保持 `patent_teams_status` 与 `patent_teams_wait` 只读语义不变**（`status` 不 kick、不唤醒成员；邮箱页确认语义维持现状）。
- **新增服务层 `reconcile(workspace, teamId, ...)` 显式对账方法（内部走团队锁与现有 `kickAfterPersist`）**，做且只做三件事：
  1. **死 handoff 清理**：对 `task.reassigning === true` 且 `task.handoffId` 不在本进程 `activeHandoffs`（需从 `task-ops.ts` 导出一个只读判定辅助函数，不复制模块级 Set）的任务，在团队锁内复核后清 `reassigning` / `handoffId`，恢复为可认领的 `pending`（保留或清空 `assignee` 的规则写死：原 `assignee` 成员仍存在且非 `removed` 则保留定向，否则清 `assignee` 回公共池），递增 `attempt` 只在后续实际 `claimDispatchTicket` 认领时发生——**清理 handoff 本身不开新 attempt**。本进程 `activeHandoffs` 内的 handoff 绝不触碰。
  2. **退役/移除成员悬挂能力校验**：若某 open 任务的 `assignee` 对应成员已 `removed`（历史脏数据防御分支），用 `invalidateTaskAttempt` 退回公共池；正常成员不做无差别重开 attempt（避免把正在跑或刚投递的任务 attempt 作废）。
  3. **触发一次 `kickTeam`**（复用现有 `kickMember` 串行队列与 `claimDispatchTicket`），由现有认领逻辑决定哪些 open 任务需要重开 attempt 并唤醒成员；`kickTeam` 自身要处理“队长当前 live 不在内存则跳过”的 `liveCaptain` 语义（`scheduler.ts:135`）。
- **暴露方式（默认优先不新增模型工具，开工前定死一种）**：
  - **首选方案 A（无新工具，推荐默认）**：在队长会话冷恢复/插件挂载完成且发现该 workspace 存在活跃团队时，自动执行一次受约束 `reconcile`；通过 `Config` 字段 `autoReconcileOnMount`（布尔，默认 `true` 或显式配置，按仓库默认值规则定）与 `reconcileMinIntervalMs`（防抖/最小间隔，正整数）控制，避免与 `agent/status` 观察者并发重复 kick。并发去重键复用团队锁或进程内 per-team reconcile promise 去重。
  - **备选方案 B（仅当产品/调试明确要求模型可主动恢复时才加 `patent_teams_resume` 工具）**：工具仅允许队长调用，必须加入 `MEMBER_DENIED_TOOLS`（`members.ts:47`）并更新 `member-tool-scope.spec.ts`、`tool-contract.spec.ts`；工具数从 12 变 13，同步更新 `README.md`/`README.zh.md` 中“十二个工具”（`:52`、`:86`、`:105` 等处）、`docs/tool-catalog*.md`（`pnpm run gen-tool-catalog`）、工具 usage 段落、KV cache 体积说明与升级指南。注意新增常驻工具 schema 会增大每个会话的固定提示开销，与本方案降 token 目标存在张力。
- 更新 README 双语文档（对账触发条件、幂等语义、不改 `status`/`wait` 只读性、单进程串行边界）与升级指南（若启用挂载自动对账或新增工具，属外部可感知行为，必写升级指南）。

**幂等语义定义（替代 V1 互相冲突的口径）**

- 对同一份持久状态重复调用 `reconcile`：
  - 第一次已清理的死 `reassigning` 第二次不再清理（状态幂等）；
  - 已被第一次 kick 投递且成员 live 状态为 `running`（或不在可用窗口内）的任务不会被再次 `beginTaskAttempt`——这依赖现有 `kickMember` 的 `isMemberAvailable` 与 `claimDispatchTicket` 锁内复查，测试必须构造**可控延迟的 `sendMessage`** 覆盖“第一次投递尚未被成员消费/状态尚未翻转”的并发第二次 `reconcile`，确保不重复递增 attempt；若现有 `kickMember` 在该窗口下不能天然去重，则在 reconcile 内增加进程内 per-task 最近派发去重窗口（`Config` 可配毫秒数）或让 `reconcile` 串行复用同一 per-team 队列，测试验证后选定。

**验证方法**

- 单测 1（死 handoff）：持久化 `reassigning: true` + `handoffId`（不在当前进程 `activeHandoffs`）的任务，重建 service 调用 `reconcile`，断言 `reassigning` 清除、回到可调度 `pending`、只被派发一次；本进程正在进行的 handoff（将 `handoffId` 加入 `activeHandoffs`）不被触碰。
- 单测 2（正常 claimed 幂等）：成员 live 为 `running` 时重复调用 `reconcile` 不改变 `attempt`/`attemptId`、不重复 `sendMessage`；成员离线且任务超窗后 `reconcile` 走现有 `claimDispatchTicket` 恢复一次。
- 单测 3（只读保护）：仅调用 `status` 或 `wait` 不改变 `team.json`（邮箱页确认除外）、不触发 `reconcile`。
- 边界测试：并发 `reassign_task`、退役成员、已归档团队（`archive/` 下记录不被扫描恢复）、`liveCaptain` 不存在时不投递。若采用方案 B，补齐非法参数、成员越权调用拒绝测试与工具目录 diff。
- 录制快照：在 WP-0 `patent-team-seeded-stale` 场景基础上，验证开启自动对账后冷启动队长能对预置死 `reassigning`/就绪任务推进（用确定性单成员脚本，避免多成员交错）。

**风险与回滚**：新恢复副作用集中在独立模块，配置开关可关闭（首选方案 A 提供 `Config` 开关）；独立 PR 回滚不影响既有 12 个工具（首选方案下连工具目录都不变）。

---

### WP-3：成员懒启动（回补上游懒启动）

**目标**：消除“加入即启动、首条消息是等待任务的 welcome 空转轮次”，降低建队启动成本与未派工成员模型开销；直接对齐差异审计给出的上游方案。

**基线与上游依据**

- 差异审计 `.agents/audits/2026-12-08-patent-teams-upstream-divergence.md` 明确记录：上游 `v0.1.23` 已实现成员懒启动（`member.id === ''` 时由调度器启动、任务文本作首个 prompt），本仓移植时回退为“添加即启动”；审计 §6.3（`:169`）与对照表（`:159`）明确建议 **“回补上游懒启动：移植上游 `dispatchMember` 的行为与测试，而不是重新设计”**。
- 上游源码获取：先从上游发布包/git 版本（审计基线 `0.1.23`）取得 `dispatchMember` 与其懒启动测试作为移植蓝本；若上游包不可直接拉取，按本仓 `subagents.startActivation` / continuable 冷恢复契约等价实现，但在 README 差异登记中注明参照版本。审计同时提醒 `0.1.24` managed activations／冷恢复宿主契约适配（`:170`）与本项直接相关，移植时须核对本仓 `ctx.subagents` 当前契约，不照搬过期 API。
- **修正 V1 的状态描述错误**：`TeamMember.status` 只有 `'idle' | 'working' | 'removed'`（`state.ts:374`），**不存在 `spawned` 状态**。未启动态不由 `status` 枚举表达，沿用上游约定以 `member.id === ''` 表示“已登记、未 spawn”。

**改动范围（含 V1 漏掉的完整链路）**

1. **持久化校验与身份约束**：
   - `state.ts` 的 `isTeamMember` 允许 `status` 仍为 `'idle'`，`isTeamState`（`:432`）改为：未启动成员允许 `id === ''`，但**非空 `id` 必须保持唯一**、非空 `id` 不得与队长 session id 冲突；已启动成员规则不变。
   - 检查 `state.ts` 与 `status-view.ts:101` 的 `v8 ignore` 注释（原注释“durable state validation rejects empty member ids”不再成立，需改写并去掉对应 ignore，让 `activity` 在 `id === ''` 时明确返回 `'unspawned'`）。
2. **登记而非立即 spawn（`member-runtime.ts` / `members.ts`）**：
   - `addMember` 做 admission 校验与 LLM 路由预解析（校验 provider/model 参数合法性，解析结果存入 `member.provider/model/reasoningEffort`，spawn 时仍复核可用性），持久化 `id: ''` 的 `TeamMember`，**不调用 `spawnMember`**。
   - `addMember` 末尾不再做 `trackMember`（空 id 不入 `memberIndex`）与无意义的 `kickMember` 空跑；改为触发一次针对该成员的可启动性检查（若有就绪任务或未读邮箱则启动）。
   - `patent-teams/member-added` 事件契约（`member-runtime.ts:189-194`）：当前 `memberId: SessionId(member.id)` 不能写空串 session id。二选一并写进契约：
     - **推荐**：未启动成员持久化时**暂不发送 `member-added`**，在首次 spawn 成功、回填 `member.id` 落盘后再发 `member-added`（`memberId` 为真实子会话 id），避免改动事件 schema；同时在 `status` 投影中成员行已可见（未启动成员 `activity: 'unspawned'`），队长与 UI 仍能看到名册。若产品要求“登记即见团队卡片”，再采用给 `member-added` 增加可选 `pendingStart: true` 或允许 `memberId` 缺省的事件演进（须带 `ignorable: true` 兼容读者，并同步 Web 投影与快照）。选定后写进 `event-types.ts` JSDoc 与测试。
3. **调度器懒启动（`scheduler.ts`）**：
   - 启动触发条件放在 `kickMember` 的成员串行队列 `serialize(queueKey)`（`scheduler.ts:387`）内，保证**同一成员同一时刻只有一次启动流程**：
     - 首先处理 `member.id === ''` 分支（现在 `:393` 直接 return，`:279` `claimDispatchTicket` 也拒绝空 id）：当成员 `status !== 'removed'` 且存在**就绪任务候选**（`hasDispatchCandidate`）**或存在未投递邮箱消息**（`readUnreadMailbox` 中有 `deliveredAt === undefined` 的记录）时，执行首次 spawn。
     - **必须覆盖邮箱路径**：现有 `kickMember` 先 `deliverMailboxFallback` 再认领任务（`scheduler.ts:395-408`）。若只按任务触发懒启动，队长对未启动成员 `send_message` 后该成员永远不会醒来。因此未启动成员 spawn 后的首条 prompt 规则：若有就绪任务，以 `assignmentPrompt(ticket, ...)` 作为首条 prompt（替代 `memberWelcome`，与上游一致），先走 spawn 的 `startActivation(prompt)` 投递；若无任务但有未读邮箱，则 spawn 首条 prompt 用 fallback 邮箱文本（或 `sendMessage` 跟进），并正确结算 mailbox lease/delivered 标记。
   - **spawn 与落盘的竞态与孤儿回收**：
     - spawn 在团队锁外执行（避免阻塞其他成员与任务变更）；spawn 成功后进入团队锁重读 `team.json`：若成员已被并发 `removeMember`/`delete` 标记 `removed` 或删除，或另一并发方已写入 `member.id`（防御分支），立即将本次孤儿会话写入 retired 名单并 `interruptMember`（复用 `member-runtime.ts:207-221` 的孤儿退役逻辑），绝不覆盖新 `member.id`。
     - 正常落盘时写入 `member.id` 并调用 `scheduler.trackMember(member.id, team.id, member.name)`；若 spawn 后落盘失败，同样退役孤儿会话并抛错/告警，任务保持 `pending` 可重试。
     - 任务认领与 attempt 顺序：spawn 成功并落盘 `member.id` 后再走现有 `claimDispatchTicket`（此时 `member.id !== ''`，无需放宽 `claimDispatchTicket:279` 的非空校验，降低改动面）；若 `claimDispatchTicket` 或首次投递失败，复用 `rollbackFailedDispatch` 把任务退回 `pending`，已 spawn 的成员保留存活但回到 `idle`（不重复 spawn）。
   - **成员 prompt 与 persona**：`spawnMember` 增加可选初始 `prompt` 参数（默认仍 `memberWelcome(team)` 供非懒路径兼容，或统一由懒路径传任务 prompt）；任务首 prompt 中保留 `Attempt` 与 `Attempt id`（`assignmentPrompt` 已含，`scheduler.ts:174` 起模板字符串），方便成员后续 `claim_task`/`update_task` 对齐 `attempt_id`。
4. **生命周期兼容**：
   - `removeMember`（`member-runtime.ts:269-286`）：未启动成员 `id === ''` 时不写 retired 空 id、不发空 `SessionId` 的 `member-removed`（或事件仅在 `id !== ''` 时携带/发送，与上面 `member-added` 决策保持一致），仅标 `removed` 并退回任务。
   - `delete` / `archive` / `service.ts:537` 的 `member.id === ''` 分支：确认跳过空 id 的 interrupt/retire，不抛错、不产生遗留会话。
   - `memberActivity`（`members.ts:612-623`）：`listDescendants` 只列出已 spawn 子会话，`status-view` 对 `id === ''` 直接给 `activity: 'unspawned'`（`status-view.ts` 的 `activity` 联合类型/文档同步扩展 `'unspawned'`）。
5. **Web 客户端团队投影（V1 漏列）**：`packages/client/ui-patent-teams` 当前用 `member.memberId` 做 React `key`、`avatarGradient(memberId)` 与 `openSession(member.memberId)`（`TeamsSections.tsx:107-110`、`TeamsDashboard.tsx:261-273`）。若 UI 折叠自 `team.json` 的 `memberId` 为空串（或未启动成员尚无 `member-added` 事件但出现在成员列表），需确认 `ui-patent-teams` 的数据来源（session 事件折叠还是磁盘快照接口），并在 `TeamsSections`/`TeamsDashboard` 中以 `name` 作为未启动成员的稳定 key、`memberId` 为空时禁用点击打开会话并展示“未启动/待派工”状态；补齐客户端单测（若该包 UI 文案属 locale 管理，走既有字典，不硬编码英文文案）。
6. **README 差异登记与双语文档**：更新 `packages/patent/patent-teams/README.md` / `README.zh.md` / `README.i18n.yaml`：成员生命周期、未启动态 `activity: 'unspawned'`、首条 prompt 语义、孤儿回收；按差异审计建议把“懒启动回退”更新为“已回补上游懒启动（注明上游参照版本与本地领域化差异）”。写升级指南（成员 `add_member` 返回后成员不再立即拥有运行中会话、首 prompt 变化，属外部可感知行为）。

**验收与验证**

- 单测：加入未获任务且无邮箱消息的 `add_member` 后 `startActivation` 调用次数为 **0**、`team.json` 中 `member.id === ''` 且通过 `readTeam` 持久校验、`status` 返回该成员且 `activity: 'unspawned'`。
- 单测：首个就绪任务到达只启动一次，首条 prompt 含任务 ID、`Attempt id` 且**不含**独立 welcome 空转轮；启动后 `member.id` 回填并 `trackMember`，成员能凭该 `attempt_id` 正常 `claim`/`update`。
- 单测（邮箱触发）：对未启动成员仅发 `send_message` 邮箱消息（无就绪任务）也会启动一次，且消息被投递/确认不重复。
- 并发测试：多个就绪任务同时到达与多次 `kickMember` 并发时 `startActivation` 只调用一次、`attempt` 不因重复 spawn 翻倍；spawn 进行中 `removeMember` 胜出时孤儿会话被 retire + interrupt 且 `member.id` 不被写回。
- 兼容测试：含已启动成员的旧 `team.json` 正常读取；`remove_member`/`delete`/`archive` 处理 `id === ''` 成员不报错、不留会话；事件与 `ui-patent-teams` 投影测试覆盖未启动成员无空 `SessionId`、无重复 React key。
- 快照：更新 WP-0 `patent-team-basic` 断言不再出现独立 welcome 轮次，模型在成员会话的第一轮即收到任务文本；`patent-preset.spec.ts` 与工具契约测试按新语义同步。

**风险与回滚**：独立 PR。提供 `Config` 开关（如 `lazyMemberStart` 默认 `true` 上线后可由部署临时切回 `false` 即时启动，作为运行时回滚护栏，稳定后再决定是否移除开关；若保留开关须走 schema 校验并写 README）。若出现调度竞态可直接 revert 本 PR 恢复即时启动。

---

### WP-4：重跑成本与审批门续跑（收窄版）

本工作包保留 4a / 4b / 4c 编号以便追踪原建议，但排期与范围调整：**4c 与 4a 提到第一批立即做；4b 只做现有回退机制的定向诊断与修正，不做通用阶段缓存。**

#### 4a. 后台审批门前台续跑：修正技能与补齐 `caseId` 纪律（低/小）

- **已核实现状（V1 误判部分）**：
  - 工具 `resumePaused` 参数说明（`patent-workflow-run.ts:590`）与顶层 `DESCRIPTION`（`:403`）**已经写明**：`resumePaused` 配合 `caseId` 复用恢复点、重新询问审批门而不授权；`approveStageGates` 开启时后台运行停在审批门是因为 approval service 只在 open turn 内应答，需前台重跑让门询问。
  - 工具结果中断提示**已经输出**“带 `resumePaused` 重跑可从本阶段继续并让门重新询问”（`patent-workflow-run.ts:1246`），`resumeNote` 也已区分“复用门前产出，从第 N+1 个阶段继续”（`:1333`）与“未找到可恢复的中断记录，本次整次重跑”（`:1331`）。
  - 因此**不需要改工具运行时提示逻辑**（最多复核 `DESCRIPTION` 中“rerun it in the foreground”一句是否顺带提示 `resumePaused`——若补充，属于工具 schema 描述微调，需跑 `gen-tool-catalog` 与 tool-schema 快照 diff；优先只改技能避免工具描述漂移）。
- **真正的缺口与改动**：
  - `packages/bundle/web-app/skills/patent/patent-team-composition/SKILL.md:214` 只写“后台运行同样停在审批门，须改前台重跑让门询问”，未给 `resumePaused` 路径。改为明确指引：**后台运行停在审批门后，前台用同一 `caseId` 加 `resumePaused: true` 续跑**，门前已完成阶段复用、审批门重新询问；`approveStageGates` 开启时仍不得传 `approveStageIds`（工具会拒绝）。
  - **必须同时写进技能的参数前置约束（V1 漏列，实操必踩）**：
    1. **首次后台运行就必须传 `caseId`**，否则后续没有可定位的持久中断记录（`resumePaused` 缺 `caseId` 会被参数校验拒绝，`patent-workflow-run.ts:893`）；
    2. `resumePaused` **不能与 `artifacts` 或 `approveStageIds` 同用**（`patent-workflow-run.ts:900,907`），前台续跑时不要把上一轮的 `artifacts` 原样带上；
    3. 若工具返回 `resumeNote` 提示“未找到可恢复的中断记录，本次整次重跑”，说明恢复点缺失或过期，本次会整跑，队长须如实告知用户成本而非宣称已复用。
- **验证**：增加或复用集成测试模拟后台运行停在审批门（保存持久中断记录），随后前台以同一 `caseId + resumePaused: true` 调用：断言恢复点被命中、门前阶段未重新执行、`review_gate`/`approval` 审批门再次询问、返回 `resumeNote` 标明复用；负例测试验证遗漏 `resumePaused` 或不传 `caseId` 时行为分别为整跑/参数报错，且模型能从返回文本区分。`patent-preset.spec.ts` 增加技能锚点断言。

#### 4b. 现有回退路由与回退范围诊断（仅定向小修，不做通用缓存）

- **已核实现状（V1 误判部分）**：
  - V1 提出的“针对 `legal_gaps` 的 `search-coverage` 回退做定向补检”**路由已存在**：`manifests.ts:382` 已有 `routes: { 'search-coverage': 'search' }`，`rewindTo` 默认值为 `'extract_problem'`（`manifests.ts:381`）。
  - 因此 `search-coverage` 信号命中时回退目标本来就是 `search` 而非 `extract_problem`；仍重跑的是从 `search` 起的**下游阶段序列**（`splice(rewindIndex)` + `clearStageOutputs`，`workflow.ts:667-674`），这是刻意的防陈旧输出清理。
  - 另外 `draft_review` 已有按类别路由（`manifests.ts:349-354`：`clarity → draft_claims`、`unity → claim_strategy` 等），且注释说明未命中路由的信号与新增类别回落到 `draft_specification`。
- **本工作包只做两件事**：
  1. **诊断测试（确定性执行器，不调真实模型）**：注入各类结构化 revision 信号（特别是 `search-coverage` 及常见未命中类别字符串），记录实际 `rewindTo` 与重执行阶段列表，回答“模型实际发出的信号类别名是否与 `routes` 键完全一致、未命中回落比例是多少、`search` 重跑后哪些下游确实必须重算”。若发现 `search-coverage` 未命中是因为 atom 发出的信号标签与 `routes` 键拼写/前缀不一致，修正映射并补测试；这类修正独立小 PR。
  2. **评估下游确定性/纯检查阶段的安全跳过（默认不改，除非证据充分）**：仅当能列出精确 **state 键读写依赖证明**（证明某下游阶段不读任何被回退阶段重写或清理的 state 键，且不改变交付回执与 `revision_ledger` 输入）时，才作为独立提案另提；否则维持 `splice` + `clearStageOutputs` 全量重算下游，不牺牲正确性换调用数。
- **明确不做的内容（移入第四节“不在本期范围”）**：不引入跨 run 或跨回退的通用阶段模型结果缓存，不改变 `clearStageOutputs` 防陈旧语义，不跳过 `review_gate` 前的质量账本重算（`manifests.ts:388-391` 注释要求 `draft_quality` 随回退重跑），不回退跨过审批门（`manifests.ts:398` 注释：manifest 校验禁止回退跨过审批门），不改变 `persistFilingReviewReceipt` 与 formal 交付回执语义。
- **验证**：确定性执行器测试记录各阶段调用次数与 `state` 键快照；若修正信号路由映射，断言 `search-coverage` 信号后 `extract_problem` 调用次数为 0、`search` 执行次数符合预期、未受影响的 `extract_problem` 上游结果保留。

#### 4c. 修正技能重跑表述（第一批立即落地，不等 4b）

- **改动**：消除 `SKILL.md:84`（t8“由 captain 重跑 manifest 对应段”）与 `:212`（“没有‘只跑某几个阶段’的入口”）的矛盾。`SKILL.md:84` 当前就是错误表述，**在第一批直接改为按现有真实能力描述**：“由 captain 重跑该 manifest（重跑时按 `retry` 配置与信号路由决定回退起点并执行下游；没有只跑任意指定阶段的外部入口）；重跑前如需先让用户过目返工范围，按确认分级规则执行”。
- 返工纪律段（`SKILL.md:89`“返工纪律：t8 的返工只能重跑 manifest…”）与执行面纪律中的“返工只能重跑”条目同步对齐 4a 的续跑口径：区分“审批门暂停后的续跑（`resumePaused`，复用门前产出、门重新询问）”与“返工触发的 manifest 重跑（按 `retry` 回退区间执行，门前已完成的非回退区间是否重跑取决于工具当前 `wantsResume` 逻辑——注意：不带 `resumePaused` 的普通重跑是**整次重跑**，不要把它写成只跑回退段）”。技能文案必须与工具真实行为逐字对齐，避免暗示普通返工重跑也会自动复用非回退阶段。
- **验证**：`patent-preset.spec.ts` 增加关键表述锚点测试（禁止再出现“重跑 manifest 对应段”）；WP-0 返工/失败分支快照同步更新。

---

### WP-5：建队审批合并与确认分级

本工作包拆成两个独立 PR：**5a 先行（文案与交互分级），5b 后置（结构化原子建队，需产品确认）**。

#### 5a. 确认分级文案与去重确认（中/小，需产品确认交互口径）

- **现状问题**：
  - `SKILL.md:19-26` 同时存在“组队方案先确认：在 `patent_teams_create` 之前用 `ask_user_question` 报给用户确认”（`:21`）与宿主 `approveCreation` 执行点审批（`:19`），以及 `:22`“每个环节的关键产出……在进入下一任务前汇总给用户看……不得连跑数个任务后一次性汇报”。
  - 审批理由当前只有队名与目标描述（`service.ts:214`），看不到成员名单与 DAG——但**在未实现 5b 之前，不声称审批请求里能看到真实 DAG**。
- **改动范围（文案与技能行为，不改工具参数）**：
  - 将确认点明确分为两类并逐条改写 `SKILL.md:19-26`（尤其 `:22` 全段，不能只改其中两三条）：
    - **阻塞决策（保留 HITL）**：建队方案（成员名单与任务 DAG）、权项布局与项数、修改方案与争辩路线、无效理由主备组合、诉请金额、最终签发与交付收口。保留 `review_gate` / `approval` manifest 审批门与 `approveClosure`。
    - **非阻塞进展（改异步展示）**：普通检索进展、格式检查回显、无争议中间稿回执等，改为写入团队事件/看板/任务 `output` 并在阶段汇总时一并展示；不再要求“每完成一轮任务都必须停下等用户回复才继续”，保留用户随时介入、随时叫停与未解决风险升级路径。
  - **建队重复确认二选一（默认推荐前者，列入 PR 描述请产品拍板）**：
    - 推荐：保留宿主 `approveCreation` 作为**唯一强制建队审批点**；`ask_user_question` 仅在 captain 拟定的方案存在多种角色取舍、需要用户先编辑/精简名单时使用，不再强制“先 `ask_user_question` 确认一遍、紧接着 `create` 再弹一次审批”。同时把技能中“建队前先把方案讲清楚”落实为 `create` 调用时把拟用角色与分工写进 `description`（`create` 已有 `description` 入参且审批理由已包含目标描述，`service.ts:214`），在 5b 未上线前让审批理由至少带上可读的分工摘要——注意这只是把文字放进已有 `description`，**不改变 `create` 落盘空队的结构，也不宣称绑定了后续 `add_member`/`create_task`**。
    - 备选：关闭 `approveCreation` 仅保留 `ask_user_question`——不推荐（弱化了宿主审批服务审计配对与 fail-closed 保证，`README.zh.md:52,119`），仅在产品明确要求时采用并写升级说明。
  - 同步检查 preset persona（`packages/bundle/web-app/presets/patent.patch.yml` 与 `sdk-preset` 生成副本）和 `patent-preset.spec.ts` 中关于确认点的锚点断言（如 `组队方案先确认` 等字符串），若保留该短语作锚点则确保正文含义一致。
- **验证**：
  - 服务/预设测试：保留 `approveCreation` 时建队拒绝、取消、`unavailable` 仍 fail-closed；`approveCreation` 开启时不再要求前置第二次强制 `ask_user_question`（技能锚点断言）。
  - 在 WP-0 快照基础上录制或刷新一条标准流程：统计阻塞用户确认次数并记录前后对比，断言必要法律策略确认点与 manifest 审批门仍在。无真实 keyless 录制条件时用确定性审批应答者计数断言。
- **风险与回滚**：交互产品语义变更，写升级指南（确认节奏变化）；纯文案与 preset 测试改动可独立 revert。

#### 5b. 结构化 `patent_teams_create` 原子建队（高/大，依赖 WP-3 与产品确认）

- **解决的问题**：`create` 当前只落 `members: [], tasks: []`（`service.ts:253-254`），后续要约 7 次 `add_member` + 10～15 次 `create_task` 才建出名册与 DAG。任何仅在 `create` 附加的“计划摘要”参数都只是模型自述，审批放行后模型仍可建出另一套成员与依赖。**审批载荷必须等于实际持久化内容。**
- **明确删除 V1 的不可能选项**：“在 `create` 调用前将计划摘要持久化到团队记录”不可行——`create` 前无团队目录与 `team.json`，且 `create` 会拒绝已存在的 team id（`service.ts:236`）。
- **改动设计**：
  - 给 `patent_teams_create` 增加可选入参 `plan`（或平铺 `members`、`tasks` 结构化数组，命名按工具现有 snake_case 风格统一）：包含初始成员 `{ name, role?, provider?, model?, reasoning_effort? }[]` 与任务 `{ id?, subject, description?, dependencies?, assignee?, worker? }[]`。
  - **校验**：复用 `create_task` 现有的任务 subject/dependencies/worker 校验规则（抽取共享纯函数，避免 `create` 与 `create_task` 规则漂移），并用 WP-7 沉淀的纯 DAG 校验函数在入口做：任务 id 唯一、依赖存在、DAG 无环、指定 `assignee` 属于初始成员或 `captain`、初始成员数不超过 `maxMembers` 且成员名/sanitizeKey 不冲突。参数非法在任何持久化前抛可定位的 `PatentTeamsError`/错误信息。
  - **审批载荷即入参摘要**：`approveCreation` 的 reason/结构化载荷直接由这份 `plan` 生成（成员角色/人数与任务 DAG 列表），不再依赖队长另写 `description` 转述。
  - **原子落盘与成员启动协同（放在 WP-3 之后的理由）**：审批通过后，在 `captainLockKey` + `teamLockKey` 内一次性写入初始 `members`（`id: ''` 未启动成员，依赖 WP-3 放宽后的 `isTeamState`）与 `tasks`（初始 `pending`，`taskSeq` 正确推进，`assignee` 定向写入），写 `team-created` 事件与任务创建事件（事件契约逐一核对 `event-types.ts`），提交后统一 `kickAfterPersist` 触发懒启动与派发。**不允许出现“审批过了成员落盘了但任务只写了一半”的中间态**；若写盘抛错走原子临时文件重命名/目录清理保证要么整队落盘要么不残留半成品目录。
  - 不带 `plan` 的旧式 `create` 保持原行为兼容；带上 `plan` 后队长不再为这批初始成员/任务重复调用 `add_member`/`create_task`（技能写明两种建队模式二选一）。
  - 事件与 UI：一次发 N 个 `task-created` 还是一个带初始任务的团队事件，遵循现有事件折叠器（`ui-patent-teams` 与 `service-coverage` 投影）预期——优先在团队创建后按原格式逐个发 `task-created` 事件（由同一次原子状态快照生成，顺序按 `plan.tasks` 确定），避免改事件 schema 与 UI 折叠逻辑。
- **验证**：
  - 审批服务测试捕获 approval 请求，断言其中成员与 DAG 与实际落盘 `team.json` 完全一致；审批 `rejected`/`cancelled`/`unavailable` 时磁盘无任何团队目录与部分写入。
  - 契约测试：DAG 环、孤儿依赖、负责人不在成员表、超 `maxMembers`、重名成员（含 sanitize 后同名）在建队前拒绝且团队目录不残留。
  - 集成/快照测试：一次 `create(plan)` + 队长 `wait/status` 即拉起 WP-3 懒启动成员并认领各自任务，对比传统逐条 `add_member`/`create_task` 路径的队长工具调用次数显著下降（确定性计数断言）。
  - 更新工具 schema 契约测试、`gen-tool-catalog`、双语 README、工具 usage 固定段落（若改动）、`member-tool-scope` 测试、升级指南。

**风险与回滚**：`plan` 为可选字段，旧调用兼容；出现问题可直接 revert 5b 而不影响 5a 与 WP-3。

---

### WP-6：角色默认路由与团队运行摘要

**目标**：在默认不改变现有行为的前提下，为复核类角色提供部署级可配置的模型路由/推理强度控制，并建立可重复计算的纯投影运行摘要。

**改动范围**

1. **角色默认路由（`Config` 字段）**：
   - 在 `patent-teams` 的 `Config` 增加可选字段（如 `roleModelRoutes`），结构为以角色 id 为键的映射，值为 `{ provider?, model?, reasoningEffort? }`；schema 校验非空字符串、拒绝空对象项。
   - **加载时校验角色键**：键若对应 `roleContract(role)` 不存在的角色，加载即 fail-loud 点名未知角色（避免配置拼写错误静默无效）；路由的 provider/model 可用性在首次 spawn 解析时校验（此时才能读取模型 capability，符合“最早可解析点 fail-loud”）。若配置了 `provider` 而未配 `model`（或反之）的处理规则写死并测试：默认只允许“仅覆盖 `model`（沿用解析出的 provider）”或“`provider + model` 成对覆盖”，复用 `resolveMemberLlmSelection` 对 `explicitProvider` 必须配 `explicitModel` 的约束（`members.ts:225`）。
   - **解析优先级（写死并单测覆盖）**：成员显式 `provider/model/reasoning_effort` 参数 > `Config` 角色默认路由 > `Config` 现有 `memberModel` 部署默认模型 > 继承 captain 当前路由。
     - 实现位置：调整 `addMember`（及 WP-3 懒启动首次 spawn 前）传给 `resolveMemberLlmSelection` 的参数组装，而不是在 `members.ts:233` 内部隐式插入新分支导致 `explicitModel` 与 `defaultModel` 语义混乱；成员 `provider/model/reasoningEffort` 在登记/启动时持久化解析结果，`status` 继续如实展示最终路由。
     - **推理强度保护**：沿用 `sameRoute` 规则（`members.ts:242` 附近）：只有与 captain 同 provider+model 时才继承 captain effort；角色路由改变了模型或 provider 且未显式指定 effort 时，用目标模型默认 effort，不盲目继承 captain effort。
   - 更新 `README.md`/`README.zh.md`/`README.i18n.yaml` 与 preset 配置注释示例（`patent.patch.yml` 默认**不写**角色覆盖，保持默认空、行为不变；preset 若加注释示例则跑 `gen-sdk-preset-patches`）。角色路由属部署配置，不需要写死到技能提示里让模型每次猜测，技能只需说明“成员默认继承或按部署角色路由配置，用户明确要求异构模型时才在 `add_member` 显式传参”。

2. **团队运行摘要（纯投影，无新外部遥测）**：
   - 新增纯函数 `summarizeTeam(state: TeamState, options?: { now?: number }): TeamRunSummary`，从 `TeamState` 与任务字段计算，不依赖进程内计时器：
     - `total_tasks`、`completed_tasks`、`failed_tasks`、`cancelled_tasks`、`open_tasks`（`pending + claimed + in_progress`）；
     - `completion_ratio`：明确定义分母（建议 `completed_tasks / total_tasks`，同时输出 `completion_ratio_excluding_cancelled = completed / (total - cancelled)`，两者口径写进 README，避免不同团队不可比）；
     - `total_attempts`（各任务 `attempt ?? 0` 求和）、`total_gate_rejections`（各任务 `gateRejections ?? 0` 求和）；
     - `wall_duration_ms`（`now - createdAt` 或最后任务 `updatedAt - createdAt`，选一种并在 README 注明是**墙钟时长、包含人工审批等待**，**不命名为“活跃时长”**；若 `now` 由调用方注入，测试可精确复现）。
     - 消息数若纳入：需明确来源（session 事件计数 vs 邮箱 JSONL 未删行数——邮箱已 ack 消息可能仍留在 JSONL 或租约中，口径不稳定则**本期不放消息数**，避免投影结果不可复现）。
   - 输出位置：放在 `archive` 详情与列表摘要（现有归档列表只有 `completed_tasks`/`tasks`，`service.ts:639` 附近，纯增量字段不破坏旧字段）以及队长 `status` 的可选字段或归档详情；若加进 `status` 默认返回，注意 `status` 是只读投影，`wall_duration_ms` 随 `now` 变化不影响任务/邮箱状态。推荐**先只加在 `archive` 返回与归档详情/状态的可选 `include_summary` 参数**，避免 `status` 每次返回非确定性时间字段导致 WP-0 快照 diff 抖动（若进 `status` 快照，时间字段须可被快照归一化或测试断言时剔除）。

**验证方法**

- 配置与路由单测：非法/未知角色配置在插件 Config 解析时 fail-loud 且错误信息点名未知角色；角色策略命中、显式成员参数优先于角色策略、角色策略优先于 `memberModel`、未知角色/未配置角色回退继承；跨 provider/model 时不继承 captain effort；`status` 展示的 `provider/model` 与最终解析结果一致。
- 摘要纯函数测试：固定 `TeamState` fixture 与注入固定 `now`，精确断言完成率、失败/取消/open 计数、attempt 求和、打回求和与 `wall_duration_ms`；旧记录缺 `attempt`/`gateRejections` 时按 0 处理。归档快照包含新摘要字段。
- **优化前后对比的正确方法**：确定性指标（成员启动次数、`startActivation`/`sendMessage` 次数、单次 `status` 序列化字符数）用单测/集成驱动器统计断言；真实模型 token/调用数对比如需做，作为**非 CI 的真实 API 配对实验**单独记录（注明案件输入、样本量、模型波动），**不以 keyless 录制回放模型调用次数证明优化有效**（回放脚本重放固定模型响应，次数写死）。

**风险与回滚**：`roleModelRoutes` 默认为空时行为与现状完全一致；摘要为纯投影增量字段，可独立 revert。

---

### WP-7：场景与任务 DAG 门禁扩展

**目标**：把技能文档中的 7 个场景包从“人工维护一致”提升为机器校验一致，并在 WP-5 改技能表格前提供安全网。

**已核对的技能数据形态（门禁设计依据）**

- 场景标题与成员名单：
  - 场景一 `（5 成员）`：名单含案件管理员、检索员、技术专家、撰写员、文档专员（`SKILL.md:53-55`）；任务表只有 4 列（`任务 | 主题 | 负责人 | 依赖`），**撰写员在名单里但没有任何一行任务以其为负责人**（`:57-65`）——所以门禁**只做单向校验“任务负责人 ∈ 成员行 ∪ {captain}”，绝不做反向“每个成员必须至少负责一个任务”**。
  - 场景二、三任务表是 **5 列**（多一列 `责任面`，`SKILL.md:75`、`:101`）；场景一、四、五、六、七是 **4 列**。解析必须按 Markdown 表头名定位列索引。
  - 依赖单元格不纯是 id：如场景六 t5 依赖写的是 `` t3（与 t4 并行） ``（`SKILL.md:156`），且任务 id 有 `t2a`、`t3a` 等后缀。依赖解析须剥离 `（…）`/`(...)` 注释、按中文/英文逗号与顿号切分、`—` 视为无依赖，任务 id 正则允许字母后缀（如 `/^t[0-9]+[a-z]*$/i` 或更通用的非空白标识后由存在性校验兜底）。
  - 负责人别名与可选成员：角色总表叫 `合议组/裁判`（`SKILL.md:43`），成员行和任务表写 `合议组`；门禁比较任务表负责人对“成员行文本 ∪ captain”即可，若额外校验成员行对应 `role` id，需维护 `合议组`/`裁判` → `合议组/裁判` 的显式别名映射表（集中一处并注释来源）。场景七标题为 `（7–8 成员）`（`SKILL.md:164`），成员行含可选成员“技术调查官”。
  - **stage 引用形态**：只有场景二（撰写）和场景三（OA）在任务 `t4` 中列出了完整 manifest stage 链；场景一（`:65` `patent_patentability_v1`）、五（`:142` `patent_reexamination_v1`，括注 `grounds`）、六（无效 `patent_invalidation_v1`）、七（侵权 `patent_infringement_v1`，括注 `report`）**只引用 `manifestId`**；场景四明确写“补正无内置 manifest 入口，以替换页对照记录替代工作流阶段记录”（`SKILL.md:127`）。

**改动范围**

- **扩展 `scripts/verify-patent-team-stages.ts`（或在其内拆分纯函数模块，入口仍挂 `verify-patent-team-stages` 脚本名）**：
  - 保留现有场景二、场景三的 stage citation 契约（`SCENARIO_CONTRACTS` 现 2 条，`:40` 起）。
  - 对场景一、五、六、七新增 **manifestId 存在性与收口任务校验**（不套用 `requiredStages` 全链引用契约）：
    - 场景收口/策略任务中引用的 `` `patent_workflow_run(manifestId=<id>)` `` 的 `<id>` 必须存在于 `builtinPatentManifests()`；
    - 若场景正文点名了特定阶段（如 `grounds`/`report`），该校验仅断言这些阶段名属于对应 manifest 的 stage id 集合，不要求场景列出全部 stage；
    - 场景四断言包含“补正无内置 manifest 入口”或等价的替代记录说明锚点（钉住豁免理由，防止把豁免误扩到其他场景）。
  - 门禁头注释同步更新（现有注释说“It judges citations only. Team tasks, assignees, dependencies... are the skill's own content”将过时，必须改成新职责描述）。
- **任务表 DAG 与 roster 一致性门禁**（放在 `verify-patent-team-stages` 或 `verify-patent-team-roster`，选定一个入口并在脚本头与 `package.json` 描述写清，不重复实现两份）：
  - 按表头解析 7 个场景的任务表；每个场景必须存在任务表、任务 id 非空且不重复。
  - 依赖任务 id 全部存在（解析时剥离括注）、无自依赖、**DAG 拓扑排序无环**。
  - 负责人属于该场景“成员名单行解析出的角色名集合 ∪ `{captain}`”（单向）；成员行解析兼容场景七括号内可选成员标注（可选成员计入允许集合，但人数检查按下限与上限分别核对）。
  - 人数上限：非可选成员数与标题声明人数一致，且不超过插件默认 `maxMembers`——从 `@deepseek-ai/dsh-patent-teams` 的 Config schema（或共享导出常量）读取默认上限（当前 `z.natural().min(1).default(8)`，`src/index.ts:104`），**不要在脚本里另写死数字 8**；脚本注释说明部署若调小 `maxMembers` 需自行确保场景包适配。
- **纯 DAG 校验逻辑复用**：把“给定任务节点 `{ id, dependencies, assignee? }[]` 与允许负责人集合，返回错误列表”的核心纯函数放到可被 `patent-teams` 运行时（WP-5b `create(plan)` 入口校验）与 `scripts/` 门禁共同引用的位置（包导出或共享内部模块，遵循包依赖方向，不让 `packages/` 反向依赖 `scripts/`）。`scripts` 侧只多一层 Markdown 表格解析。
- **CI 注册**：两个门禁脚本已在 `scripts/run-gates.ts:1058-1059` 注册，沿用现有脚本名则无需新增 gate id；若新建独立脚本文件承载纯函数测试，确保其单测纳入 `vitest` 默认套件并更新 `scripts/AGENTS.md` 相关测试归属说明。

**验证方法**

- 更新并扩充 `scripts/verify-patent-team-stages.spec.ts`（与 `verify-patent-team-roster.spec.ts` 如需改动）的反例 fixture 测试：不存在的依赖、含中文括注依赖的合法解析、`t3a` 依赖解析、自依赖、二元环、三元环、孤儿负责人、场景标题缺失、成员超上限、`manifestId` 不存在、场景四误引不存在 manifestId，逐一断言门禁失败并点名原因；当前 7 个真实场景正向全部通过。
- 命令：`pnpm run verify-patent-team-roster && pnpm run verify-patent-team-stages` 通过；按 `scripts/AGENTS.md` 跑对应 vitest 测试。

---

### WP-8：无状态紧凑状态载荷与受控并发 kick

**目标**：降低高频 `wait → status` 循环的重复静态载荷与多成员派发等待，同时不引入丢更新风险或持久化 schema 变更。

**改动范围**

1. **无状态紧凑模式（替代 V1 的游标增量读取）**：
   - 为什么不做游标增量：任务只有 `updatedAt: Date.now()`（毫秒可并列/回拨），没有单调变更序号；做可靠游标必须给 `TeamState` 加持久化 `stateRev` 并处理重启与邮箱确认一致性，属于持久化模型变更（移出本期）。
   - 在 `patent_teams_status` 增加可选参数（如 `detail?: 'full' | 'compact'`，默认 `'full'` 保持兼容，或在技能推荐队长例行轮询用 `'compact'`）：
     - **`tasks` 仍全量返回**（任务 id、状态、负责人、依赖、`attempt`、`attempt_id`、`reassigning`、`gate_rejections` 等状态机必需字段一个不少），因此队长任何时刻看到的都是完整任务图，**不存在增量丢更新**。
     - 省略/裁剪每次重复的静态与长文本字段：`role_contract`（当前每个成员每次重复返回完整 `stance` 和 `deliverables` 字符串列表，`status-view.ts:41-45,102`，7 人团队冗余最大）、成员 `description`/`contract_fields` 的长列表（或保留 `contract_validation.valid` 布尔与 `missing_hard_fields` 摘要，完整 `contract_fields` 仅在 `full` 返回）、`description`（任务长描述）与 `output` 预览在 `compact` 下省略或进一步截断（`output` 本身已是 300 字符截断，可保留前 120 字符摘要供队长快速判断，`gate_feedback` 保留但长文本有界）。
     - **邮箱语义完全不变**：成员仍看到本页最多 10 条消息完整正文、只确认本次展示页（`status-view.ts:174-178,208-219`），队长收件箱预览与成员收件箱 `latest` 200 字预览逻辑不变；紧凑模式**不跳过邮箱读取与确认**，也不改变 `lifecycle_warnings` 计算（告警仍基于服务端完整 `fresh.tasks` 计算）。
   - `tools.ts` 更新参数 schema 与 description，`status` 返回类型加可选或按参数收窄的投影（TypeScript 类型对 `detail` 参数做 overload 或明确联合，不用 `any`），更新 `tool-contract.spec.ts`、生成 `tool-catalog`、双语 README 与 `README.i18n.yaml`（README 当前“有界”段落 `README.zh.md:105` 要同步补充 `compact` 模式说明与大小口径）。
2. **`scheduler.ts` 的 `kickTeam` 受控并发派发（独立小 PR，不与紧凑载荷混在一个 PR）**：
   - 将 `kickTeam`（`scheduler.ts:372-382`）中的 `for ... await kickMember(...)` 改为受控并发：用 `Promise.allSettled` 对每个非 `removed` 成员调 `kickMember`（或按可配置小并发度分批，成员数默认上限 8，`Promise.allSettled` 全并发即可，避免引入额外信号量复杂度）。
   - 错误处理：逐个检查 `allSettled` 的 rejected 结果并用 `ctx.logger.warn` 点名失败成员记录日志，**不让单个成员的 `kickMember` 异常阻断或丢弃其他成员的派发结果**。
   - 安全性依据：`kickMember` 内部已按 `${stateRoot}\0${teamId}\0${memberName}` 串行（`scheduler.ts:387`），候选认领与 attempt 更新在团队锁内完成（`claimDispatchTicket`），所以跨成员并发是安全的；保持给 `kickMember` 传 `snapshot` 的既有“best-effort hint”语义不变。
   - 收益预估前提（先量后说）：确认 `deliverToMember` → `ctx.subagents.sendMessage`（`members.ts:489`）在投递 follow-up 时是入队返回还是等待对端回合结束；在 PR 描述中给出基于可控延迟投递测试的派发墙钟时间对比（例如 4 个模拟各延迟 50ms 投递的成员，串行 ≥200ms、并发明显更低），不写无数据支撑的 token 节省承诺。
3. **技能等待纪律同步**：`SKILL.md` 等待纪律段补充例行 `status` 可用 `detail: 'compact'` 减少静态契约重复输出；仍保持 `patent_teams_wait` 为核心等待路径（不鼓励用 compact status 高频轮询替代 `wait`），并写明遇到 compact 中 `valid: false`/告警/需要长 `output` 细节时，用 `detail: 'full'` 或读取任务详情补齐上下文。

**验证方法**

- 契约/快照测试：同一 `TeamState` 分别请求 `full` 与 `compact`（`compact` 作为参数不改变持久状态，测试用两个独立调用比较时注意 `status` 会确认邮箱——**测试时断言两次调用的邮箱页确认语义分别正确**，第二次 compact 看到的是确认后的未读邮箱，或 fixture 预置多于一页的消息验证只确认展示页）。断言 `compact` 中 `tasks` 数量与每个任务状态机字段完整一致、`members` 不含 `role_contract`、序列化字符数显著小于 `full`；默认不传 `detail` 时输出与现状逐字节一致（保护 WP-0 既有快照）。
- 并发 kick 测试：使用可控延迟的 `sendMessage` mock，断言多成员投递启动时间重叠；并发 `claim_task`、并发 `reassign_task` 安全性测试全部通过；模拟一个成员 `kickMember` reject 时其余成员仍完成投递且日志告警。

---

## 三、统一验收与发布门槛

每个工作包完成时按改动面选择最小验证集，不默认跑全仓全量套件，但**必须覆盖本包触发的 CI 硬门禁**：

- **单元/契约测试**：
  - `pnpm exec vitest run packages/patent/patent-teams/tests packages/bundle/web-app/tests/patent-preset.spec.ts`
  - 涉及 `ui-patent-teams`（WP-3）补该包单测；涉及 `scripts/verify-patent-team-*.ts`（WP-7）补对应 `scripts/*.spec.ts`；涉及工作流回退（WP-4b）补 `packages/patent/patent-workflow/tests` 相关确定性测试与 `packages/patent/patent-tools` 续跑测试。
- **覆盖率门禁（不可省）**：`patent-teams` 的单文件覆盖率豁免已于 2026-10-18 退役，与所有发货专利包一样受 per-file coverage gate 约束（`vitest.config.ts:366-370` 注释）。所有改 `packages/` 的 PR 须运行定向覆盖率检查或按 `.agents/skills/dsh-pre-push-checks` 执行对应检查（如 `pnpm run test:coverage` 的相关过滤/项目范围），确保新增分支（含 `member.id === ''`、告警分支、参数校验分支）有测试覆盖；代码中不留无注释的 `v8 ignore`（必要 ignore 须写明不可达理由并符合现有 checker）。
- **录制会话快照**：`pnpm run test:snapshot -t patent-team`（新增快照全部通过；行为变更时先跑 `test:snapshot:refresh` 并逐行审阅 JSONL/prompt/schema/workspace diff，确认差异仅来自本 PR 预期改动，不改正常化器掩盖波动）。注意快照语料门禁还要求无孤儿场景目录、V3/当前版本规则与 sidecar pin 规则（`scripts/session-snapshot-corpus.corpus.ts`）。
- **专利团队静态门禁**：`pnpm run verify-patent-team-roster && pnpm run verify-patent-team-stages`；改 preset persona/工具路由时一并跑 `verify-preset-tool-refs` 等现有 preset 门禁（以 `scripts/run-gates.ts` 中注册的相关 quick gates 为准）。
- **生成器检查（涉及对应文件时必跑并提交生成物）**：
  - 改 `packages/bundle/web-app/presets/patent.patch.yml`：运行 `pnpm run gen-sdk-preset-patches` 并提交 `packages/bundle/sdk-preset/presets/patent.patch.yml`（该文件是生成物，首行已注明来源）。
  - 改工具注册、参数 schema、description 或固定 usage 段落：运行 `pnpm run gen-tool-catalog` 并跑 `pnpm run verify-tool-catalog`；同步 `tool-schemas.expected.json` sidecar（若属于 pin header class）。
  - 改 `README.md`/`README.zh.md`：同步 `README.i18n.yaml` 并跑仓库 i18n/README 一致性检查。
- **静态检查与构建**：`pnpm run typecheck && pnpm run lint`（及 `pnpm run duplication` 若抽取共享纯函数涉及重复块）；声称完成前按仓库约定跑 `pnpm run build:artifacts` 与 `pnpm run build:check`（或 `pnpm run build`）。
- **文档与升级指南**：改 README、`SKILL.md`、preset 双语文档时运行 `pnpm run test:docs`；以下改动**必须写升级指南**（不设“如满足条件再评估”的模糊口子）：WP-2 挂载自动对账或新增恢复工具、WP-3 懒启动改变成员初始消息与存活时机、WP-5a 确认分级交互变化、WP-5b `create` 新入参、WP-6 新 `Config` 路由字段（新增可选配置也需在使用说明中列明，若属可感知行为变化按升级指南规则登记）、WP-8 新 `detail` 参数（若默认不变可说明为向后兼容增量）。

**整体成功判据**

1. WP-0 快照全部在无真实 API key 下稳定回放（连续两次 replay 结果一致），覆盖正常完成链路及失败依赖阻塞、质量门打回、建队审批被拒、预置 stale 记录四类失败/异常分支；故意改 welcome、状态文本或告警文本会使快照失败。
2. `failed`/`cancelled` 阻塞后代、超宽限期 stale、`reassigning` 卡死与质量门打回超阈值均有明确状态告警；死 `reassigning` 与重启后首次推进有自动或显式对账路径；`status`/`wait` 保持只读/观察语义，所有必要人工确认点、manifest 审批门与质量门判定未被削弱。
3. 懒启动默认开启时，未分到任务且无未读邮箱的成员 `startActivation` 调用数为 **0**；首个任务或首封邮箱消息到达只启动一次且首条 prompt 直接携带可执行内容；并发与移除竞态下无重复启动与孤儿会话残留。
4. 后台审批门暂停后，前台带同一 `caseId + resumePaused: true` 续跑时，门前已完成阶段模型调用次数为 **0**、审批门重新询问（确定性集成测试断言）；若恢复点缺失则返回明确的整跑说明。4b 若做信号路由修正，`search-coverage` 不再错误回退到 `extract_problem`（若诊断证明原路由已正常命中，则以诊断测试固化该事实作为交付）。
5. `compact` 模式与 `full` 模式的字符数前后对比数据可复现，且 `compact` 下任务状态机字段完整、邮箱页确认语义不变；运行摘要由固定 fixture 精确复现，角色路由默认空时行为与基线完全一致。
6. 所有新增/修改的公共工具、配置、状态语义、事件时机与持久化字段都有对应测试（满足 per-file coverage 门禁）、双语 README/`README.i18n.yaml`、相关生成器产物与升级指南记录。

## 四、不在本期范围

- 不恢复或引入 TNI 类难以量化的团队评分指标；运行摘要只使用仓库内可复现的状态事实（且不把含人工等待的墙钟时间包装成“模型活跃时长”）。
- 不削减用户必须拍板的法律策略确认点、manifest 审批门与交付签发门禁；只合并重复确认、把非决策播报改为异步展示。
- **不在本期做通用阶段结果缓存 / 跨 run 阶段复用**：在缺少精确 state 键读写依赖图、交付回执（filing review / `draftDigest`）绑定与“复用留痕”契约评审前，不改动 `splice` + `clearStageOutputs` 的防陈旧语义。后续若重启该课题，须单独提交契约与 shadow 开关设计评审。
- **不在本期做基于持久化单调游标的增量 `status` 读取**：避免 `TeamState` 加 `stateRev` 带来的持久化迁移与游标漏读风险；先以无状态 `compact` 字段裁剪验证收益。
- 不用真实两进程同时写同一团队来做恢复快照（README 明确单进程串行前提）；跨进程互斥/多实例并发写同一 workspace 的团队一致性不在本期解决。
- 在没有配对证据前不直接压缩角色目录或删除场景角色；先做懒启动、角色路由配置与测量，再决定 roster 是否精简。也不因场景一撰写员当前未分配任务行而擅自删除该角色（属业务 roster 决策，留给 WP-7 门禁外的单独评审）。
- 不改写专利实体分析规则、法条核验标准或质量门的法律判定含义；相关改动必须单独评估和评审。
