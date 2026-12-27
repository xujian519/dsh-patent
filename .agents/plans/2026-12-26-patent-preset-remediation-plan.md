# 专利模式工作质量跃迁实施方案（3 个 PR 快速执行版）

- 日期：2026-12-26（修订版；吸收独立评审结论）
- 性质：多 PR 实施方案。本文件只落方案，不修改业务代码；用户明确批准后才按 PR 实施。
- 目标前提：以“把专利模式的工作质量提升 100 倍”为目标，先建立可复现的质量评分卡与基线，再用真值门禁和证据闭环达成可验收的停止判据；不把“100 倍”写成没有测量依据的口号。
- PR 数量约束：把原 7 个修复 PR 收敛为 **3 个 PR**；每个 PR 内用可独立回滚的提交块与勾选小节组织，不再按每个小问题另开 PR。执行顺序为 `PR-01 → PR-02 → PR-03`。PR-02 的纯脚本开发可在 PR-01 评审期间并行准备，但基线采集必须在 PR-01 合入后进行。
- 工作区约束：本仓库已有与本方案无关的未提交修改/未跟踪文件（如 `docs/code-review/13-continuous-90d/*`、`deliverables/*`、`reports/*`、`.archify/*`）；执行时必须只在干净分支上按白名单暂存文件，不得混入或提交这些文件，不提交、不推送直到用户要求。
- 用户拍板（2026-12-26）：`D-01` 选 **选项 A（对齐）**，已在 `patent.patch.yml` 落地三处配置；`D-02` 选 **正式提交阻断、待确认稿警告**；旧格式/无法验签的审批回执在正式提交时**严格拒绝**；`D-03` 按最小历史标注处理并已更新 `docs/patent-mode-design.md`。
- 说明：`D-01` 的原始二选一记录仍保留于 §4，便于追溯。

## 1. 改动总述

### 1.1 已知问题与质量杠杆

本方案同时解决两层问题：

1. **止血与正确性（PR-01）**：
   - 高严重度缺陷 #1：`packages/bundle/web-app/presets/patent.patch.yml:352` 设置 `cadSourcesEnabled: true` 后，`packages/patent/patent-tools/src/wiring.ts:1257-1258` 发布 `patentCadSources`，但同文件 `patent` 组 `isolate`（`:255-265`，当前 10 键）缺少 `patentCadSources`；真实分组挂载会报 `Preset services require isolate realms: patentCadSources`，注册表将预设记为 broken。
   - 高严重度缺陷 #2：`patent.patch.yml:72` 的 persona 把 9 个内置 workflow manifest 写成短名（`novelty`、`disclosure`、`inventiveness`、`patentability`、`oa_response`、`invalidation`、`reexamination`、`infringement`、`filing_review`），而 `packages/patent/patent-workflow/src/workflow/manifests.ts` 与 `packages/patent/patent-tools/src/tool/patent-workflow-run.ts:798-807` 只认完整 id `patent_*_v1`。
   - 相关事实与防漂移：persona 案型路由（`patent.patch.yml:56`）缺 `patent-invalidation-defense`；`packages/bundle/web-app/tests/fixtures/patent-mount.patch.yml` 只有 8 个 isolate 键、未开 `cadSourcesEnabled`，探针/断言只覆盖 8 个服务且隔离断言只查 2 键；`patent.md`/`patent.zh.md` 的 isolate、模板清单与 standard 差额说明过期；`docs/patent-mode-design.md` 多处过期；`scripts/verify-preset-tool-refs.ts:673-682` 的 `toolReferences()` 只扫反引号内 snake_case，抓不到短 manifest 名和 `field: manifestId` 门禁声明。以上全部合并进 PR-01。
2. **质量跃迁（PR-02 + PR-03）**：只读盘点确认当前质量闭环的核心短板不是“规则太少”，而是**关键质量判定仍停留在提示词或形式检查，未成为可验证真值**：
   - `packages/bundle/web-app/skills/patent/patent-quality-gate/SKILL.md:12-25` 的免责声明、证据附录、溯源、对立复核等多数只是模型可见要求，没有交付门禁执行点。
   - `packages/bundle/web-app/presets/patent.patch.yml:411-591` 的 `deliveryGate` 只要求 `rule_check`/`law_verify` 跑过并做过 digest 覆盖，未要求违规为零/引用真值；`rule_check` 只在 `action=block` 时 `blocked=true`（`packages/patent/patent-tools/src/tool/rule-check.ts:396-398`），默认 `scope='patent'` 仅 4 条通用规则（`:314,351`）。
   - 渲染前置门禁只要求 `patent_workflow_run` 的 `ok=true`、`completed=true`、`manifestId`（`patent.patch.yml:482-565`），不读取 `draft_quality`/审核 receipt 的实体结论；`patent-quality-gate` 技能本身已声明 `completed: true` 不代表实体阶段通过（`SKILL.md:16`）。
   - 证据/引用/规则链路有多处假通过与未接线：`law_verify` 零引用/未识别片段可能被登记为通过（F-PAT-161）；引用门禁默认放行未核验/未索引引用；证据形式要件是模型自证布尔；分析类产物（如 `patent_analysis_report`/`claim_chart_build`）不在 `deliveryGate` 工具列表；领域清单大量 `manual` 留白；`adversary-review` 仍是 `usesModel: false` 的确定性骨架。
   - 现有质量测量设施可复用但未闭环：`patent-oas` 金标门禁（7 案例、问题空间 DAG、噪声容差、无 key `verify-patent-oas-gold`、带 key `gate:patent-oas`；仓库 README 记录 prompt 面基线聚合 96.43、7 案例×3 次，workflow 面有 OA/披露基线）；`patent-defect-eval` 确定性缺陷回归语料（36 case/30 期望项，未接线 CI）；`patent-authority-eval` 30 任务确定性法条评测；19 个无 key 专利会话快照（回放等价，不等于质量评分）；`scripts/fixtures/patent-defect-corpus/cases/` 的 Q0 脱敏夹具。现有带模型采集主要跑 headless profile，不含 preset 的人设与技能层，不能把 headless 分数冒充完整专利模式分数。

### 1.2 “100 倍质量”的落地口径与停止判据

“100 倍”先转成可测的质量评分卡，禁止用单次 LLM 总分掩盖关键错误：

1. **硬真值层（一票否决）**：关键结论不得假通过。冻结评测集中的关键错误类至少覆盖：错误法条/未核验引用通过、从属权项侵权误判、未评估/降级被当作通过、受管成文联合校验缺失、附图证据不一致、工具/权限/范围错误；这些关键错误数必须为 **0**。
2. **任务质量层**：在既有 `patent-oas` 7 案例金标（prompt 面与已录 workflow 面）不回归的前提下，新增高危急例/拒答与引用可追溯断言；以 PR-02 实测冻结的失败计数为基线 `F0`，PR-03 的停止判据为**关键失败数为 0，且总体失败率不超过 `F0/100`（即相对失败率下降 100 倍）**。若 `F0=0`，说明既有评测集没有暴露真实失败：必须先补入本次与 90 天审阅已确认但现有的失败探针，扩大样本后重新记录基线，再满足同一谓词；不允许用“原本就是满分”宣称 100 倍。
3. **确定性门禁层**：PR-02 新增/接入的确定性真值探针、既有 `patent-defect-eval:check`、`patent-authority-eval:check`、`verify-patent-oas-gold`、相关 preset/文档/快照门禁全部通过；PR-03 全部关键错误探针转绿，已有 `patent-oas` 记录基线不下降，且无 key 门禁全部通过。
4. **诚实基线**：方案不编造任何未测数字。仓库已记录的 `patent-oas` 96.43（prompt 面）等只能作为“仓库已有基线记录”，执行时重新核对；PR-02 必须运行真实命令、记录环境/命令/实测值；真实模型调用需 `DEEPSEEK_API_KEY`（或仓库约定凭据），缺 key 时不得把静态门禁当作质量评分完成。

### 1.3 本次修订已吸收的独立评审阻断项

