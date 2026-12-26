---
description: "DeepSeek Harness 的法律知识库查询接缝：案例检索、法规检索、司法解释检索与指导案例查询，基于 SQLite FTS5，并以内存检索作为降级。"
kind: "package-reference"
---

# @deepseek-ai/dsh-legal-knowledge

[English](README.md) | 中文

## 概述

DeepSeek Harness 的法律知识库查询接缝：案例检索、法规检索、司法解释检索与指导案例查询，基于 SQLite FTS5 并以内存检索作为降级，另提供可选的 `legal_knowledge_search` 工具插件。

## 目录

- [为什么有这个包](#why-it-exists)
- [查询接口](#query-surface)
- [面向模型的工具](#model-facing-tool)
- [后端](#backends)
- [安装与配置](#install-and-configuration)
- [已知限制与暂缓事项](#known-limitations-and-deferred-work)

<a id="why-it-exists"></a>
## 为什么有这个包

法律研究需要检索裁判文书、法规与司法解释，而每个消费方都不应各自实现全文排序、效力过滤，以及"部署没有数据库"时的降级路径。本包提供一个 Cordis 服务 `ctx.legalKnowledge`，覆盖四类记录，使工具与技能共用一份查询契约和一组结果字段。服务本身不拥有任何面向模型的表面：工具 schema 与结果渲染由消费方负责。可选的 `./tool` 子路径导出是本包唯一随附的消费方；它作为独立插件存在，只使用服务的部署不会挂载任何工具。

<a id="query-surface"></a>
## 查询接口

`caseLawSearch` 按上限与 `docType`、`court`、`caseType` 过滤查询案例；`legalSearch` 按层级与效力选项查询法规；`judicialInterpretationSearch` 按类型与效力选项查询司法解释；`guidingCaseSearch` 按关键词查询指导案例。`addCaseLawRecords`、`addLegalRegulationRecords`、`addJudicialInterpretationRecords` 与 `addGuidingCaseRecords` 填充内存存储，仅在引擎未使用数据库时生效。命中结果携带记录字段、相关度评分与产生该结果的通道；效力选项按调用方给出的截止日期过滤法规的施行与失效日期，非法 `asOf` 日期直接抛错而不会原样透传。文本匹配对查询与存储文本做 NFKC、去除零宽与格式控制字符、去 NUL 并折叠大小写；词条按空白与标点切分，同时保留小数、日期、百分比、`C++`、`.NET`、案件编号与单字中文词项，重复词只计一次，同分结果在两个后端都按领域记录 id 稳定排序。空白的 `court`、`caseType` 与 `level` 过滤按未提供处理。SQLite 中枚举值、条号、款元数据或 `expired` 标记非法的行会跳过并告警，而不是作为正常命中返回。缺省或非有限的上限使用该方法的默认值，案例为 5，其余为 10；其他上限取整后落在 1 到该方法的最大值之间，案例为 50，其余为最大安全整数。

<a id="model-facing-tool"></a>
## 面向模型的工具

`@deepseek-ai/dsh-legal-knowledge/tool` 是一个函数插件，注入 `tools` 与 `legalKnowledge` 并注册 `legal_knowledge_search`。`scope` 选择一类记录：`regulation`（默认）、`case_law`、`judicial_interpretation` 或 `guiding_case`。工具只转交属于所选 scope 的过滤参数（按适用性为 `asOf` 与 `level`、案例的 `docType`/`court`/`caseType`、司法解释的 `interpretationType`），属于其他 scope 的过滤参数以 `invalid_tool_input` 拒绝而不是静默忽略；带日期的 scope 收到非法 `asOf` 时以 `invalid-as-of` 失败，空值则忽略。结果上限钳制在 1–20 条，返回命中记录、摘要以及逐条渲染的命中列表，按 scope 输出身份标识、名称、条号或案号、效力、`via`、评分与有界正文片段。模型可见的摘要与命中字段会把换行、制表符、NUL 与 Unicode 行分隔符转义成单行文本并截断过长值；清洗后为空的查询会按空查询拒绝，摘要回显清洗后的查询。工具描述写明各后端相关度评分的方向，并说明 `caseType` 是精确值。摘要会说明：空结果表示本部署的知识库未命中，不代表该法源不存在。挂载时必须与服务处于同一个 `isolate` realm；法律 preset 的 `legal-knowledge-index` 分组已按此配置。

<a id="backends"></a>
## 后端

查询数据库存在且 `useFts5` 为真（默认）时，引擎打开数据库、探测 FTS5 并以 BM25 排序检索；FTS5 没有命中时回退到 `LIKE` 包含匹配，数据库无法服务该查询时降级到下一档而不是让调用失败。没有数据库或 `useFts5: false` 时，引擎服务运行时加入的内存记录。两个后端检索相同的列，并施加相同的 Unicode 归一化、过滤、上限、同分稳定排序与空结果行为：都按同一套去重后的查询词条在这些列上做 OR，都把 `court` 当包含匹配、把 `docType`、`caseType`、`level` 与 `interpretationType` 当精确值，并在使用前按失败关闭校验 SQLite 行。SQLite 为 `LIKE` 与后过滤查询注册确定性归一化函数，并以固定 50 行窗口分页取效力过滤结果，避免小 `limit` 退化为逐行查询；SQLite 的检索阶梯仍会在 OR 之前先试整句短语，因此各词恰好构成同一短语的查询会让该后端的结果更窄。排序、这条短语档与各后端评分方向是剩余差异。案例检索匹配案名、全文与摘要；法规检索匹配法规名称与条文；司法解释检索匹配解释名称、文号与条文；指导案例匹配编号、名称、裁判要点与全文。`sqliteHasFts5`、`escapeFtsPhrase`、`joinFtsOrTerms`、`FTS_MIN_RUNES` 与 `runFtsSearch` 导出给在相同表上自建查询的消费方。服务与直接构造引擎都会把警告转交宿主日志，缺表、查询损坏、FTS 降级或跳过损坏行都会出现在日志中，不会静默折成空结果。

<a id="install-and-configuration"></a>
## 安装与配置

`resolveLegalKnowledgePaths` 解析 `knowledgeDir`（默认 `~/.dsh/legal-knowledge`）与 `sourceDbPath`（默认 `~/.dsh/legal-knowledge/legal.db`），依次优先 `legal.db`、`legal-lite.db`，最后回退到源数据库。`installLegalKnowledgeDb` 从源库构建查询库，本包以 `legal-knowledge-install` CLI 提供该安装步骤：

```sh
npx legal-knowledge-install --from /path/to/legal.db
# --output <path>   default ~/.dsh/legal-knowledge/legal.db
# --no-fts          drop the FTS5 indexes; full-text search degrades to LIKE
```

`--from` 为必填项：安装器的默认源路径就是它要写入的文件，不带该参数会以源库覆盖自身。运行时只读打开源库，并在输出旁的新临时文件上执行 SQLite `VACUUM INTO`，因此会包含活跃 WAL 中已提交的记录而排除未提交事务；随后裁剪该临时快照并原子替换输出。快照、裁剪或 VACUUM 失败会删除临时文件并保持已有输出不变，清理失败本身会记录日志。如果带 WAL 的源库位于只读文件系统且没有可访问的 `-shm` 文件，SQLite 会使快照失败，安装器报告该错误，而不是复制不完整的主库。服务由 `knowledgeDir`、`sourceDbPath` 与 `useFts5` 配置；默认数据库缺失属于安装前状态，服务以内存模式启动，而不是对从未安装的文件做只读打开并失败。

<a id="known-limitations-and-deferred-work"></a>
## 已知限制与暂缓事项

- **数据库不随包分发。** 案例与法规语料是宿主解析出的部署数据；新部署没有记录，每次查询都返回空结果，直到 `installLegalKnowledgeDb` 针对源数据库完成构建，或消费方加入内存记录。
- **内存降级是关键词匹配，不是排序检索。** 它只服务调用方在运行时加入的内容；相关度评分与过滤都作用在这些记录上，因此加入列表为空时，无论部署数据库里有什么，检索都为空。它按命中词数排序，SQLite 按 BM25 排序，因此同一组记录的顺序可能不同，同一个数值分数在不同 `via` 下含义也不同；命中集合、过滤、上限、同分排序与空结果行为是共享的。
- **FTS5 是否可用取决于 Node 运行时。** SQLite 经 `node:sqlite` 提供；没有 FTS5 的运行时降级到 `LIKE` 包含匹配，能找到子串但不按 BM25 排序。
- **效力过滤基于日期。** 未记录施行或失效日期的法规按可见处理；服务不查询外部修订表，因此在日期被记录之前，已被替代的文本仍可能保持可见。损坏的 SQLite 行会跳过并记录告警，不会修复或猜测。
- **服务本身不注册工具。** `legal_knowledge_search` 位于独立的 `./tool` 插件；服务仍不注册提示词区段或结果文本，所有 schema 与渲染结果都由消费方负责。

### 开发备注

无。
