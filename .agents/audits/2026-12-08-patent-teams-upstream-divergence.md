# 专利团队与上游 dsh-agent-teams 的差异审计

- 日期：2026-12-08（Asia/Shanghai）
- 审计对象：`packages/patent/patent-teams`（`@deepseek-ai/dsh-patent-teams`）
- 上游参考：`NanmiCoder/dsh-agent-teams`
  - 移植基线：`v0.1.23`（2026-10-18 审查对比 `v0.1.23` / `v0.1.24-rc.1`）
  - 审计时上游现状：`main` `0.1.32`（仓库最后更新 2026-12-07）
- 方法：只读对比上游源码与本仓源码；未运行上游插件，未修改产品代码
- 复现：命令见 §7

## 1. 结论

**发生了结构性偏移，且不只来自领域化。** 本仓不是上游插件的外围适配，而是把上游的服务、任务模型、质量门与工具面整体重写为专利域实现。偏移可分为三类：

1. **设计性偏移**：领域化、Service Definition/Consumer 分离、独立 UI 投影。这是移植的目的，合理。
2. **未记录偏移**：删除 4 个上游工具、回退上游已有的成员懒启动、用 worker 合同替换上游的质量任务模型。现有移植记录与 README 未登记这些差异。
3. **同步滞后**：本仓基线停在 `0.1.23` / `0.1.24-rc.1`，上游已到 `0.1.32`；错过的版本包含宿主契约适配与生命周期修复。

最需要先处理的是第 2 类中的**成员懒启动回退**：上游 `v0.1.23` 已具备该机制，本仓却恢复为“添加即启动”，而当前的效率方案把它当作新优化提出。第 3 类中风险最高的是 `0.1.24` 与 `0.1.30` 的宿主契约适配，它们直接影响升级后的可用性。

## 2. 差异矩阵

| 维度 | 上游 `dsh-agent-teams` | 本仓 `patent-teams` | 分类 |
| --- | --- | --- | --- |
| 工具数量 | 14 | 12 | 未记录删除＋新增 |
| 删除的工具 | — | `amend_task`、`approve`、`edit_plan`、`resume` 未移植 | 未记录删除 |
| 新增的工具 | — | `wait`、`archive` | 设计性新增（有决策记录） |
| 成员启动 | `member.id === ''` 时由调度器启动，任务文本作为首个 prompt | `add_member` 立即 `spawnMember`，首个 prompt 固定为 welcome | 未记录回退 |
| 任务模型 | `kind/round/verdict/objective/acceptance/verify/inScope/reviewedArtifacts/...` | `worker/contractValidation/gateFeedback/gateRejections` | 领域模型替换 |
| 质量门 | `quality-gates.ts` 2,144 行：六类任务、评审轮次、artifact digest、修复谱系 | `task-ops.ts` 组合门：worker 硬字段＋内容充分性＋专利规则 | 领域替换，能力收窄 |
| 团队阶段 | `phase: 'staged' \| 'running'`，配合 `edit_plan`／`approve` 与计划编辑器 | 无 staged；`create` 直接建队，可选宿主 `approval` 问一次 | 流程简化 |
| 审批 | 插件内 `approve` 工具＋结构化计划 | 宿主 `approval` 服务，`approveCreation`／`approveClosure` 开关 | 架构性替换 |
| 架构 | 工具与运行时闭包直接注册 | `ctx.patentTeams` 服务定义＋工具为唯一 Consumer | 设计性偏移 |
| UI | 自带 `client/` 活动面板与美术路由 | `packages/client/ui-patent-teams` 独立投影 | 设计性偏移（有记录） |
| 状态目录 | `.agent-teams/` | `.patent-teams/` | 设计性偏移 |
| 版本基线 | `0.1.32` | `0.1.23` / `0.1.24-rc.1` | 同步滞后 |

## 3. 逐项证据

### 3.1 工具面

上游 `v0.1.23` 的 `src/tool-names.ts` 已登记 14 个工具：