- 修正第 5 项对照事实：`standard.patch.yml:114-118` 的 `tool-web` 与 `patent` 相同，未设 `fetchTimeoutMs`/`fetchMaxOutputChars`；60s 获取超时只见于 `patent-flow.patch.yml:276-283` 与 `legal.patch.yml:395-401`；`standard`/`patent-flow`/`cordis`/`ptc` 有子代理开关（`standard.patch.yml:92-102` 等），选项 A 的成本与对齐面按实际写清（见 §4）。
- 修正 persona 字符探针：`verify-preset-mode-baseline` 需加 `--list` 才打印 `persona=NNNNN`（`scripts/verify-preset-mode-baseline.ts:453-470`），PR-01 使用 `pnpm exec tsx scripts/verify-preset-mode-baseline.ts --list`。
- 修正 PR-01 性能 5 秒依据：5,000 ms 是 `packages/bundle/web-app/tests/fixtures/patent-mount-driver.ts:19` 的 `SETTLE_TIMEOUT_MS`，不是 loader smoke 的等待上限（`loader-smoke` 为 30,000 + 15,000 ms）。主干当前无法挂载专利预设，故 PR-01 的挂载耗时无主干可比，如实改为“修复后首次记录为后续基线”，不编造主干数字。
- 修正选项 A/B 注释位置：`scripts/verify-preset-divergence.ts:70-88` 以 `- id:` 行开始行块，注释写在 `- id:` 行上方会归入上一条共享行块（如 `tool-result-pruner`、`tool-document`）；必须写在各自 `- id:` 行之后，并通过基线 diff 审查确认仅预期行块变化。
- 修正门禁扩展范围：`verify-preset-tool-refs` 必须覆盖 `manifestId=<id>`、`manifestId: <id>`、`field: manifestId` 后的 `equals`（标量或数组）及“manifestId 为/是 …”句式；技能路由检查明确只针对 `patent` 预设的固定目录 `packages/bundle/web-app/skills/patent/*/SKILL.md`（其他预设目录层级不同）；不虚构不存在的“860 references 计数断言”。

### 1.4 与既有计划的关系

- 不重做已落地的 2026-10-18 atoms 加固、2026-10-30 OA 精简、2026-11-04 团队对齐、2026-11-30/12-05/12-21 附图主题、2026-12-16 质量共性问题 P0 主线。
- 90 天持续审阅（`docs/code-review/13-continuous-90d/`）的 802 项不全部塞入本轮；PR-03 只打包与“假通过/错误结论/未评估放行”直接相关的关键真值项（见 PR-03 的四个提交块），其余保留在既有 90 天计划或后续。这样既能用 3 个 PR 交付量级质量提升，又不把 PR 数扩大成审阅队列。

## 2. PR 清单、落地顺序、依赖图、文件矩阵与待决定集合

| 顺序 | PR id | 唯一主题 | 依赖 | 可从主干独立分支 | 可改动文件（白名单摘要） | 交互复核 |
| ---: | --- | --- | --- | --- | --- | --- |
| 1 | `PR-01` | 专利模式可用性、事实一致与防漂移闭环（合并原调查 PR-01/02/03/04/05/06/07） | 无（D-01 若已选，小项并入本 PR，不另开 PR） | 是 | 见 §3.1 | 需要 operator 复核 |
| 2 | `PR-02` | 质量评分卡、确定性真值回归门禁与可复现基线 | `PR-01`（基线必须在健康 preset 上采集；脚本可提前并行准备） | 否（从 PR-01 合入后的主干切） | 见 §3.2 | 仅评测/门禁，无产品交互；评分口径变更需负责人复核 |
| 3 | `PR-03` | 核心质量真值与证据闭环（把关键判定从提示词/形式检查升级为硬门禁） | `PR-01`、`PR-02` | 否（从 PR-02 合入后的主干切） | 见 §3.3 | 需要 operator 复核 |

**依赖图**：

```text
主干（master）
└── PR-01（独立，可先合入）
      └── PR-02（质量测量与真值回归门禁，必须基于 PR-01 采集基线）
            └── PR-03（核心质量真值与证据闭环；按 PR-02 冻结的评分卡验收）
```

- **可独立从主干分支的只有 `PR-01`**。`PR-02` 的脚本开发可在 `PR-01` 评审期间先在工作分支准备，但不得提前在故障 preset 上采集或提交基线；`PR-03` 必须等待 `PR-02` 基线冻结后再执行，顺序为 `PR-01 → PR-02 → PR-03`。
- `PR-01` 与 `PR-03` 都可能改 `packages/bundle/web-app/presets/patent.patch.yml`；`PR-01` 改完后必须先合入并重新生成 SDK 副本，`PR-03` rebase 后再修改并再次生成。
- 每个 PR 的都是“单一主题、多个可独立回滚提交块”：不再为单个子问题新增 PR；如某块验证未通过，只回退该块的提交，不把后续未验证改动混入。
- `PR-01` 若用户尚未对 D-01 作决定，则先不修改 §4 的三处配置，其余项照常执行；不要为了 D-01 新开 PR。

**需要用户复核或决定的集合（汇总）**：

- 合并前必须由 operator 复核的 PR：`PR-01`、`PR-03`；`PR-02` 如修改评分权重/门槛/金标 baseline 需负责人复核其口径，但无产品 UI 变化。
- 待用户决定：`D-01` 第 5 项配置不对称（§4，二选一，不替用户选择）；`D-02` 受管成文联合校验 fail-closed 口径（PR-03 的 F-PAT-164 块开工前确认，建议 fail-closed）；`D-03` `docs/patent-mode-design.md` 的长期定位（PR-01 文档块开工前确认，默认最小历史标注、保留设计史）。

## 3. 各 PR 详情

### 3.1 PR-01：专利模式可用性、事实一致与防漂移闭环

- [ ] **依赖项**：无；从主干独立分支。若用户已选定 D-01 选项，则在同一个 PR 内执行对应小项；未选定则跳过该小项且不新增 PR。若用户尚未回答 D-03，则 `docs/patent-mode-design.md` 的改动保持待确认，不阻塞其他项。
- [ ] **可改动文件（白名单）**：
  - `packages/bundle/web-app/presets/patent.patch.yml`
  - `packages/bundle/sdk-preset/presets/patent.patch.yml`（仅由 `pnpm run gen-sdk-preset-patches` 生成）
  - `packages/bundle/web-app/tests/patent-preset.spec.ts`
  - `packages/bundle/web-app/tests/patent-preset-mount.spec.ts`
  - `packages/bundle/web-app/tests/fixtures/patent-mount.patch.yml`
  - `packages/bundle/web-app/tests/fixtures/patent-mount-probe.ts`
  - `packages/bundle/web-app/presets/patent.md`、`packages/bundle/web-app/presets/patent.zh.md`
  - `scripts/preset-divergence-baseline.json`
  - `scripts/verify-preset-tool-refs.ts`、`scripts/verify-preset-tool-refs.spec.ts`
  - `docs/patent-mode-design.md`（仅当 D-03 决定为最小历史标注/现状修正时；否则本 PR 不动）
  - 不得修改 `packages/patent/**` 业务源码、SDK 依赖关系、其他预设、技能正文或无关文档；不改 `patent-mount-driver.ts`（其已动态读取 `PROBED_SERVICES`）。
