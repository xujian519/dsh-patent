# DSH Patent 公共案件层阶段 0 工作记录

日期：2026-12-20
分支：codex/patent-case-protocol
基线：master 的 2026-12-20 基线（完整标识见外部归档 revisions.txt）

本记录登记阶段 0 证据和先行的协议与本机存储工作，不表示完整维护、同步或受管模式已经实现。依据为实施方案 V0.1 和任务、检查清单修订版。

## 已完成

- 从当前 master 建立独立分支 codex/patent-case-protocol。
- 记录主线和撰写分支基线，保存撰写工作树当前提交及未提交改动。
- 生成主线专利源码的直接写入、制品写入、模型和网络调用候选清单。
- 建立 D01 至 D49 的决定—验证方式追踪表。
- 核对工具管道、Agent 循环和 LLM 运行时的现有扩展点，确认 llm/stream 负责路由和包装，最终策略准入放在固定路由后的终端适配器流分派前；模型解析与适配器准备可能已执行。
- 实现通用 LLM 终端串行准入原型及 Agent 重试测试；专利策略插件尚未接入。
- 通用原型通过完整类型检查、857 项 LLM 与 Agent loop 测试、lint、31 项文档门禁和 11 项构建门禁。
- 在真实 macOS iCloud Drive 目录完成仅含虚构内容的文件协调、回读、重命名、目录内硬链接创建（源与目标 inode 相同且回读一致）和清理探针；确认上传状态不能由 uploading=false 推断，两台设备间硬链接关系的传播仍未验证。
- 使用真实 ToolRuntime 与 tools/pre-execute 验证通用文件写入和网络调用的调用前拒绝、外部变更标记与清洁调用放行。
- 提出案件包格式版本 1：不可变文件、内容寻址记录、提交、设备本地状态、操作上下文和备份边界；提案仍是 proposed，尚未据此创建持久化文件布局。
- 完成历史案件只读扫描与匿名逐案接管预览：纳入约 5.79 GB / 31,181 文件、排除约 6.14 GB / 22,653 文件，按内容去重约 5.15 GB；175 个候选根、3,451 个未归案文件、1,629 条现行结构记录和未定位引用均已量化。三次运行中冷缓存约 9.28 秒、暖缓存约 3.5 秒、峰值 RSS 约 52 MiB，稳定目录下计数一致。
- 完成静态写入与限制执行面签收：77 个源码或集成面全部归类，直接写入、间接存储、模型、网络和交付门禁均映射到适配、守卫、拒绝或非案件状态；出现未分类项会失败。
- 完成撰写分支逐文件迁移签收：19 个宿主源码、32 个客户端源码和 7 份 ADR 全部归类；旧未提交检查点已保存在外部归档，分支现已在更新 Tip 上提交且干净。
- 建立 `@deepseek-ai/dsh-patent-case` 纯协议服务和公共接口：实现 RFC 8785 规范 JSON、严格 JSON 解析、十类公共记录与领域记录校验、内容摘要，以及提交、内容、资源头部、候选、决定、整合证据、限制和操作意图的内存投影。限制支持固定选择器、并发并集、继承和带授权引用的放宽；候选区分技术可用性与接受状态；并发决定保留分支，自动整合不能绕过另一头部的拒绝。专业整合要求实现/规则版本、准确版本摘要、限制代次、空条件和候选输出归属全部匹配后，独立声明或联合校验才能让 `merge`/`integrate` 变为可采用。90 项定向测试通过，包内源码覆盖率为 100%；当时尚未加入设备本地操作日志。
- 增加设备本地操作日志和宿主签发的 OperationContext：device.json 保存共享设备与操作者编号，操作意图和结果引用使用同步临时文件与不替换硬链接发布；同操作跨服务实例重放同一结果，不同请求或结果拒绝，上下文不能伪造、克隆或跨实例使用。总定向测试为 95 项，包内源码覆盖率为 100%。
- 增加内部不可变案件包存储：对象、记录和提交按摘要写入各自目录且不替换已有文件，临时文件留在设备根 staging；提交只有全量内存投影为 `ready` 后才最后发布，读取直接扫描案件包重建投影。当前总定向测试为 99 项，包内源码覆盖率为 100%。
- 把不可变案件包存储接入授权工作位置与 OperationContext：`Config.workspaces` 显式限定可写工作目录，本机首次写入把 Matter 锚定到唯一工作目录；初始化、对象、记录、提交和结果登记都校验当前宿主实例上下文与声明能力，候选必须匹配操作、请求摘要、限制代次和基准版本；提交发布与结果登记在同一 Matter 的设备本机短锁下串行复核，已有不同结果时拒绝；POSIX 使用内核文件锁并在进程死亡后释放，Windows 写入锁失败关闭。
- 增加可读文件物化、设备本地绑定和外部修改候选：只为已就绪提交中的准确版本写入新文件，不覆盖已有文件或已修改的绑定；绑定保存案件、资源、版本、工作目录相对路径和摘要；读取视图区分待物化、已物化、外部修改、缺失和不可读；外部修改字节可经新的操作登记为基于原版本的不可变候选，同一操作重放返回同一候选。总定向测试为 124 项，包内源码覆盖率为 100%。
- 增加可重建的 SQLite 派生索引：`catalog.sqlite` 保存案件源摘要、投影能力集合、资源与头部、提交、候选和内容状态，只由案件包投影填充；读取使用一致事务，能力集合不同时不复用缓存，重建由独立 Matter 锁串行化且不阻塞包提交。删除数据库后可从不可变记录完整重建，篡改索引行不改变 `readCaseProjection` 或提交校验，重新索引后恢复。总定向测试为 131 项，包内源码覆盖率为 100%。
- 增加完整案件备份与隔离恢复：导出前验证无非预期条目、记录路径类型和规范摘要、bootstrap 与案件 Matter 一致、全部协议记录引用闭合、非清除对象、被引用内容及所有提交就绪，并拒绝写入任何已配置案件包目录树；备份先写案件包文件，最后写逐文件摘要和长度清单。校验会重新核对备份目录、清单和包完整性；恢复拒绝符号链接逃逸，只写入获授权工作目录下的独立 `_patent-case/restores/` 目录，不激活或覆盖活动案件。总定向测试为 138 项，包内源码覆盖率为 100%。
- 冻结 T1B-5 服务接口与错误分类：`ctx.patentCase` 不再暴露任意记录写入，只提供规范查询、精确修订字节读取、授权后案件发现、操作上下文、备份、物化和状态查询；底层写入、提交和结果登记移入仅宿主可用的 `CaseHostWriter`（`createCaseHostWriter(ctx.patentCase)`）。未在本机锚定却已有文件的案件包拒绝初始化，未锚定案件拒绝继续写入，均返回 `CASE_NOT_ADOPTED`；`listAuthorizedCases`、`listCaseRevisions`、`readCaseRevision` 支持按 Matter/Resource/Revision 稳定标识读取并区分等待、损坏、清除、未提交和不支持能力。远端调用从 `ctx.invocation` 取得可信主体，非所有者调用必须由 `registerAccessAuthorizer` 逐案放行，否则返回 `AUTHORIZATION_DENIED`；新增 `AUTHENTICATION_REQUIRED`、`CASE_NOT_ADOPTED`、`CASE_READ_ONLY` 和 `TOOL_NOT_ADAPTED` 错误码并纳入投影分类。总定向测试为 143 项，包内源码覆盖率为 100%，宿主全仓 TypeScript 编译与包内 lint 通过。
- 并行落地 T1C-1/T1C-2 基础、T1D-1 与 T1F-1：`patent-case` 增加授权只读 `readCaseObject`，并将服务入口与纯协议/宿主写入拆为包根、`/protocol` 与 `/host` 子路径；`patent-workflow/artifacts` 新增无路径 `ScopedArtifactStore` 与 legacy 适配器（API 版本升至 8）；新建 `patent-case-tools` 提供逐调用 `CaseToolScope`、受管制品存储、精确对象读取与候选登记，修复已登记候选重放时未核对新增制品/选项的问题；制图工作台新增 `mode: 'managed'` 与只读受管来源，以 `patent.figure.workbench` 资源的唯一提交头部为当前投影，连续提交沿头部前进，真正分叉失败关闭，缺授权/缺服务不回退 `caseRoot`；新建 `patent-case-adoption` 完成旧案只读发现、日志/旧索引线索解析、案内去重空间估算与匿名接管预览。四包定向测试共 71 文件 802 项通过（`patent-case` 144、`patent-case-tools` 15、`patent-case-adoption` 22、`patent-workbench` 69 等），包内源码覆盖率均 100%；宿主编译、全仓 lint、文档门禁与 11 项构建门禁通过。
- 落地 T1C-3/T1C-4 的正式执行层：新建 `patent-case-policy`，以持久会话绑定读取当前案件限制，在终端 `llm/request-admission` 覆盖主对话、压缩、会话标题和直接绑定调用；实例化 `pre-execute → guard → execute` 保护已解析真实路径的普通文件工具，`apply_patch` 检查全部目标和移动目标，包内路径和未适配工具失败关闭，普通工作区写入只登记 `patent-case/external-change`。DeepSeek 适配器在每次上传重试和过期文件替换请求前重新调用同一终端准入，拒绝或监听器异常均以 `REQUEST_BLOCKED` 阻止物理重试。`patent-case-policy` 31 项集成测试通过且包内源码四项覆盖率 100%；正式 Web 预设挂载隔离的 `patentCasePolicy`，共享 `ctx.patentCase` 的工作目录配置。联合 LLM、DeepSeek、Agent 主请求、策略包与正式预设定向测试 43 文件 1140 项通过；全仓 lint、5 面 typecheck、31 项文档门禁与 11 项构建门禁通过。
- 完成 T1F-2 的受管制图修订基础：`ManagedWorkbenchRevisionWriter` 把受限补丁拆为纯计划、暂存、候选登记、公共提交、物化与重放；`applyAnnotationPatch` 与 `approveRevision` 经逐调用 `CaseToolScope` 写入几何、SVG、影子/已审批 artifact 和 `figure-semantic` receipt，提交不可变资源修订并在 `04-撰写/figure-sources/<figureId>/` 创建新可读文件，不写旧 `artifacts/` 或 `figure-sources/current/`。`verify_patent_figure` 与 `record_figure_review` 增加宿主可注入的逐调用受管 scope，图面验收、复核 receipt、`figure-delivery` 回填与 `filing-formal` 凭据均只经 `CaseToolScope.artifacts` 写入并登记候选；`createScopedFigureDeliveryRecorder` 追加受管交付链，`createScopedAcceptanceArtifactReader` 与 `readManagedFigureSource` 按准确引用校验验收、artifact 与案件对象来源。受管写入拒绝 `acceptance_out` 与 legacy v1 验收输入，复用同一请求 ID 的冲突、旧版本、缺失候选/制品、多提交头与取消均失败关闭。`patent-workbench` 全部测试、`patent-tools` 相关图面工具测试、`patent-case-tools` 与 `patent-workflow` 验收读取测试共 21 文件 287 项通过，改动文件四项覆盖率 100%，全仓 typecheck、lint、31 项文档门禁与 11 项构建门禁通过；README 与中文版同步。
- 完成 T1F-3 的客户端稳定身份与恢复提示：`ui-patent-workbench` 以 `caseId`（受管模式为 MatterId、legacy 仅作兼容键）、`figureId`、`artifactRef`、`artifactDigest`、SVG 与语义摘要构造缓存和命令键；快照/版本列表在切换案件、图或版本时按稳定键立即隔离旧数据，迟到响应与旧修订命令不会覆盖当前选择。`remote-api` 与修订结果保留 `WorkbenchError.details`，将 `SERVICE_UNAVAILABLE`、授权拒绝、`CASE_NOT_ADOPTED`、`CONTENT_WAITING`、`FORMAT_UNSUPPORTED` 与 `TOOL_NOT_ADAPTED` 映射到八种语言的独立恢复提示。客户端 6 个测试文件 57 项通过，改动文件四项覆盖率 100%，窄屏、取消、重试和旧案件切换回归保持通过；README 与中文版同步。
- 完成 T1C-3/T1F 的受管工具执行接线：`patent-case-policy` 从会话持久绑定、稳定 MatterId、调用 ID、动作、当前限制代次与 `patent.figure.workbench` 当前唯一资源版本生成确定性操作；Matter 形式的案件 ID 可在唯一受管目录中自动绑定会话，缺失、重复或有分支的目标资源失败关闭。`verify_patent_figure` 与 `record_figure_review` 只在策略挂载时声明为受管工具，逐调用取得 `CaseToolScope`；每次制品、对象和候选操作前重新检查会话绑定、限制代次、限制规则、取消和策略服务，`verify_patent_figure` 的 receipt 校验也绑定到受管制品端口。`patent-case-tools` 在每次作用域读写与候选发布前核对限制代次，变化时返回 `RESTRICTION_CHANGED`。新增正式组合接线与真实策略/案件集成测试；相关 23 个测试文件 368 项通过，策略、作用域适配与接线四个核心执行文件四项覆盖率 100%，`verify/review/wiring` 的新增路径均由集成测试覆盖；宿主聚合编译、全仓 lint、31 项文档门禁、11 项构建门禁、2 项构建检查与包依赖校验通过。
- 完成 T1D-2 的确认后旧案接管提交：`patent-case-adoption` 新增 `adoptLegacyCandidate`，复核确认的匿名预览指纹和每个源文件准确字节后，把单个候选写成新的不可变案件包。接管提交只从用户确认的项目提示建立项目归属和项目级资源，未确认提示保持共享，所有候选之外的未归属文件不纳入；原文件只读、不改名、不移动。每个文件建立资源、修订和 `patent.adoption.file` 快照记录，案内相同字节共享对象但保留独立资源；`_matter-log.md` 与旧 `artifacts/index.json` 保存为非权威 `patent.adoption.legacy-clue` 记录，不生成候选或决定。同一 `operationId` 重放返回同一提交，`CaseInitializationLock` 串行化同设备确认初始化，另一操作或另一初始化记录不会自动并入。新增 13 项接管测试与 2 项初始化锁测试，`patent-case-adoption` 与 `case-lock.ts` 源码四项覆盖率 100%。
- 完成 T1D-2 的只读引用与容量统计：`patent-case` 新增 `readCaseStorageStats`，从同一次案件包快照与能力投影报告 bootstrap、记录、提交和对象文件数及字节数，非预期条目，记录有效、不支持与无效数量，内容可用、等待、损坏与清除状态，已存储的已引用与未引用对象及未引用摘要。统计不改写文件，不把未引用对象标为可自动删除；无效和需其他能力的记录仍按状态计数。`patent-case` 18 个测试文件 148 项通过，`case-storage.ts` 与新增公共入口四项覆盖率 100%，中英文 README 与格式说明已同步。
- 完成 T1D-2 的崩溃遗留暂存清理：`patent-case` 新增 `cleanupCaseStaging`，设备本地发布临时文件在平台支持内核文件锁时持有排他租约，清理器只删除可取得该锁的租约命名临时文件，仍被活动写入持有的文件报告为活动并保留；旧格式 `.tmp`、非文件条目、其他名称、操作意图、共享案件包未提交对象、索引、备份与清除记录不参与清理，平台缺少内核租约时以 `SERVICE_UNAVAILABLE` 失败关闭。真实子进程持锁与强制终止用例验证了活动文件保留及崩溃释放后可清理。`patent-case` 与 `patent-case-adoption` 27 个测试文件 191 项通过；`case-staging.ts`、`staging-lease.ts`、`immutable-file.ts` 与公共入口四项覆盖率 100%，中英文 README 与格式说明已同步。
- 完成 T1D-2 的重复初始化主记录选择与备份激活：`patent-case` 新增 `listCaseBootstraps`、`selectPrimaryBootstrap` 与 `activateCasePackageBackup`。多份 bootstrap 全部保留，首次明确选择只写入设备本地 `bindings/bootstraps/<matterId>.json`；存在多份有效 bootstrap 而本机尚未选择匹配主记录时，包写入、物化与外部修改登记以 `WORKSPACE_CONFLICT` 失败关闭，读取仍可用于核对；`adoptLegacyCandidate` 只在所选主记录匹配本次接管操作与证据指纹时继续。备份激活在按 Matter 的初始化锁内复核备份，拒绝覆盖锚定到其他工作目录或内容不同的既有案件包，先暂存并重新校验副本，再移入活动包目录并最后写入锚点；相同内容的未锚定包可恢复中断接管，相同内容的已活动包幂等返回，备份自带的不可变清除记录不会套用到既有活动案件。`patent-case`、`patent-case-adoption` 与 `patent-case-policy` 相关 41 个测试文件 338 项通过（含新增主记录选择和备份激活测试）；`bootstrap-selection.ts`、`case-activation.ts`、`case-backup.ts`、`local-case-store.ts`、`adopt.ts` 与公共入口四项覆盖率 100%，中英文 README 与格式说明已同步。
- 完成 T1B-3 的外部重命名、移动、复制和删除绑定协调：`materializeCaseRevision` 在设备本地绑定中记录仅用于本机关联的设备、inode 与创建时间戳身份；`reconcileCaseMaterializations` 在按 Matter 的本机短锁内读取获授权工作目录，不跟随符号链接、不进入 `_patent-case`。只有恰好一个未绑定普通文件同时匹配缺失绑定的文件身份和准确已提交摘要时，才在移动后的路径追加新的不可变绑定并记录 `continuedFrom`，旧绑定、可读文件字节和案件包快照均不改变。复制件保持未关联；原文件缺失时，摘要相同但身份不同的未绑定文件报告为 `possible-copy`。多个身份匹配、目标路径已绑定另一版本、匹配身份内容已改变，以及缺少可用身份的旧绑定报告为待确认；没有任何候选的缺失文件报告为 `deleted`。协调不按名称、时间或内容相似度替换资源，不自动创建候选，也不覆盖已有文件。`patent-case-policy` 的文件自动绑定只使用当前存在的物化绑定，不匹配缺失或不可读的历史绑定。`patent-case`、`patent-case-adoption`、`patent-case-policy`、`patent-case-tools` 与 `patent-workbench` 相关 41 个测试文件 348 项通过；变动的 `materialization.ts`、`materialization-coordination.ts`、`runtime.ts`、公共入口与策略源码四项覆盖率 100%，中英文 README 与格式说明已同步。
- 完成 T1B-4 的维护分类、明确隔离与清除：`readCaseMaintenance` 在同一案件包快照和能力投影上区分被引用、已清除、未引用和损坏对象，并叠加设备本地预留与恢复副本状态；案件包含当前宿主不支持、无效或存在安全问题的记录时，分类、隔离和清除都失败关闭。`putCaseObject` 在对象发布前把操作与摘要写入设备本地不可变预留；只有该操作记录了有效且就绪的候选或提交结果，预留才释放，缺失、损坏、文件名不匹配或指向未就绪记录的本地结果都继续保护对象，已释放记录也不会自动清理。`quarantineCaseObjects` 只复制明确选择、未被引用、摘要匹配且没有活动预留的对象到设备本地恢复区，共享案件包不变。`clearCaseObjects` 要求明确清除编号、摘要、原因和生效时间，先保留经过核验的本机恢复副本，再发布不可变 `case.clearing` 记录，最后只移除准确的普通案件文件；活动预留、对象缺失、无法核验的损坏字节、冲突编号以及被替换的符号链接或目录均失败关闭。相同操作和请求可完成清除记录发布后的中断，清除记录已存在时旧对象再次出现仍不会恢复为可用内容；清除不声称远程抹除。`patent-case`、`patent-case-adoption`、`patent-case-policy`、`patent-case-tools` 与 `patent-workbench` 相关 42 个测试文件 363 项通过；`case-maintenance.ts`、`local-operations.ts`、`runtime.ts` 与公共入口四项覆盖率 100%，中英文 README、格式说明、组 README 与生成的 Cordis 目录已同步。

