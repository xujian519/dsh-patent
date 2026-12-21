# 案件包格式 v1 接口草案

日期：2026-12-20
分支：codex/patent-case-protocol
状态：阶段 0 协议草案。规范 JSON、记录校验、提交与内容完整性、候选/决定/限制/操作意图及专业整合证据的内存投影、不可变案件包存储、授权工作目录写入、设备本机短锁、可读文件物化、可重建 SQLite 派生索引、完整备份以及按稳定标识的公共查询与逐案授权接口已由 `patent-case` 实现；传输和受管工具接入尚未实现。
依据：[可移植案件包提案](../../.agents/notes/proposed/architecture/2026-12-20-patent-case-package-v1.md)。

## 1. 基本编码

- 文本编码为 UTF-8，无 BOM。
- JSON 记录使用 RFC 8785 JSON Canonicalization Scheme 的规范结果，对象键按 UTF-16 码元排序；记录文件不附加末尾换行。
- 只允许 I-JSON 值：对象键为字符串，数值为有限 IEEE 754 值，不接受 undefined、NaN、Infinity、BigInt、重复对象键或非 JSON 类型。
- 内容对象摘要为原始字节的 SHA-256，写作 sha256:<64 位小写十六进制>。
- 记录 ID、提交 ID 为规范 JSON 字节的同一摘要。摘要不写回被命名的记录自身。
- 黄金向量位于 deliverables/phase-0/spec-v1/canonical-json-vectors.json，覆盖 UTF-16 键排序、数值和字符串转义。未实现与全部向量一致前，不生成正式记录。

## 2. 标识

| 类型 | 形式 | 生成 |
|---|---|---|
| MatterId | matter_<32 位小写十六进制> | 新案件、首次接管或另建独立案件时随机生成 |
| ProjectId | project_<32 位十六进制> | 创建项目时随机生成 |
| ResourceId | resource_<32 位十六进制> | 创建资源时随机生成 |
| RevisionId | revision_<32 位十六进制> | 创建资源版本时随机生成 |
| CandidateId | candidate_<32 位十六进制> | 登记候选时随机生成 |
| DecisionId | decision_<32 位十六进制> | 形成决定时随机生成 |
| RequirementId | requirement_<32 位十六进制> | 新增强制性案件能力或规则要求时随机生成 |
| OperationId | operation_<32 位十六进制> | 开始操作前随机生成，永不复用 |
| DeviceId | device_<32 位十六进制> | 首次建立设备数据根时随机生成 |
| RecordId / CommitId | sha256:<64 位十六进制> | 对规范 JSON 字节计算 |

路径、案号、文件名、时间戳、内容摘要和模型输出都不能替代上述实体标识。

## 3. 包布局

~~~text
<工作目录>/
  _patent-case/packages/<matter-id>/
    bootstrap/<64 位摘要>.json
    objects/sha256/<前两位>/<后 62 位>
    records/<kind>/<64 位摘要>.json
    commits/<64 位摘要>.json
~~~

案件包内所有 JSON 都是不可变记录。临时文件、SQLite、锁和未提交内容不得出现在这些目录。写入使用同设备暂存和独占创建，不以替换方式发布已有文件。

`LocalCasePackageStore` 实现上述目录结构，并由 `PatentCase` 的授权方法接受配置白名单内的工作目录和宿主签发的 OperationContext：临时文件位于设备根 staging，不在案件包内；对象和记录先同步到临时文件，再通过不替换硬链接发布，因此工作目录与设备根必须位于同一文件系统，跨文件系统发布会以 `SERVICE_UNAVAILABLE` 失败关闭。支持内核文件锁的平台会在临时文件发布结束前持有排他租约，正常退出与进程崩溃都会释放该租约；设备本地清理只删除可取得租约的租约命名临时文件，其他条目和共享包对象不参与清理。读取只检查真实目录并跳过符号链接，直接扫描 bootstrap、records、commits 与 objects；没有可变的 current 指针或共享索引。