- [ ] **唯一一项改动（单一主题下的可回滚提交块）**：让专利预设的挂载、persona、文档、测试夹具与门禁对同一事实负责。
  1. **预设修复**：
     - 在 `patent.patch.yml` 的 `patent` 组 `isolate`（当前 `:255-265` 的 10 键）加入 `patentCadSources: true`，与 `cadSourcesEnabled: true`（`:352`）及 `wiring.ts:1257-1258` 条件发布一致。
     - 把 `:72` 的 9 个内置 manifest 短名替换为完整 id：`patent_novelty_v1`、`patent_disclosure_v1`、`patent_inventiveness_v1`、`patent_patentability_v1`、`patent_oa_response_v1`、`patent_invalidation_v1`、`patent_reexamination_v1`、`patent_infringement_v1`、`patent_filing_review_v1`（保持“9 个内置”计数与顺序）；`:56` 案型路由补 `patent-invalidation-defense`，并区分无效请求方 `patent-invalidity` 与被请求人（专利权人）答辩 `patent-invalidation-defense`。
     - 若 D-01 选定：按 §4 选定选项修改对应 `tool-subagent`/`tool-subagent-control`/`tool-web` 配置或补注释；任何新增注释必须放在对应 `- id:` 行之后（行块内部），不得放在 `- id:` 行之前污染上一条共享行块。
  2. **夹具与测试防漂移**：
     - `tests/fixtures/patent-mount.patch.yml`：`isolate` 同步为 11 个键（新增 `patentFilingManaged: true`、`patentRuleManagedGate: true`、`patentCadSources: true`），`patent-tools.config` 增加 `cadSourcesEnabled: true`（保留 `workflowStageBudget: 32`、`provideFigureCapabilities: true`），更新头部服务数量注释。
     - `tests/fixtures/patent-mount-probe.ts` 的 `PROBED_SERVICES` 增补上述 3 个服务（共 11 个）。
     - `tests/patent-preset-mount.spec.ts` 的 `SEAM_SERVICES` 与 negative control（`PATENT_MOUNT_DROP_TEAMS=1`）预期同步；新增从真实预设 `packages/bundle/web-app/presets/patent.patch.yml` 读取 `patent` 组 `isolate` 键集合，与夹具 isolate、`PROBED_SERVICES`、`SEAM_SERVICES` 全量比较的派生断言；在 `REPRESENTATIVE_TOOLS` 增加 `import_cad_source` 等 CAD 工具验证（如该数组已存在则扩展）。
     - `tests/patent-preset.spec.ts` 当前 `:306-318` 的隔离断言扩展为覆盖该预设下 `patent-tools` 发布的全部服务键（含 `patentFilingManaged`、`patentRuleManagedGate`、`patentCadSources`，并基于 `cadSourcesEnabled: true` 条件）；新增断言：persona 的内置 manifest 清单只含 9 个 `patent_*_v1` 完整 id 且数量为 9，不含短名；新增断言：`packages/bundle/web-app/skills/patent/*/SKILL.md` 的每个技能目录名都出现在 persona 前缀中（修复前因缺 `patent-invalidation-defense` 失败）。
     - 文档守卫：`patent-preset.spec.ts` 增加检查 `patent.md`/`patent.zh.md` 列出全部 13 个 `TEMPLATE_IDS`（建议复用现有从 `packages/patent/patent-document/assets/templates/patent/manifest.json` 读取模板清单的方式，不新增未声明依赖）及 isolate 11 键描述一致。
  3. **文档同步**：
     - `patent.md` 与 `patent.zh.md` 对应段同步：isolate 说明改为 11 键并说明 `patentCadSources` 随 `cadSourcesEnabled` 发布/隔离；模板枚举补全 `TEMPLATE_IDS` 的 13 个（补 `invalidation-analysis`、`invalidation-defense`、`right-evaluation-report`、`search-report-form`，沿用现有术语）；把 “builds on `standard`” 改为准确描述声明来源而非运行时继承；按实际 preset 行集差集改写 standard 差额表述（至少包含 `tool-cordis`，不得沿用未核实的“省略三行”）。
     - 若 D-03 选择最小历史标注：在 `docs/patent-mode-design.md` 保留顶部历史状态条，按 `docs/AGENTS.md:41,67` 将过期的现行时陈述改为历史陈述或指向现行权威（`patent.patch.yml`、`patent.md`、skills、`tool-catalog.md`），不使用带行号的 Markdown 链接；若 D-03 未定，本项不执行。
  4. **门禁扩展**：在 `scripts/verify-preset-tool-refs.ts` 增加导出检查并在主流程报告：
     - `findWorkflowManifestRefViolations`：从 `builtinPatentManifests`（脚本已导入，来自 `@deepseek-ai/patent-workflow`）生成 9 个合法完整 id 集合；检查 `manifestId=<id>`、`manifestId: <id>`、预设 `- field: manifestId` 行块中的 `equals:` 标量/数组值，以及“manifestId 为/是 …”句式中出现的 manifest 名；检查 persona 中“（9 个内置：…）”清单的数量与完整 id 集合；报未知 manifest 名、裸短名；不得把阶段 id（`STAGE_IDS` 中的 `novelty`/`inventiveness` 等）、`mode=` 枚举值、连字符技能名（如 `patent-novelty-inventiveness`）误报。
     - `findSkillRouteViolations`：只针对 `preset === 'patent'` 的固定技能目录 `packages/bundle/web-app/skills/patent/*/SKILL.md`，要求每个技能目录名出现在该预设 persona 前缀中；不得将规则 scope（如 `patent-mechanical`）或连字符技能名误当技能路由缺失，不扩展到其他预设的嵌套目录结构。
     - `scripts/verify-preset-tool-refs.spec.ts` 增加正反例：旧 persona 第 72 行短名列表触发违规、`manifestId=oa_response` 触发违规、缺 `patent-invalidation-defense` 路由触发违规、完整 9 id + 完整路由通过、阶段词/`mode=` 枚举/连字符技能名不误报、`- field: manifestId` + `equals` 短名触发违规；同时保持既有 shipped corpus 用例通过（不声称存在“860 references 计数断言”，当前 spec 只断言 violations 为空与 corpus 非空）。
- [ ] **预期结果**：
  - 专利预设真实挂载不再出现 `Preset services require isolate realms: patentCadSources`，模式选择与新建会话不再显示 failed-to-load；patent.patch.yml 的 isolate 覆盖全部发布服务（共 11 键）。
  - persona 中 9 个内置 manifest 使用合法 `patent_*_v1` id；16 个随包技能都有 persona 入口路由；persona 字符数保持 ≤ `scripts/preset-mode-baseline.json:95` 的 12,000 上限。
  - 挂载夹具、探针、断言与真实预设一致；任何漏键或短名会被测试与门禁拦截；`patent.md`/`patent.zh.md` 与 `docs/patent-mode-design.md`（若执行）与现状一致；SDK 副本与源码一致。
  - 第 5 项无论选 A/B 都不产生额外 PR；未选时保持待决定。
- [ ] **SDK 副本同步步骤**：
  - [ ] 运行 `pnpm run gen-sdk-preset-patches`；
  - [ ] 检查 `git diff -- packages/bundle/sdk-preset/presets/patent.patch.yml`：只出现预期 preset 内容同步（首行保持生成标记），`packages/bundle/sdk-preset/package.json` 不应有意外变化；
  - [ ] 运行 `pnpm run verify-sdk-preset-patches`，通过判据：退出码 0（输出匹配）。
- [ ] **需要更新的基线/断言**：
  - [ ] `scripts/preset-divergence-baseline.json`：persona 修改后运行 `pnpm run preset-divergence:baseline` 更新 `rows.persona["patent.patch.yml"]`（当前调查值 `0a9337f348`，以实际 diff 为准）；若 D-01 选 A/B，更新对应 `tool-subagent`/`tool-subagent-control`/`tool-web` 的 patent 行块哈希（仅当所选改动实际改变这些行块；选项 B 注释必须位于目标行块内）。审查 `git diff scripts/preset-divergence-baseline.json`，通过判据：除预期条目外无变化；运行 `pnpm run verify-preset-divergence` 退出码 0。
  - [ ] `scripts/preset-mode-baseline.json`：无需改数字（personaMaxChars 仍为 12000，行集不变）；运行 `pnpm exec tsx scripts/verify-preset-mode-baseline.ts --list` 读取 `patent.patch.yml` 行的 `persona=NNNNN`，记录实际值并确认 ≤ 12000；运行 `pnpm run verify-preset-mode-baseline` 退出码 0。
  - [ ] `packages/bundle/web-app/tests/patent-preset.spec.ts`、`patent-preset-mount.spec.ts`、`scripts/verify-preset-tool-refs.spec.ts` 的新增/扩展断言齐全并通过；`packages/patent/patent-workbench/tests/workbench-capability-contract.spec.ts` 通过（校验 Web 与 SDK 预设有效行相等）。
  - [ ] 已核验当前 `snapshots/` 不含 persona 正文（grep `资深专利代理人` 无命中），本 PR 不改快照；若实现改动意外影响快照，必须同步更新键控 snapshot 并在 PR 说明。
- [ ] **验证 · 单元测试（unit）**：
  - [ ] 运行 `pnpm exec vitest run packages/bundle/web-app/tests/patent-preset.spec.ts packages/bundle/web-app/tests/patent-preset-mount.spec.ts packages/bundle/web-app/tests/patent-flow-preset.spec.ts packages/bundle/web-app/tests/document-prompt-consistency.spec.ts scripts/verify-preset-tool-refs.spec.ts packages/patent/patent-workbench/tests/workbench-capability-contract.spec.ts`，全部通过（当前调查基线 4 个旧文件 55 用例全绿，新文件用例为新增；执行前重新实测记录）。
  - [ ] 反向核验：临时删去 `patentCadSources: true`、把一个 manifest id 改回短名、删去 `patent-invalidation-defense` 路由、在夹具隔离列表删一个键，各对应测试/门禁至少一项失败；恢复后全绿并记录命令输出。
  - [ ] 运行 `pnpm run verify-preset-tool-refs` 退出码 0（记录新的 references 计数与诊断格式；不得新增 `EXEMPT_REFERENCES` 豁免）。
  - [ ] 运行 `pnpm run verify-agent-preset-config`（基线口径：9 presets、245 rows、136 validated、跳过 27 disabled / 18 conditional / 64 no-config；不得回归）、`pnpm run verify-cordis-config`（基线 502 config files）、`pnpm run verify-preset-divergence`、`pnpm run verify-preset-mode-baseline`、`pnpm run verify-sdk-preset-patches`，全部退出码 0。
  - [ ] 文档门禁（若改 `patent.md`/`patent.zh.md`/`docs/patent-mode-design.md`）：`pnpm run verify-md-wrap`、`pnpm run verify-md-links`、`pnpm run test:docs` 全部通过；双语对应段落同步。
