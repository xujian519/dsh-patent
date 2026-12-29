---
description: "面向 DSH Patent 正式入口的可移植案件协议：不可变记录、确定性投影、操作日志、案件包存储、可读文件物化、可重建本机索引、完整备份恢复与带回传隔离的跨用户交换。"
kind: "package-reference"
---

# @deepseek-ai/dsh-patent-case

[English](README.md) | 中文

## 概述

本包定义 DSH Patent 各正式入口可以安全视为已提交案件版本的内容。它校验格式版本 1 记录、计算内容摘要、投影不可变观察结果，并拥有设备本地的操作日志。它提供不可变案件存储、可读文件绑定、可重建 SQLite 索引、存储维护、完整备份、备份激活与案件包交换。案件包使用由普通文件夹传输的不可变文件；交换保留共同历史、明确另建独立案件，并隔离同 Matter 冲突回传。

## 目录

- [服务接口](#service-surface)
- [macOS iCloud 文件访问](#macos-icloud-file-access)
- [协议行为](#protocol-behavior)
- [设备本地操作日志](#device-local-operation-journal)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

<a id="service-surface"></a>
## 服务接口

默认导出是挂载在 `ctx.patentCase` 的 Cordis Host 服务，包根入口只加载该服务。协议辅助函数从 `@deepseek-ai/dsh-patent-case/protocol` 导出（`canonicalizeJson`、`parseCaseJson`、`newEntityId`、`contentDigest`、`canonicalDigest`、`recordDigest`、`validateRecord`、`projectPatentCase`、`validateOperationIntent`、`resolveOperationIntent`、`evaluateRestrictions`、`Config`、`resolvePatentCaseConfig`、`resolveWorkspaceRoot` 和 `workspaceIdentityKey`，另有 `PatentCaseProtocolError` 与协议类型）。`resolveWorkspaceRoot` 会读取文件系统以解析存在的祖先目录，`workspaceIdentityKey` 则按平台规则折叠该根目录的身份，因此该子路径并非完全无副作用；该子路径还导出 `indexCaseProjection`、`CaseProjectionIndex`、`isLegacyWorkspaceMode`、`isManagedLocalWorkspaceMode`、`LEGACY_WORKSPACE_MODE` 与 `MANAGED_LOCAL_WORKSPACE_MODE`；仅宿主可用的子路径 `@deepseek-ai/dsh-patent-case/host` 导出写入工厂 `createCaseHostWriter`、供受信任确认初始化流程使用的 `CaseInitializationLock`、供受信任宿主流程使用的 macOS 传输适配器，以及提供程序冲突校验与隔离辅助函数。`projectPatentCase` 接收带 JSON 文本的记录文件、已观察内容字节和支持的能力名，再按稳定顺序返回记录、内容、提交、资源、候选、决定和限制状态。

`Config.workspaces` 显式列出允许包含 `_patent-case/packages` 的本地工作目录；服务不自动发现目录。`Config.exportRoots` 列出可接收备份与交换导出的父目录；省略或为空时默认使用解析后的 `workspaces`。`readWorkspaceMode(workspaceRoot)` 在本机尚未记录明确确认时返回 `legacy`，`activateManagedLocalWorkspace(workspaceRoot)` 先取得工作目录模式写入屏障，再把确认一次发布到 `bindings/workspace-modes/`，使使用同一设备根的 Desktop 与受控回环 Web 进程共享选择。这里只能激活 `managed-local`；`managed-synced` 仍要在独立宿主门槛实现后开放。`LEGACY_WORKSPACE_MODE`、`MANAGED_LOCAL_WORKSPACE_MODE`、`isLegacyWorkspaceMode` 与 `isManagedLocalWorkspaceMode` 统一存储模式词汇与判断。`listAuthorizedCases(workspaceRoot)` 在核对工作目录锚点后列出调用者可见的真实案件包目录。`indexCaseProjection(projection)` 为一份投影快照返回提供记录、版本与领域类型资源查询的 `CaseProjectionIndex`。`readCaseProjection`、`listCaseRevisions` 和 `readCaseRevision` 直接从案件包文件读取权威状态；`readCaseRevision` 返回准确的已提交字节和元数据，或稳定失败类别（`CONTENT_WAITING`、`CONTENT_CORRUPT`、`CONTENT_CLEARED`、`DEPENDENCY_STALE`、`FORMAT_UNSUPPORTED`、`RECORD_INVALID` 或 `REFERENCE_MISSING`）。`readCaseObject(workspaceRoot, matterId, digest, options?)` 按内容摘要校验并返回准确的不可变对象字节，包括仅被未提交候选或证据记录引用的对象。`readCaseStorageStats(workspaceRoot, matterId, options?)` 从同一案件包快照与能力投影报告文件、字节、记录状态和内容引用总计，不写入文件。`readCaseMaintenance(workspaceRoot, matterId, options?)` 把已存储对象分为被引用、已清除、未引用和损坏，报告历史与活动操作保护并检查本机恢复副本，不写入文件。`quarantineCaseObjects(workspaceRoot, matterId, objectDigests, options?)` 把明确选择的未引用准确对象复制到设备本地恢复区，共享案件包文件保持不变。`clearCaseObjects(context, workspaceRoot, input, options?)` 校验每个选中的已存储对象与活动预留，保留本机恢复副本，先发布一份不可变 `case.clearing` 记录，再只移除准确的普通案件文件；相同操作和请求重试幂等。`listCaseBootstraps(workspaceRoot, matterId, options?)` 返回每一条有效 bootstrap 记录的来源信息及本机选择的主记录；`selectPrimaryBootstrap(workspaceRoot, matterId, bootstrapId, options?)` 在不修改案件包的前提下，把首次明确选择记录到 `bindings/bootstraps/<matterId>.json`。案件包包含多份有效 bootstrap 而本机尚无匹配的主记录选择时，包写入、物化与外部修改登记以 `WORKSPACE_CONFLICT` 失败关闭；读取仍可供人工核对。`cleanupCaseStaging()` 删除设备本地暂存中能够由内核租约证明已无活动写入者的临时文件；仍持有租约的文件、未识别条目、操作意图、对象预留、恢复副本、共享案件包对象、索引、备份与清除记录保持不动。`beginOperation` 签发实例私有的 `OperationContext`，`readOperationResult` 读取已保存的结果引用。远端调用从 `ctx.invocation` 取得调用者身份；本机调用者和所有者使用已配置工作目录，非所有者主体必须由通过 `registerAccessAuthorizer` 注册的授权器逐案放行，否则案件操作返回 `AUTHORIZATION_DENIED`。`assertCaseAccess(workspaceRoot, matterId, capability)` 为执行案件包读写之外本机副作用的其他宿主服务提供同一套已配置工作目录与逐案能力检查。`CaseAccessCapability` 包含 `read`、`write` 与 `export`；案件包与交换导出请求 `export` 能力。


`Config.maxObjectBytes`、`Config.maxRecordBytes`、`Config.maxSnapshotBytes` 与 `Config.maxSnapshotEntries` 为单个对象、单条记录、单次快照字节数和快照条目数设置显式预算（默认分别为 64 MiB、4 MiB、256 MiB 与 10000），非正数会在配置校验时失败。对象与记录写入在复制或发布前拒绝超限输入；快照读取、初始化记录发现、备份、交换与激活都会把配置的单文件提示传给文件系统适配器，拒绝实际字节超过预算的文件，并拒绝超过总字节或条目预算的快照。

任意案件包写入不再放在 `ctx.patentCase` 上，而由 `createCaseHostWriter(ctx.patentCase)` 返回的仅宿主可用 `CaseHostWriter` 提供：`initializeCasePackage`、`putCaseObject`、`putCaseRecord`、`registerCaseCandidate`、`publishCaseCommit`、`recordOperationResult`、`recordCaseOperationResult`、`withLegacyWorkspaceWrite` 和 `withCaseWriteTransaction`。这些方法同时要求已授权工作目录和由同一服务实例签发、匹配案件与操作的上下文；`initializeCasePackage` 和 `putCaseRecord` 拒绝 `requires` 能力未包含在 `options.capabilities` 中的记录，候选记录还必须匹配上下文的请求摘要、限制代次和声明的基准版本。`registerCaseCandidate` 在案件写锁内构造或恢复同一操作唯一的候选；若候选文件已发布但结果引用尚未登记就发生崩溃，重试会恢复该候选而不新增第二份。对于 `case.validation` 记录，`putCaseRecord` 在同一 Matter 写锁内核对 `validationId`：同一编号且校验正文相同时返回已有记录摘要，同一编号对应不同正文时以 `RECORD_INVALID` 拒绝。`withLegacyWorkspaceWrite` 在工作目录模式屏障内运行旧式写入，并在取得屏障后复核工作目录仍为 `legacy`。`withCaseWriteTransaction` 在受信任宿主回调读取当前案件状态、执行同一案件的多次写入并发布提交期间持续持有案件写锁；嵌套写入复用已持有的锁。写入器还提供 `readCaseFileConflicts`、`captureCaseFileConflict` 和 `quarantineCaseFileConflictAnomalies`，接收宿主显式提供的 `CaseFileConflictFileSystem`：按当前绑定分类，只登记该适配器刚刚报告的冲突来源，并把明确选择的案件包异常复制到设备本地隔离区而不修改共享案件包。未在本机锚定却已有文件的案件包不能直接初始化，未锚定案件也不能继续写入，二者都以 `CASE_NOT_ADOPTED` 拒绝；初始化不存在或空的案件包会取得工作目录锚点。`rebuildCaseIndex` 从锚定案件包重建设备级 SQLite 索引，`readCaseIndex` 只返回与当前 `options.capabilities` 相同的缓存，缺失或能力集合不同时返回 `undefined`。`exportCasePackage`、`verifyCaseBackup` 和 `restoreCasePackageBackup` 完整复制并校验案件包，只恢复到获授权工作目录的独立 `_patent-case/restores/` 目录。`activateCasePackageBackup` 在初始化锁内把已校验备份或隔离恢复目录接管为活动案件包并建立本机工作目录锚点。`inspectCaseExchange`、`exportCaseExchange`、`receiveCaseExchange` 和 `createIndependentCaseFromExchange` 检查、复制、接收或明确重建身份一份完整导出案件包，不覆盖或合并既有案件。`materializeCaseRevision` 要求操作上下文的项目与资源归属一致，并建立本机可读文件绑定；`captureCaseExternalChange` 也建立本机可读文件绑定；`reconcileCaseMaterializations` 记录具有唯一证据的本机绑定延续并返回删除、复制和歧义观察；`readCaseMaterializations` 报告已提交头部、待物化版本和观察到的外部文件状态。

<a id="macos-icloud-file-access"></a>
## macOS iCloud 文件访问

`MacOsIcloudFileSystem` 为 macOS 上一个用户选择的现有 iCloud Drive 案件根提供协调文件访问。读取和不可变案件发布使用 `NSFileCoordinator`；完整临时文件留在同步根之外的设备本地暂存，发布仍通过 `_patent-case/packages/<matterId>` 下的不替换硬链接完成。适配器记录所选根目录的设备与 inode 身份，并在每次访问共享路径前核对；根目录被移动、替换、改为符号链接或无法检查时失败关闭，不在旧路径重建目录。适配器拒绝所选根之外的路径，以及除 `_patent-case/packages` 之外的其他 `_patent-case` 子树，因此 SQLite、锁、授权、操作意图、恢复副本、隔离恢复和待核对交换不能经它进出 iCloud。

`inspectTransfer` 把提供程序事实报告为 `local-only`、下载状态、`ready-locally`、上传提示、`conflict` 或 `unknown`，并始终附带 `remoteAvailability: 'unconfirmed'`。`system-reported-uploaded` 只表示本机提供程序报告上传完成，不证明另一台设备已收到或已提交文件。`requestDownload` 请求 macOS 获取当前项目，并把已接受的请求与后续内容校验分开报告。宿主可以显式使用该适配器；它不会开放 `managed-synced`，官方运行时在单独的正式模式门槛接入前继续使用本机后端。

`readFile` 在提供程序报告未解决冲突，或对 iCloud 项目无法确认冲突状态时，以 `WORKSPACE_CONFLICT` 拒绝读取，并在文件协调访问内再次核对，不会接受当前恰好留在本机的任一副本。只有 iCloud 项目的下载状态为当前时才返回字节；未下载、已过期或状态未知时以 `CONTENT_WAITING` 拒绝，并在协调读取内再次核对。退出账号后本地文件仍可读取，但 `remoteAvailability` 保持 `unconfirmed`。案件包读取跳过暂不可下载的记录和对象，使投影把依赖的提交与内容报告为等待，而不是让整个案件包读取失败。发布失败（含 `ENOSPC`）既不留下目标文件，也不留下暂存临时文件。`listFileConflicts` 只对指定的原路径查询 Foundation 的 `NSFileVersion.unresolvedConflictVersionsOfItemAtURL:`。所选根内的副本报告为 `workspace-relative` 来源；根外的系统管理版本报告为不透明的当前适配器 `provider-version` 句柄，`readFileConflict` 读取前会再次向提供程序核对。宿主辅助函数只分类这些明确观察：`classifyCaseFileConflicts` 把可重建的 `_matter-log.md` 冲突映射为忽略并重建，把 `_patent-case` 内路径映射为隔离，并仅把普通文件关联到唯一的准确绑定；名称相似但未绑定的文件仍保持待确认。`captureCaseFileConflict` 按未改变的绑定把提供程序版本或副本登记为候选，通过所给适配器写入案件包，且绝不修改绑定文件；`captureCaseExternalChange` 保留可选的 `observedRelativePath`，供宿主明确提供工作目录内的冲突副本。`quarantineCaseFileConflictAnomalies` 把明确选择的冲突来源案件包字节保存到设备本地隔离区，不从共享案件包删除它们。`listCasePackageAnomalies` 与 `quarantineCasePackageAnomalies` 继续处理已核验快照中的非规范案件包文件。

<a id="protocol-behavior"></a>
## 协议行为

- 记录使用 `schemaVersion: 1`、随机 128 位实体标识，以及由 RFC 8785 规范 JSON 派生的 SHA-256 记录名。严格解析拒绝重复解码键、重复内容身份、非法 UTF-16 标量字符串、非有限数值、访问器、稀疏槽位和循环引用。校验内存中或接收到的记录会应用相同正文规则：领域记录 body 必须为可无损表示的普通 JSON 对象，拒绝数组、非普通原型、循环引用、非有限数值与非数据属性，保留自有 `__proto__` 数据键，并拒绝超过 256 层的嵌套，所有失败都以 `RECORD_INVALID` 报告。
- 内容以准确字节的 SHA-256 寻址。投影区分 `available`、`waiting`、`corrupt` 和 `cleared`；清除记录优先于之后重新出现的字节。
- 只有提交记录、声明的父提交、引用记录、资源定义、版本谱系和未清除的必需内容都齐全且有效时，提交才变为 `ready`。被引用的候选或校验记录必须使用与提交相同的限制代次，提交也不能要求尚未来到的代次；缺失数据保持 `waiting`，损坏内容变为 `blocked`，不支持的必需能力变为 `unsupported`。提交发布还会在 Matter 锁内比较案件当前限制代次，因此限制更新前开始的操作不能发布新一份旧代次提交。
- 授权案件包写入把准确对象和记录不替换地写入 `_patent-case/packages/<matter-id>`，只有全量投影为 `ready` 后才最后发布提交记录，并通过扫描不可变文件重建状态，不依赖共享索引或 SQLite 目录。设备私有暂存位于设备根 `staging/patent-case`，不会进入案件包；由于发布使用不替换硬链接，暂存目录与工作目录必须位于同一文件系统，跨文件系统发布会以 `SERVICE_UNAVAILABLE` 失败关闭。原生案件包读写都会在触碰字节前拒绝位于 `_patent-case`、`packages` 或 Matter 目录上的符号链接；记录目录只能包含该目录名对应类型的记录，放错目录的有效记录会使活动读取以 `RECORD_INVALID` 失败，而不会进入投影。`publishCaseCommit` 会以 `RECORD_INVALID` 拒绝包含非预期条目或非常规路径的案件包。
- 记录发布、候选登记、提交发布、对象发布、结果登记、隔离和清除在同一 Matter 的设备本机短锁下串行执行。`withCaseWriteTransaction` 可以针对一项获授权操作在多次此类调用期间持有该锁；回调必须在验证和写入前重新读取当前案件状态，并且只有通过该事务上下文对同一 Matter 发起的写入会复用锁。发布对象前，`putCaseObject` 先写一份不可变操作与摘要预留。确认的包初始化还可以在整个写入与发布序列期间持有位于 `locks/cases/<matterId>.init.lock` 的 `CaseInitializationLock`；这把独立锁不替代短案件锁。旧式工作目录写入与 `managed-local` 激活还使用独立的 `locks/cases/workspace-<workspaceHash>.mode.lock` 屏障，因此两者不能交错。POSIX 系统使用内核文件锁。Windows 先验证锁路径可访问，再以规范化且忽略大小写的路径派生当前登录会话内的单计数命名内核信号量。竞争返回 `CONCURRENT_WRITE`，关闭锁或持有进程退出时内核释放该锁。不同设备不共享这些锁，并发提交通过不可变父版本形成可发现分支。
- 初始化不存在或空的案件包会把 Matter 锚定到一个工作目录，锚点位于 `bindings/workspaces/<matterId>.json`。此后写入必须具有本机锚点（否则返回 `CASE_NOT_ADOPTED`），通过另一获授权工作目录读取或写入会以 `WORKSPACE_CONFLICT` 拒绝。锚点只留在本设备，不复制进可移植案件包。
- 多份 bootstrap 记录永不删除或合并。案件包包含多份有效 bootstrap 时，包写入、物化与外部修改登记必须先在本机 `bindings/bootstraps/<matterId>.json` 中有匹配的主记录选择，否则失败关闭；读取与 `listCaseBootstraps` 仍可用于核对。重复选择同一记录会幂等返回，选择另一条记录会因绑定只能写入一次而以 `WORKSPACE_CONFLICT` 拒绝。旧案接管只有在所选主记录与确认的接管请求一致时才会继续；否则失败关闭且不新增记录，确需另建案件时必须使用新的 `MatterId`。
- 宿主写入器上的 `initializeCasePackage` 和 `putCaseRecord` 接受调用宿主声明能够理解的记录能力，并拒绝声明其他必需能力的记录。候选还必须匹配当前操作的操作编号、请求摘要、限制代次和声明的基准版本；`registerCaseCandidate` 会恢复操作编号相同且内容兼容的已有候选，而不是再发布一份。
- 协议失败使用稳定代码，区分认证与授权（`AUTHENTICATION_REQUIRED`、`AUTHORIZATION_DENIED`）、未接管与只读状态（`CASE_NOT_ADOPTED`、`CASE_READ_ONLY`）、未适配工具（`TOOL_NOT_ADAPTED`）、版本过期（`REVISION_STALE`、`DEPENDENCY_STALE`）、内容等待、损坏或清除，以及策略拒绝（`POLICY_DENIED`）。
- 物化只接受已就绪提交包含且内容可用、摘要匹配的资源版本。它在新的工作目录相对路径创建完整文件而不替换已有文件，拒绝 `_patent-case`、路径越界和符号链接逃逸，并登记准确案件、资源、版本、路径和摘要的设备本地绑定，同时记录文件的 OS 本地设备、inode 与创建时间戳身份。发布与工作区文件读取从规范工作目录根开始，通过 no-follow 目录句柄（POSIX 上的 `openat`）逐段解析路径，将暂存的完整文件链接到目标位置而不替换已有条目，并在同一已打开文件描述符上读取字节与身份；符号链接、非目录路径段和不支持的平台都会失败关闭。新版本必须使用新路径，旧可读文件继续绑定旧版本。
- `readCaseMaterializations` 把每个已提交头部报告为 `pending`、`materialized`、`modified`、`missing` 或 `unreadable`。外部修改不会改变案件包快照，并会报告观察到的字节摘要与长度；`captureCaseExternalChange` 把这些字节写入案件包并登记一份基于所绑定版本的不可变候选，同一操作重试返回已保存候选。`reconcileCaseMaterializations` 仅在恰好一个未绑定文件同时匹配所记录的 OS 本地身份和准确已提交摘要时，在移动后的路径追加新的不可变本地绑定；新绑定记录 `continuedFrom`，旧绑定和可读文件字节保持不变。没有该身份的复制件保持未关联，原文件缺失时报告为 `possible-copy`。多个身份匹配、目标路径已绑定到另一版本、匹配身份的内容已改变，或旧绑定没有可用身份时，均报告为待确认。没有任何候选的缺失文件列入 `deleted`；任何协调结果都不改变案件包快照，也不自动创建候选。
- 设备根 `catalog.sqlite` 只保存从不可变案件包派生、可完整重建的查询索引：案件快照摘要、所用能力集合、资源与头部、提交、候选和内容状态。`sourceDigest` 对每个案件的包内相对文件路径及其准确字节计算摘要，所以即使记录或对象内容不变、只移动其路径，摘要也会变化；不同宿主只有在能力集合一致时才复用同一行结果。事件写入不依赖该缓存，删除或篡改索引不会改变 `readCaseProjection` 或提交校验。`rebuildCaseIndex` 在独立的按 Matter 索引锁内扫描并在事务中替换缓存行，不与包提交锁互相阻塞；`readCaseIndex` 在单个只读事务中返回内部一致的缓存，未显式重建或能力集合不同时返回 `undefined`。
- `exportCasePackage` 要求 `export` 能力，并在复制前解析目标的物理路径，拒绝配置的 `exportRoots`（省略或为空时为 `workspaces`）之外的目标、任何已配置 `_patent-case` 目录树内的目标与符号链接逃逸；同时核验案件包没有非预期条目、每条记录的路径类型与规范摘要一致、每个 bootstrap 与案件包 Matter 一致、全部协议记录引用闭合、每个非清除对象与摘要一致、被引用内容可用且每个提交均已就绪。随后它在新目录先写案件包文件、最后写包含逐文件摘要和长度的 `manifest.json`。缺少或损坏非清除内容会以 `BACKUP_INCOMPLETE` 失败；有效清除记录允许对象不存在。`verifyCaseBackup` 重新核对备份根目录、清单、精确文件集合和案件包完整性。`restoreCasePackageBackup` 先校验，拒绝经过符号链接或不是目录的 `_patent-case/restores` 路径段，再只写入获授权工作目录下全新的隔离恢复目录，不激活、不锚定也不覆盖活动案件。`activateCasePackageBackup` 在按 Matter 的初始化锁内重新核对来源，当案件已锚定到另一工作目录或目标位置存在不同案件包时拒绝接管；它先暂存并重新校验一份新副本，再移入 `_patent-case/packages/<matterId>`，最后写入工作目录锚点。内容相同的未锚定案件包可被重新锚定以完成中断的接管，内容相同的已活动案件返回 `existing`。备份自带的不可变清除记录仍是激活后案件包的一部分，不会被套用到另一个活动案件。
- `receiveCaseExchange` 在放入一个获授权工作目录前，核对完整导出案件包及接收宿主支持的能力。本机没有既有位置时，它保留原 MatterId、全部记录、资源、版本和提交不变并写入本机锚点；后续本机操作使用接收设备的身份和共同父历史。内容相同的已活动案件返回 `existing`。若本机已锚定该 Matter、已有同 ID 案件包，或无法接收为活动案件，则把完整来件复制到 `_patent-case/exchanges/<matterId>-<sourceDigest>`，不授予本机写权限，也不改变现有活动案件。`inspectCaseExchange` 和 `exportCaseExchange` 可查看或复制该待核对包而不激活它；`exportCaseExchange` 要求全局 `export` 能力，并采用相同的导出根与 `_patent-case` 目标限制。`createIndependentCaseFromExchange` 要求为新 MatterId 签发宿主上下文，原样保留全部非 bootstrap 历史，把旧 bootstrap 记录替换为一条带本机来源的 `imported` bootstrap，写明原 MatterId 和原案件包摘要，并且只锚定新案件。相同操作若在激活完成后、结果返回调用者之前中断，重试会校验既有独立案件包并返回 `existing` 和原 bootstrap 编号；对同一 Matter 使用另一操作仍构成冲突。同 Matter 回传永不自动合并。
- `readCaseStorageStats` 只读扫描一个已锚定案件包，报告识别到的 bootstrap、记录、提交和对象数量与字节数，非预期条目，记录有效性计数，内容状态，已存储的已引用与未引用对象以及未引用对象摘要。没有有效协议引用的已存储对象仍保留在共享案件包中供检查；本报告不把它们标记为可自动删除。
- 对象预留只保存在本机且永不自动清理。操作尚无经过核验的候选或提交结果时，预留保护准确摘要；结果缺失、损坏、文件名不匹配或指向未就绪记录时继续保持保护。已完成的预留仍留作本机证据。案件包存在当前宿主无法解释的记录、无效记录或安全投影问题时，维护分类、隔离与清除都会失败关闭，因为未解释的信息可能仍在保护内容。历史引用、清除记录和本机恢复副本同样不进入自动删除范围；共享案件包对象不会仅因当前投影未引用就被移除。
- `quarantineCaseObjects` 只接受未被引用、摘要匹配且没有活动操作保护的准确对象。它把完整字节复制到 `<deviceRoot>/quarantine/patent-case/<matterId>/objects/sha256/...`，不移动或删除共享案件包对象，因此不会把另一设备正在处理或尚未提交的对象当作已删除。`clearCaseObjects` 要求明确的清除编号、排序去重的对象摘要、非空原因和稳定生效时间；它先保留经过核验的本机恢复副本，再发布不可变清除记录，最后逐个移除准确的普通文件。目标缺失、没有可核验恢复副本的损坏字节、活动预留、冲突的清除编号，以及被替换的符号链接或目录路径都失败关闭。清除记录发布后的崩溃可由相同操作与请求重放完成，而旧设备以后再次上传同一对象也不会推翻清除记录。清除本机字节不表示已经从 iCloud 或其他设备远程抹除。
- `cleanupCaseStaging` 扫描设备本地 `staging/patent-case` 与 `operations/staging` 中使用租约命名的临时文件。清理器只有在能够取得非阻塞内核文件锁时才把该文件视为无活动写入并删除；仍由其他写入者持有的租约计入活动文件并保留。其他名称和条目类型、操作意图、共享案件包对象、索引、备份与清除记录都不是清理候选。平台缺少该内核租约时，清理以 `SERVICE_UNAVAILABLE` 失败关闭。
- 资源头部只来自已就绪提交。后继会取代其父版本成为头部；同一资源的两个头部仍可见，并带 `requiresResolution: true`；无关资源一起到达本身不构成冲突。
- 限制形成不可变代次关系。并发头部按并集生效，匹配的受控动作会被拒绝，缺少选择器属性时失败关闭；放宽记录必须继承当前头部、替代已命名的继承规则并携带授权引用。并发限制头部尚未解决时，新候选保持等待。
- 只有当目标基准仍然当前、产物和配套内容可用、准确限制代次与当前一致，且同一操作没有产生两个候选时，候选才可用。接受状态与技术可用性分开报告，因此过期候选可以保留早先接受的历史，同时不能继续被采用。
- 决定保留为独立的因果分支。依赖缺失时保持等待，并发接受与拒绝同一证据时报告冲突；`merge` 或 `integrate` 不能在另一决定头部已拒绝某候选或版本时重新引入它，除非更新的明确决定继承该拒绝。
- 专业整合会应用所有匹配所选领域类型的案件级不可变要求，并检查决定候选引用的校验证据。通过结论的 `independent` 或 `joint` 校验必须准确列出快照版本、能力、实现版本、规则版本、当前限制代次、空条件，以及属于该候选的输出；否则决定会以具体原因保持等待、过期或无效。
- 操作意图绑定操作编号、请求摘要、主体、案件、项目、准确基准版本、限制代次和动作。只有完整意图一致才允许同操作重放；同一编号携带另一请求时会在工作开始前抛出 `OPERATION_ID_CONFLICT`。

<a id="device-local-operation-journal"></a>
## 设备本地操作日志

`Config.deviceRoot` 选择一个操作系统用户下各正式宿主共用的应用私有根目录，默认是 `~/.dsh/patent-case/device`。首次操作会以独占方式创建 `device.json`，保存随机设备编号、本机操作者编号和显示名。派生索引位于 `catalog.sqlite`，操作意图位于 `operations/intents/<operationId>.json`，结果引用位于 `operations/results/<operationId>.json`，对象预留位于 `operations/object-reservations/<matterId>/<operationId>-<digest>.json`，工作目录锚点位于 `bindings/workspaces/<matterId>.json`，主初始化记录绑定位于 `bindings/bootstraps/<matterId>.json`，可读文件绑定位于 `bindings/materials/<matterId>/`，本机恢复副本位于 `quarantine/patent-case/<matterId>/objects/sha256/`，案件锁位于 `locks/cases/<matterId>.lock`；每份可读文件绑定保存本机文件身份和可选的 `continuedFrom` 来源，完整临时文件先同步，再通过不替换的硬链接发布，最后清理临时文件。

`beginOperation(request)` 拒绝调用方携带主体，从 `device.json` 构造主体，并返回 `started` 或 `replayed`。`readOperationResult(context)` 返回已保存的 `{ kind, recordId }` 或 `undefined`；仅宿主可用的写入器提供底层日志方法 `recordOperationResult(context, result)`，返回 `recorded` 或 `replayed`，并拒绝为同一操作写入不同结果。`recordCaseOperationResult` 先核对案件包中对应的有效候选，或已通过完整性核验的提交，再写入结果；`publishCaseCommit` 在发布提交后写入同一结果引用，因此同操作重放不会把已有候选改写为提交。`OperationContext` 被冻结并登记在服务实例私有的 `WeakMap` 中；克隆、序列化、伪造或其他实例签发的上下文都会以 `AUTHORIZATION_DENIED` 失败。

## Model Experience

### 协议服务

#### What the model sees

本包不为 `ctx.patentCase` 注册工具、提示词章节或 Session 事件，也不增加模型可见文本。后续领域或工具适配器负责向模型解释投影结果。

#### Token effect

无；协议服务不增加请求 token。

#### KV Cache effect

无；它不改变模型请求或可复用前缀。

## Known Limitations and Deferred Work

- **案件包功能只覆盖本机不可变读写** — 系统刻意不自动删除共享对象：维护分类、隔离与清除只在显式调用时运行，跨设备不会因未引用而移除对象。同 Matter 的交换回传留在待核对区，永不自动合并。权威读取仍扫描整个案件包，SQLite 索引需要显式重建，绑定协调仅在调用 `reconcileCaseMaterializations` 时运行，备份是显式本地导出而非自动 iCloud 备份；正式运行时不会自动选择 macOS 适配器或开放 `managed-synced`，冲突核对只在宿主显式提供适配器并调用时运行，提供程序版本句柄只在列出它的适配器实例内有效，也没有后台文件监视器，平台不提供内核文件租约时，崩溃遗留暂存清理仍不可用。
- **整合证据仍只由协议核对** — 本包核对正式服务是否记录了匹配的要求与证据，但不执行专业校验，也不证明法律结论正确；专业服务拥有该决定，任何非空条件都会让整合保持等待。
- **本机结果日志不证明另一设备具备对应数据** — 日志只绑定本机操作和结果引用；跨设备可见性仍由普通文件传输和案件包投影决定。
- **不提供平台同步保证** — 本机观察到文件并不能证明已上传或已到另一台设备。iCloud 适配器必须分开显示系统传输状态和案件有效性。
- **无应用层加密** — 版本 1 记录和内容依赖操作系统及存储保护；摘要能发现损坏，但不能证明作者身份。

### 开发备注

无。
