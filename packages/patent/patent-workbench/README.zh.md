---
description: "专利制图工作台 Host 插件：受限案件读取、不可变版本快照、SVG 媒体、可定位问题、按需启用的受限标注修订与面向 Web 工作台的类型化 Remote 方法。"
kind: "package-reference"
---

# @deepseek-ai/dsh-patent-workbench

[English](README.md) | 中文

## 概述

专利制图工作台的 Host 半侧。它读取配置的案件根目录，在根内解析每个案件，从不可变 artifact 重算四态附图检查，并通过 `patentWorkbench` Typert Remote 命名空间暴露结果。显式启用受限编辑并配置审批签发方时，它还经现有标注桥与 Solver 应用受限标注补丁、发布待审批的影子版本，并记录新的 `figure-semantic` receipt。它不向浏览器发送文件路径或密钥，并对不可用能力给出明确原因。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

配置 `caseRoot` 指向包含 `<caseId>/` 案件目录的目录。案件目录包含 `workbench-case.json`（schemaVersion 1、`caseId`、`applicationType`、可选 `title` 与 `abstractFigureNumber`）、`figure-sources/` 下的不可变来源，以及 `artifacts/` 下的内容寻址 artifact。`workbench-case.json` 可携带 draft 与其他案件元数据；读取器只使用清单字段与不可变来源。

配置 `mode: 'managed'` 与获授权的 `workspaceRoot` 后，服务通过 `ctx.patentCase` 读取受管案件包；该模式不会回退到 `caseRoot`。每个受管案件以稳定的 `MatterId` 作为 `caseId`。只带 `caseId` 的既有 Remote 方法只读取 `scope: 'shared'` 的 `patent.figure.workbench` 兼容投影；若案件只有已提交的项目投影，这些方法返回 `PROJECT_REQUIRED`，`listCases` 会跳过该案件。项目级读取显式传入 `ProjectRef { matterId, projectId }`，只选择该项目的唯一 `scope: 'project'` 投影。`listProjects` 只列出调用者可见且已经提交的项目工作台资源，附带已提交的项目元数据（若存在），并在 legacy 模式下返回不受支持的空目录。共享兼容投影与项目投影不会互相替代；同一项目存在多个投影资源或分叉头部时返回 `PROJECT_AMBIGUOUS`，项目不存在或不属于该案件时返回 `PROJECT_NOT_FOUND`。在共享兼容路径上，多个分叉头部继续以 `ARTIFACT_UNREADABLE` 拒绝。所选资源的连续已提交修订沿资源头部前进；artifact 与来源正文从准确修订读取并按声明摘要校验；远端调用通过 `ctx.patentCase` 的可信调用上下文与已注册授权器逐案检查。没有已提交共享投影的案件会在 `listCases` 中跳过，歧义或畸形共享投影返回 `ARTIFACT_UNREADABLE`。启用受限编辑后，`applyAnnotationPatch` 通过逐调用 `CaseToolScope` 暂存几何、SVG 与影子 artifact，登记一个候选，提交不可变资源修订，并在 `04-撰写/figure-sources/<figureId>/` 下物化新文件；`approveRevision` 通过同一 scope 签发并保存 `figure-semantic` receipt，提交已审批 artifact 并物化。受管摘要根据部署配置报告 `restricted-edit`，快照会在把证据检查报告为已批准前，通过案件包元数据与不可变对象字节校验已提交的 `figure_review` 回执。受管写入不创建 `artifacts/` 或 `figure-sources/current/`；相同请求重放返回已有结果，过期候选或冲突请求失败关闭。修订提交后若可读文件物化失败，结果仍保持已提交成功，重放该请求会从同一提交重试物化。图 id 拒绝包含冒号的标识，确保已提交 id 始终是合法物化路径段。共享兼容修订继续通过 `applyAnnotationPatch` 与 `approveRevision` 执行；这些只带 `caseId` 的命令绝不选择项目投影。`applyProjectAnnotationPatch` 与 `approveProjectRevision` 接收显式 `ProjectRef`，从完整 `ProjectRef` 派生包含案件与项目身份的操作编号和串行队列键，以目标项目作用域写入新的图面资源，并在提交前于 Matter 写事务内重新核对当前项目头部与限制代次。项目物化位于 `04-撰写/projects/<matterId>/<projectId>/figure-sources/<figureId>/`，共享兼容物化仍使用 `04-撰写/figure-sources/<figureId>/`。受管读取、作用域写入、提交与物化共同声明案件应用能力集，使包含项目、兼容身份或交接记录的案件仍可读写。由附图交接发布的受管项目投影不需要 `workbench-case.json`；受管读取器直接从已提交的 `patent.figure.workbench` 修订解析，并沿用同一套项目级读取、受限编辑、版本历史、回执校验与项目物化路径。