维护动作不会把共享案件中未被当前投影引用的对象自动删除。`readCaseMaintenance` 在同一案件包快照与能力投影上区分被引用、已清除、未引用和损坏对象，并叠加设备本地操作预留与恢复副本状态；案件包含当前宿主不支持、无效或产生安全问题的记录时，分类、隔离和清除都以对应错误失败关闭，避免漏算仍受保护的内容。`quarantineCaseObjects` 只接受明确选择且准确摘要匹配的未引用对象，把完整字节复制到设备根恢复区，不移动或删除案件包文件。`clearCaseObjects` 要求明确清除编号、准确对象摘要、原因和生效时间；它先保留经过核验的本机恢复副本，再发布不可变 `case.clearing` 记录，最后只移除摘要对应的普通对象文件。操作结果缺失、损坏或指向未就绪记录时，对应对象预留保持有效；历史引用、已释放预留、恢复副本和暂存的自动清理互不混用。清除本机字节只改变这台设备的文件占用，不声称从其他设备或 iCloud 远端抹除；不可变清除记录传播后，旧设备再次上传同一对象也不能使内容重新可用。

## 4. 通用记录外层

~~~text
{
  "schemaVersion": 1,
  "kind": "...",
  "createdAt": "ISO-8601 UTC",
  "producer": {
    "kind": "service" | "human" | "external",
    "id": "...",
    "version": "...",
    "actorName": "...",
    "actorId": "actor_<32hex>",
    "deviceId": "device_<32hex>"
  },
  "requires": ["..."],
  "body": {}
}
~~~

version 对 human 和 external 可省略；service 必填。actorName 是保留并可向其他设备展示的操作者名称。actorId 只区分原设备用户档案，deviceId 只用于来源记录，两者都不是授权凭证；actorName、actorId 与 deviceId 不要求接收设备存在对应本机登记。requires 声明理解该记录所需的能力；不认识必需能力的读取器不可写入，未知普通字段和未知领域正文不得被改写。

## 5. 最小记录正文

| kind | body 必填字段 |
|---|---|
| case.bootstrap | matterId、source.kind、operationId |
| case.resource | resourceId、scope（shared 或 project）、projectId（scope 为 project 时）、domainType、operationId |
| case.revision | revisionId、resourceId、parentRevisionIds、snapshotDigest、mediaType、byteLength、domainRecordIds |
| case.candidate | candidateId、operationId、targets、artifactDigests、domainRecordIds、inputRefs、restrictionGeneration、requestDigest |
| case.decision | decisionId、operationId、decision（accept、reject、select、merge、integrate 或 clear 引用）、candidateIds、baseDecisionIds、selectedRevisionIds、可选 rejectedRevisionIds |
| case.validation | validationId、capability、implementationVersion、ruleVersion、inputRefs、outputDigests、outcome、conditions、restrictionGeneration；专业整合校验另需 integration.mode、integration.revisionRefs |
| case.requirement | requirementId、purpose（integration）、capability、implementationVersion、ruleVersion、domainTypes、operationId |
| case.restriction | restrictionId、generation、parentRestrictionIds、mode、rules、operationId；放宽记录另需 replacedRuleIds、authorizationRef |
| case.clearing | clearingId、operationId、objectDigests、reason、effectiveAt、authorizedBy |
| case.commit | operationId、parentCommitIds、revisions、recordRefs、restrictionGeneration |

targets 是 resourceId 与 baseRevisionId 的列表。revisions 是 resourceId 与 revisionId 的列表。recordRefs 引用规范记录摘要。输入、规则、实现、限制代次和条件必须按准确摘要或版本保存，不能保存可变的“latest”。

跨设备必须解析的引用包括 parentRevisionIds、parentCommitIds、recordRefs、domainRecordIds、inputRefs、candidateIds 和 parentRestrictionIds。operationId、actorId 和 deviceId 是关联或来源观察值，可以在案件包中阅读和展示，但接收设备不需要本地操作意图、用户档案或设备登记记录存在；缺少这些本机登记不构成案件缺件。actorName 是随记录保存的展示名称。producer 位于通用记录外层。

## 6. 提交与到达

创建方先确认所有快照和记录已经写入并可读，再以独占创建写入 commits/<commit-id>.json。该文件没有可回写的状态字段。

接收方分别计算记录状态和内容状态：

