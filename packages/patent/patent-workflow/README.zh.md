---
description: "专利执行管线（`ctx.patentWorkflow`）的 Service Definition：声明式工作流执行器、灵活计划层、plantask 人机协作状态机与案卷问题条目 schema，移植自 Sati。本包把持久的 `patent/plantask`、`patent/plantask-recovery`、`patent/workflow-run`、`patent/evidence-ledger`、`patent/legal-gaps`、`patent/filing-review` 与 `patent/model-call` 事件写入调用代理的会话日志，并经可选的 `ctx.approval` 接缝解决 plantask 审批。"
kind: "package-reference"
---

# @deepseek-ai/dsh-patent-workflow

[English](README.md) | 中文

## 概述

专利执行管线（`ctx.patentWorkflow`）的 Service Definition：声明式工作流执行器、灵活计划层、plantask 人机协作状态机与案卷问题条目 schema，移植自 Sati。本包把持久的 `patent/plantask`、`patent/plantask-recovery`、`patent/workflow-run`、`patent/evidence-ledger`、`patent/legal-gaps`、`patent/filing-review` 与 `patent/model-call` 事件写入调用代理的会话日志，并经可选的 `ctx.approval` 接缝解决 plantask 审批。

## 目录

- [服务](#service)
- [制品](#artifacts)
- [案卷问题条目](#case-docket-issues)
- [审批接线](#approval-wiring)
- [配置](#configuration)
- [计划编译](#plan-compilation)
- [Model Experience](#model-experience)
- [已知局限与延期工作](#known-limitations-and-deferred-work)

<a id="service"></a>
## 服务

`PatentWorkflow` 服务暴露管线入口，并从本包根导出再导出纯管线 API（workflow、workflow-dag、workflow-store、flexible-plan、flexible-plan-store、plantask、worker-contract、role-contracts、docket-issue）。该公开面还包含 manifest 执行链助手 `manifestToFlowGraph`、`validateWorkflowManifestDag`，灵活计划编译器 `toCompiledGraph`，以及角色工具展示助手 `workerTools`。

### runWorkflow(manifest, ctx, executor?, options?, agent?)

经移植的执行器运行工作流 manifest，并在传入 agent 时把 `patent/workflow-run` 事件写入 `agent.session`。阶段声明 atom 或回退到 `executor`；阶段在 `consumes` 中列出上游阶段 id 时，这些阶段的产出会交给 executor（manifest 与图两条路径都把每个已执行阶段的产出存在该阶段 id 下），原子阶段则直接读共享 state；审批门 `InterruptStageError` 暂停运行并返回 `interrupted` 而非失败，宿主以 `options.approvalGrants` 续接。中断结果携带 `recovery` 恢复点，记录下一阶段索引、管线状态、回退次数、待处理修订与初始材料摘要。把该结果作为 `options.resumeFrom` 传入会恢复已完成阶段的产出并从该索引继续；本次调用上下文不会覆盖已完成阶段的产出，即使阶段 id 与 `input` 这类材料键同名；材料摘要保持首次运行的记录，续跑因此能区分本次材料与初始材料。恢复点缺失或不一致、manifest 或案件类型不同都会在执行下一阶段前失败。不传 `resumeFrom` 时，审批授权仍保持整次重跑行为。审批门不会进入并行窗口，宿主一次只取一个人工决策；`options.approvalGrants` 只接受本 manifest 的审批门阶段 id，其它 id 在执行前被拒绝。审批门 handler 自行取得决策时返回 `APPROVAL_GRANTED_KEY`，执行器按预批准门同样消费该标记、写入相同的 `APPROVED` 占位，且绝不把标记并入共享 state，因此现场放行无需重跑。审批门阶段的 `params.review_keys` 指定现场询问用户时引用的状态键，询问文本只带这些产出的限长摘要，并明确列出超过预览上限而未展开的键，以及没有有效文本或非字符串的键；暂停路径仍在运行结果里给出完整阶段产出。取消是类型化的：阶段边界前已中止的信号以 `WorkflowError` 拒绝运行；阶段执行中到达 handler 或 executor 的中止以 `StageCancelledError` 拒绝；executor 会收到该阶段的取消信号，两条路径都不重试、不写降级阶段输出。运行终态包含证据来源时，结果同时携带 `evidenceLedger`，并追加 `patent/evidence-ledger` 事件，按来源逐条给出收据；执行了 `legal-gaps` 阶段的运行还会追加 `patent/legal-gaps` 事件，携带该阶段的报告。`options.onComplete({ result, state })` 在执行与持久化结束后运行一次，回调抛错追加到 `warnings`。`appendFilingReviewEvent` 在工具层产出提交前审核 receipt 时，以可忽略的 `patent/filing-review` 事件记录。回退可由阶段输出文本（`whenOutputMatches`）或阶段经 `_revision_signals` 返回的结构化 `RetrySignal` 触发；`retry.routes` 把 `RetrySignal.gapId` 映射到各自的回退目标，未命中的信号回落到 `retry.rewindTo`。一次评估请求多个目标时，执行器以最早的目标作为重跑起点，较晚的目标随其下游阶段一并重做，每条信号各自记录自己的 `rewindTo`；每次回退向运行结果的 `revisions` 追加一条 `RevisionRecord`（缺口编号、回退目标、前后产出摘要、原因、结果），上限 64 条，超出时以 `revisionsTruncated` 标记。每条记录的 `before` 与 `after` 摘要都取自它自己的回退目标阶段。结构化缺口耗尽记录 `outcome: 'exhausted'` 并在阶段产出前加 `[WORKFLOW_REVISION_EXHAUSTED]`，不把阶段标成降级；运行仍可能报 `completed: true`，因此未闭合缺口须查看 `revisions`。manifest 与直接调用 `runStageOnce` 的重试预算必须是 100以内的安全整数；更大或非安全数值会在任何阶段执行前校验失败。

`patent_disclosure_v1` 与 `patent_patentability_v1` 在撰写前运行 `figure_analysis`（sub_agent，对 `figure_files` 中每个文件调用一次 `analyze_patent_figure`）与 `figure_analysis_parse`（确定性 `figure-analysis` 原子）；收口阶段按声明的 schema 校验 sub_agent 的 JSON 数组，不匹配即降级，默认 `requireAllSteps` 的运行判为未完成，不会带着未校验的分析继续。无附图、无视觉能力或未产出结果时写 `figure_analysis_skipped`，使说明书门禁能区分“未核”与“已核且一致”。两条链在 `spec_check` 之后运行 `figure_consistency`（确定性 `figure-consistency` 原子），读取 `Config.figureNumeralsFile`，把标号表与说明书正文双向核对，并检查附图说明的图号跳号、顺序、重复与声明数量。`patent_disclosure_v1` 现有 30 个阶段；仓库默认 `workflowStageBudget` 仍为 29，运行该链的部署提高到 32（随包 preset 已配置）。

`patent_disclosure_v1` 在 `slop_clean` 与 `legal_gaps` 之间运行 `draft_review`（原子 `draft-review`）。审查员回合只读 `specification`、`claims_draft`、`pfe_triples`/`features` 与 `prior_art`，按 A26.3、A26.4（支持与清楚性）、A31.1 单一性与 A33 修改依据输出结构化争议点，逐条复核锚点是否命中说明书或权利要求，并写入 `draft_review_report`、`draft_review_disputes` 与 `draft_review_passed`。可执行争议点按类别发出 `RetrySignal`：充分公开、支持与修改依据回退到 `draft_specification`，清楚性回退到 `draft_claims`，单一性回退到 `claim_strategy`。最多允许三次回退；第四次审查仍失败时保留该轮产出，经 `legal_gaps` 进入 `review_gate`。`legal_gaps` 以 warn 级检查项报告 `draft_review_passed`，并把 `search-coverage` 回退信号路由到 `search`（`rewindTo` 对其余缺口仍为 `extract_problem`），因此覆盖度报告缺失时重跑检索阶段而不是提取链。同一清单以 warn 级报告 `amendment_reserve_passed`（专利法第33条）：独立权利要求缺少交底原文中的结构等同、步骤替换或数值上下界时不回退。`review_gate` 的 `review_keys` 包含 `amendment_reserve_report`。`draft_specification` 把交底原文里已写明的这三条替代抄入实施例索引，不为缺口补写句子。`slop_clean` 传入 `EMBODIMENT_FEATURE_BLOCK_CHAR_BUDGET`（带特征编号的实施例块每块 1500 个可见字符，尚未按交底语料定标）；超出时套话报告记为需修订，不改变 `slop_score`。

`patent_disclosure_v1` 在 `report` 与 `draft_claims` 之间运行 `claim_strategy`（原子 `claim-strategy`）。该阶段在成文前固定特征归属：必要/可选特征各带一段经锚点校验器复核的交底书原文摘录，从权树记录模型的分层决策且从权编号从 2 起连续，`prior_art_ref` 必须已经出现在新颖性结论或已过滤文献中。锚点未命中或编号编造使阶段失败，`draft_claims` 因此不会收到空策略表。`draft_claims` 随后确定性渲染独立权利要求与从权树，从权专员只能重排或补充带有可选特征编号的从权；任一 `claim_lint` error 否决本轮草稿。审批门从 `draft_claims` 写入的 `review_context` 读取特征表与从权树。

`builtinPatentManifests` 是九个内置 manifest 的数据目录：patent_novelty_v1、patent_disclosure_v1、patent_inventiveness_v1、patent_patentability_v1、patent_oa_response_v1、patent_invalidation_v1、patent_reexamination_v1、patent_infringement_v1、patent_filing_review_v1。无效宣告与复审两个 manifest 共用同一个阶段构建器，差异只在确定性阶段的接线：无效宣告用无效理由表与 `invalidity` 图表模式，复审用复审理由表（多一项专利法第 2 条第 3 款的实用新型客体缺陷理由，专利权类型单独输出）与 `reexamination` 图表模式，后者也让两种案件落盘的对照表互不覆盖。两条链都在请求书正文之前跑 `admissibility`（请求期限、理由援引、一事不再理、主体资格），其后是由模型撰写正文的 `draft` 阶段与只报分不回退的 `slop_gate`。两条链都不接 `amendment_basis`：该原子从它所读的文本里提取「修改后权利要求」，而请求书正文同时承载理由与修改对照表，实测在复审链上把程序表述「权利要求 3 删除」读成了新增技术特征并报出不存在的缺陷。A33 核对需要把修改后权利要求作为独立输入。

`patent_filing_review_v1` 是固定八阶段的申请文件提交前审核：`spec_check` → `figure_consistency` → `enablement_report` → `claim_breadth` → `draft_review` → `revision_ledger` → `legal_gaps`（filing profile）→ `draft_quality`，其中三个阶段调用模型，不回退改写，也没有审批门。它的 `legal_gaps` profile 只覆盖本次审核实际运行的撰写质量义务（说明书形式、权利要求支持、附图一致性、充分公开、概括范围、换位审查），缺少必需输入时记未评估，不冒充检索、新颖性或程序期限审核。工具层按实际审核的权利要求、说明书、摘要、结构化附图输入与图证据引用构建带版本的投影，把 `filing_review@<64 位摘要>` receipt 以 canonical JSON 写入 `<caseDir>/artifacts/`，并追加可忽略的 `patent/filing-review` 事件。receipt 携带 `evaluated`、带投影版本的 `draftDigest`、各门 verdict、`failed`/`unassessed` 计数、`degradedSteps`、修订账本状态与 `readiness`；质量失败时 `completed` 仍为 true，降级或缺失输入记未评估而不是通过；空主输出记为显式降级阶段产出，receipt 构建器在持久化前校验每份 receipt。

这些 manifest 共声明 44 个不同原子。`registerBuiltinAtoms()`（由 `PatentWorkflow` 构造函数与 dsh-patent-tools 调用）提供其中 33 个核心原子；依赖 patent-tools 的 slop 引擎、说明书校验器、附图分析、期限起算与规则资产的十一个原子（`admissibility`、`draft-specification`、`eligibility`、`figure-analysis`、`figure-consistency`、`legal-gaps`、`response-check`、`response-ledger`、`slop-gate`、`spec-check`、`tighten`）由 `@deepseek-ai/dsh-patent-tools` 在其插件 effect 中注册。仅挂载本包时，声明了这十一个原子的 manifest 会在执行任何阶段之前被未知原子检查拒绝；请挂载 dsh-patent-tools，或经 `options.atoms` 与 `options.handlers` 注入对应契约与 handler。

### runPlantask(agent, caseId, planSteps, options?)

驱动 plantask 计划经过 planning → awaiting_approval → executing。awaiting_approval 门经 `ctx.get('approval')` 解决；无审批服务时计划 fail-closed（replanning）而非自动放行。`options.autoApprove: false` 让计划停在 awaiting_approval 等待带外决策。空计划步骤在取审批前被拒绝，案卷不会在无任务时挂起。挂起计划向所有者会话写入不可忽略、带 schema 版本的 `patent/plantask-recovery` 事件，并以规范化工作区和案卷为键把最新记录索引到 `patent_workflow_recovery` 存储域。宿主有稳定工作区身份时可传 `options.workspaceId`；省略时从会话 cwd 推导。后续决定从所有者会话日志找到已保存身份。`patent/plantask` 只保留为兼容观察事件，不再是恢复权威。该路径要求 `ctx.storageDomain`；会话日志 durability 失败会在更新索引前拒绝。

### approve(agent, caseId, decision) / reject(agent, caseId, decision)

针对停在 awaiting_approval 的 plantask 的异步决策入口：`approve` 续接至 executing，`reject` 带可选 `decision.feedback` 回退至 replanning，已达持久化轮次上限时直接收在 finished。`decision.expectedGeneration` 必须等于调用者审阅时的挂起 generation；当同一所有者会话在多个工作区记录了相同 caseId 时，必须用可选的 `decision.workspaceId` 指定规范化工作区，否则以 `PLANTASK_RECOVERY_CONFLICT` 拒绝猜测。调用必须给出所有者会话；没有挂起计划、由其他会话调用、generation 已陈旧，或日志与可重建索引冲突时抛 `PlantaskRecoveryError`。两条路径都追加完整恢复快照、刷写所有者会话，再更新索引；索引过期或缺失时从会话日志重建。

### loggedPatentModel(port, agent, context)

包装专利模型端口，使其服务的每次调用向 `agent.session` 追加一条 `patent/model-call` 事件，记录调用点、manifest、provider 路由、token 用量与可见输出文本。agent loop 自己的调用记为 `request/*` 与 `assistant/*`；专利工具在函数体内发起的模型调用两者皆无，请求因此对会话日志不可见，keyless 回放也无法重建调用次序。请求侧无需自己的记录即可重建：工具调用的入参已入日志，manifest 与该轮各阶段产出共同构成提示词。流中途失败，或消费方提前停止时，仍追加已经产出的文本，并设置 `truncated: true`。流正常结束则不带 `truncated`。keyless 回放把截断记录当作抛错，接在这段文本之后，因此这段前缀不会被当成正常结束回放。无 agent 时（直接库调用、单测）原样返回端口。端口支持 `withRoute` 且 Agent 指定了模型时，包装器先按该选择重路由每次调用：工具运行在会话使用的模型上，而不是可能已经变化的部署默认值上；事件记录调用实际解析到的路由。

<a id="artifacts"></a>
## 制品

带 `caseId` 的 manifest 运行会把具名中间产物收集到 `<caseDir>/artifacts/`（与 `workflow-runs/` 平级）：`<名称>@<12 位 sha256>.md` 存正文，`index.json` 存元数据。制品按案件聚合，因为后续运行只拿得到 `name@digest`，不知道产出 run id；run id 又是案件与 manifest 的确定值。输入白名单六类：`claims_draft`、`spec_draft`、`claim_strategy`、`feature_table`、`search_summary`、`response_plan`；store 另接受 `oa_previous_claims` 与 `oa_previous_claim_strategy`，供答复链写回，以及 64 位摘要的 JSON 证据制品名 `drawing_artifact`、`figure_acceptance`、`figure_review` 与 `filing_review`。`spec_draft` 读取 state 键 `specification`。写入是原子的，同内容幂等，空值不落盘。`index.json` 损坏或格式不符时，`listArtifacts`/`getArtifact` 的元数据读取按空索引处理，而 `putArtifact` 以 `index-unreadable` 拒绝并保留旧索引字节，不覆盖已有条目。`createArtifactStore(rootDir)` 返回限制在 `rootDir` 内的同一组四个操作：越出该根的 `caseDir` 以 `case-outside-root` 拒绝；`caseDir` 本身、`rootDir` 之下的每个路径组件、`<caseDir>/artifacts`、`index.json` 与制品正文若是符号链接同样以 `case-outside-root` 拒绝（`rootDir` 自身及其祖先不检查）。`createUnconfinedArtifactStore()` 只跳过根内包含性检查，供允许路径形式案号的 `allowCasePath` 部署使用；上述符号链接检查仍然生效。这些守卫在每次操作前执行，无法消除 `lstat` 检查与随后读写之间的并发替换窗口。

`ScopedArtifactStore` 是专业代码使用的无路径制品端口：`putArtifact`、`putContentAddressed`、`getArtifact` 和 `listArtifacts` 都不携带案件目录。`bindArtifactStore(store, caseDir)` 把旧 `ArtifactStore` 绑定为受管端口；采集器与补采既接受旧 `caseDir`/`store` 组合，也接受 `artifacts` 端口；`putApprovalReceiptInStore`、`readApprovalReceiptFromStore`、`createScopedApprovalReceiptVerifier`、`verifyFilingReviewReceiptFromStore` 和 `createScopedFilingReviewReceiptVerifier` 在不改变旧函数的前提下为受管调用方提供相同的收据读写与校验能力。`createScopedAcceptanceArtifactReader(artifacts, readSource?)` 与 `readFigureAcceptanceFileFromStore` 把“验收 → 记录 → artifact → 来源”的校验应用到已绑定端口；调用方可按声明的 SHA-256 摘要提供非制品来源。`ARTIFACT_API_VERSION` 为 9。

`putCadResource`、`readCadResource` 与 `listCadResources` 在 `<caseDir>/cad-resources/scopes/<作用域摘要>/` 下维护独立、版本化的 CAD JSON 目录；七个资源名覆盖来源包、部件登记、映射表、映射解析、状态清单、准入豁免和来源影响报告。`case` 与 `project` 作用域使用不同目录；引用包含资源名与完整 SHA-256，读取校验完整 UTF-8 字节，写入不改变 `artifacts/index.json`、其白名单或 run 元数据。这些增量导出使 API 版本升为 9。

`runWorkflow` 新增只读回调 `options.onStageOutput(stageId, state)`，在阶段输出合并进共享 state 后调用。回调抛错写入结果的 `warnings`，不改变阶段成败或完成判定。续跑时，恢复点之前被跳过的阶段从记录的 `stages[].output` 补采，并标记 `recoveredFromRun`；无法由主输出还原的结构化键保持部分状态。没有 `caseId` 的运行不写制品。

服务挂载 `ctx.storageDomain` 时，`runWorkflow` 还会在每个非审批门阶段尝试执行前，把操作写入 `patent_workflow_operations` 域。新的记账运行未传 `runId` 时会生成独立的内部 operation run 身份；续跑继承 `recovery.operationRunId`，因此同一 manifest 的两次独立运行不会互相回放旧回执。执行器在回放完成回执或显式重试未知尝试前会核对计划动作与输入摘要，拒绝阶段输入不匹配的记录。每条记录携带稳定 operation id、输入摘要与计划动作；完成记录保存输出和顶层状态变化，使恢复时可以不再次调用外部适配器。已开始或失败记录没有完成记录、完成记录缺少状态变化，或回执写入失败时，运行都以未完成状态停在 `outcomeUnknown` 并返回阶段和 operation id，不会把存储失败当成适配器失败而自动重试。并行阶段使用共享状态的隔离副本执行，只按清单顺序合并各自改动的顶层键，因此每条回执只包含本阶段变化。调用者在核对外部效果后，必须把未知操作的基础 id 传入 `retryUnknownOperations` 续跑，否则恢复会继续停在未知操作。`callLLM`、`search`、`PatentModelRequest` 以及可选的 executor 第五参数会在适配器支持时收到稳定的基础 operation id 作为幂等键；具体尝试仍以带后缀的 operation id 记账。库直接调用 `runWorkflow` 时，只有显式提供 `options.operationJournal` 才启用相同行为。

完成的 `oa_response` 运行把本轮权项写回 `oa_previous_claims`、把权项策略写回 `oa_previous_claim_strategy`，下一轮答复可按 digest 引用。收口写入优先取 `claims_draft`，答复链没有独立权项阶段时回退到 `claims`（本轮在案权项）；策略依次回退 `claim_strategy`、`claim_strategy_report`、已注入的 `previous_claim_strategy`。答复正文修改了权项的调用方应把修改后的权项作为 `claims` 传入，因为正文没有可直接复制的结构化权项输出。在审批门暂停的运行两者都不写。

`patent_workflow_run` 通过 `artifacts: [{ name, ref }]` 暴露读取路径。该入参要求 `caseId`，拒绝重复名字与两个名字映射到同一 state 键；只有实际从已保存的恢复点续跑时才与 `approveStageIds` 互斥，新 run 可以同时使用两者。被显式 `claims` 完全覆盖的制品不写 state 键，也不阻止续跑。在 `oa_response` manifest 中，`oa_previous_claims` 必须同时传显式 `claims`。注入制品的 run 还会在 run 记录旁写 `<runsDir>/receipts/<runId>.json`；回执记录已解析的 ref，未注入时不写。`claims_draft` 注入 `claims`；在 `oa_response` 之外的 manifest 中，`oa_previous_claims` 注入 `previous_claims`，调用方没有显式传 `claims` 时同时注入 `claims`。显式 `claims` 在 `claims` 键上优先，被完全跳过的 `claims_draft` 回执在 `artifactsOverridden`。`spec_draft` 注入 `previous_specification`，`claim_strategy`/`oa_previous_claim_strategy` 注入 `previous_claim_strategy`，`feature_table` 注入 `previous_feature_table`，`search_summary` 注入 `previous_search_summary`，`response_plan` 注入 `previous_response_plan`。结果回执 `artifactsResolved`；显式 claims 取胜时另有 `artifactsOverridden`。

<a id="case-docket-issues"></a>
## 案卷问题条目

`DocketIssue` 是案卷里一条问题的机读记录：`id`、`summary`、`kind`、`disposition`、`status`、`blocking`、`round_opened`，外加可选的 `anchor`（权项、段落或文件路径）。`kind` 是六个取值的封闭词表（机检形式、可修改克服的实质缺陷、证据缺口、范围与策略取舍、无修改依据的不可克服缺陷、噪声）。本包随 `assets/issue-dispositions.json` 发布 kind → 默认值表；`loadIssueDispositions()` 在载入时校验（每个 kind 恰好一行、取值在词表内、判据非空），不通过则抛 `IssueDispositionError`。`resolveDocketIssue(draft, round, dispositions)` 用该 kind 的行补全缺省的 `disposition`/`blocking`，状态置 `open` 并写入 `round_opened`；条目自带的取值优先于行默认值。

`blocking` 设为三档，是因为二档会让每次问人都停摆：`none` 不拦派工，`blocking` 拦住派工直到该条闭合，`terminal` 让本轮只能收在终态。随包默认值按「闭合它实际要付什么代价」定：可修改克服的实质缺陷是 `none`（下一轮派工正是它的闭合手段），证据缺口是 `blocking`，无修改依据的缺陷是 `terminal`。

`patent_plan_task` 是这些条目的生产入口：transition 可以带 `issues` 草案与开启它们的 `round`，工具按随包处置表逐条补全，把解析后的条目交给状态机守卫，并在结果里回显。跨调用携带既有条目时把 `status` 与 `round_opened` 一并传回，已闭合的条目不会在下次调用中重新打开。

不变量由两个纯谓词表达：`openBlockingIssues`（未闭合且不为 `none`）与 `openTerminalIssues`（未闭合且为 `terminal`）。plantask 状态机在迁移守卫上执行它们——存在未闭合阻塞条目时拒绝进入 `executing`，存在未闭合终态条目时拒绝进入 `replanning`——而 `finished` 没有出边，故已终态的计划不能再派工。状态机从 `PlanTaskTransitionContext.issues` 读该案卷的条目；省略表示该案卷未登记条目，守卫不据此拒绝。`roundCapReached(rounds, maxRounds)` 是第三个谓词，守着「配置」一节所述的轮次上限。

<a id="approval-wiring"></a>
## 审批接线

Sati 的 `approval_pending` 事件加 `approvalDecide` 命令映射为 `approval/request` 瀑布（`ctx.approval.request(req)`）。plantask 的 awaiting_approval 状态即一次未决审批请求；`allowed-once` 为 approve（续接），`rejected`/`cancelled`/`unavailable` 为 reject（replanning 并回退阶段）。审批是经 `ctx.get('approval')` 读取的可选接缝，故本包对 dsh-user-approval 无编译期依赖。

<a id="configuration"></a>
## 配置

| 字段 | 默认 | 含义 |
| --- | --- | --- |
| `maxRounds` | `3` | 一个案卷可用于重规划的规划轮次。达上限后，拒绝反馈不再能驱动 `replanning`：计划转至 `finished`，结果带 `roundCapExhausted: true`。`0` 表示一次重规划都不允许。 |
| `planCompilation` | `'off'` | `off` 执行基础 manifest；`shadow` 编译并记录计划但不生效；`enforce` 执行编译后的 manifest。 |
| `recoveryDir` | `<DSH_HOME>/patent-workflow` | 围绕恢复日志与索引更新使用的、按案卷隔离的跨进程写锁目录。 |

轮次按规范化工作区和案卷累计。计数写入版本化恢复事件，跨服务和进程重启保留；计划获批进入 `executing` 或在封顶时进入 `finished` 后清零。同一工作区中的新会话会看到同一个活动计划，不能覆盖或决定它。

| 方法 | 键 | 默认 | 含义 |
| --- | --- | --- | --- |
| `runPlantask` | `autoApprove` | `true` | 为 false 时让计划挂起，等待带外 `approve`/`reject`。 |
| `runPlantask` | `approvalReason` | （无） | 传给审批答案者的人类可读理由。 |
| `runPlantask` | `workspaceId` | 会话 cwd | 部署持有稳定工作区 id 时传入的规范化身份，可替代 cwd 推导。 |

<a id="plan-compilation"></a>
## 计划编译

`Config.planCompilation` 决定 manifest 运行是否在执行前编译确定性计划。无效与复审 manifest 把 `novelty` 与 `inventiveness` 标为 `analysis` 阶段、`citation-check` 标为 `dependent` 阶段；未标注的阶段一律必经、不可裁剪。`@deepseek-ai/dsh-patent-core` 的 `coverageForProgram` 把每个法定理由映射到专属分析阶段或 `draft`/确定性检查，因此没有专属阶段的理由不会触发全量回退。

运行从 `grounds` 原子读取的同一份正文（`grounds_text`，否则 `input`）推导信号，编译器与阶段判断不会分叉。空信号、全部否定或未登记理由回退为执行全部分析阶段；编译失败也回退到基础 manifest。`shadow` 只记录选择不生效；`enforce` 执行编译结果。选择在运行前以可忽略的 `patent/plan-compiled` 事件追加，运行结果携带 `planId`，`legal-gaps` 把被跳过的理由标为 `not-selected` 而不是 `not-assessed`。

<a id="model-experience"></a>
## Model Experience

None, as the pipeline executes work for the tool layer; tool schemas, results, and approval prompts are owned by dsh-patent-tools and the interaction seam. 编译了计划时，manifest 运行多渲染一行计划摘要；`enforce` 会从撰写阶段的上游上下文中移除被跳过的分析阶段。

#### KV Cache effect

Independent; the pipeline registers no prompt, tool schema, or result of its own. `enforce` 会改变撰写提示词的上游上下文，因而其前缀与全量 manifest 运行不同；计划摘要另占一行。

<a id="known-limitations-and-deferred-work"></a>
## 已知局限与延期工作

- **不同路径的存储要求不同** — workflow-run 与 flexible-plan 文件产物仍使用调用方提供的存储；plantask 恢复必须挂载 `ctx.storageDomain` 作为可重建索引，权威仍为会话日志；由服务执行的 workflow 阶段还使用 `patent_workflow_operations` 域保存持久操作回执。
- **运行记录只校验、不带版本号** — `JsonFileWorkflowRunStore` 对字段不符合 `WorkflowRunResult` 的记录（含阶段、中断、证据账本、回退留痕等嵌套字段）抛带文件路径的 `StoredRecordError`；`listRuns` 只列文件名、不解析内容。格式没有版本字段，不兼容的旧形状按非法记录拒绝，不做迁移。`JsonFileFlexiblePlanStore` 同样拒绝 `caseId` 与文件名不一致的计划。
- **无答案者时审批 fail-closed** — 无审批服务挂载（或未组合答案者）时，`runPlantask` 拒绝计划转至 replanning 而非自动放行。
- **库调用方须显式传入恢复点** — `runWorkflow` 仅在 `options.resumeFrom` 提供中断结果，且其 `recovery` 与 manifest、案件类型、阶段前缀和中断阶段相符时才续跑。只传 `approvalGrants` 仍从第一阶段开始；自动恢复与续跑 runId 由工具层负责。
- **旧 plantask 观察记录不参与恢复** — 只有 `patent/plantask-recovery` 是权威；只含旧 `patent/plantask` 事件的会话无法通过带外入口恢复挂起计划。
- **跨进程恢复限于本机文件系统** — 按案卷串行化使用 `withFileLock`，只在同一主机文件系统上证明写者所有权；不支持网络文件系统或跨主机共享 home。
- **外部操作日志需要显式日志端口或服务存储** — 库直接调用 `runWorkflow` 而不传 `options.operationJournal` 时仍采用显式 `resumeFrom` 行为。不支持 `idempotencyKey` 的适配器无法自动去重重试；操作停在 `outcomeUnknown` 时，仍须调用者核对外部状态并显式传入 `retryUnknownOperations` 后再续跑。
- **混合版本工作区须先停旧写者** — 旧读者会拒绝含必需恢复事件的会话，但仍在运行的旧进程不会检查新的工作区索引；升级部署在共享工作区启用恢复前须停止旧写者。

### 开发备注

无。
