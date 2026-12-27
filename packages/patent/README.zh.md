---
description: "按[历史迁移计划](../../docs/sati-as-dsh-plugins-plan.md)将 Sati 专利域原生移植为 harness 插件：无 Sati 进程、无 MCP 桥——专利引擎、工具、规则门禁与知识访问以 `@deepseek-ai/dsh-patent-*` workspace 包运行。"
kind: "package-group"
---

# patent/ — Sati 专利域能力族

[English](README.md) | 中文

## 概述

patent 组按历史迁移计划 `docs/sati-as-dsh-plugins-plan.md` 将 Sati 专利域原生移植为 harness 插件：无 Sati 进程、无 MCP 桥——专利引擎、工具、规则门禁与知识访问以 `@deepseek-ai/dsh-patent-*` workspace 包运行。下表映射各包的分工，各包契约由子 README 负责。

## 包

按[历史迁移计划](../../docs/sati-as-dsh-plugins-plan.md)将 Sati 专利域原生移植为 harness 插件：无 Sati 进程、无 MCP 桥——专利引擎、工具、规则门禁与知识访问以 `@deepseek-ai/dsh-patent-*` workspace 包运行。

| 包 | 职责 | ctx key |
|---|---|---|
| [`patent-data/`](patent-data/README.zh.md) | 专利数据访问：nuo-patent 映射/检索 provider + ego-browser 子进程 provider。 | `patentData` |
| [`patent-knowledge/`](patent-knowledge/README.zh.md) | knowledge.db 查询：判例 FTS、法规、wiki 卡片、知识图谱 + 安装命令。 | `patentKnowledge` |
| [`patent-core/`](patent-core/README.zh.md) | 纯专利域库：ModelPort、atoms、checker、claim-chart、problem、evidence、reasoning、graph。 | — |
| [`patent-core-host/`](patent-core-host/README.zh.md) | `patent-core` 的主机与持久化适配：会话目录、案卷路径、JSON 存储、检查点、claim-chart 持久化、证据规则与 IPC 标准。 | — |
| [`patent-case/`](patent-case/README.zh.md) | 可移植专利案件协议、确定性投影、操作日志、不可变案件包存储、可读文件物化与绑定协调、可重建本机索引、存储与维护分类、明确的本机隔离与清除、崩溃遗留暂存清理、重复初始化主记录选择、完整本地备份、备份激活与带回传隔离的跨用户交换。 | `patentCase` |
| [`patent-case-adoption/`](patent-case-adoption/README.zh.md) | 旧专利案件目录的只读发现、分类、接管预览与经确认的不可变接管提交。 | — |
| [`patent-case-policy/`](patent-case-policy/README.zh.md) | 受管案件会话绑定、模型与联网准入、普通文件工具保护及外部变更记录。 | `patentCasePolicy` |
| [`patent-case-tools/`](patent-case-tools/README.zh.md) | 逐调用受管案件适配器：无路径制品、候选登记与仅宿主写入。 | — |
| [`patent-capabilities/`](patent-capabilities/README.zh.md) | 成文、工具与证明报告消费者共享的中立服务键、结构契约、证明等级和呈现键。 | — |
| [`patent-workflow/`](patent-workflow/README.zh.md) | 执行管线：workflow/flexible-plan/plantask 状态机 + HITL 审批。 | `patentWorkflow` |
| [`patent-tools/`](patent-tools/README.zh.md) | 模型可见专利工具集（检索/元数据/法律状态/判例/撰写/渲染/规则检查/TRIZ 分析）。 | （注册于 `ctx.tools`） |
| [`patent-teams/`](patent-teams/README.zh.md) | 持久多智能体团队：队长领导成员、依赖感知任务、邮箱消息、共享任务调度器。 | `patentTeams` |
| [`patent-workbench/`](patent-workbench/README.zh.md) | 只读专利制图工作台 Host 服务：受限案件快照、不可变媒体与版本、可定位问题，经 Typert Remote 暴露。 | `patentWorkbench` |
| [`patent-writing/`](patent-writing/README.zh.md) | 受管专利撰写 Host 服务：在公共专利案件合约上读取已提交文稿与 PDF 材料、执行确定性文本分析，并暂存文稿候选。 | `patentWriting` |
| [`patent-rule/`](patent-rule/README.zh.md) | 规则引擎、合规资产、`tools/post-execute` 输出门禁。 | （策略插件） |
| [`patent-document/`](patent-document/README.zh.md) | 专利文书渲染：模板、品牌注入、PDF。 | （注册于 `ctx.tools`） |
| [`patent-filing/`](patent-filing/README.zh.md) | 申请文件出件：模板反解体例、结构化内容成文 DOCX、体例与内容断言。 | （注册于 `ctx.tools`） |
| [`patent-deadline/`](patent-deadline/README.zh.md) | 专利期限：期限计算、送达日、届满日顺延。 | （注册于 `ctx.tools`） |
| [`patent-law/`](patent-law/README.zh.md) | 法条索引与引用核验：引用解析、逐条记录来源与核验日期、law_verify 工具。 | （注册于 `ctx.tools`） |
| [`patent-fees/`](patent-fees/README.zh.md) | 费用索引与计价：案件应缴费种、费用减缴、年费分档与滞纳金规则、patent_fees 工具。 | （注册于 `ctx.tools`） |
| [`writing-patterns/`](writing-patterns/README.zh.md) | 撰写模式语料、词法选择、`<writing_skills>` 编译、质量评分。 | （注册于 `ctx.tools` + section） |
| [`tool-literature/`](tool-literature/README.zh.md) | 文献连接器：arXiv/OpenAlex/Semantic Scholar/Crossref。 | （注册于 `ctx.tools`） |
| [`methodology/`](methodology/README.zh.md) | TRIZ 40 原理 + 39×39 矛盾矩阵。 | （section + 工具） |

各包契约由子 README 负责。

## Related documentation

- [Patent domain subsystem](../../docs/subsystems/patent.zh.md) — 本族的领域模型、证据与工作流契约。