- [ ] **验证 · 真实场景（live）**：
  - [ ] 真实启动：先按仓库约定 `pnpm run build:artifacts`（若需要产物），再 `pnpm dsh web --patch apps/web/tests/pin-browse-picker.overlay.yml`，在模式选择中选择「专利模式」并新建会话。通过判据：预设成功加载、界面无 failed-to-load/broken 标记、Host/终端日志无 `Preset services require isolate realms: patentCadSources`；`patent-mount-driver` 的 `awaiting` 为空数组且无 `UNHANDLED`/未处理 loader 错误（这部分为无模型可验证的部分）。
  - [ ] 模型行为（需 `DEEPSEEK_API_KEY` 或仓库约定真实模型凭据；缺 key 时只能完成上面的无 key 加载验证，本项标记为未完成并交有环境负责人，不得用静态检查冒充模型行为）：
    - 发送「请说明你作为专利代理人的职责范围，并列出可用于 CAD 来源导入/映射的工具」：回复体现专利代理人设并提及 `import_cad_source`/`resolve_cad_mapping` 等已发布工具；会话记录中的 `patent_workflow_run` 调用若使用内置 manifest，参数为 `patent_*_v1` 完整 id，不出现未知 manifest 错误。
    - 发送「我代理专利权人，刚收到国家知识产权局的无效宣告请求书；只回答应加载哪个技能入口以及它与无效宣告请求方路径的区别，不要展开实体分析」：回复点名 `patent-invalidation-defense`，并区分请求方 `patent-invalidity`；技能加载/调用记录出现 `patent-invalidation-defense`。
  - [ ] 门禁真实语料验证（无 key 可做）：在干净工作区运行 `pnpm run verify-preset-tool-refs` 退出码 0；临时把 `patent.patch.yml:72` 的 `patent_novelty_v1` 改为 `novelty` 后重跑，退出码非零且包含文件、行号与 `novelty`；恢复后退出码 0。把命令输出摘要记入 PR 说明。
  - [ ] 第 5 项若用户已选 A/B：在真实专利模式会话检查对应工具面是否符合选项预期（见 §4）；若未选则记录“D-01 未决定、未改动”。
- [ ] **验证 · 性能（perf）**：
  - [ ] 指标：预设门禁/配置门禁耗时、真实挂载就绪耗时；探针：`/usr/bin/time -p pnpm run verify-preset-tool-refs`、`/usr/bin/time -p pnpm run verify-agent-preset-config`、`/usr/bin/time -p pnpm run verify-preset-mode-baseline`，以及 Web 启动中从选择专利模式到会话就绪的时间（以 `patent-mount-driver.ts:19` 的 `SETTLE_TIMEOUT_MS = 5_000` 为挂载等待上限依据，不再引用错误的 loader smoke 5s 说法）。
  - [ ] 主干基线：执行前在主干记录上述门禁命令耗时与环境（不得编造）；挂载耗时因主干当前挂载失败而**无主干可比**，如实把 PR-01 合并后首次可测值记录为后续基线，并在 PR 描述说明该例外。
  - [ ] 失败阈值：门禁耗时超过实测主干基线 20% 或绝对增量超过 2 秒判失败；真实挂载等待超过 5 秒（driver settle 超时）或出现 broken/awaiting 残留判失败；文档门禁若有改动按 `test:docs` 实测主干基线，增幅超过 20% 或绝对增量超过 5 秒判失败。
- [ ] **交互复核**：本 PR 修改预设加载、persona/工具路由并可能改动工具配置（用户/模型可见），**需 operator 复核**后才能合并；operator 需核对 PR-01 的 live 场景与方案 §4 的选项确认结果（若未选 D-01，PR-01 合并不包含该三项配置变更）。

### 3.2 PR-02：质量评分卡、确定性真值回归门禁与可复现基线

- [ ] **依赖项**：`PR-01` 已合入（健康 preset 上采集基线）；纯脚本开发可在 PR-01 评审期间并行准备，但不得提前采集/提交基线。从 PR-01 合入后的主干（或基于该主干的堆叠分支）切出；不改产品行为。
- [ ] **可改动文件（白名单）**：
  - 新建 `scripts/patent-quality-truth-eval.ts`、`scripts/patent-quality-truth-eval.spec.ts`
  - 新建 `scripts/fixtures/patent-quality-truth/**`（真值探针夹具、注入坏例/好例与基线清单）
  - `scripts/run-gates.ts`（将 `patent-defect-eval:check` 与新的真值评测门禁接入无 key 门禁）
  - `package.json`（仅为新脚本登记 `patent-quality-truth-eval` / `:check`，以及将既有 `patent-defect-eval:check` 接入所需条目）
  - 可选仅在需要扩展既有确定性语料/适配器时：`scripts/patent-defect-eval.ts`、`scripts/patent-defect-eval.spec.ts`、`scripts/fixtures/patent-defect-corpus/**`、`scripts/patent-quality-fixtures.spec.ts`
  - 可选仅在验证/扩展 `patent-oas` 评测面时：`scripts/patent-oas-run-core.ts`、`scripts/run-patent-oas.ts`、`scripts/patent-oas-gate-core.ts`、`scripts/verify-patent-oas-gold.ts` 及其 `scripts/patent-oas-*.spec.ts` / `scripts/verify-patent-oas-gold.spec.ts`、`packages/self-evolve/self-evolve-benchmark/examples/patent-oas/**`、`packages/self-evolve/evaluation/patent-oas*.json`（如改金标/rubric/协议，必须在同一 PR 重录 `goldDigest`/`evaluationDigest` 并经 `--accept` 采集新基线；不得只改结构不重录）
  - 不得修改 `packages/patent/**/src`、`packages/bundle/web-app/presets/*.yml`、`packages/bundle/web-app/skills/**`、`apps/**` 等生产代码；本 PR 不改变专利模式运行时行为。
- [ ] **唯一一项改动**：建立并冻结“可区分好坏产出”的质量测量层，作为 PR-03 的前置与后续回归门禁。
  1. **确定性真值评测器**（`scripts/patent-quality-truth-eval.ts` + fixtures）：
     - 通过真实确定性入口（不调用模型）覆盖关键错误类：`law_verify` 零引用/未识别片段/未知条号不得判通过；从属权项缺独立特征缺失覆盖不得得 literal/high；空输出/降级阶段/未评估项不得计入质量通过；受管成文缺联合校验/图面证据不一致必须阻断；`rule_check` 的 warn 与默认 scope 不得冒充完整通过等。每条探针有命中坏例与干净对照，按真实工具/处理器输入输出断言，断言失败必须定位到文件与规则。
     - 首次运行实测当前主干每个探针的通过/失败集合，把结果写入 `scripts/fixtures/patent-quality-truth/**` 的基线清单（记录命令、环境、时间与逐项状态；不得编造数字或失败数）。`--check` 的判据：任何**新增**失败即失败退出；已知失败清单必须与实测一致（修复后必须在同 PR 或 PR-03 更新清单，不允许静默遗留旧失败条目）；干净对照必须在所有情况下通过。
     - 若某些探针依赖 PR-03 才新增的 API/字段，先在 PR-02 用现有工具输出/契约层可观察点写探针；不得为本 PR 提前修改生产代码。
  2. **现有评测接线与评分卡**：
     - 将 `patent-defect-eval:check` 接入 `scripts/run-gates.ts` 的无 key 门禁（当前未接线）；保留其“回归一致性、非规则正确率”的 README 声明。
     - 将 `patent-quality-truth-eval:check` 接入 `scripts/run-gates.ts`；评分卡同时运行/核对既有 `verify-patent-oas-gold`、`patent-authority-eval:check` 以及相关专利快照/门禁，并输出命令、退出码、实测值、已知限制；不把不同被测面（prompt/workflow/headless/preset）分数混比。
     - 评估 preset 面模型评测可行性：如现有 headless 采集不能挂 `patent` preset，先用小样/`--dry-run` 验证可行路径（或记录明确限制），不得用 headless 分数冒充专利模式质量；若决定新增 preset 面，需同步处理 profile/基线/记录字段，缺少真实模型凭据时只记录可无 key 验证的部分。
  3. **基线记录**：对 PR-02 新增/现有全部探针运行并记录真实基线（关键失败计数 `F0`、各维度通过/失败、`patent-oas` 既有记录基线核对、命令耗时与 token/调用量若实测）；PR-03 的“100x”停止判据直接消费这份冻结清单，不在 PR-03 重新发明口径。