```
add_member, amend_task, approve, claim_task, create, create_task, delete,
edit_plan, reassign_task, remove_member, resume, send_message, status, update_task
```

本仓 `packages/patent/patent-teams/src/tools.ts` 注册 12 个：

```
add_member, archive, claim_task, create, create_task, delete, reassign_task,
remove_member, send_message, status, update_task, wait
```

共同工具 10 个；上游独有 4 个（`amend_task`、`approve`、`edit_plan`、`resume`）；本仓独有 2 个（`wait`、`archive`）。

`wait` 与 `archive` 有独立决策记录：

- `.agents/notes/implemented/feature/2026-10-15-patent-teams-wait.md`：队长专用阻塞等待，底层为 `TeamActivity`。
- `.agents/notes/implemented/feature/2026-09-02-patent-teams-archive-tool.md`：只读归档查看。

删除的 4 个工具没有对应记录。移植笔记 `.agents/notes/implemented/feature/2026-08-19-patent-teams-workspace-package.zh.md` 的“有意不移植”只列了上游 Web 活动面板、美术路由与 `client/` 包；README 的 Known Limitations 只列 UI、单进程、一队长一团队、实时投递、等待范围与审批开关可用性。

### 3.2 成员生命周期

上游 `v0.1.23` 的 `src/tools.ts` 在 `dispatchMember` 中已经区分“已启动”和“未启动”：

```ts
if (member.id !== '') return deliverToMember(ctx, captain, member.id, text, signal, mode)
...
await spawnMember(..., text, ...)
```

未启动成员只有在调度器找到任务时才创建子会话，并把任务文本作为首个 prompt。上游 `main` 的 `spawnMember` 进一步把该行为显式化为 `initialPrompt` 参数：`src/members.ts:1071-1132`，省略时才退回 `memberWelcome`。

本仓 `addMember` 在持久化前后立即调用 `spawnMember`：`packages/patent/patent-teams/src/member-runtime.ts:130-228`。`kickMember` 对空 id 直接返回：`src/scheduler.ts:353-390`。也就是说，本仓没有“已登记、未启动”状态，成员一加入就产生首轮模型调用。

### 3.3 任务与质量模型

上游 `TeamTask`（`src/types.ts:163-230`）是质量任务契约，包含：

- `kind`：`requirements` / `implementation` / `verification` / `review` / `repair` / `integration`；
- `round`、`verdict`、`findings`；
- `objective`、`acceptance`、`verify`、`inScope`、`outOfScope`、`deliverables`、`nonGoals`；
- `changedPaths`、`acceptanceResults`、`commandsRun`、`supplementalEvidence`；
- `reviewedTaskId`、`reviewedAttempt`、`reviewedArtifacts`、`reviewedGaps`、`reviewedScope`；
- `handoffFromMemberId`、`handoffProgress`。

本仓 `TeamTask`（`src/types.ts:60-96`）保留任务状态机字段（`status`、`assignee`、`dependencies`、`attempt`、`attemptId`、`handoffId`、`reassigning`），并以 `worker`、`contractValidation`、`gateFeedback`、`gateRejections` 代替上述质量字段。

上游质量规则集中在 `src/quality-gates.ts`（2,144 行），并由 `src/artifacts.ts` 读取 workspace 字节生成 digest，由 `src/lineage.ts` 解析 fork 链上的队长身份。其核心承诺是：评审判决记录它判定的字节；文件之后被改动、删除或重新尝试时判决失效；交付不能宣称未经评审的字节。

本仓质量门在 `src/task-ops.ts` 的 `runQualityGate`：worker 合同硬字段、内容充分性、可选专利规则门；综合分只作提示。专利语义更贴切，但上游的“判决绑定字节、改动阻断交付、修复谱系”没有等价物。

### 3.4 团队阶段与审批