- 记录等待：父提交、必需决定、限制或引用记录尚未到齐。
- 记录不支持：存在无法理解的 requires。
- 记录无效：JSON、摘要、字段或引用关系违反格式。
- 内容等待、损坏、可用或已清除：按对象摘要判断。

只有记录有效且所有未清除内容可用时，提交才进入工作状态。清理器不得把正在创建提交的对象当成孤儿。

创建方调用 `publishCommit` 时，存储层先拒绝包含非预期条目或非常规路径的案件包（`RECORD_INVALID`），再把待写提交加入内存投影并核对它为 `ready`；缺失内容、无效记录或冲突操作都使发布失败且不产生提交文件。通过后才以最后一个不可变文件发布提交。正式宿主通过 `publishCaseCommit` 在设备根 `locks/cases/<matterId>.lock` 上取得非阻塞本机锁，并在锁内复核操作结果、发布提交和登记结果；同机另一正式宿主竞争时返回 `CONCURRENT_WRITE`，持有进程退出后内核释放锁。POSIX 使用内核文件锁；Windows 先验证锁路径可访问，再使用由规范化且忽略大小写的路径派生、限于当前登录会话的命名内核信号量。不同设备不共享锁，并发提交保留为具有不可变父版本的分支。

候选同时报告技术可用性和当前接受状态。基准不是当前工作头部、限制代次落后或新资源已经存在头部时为过期；依赖缺失为等待；内容损坏或清除为阻断。同一操作编号产生多个候选或提交时，相关结果无效。决定只从其仍然有效且未被后继决定继承的头部计算当前接受或拒绝状态，因此并发接受与拒绝显示为冲突，不能由到达顺序覆盖。

限制规则只允许明确的 `resourceIds`、`mediaTypes`、`purposes` 和 `recipients` 选择器。动作完全一致或为 `*` 时参与匹配；规则声明的每个选择器都必须与请求值有交集，请求缺少该维度时失败关闭。并发限制头部按并集生效；规则编号相同而定义不同、继承链冲突或未知安全能力均阻断动作。放宽记录只能继承当前头部，替换继承链中已经存在的规则，并携带授权引用；没有单一有效限制头部时，新候选保持等待。

专业整合决定必须引用候选，并从候选的 domainRecordIds 中取得 `case.validation`；所有 `case.requirement` 都是案件级约束，其中 domainTypes 与实际所选版本所属资源的领域类型集合完全一致的每一项都必须满足，不能由候选自行省略。每条匹配要求都需要一份由候选引用、结论通过的独立声明或联合校验，能力、实现版本、规则版本、限制代次和资源版本/快照摘要准确匹配。校验条件必须为空，输出摘要必须属于引用该校验的候选，否则决定按原因保持等待、过期或无效。协议只核对这些不可变证据，不执行专业验证或证明法律结论。

## 7. 设备状态和操作

设备级数据根保存 device.json、catalog.sqlite、operations/、staging/、bindings/ 和 locks/。catalog.sqlite 是派生索引；权威状态只来自案件包。

当前 `patent-case` 实现 device.json、`catalog.sqlite`、`operations/{intents,results,object-reservations,staging}/`、`staging/patent-case/`、`quarantine/patent-case/`、`locks/cases/`、`bindings/bootstraps/`、`bindings/materials/` 与 `bindings/workspaces/`，以及工作目录内的不可变案件包。`Config.deviceRoot` 默认指向 `~/.dsh/patent-case/device`，`Config.workspaces` 显式列出获授权工作目录；同一操作系统用户的正式宿主必须解析到同一设备根。

`cleanupCaseStaging` 只扫描设备根 `staging/patent-case` 与 `operations/staging` 中使用租约命名的临时文件，以非阻塞内核文件锁判断写入者是否仍活动；可取得锁的文件才删除，仍被持有的文件报告为活动。其他名称和条目类型、操作意图与对象预留、恢复副本、案件包对象、索引、备份与清除记录不参与清理；平台不支持该内核租约时以 `SERVICE_UNAVAILABLE` 失败关闭。