- [ ] **预期结果**：
  - 仓库有单一、无 key 可运行的确定性真值回归门禁（新脚本 + `patent-defect-eval:check` 接线），能对注入坏例/好例给出明确判定，且与既有 `patent-oas`/authority/快照门禁共同构成完整质量评分卡。
  - PR-02 合并时已知失败集合被如实冻结、无新增失败；所有已有门禁不回归；没有修改任何产品行为。
  - PR-03 可以用同一命令证明 `F0 → 0`（且未达标项有明确证据），不再靠自述或单次 LLM 总分。
- [ ] **SDK 副本同步步骤**：
  - [ ] 无 SDK 副本变更，仅运行 `pnpm run verify-sdk-preset-patches` 核验；通过判据：退出码 0（输出匹配）。
- [ ] **需要更新的基线/断言**：
  - [ ] `scripts/fixtures/patent-quality-truth/**`：首次实测后记录真实基线（逐项失败/通过清单；不预填未测数字；PR-03 修复后按新判据更新为全绿/零已知失败）；附带 `scripts/patent-quality-truth-eval.spec.ts` 覆盖基线清单格式、正反例、未预期失败/过期已知失败均失败退出。
  - [ ] `scripts/run-gates.ts` 接线后的 `patent-defect-eval:check` 与 `patent-quality-truth-eval:check` 在当前主干全绿；若修改既有 `patent-defect-eval` 语料，按 README 更新期望并证明清洁基线不产生 FP、已知错误不进入 expected。
  - [ ] 若修改 `patent-oas` 金标/rubric/gate：按仓库协议用 `pnpm run verify-patent-oas-gold -- --write` 重录摘要，带 key 采集后 `--accept` 基线；无真实 key 时不得合并改金标/权重的变更。
  - [ ] 不改 `scripts/preset-divergence-baseline.json` 与 `scripts/preset-mode-baseline.json`（无 preset 变更）；运行 `pnpm run verify-preset-divergence`、`pnpm run verify-preset-mode-baseline` 与 `pnpm run verify-sdk-preset-patches` 确认通过。
- [ ] **验证 · 单元测试（unit）**：
  - [ ] `pnpm exec vitest run scripts/patent-quality-truth-eval.spec.ts scripts/patent-defect-eval.spec.ts scripts/patent-quality-fixtures.spec.ts scripts/verify-patent-oas-gold.spec.ts scripts/patent-oas-run.spec.ts scripts/patent-oas-gate.spec.ts`（按实际改动的文件裁剪，但所有新增/修改 spec 必须运行）全部通过。
  - [ ] `pnpm run patent-quality-truth-eval:check`、`pnpm run patent-defect-eval:check`、`pnpm run verify-patent-oas-gold`、`pnpm run patent-authority-eval:check` 退出码 0；记录实际输出与已知失败清单（执行前在主干实测对照）。
  - [ ] 反向核验：临时在一个探针中注入新坏例，`patent-quality-truth-eval:check` 必须失败并指明探针 id/文件/规则；恢复后通过。
  - [ ] `pnpm run typecheck` 通过（若修改脚本类型）；`pnpm run test:docs` 在修改了脚本说明/README 时通过。
- [ ] **验证 · 真实场景（live）**：
  - [ ] 确定性真实入口场景（无 key）：用真实工具处理器/脚本入口运行新的真值探针与 `patent-defect-eval:check`，确认坏例被识别为失败/阻断、好例通过，报告字段与基线清单一致；在干净主干上运行 `pnpm run verify-patent-oas-gold` 确认无 key 金标门禁通过。
  - [ ] 模型评测面（需 `DEEPSEEK_API_KEY` 或仓库约定凭据）：`pnpm run gate:patent-oas -- --dry-run` 确认案例/轮次/调用数/预算；在有 key 环境按同一 profile 与既有被测面运行约定范围（优先核对仓库已有 7 案例 prompt 基线 96.43 与已有 workflow 基线，不混比不同面；新增 preset 面如可行则同 PR 记录基线）。通过判据：门禁判定不回归、记录写入 provider/modelId/execution/workflowId/tokens/durationMs 与预算内；若缺 key，明确记录未完成模型部分，不得冒充完成。真实 Web 启动验证（如涉及 preset 面探针）按 PR-01 的 `pnpm dsh web --patch apps/web/tests/pin-browse-picker.overlay.yml` 选择专利模式执行最小任务，确认评测脚本能采集其输出且不改变产品行为。
- [ ] **验证 · 性能（perf）**：
  - [ ] 指标：新增/接入门禁的运行耗时；模型评测采集的调用数、token 与 `durationMs`（若实测）；探针：`/usr/bin/time -p pnpm run patent-quality-truth-eval:check`、`/usr/bin/time -p pnpm run patent-defect-eval:check`、`/usr/bin/time -p pnpm run verify-patent-oas-gold`，以及 `gate:patent-oas -- --dry-run` 的计划行与真实采集记录。
  - [ ] 主干基线：执行前在 PR-01 合入后的主干实测上述命令耗时与已有基线记录（不编造；仓库记录的 prompt 面 7 案例×3 次 96.43 等仅作已有记录引用）；若改 `patent-oas` 需对比同面基线。
  - [ ] 失败阈值：确定性门禁耗时超过实测主干基线 20% 或绝对增量超过 2 秒判失败；真实模型采集超出 `--budget-ms`/`--timeout-ms` 或无合理说明的 token/调用膨胀（相对同面已有记录 >20%）判失败；若基线采集本身失败/缺 key 未执行模型面，必须标注未证明，不得用 0 或估计值替代。
- [ ] **交互复核**：本 PR 为评测脚本、夹具与门禁接线，不改变产品界面或模型可见输出；无交互复核需求。若修改金标/rubric/gate/权重或采集判据，需在 PR 说明列出 `goldDigest`/`evaluationDigest`/基线 diff 并由负责人复核口径。

### 3.3 PR-03：核心质量真值与证据闭环（质量跃迁）

