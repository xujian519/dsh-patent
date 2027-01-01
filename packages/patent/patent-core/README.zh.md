---
description: "纯 TypeScript 库（无 `ctx` 依赖、不导入 `node:fs`），承载专利域引擎：`StageProvider`/`StageHandler` atoms 及其 34 个 handler、`PatentModelPort` 适配器、双轨 checker、TRIZ 分析、证据账本与判定引擎、claim-chart 引擎、权利要求撰写自检与形式自检、摘录锚点校验、新颖性与程序文书解析、答复计划、侵权确定性内核、图引擎与可专利性子图、文本工具、IPC 分类器、专利交付工具的受控草案模型及校验器。主机与持久化助手位于 `@deepseek-ai/dsh-patent-core-host`。"
kind: "package-reference"
---

# @deepseek-ai/dsh-patent-core

[English](README.md) | 中文

## 概述

纯 TypeScript 库（无 `ctx` 依赖、不导入 `node:fs`），承载专利域引擎：`StageProvider`/`StageHandler` atoms 及其 34 个 handler、`PatentModelPort` 适配器、双轨 checker、TRIZ 分析、证据账本与判定引擎、claim-chart 引擎、权利要求撰写自检与形式自检、摘录锚点校验、新颖性与程序文书解析、答复计划、侵权确定性内核、图引擎与可专利性子图、文本工具、IPC 分类器、专利交付工具的受控草案模型及校验器。主机与持久化助手位于 `@deepseek-ai/dsh-patent-core-host`。

<a id="package-surface"></a>
## 包入口与导出

本包导出根入口 `@deepseek-ai/dsh-patent-core`（`lib/index.js`，声明文件 `lib/types/index.d.ts`）以及供工作台边界使用的纯类型子路径 `./workbench-types`；`./src/*` 深层导入不再导出，会以 `ERR_PACKAGE_PATH_NOT_EXPORTED` 失败。根 barrel 只再导出另一个包有导入的名字，或在 83 个导出预算内标了 `@public <reason>; expires YYYY-MM-DD` 的说明符。标记只覆盖补全已导入 API 的类型与运行时值——参数、字段、返回值、选项、错误与类型守卫——或已发布升级指南点名的 API；只有本包调用的助手留在定义它的模块。`verify-patent-core-exports` 拒绝其余根 barrel 名字、缺理由或日期无效/已过期的标记、已有包外导入的多余标记，以及超过预算的标记数。下文记述各模块的行为，包括留在包内的助手；内建 atom 的行为经由 `registerBuiltinAtoms()`、图构造函数或对应模块的聚合引擎获得。`tests/package-surface.spec.ts` 校验每个导出目标都包含在 `files` 中。根 barrel 还导出 `KeyedSerialQueue`，供专利服务共享按 key 的进程内串行化；跨进程互斥仍由案件内核锁负责。

## 目录