配置 `mode: 'device'` 与同一个获授权 `workspaceRoot` 后，服务跟随设备本地持久的工作目录确认。激活前，读取仍按 `caseRoot` 使用旧工作台，旧标注写入会在整个操作期间持有工作目录模式写入屏障并复核工作目录仍为 `legacy`。该工作目录激活 `managed-local` 后，即使 `caseRoot` 仍有配置，调用也改为读取受管案件包；与激活竞争的旧式写入要么先完成，要么失败关闭。每次调用在选择读取器或写入器前读取已记录模式，`ctx.patentCase` 不可用或未授权时失败关闭，不回退旧目录。

旧目录布局是既有案件的读写兼容适配层；新能力面向受管案件包，并按与已发布 DTO v1 到期一致的 2027-06-30 之后移除计划执行。部署选择 `legacy`、`managed` 或 `device`，每次调用解析为唯一的 `legacy` 或 `managed` 生效模式。`WorkbenchCaseSource` 与 `WorkbenchRevisionCommands` 是旧式与受管读取器和写入器共同实现的适配接口。

Remote 命名空间为旧式或共享兼容读取暴露 `listCases`、`readCaseSummary`、`listFigureVersions`、`readFigureSnapshot`、`readFigureVersionSnapshot`、`readFigureMedia`、`readFigureVersionMedia`、`readSpecificationParagraph`、`readCoverageMatrix`、`listCadSourceReviewThreads` 与 `compareFigureVersions`，并为项目级读取暴露 `readProjectCaseSummary`、`listProjectFigureVersions`、`readProjectFigureSnapshot`、`readProjectFigureVersionSnapshot`、`readProjectFigureMedia`、`readProjectFigureVersionMedia`、`readProjectSpecificationParagraph`、`readProjectCoverageMatrix`、`listProjectCadSourceReviewThreads` 与 `compareProjectFigureVersions`。项目级读取方法接收 `ProjectRef` 并返回所选 `projectId`，并对所选项目的投影使用同一套快照、媒体、说明书段落、覆盖矩阵与版本对照行为。每份快照绑定一个 `artifactRef` 与 `artifactDigest`；只有媒体载荷的 artifact 引用、artifact 摘要与 SVG 摘要都与快照一致时浏览器才接受它。新构建推进当前指针后，旧版本仍按不可变 artifact 引用读取。`readCoverageMatrix` 从当前 artifact、可重读说明书与调用方特征构造 D4 技术特征覆盖矩阵，缺少规划、说明书、客户区域或确认时记入降级并返回 `complete: false`；`compareFigureVersions` 只读对照两个不可变版本，区分排版与技术变化，定位原始披露引文，核验宣称的原始依据，并在旧回执绑定摘要与当前版本不一致时标记失效。`listCadSourceReviewThreads` 与 `listProjectCadSourceReviewThreads` 只读返回每个线程的当前头版本（先按 `parentRevisionSha256` 链、分叉时按时间与引用确定性选取）、来源、映射、状态与关闭回执校验状态、失效范围及逐视图投影；受管模式只读 `ctx.patentCase` 已提交的线程证据记录并按 `case` 或显式项目作用域过滤，不回退 `caseRoot`。

受限编辑默认关闭，部署开关 `coverageMatrix`、`mechanicalStructure` 与 `mechanicalAssembly` 也默认关闭。能力行默认把 `read-only` 与只读的 `cad-source-review-threads` 查询标为可用，`restricted-edit`、B3/B4、D4、机械结构/装配、电子交付与原生 XML 在对应部署开关启用前均不可用并附原因，因此只读可用不会被误报为可编辑或可正式交付；同时设置 `restrictedEdit: true`、`approvalIssuer` 与 `approvalKey` 才会暴露 `applyAnnotationPatch`、`approveRevision`、`applyProjectAnnotationPatch` 与 `approveProjectRevision`，缺少任一签发配置时启用会在加载期失败。能力契约测试同时对照 Web 与 SDK 两个 `patent` preset 的能力提供方与签发配置，并覆盖三件基准案的只读终点。补丁请求绑定当前 `artifactRef`、`artifactDigest`、SVG SHA-256 与操作列表；Host 校验绑定后，只经共享标注桥与 Solver 应用 move-annotation、relabel、remove-numeral 或 set-view-name，按 PDIR-G 重新序列化 SVG、写入新的不可变来源与影子 artifact，并在全部检查通过后才推进当前指针。结果返回 `awaiting-approval` 与新快照，旧语义与交付审批继续绑定旧摘要。`approveRevision` 校验待审批 artifact、语义摘要与交付资格，用部署配置密钥签发新的 `figure-semantic` receipt、保存已审批 artifact 并发布；未配置签发方时返回 `APPROVAL_REQUIRED`，窄模式修订不能取得交付资格。