- [ ] **依赖项**：`PR-01` 与 `PR-02` 已合入；开工前确认 `D-02`（受管成文 fail-closed 口径）；从 PR-02 合入后的主干切出。按 PR-02 冻结的评分卡与真值探针验收，不再另开 PR。
- [ ] **可改动文件（白名单；按四个提交块分组）**：
  - **块 A（法律引用与 `law_verify` 真值：F-LEG-018/019/058、F-LEG-034/035/036、F-PAT-161）**：`packages/law/law-core/src/cn-number.ts`、`continuation.ts`、`article-decision.ts`、`index-asset.ts`；`packages/legal/legal-law/src/reference.ts` 及 `assets/legal-law/*.yaml`、生成/校验脚本；`packages/patent/patent-law/src/reference.ts`；`packages/patent/patent-tools/src/managed-rule-gate.ts`、`managed-gate.ts` 及其工具输出/测试。
  - **块 B（权利要求、侵权与修改依据真值：F-PAT-474、F-PAT-281/283/284/339、F-PAT-334/335）**：`packages/patent/patent-core/src/infringement/all-elements.ts`、`conclusion.ts`、`claim-refs.ts`、`equivalence.ts`、`risk.ts`；`packages/patent/patent-core/src/atoms/handlers/builtin/coverage.ts`、`amendment-basis.ts`、`amendment-basis-diff.ts`、`amendment-basis-text.ts`；`packages/patent/patent-core/src/claim-draft/index.ts`、`adversary/review.ts`、`citation-ids.ts`、`graph/domains/citation-check.ts` 及相关持久化读取/测试。
  - **块 C（质量账本、未评估语义与交付门禁真值：F-PAT-274/299/331、F-PAT-337/342/345/347，以及收口质量 verdict）**：`packages/patent/patent-workflow/src/workflow/executor.ts`；`packages/patent/patent-core/src/atoms/handlers/builtin/draft-quality-ledger.ts`、`problem-check.ts`、`compare.ts`；`packages/patent/patent-core/src/filing-review/receipt.ts`、`packages/patent/patent-core/src/graph/domains/shared.ts`；`packages/patent/patent-tools/src/internal/evaluated-input.ts`、`packages/patent/patent-tools/src/tool/validate-specification.ts`、`packages/patent/patent-tools/src/atoms/spec-check.ts`、`legal-gaps.ts`、`figure-analysis.ts`、`packages/patent/patent-tools/src/tool/patent-workflow-run.ts`；预设 `packages/bundle/web-app/presets/patent.patch.yml` 的 `deliveryGate` 片段及生成副本、`scripts/preset-divergence-baseline.json`、`packages/bundle/web-app/tests/patent-preset.spec.ts`；相关技能/文档（`packages/bundle/web-app/skills/patent/**`、`packages/bundle/web-app/presets/patent.md`/`patent.zh.md`）。
  - **块 D（受管成文联合校验与图面证据一致性：F-PAT-164/246/379/464、F-PAT-266/267/268/273；依赖 D-02）**：`packages/patent/patent-tools/src/application/filing-validation.ts`、`packages/patent/patent-tools/src/figure/version-review.ts`、`submission-page.ts`、`packages/patent/patent-tools/src/managed-scope.ts`、`managed-filing-host.ts`、`managed-gate.ts`、`managed-rule-gate.ts`；`packages/patent/patent-filing/src/tool/build-patent-filing.ts`、`packages/patent/patent-filing/src/managed-host.ts`、`packages/patent/patent-filing/src/filing/managed-review.ts`、`engine.ts`、`svg-caption.ts`、`packages/patent/patent-workbench/src/case-reader.ts`、`packages/patent/patent-case/src/materialization-coordination.ts`、`packages/patent/patent-core/src/figure/acceptance.ts`、`packages/patent/patent-core/src/figure/svg-visibility.ts`。
  - **块 E（方案白名单补充：法条/证据/工作流信号真值加固与直接配套，自审整改补列）**：`packages/patent/patent-core/src/checker/engine.ts`、`checker/constants.ts`、`evidence/public-use.ts`、`workflow/signal.ts` 及其对应测试；`packages/patent/patent-tools/src/tool/claim-chart-build.ts`（`undetermined` 输出文案）；`packages/patent/patent-rule/src/index.ts`、`packages/patent/patent-rule/src/runtime/delivery-gate.ts`（数组条目证据条件 `itemField`/`itemEquals`）；`packages/patent/patent-rule/README.md`、`README.zh.md`、`README.i18n.yaml`；`packages/patent/patent-core/src/index.ts`（导出）；`packages/extensions/cordis-host-runner/src/api-catalog.ts`（生成物）；`docs/config-catalog.md`、`docs/config-catalog.zh.md`（生成物）；`scripts/gen-cordis-catalog.ts`（为既有客户端服务 `documentStaticHtml` 补登记豁免，使 `api-catalog.ts` 可重新生成）。前四个文件处理句界后缀、否定窗口与跨句信号回退，属于块 B/C 的“错误结论不得假通过”同一真值体系；其余均为块 B/C 的直接必要配套、导出/生成物与双语文档。补列后 PR-03 的改动范围与测试、快照证据一致，可按文件独立回滚。
  - 公共允许：上述相关包下的测试、夹具、键控快照（`packages/patent/**/tests/**`、`snapshots/session/patent-*`、`packages/bundle/web-app/tests/**`），以及 PR-02 基线清单的真值探针预期更新；不得顺手修改不相关包/预设/技能。若发生预设 YAML 变更，必须同步生成 SDK 副本并更新 divergence 基线。上述文件的直接必要配套（同包导出、工具输出文案、规则/配置 schema、配置/工具/API 生成物（`docs/config-catalog*.md`、`docs/tool-catalog*.md`、`packages/extensions/cordis-host-runner/src/api-catalog.ts`）、双语 README 与 `.i18n.yaml`）在测试与生成校验通过时一并纳入对应提交块。
- [ ] **唯一一项改动**：把“关键质量结论必须具备可验证真值、未评估/降级/缺证据不得通过”贯通到法律引用、权利要求/修改依据、质量账本/交付门禁、受管成文/图面证据四条链路；四个提交块可按序独立回滚，但合成一个 PR 交付。
  1. **提交块 A**：建立唯一的有序中文法条数字与修正条身份语法（拒绝畸形零位、支持千位与修正条、索引不可表达时 fail-closed）；款项定位必须有对应文本/段落元数据，缺失或不对齐返回 unverified/mismatch 而非整条 valid；`law_verify` 门禁显式分类 `passed`/`failed`/`not_assessed`，仅非空 findings、空 unrecognized、无阻断且字段完整才 passed，零 findings/未识别/字段缺失记 not_assessed 并阻断交付（无有效引用如需放行必须有显式人工 waiver）。
  2. **提交块 B**：从属权项侵权覆盖按“本权项 + 全部引用链特征”及多项从属择一最佳路径计算，缺 `claims` 旧图表保守不可判定；权项编号/引用/等同记录规范化与核验/评分共用一次结果，引用同时保留专利号与 D 标号；修改依据规范化保留承载数值/技术语义的 token，区分完整权项文档键与答复正文键，无法判定时降级/报错不静默放行。
  3. **提交块 C**：质量账本只消费执行结果携带的降级阶段集合（空主输出/显式降级不计通过）；评估身份纳入所有可改变判定的结构化输入与规则版本；`validate_specification` 逐项 blocking 元数据与重算未评估项不得丢弃；结构化输入严格校验并返回 degraded/未评估，`llmNode` 按声明 Schema 校验；预设 `deliveryGate` 读取 `draft_quality`/审核 verdict 而不只读 `ok/completed/manifestId`，`completed=true` 但实体门失败/未评估不得作为交付证据。
  4. **提交块 D**（在 D-02 确认后）：只保留一套权威成文联合校验并被真实 `build_patent_filing` 调用；回执验签与摘要绑定分离，版本复核按完整 PDIR 投影判断；最终验收与成文前共用案级图面结果、`consistent=false` 不得忽略、续绑绕过缓存按同一 descriptor 重读、验收核对 `case.figures` 与记录/摘要一一对应；隐藏/不可见图号不得充当可见证据。
- [ ] **预期结果**：
  - PR-02 的真值探针全部转绿（关键失败数 0；总体失败率满足 §1.2 的 `F0/100` 停止判据或补样后重新达标）；无 key 门禁（`patent-quality-truth-eval:check`、`patent-defect-eval:check`、`verify-patent-oas-gold`、`patent-authority-eval:check` 等）全绿。
  - 错误法条/未核验引用、从属权项误判、未评估/降级/空输出、缺联合校验/图面证据不一致等不再能在交付门禁中“假通过”；`patent_workflow_run`/交付门禁的完成语义与 `patent-quality-gate` 技能的“完成不等于通过”一致。
  - 既有 `patent-oas` 已录基线不回归（同 profile/同被测面比较，逐案例 delta 与噪声容差满足 gate；不把不同面分数混比）；相关会话快照与模型可见文档同步更新。
  - 其余未纳入本轮的高质量项（如 `adversary-review` 模型化、Q7a/Q7c 新台账、完整 90 天 P1/P2/P3）保留为后续，不因本轮 PR 扩列。
- [ ] **SDK 副本同步步骤**：
  - [ ] 运行 `pnpm run gen-sdk-preset-patches`；
  - [ ] 检查 `git diff -- packages/bundle/sdk-preset/presets/patent.patch.yml`：仅当预设 YAML 变更时出现预期同步（如 `deliveryGate` 片段），无意外文件；
  - [ ] 运行 `pnpm run verify-sdk-preset-patches`，通过判据：退出码 0（输出匹配）。
- [ ] **需要更新的基线/断言**：
  - [ ] `scripts/fixtures/patent-quality-truth/**`：按修复后的实际结果更新已修复探针与基线，关键失败清单归零；PR-02 的 `--check` 仍必须拒绝新增失败/过期已知失败。
    - 2026-12-27 自审整改：探针扩充为 9 个（补充未索引/未核验法条、受管返回联合校验生产作用域与旧草案版本、图面隐藏图号与验收重复图号、工具 scope 门禁、从属权项缺/畸形 `claims`），基线记录 `command`/`environment`/`recordedAt`，当前 9/9 通过、0 已知失败。
    - 诚实基线声明：修复前的历史 `F0` 未在独立 PR-02 提交中单独采集（PR-01/02/03 合并于同一提交），因此不宣称实测“F0→0 / 100x”；本轮以补齐后的 9 个确定性探针全绿 + 基线冻结作为后续回归门禁。
  - [ ] `scripts/preset-divergence-baseline.json`：若修改 `patent.patch.yml` 的 `deliveryGate`/其他行，运行 `pnpm run preset-divergence:baseline` 并审查 diff（仅预期行块变化）；运行 `pnpm run verify-preset-divergence` 通过；`scripts/preset-mode-baseline.json` 行集/上限不变时无需改，运行 `verify-preset-mode-baseline` 通过。
  - [ ] 依块更新受影响单元测试、Q0/缺陷语料期望（坏例期望从当前漏放改为阻断/未评估，并附合法好例放行对照）；若改模型可见文本/工具 schema/会话内容，同步 keyed snapshots、双语文档/README/JSDoc（按 `docs/AGENTS.md` 与翻译配对规则）；涉及 Session/Agent Loop/SessionEventMap 或双 SDK 预期输出时同步 TypeScript/Python SDK 预期输出。
  - [ ] `packages/bundle/web-app/tests/patent-preset.spec.ts` 与 `patent-preset-mount.spec.ts` 保持通过；更新后 `pnpm run verify-preset-tool-refs`、`verify-agent-preset-config`、`verify-cordis-config`、`verify-preset-mode-baseline`、`verify-preset-divergence`、`verify-sdk-preset-patches` 全部通过。