`catalog.sqlite` 由案件模块自己定义 STRICT 表，按工作目录和 Matter 保存源文件观察摘要、投影能力集合、资源和头部、提交、候选与内容状态。`rebuildCaseIndex` 在独立 Matter 索引锁内扫描不可变案件包，并在 `BEGIN IMMEDIATE` 事务中替换该案件的全部派生行；该锁不阻塞案件包提交锁。`readCaseIndex` 只读取与请求能力集合一致的缓存样本，在单个只读事务中取回全部行，数据库缺失、旧模式或能力集合不同时返回未建立；未知新模式在修改数据库前以 `FORMAT_UNSUPPORTED` 拒绝。权威读取和提交校验始终扫描案件包，不读取这份索引，因此删除或修改索引行不会使不存在状态可用，重建可恢复全部派生行。当前索引由调用方显式重建，不声称自动跟随后台变化。

可读文件物化只为已就绪提交包含、内容可用且摘要和字节长度匹配的资源版本创建新文件。目标必须是获授权工作目录内、不进入 `_patent-case` 的工作目录相对路径；服务拒绝路径越界和符号链接逃逸，通过同目录暂存与不替换链接发布，绝不覆盖已有文件。设备根 `bindings/materials/<matterId>/` 保存不可变绑定，记录准确案件、资源、版本、路径、摘要、媒体类型、字节长度、物化操作，以及仅用于本机关联的设备、inode、创建时间戳身份和可选的 `continuedFrom` 来源。

读取视图按已提交资源头部返回 `pending`、`materialized`、`modified`、`missing` 或 `unreadable`。外部编辑器改变绑定文件时，案件包中的旧快照不变，视图报告观察到的字节摘要和长度；`captureCaseExternalChange` 在受控操作上下文下保存外部字节并登记基于所绑定版本的 `case.candidate`，同一操作重试返回同一候选。请求可携带提供程序明确报告的 `observedRelativePath`，从普通文稿或图面的冲突副本读取字节；原绑定、原文件字节和案件包旧快照保持不变，候选生产者记为 `provider-conflict-copy`。路径必须由提供程序明确关联，服务不按名称、后缀、时间或相似度猜测。设备根之外的提供程序冲突版本通过宿主专用的 `captureCaseFileConflict` 读取，不在 `OperationContext` 或案件包中保存系统版本路径。

`reconcileCaseMaterializations` 仅在恰好一个未绑定普通文件同时匹配缺失绑定记录的设备、inode、创建时间戳和准确已提交摘要时延续绑定。它追加新的不可变绑定，记录 `continuedFrom` 来源，不修改旧绑定、可读文件或案件包。缺少同一身份的复制件保持未关联；原文件缺失时，摘要相同但身份不同的未绑定文件报告为 `possible-copy`。多个身份匹配报告为 `ambiguous-identity`，目标已绑定另一版本报告为 `path-conflict`，匹配身份的内容已改变报告为 `content-mismatch`，旧绑定没有可用身份报告为 `identity-unavailable`，这些情况均待确认。没有候选的缺失文件报告为 `deleted`。协调不按名称、时间或内容相似度替换资源，不自动创建候选，也不修改快照。

`classifyCaseFileConflicts` 只接受提供程序明确报告的原路径与冲突来源：来源既可以是工作目录相对副本路径，也可以是不透明的 `provider-version` 句柄。`_matter-log.md` 等可重建派生视图的报告结果忽略并重建；任一路径进入 `_patent-case` 时只报告包内异常；普通文件只有原路径恰好匹配同一 Matter 的唯一物化绑定时才形成外部候选输入，未绑定或存在多个不同绑定均保持待确认。`MacOsIcloudFileSystem.listFileConflicts` 只对指定原路径调用 `NSFileVersion.unresolvedConflictVersionsOfItemAtURL:`；所选根内的副本报告为工作目录相对来源，根外的系统管理版本报告为仅在当前适配器实例有效的 `provider-version` 句柄。`readFileConflict` 读取前重新核对 Foundation 的未解决冲突清单，句柄失效、条目变为符号链接或非普通文件均失败关闭。适配器在 `readFile` 中同时拒绝提供程序明确报告的冲突和无法确认的 iCloud 冲突状态，并在 `NSFileCoordinator` 访问内再次核对，避免把当前恰好留在本机的副本当作完整内容。适配器记录所选根目录的设备与 inode，并在每次共享路径访问前核对；根目录被移动、替换、改为符号链接或无法检查时失败关闭。iCloud 文件只在提供程序报告下载状态为当前时返回字节，未下载、已过期或状态未知以 `CONTENT_WAITING` 拒绝；案件包读取遇到等待的记录或对象时保留投影等待状态，不让整个包读取失败。发布失败（含空间不足）不留下目标文件或暂存临时文件。