上游有显式两阶段：`TeamState.phase?: 'staged' | 'running'`（`src/types.ts:376-381`）。`edit_plan` 修改计划，`approve` 激活团队，退出 staged 前不启动成员；配套 `StagingPlanEditor.tsx`。这让用户在成员启动前审阅并编辑名单与 DAG。

本仓 `patent_teams_create` 只接收 `name` 与 `description`（`src/tools.ts:224-230`），直接建队；`approveCreation` / `approveClosure` 是宿主 `approval` 服务的开关（`src/index.ts:81-100`，默认关闭）。审批确认的是一段文字理由，不是可编辑的结构化计划。

三者语义不同：

- 上游：结构化计划 → 用户编辑 → 显式批准 → 启动；计划是团队状态的一部分。
- 本仓：对话形成计划 → 宿主审批一次 → 直接建队；计划不在团队状态中。
- 效率方案 §4.3：把确认收敛为三个阻塞决策点；与本仓现有开关并行存在，需要明确二者关系。

### 3.5 架构、UI 与存储

- 上游 `src/index.ts` 直接注册工具与运行时；本仓 `src/service.ts` 定义 `PatentTeamsService`，`ctx.patentTeams` 为服务定义，工具为唯一 Consumer。这符合本仓仓库纪律，不是漂移。
- 上游自带 `src/client/`（`ActivityPanel`、`TeamConsole`、`WorkspaceActivity`、`StagingPlanEditor` 等）；本仓把 UI 放在 `packages/client/ui-patent-teams`，用 `patent-teams/*` 事件投影。移植笔记已记录该取舍。
- 上游状态目录为 `<workspace>/<stateDir>/<teamId>/team.json` 与 `inbox/<agentKey>.jsonl`（`src/state.ts` 模块注释）；本仓默认 `.patent-teams/`，邮箱布局沿用 JSONL。

### 3.6 版本滞后

本仓基线为 `0.1.23` / `0.1.24-rc.1`；上游已发布至 `0.1.32`。错过的版本按风险排列：

| 版本 | 主要内容 | 风险 |
| --- | --- | --- |
| `0.1.24` | managed member activations、递归取消、冷恢复与插件重载后保持 persona 与工具范围 | 高：宿主契约与恢复 |
| `0.1.25` | `0.2.1-rc.2` 安装兼容 | 中：安装 |
| `0.1.26` | 团队工作区与输入兼容、claimed 任务视图 | 低 |
| `0.1.27` | `0.2.1-rc.3`、Windows 打包与验证 | 中：平台 |
| `0.1.28` | 安装策略改为单一最低宿主版本 | 低：发布策略 |
| `0.1.29` | 成员模型 fallback、输出上限任务失败、活动轮询、交付审计 | 中：失败语义 |
| `0.1.30` | 适配 `0.2.2-rc.2` 子代理树契约、退役成员隔离、避免重复唤醒队长 | 高：宿主契约与生命周期 |
| `0.1.31` | guidance 唤醒保留 attempt、未完成 attempt 通知、空标题拒绝、执行提示保存、会话历史批量搜索 | 中：调度正确性 |
| `0.1.32` | `0.2.3-alpha.3`、跨工作区 Team Console、`handoffProgress`、fallback 路由上报、质量门与生命周期加固 | 中：功能与加固 |

其中 `0.1.24` 与 `0.1.30` 的宿主契约适配不是可选功能：本仓升级 Harness 时若缺少这些适配，成员创建、冷恢复或工具范围保持可能失效。

## 4. 偏移分类

### 4.1 设计性偏移（合理，保留）

- 工具改名与领域语义：`patent_teams_*`、14 个专利角色、worker 合同、专利规则门、`.patent-teams/`、`patent-teams/*` 事件。
- 服务定义与 Consumer 分离。
- UI 独立投影。
- 审批外置到宿主 `approval` 服务。
- 新增 `wait`、`archive`。

### 4.2 未记录偏移（需评估，补记录或补能力）