- [ ] **验证 · 单元测试（unit）**：
  - [ ] 按受影响包运行聚焦 vitest（至少覆盖块 A–D 的源文件对应 spec：`packages/patent/patent-core/tests`、`packages/patent/patent-tools/tests`、`packages/patent/patent-filing/tests`、`packages/patent/patent-workflow/tests`、`packages/law/law-core/tests`、`packages/legal/legal-law/tests`、`packages/patent/patent-law/tests`、`packages/bundle/web-app/tests/patent-preset.spec.ts`、`packages/bundle/web-app/tests/patent-preset-mount.spec.ts`、`scripts/patent-quality-truth-eval.spec.ts`）；先红后绿：每个修复块先提交对应失败回归（在 PR-02 基线/PR-03 分支父提交上确认失败），再提交实现；逐文件覆盖率按仓库门禁 100%。
  - [ ] `pnpm run patent-quality-truth-eval:check`、`pnpm run patent-defect-eval:check`、`pnpm run verify-patent-oas-gold`、`pnpm run patent-authority-eval:check`、`pnpm run verify-preset-tool-refs`、`pnpm run verify-preset-mode-baseline`、`pnpm run verify-preset-divergence`、`pnpm run verify-sdk-preset-patches` 全部退出码 0。
  - [ ] `pnpm run typecheck`、`pnpm run lint`、`pnpm run duplication` 通过；按 AGENTS 在最新 `pnpm run build:artifacts` 后运行 `pnpm run build:check` 或 `pnpm run build`；文档改动运行 `pnpm run verify-md-wrap`、`pnpm run verify-md-links`、`pnpm run test:docs` 通过。
  - [ ] 受影响键控快照：`pnpm run test:snapshot -- -t patent-`（或逐一 `-t <name>` 运行变更涉及的专利场景）全通过；未受影响的快照不无故重录。
- [ ] **验证 · 真实场景（live）**：
  - [ ] 无 key 真实工具/处理器入口：运行每个块的坏例与好例（如缺引用/未索引引用草案经 `law_verify`/交付门禁、缺独立特征的从属权项经 claim chart 覆盖、降级/空输出经 `patent_workflow_run`/质量账本、缺图面证据/`consistent=false` 经成文与验收入口），通过判据：坏例被阻断/标未评估且不产生正式交付；好例正常通过并保留原行为；报告字段与 PR-02 真值探针一致。
  - [ ] 模型真实场景（需 `DEEPSEEK_API_KEY` 或仓库约定凭据；缺 key 不得宣称完成）：按 PR-01 的 `pnpm dsh web --patch apps/web/tests/pin-browse-picker.overlay.yml` 启动，选择专利模式，分别发送最小代表性任务（新颖性/创造性分析、OA 答复、侵权比对、无效答辩/无效分析、受管成文），断言：模型使用正确 `manifestId` 与技能；交付前质量门禁按新真值阻断缺证据/未评估稿，合规稿通过；`patent_oas` 既有 prompt/workflow 面重新采集与已录基线比较不回归且满足 §1.2 停止判据；在 PR 说明记录实际命令、环境、provider/modelId、tokens/durationMs 与逐案例结果；若环境缺 key，明确列出未完成的模型验证并交负责人，不得编造通过。
  - [ ] D-02 确认后：真实受管成文入口分别运行缺联合校验/旧审批回执/图面不一致与合法受管稿，断言输出写入前阻断/放行与报告一致；若 D-02 未确认，块 D 不开工并在 PR 中保持待决定（不擅自采用 fail-closed）。
- [ ] **验证 · 性能（perf）**：
  - [ ] 指标：各块确定性解析/校验耗时与峰值内存、`law_verify`/交付门禁评估耗时、图面验收链与续绑耗时、`patent-oas` 采集 token/调用数/总时长；探针：按块运行真实测试脚本/基准脚本（如 10k 次法条解析、1MB 文本扫描、1,000 项权项闭包、1MB SVG/10k 图验收链、受管门禁单次评估），使用 `/usr/bin/time -p` 或测试内计时并记录环境；`gate:patent-oas` 采集记录读取 `tokens`/`durationMs`/调用数。
  - [ ] 主干基线：执行前在 PR-02 合入后的主干（或相应块基线）按相同探针实测并记录，不编造未测数；既有 `patent-oas` 已录基线按同面比较（prompt 7×3 聚合 96.43 为仓库记录、workflow 面已有 OA/披露记录；不混比不同面，执行时重新核对 digest）。
  - [ ] 失败阈值：各确定性探针与门禁耗时慢于实测主干基线 20% 以上（或出现原本不存在的回溯/秒级退化、单次 1MB 处理超过约定 100–200ms 需说明）判失败；受管/联合校验峰值内存增长超过 10%–20% 判失败；`patent-oas` 任一案例/节点回退超出既有 `maxDrop` 或 `noiseMultiple × SE_Δ` 容差、或 token/时长超出同面记录 20% 且无合理说明判失败；未实测的 perf 项按未验证处理。
- [ ] **交互复核**：本 PR 改变模型可见质量门禁结论、交付/成文阻断行为与可能的工具输出/技能文本，**需 operator 复核**后才能合并；operator 需抽查坏例阻断/好例放行、`patent-oas` 对比结果与文档/技能同步。

## 4. 待用户决定：第 5 项配置不对称（D-01，选项 A / B）

**已核对的现状（只读调查）**：

- `packages/bundle/web-app/presets/patent.patch.yml:229-242`：`tool-subagent-control` 未写 `config`（`interrupt` 默认 true，`packages/subagent/tool-subagent-control/src/index.ts:26-32`）；`tool-subagent` 仅 `provider: spawn`、`toolName: subagent`（`modelSelection`/`modelDiscovery` 默认 false，`packages/subagent/tool-subagent/src/index.ts:88-89`）。
- `packages/bundle/web-app/presets/patent.patch.yml:735-739`：`tool-web` 为 `fetch: true`、`searchTimeoutMs: 60000`；未写 `fetchTimeoutMs`（默认 30,000ms）与 `fetchMaxOutputChars`（默认 200,000，`packages/web/tool-web/src/index.ts:32,39`）。
- **对齐参考事实**：`standard.patch.yml:92-102`、`patent-flow.patch.yml:213-224`、`cordis.patch.yml`、`ptc.patch.yml` 的子代理配置含 `interrupt: false`、`modelSelection: true`、`modelDiscovery: true`；`standard.patch.yml:114-118` 的 `tool-web` 与 `patent` 相同（未设 `fetchTimeoutMs`/`fetchMaxOutputChars`），**不能把 `standard` 说成 `tool-web` 对齐对象**。`fetchTimeoutMs: 60000` 与 `fetchMaxOutputChars: 200000` 只在 `patent-flow.patch.yml:276-283` 与 `legal.patch.yml:395-401` 等预设出现；`document`/`legal` 的子代理配置与 `patent` 相同。差异已登记在 `scripts/preset-divergence-baseline.json`（当前 patent 哈希：`tool-subagent` `8a29d25f05`、`tool-subagent-control` `65ef94426c`、`tool-web` `6d1ff9647d`，执行时以文件实际值为准）。
- **该三项的业务意图未知；本方案不替用户选择**。D-01 的决定不阻塞 PR-01 其他项；决定后并入 PR-01 的同一预设修改（不新增 PR），未决定时保持现状不改。

### 选项 A：`PR-01-A` 对齐（改配置向已有全工具面看齐）