宿主通过 `CaseHostWriter` 的 `readCaseFileConflicts`、`captureCaseFileConflict` 和 `quarantineCaseFileConflictAnomalies` 显式使用冲突适配器。`readCaseFileConflicts` 把当前 Matter 的全部物化路径、可重建派生视图和宿主追加的包内路径交给适配器枚举，再按当前绑定分类，不修改案件包或绑定。`captureCaseFileConflict` 要求操作上下文已声明绑定资源与版本，重新取得提供程序当前冲突清单并核对所选来源，按准确字节登记外部候选；原可读文件和绑定保持不变，相同摘要返回未变化，已登记操作仍按原结果重放。`quarantineCaseFileConflictAnomalies` 只接受当前适配器仍报告且经分类为案件包异常的明确选择，把冲突来源字节复制到设备本地隔离区，不删除、改写或把该字节提交到共享案件包。`listCasePackageAnomalies` 继续列出已核验快照中的非规范记录文件名和非预期条目；`quarantineCasePackageAnomalies` 只把明确选择且已有安全字节的普通文件复制到设备本地隔离恢复区。冲突来源候选、异常隔离和派生视图不改变案件包投影、限制并集、分支决定或清除优先语义。

同一设备首次授权写入会在 `bindings/workspaces/<matterId>.json` 锚定该 Matter 的唯一案件包工作目录；其他获授权工作目录不能再为同一 Matter 打开写入或读取锚点，返回 `WORKSPACE_CONFLICT`。锚点属于设备状态，不随案件包传输。写入记录时宿主声明能够理解的能力；含其他必需能力的记录以 `FORMAT_UNSUPPORTED` 拒绝。候选记录必须匹配当前 `OperationContext` 的操作编号、请求摘要、限制代次和声明的基准版本。

同一案件包可以保留多份 `case.bootstrap` 初始化记录；`listCaseBootstraps` 返回全部有效初始化记录及其来源，`selectPrimaryBootstrap` 只在本机 `bindings/bootstraps/<matterId>.json` 写入首次明确选择，不修改、删除或合并案件包内的任何 bootstrap。存在多份有效 bootstrap 且本机没有匹配的主记录选择时，包写入、物化与外部修改候选登记以 `WORKSPACE_CONFLICT` 失败关闭，读取和 bootstrap 列表仍可用于人工核对；选择绑定只能写入一次，重复相同选择幂等，改选另一记录会被拒绝。旧案接管只在所选主记录匹配本次接管操作和证据指纹时继续，未选初始化的内容不会自动并入；另建独立案件需要使用新的 `MatterId`。

`exportCasePackage` 将完整案件包复制到尚不存在且不位于任何已配置案件包目录树内的新目录，在 `package/` 下保留精确文件树，最后写 `manifest.json`。导出与 `verifyCaseBackup` 都核对清单中的路径、摘要和长度，拒绝非预期条目、路径类型或规范摘要不符的记录、与案件 Matter 不一致的 bootstrap、未闭合的协议记录引用、摘要不符的非清除对象、缺失或损坏的必需内容以及未就绪提交；有效的清除记录不把已清除对象视为缺件。`restoreCasePackageBackup` 先完整核验备份，再拒绝符号链接或非目录的 `_patent-case/restores` 路径段，并写入获授权工作目录下 `_patent-case/restores/<matterId>-<随机标识>/`，不创建或修改活动案件包、工作目录锚点和索引。