- 删除 `amend_task`、`approve`、`edit_plan`、`resume`。
- 回退成员懒启动。
- 用 worker 合同替换质量任务模型，未登记哪些上游能力由谁等价覆盖。

### 4.3 同步滞后（需回灌）

- `0.1.25`–`0.1.32` 的修复与能力。
- 优先顺序：宿主契约与生命周期（`0.1.24`、`0.1.30`）→ 失败与调度语义（`0.1.29`、`0.1.31`）→ 功能与 UI（`0.1.32`）。

## 5. 与效率方案的关系

`2026-12-07-patent-team-efficiency-accuracy-optimization` 的多项措施与上游差异直接相关，实施前需要先对齐：

| 方案项 | 与上游的关系 | 影响 |
| --- | --- | --- |
| §4.2 成员懒启动 | 上游 `v0.1.23` 已实现，本仓回退 | 应标注为“回补上游”，直接移植 `dispatchMember` 行为与测试，而不是重新设计 |
| §5.1 证据绑定 | 上游 `artifacts.ts` 已有 workspace 字节 digest、`reviewedArtifacts` / `reviewedGaps` / `reviewedScope` | 先评估回灌该设计，再决定是否新造 `sourceId` / `sourceDigest` |
| §4.3 确认点 | 上游为 staged plan＋`approve`；本仓为宿主 `approval` 开关 | 三种语义并存，需要明确产品意图与文档措辞 |
| §4.1 场景 roster | 本仓领域决策，上游无对应 | 与上游同步无关，按专利域执行 |
| §4.4 增量重跑 | 上游无阶段级缓存 | 独立设计，不受上游差异影响 |

## 6. 建议

1. **把本文档作为差异基线。** 后续上游同步按“保留 / 领域替换 / 有意删除 / 待同步”四类更新，不再依赖零散讨论。
2. **补齐删除项的记录或能力。** 对 `amend_task`、`approve`、`edit_plan`、`resume` 逐一给出本仓等价路径，或明确记录“不需要”及理由。
3. **把 §4.2 改称“回补上游懒启动”。** 移植上游 `dispatchMember` 的行为与测试；本仓只保留领域化的 welcome 文案与工具过滤。
4. **先回灌生命周期与宿主兼容修复。** `0.1.24` 的 managed activations／冷恢复与 `0.1.30` 的子代理树契约优先于 UI 功能。
5. **§5.1 先复用上游 `artifacts.ts` 的设计。** 如果目标只是“判决绑定字节、改动阻断交付”，回灌比新造证据模型更省，也更接近上游已验证的行为。
6. **评估 `staged plan` 是否被本仓的审批路径完整覆盖。** 如果产品要求“建队前结构化确认名单与 DAG”，当前 `create` 的参数不足以承载，需要计划对象或至少把 DAG 摘要放进审批理由。

## 7. 复现命令

上游源码（只读，下载到独立临时目录）：

```sh
gh api repos/NanmiCoder/dsh-agent-teams/contents/package.json --jq '.content' | base64 -d
gh api 'repos/NanmiCoder/dsh-agent-teams/git/trees/main?recursive=1' --jq '.tree[].path'
gh api 'repos/NanmiCoder/dsh-agent-teams/contents/src/tool-names.ts?ref=v0.1.23' --jq '.content' | base64 -d
```

本仓工具面与生命周期：

```sh
grep -o "patent_teams_[a-z_]*" packages/patent/patent-teams/src/tools.ts | sort -u
grep -n "await spawnMember\|member.id === ''" packages/patent/patent-teams/src/member-runtime.ts packages/patent/patent-teams/src/scheduler.ts
grep -n "interface TeamTask" -A 60 packages/patent/patent-teams/src/types.ts
```

上游懒启动与任务模型（先按上面的 tarball 或 contents API 取到源码）：

```sh
grep -n "member.id !== ''\|await spawnMember" src/tools.ts
grep -n "interface TeamTask" -A 70 src/types.ts
grep -n "phase.*staged" src/types.ts
```