安全失败在 `workbench/request-failed` Remote 失败中携带稳定的 `WorkbenchError` 码：路径形式案号返回 `INVALID_CASE_ID`，路径形式图 id 或 artifact 引用返回 `PATH_NOT_ALLOWED`，跨案指针或制品返回 `CROSS_CASE_REFERENCE`，项目缺失或错误返回 `PROJECT_NOT_FOUND`，项目投影不唯一返回 `PROJECT_AMBIGUOUS`，只带 `caseId` 读取仅项目投影案件返回 `PROJECT_REQUIRED`。制品缺失或损坏返回 `ARTIFACT_UNREADABLE`，SVG 摘要不符返回 `SVG_HASH_MISMATCH`。命令结果按过期摘要、并发写入、非法锚点、不可见锚点、空名称与关闭编辑等情况返回 `stale`、`conflict` 或 `rejected` 及精确错误码。缺失制品与缺失 SVG 来源会明确报告；读取器不会替换成其他版本，也不会编造通过的检查。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

### 案件读取器

`WorkbenchCaseReader` 把每条文件系统路径限制在配置的根目录内，按图身份校验指针文件名，通过案件制品存储读取 artifact，并核对 artifact、几何、SVG 与说明书摘要。它通过共享的 `buildPdirFigureChecks` 实现重算检查，并传入已配置的审批校验器以实际核对当前语义确认，而不是假定通过；未配置签发方时，语义证据支持保持 `not_assessed`。它还从当前不可变 artifact 与已校验来源构造 D4 覆盖矩阵，并在不写入案件的前提下对照两个不可变 artifact 完成 E2 版本复核。`readCurrentRevisionContext` 只向同包写入器返回已校验的当前 artifact、PDIR-G 与 SVG 正文。`ManagedWorkbenchCaseReader` 通过受管存储钩子扩展同一读取器：它经 `ctx.patentCase` 读取已提交投影与准确修订，把已校验的内存来源提供给 `buildPdirFigureChecks`，并复用相同的 PDIR、SVG、问题、覆盖矩阵与版本复核逻辑。两种读取器还分别从旧 `artifacts/` 与受管已提交证据记录读取 `cad_review_thread` 并共用头版本选择与投影逻辑。`WorkbenchCaseSource` 是两种实现共享的只读契约，两种修订写入器共同实现 `WorkbenchRevisionCommands`。两端都通过 `src/figure-geometry.ts` 中的纯函数 `shapePoints`、`boundsRegion` 与 `componentRegion` 计算高亮区域，并由 `src/types.ts` 再导出。

### 受限修订

`WorkbenchRevisionWriter` 按案件图串行化补丁与审批命令，按当前指针复核请求绑定，将标注桥与 Solver 失败映射成稳定的 `WorkbenchError` 码，并在保存影子 artifact 前先写入内容寻址的几何与 SVG 来源。它对新 SVG 运行渲染复核，构造不含语义确认的制品，并针对窄模式以 `deliveryEligible: false` 发布新指针。审批先校验待审批 artifact 与语义摘要，在任何写入前于内存中签名 `figure-semantic` receipt，随后保存 receipt 与已审批 artifact 并发布已审批指针；发布前取消会保持旧版本为当前版本。基于同一旧版本重复提交得到 `stale`，而写入失败后的重试因来源与制品内容寻址而幂等。

### 问题与定位