- 完成 T1E-1 的完整交换、跨用户交接与同 ID 回传隔离：新增 `inspectCaseExchange`、`exportCaseExchange`、`receiveCaseExchange` 与 `createIndependentCaseFromExchange`。完整导出包可在没有原工作目录、设备锁、缓存、恢复副本或密钥授权的新安装中按原 MatterId 接收，保留全部不可变资源和提交并只建立当前设备的工作目录锚点；随后由本机设备身份和共同父版本继续提交。内容相同的已锚定案件返回 `existing`，未锚定但内容相同的活动目录可完成锚定恢复；本机已有同 Matter 锚点、同 ID 案件包或其他活动位置冲突时，来件只写入 `_patent-case/exchanges/<matterId>-<sourceDigest>/` 并保持现有活动案件不变，不产生第二处写权限，也不自动合并。待核对副本可通过只读投影查看来源并由显式导出复制。另建独立案件必须由宿主为新 MatterId 签发上下文，保留全部非 bootstrap 文件，把旧初始化替换为一条带本机设备与操作者来源的 `imported` bootstrap，记录原 MatterId 和原交换包摘要；现有提交若直接引用将被替换的 bootstrap，则拒绝另建。未知必需能力、缺失初始化、无效安全记录、损坏或不完整包及不安全隔离路径均在锚定前失败关闭。`patent-case` 23 个测试文件 201 项通过，包内源码四项覆盖率 100%；`patent-case-adoption`、`patent-case-policy`、`patent-case-tools` 与 `patent-workbench` 21 个测试文件 172 项通过；全仓类型检查、lint、11 项构建门禁、31 项文档门禁、技术债计数与生成的 Cordis 目录检查通过。中英文 README、格式说明、组 README 与阶段记录已同步。

## 下一步

- T1E-1 的完整交换、跨用户交接与同 ID 回传隔离已完成；下一步完成 Windows 写入锁，再实现 macOS iCloud 适配。
- 将真实双 Mac 的顺序传播、同版本离线分叉和决定回传移到阶段 3 的 managed-synced 启用门槛；本机协议测试不等待这些平台场景。

## iCloud 范围的简化

iCloud 负责普通文件传输，DSH Patent 不另建云端服务或同步协议。文件规则保持三条：已经提交的文件不原地覆盖；提交记录引用准确内容和父版本；记录或内容不完整时不把版本显示为可用。

本地合成测试先覆盖内容晚到、内容缺失、摘要错误、同稿分支和不同稿整合。真实双 Mac 在启用 iCloud 写入前完成三项：A 保存后 B 收到并继续保存，随后 A 收到；两端离线从同一版本修改后两个分支都保留；用户选择或合并后另一端收到相同决定。退出账号、空间不足、目录移动、按需下载和 Windows 文件提供程序不阻塞本地协议或基本同步，在本地故障测试、实际试用或后续平台支持时补充验证。