- [包入口与导出](#package-surface)
- [Atoms 引擎](#atoms-engines)
- [PFIE 旁路分析](#pfie-sidecars)
- [ModelPort](#modelport)
- [Checker（双轨确定性规则引擎）](#checker-dual-track-deterministic-rule-engine)
- [Problem（原子化技术问题四检验）](#problem-atomic-technical-problem-checks)
- [TRIZ 矛盾分析（发明人侧）](#triz-contradiction-analysis-inventor-side)
- [Evidence（证据闭环账本 + 判定引擎）](#evidence-closed-loop-ledger--judgment-engine)
- [Reasoning（事实黑板 + 三段论）](#reasoning-fact-blackboard--syllogism)
- [Claim-chart 运行时](#claim-chart-runtime)
- [权项覆盖自检](#claim-coverage-checks)
- [权利要求形式自检](#claim-formal-lint)
- [摘录锚点校验](#quote-anchoring)
- [数值范围新颖性核验](#numeric-range-novelty-check)
- [程序文书解析](#notice-parsing)
- [答复准备](#response-preparation)
- [侵权确定性内核](#infringement-kernel)
- [Graph 引擎](#graph-engine)
- [规则协议 + IPC](#rule-protocol--ipc)
- [受控草案模型](#draft-model-controlled-drafts)
- [计划编译](#workflow-plan-compilation)
- [申请项目与交接契约](#application-handoff-contracts)
- [附图证据链](#figure-evidence-chain)
- [标记词法扫描](#markup-scanning)
- [Model Experience](#model-experience)
- [已知局限与延期工作](#known-limitations-and-deferred-work)

<a id="atoms-engines"></a>
## Atoms 引擎

atoms 层定义工作流阶段词汇：`Atom`/`AtomRegistry`（声明式契约）与 `StageHandler`/`StageHandlerRegistry`（运行时）。`registerBuiltinAtoms()` 是 effect 约定的明确例外：它不返回撤销函数，因为 `patent-tools` 与 `PatentWorkflow` 构造函数都会调用它共享同一份注册，单方卸载不得删除另一方仍在使用的原子；重复调用只覆盖同名条目，不新增条目。它注册 35 个 handler：模型/检索阶段 `search`、`keywords`、`extract`、`merge`、`compare`、`novelty`、`reasoning`、`groundedness`、`draft-claims`、`approval-gate` 与 `claim-chart`，对立审查阶段 `adversary-model` 与 `adversary-review`（`adversary-model` 读取通知书、权利要求与答复计划，并按 `original_description` → `description`/`specification` → `input` 的顺序取第一份非空材料；提示词保留该来源的标签——原申请说明书、说明书文本（版本未核验）或任务材料——把正文作为数据隔离，按 `prompt_char_limit` 在段落边界截断，并把该来源确定性写进报告，使「任务材料」的评估不会被读成对原申请文件的结论；模型缺失或输出解析失败时仍降级为 `unverified`，不断言说明书已支持修改），以及确定性法律检查 `oa-parse`（通知书解析）、`grounds`（程序理由识别）、`response-plan`（答复计划骨架）、`coverage`（全面覆盖与等同核验）、`pfe-consistency`、`citation-check`、`time-baseline`、`dispute-framing`（争议粗定位）、`dispute-framing-refine`（时间依据修正）、`prior-art-filter`、`conflicting-application`、`numeric-range`、`problem-check`、`amendment-basis`、`claim-lint` 与 `evidence-check`，还有 `enablement-report`：从独立权利要求派生特征，由模型逐特征给出实施例摘录，再逐条复核原文后写入 A26.3 判定；它与 `claim-breadth` 在权项编号结构非法（重复、跳号或首号非 1）时都于调用模型前降级。`claim-breadth` 列出权利要求中的每条上位概括，由模型给出支撑实施例摘录并判断并列下位是否达到同一效果，复核原文后写入 A26.4 判定；该项在校准达标前保持 warn 级。`draft-review` 是撰写链的审查员回合：只读说明书、权利要求、PFIE 特征与检索文献，按 A26.3、A26.4（支持与清楚性）、A31.1 单一性、A33 修改依据输出结构化争议点，逐条复核锚点是否命中说明书或权利要求，在报告旁写入 `draft_review_passed`，并按类别发出回退信号，由 manifest 路由到 `draft_specification`、`draft_claims` 或 `claim_strategy`。`revision-ledger` 对账随后的各轮审查：draft-review 把每轮可执行争议点按由审查口径与权项或特征定位派生的稳定 finding id 追加到一个不写进任何 `outputSchema` 的状态键，回退清理因此抹不掉它；该原子逐条报告已销账、仍存在或修订过程新增，其汇总区分「审查未标记问题」与「曾标记问题已全部销账」。后续轮次还可以对已消失的历史 finding 输出顶层 `dispositions`：只接受清单中列出的 finding id（最多 12 条），`resolved` 与 `dismissed` 连同轮次记入账本；非法、未知、重复或冲突的条目只产生 warning，不使整轮失败；汇总把销账拆成已修复、模型驳回与未分类，不改变 `persisting` 或回退信号；只有模型确认修复才清修订门，模型驳回与未分类销账保持该门未清，留待人工复核。`draft-quality-ledger` 把 `spec-check`、`enablement-report`、`claim-breadth`、修订账本与 `legal-gaps` 的判定折叠成一张矩阵，并只对已判定行给出 0–100 标量；没有运行的门保持未评估而不计入分数，`slop_score` 只作信息行，因为它的通过线归 `slop-gate` 所有。同一原子在摘要第二行与报告中给出四级门级处置结论（`checks-clear`、`revision-required`、`blocking-follow-up`、`undetermined`）；阻断/修订级与 `legal-gaps` 的严重级对齐，`checks-clear` 不代表可提交的法律结论。`claim-strategy` 把 PFIE 四元组、新颖性结论、已过滤文献与交底书原文固化成一张带原文锚点的特征表：必要/可选特征各带一段必须出现在交底书中的逐字摘录，从权树记录模型的分层决策，且从权编号必须从 2 起连续，`prior_art_ref` 只接受新颖性结论或已过滤文献中已经出现的文献编号（未点名时为 `null`）；`无单篇覆盖` 这类已知的无引用短语归一化为 `null` 并记入 `prior_art_normalized`，其他未知编号仍然失败。本阶段还按必要特征写出 `resolved_tech_domain`，说明书与 A26.3/A26.4 提示词读同一领域，不再拿整段交底文本重判。交底书支持产品、方法、系统、用途等多个保护客体时，按客体输出 `subject_groups`，每组给出该客体的主题名称、必要/可选特征与组内从权树；顶层字段镜像第一组。锚点未命中或编号编造使阶段失败，不降级成空表。`merge` 把配对条目声明的 `parent` 编号换算成四元组上的 `parentId`，没有该字段的四元组即顶层构思；配对路径的 `merge_result` 还会给出顶层组数与最长链层数。`pfe-consistency` 允许子组特征承接上位组的问题或发明认知，并在被引为上位的组没有发明认知时报 `pfe-parent-without-insight`。`claim-strategy` 从 `pfe-consistency` 的 `pfe_consistency_report` 读取 `roots` 与 `maxDepth`，不再自己走一遍父子链，并在报告末尾追加层级行；顶层多于一组时再追加单一性提示。`draft-claims` 随后通过导出的 `draftClaims` 引擎按保护客体分组确定性渲染独立权利要求与从权树（编号跨组连续），从权专员只能重排或补充每条都带有可选特征表 `feature_id` 的从权（缺省或表外编号则保留确定性从权），改写被采纳时在原 `dependent_tree` 旁写入 `strategy.effective_tree`；任一 `claim_lint` error 否决本轮草稿，`claims_draft` 不会停在半成品。`@deepseek-ai/dsh-patent-tools` 通过插件 effect 另注册 11 个包内原子：`slop-gate`、`tighten`、`draft-specification`、`figure-analysis`、`figure-consistency`、`spec-check`、`response-check`、`response-ledger`、`eligibility`、`legal-gaps` 与 `admissibility`。宿主注入一个 `StageProvider`（`callLLM` 字符串接缝或流式 `llm` 端口、`search`、可选的 `writingSkillsForStage`，以及 `claim-chart` 原子使用的 `claimCharts`/`chartSources` 端口），handler 消费它并在缺失时降级而非抛错。该回调按工作流阶段 id 返回文本时，`claim-strategy`、`draft-claims`、`enablement-report` 与 `claim-breadth` 会把它追加进模型提示词，链式执行器的收口阶段提示词同样追加；回调缺失或阶段未声明时提示词保持不变。调用方传入的 `signal` 会透传到 LLM 接缝与检索阶段：一旦中止，阶段以 `StageCancelledError` 拒绝（`stageId` 标识阶段），不再降级或重试；图引擎直接向上抛出该拒绝，而不是标记节点降级。`search` 原子还对去重后的命中报告四个确定性覆盖维度——关键词族、来源多样性、时间跨度与申请人——由纯函数 `assessCoverage(hits, query)` 判定；当 `search_max_rounds` 与 `coverage_threshold` 状态键启用时，原子换查询并跑到该硬上限，命中普遍缺少某字段的维度记未评估，不拉低得分。`groundedness` 要求特征为非空字符串，比对时归一抽取阶段附加的元数据后缀，严格校验模型分数为覆盖每个特征恰好一次的 0–1 有限数字；畸形响应改为可重试降级，不再报告全部特征依据充分；原文与特征列表均放入隔离数据块并共享 `prompt_char_limit` 预算，截断时写入 `groundedness_truncated: true`。

Stage params 可调整这些 handler。缺省键保留各原子默认值；畸形值会在调用模型前降级。

| 键 | 类型 | 默认值 | 适用范围 |
| --- | --- | --- | --- |
| `temperature` | 数字，0–2 | 按原子（`0`、`0.1` 或 `0.2`） | 调用模型的原子 |
| `prompt_char_limit` | 正整数 | 按原子 | prompt 中引用的来源摘录；短小生成行不受限 |
| `max_retries` | 整数，0–10 | `2` | `claim-chart` 的校验重做 |
| `groundedness_threshold` | 数字，0–1 | `0.6` | `groundedness` 低分过滤与提示词分数分界 |
| `chart_source_roots` | 非空字符串组成的数组 | 工作目录 | `claim-chart` 源文件读取；显式列表替换默认值，`[]` 拒绝所有读取 |
| `chart_source_max_bytes` | 整数，1–16 MiB | 1 MiB | `claim-chart` 单个源文件或内联目标正文大小上限 |
| `evidence_char_limit` | 整数，1–240000 | `24000` | `claim-chart` 进入提示词的目标正文，按目标共享预算 |

`claim-chart` 读取每个目标点名的正文——`source_path` 文件（两者都给时优先）或内联 `text`——并把正文作为一个隔离的数据块放到提示词的【目标正文】段。多个目标均分 `evidence_char_limit` 预算，超出份额的正文按码点截断并在数据内标注 `"truncated": true` 与 `totalChars`，引用必须落在给出的片段内。quote 与 pin-cite 按同一片段核对；内联 `text` 与源文件同受 `chart_source_max_bytes` 上限约束，并会写入图表文档，随流水线状态与落盘 JSON 持久化。模型给出的路径不会原样交给文件系统：路径按工作目录解析后以真实路径与允许根比对——落在所有根之外、不是普通文件、扩展名不在文本白名单内，或超过 `chart_source_max_bytes` 的源，会在引用它的每一行上报错。符号链接按目标判定——指向根外即拒绝，指向根内仍可读取——无扩展名的路径按文本接受。覆盖判定 fail-closed：`literal`、`anticipation` 或 `literal-construction-dependent` 行必须给出逐字出现在目标正文中的非空 quote，没有正文的目标只能落 `not-found` 或 `needs-evidence`；工作流派生的目标（通知书引用文献或过滤后的检索命中）不带正文，调用方不显式传带正文的 `chart_targets` 时只能落这两种映射。允许根不可解析或参数畸形时，整个阶段在调用模型前降级。源文读取经宿主注入的 `StageProvider.chartSources` 端口、落盘经 `StageProvider.claimCharts` 端口，由 `@deepseek-ai/dsh-patent-core-host` 绑定；宿主缺端口时阶段降级，核心库本身不访问文件系统。

<a id="pfie-sidecars"></a>
## PFIE 旁路分析

`pfe_triples` 仍是 PFIE 事实层。旁路分析按 `pfeDigest` 与 `sourceDigest` 绑定当前 PFIE 和原文，输入改变后结果必须视为过期；它们不修改事实层，也不触发默认工作流回退。`buildPfeRelationReview` 审查 Insight 到方案、方案到问题和方案到效果三类关系，只接受 `supported`、`gap`、`uncertain`，并用 `locateQuote` 校验原文摘录；未返回的关系补为 `uncertain`，无效支持或没有有效支持的肯定判断也降为 `uncertain`。`buildPfeCoreViews` 为每个顶层根生成一份派生摘要，范围由程序的子树遍历计算，不制造全局根；四个核心字段分别标记为 `supported` 或 `uncertain`，肯定字段必须给出该子树内的来源节点和可定位的字段原文依据，依据不足的建议只能留在待确认字段，不能成为事实。`requestPfieCandidates` 与 `buildPfieCandidates` 只产生 `pending-inventor-confirmation` 候选，候选 id 由程序分配，未知节点或伪造引用使结果失败；候选不进入 `pfe_triples`、权项策略或说明书。可选的 `targeted_features` / `targeted_effects` 抽取模式把事实绑定到从 `problem_insight` 解析的目标节点 id；抽取提示词包含每个目标的问题、认知和层级，`merge` 同时要求两类目标事实，并拒绝悬空目标或混用位置配对。没有目标 id 的历史输入继续按数组下标融合。特征与效果列表在 PFIE 与候选入口统一 trim 并拒绝仅含空白的条目，结构一致性检查与渲染将不含任何非空项的列表视为未提供。

试点评测由 `pnpm run evaluate:pfie-pilot -- --input <pilot.json>` 执行。每个案件携带 `caseId`、`source_text`、`pfe_triples`、只读 `review` 和人工 `labels`；解析时会重算两个摘要，并拒绝过期审查、与 PFIE 不一致的覆盖计数或节点集合、`supported`/`gap` 缺少可定位原文摘录的判断，以及当前 PFIE 之外节点的人工标签。顶层门槛控制覆盖率、`supported` 精确率、缺口召回率、无效引用和危险误判；脚本汇总多个案件并按这些显式门槛返回退出码，真实案件材料不需要进入仓库。`pnpm run prepare:pfie-pilot -- --input <cases.json> [--output <sheet.md>]` 只读取 `{ cases: [{ caseId, source_text, pfe_triples }] }`，生成不含模型判断的盲评表。

<a id="modelport"></a>
## ModelPort

`PatentModelPort.stream(request, signal?)` 是 canonical 流式 LLM 词汇。`createLlmModelPort(stream, { provider, model })` 将 harness 的 `LlmRuntime.stream(options: GenerateOptions)` 适配为它，`collectPortText` 再把端口桥接回依赖 LLM 的 atoms 所用的字符串。provider 选择保留在 harness `ctx.llm` 适配器与 `agent/request` 瀑布（Sati router 不移植）。端口另带 `route`（哪条 provider/model 作答）与 `bindSession(sessionId)`——后者重新绑定端口，使每次请求都带上会话身份；工具在函数体内调用模型时先绑定会话，调用才有归属、才可被记录。解析部署默认路由的端口另带 `withRoute(route)`，在保留同一端口调用控制的前提下派生另一条 provider/model 路由；`loggedPatentModel` 用它在调用方 Agent 下一步所用的模型上运行工具调用。

<a id="checker-dual-track-deterministic-rule-engine"></a>
## Checker（双轨确定性规则引擎）

`RuleEngine` 对分析文本逐条评估域过滤的 `CheckRule`——新颖性单独对比、创造性三步法、侵权全面覆盖、充分公开、说明书 checklist 与 24 条推理模式规则——含同义词扩展与否定检测；`aggregate` 将失败映射为 `pass`/`needs_revision`/`blocked`。规则语料随 `@deepseek-ai/dsh-patent-rule` 发布（由 `createCheckerRuleEvaluator()` 暴露）；本包只保留引擎、规则类型与 `RuleEvaluator` 端口，供三性子图的 `rule_gate` 消费。启用规则门的图必须注入评估器，缺少时在构图期报错，而不是静默省略规则门。每个子图声明规则门评估的最终报告键（`novelty_report`、`inventiveness_conclusion`、`enablement_conclusion`）；规则门不再扫描整个 state，原始输入的措辞不会触发规则失败。规则门 fail-closed：空领域、未知领域、评估器异常、域内零规则，以及任一声明来源缺失、为空、非字符串或带降级标记，均判 `blocked`，不会静默放行。结构化 `rule_gate` 状态记录 `status`（`pass`/`fail`/`blocked`）、评估器 `verdict`、失败规则、`evaluatedKeys` 与 `degradedSources`。

<a id="problem-atomic-technical-problem-checks"></a>
## Problem（原子化技术问题四检验）

`checkAtomic` 对实际解决的技术问题执行四项确定性检验（不绑方案、单一因果、可测效果、手段可反推），`technicalProblemCheck` 将其接入 checker 的 `customCheck` 规则。

<a id="triz-contradiction-analysis-inventor-side"></a>
## TRIZ 矛盾分析（发明人侧）

`extractTrizContradictions(port, text, { focus })` 是阶段一，用一次模型调用识别技术矛盾（改善某工程参数的同时牺牲另一工程参数）、物理矛盾（同一参数被要求两个相反方向）与交底书点名却未量化的工程参数（缺现状值／目标值／单位／测量口径）。`buildTrizAnalysis(extraction, sourceText)` 确定性组装结果：只接受 1-39 的整数参数编号，逐对落格到 `@deepseek-ai/dsh-methodology` 随包的 39x39 矛盾矩阵（对角格携带分离原理，空格是转录缺口），参数、原理与分离原理名称一律取随包资产而非模型输出，并**丢弃证据无法在交底书原文中逐字定位的矛盾**、计入丢弃数。物理矛盾携带两个相反要求与 5 条随包分离原理。

`extractTrizDirections(port, analysis, sourceText, { focus })` 只在组装后仍有矛盾时发起第二次模型调用。它接收已核验矛盾及其推荐原理或分离原理，为每条矛盾返回 1-3 条方向；`applyTrizDirections(analysis, extraction)` 确定性附加。技术方向按文本附加；物理方向的分离 id 只有指向该矛盾的 5 条之一时才接受。未知矛盾 id、畸形条目与重复文本被丢弃并计数。第二次调用失败时矛盾与缺口保持不变、方向为空，工具报告失败而不是让整个分析失败。

`buildTrizCandidateUnits(contradictions, physicalContradictions)` 把每条有可用支撑的非空白方案方向折成一个 `TrizCandidateUnit`，编号 `K1..Kn` 跨矛盾连续，`status` 恒为 `pending-inventor-confirmation`。原理支撑的技术矛盾至少需要一条矩阵原理；物理矛盾需要该方向选定合法分离原理。它的 `problem` 与 `contradictionEvidence` 是已核验的矛盾表述与原文片段；`insight`、`feature`、`effect` 由原理或分离原理与参数名称推导而来，**没有交底书锚点**。候选以 `principles` 与 `separations` 两个并列字段保存支撑，恰好一个非空。没有可用支撑的方向只留下 `skipped` 记录：矩阵空格，或未选定合法分离原理的物理方向。候选是发明人确认材料：不会写进 `pfe_triples`，发明人确认后的方向经由消费方已有的已确认特征输入进入撰写。

产物属发明人侧：候选方案方向、由其折出的候选单元，以及交底书补强缺口清单。矛盾对不是三步法第二步的技术问题表述——后者必须相对区别特征确定且不含解决手段（`checkAtomic`），把矛盾填进该字段会直接违反该检验。

<a id="evidence-closed-loop-ledger--judgment-engine"></a>
## Evidence（证据闭环账本 + 判定引擎）

证据层记录工具收据（`Ledger`/`receiptFromToolExecution`），提升为可定位的 `EvidenceSpan`，绑定结论、检测冲突，并运行三性 + 类型特定判定（`EvidenceEngine`）与举证责任/证明标准评估。三性评分衡量的是证据记录的完备度，不是其中断言的真实性：自报的内容哈希只在调用方声明已独立核验时计入真实性，声明的证据类型也不代替公证文书记载或来源域名。四要件中，片段否认的线索不按肯定认定：「未约定保密义务」是在排除保密义务而不是认定存在保密义务，公众可获取性须另由片段写明对公众开放才算认定。使用公开的地域与方式识别读取完整英文国名与邻近公开行为的地名、城市，不把英文代词 `us` 当作美国，识别常见英文词形变化，把仅对员工/会员/受邀人员开放排除在公众可获取之外，并识别保密名词搭配及其在后续公开开放前已终止的时点。现有技术截止日取申请日与优先权日中的较早者（专利法第22条第5款），两个日期都必须精确到完整日历日：月级或不可解析的截止日值不能建立截止日，`evaluate_evidence` 对显式非法的 `filingDate`/`priorityDate` 以 `invalid_tool_input` 拒绝。使用公开的时间要件在日期不早于该截止日时判为不满足，月级公开使用日期统一按月末比较，片段日期提取优先选择与公开使用行为绑定的日期而不是报告或申请日期，并识别声明过的英文月份名。页面日期不可解析时回退 Wayback 存档日期，证明标准按证据方向而非评分归类，四要件未全部满足的公开使用证据不计入支持证明力并说明缺口，无法识别的标准按失败关闭处理（`status: 'unknown-standard'`、`met: false`），不凭置信度放行。来源主机无法解析、或域名不在任何平台分类表中时，公开意图为 `unknown` 并生成复核项；localhost、私有 IPv4 网段与内网后缀为 `restricted`。`contentHash` 输出 `sha256:<64 位十六进制>`，账本摘要采用同一形式；`evidence-check` 对 `sha256:` 哈希与摘录做重算校验，旧版 FNV 哈希只在重算一致时按 `legacy-hash` 待核项接受，任意短十六进制不再自动当作内建哈希。规则 `check.conditions` 若写成非数组、null、非字符串或空项，会记录警告并跳过该规则，不再降级成无条件规则；缺省与显式空数组保留既有语义。gap 检测同时报告证据薄弱的行与根本没有映射行的「要素 × 目标」组合。`buildWorkflowEvidenceLedger` 把一次已完成运行消费的材料、权利要求书、现有技术（`D<n>`）、证据与抵触申请转成带 `citationId` 的收据，供结论引用回溯；`citation-check` 以同一套标号校验结论中的 `D<n>`，使引用可直接定位到运行持久化的收据。案件类型经 NFKC、trim、大小写折叠与中文别名归一为 `invalidation` / `infringement` / `new_product_method` 闭集；未知值返回 `unknown` 举证责任与标准、不满足 `case_type_identified`，`evaluate_evidence` 以 `invalid_tool_input` 拒绝。

<a id="reasoning-fact-blackboard--syllogism"></a>
## Reasoning（事实黑板 + 三段论）

`FactBlackboard` 在推理步骤间共享事实、规则约束与法条判定（软丢弃回溯、锁定保护），`SyllogismBuilder`/`ruleAssertion` 强制每条结论引用黑板事实与法条。

<a id="claim-chart-runtime"></a>
## Claim-chart 运行时

`validateClaimTextStructure(claimText)` 校验权利要求原文的编号结构（权项号唯一、从 1 起、连续无跳号；直接扫原文，避免 `Map` 覆盖丢失重复号；无行首编号的单条权要返回空错误列表）。`validateElements` 会先调用它，再校验要素与原文一致性，并拒绝原文含编号但没有任何要素的权项、点名缺失权项。逐权项单篇覆盖与无效结论包含 `claims` 中声明的全部权项；图表未拆出要素的权项以 `unassessed: true` 输出并显式渲染，不再静默消失。`validateElements`/`validateRowMapping`/`detectGaps`/`validatePinCite` 校验要素网格，`renderChartMarkdown` 在本包渲染，`saveClaimChart`/`loadClaimChart` 在 `@deepseek-ai/dsh-patent-core-host` 持久化。`deriveClaimRefs` 从权利要求原文推出独立／从属类型与所引权项号：带前缀的引用语（`根据权利要求1`）在权项正文任意位置生效，不带前缀的 `权利要求1所述` 只在引言部分（特征部分之前或第一句以内）生效，概括引用（`前述权利要求中任一项`）展开为全部在前权项。句式、全角数字与区间展开由与 `claim-lint` 共用的唯一解析提供：识别 `根据`／`依据`／`如`／`按照`／`依`／`同` 前缀与 `１` 形式的数字；权项号必须是安全正整数；倒序或跨度超限的区间只在有界范围内展开并记入 `referenceDefects`（`descending-range` 或 `oversized-range`），编号无法安全表示的表达式以 `unsafe-range` 记入 `referenceDefects` 而不展开；两者都不会静默把权项当成独立权利要求，也不会在不可表示的端点处卡死。

<a id="claim-coverage-checks"></a>
## 权项覆盖自检

`checkClaimUnity` 判定一组权利要求的单一性（A31.1）：清洗独立权利要求中的结构样板词后逐对比较字符重叠、Jaccard 与 bigram 余弦，取最弱对。`score` 即最弱对相似度的百分数，`grade` 与判定阈值同线（不低于 0.8 为 `good`，不低于 0.6 为 `fair`，低于 0.6 为 `poor`），任一对低于 0.6 相似度阈值时 `hasUnity` 为 false。阈值与权重是自上游 `unity.yaml` 规范继承的启发式口径、不是法条数值；结论服务于撰写自检，法律判断仍由代理师作出。

`checkEmbodimentCoverage` 生成权项—实施例覆盖矩阵：每条条目给出权利要求标识、其技术特征与支持它的实施例引用，本模块按整串出现判定 full/partial/none。调用方给出的覆盖度判读不是输入——结论只来自这两列事实；一条特征都不给的条目按非法驳回（`features 为空`），不报 full 也不报 none，因为两种读法都是空真的。断档仅在全部条目编号合法时推断，因为非法条目本应占据的编号未知。特征数按去重后计算，重复特征不再虚增已覆盖数（上游实现按原始列表计数）。

<a id="claim-formal-lint"></a>
## 权利要求形式自检

`lintClaimText` 校验一组权利要求应当满足的形式要件（《专利法实施细则》第二十二条、第二十三条、第二十四条、第二十五条；审查指南第二部分第二章 3.2.1、3.2.2、3.3.1、3.3.2 节），每条发现都带它据以判定的法条与指南条款。`parseClaimDocument` 以行首编号（`1.`、`2、`、`3．`）切分权项，标题语法来自共享的 `matchClaimHeading`/`parseClaimHeadingNumber` 辅助函数：全角标题数字与半角等价，小数子项（`2.1`）与列举标记（`1）`）不开新权项，超过 10000 的标题编号不建立权项身份；概括引用接受 `任一项`、`任意一项`、`任何一项` 与 `之一`。，其余任何非空行——标题、表格行、分隔线、权项之后的段落——都报为权利要求书之外的内容；只有位于权项开头的引用语才使其成为从属权利要求，因此独立权利要求内部的交叉引用仍是交叉引用；引用语的句式与编号写法由与对比表引擎共用的唯一解析识别，`如`／`按照`／`依` 前缀与全角数字同样生效，倒序或跨度超限的区间另报 `reference-direction`。结构性规则是精确判定：编号连续、引用方向（从属权项只能引用在前的权项）、多项从属形式（只能以择一方式引用，且不得作为另一项多项从属权项的引用基础）、特征部分的存在、独立权利要求的两段式、每项结尾恰有一个句号，以及主题名称与被引用权项一致。`findAntecedentGaps` 报告「所述X」中 X 未在本项或所引用权项中出现的情形，并沿引用链传递遍历；术语边界按虚词启发式截断且封顶 8 字，组成部分均已出现的复合词（如「所述转子铁芯外圆」而「转子铁芯」已出现）降为 warning。用语规则——功能性或效果限定、方法特征、非技术内容、商业性用语、引用说明书或附图——是词表匹配，只用于提示复核，且只在特征部分生效，所以「一种用于…的装置」这类前序不会被读成功能性限定。方法权要以「包括步骤」列举操作而未声明顺序是否构成限定的，报 warning；该规则同时读主题名称与特征部分，因此仅在正文提到步骤的产品权要、或已写明「依次」「顺序不限」的方法权要都不报。裸附图标记（「壳体1」）由 `mark-parentheses` 规则报 warning，扫描覆盖整项权利要求（含前序）；括号形式（「壳体（1）」）与「图1」这类图号不报。本检查只陈述形式缺陷；说明书支持与可专利性不在其范围。`extractClaimsSection(text)` 从「修改后权利要求」/「权利要求全文」标题截取到下一节，没有该标题时返回 `undefined`；答复 benchmark runner 复用该函数，使模型写出的修改后权项段由同一套权项语法解析。

<a id="quote-anchoring"></a>
## 摘录锚点校验

`locateQuote(quote, sourceText)` 判断模型给出的说明书摘录是否真的出现在说明书原文中，并回填原文坐标下的命中区间。逐字命中记为 `exact`；否则双方各自归一化：全角与常用 CJK 标点折为 ASCII，不含换行的连续空白折为一个空格，含换行的空白串折为一个段边界。标点折叠是逐字符处理，不改写数字与字母，所以全角 `２０` 不会匹配 ASCII `20`；`…` 折为三个句点，下标映射保证每个命中仍指回原文字符。归一化后先按段边界结构匹配（摘录不含换行时等价于逐段匹配），失败再把段边界折为固定空格重试，因此摘录可以跨段，也可以在原文换行处写空格。每个阶段取最早命中，且 exact 阶段先于归一化阶段。`range` 是 `sourceText` 上的左闭右开区间，不指向归一化文本，`sourceText.slice(range.start, range.end)` 取回的是包含被折叠换行的原文片段。`matched: false` 且 `reason: 'empty'` 表示摘录为空或纯空白，调用方必须按未通过处理；`reason: 'not-found'` 表示归一化后仍不出现。本函数只证明原文有这句话，不证明这句话支持它所引用的权项特征。

<a id="numeric-range-novelty-check"></a>
## 数值范围新颖性核验

`analyzeNumericRanges` 从权利要求与对比文件文本提取数值，按区间相交做确定性判定（数值范围重叠或存在共同端点即破坏新颖性；数值点严格落在对比文件范围内且无共同端点则不破坏），给出 `overlapped`/`inside_without_endpoint`/`no_overlap`/`inconclusive`。数值可带正负号（含 ASCII `-` 与 `+`、Unicode 减号与全角减号），单边表述支持方向词（`不低于`）与后缀（`70℃以上`）两种写法；符号只在前一位不是数字时成立，因此 `20-90` 里的连字符仍是连接符。区间在连接符两侧分别读取完整单位 token（`20℃至90℃`、`5mg-10mg`），复合写法同样整体成立（`mol/L`、`mPa·s`、`g/cm^3` 保留自己的单位身份，不被截成 `mol`、`m` 或 `g`）；两侧写出不同单位时，先把连接符前数值换算到末尾单位再排序（`5mm至2cm` 得到 `0.5-2cm`，`5cm至20mm` 得到 `20-50mm`），量纲不同或表外写法的混合写法降级为非强发现，不直接比较裸数值。带符号数值、连接符与单位词表与 `validate_specification` 共用（`src/novelty/numeric-vocabulary.ts`），两条路径因此不会对同一文本读出不同结果；该校验额外要求尾随单位，在端点与中点示例换算到区间单位后比对（`5mm至2cm` 接受 `5mm`、`12.5mm` 与 `2cm` 示例），读取带符号的上下限与单值，并用 `至` 渲染带符号区间，使负端点不会被读成连接符。单位归一使用显式大小写敏感别名表：`mL`/`ml`、`MPa`/`mpa`、`kPa`/`kpa`、`Pa`/`pa`、`°C`/`℃` 等已列写法归一，未登记的多字母写法保留原始大小写，因此 `mM` 与 `mm`、`mPa` 与 `MPa` 保持不同身份，只有相同写法才可比。同量纲单位先换算到基单位再比较（`5-10mg` 等于 `0.005-0.01g`，`1-2h` 等于 `60-90min`）；温度只按摄氏刻度比较，不做温标偏置换算：`摄氏度` 与 `℃`、`°C`、`度` 归一到同一个键，`°F`、`℉` 与 `华氏度` 保持不可比。表外单位仅在两侧写法完全相同时可比，否则记为一对不可比，只要存在不可比对结论就降为 `inconclusive`（已有破坏性重叠时除外）。只有后接已识别单位的发现算强发现并参与判定；汉字单位表是封闭的，并按最长优先读取最多三个汉字，`摄氏度` 因此优先于 `度`，而贪心匹配不会把"任一""公开"当成单位、把权项编号抬成参数。`numericValuesApproximatelyEqual` 对换算后的端点按相对误差 1e-9 判等并拒绝非有限值，换算溢出为无穷大不算共同端点；规格校验复用同一函数比较端点。`crossCheckNumericVerdict` 与 LLM 轨的结论对照并标记一致性；任一具体分歧都记为 `disagree` 并在摘要中要求复核（上游只标记其中一个方向）。新颖性子图的 `numeric_range` 节点把该轨与 LLM 轨并行运行，并把 `numeric_range_verdict`、`numeric_range_agreement`、`numeric_range_deterministic` 写入 state，使 LLM 不可用时确定性结论仍然保留。

<a id="notice-parsing"></a>
## 程序文书解析

`parseOfficeAction` 只用关键词表与正则把审查意见通知书正文转成结构化事实：所援引的驳回类型（去重，按首次出现位置排序）、引用文献（相关性类别取文献号之后紧邻位置的标注，权项取同句共现，并列枚举（`权利要求1、2和3`）逐项计入）、正文提到的权项编号（`权利要求1至3`、`第1-5项` 两类区间展开为逐个编号，故 `第2-3页` 一类页段区间不入表）与至多五条审查员论点句。驳回类型的命中位于同一分句的元否定（`不涉及`、`并非`、`不存在`）或已解决状态（`已克服`、`不再构成`）作用范围内时不计入，而真实的 `不具备创造性` 表述仍作为驳回理由；写在《专利法实施细则》或 `细则` 下的条号不会映射到专利法驳回类型。文献号允许代码、数字与种类代码之间有限的空格、全角空格或连字符、小写输入、多字符种类代码，以及 DE/GB/FR/TW 等已登记法域，并归一化为紧凑大写形式。正文指代本申请自身的文献号（`本申请公开号CN…`、`本申请（申请号CN…）`、`CN…（本申请）`）不是引用文献，不入文献清单。同一文献在正文不同位置的相关性标注不一致时，结果列入解析冲突（`parseConflicts`：冲突源、候选值、采用依据），不静默取单一结论。`identifyInvalidationGrounds`、`identifyReexaminationGrounds`、`identifyDesignGrounds` 分别读三类程序的理由表——无效五条、复审六条（含实用新型客体）、外观设计三条（专利法第 23 条各款）——每条带法条依据与中文标签；`detectPatentSubject` 报出正文写明的专利权类型，无法判定时返回 `undetermined` 而不默认按发明处理。每条理由带 `negated`：命中词位于同一分句的前置否定（`未主张`、`并非`、`没有证据表明`）作用范围内时仍输出供人工核对，但标注为否定，调用方不会把被否认的理由当作已主张；同一理由先被否认、后又被主张时取后一处正面命中。被否定的命中不参与 `detectPatentSubject` 的实用新型推断，`grounds` 原子摘要会标注否定；后置否定（……的理由不成立）与双重否定不在判定范围内。与上游的差异：相关性只在有标注时给出（上游以 `A` 兜底，等于把"仅一般背景技术"当成已认定的事实）、引用文献的权项取同句共现而非恒空、论点按码位而非字节截取、补入"公开不充分"（上游表只收"公开充分/充分公开/能够实现"，最常见的写法漏检）、理由表无命中时返回空数组而不造一条新颖性默认理由、实用新型不剔除创造性理由（上游删除该理由且未给出依据）。本模块不产出法律结论。

<a id="response-preparation"></a>
## 答复准备

`diffClaims(previous, next)` 不调用模型比对两版权项：两侧都经 `parseClaimDocument` 切分，先按规范化正文、再按权项号配对，把每项归入 `added`、`removed`、`amended`、`renumbered` 或 `unchanged`。比对前权项引用中的编号替换为占位符，因此纯编号重排不会被重复计为删除加新增。`basisHint` 只在新增片段确实出现在上一轮权项里时给出 `claims`，其余保持 `unresolved`；它是 A33 检查的候选位置，不是结论。`comparable` 只在两侧均为空或都解析出权项时为 true；任一非空侧解析失败时 `comparable` 为 false 且 `changed` 为 true。`formatClaimDiffReport` 把同一份报告渲染给模型，长权项正文截断为预览，并明确写出两侧无法比较，而不是声称一致或未修改。

`buildResponsePlan(notice, { independentClaims, currentClaims?, previousClaims? })` 把通知书解析结果拼成答复骨架：每条驳回理由一段，带答复策略（争辩、修改或组合）与该段必须逐项回应的段落；修改类理由按（理由 × 通知书提到的权项）逐权项出一行修改对照，每行带修改动作（按独立/从属权利要求取值）与法条依据。`currentClaims` 与 `previousClaims` 都能解析时，计划带 `claimDiff` 与 `claimsChanged`；两轮文本一致时清空通知书驱动的修改动作并声明本次未修改。没有可用的上一轮时报告 `artifactsMissing: ['oa_previous_claims']`（本轮文本缺失时为 `['claims']`），不编造上一轮内容；非空但解析不出权项时分别报 `previous-claims-unparseable` 或 `current-claims-unparseable` 缺口。`REJECTION_STRATEGY`、`REJECTION_AMENDMENT_ACTIONS`、`REJECTION_SECTIONS`、`REJECTION_BASIS` 是按驳回类型穷尽的闭集表，`summarizeStrategies` 渲染 `创造性→争辩、不清楚→修改` 摘要行。`detectIndependentClaims` 复用共享的 `parseClaimDocument` 切分，小数子项不会成为新权项，`任一项`/`任意一项`/`任何一项`/`之一` 概括引用判为从属。通知书无法确定的事报缺口而不假设：未识别到驳回条款、修改类理由未抽出任何权项编号、修改类驳回未点到任何独立权利要求。与上游的差异：修改对照表逐权项出行（上游只按受影响权项中最靠前的编号判动作，从属权利要求的动作从不生效），修改对象不可知时报缺口而不兜底权利要求 1。

<a id="infringement-kernel"></a>
## 侵权确定性内核

`deriveAllElementsCoverage(rows, targetId, elements, claimRefs)` 对 claim-chart 的行级映射逐权利要求判定全面覆盖：逐权项区分字面覆盖的要素、字面覆盖依赖权利要求解释的要素、只有等同映射覆盖的要素，以及两者皆无的要素（该权项缺任一要素即不落入）。从属权项把本权项要素与每条有效引用替代路径上的全部引用权项要素合并判定，因此缺少独立权项特征同样使从属权项不落入；多项从属选择覆盖最佳的路径，引用关系缺失或畸形、引用链权项没有要素记录时返回 `undetermined` 并写入 `unassessedReason`，不把从属权项当作独立权项，也不把空父项当作已并入。整体结论取覆盖最佳的权项——落入任一权利要求的保护范围即侵害该专利——并在 `claimNo` 指明该权项；要素表为空时结论为 `undetermined`，不给出 `not-covered` 的实质结论。`deriveInfringementConclusion` 与 `coverage` 原子把图表中已校验的 `claims` 传入该内核，缺少权项引用关系的旧图表被拒绝而不是继续评分。`findEquivalenceContradictions(rows, triplets)` 核验图表与另给的等同认定记录：按等同落格却无认定记录、同一要素与目标有两条记录、认定记录否认等同、认定等同但手段/功能/效果三项均判不同、认定等同同时认定仍需创造性劳动、以及认定等同却未落到图表上；等同成立按手段、功能、效果基本相同且无需创造性劳动的合取核验，任一要件不成立即产生点名失败要件的 `doe-without-common-element` 矛盾，`scoreInfringement` 也只在全部要件成立时计入等同覆盖。`scoreInfringement(input, weights?)` 给出评分：五个维度按固定次序加权求和，按 0.7 与 0.4 在权重量程上的比例定风险等级，阈值随结果一并返回。与上游的差异：字面与等同覆盖合成一个维度（上游分列加权，字面全覆盖只有 0.25 分而被评为低风险）、删除 `strategy_viability` 维度（它数的是助手自己给的建议的优先级）、赔偿上限改为调用方给出的比例而非硬编码的一千万元、求和次序固定而不随 Go map 迭代变化、权重非法或比例越界即抛错而不静默出分。

<a id="graph-engine"></a>
## Graph 引擎

`GraphBuilder`/`CompiledGraph` 运行 Pregel 风格超步（BSP）引擎：节点读取深拷贝 state 快照并返回增量片段，按 `Reducer`（last-write-wins/append/union/merge-map/fail-on-conflict）确定性合并。`NodePolicy` 提供重试、超时与副作用处理：`timeoutMs` 覆盖重试及其退避，退避会被截断到剩余截止时间，超时错误把最后一次尝试错误保留为 `cause`；`GraphInterruptError` 暂停以等待审批门；handler 通过 `_error`/`_retryable` 报告的预期失败会在图节点边界转换为 `<node>__degradation` 标记，进入运行的 `degraded` 汇总并由工具层判定为未完成，内部诊断键不进入图状态；`runGraphWithCheckpoints`/`grantApproval` 经调用方提供的 `CheckpointStore` 持久化 `schemaVersion: 2` 检查点并续跑；文件版 `JsonFileCheckpointStore` 位于 `@deepseek-ai/dsh-patent-core-host`，旧无版本文件只读兼容，新写入进入 `v2/`。每个超步开始前，引擎以 `GraphEngineError` 拒绝重复或未注册的 `activeNodes` 以及动态条件边目标，不再把未知目标降级成空的已完成运行。每个检查点携带运行标识 `runInstanceId` 与单调递增的 `runCreatedAt`；`sortGraphCheckpointsForResume`、`InMemoryCheckpointStore.loadLatest`/`list` 与 `JsonFileCheckpointStore.list` 先按运行创建时间排序（旧记录退回首检查点 `createdAt`），同一运行内按 `stepIndex`、`createdAt` 与 `id` 排序，因此 `loadLatest` 返回最新运行，而不是较早运行中步数最大的检查点。`buildNoveltyGraph`/`buildInventivenessGraph`/`buildEnablementGraph` 组装三性子图（新颖性/创造性/充分公开），含确定性节点、LLM 节点与 checker `rule_gate` 收口；新颖性子图的 `numeric_range` 节点在 LLM 轨旁并行运行数值范围确定性轨；`buildCitationCheckGraph` 为确定性纯函数图，校验结论文本中的每个引用（专利号或 D<id>/对比文件N 标识）均出现在 `prior_art` 状态中；专利号须为国家代码加至少 6 位数字，按国家代码与完整数字主体判定接地（容忍公开/授权类型后缀差异），D 标号仍精确匹配；`manifestToGraph` 将 `WorkflowManifest` 桥接为图。

<a id="rule-protocol--ipc"></a>
## 规则协议 + IPC

宪法规则引擎协议类型（`RuleSeverity`/`RuleAction`/`RuleCheck`/`ConstitutionalRule`/...）与 `hasNegationContext` 文本工具在此落地，供 P3.1/P4.1 规则门禁使用。法条引用机制（`parseCnNumber`、引用抽取、命题重合度、逐条引用判定与 citation-verify 工具脚手架）收拢在 `@deepseek-ai/dsh-law-core`，使法律域无需依赖本包即可复用。本包只转导出专利包有导入的名字。IPC 分类器（`classifyIpc`/`classifyIpcTop`）在本包；`ipc-standards.yaml` 审查标准加载器位于 `@deepseek-ai/dsh-patent-core-host`。

<a id="draft-model-controlled-drafts"></a>
## 受控草案模型

`figure-marks` 模块持有正文附图标号的共享抽取：`hasNumeralPrefix` 判定编号词前缀，`extractNameNumeralPairs` 同时识别括号形（`壳体（1）`）与裸形（`壳体1`），并排除单位、小数、程序性编号、数量词与标准件件号；全角数字（`壳体（１０）`、`壳体１０`）与半角同样识别，标号归一为半角。`@deepseek-ai/dsh-patent-tools` 的跨图一致性与术语/标号一致检查共用它。

`draft` 模块定义了受控草案契约，取代专利交付工具中由模型产出的 HTML：`SpecDraft` 用于 claims-spec 申请文件（著录项 `meta`（含抬头编号行与页脚印出的案卷号）、不带项号的 `claims`、多段 `abstract`、`figureFiles`、摘要附图号 `abstractFigure`（1 起，缺省 1）、可选 `patentType`（`invention` 或 `utility_model`，成文通道据此应用申请类型附图规则）、可选 `figureContents`（与 `figureFiles` 等长，逐图声明内容、来源与用途；位图容器不等同照片），以及按 `SPEC_PART_HEADINGS` 五部分 keyed 的 `sections`（附图说明部分恰每幅附图一条列表项，条数等于 `figureFiles` 项数，且每项只写图名与描述文字，不含图号前缀与句末标点））；`TemplateDraft` 用于其余文书模板：`fields` 承载 `text` 文本槽（填入 `.fill` 值位）与 `choice` 选项槽（选中项的选项 id，多选组为 id 数组），`sections` 承载 `blocks` 正文块（paragraph/list，每段或每项一行）或 `rows` 数据行（等宽字符串数组，供表单数据行克隆）。块仅有 `paragraph`/`list`/`table` 三种；表题与权项编号由下游转换器生成，因此合法草案不会携带标题或任意表格标记。两通道共享的词汇——`SPEC_PART_ORDER` 与生成「图N为……；/。」附图说明的 `numberedFigureDescriptions`——也在这里持有，HTML 与 DOCX 转换器不可能分叉。`validateSpecDraft`/`validateTemplateDraft` 把无类型的工具 JSON 窄化为上述类型，并把全部违规聚合进一次抛出的 `DraftValidationError`，消息中对每个未知键列出可用项。`SPEC_DRAFT_SCHEMA` 与 `TEMPLATE_DRAFT_SCHEMA` 是封闭的参数 schema；`claims`、`abstract`、`figureFiles` 和说明书各部分都是 JSON 数组。支撑 `TemplateDraft` 校验的槽位注册表随 `dsh-patent-document` 分发。`draftTextsDigest` 与 `draftTextsChars` 为规范文本投影（说明书正文、权项、摘要、标题）提供 digest 与字数，由 `validate_specification`、交付门禁的 `draft` 投影与成文预检共用。`validateSpecDraft` 还会拒绝 `claims`、`abstract`、说明书块文本与 `meta.title` 中的 LaTeX、Markdown 与 HTML 原始标记（由 `findRawMarkup` 检测），指出命中片段并给出 Unicode 符号与普通文字的公式改法。

`filing-review` 模块持有带版本的提交前审核投影与 receipt 契约：`buildFilingDraftProjection`/`filingDraftProjectionFromDraft` 把实际审核的权利要求、说明书、摘要、结构化附图输入与图证据引用按投影版本规范化，`filingDraftProjectionDigest` 以 `sha256:` 摘要；`FILING_REVIEW_GATES`/`evaluateFilingReviewGates` 折叠固定八门，降级或缺失信号记未评估，`reconcileFilingDraftQuality` 提供七门 filing 质量账本，`buildFilingReviewReceipt`/`validateFilingReviewReceipt` 构建并校验内容寻址的 `filing_review@<digest>` receipt，携带逐门 verdict、未过/未评估计数、降级阶段、修订账本状态与 readiness；`draft_quality` 聚合门由前七门重新聚合而不读取质量矩阵快照，`revision_ledger` 降级时输出中性的未评估账本，构建器在返回前先验证 receipt。`FilingReviewReceiptVerifier` 是可选字段 `FigureCapabilityProviders.filingReview` 的校验 seam，按引用重读 receipt。

<a id="workflow-plan-compilation"></a>
## 计划编译

`compilePlan(base, signal, coverage, options)` 把基础 `WorkflowManifest` 与确定性理由信号编译成一份更小、但仍包含全部必经阶段的 manifest。`validateWorkflowManifest` 与 `compileSignal` 会在同步匹配前以 `WorkflowError` 拒绝嵌套量词和重叠备选前缀模式，复用规则资产校验共享的 `hasNestedQuantifier` 检查。`WorkflowStage.selection` 声明计划可以删减的阶段：`analysis` 阶段在任一 `requiresGrounds` 被主张时执行，`dependent` 阶段在任一 `requiresStages` 执行时执行，未标注的阶段一律视为 mandatory。`coverage` 把每个理由 id 映射为 `{ analyzedBy }` 或 `{ handledBy: 'draft' | 'deterministic' }`；信号为空或全部为否定表述时回退为执行全部分析阶段，理由不在表中时同样回退，而不是被静默丢弃；同一理由同时出现否定与肯定时，不受数组顺序影响按已主张处理，冲突写入信号摘要。编译器把 `consumes`、`approval-gate.review_keys` 与 `citation-check.ref_text_keys` 过滤为已执行阶段，校验基础与编译后的 manifest，并返回 `PlanSelection`；同一信号与阶段集得到稳定的 `planId`。`coverageForProgram` 提供每个内置程序的逐理由覆盖表，`resolvePlanProgram`/`derivePlanSignal` 从 `grounds` 原子读取的同一份正文推导程序类型与信号。它不调用模型、不写文件，也不修改基础 manifest。

<a id="application-handoff-contracts"></a>
## 申请项目与交接契约

`application/handoff.ts` 模块声明不可变申请项目、显式的 `ProjectRef` 案件/项目引用、项目级文稿引用、附图交接与返回记录、净变更以及案件级 PDIR 兼容身份。申请项目记录绑定创建它的操作编号与规范化请求摘要。其校验器在 JSON 边界拒绝缺失、重复、跨角色与跨记录字段，不读取文件也不调用模型；`FigureHandoffContractError` 同时保留失败字段路径。返回校验在两个文稿快照与投影之间使用同一角色映射，允许同一角色的连续修订，拒绝角色互换或投影资源复用。

`FigureHandoffError` 携带消费方使用的稳定项目与交接错误码，包括 `LEGACY_CASE_ID_CONFLICT`、`DRAFT_STALE`、`REVISION_STALE`、`RESTRICTION_CHANGED` 与 `DEPENDENCY_STALE`。本模块只拥有这些类型与校验器：`patent-case` 保存其记录，`patent-tools` 执行授权的案件读写，`patent-filing` 保持不依赖案件存储。`APPLICATION_CASE_CAPABILITIES` 列出受管宿主遍历这些记录时需共同声明的项目、兼容身份与交接能力。

<a id="figure-evidence-chain"></a>
## 附图证据链

`figure/` 模块保存附图流转过程中产生的记录。`pdir.ts` 声明 PDIR-S（案件级语义）与 PDIR-G（带归属的毫米几何），PDIR-G 版本 2 记录类型化的填充、带孔路径可选 even-odd 填充规则、线型、可见性以及文字锚点与方向，缺版本或版本 1 的几何仍可读取且不补默认值；`artifact.ts` 声明版本化附图制品，v2 承载语义、几何与证据链，v1 仅为迁移保留可读；`approval.ts` 为六类审批范围签发凭证并各自绑定摘要，统一解析一次签发配置（issuer 做 trim、key 原样保留），并拒绝空白 reviewer/issuer 或纯空白密钥；`cad-geometry-fact.ts` 定义不含法律结论的版本化几何观察，`cad-geometry-confirmation.ts` 计算绑定 `evidence-confirmation` 的专业确认 canonical 摘要，`cad-review-thread.ts` 定义不可变 v1 复核线程及其稳定部件/规则身份、附件媒体与摘要校验、canonical 序列化与摘要以及关闭所需回执；`acceptance.ts` 记录单图的五项检查与交付复核、形式合规结论；`status.ts` 提供各门禁共用的四态词汇与排序规则；`verification.ts` 声明验收读取、检查复核与审批校验三项能力 seam，由 `patent-filing` 注入。版本化的 `workbench/` 契约导出当前 `WORKBENCH_DTO_V2` 与 `CaseSummary`、`FigureCaseSnapshot`、`FigureIssue`、`AnnotationPatchRequest`、`AnnotationPatchResult`；`WORKBENCH_DTO_V1` 保留为历史词汇，V2 在覆盖矩阵中增加可选几何事实引用与观察摘要，不改变五态计数。`./workbench-types` 子路径只再导出纯 PDIR、附图状态、几何事实、CAD 复核线程、标注补丁、验收与工作台 DTO 类型，使 Remote 边界无需加载 Host 运行时或 Agent/Session 声明即可引用它们。

`cad-source.ts` 严格读取并规范化序列化 v1 CAD 来源清单，不读取文件，也不调用 CAD。`authored` 必须同时包含类型化建模源条目和导出模型条目，`export-only` 只包含导出模型，`reference-only` 两者都不包含并声明限制。引用拒绝主机绝对路径和路径穿越；导出格式必须与媒体类型、毫米单位一致；建模源格式和编码显式记录，不能从扩展名推断。

身份始终是重算出的摘要。`digest.ts` 固定 canonical JSON，`recordDigest`、`receiptRef` 与 `artifactRef` 各自在省略该自引用字段后对载荷计算。存储的记录从不自证：读取方必须沿 `artifactRef` 读取制品并重跑检查，验收记录才具权威，因此陈旧或手写的记录不能把未检查的附图变成可交付件。记录格式也把「未检查」与「已检查且干净」分开：检查没有产出结果时 `aggregateFigureStatus` 报 `not_assessed`，写入方未提供的可选报告保持缺省并按未评估读取，空签名密钥被拒绝而不会产生任何调用方都能重算的签名，部署配置密钥后未签名的 receipt 一律校验失败。验收文件使用记录版本 2，逐图带 `evidenceGrade`（`pdir`、`basic` 或 `draft`）与可选 `reviewCriteria`；版本 1 仍可读取，但只路由到完整 PDIR 校验，不会默认降级为 `basic`。

`filing-preflight.ts` 声明跨包的正式提交预检能力接缝：`FilingPreflightProvider` 暴露异步 `resolveFigureInputs` 与同步 `auditDraft`，结果含类型化违规、阻断的未评估项、`formalBlockingPassed` 与 `draftDigest`；`FigureCapabilityProviders` 以可选字段 `filingPreflight` 携带它，并以可选字段 `filingReview` 携带 `FilingReviewReceiptVerifier`，使 `patent-filing` 无需反向依赖即可消费 `patent-tools`。

<a id="markup-scanning"></a>
## 标记词法扫描

`markup-scan.ts` 在不引入完整解析器的前提下从 XML、HTML 与 SVG 文本里读事实。`scanMarkup` 返回文本、CDATA、注释、处理指令、声明与标签单元及其原文范围：标签名与属性名只认 ASCII，属性值按引号状态读取，扫描标签时遇到的 `<` 与到结尾仍未闭合的片段都留在文本里，因此 `温度<5℃且压力>20MPa` 保留尖括号，而 `<b>` 与 `<span data-note="a>b">` 仍是标签。注释、CDATA、处理指令与声明不产生元素；没有结束符时开头的 `<` 按文本处理，不吞掉其后的内容，声明里出现 `<` 时同样按文本处理。扫描工作量与文本长度成正比：后续文本里不存在的结束符只查找一次，结束标签按名字直接定位最近的同名开始标签。`parseMarkupElements` 按深度配对开始与结束标签，给出每个元素的范围、内容范围、父元素与是否闭合；没有对应开始标签的结束标签被忽略，未闭合的元素止于外层结束标签起点。`textWithoutMarkup` 把每个标记单元替换成调用方给的字符串，文本与 CDATA 内容原样保留。`findUnquotedChar` 给出引号之外的首个目标字符，声明结束与只定位开标签的调用方共用。

`patent-tools` 经它读取图号证据、`<image>` 的渲染判定与预览根元素，`tool-literature` 经它读取摘要与 Atom 元素；`quality/slop-engine.ts` 的 `visibleChars` 也用它剥离标记——行内记号出现即剔除，`#` 与 `>` 只在行首剔除，因此半角与全角比较表达式计同一字数。

<a id="model-experience"></a>
## Model Experience

None，因为草案 schema 每次调用仅作为工具参数到达模型，库本身不贡献 prompt 或系统侧内容；模型以结构化草案替代模板 innerHTML 后，标题、权项标记与表格标记全部由下游转换器生成，模型输出更短且同模板文档的 token 结构一致，校验错误会列出可用槽位，被驳回的草案无需回读模板源码即可修正。

#### KV Cache effect

Independent; the draft schema is submitted per call inside tool arguments and never populates a reusable system-side KV-cache prefix.

<a id="known-limitations-and-deferred-work"></a>
## 已知局限与延期工作

- **纯库、无 `ctx` 与文件系统** — 该包不注册任何内容，源码既不导入 `node:fs` 也不导入 `@deepseek-ai/cordis`；由宿主或消费方将引擎组装进工作流（P3.1）与工具（P3.2）层，主机与持久化助手位于 `@deepseek-ai/dsh-patent-core-host`。
- **ModelPort 适配器需要注入的 stream** — `createLlmModelPort` 适配调用方提供的 `LlmRuntime.stream`；patent-core 不持有 provider 选择或活 `ctx.llm`。
- **证据规则加载位于宿主包** — `@deepseek-ai/dsh-patent-core-host` 的 `loadEvidenceRulesEngine(ruleDirs?)` 接受显式目录，未传时返回默认权重引擎；真实规则包由 `dsh-patent-rule`（P4.1）解析。
- **IPC 审查标准查表位于宿主包** — `ipc-standards.yaml` 随包发布在 `patent-core-host/assets/`，经 `import.meta.url` 从源码与构建后 lib 均可解析。
- **检查点文件存储位于宿主包** — `@deepseek-ai/dsh-patent-core-host` 的 `JsonFileCheckpointStore` 经共享的 `JsonFileStore` 持久化每超步检查点；记录 id 接受 Unicode 字母与数字（中文案号与运行名），仍拒绝路径分隔符、点开头与 `..`。`ctx.storage` 接缝随工作流集成（P3.1）落地。
- **检查点版本严格校验** — 宿主包的 `JsonFileCheckpointStore` 只接受顶层旧命名空间的无版本文件与 `v2/` 下的 `schemaVersion: 2` 文件；未知版本、未知字段、损坏 JSON 与 `id`/文件名不一致均抛 `StoredRecordError`。旧文件被读后，新写入生成版本化后继，旧文件保持不变。
- **图引擎为纯计算** — 超步引擎与各域子图在进程内运行、无 `ctx`；LLM 与检索能力经注入的 `StageProvider` 提供。
- **单一性是相似度指标** — 评分与评级来自对清洗后权利要求文本的加权词法相似度；本模块不给出法律结论，`fair` 或 `poor` 表示该组权利要求需要代理师复核，而不是直接判定为不满足单一性。
- **程序文书解析是词法判定** — 理由表沿用上游的宽词（清楚、支持），命中只表示文书写到了该条款，不表示该理由已被实质论证；相关性与逐篇权项取自文献号周围的文本，不是审查员的权威对应。
- **答复准备只排计划、不作论证** — 计划说明哪些理由必须答复、哪些权项必须修改、通知书留下了哪些缺口；是否要求优先权、具体修改文本与理由成立与否由代理师决定。
- **对立审查是确定性骨架** — `review.ts` 按驳回关键词表匹配，`assessment.ts` 检查答复计划覆盖率与权项对齐；0.6–0.9 是启发式置信度，不是校准概率。模型参与的论证评估是另一项能力决策：本模块不读取模型端口，也不保留休眠分支。
- **侵权的等同结论由调用方给出** — 手段/功能/效果的认定是输入，本模块只核对其与图表是否自洽；它既不判断是否构成等同，也不以未公开的赔偿上限替换调用方给出的比例。
- **数值提取只识别封闭的单位表** — 拉丁/符号单位加一份列明的汉字单位表；用其他单位（或无单位）书写的数值只算弱发现、不能改变结论。表外单位仅在两侧写法完全相同时可比，同量纲换算也只覆盖表内单位（不做温标偏置换算），因此该核验偏向返回 `inconclusive`。
- **LLM 对照依赖 `verdict` 字段** — 数值范围节点从 LLM JSON 读取 `verdict`；响应缺少该字段时对照结论保持 `n_a`，不做猜测。
- **草案模型只校验结构、不渲染** — 槽位注册表、HTML 转换器与 docx 映射位于 `dsh-patent-document`/`dsh-patent-filing`；patent-core 持有共享类型、两份参数 schema（`SPEC_DRAFT_SCHEMA` 与 `TEMPLATE_DRAFT_SCHEMA`）和校验器。
- **无附图申请传空数组** — `figureFiles` 可为 `[]`，附图说明部分随之为空且不得给 `abstractFigure`；下游输出省略附图说明部分与摘要附图行。

### 开发备注

无。

本包不发布 invariant 伴生组件：库是对调用方输入做纯计算，不持有可独立观测并可能分歧的包内持久状态。