`buildFigureIssues` 把检查发现、评估缺口与 PDIR 图事项转换为 `FigureIssue` 行，携带实测值、规则来源与定位。部件与标注问题从 PDIR-G 图元和锚点推导毫米区域；只有当来源正文能解析所引段落时才写出说明书引用。同号图、已删除部件与缺失说明书正文会产生明确的不可定位或不带引用结果。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/case-reader.ts`](src/case-reader.ts) | 受限案件、指针、artifact、媒体、版本与段落读取 |
| [`src/case-source.ts`](src/case-source.ts) | legacy 与受管适配器共享的只读案件来源与修订命令接口 |
| [`src/storage-mode.ts`](src/storage-mode.ts) | 配置词汇与生效 legacy/managed 模式解析 |
| [`src/managed-case-source.ts`](src/managed-case-source.ts) | 受管兼容投影、准确修订加载与逐案访问检查 |
| [`src/managed-revision-writer.ts`](src/managed-revision-writer.ts) | 受管案件的逐调用补丁、语义审批、提交、物化与重放 |
| [`src/managed-revision-support.ts`](src/managed-revision-support.ts) | 确定性操作编号、投影查找、记录校验与错误映射 |
| [`src/revision-plan.ts`](src/revision-plan.ts) | 纯标注规划、制品构造与兼容旧写入器的错误映射 |
| [`src/revision-writer.ts`](src/revision-writer.ts) | 受限补丁应用、不可变影子发布与语义重新审批 |
| [`src/validation.ts`](src/validation.ts) | 共享案号、图、制品、摘要与路径校验 |
| [`src/figure-issues.ts`](src/figure-issues.ts) | 问题构造、实测值提取与问题定位 |
| [`src/rpc.ts`](src/rpc.ts) | `PatentWorkbenchService` Remote 方法与错误映射 |
| [`src/figure-geometry.ts`](src/figure-geometry.ts) | Host 问题定位与浏览器模型共享的纯毫米高亮区域辅助函数 |
| [`src/types.ts`](src/types.ts) | 客户端安全载荷与 `workbench/request-failed` 失败声明 |

Typert 生成由 `./typert` 与 `./remote` 导出的 Host 和 Client Remote 产物。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [专利附图子系统](../../../docs/subsystems/patent-figures.zh.md) —— 不可变来源、附图检查与工作台 DTO 契约。
- [Remote 装配](../../api/remotes/README.zh.md) —— 生成的 `patentWorkbench` 贡献如何到达客户端。
- [工作台视图](../../client/ui-patent-workbench/README.zh.md) —— 渲染这些快照与编辑控件的浏览器半侧。

-----

<a id="model-experience"></a>
## 模型体验

无。这个工作台服务为浏览器读取与修订案件制品，不注册任何面向模型的内容。

#### KV Cache 影响

无；该包既不组装也不发送提供方请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **编辑按需启用并需签发配置** —— 必须显式配置 `restrictedEdit`、`approvalIssuer` 与 `approvalKey`；默认保持只读。单向、成对中的空值或仅含空白的签发配置会在构造服务、读取器或写入器时拒绝，而不是信任未签名签发方。
- **不含交付审批或 CAD 编辑** —— 工作台只签发 `figure-semantic` 重新审批；不写交付 receipt、不直接改 SVG 路径，也不提供 CAD 几何编辑。
- **窄模式修订无交付资格** —— 窄模式编辑生成影子版本，但不能取得交付资格。
- **必需清单** —— 没有 `workbench-case.json` 的目录会被忽略，读取器不会猜测旧案卷布局。
- **制图工作台范围** —— 本服务适配受管图面修订与语义重新审批；图面验收、复核 receipt 与交付记录通过 `patent-tools` 使用同一 `CaseToolScope`，非图面写入面仍位于本服务之外。
- **仅预览能力** —— B3 缩印复核、B4 成品文档复核、电子交付与原生 XML 输出报告不可用并说明原因；缩印预览仅作视觉辅助。
- **D4 与机械能力按需启用** —— 只有配置 `coverageMatrix`、`mechanicalStructure` 或 `mechanicalAssembly` 时，对应覆盖矩阵与机械结构/装配能力行才可用；缺少规划、说明书、客户区域或确认时覆盖矩阵保持降级。
- **版本复核只读** —— `compareFigureVersions` 不写入案件；宣称的原始引文必须在原始披露中逐字定位，绑定摘要与当前版本不符的旧回执不能批准新图。
- **浏览器尚未接入 D4/E2 与复核线程面板** —— Host Remote 方法可供 API 客户端使用；浏览器工作台视图尚未渲染覆盖矩阵、版本复核或 CAD 复核线程面板。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

None.

</details>