`activateCasePackageBackup` 接受原始备份目录或上述隔离恢复目录，在按 Matter 的初始化锁内再次核对，并把备份接管为活动案件：它先检查本机锚点与目标位置，拒绝覆盖已锚定到另一工作目录的案件或内容不同的既有案件包；然后把重新校验过的副本暂存到 `_patent-case/restores/`，再次校验后整体移入 `_patent-case/packages/<matterId>/`，最后写入工作目录锚点。内容相同的未锚定案件包可被重新锚定以完成中断的接管；内容相同的已活动案件返回 `existing` 且不改写文件。激活保留备份自带的不可变清除记录，不把它们套用到既有活动案件；任何失败都不会留下已锚定的半接管活动案件。

完整导出案件包也可按普通文件交给其他用户，`inspectCaseExchange` 只读核对清单、能力需求、来源记录和当前投影，`exportCaseExchange` 可把待核对副本复制到新目录而不激活。`receiveCaseExchange` 核对接收宿主支持的能力和完整包后，在尚无本机同 Matter 位置时保留原 MatterId、全部资源和提交及共同历史，只建立当前设备的工作目录锚点；后续本机提交使用当前设备身份和共同父版本。已有内容相同且已锚定的案件返回 `existing`；本机已有同 Matter 锚点、同 ID 案件包或其他活动位置冲突时，来件只复制到 `_patent-case/exchanges/<matterId>-<sourceDigest>/`，不建立写权限、不修改活动案件，也不自动合并。设备锁、工作目录锚点、操作日志、缓存和恢复副本从不进入交换包。

`createIndependentCaseFromExchange` 只在用户明确选择时由宿主为新 MatterId 签发上下文并建立新案件。它保留除初始化记录外的全部不可变文件，以一条新的 `case.bootstrap` 替换旧 bootstrap；新记录使用接收设备的主体与操作编号，`source.kind` 为 `imported`，`sourceMatterId` 指向原案件，`evidenceDigests` 保存原交换包的 `sourceDigest`。若现有提交直接引用将被替换的 bootstrap，另建操作以 `RECORD_INVALID` 失败关闭。独立案件单独锚定，原活动案件及同 ID 待核对副本均不改变。

operation 开始时先以独占创建保存不可变 intent，至少包含：

~~~text
{
  "schemaVersion": 1,
  "operationId": "operation_<32hex>",
  "requestDigest": "sha256:...",
  "principal": { "actorId": "actor_<32hex>", "deviceId": "device_<32hex>" },
  "matterId": "...",
  "projectId": "...",
  "baseRevisions": [{ "resourceId": "resource_<32hex>", "revisionId": null }],
  "restrictionGeneration": 1,
  "action": "..."
}
~~~

同 operationId 的完整意图一致时作为重放处理，读取既有结果；任一绑定字段变化都必须以 OPERATION_ID_CONFLICT 拒绝。意图先写入同步后的临时文件，再通过不替换的硬链接发布为不可变文件；操作结果和候选仍是独立记录，不通过改写 intent 来表达完成。

宿主从 device.json 生成不可由调用方提供的主体，并签发冻结的 OperationContext；当前服务实例通过私有 WeakMap 验证上下文，克隆、序列化或由其他实例签发的上下文一律拒绝。操作结果只保存 `{ kind: candidate | commit, recordId }` 引用，同一操作首次记录或相同重放；不同结果拒绝，损坏或无法回读的持久文件以 OPERATION_OUTCOME_UNKNOWN 失败关闭，不能覆盖。`recordOperationResult` 与 `recordCaseOperationResult` 位于仅宿主可用的 `CaseHostWriter`：前者是底层日志写入，后者先在案件包中核对有效候选或已就绪提交，再登记结果。

## 8. 公共接口草案

以下是宿主服务方法组，具体 TypeScript 签名在包创建时确定：

- 授权与发现：申请工作目录授权、列出授权工作位置、预览接管、创建或另接案件。
- 项目：列出项目、创建项目、把资源声明为案件共享或项目拥有。
- 读取：按 MatterId、ProjectId、ResourceId、RevisionId 获取记录、对象和状态；只读接口不猜当前文件。
- 操作：开始或恢复 operationId、读取结果、取消尚未发布的本地操作。
- 候选：登记不可变候选组、查询候选与适用限制、判断过期原因。
- 决定与提交：提交接受或拒绝决定、专业校验、正式提交；只有宿主签发的 OperationContext 可以发起。
- 物化：为准确版本创建新可读文件并建立本机绑定；查询外部变化候选。
- 备份与交换：导出完整包、校验和隔离导入、选择主初始化记录、恢复本机授权。

