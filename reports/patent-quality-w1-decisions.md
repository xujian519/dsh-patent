# Wave 1 待裁决项裁决（2026-12-09）

本文件记录 W1-19 与 W1-21 的产品裁决、依据与实现约束。裁决前的事实来自
`reports/patent-quality-debt-register.md` 的 W5-S4-04、W6-S4-06、W6-S12-04、
W6-S7-01/W6-S8-01，以及当前树上的代码复核。

## W1-19a：recap 与审批门

**裁决：拒绝含审批门的 manifest 使用 recap。**

依据：

- `patent_workflow`（recap）对含审批门的 manifest 传
  `atomStagesMayUseExecutor: true`，门不执行 handler，模型给出的一段文本即成为
  阶段输出，结果报 `completed: true`。
- 专利 preset 开启 `approveStageGates: true`，真实运行在门前向 approval 服务取
  用户决策，并拒绝任何 `approveStageIds`；recap 因此成为一条不询问、也不留
  「未放行」标记的旁路。
- 8 个内置 manifest 中 6 个含审批门：`patent_novelty_v1`、`patent_disclosure_v1`、
  `patent_inventiveness_v1`、`patent_patentability_v1`、`patent_oa_response_v1`、
  `patent_infringement_v1`；`patent_invalidation_v1` 与 `patent_reexamination_v1`
  不含门，recap 对这两条链保留。

实现约束：

- recap 在组装运行前预检 `manifest.stages`，存在 `atom === 'approval-gate'` 时
  返回可见的结构化失败，指引改用 `patent_workflow_run`；不传
  `atomStagesMayUseExecutor: true` 作为默认路径。
- `patent-oa-response` 快照中「recap 由模型自报已人工确认」的场景改为期望拒绝，
  不再把绕过门钉成契约。
- 更新 `patent-quality-gate`、`patent-novelty-inventiveness`、`patent.patch.yml`
  与 `patent-tools` 双语 README 中关于 recap 的描述。
- `atomStagesMayUseExecutor` 保留为低层测试/重放选项，不作为模型可见入参。

## W1-19b：暂停后的恢复

**裁决：新增无放行续跑入口。**

依据：

- 恢复协议在 `workflow-helpers.ts` 只在 `approvalGrants` 非空时读取恢复点。
- 专利 preset 开启 `approveStageGates` 后，`patent_workflow_run` 显式拒绝任何
  `approveStageIds`（后台运行同样拒绝），恢复协议在生产配置下不可达。
- 后果是披露链（15 阶段）与 OA 答复链（10+ 阶段）在审批门暂停后只能整次重跑，
  已计费的前置阶段作废。

实现约束：

- 新增一个**不携带放行语义**的续跑入参（暂定 `resumePaused`），只表示「读取本
  案卷/本 manifest 的暂停恢复点并继续」。
- 续跑从门阶段继续，门必须重新询问：开关开启时向前台 approval 服务取决策；开关
  关闭时再次暂停并等待 `approveStageIds`。恢复不等于跳过门。
- 与 `approveStageIds` 互斥；要求 `caseId`；与 `artifacts` 互斥（恢复态与显式注入
  会争同一批 state 键）；无可用恢复点时整次重跑并在 `resumeNote` 说明路径。
- 更新 schema、结果说明、双语 README、工具目录与相关测试；快照只在行为变化处更新。

## W1-21：团队状态目录

**裁决：状态目录默认移出 workspace。**

依据：

- `patent-teams` 状态位于 `<workspace>/.patent-teams/<teamId>/team.json`。
- 每个成员保留 `write`/`edit`/`bash`，而 base 组合的沙箱默认为
  `workspace-write`，边界就是 workspace；成员因此可直接改 `team.json`，绕过
  attempt 能力、状态转换与质量门禁。
- persona 只做口头禁止，测试还把该能力面钉成契约。

实现约束：

- `stateRootOf` 支持绝对路径：绝对 `stateDir` 直接使用，相对值仍按 workspace
  解析；默认值改为 `DSH_HOME/patent-teams`（经 `@deepseek-ai/dsh-home-paths` 的
  `resolveDshHome`），不再默认使用 workspace 内的 `.patent-teams`。
- 旧 `<workspace>/.patent-teams` 只做检测与迁移提示，不自动搬运；在提示中给出
  旧目录位置与手动迁移方式。
- 更新 `patent-teams` 配置文档、双语 README 与测试；这是默认行为变更，按仓库
  规则补升级指南条目。
- 防护依赖 workspace-write 沙箱：`DSH_PERMISSION_MODE=danger-full-access` 下
  成员仍可写状态目录，文档必须声明该限制。Windows 的 pwsh/ACL 通路同样以
  workspace 为写边界。

## 实现状态（2026-12-09）

三项已按以下顺序实现，每项独立提交：

1. W1-19a（recap 拒绝含门 manifest）：`patent-tools`、快照、技能与 README。
2. W1-19b（无放行续跑）：`patent-tools`、`patent-workflow`、README 与测试。
3. W1-21（状态目录移出）：`patent-teams`、依赖、配置默认、迁移提示、文档与测试。

三项都完成后，Wave 1 的 26 项全部有明确落点：23 项已修复，W1-19 与 W1-21 按
本裁决实现，W1-25 仍交持久化门禁 owner。