- [ ] **依赖项**：用户明确选择 A；并入 PR-01 执行，不单开 PR。可改动文件见 PR-01 白名单。
- [ ] **唯一一项改动**：在 `patent.patch.yml` 中：
  1. `tool-subagent-control` 增加 `config: { interrupt: false }`（取消注册 `interrupt_agent`，对齐 `standard`/`patent-flow`/`cordis`/`ptc`）；
  2. `tool-subagent` 增加 `modelSelection: true`、`modelDiscovery: true`（对齐上述预设）；
  3. `tool-web` 增加 `fetchTimeoutMs: 60000` 与显式 `fetchMaxOutputChars: 200000`（对齐 `patent-flow`/`legal`；`search: true` 如需显式化，按工具 schema 当前默认核对后再决定，不把它留成隐式子选项）；所有新增注释放在各自 `- id:` 行之后；
  4. `patent-preset.spec.ts` 增加断言检查这三处配置值。
- [ ] **预期结果**：专利模式子代理可传模型选择并发现模型，`interrupt_agent` 不再注册，`web_fetch` 超时 30s→60s，输出上限保持 200,000；跨预设差异减少且基线只记录可解释变化。
- [ ] **SDK 与基线**：运行 `pnpm run gen-sdk-preset-patches` 同步 SDK 副本并通过 `verify-sdk-preset-patches`；运行 `pnpm run preset-divergence:baseline`，审查 diff 仅 `tool-subagent`/`tool-subagent-control`/`tool-web` 的 patent 行块变化（若行块含分享行，确认没有把注释写到上一行块）；运行 `verify-preset-divergence` 与 `verify-preset-mode-baseline` 通过；`patent-preset.spec.ts` 断言更新。
- [ ] **验证 · unit**：`pnpm exec vitest run packages/bundle/web-app/tests/patent-preset.spec.ts` 通过；`pnpm run verify-agent-preset-config`、`verify-preset-tool-refs`、`verify-sdk-preset-patches`、`verify-cordis-config` 通过。
- [ ] **验证 · live**：真实专利模式会话核对工具列表包含 `list_subagent_models`、不含 `interrupt_agent`，子代理模型参数可被接受；`web_fetch` 配置解析为 60,000ms（结合工具 schema/真实请求验证）；预设加载正常。
- [ ] **验证 · perf**：指标为工具清单变化（预期 +`list_subagent_models`、-`interrupt_agent`）与会话就绪耗时；主干基线执行前实测记录；失败阈值：出现上述之外的任何工具增删或会话就绪变慢超过 20% 判失败。
- [ ] **代价与风险**：模型可见工具面与子代理参数行为改变，影响提示词/token/成本；开启模型选择可能导致子代理使用不同模型；移除 `interrupt_agent` 需确认团队/流程不依赖中断入口；`web_fetch` 慢请求占用更久；需 operator 复核交互变化后才能合并。

### 选项 B：`PR-01-B` 保持现状并补注释

- [ ] **依赖项**：用户明确选择 B，且提供/确认三条差异的真实业务理由；并入 PR-01 执行，不单开 PR。
- [ ] **唯一一项改动**：不改任何配置值、工具清单或业务代码；仅在 `patent.patch.yml` 三个目标行各自的 `- id:` 行之后写注释，说明为何专利预设不启用子代理模型选择/发现、为何保持 `interrupt` 默认、为何 `web_fetch` 保持默认 30s（而 `searchTimeoutMs` 60s）的业务理由；注释必须来自用户/负责人确认，不得猜测编造。**注释写在 `- id:` 行之前会污染上一条共享行块，禁止这样做。**
- [ ] **预期结果**：运行时/工具面/失败行为与主干逐项一致；维护者能看到差异的明确依据；后续不会误认为遗漏。
- [ ] **SDK 与基线**：运行 `pnpm run gen-sdk-preset-patches` 同步 SDK 副本并通过 `verify-sdk-preset-patches`；运行 `pnpm run preset-divergence:baseline`，审查 diff 预期仅目标 patent 行块哈希变化（`tool-subagent`/`tool-subagent-control`/`tool-web`；若注释影响共享行块则中止并调整位置，不得把无关行变化录入基线）；运行 `verify-preset-divergence`/`verify-preset-mode-baseline` 通过。
- [ ] **验证 · unit**：`pnpm exec vitest run packages/bundle/web-app/tests/patent-preset.spec.ts` 通过（原配置断言不变）；`verify-agent-preset-config`、`verify-preset-tool-refs`、`verify-sdk-preset-patches` 通过。
- [ ] **验证 · live**：真实专利模式会话核对工具清单与主干一致（无 `list_subagent_models`，仍有 `interrupt_agent`，`web_fetch` 默认行为不变）；预设加载正常；注释未改变模型可见行为。
- [ ] **验证 · perf**：工具集合、会话就绪耗时与主干一致；探针同选项 A 执行前实测；任何工具集合变化或就绪变慢超过 20% 判失败（说明注释改动意外影响行为）。
- [ ] **代价与风险**：需要用户确认真实业务理由；不解决工具面不对称本身，差异继续存在于基线；无需交互复核，但注释内容需用户确认。

## 5. 可选后续项（不占本轮 3 个 PR，需另议）

- **`adversary-review` 真实模型化**：`packages/patent/patent-core/src/atoms/handlers/builtin/adversary-review.ts` 当前 `usesModel: false`（确定性骨架，TODO 在 `:15,155`），无法替代真正的独立实体复核；涉及模型注入与 Session 事件，单独立项/评估成本，不混入 PR-03。
- **证据闭环新件 Q7a/Q7c**：`FeatureClosure` 台账、`citation_receipt`（2026-12-16 方案的 P1/P2 后续）未在本轮四块内；PR-02 的探针可为后续留接口，但本轮不建新数据模型。
- **90 天其余 P1/P2/P3**：未纳入 PR-03 的发现（如 Teams 租约、成文原子发布、取消结算、文档预览、P2/P3 硬化等）继续按 `docs/code-review/13-continuous-90d/reports/2026-12-26-remaining-remediation-plan.md` 处理，不在本轮扩 PR。
- **`order: 5` 去重**：`patent.patch.yml:15` 与 `cordis.patch.yml:9` 同为 5，当前排序按 `id` 决胜（`packages/preset/agent-preset-registry/src/index.ts:231`）；改变顺序是用户可见交互，若要做单独立项并走 operator 复核。

## 6. 仍未证明的事项

1. **完整应用内专利模式激活尚未重新实测**：先前调查用 `mountPreset` 复现过 isolate 报错，但本轮未启动完整 Web/Desktop 应用；PR-01 的 live 项必须补齐实际加载/新建会话/无 failed-to-load 的证据，缺模型凭据时只能完成无 key 部分。
2. **修正后的真实模型行为未测**：尚未验证真实模型在修正 persona/路由后一定传完整 `patent_*_v1` id、加载 `patent-invalidation-defense` 并遵守质量门禁；PR-01/PR-03 的有 key live 场景必须完成，缺 key 不得作为通过。
3. **100 倍数值基线尚未测量**：本方案没有编造失败率或基线；仓库记录 `patent-oas` 96.43 等只是既有 README 记录，本轮未运行；PR-02 必须实测并冻结 `F0`，若 `F0=0` 需先扩样制造真实失败再计算。
4. **preset 面模型评测可行性未验证**：现有 `gate:patent-oas` 主要跑 headless profile，不挂 `patent` preset 的人设/技能层；PR-02 必须验证可行采集路径或明确记录该限制，不能用 headless 分数冒充完整专利模式质量。
5. **第 5 项业务意图未知（D-01）**：没有文档/提交记录证明 `patent` 为何保持与对齐预设不同的子代理/`tool-web` 配置；未决定前不能判断 A/B 哪个更符合产品意图。
6. **受管成文 fail-closed 口径未确认（D-02）**：F-PAT-164/246/379/464 是否进入生产授权/提交门禁及旧审批回执兼容策略需用户确认；PR-03 块 D 在确认前不开工。
7. **`docs/patent-mode-design.md` 长期定位未确认（D-03）**：保持设计史并做最小历史标注，还是重写为现行参考，需用户确认；未确认时 PR-01 不改该文件。
8. **仅安装 `sdk-preset` 的技能路径解析未在独立环境实测**：CLI profile 布局下有效，但脱离 web-app 的独立安装风险仍未验证；本方案不改依赖关系。
9. **15 个未纳入 PR-03 的 90 天高/中项及 P2/P3 未在本轮验证**：例如 `adversary-review` 模型化、Teams/持久化/预览/其他领域包问题仍开放；本轮只覆盖 PR-03 明列四个块。
10. **其他性能数字与 UI 观感未实测**：各门禁/真实挂载/模型采集的主干基线要在对应 PR 前现场实测并记入 PR；`order` 重复等 UI 顺序未截图核验，全部 16 个 SKILL.md 的自然语言内容未逐字穷尽。