当前 `patent-case` 已在 `ctx.patentCase` 上落地的公共方法包括：`beginOperation`、`readOperationResult`、`registerAccessAuthorizer`、`listAuthorizedCases`、`readCaseProjection`、`readCaseStorageStats`、`readCaseMaintenance`、`quarantineCaseObjects`、`clearCaseObjects`、`listCaseBootstraps`、`selectPrimaryBootstrap`、`cleanupCaseStaging`、`listCaseRevisions`、`readCaseRevision`、`rebuildCaseIndex`、`readCaseIndex`、`exportCasePackage`、`verifyCaseBackup`、`inspectCaseExchange`、`exportCaseExchange`、`receiveCaseExchange`、`createIndependentCaseFromExchange`、`restoreCasePackageBackup`、`activateCasePackageBackup`、`materializeCaseRevision`、`captureCaseExternalChange` 和 `readCaseMaterializations`。`readCaseStorageStats` 从同一不可变快照与能力投影报告文件、字节、记录状态和内容引用统计，不更改案件包，也不把共享包中未引用对象视为可自动删除。`readCaseMaintenance` 只读报告对象分类、预留和恢复副本；`quarantineCaseObjects` 只复制明确选择的未引用对象到本机恢复区；`clearCaseObjects` 在明确请求、核验目标与隔离恢复后，先写清除记录再删除本机准确对象文件。`cleanupCaseStaging` 只清理设备本地可证明无活动租约的暂存临时文件。`listAuthorizedCases` 只枚举配置工作目录中真实存在、工作目录锚点不冲突且调用者可读的案件包；`listCaseRevisions` 和 `readCaseRevision` 按稳定 Matter/Resource/Revision 标识读取，不猜当前文件，并在未提交、内容等待、损坏、清除或不支持能力时返回稳定错误。

完整记录写入、对象发布、提交发布和底层结果登记只在 `CaseHostWriter` 上：`createCaseHostWriter(ctx.patentCase)` 返回绑定当前宿主调用者身份的写入能力，提供 `initializeCasePackage`、`putCaseObject`、`putCaseRecord`、`publishCaseCommit`、`recordOperationResult`、`recordCaseOperationResult`、`readCaseFileConflicts`、`captureCaseFileConflict` 和 `quarantineCaseFileConflictAnomalies`。专业服务使用宿主签发的不可识别 OperationContext；模型和远端客户端不能通过参数构造或伪造该对象。`ctx.patentCase` 不提供任意写记录入口，公开 Remote 接口也不暴露写入器或冲突适配器句柄。

远端调用通过 Cordis `ctx.invocation` 取得可信主体；本机调用与所有者使用 `Config.workspaces` 授权，非所有者主体必须在 `registerAccessAuthorizer` 注册的授权器中对准确能力、工作目录和 Matter 获准，否则返回 `AUTHORIZATION_DENIED`。初始化不存在或空的案件包会申请工作目录锚点；指向已有文件但未在本机锚定的案件包、以及对未锚定案件的后续写入，均以 `CASE_NOT_ADOPTED` 拒绝。

## 9. 错误类别

稳定错误至少区分：

- AUTHENTICATION_REQUIRED、AUTHORIZATION_DENIED。
- CASE_NOT_ADOPTED、CASE_READ_ONLY、WORKSPACE_CONFLICT。
- FORMAT_UNSUPPORTED、RECORD_INVALID、DIGEST_MISMATCH、REFERENCE_MISSING。
- CONTENT_WAITING、CONTENT_CORRUPT、CONTENT_CLEARED。
- REVISION_STALE、DEPENDENCY_STALE、RESTRICTION_CHANGED。
- OPERATION_ID_CONFLICT、OPERATION_OUTCOME_UNKNOWN、CONCURRENT_WRITE。
- TOOL_NOT_ADAPTED、POLICY_DENIED、SERVICE_UNAVAILABLE。
- BACKUP_INCOMPLETE、RESTORE_CONFLICT。

错误报告必须给出稳定代码、人类可读原因和可行下一步。不能把等待、未授权和工具未适配统一显示为文件不存在。

## 10. 已形成的机器可读草案

- deliverables/phase-0/spec-v1/case-format-v1.schema.json：公共记录外层和十类公共记录草案。
- deliverables/phase-0/spec-v1/operation-intent.schema.json：设备级操作意图草案。
- deliverables/phase-0/spec-v1/error-codes.json：稳定公共错误类别。
- deliverables/phase-0/spec-v1/validate-spec.py：内部引用、allOf 分支的 unevaluatedProperties 放置、错误码唯一性和黄金向量摘要自检。

## 11. 实现后的剩余边界

- `patent-case` 已用正式记录校验器替代 JSON Schema 草案作为运行时读取入口，并实现候选基准、决定谱系、并发拒绝、限制继承、并发头部合并和操作意图重放判断。
- 规范 JSON 已与四个黄金向量逐字节一致，并覆盖重复键、非法标量字符串、稀疏数组、访问器和循环引用。
- 公共 TypeScript 纯协议签名已经建立；OperationContext 已由宿主实例签发并用私有 WeakMap 校验，取消、提交和完整工作流重试边界仍待实现。
- 专业整合的证据投影已经实现；`patent-case` 只核对案件要求、准确版本、实现/规则版本、限制代次和输出归属，不执行专利业务规则。
- 设备本地日志已持久化操作意图与候选/提交结果引用，可在重启后读取同一结果；案件结果写入会对照案件包核验，底层 `recordOperationResult` 不代替这项核验。
- 不可变对象、记录、提交和直接扫描读取已经通过授权工作目录与 OperationContext 开放；提交、对象与维护动作使用本机 POSIX 文件锁或 Windows 命名信号量短锁，可读文件物化、外部修改候选、外部重命名/移动/复制/删除的绑定协调、可重建 SQLite 派生索引、维护分类、明确隔离与清除、引用与容量统计、崩溃遗留暂存清理、完整备份导出/校验、隔离恢复与备份激活、重复初始化主记录选择已接入设备本地状态。完整交换已实现；`/host` 已导出 macOS iCloud 文件系统适配器，它用 `NSFileCoordinator` 协调读取和不可变发布，用系统下载接口请求项目，用 `NSFileVersion.unresolvedConflictVersionsOfItemAtURL:` 枚举未解决冲突版本，并把提供程序事实限制为不含“已同步”结论的本地状态。运行时宿主写入器可显式接收该适配器，枚举并分类冲突、从仍有效的提供程序版本登记外部候选，并把明确选择的包内冲突异常复制到设备本地隔离区。本地故障测试覆盖未下载或过期内容、退出账号、发布空间不足、目录移动或替换、不可下载记录或对象，以及损坏对象从已核验副本重取后的恢复。2026-12-21 已在两台真实 Mac 和同一 Apple 账号下的真实 iCloud Drive 目录完成 T3-3 三项验收，证据见 `deliverables/phase-0/icloud-dual-mac/runs/dsh-20261221-d8c1d4e2/acceptance-record.md`；正式运行时仍不会自动选择同步后端或开放 `managed-synced`，正式模式门槛、根目录实体化和按需下载调度以及后台监听仍待接入。
- T1B-5 服务接口与错误分类已冻结：公共查询和精确修订读取、非所有者逐案授权、宿主专用写入能力与 `CASE_NOT_ADOPTED` 接管门槛已实现；总定向测试 143 项、包内源码覆盖率 100%。
- T1C-1/T1C-2 基础、T1D-1 与 T1F-1 已实现：`patent-case` 增加 `readCaseObject` 并拆出 `/protocol` 与 `/host` 子路径；`patent-workflow/artifacts` 提供无路径 `ScopedArtifactStore`；`patent-case-tools` 提供逐调用作用域、受管制品与候选登记；`patent-workbench` 可按 `patent.figure.workbench` 资源修订唯一头部受管只读；`patent-case-adoption` 提供只读发现与匿名接管预览。具体工具写入路径、模型/工具执行守卫与客户端稳定身份契约仍待后续任务接入。
