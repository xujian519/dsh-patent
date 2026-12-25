---
description: "旧专利案件目录的只读发现、分类、接管预览，以及经确认的不可变接管提交。"
kind: "package-reference"
---

# @deepseek-ai/dsh-patent-case-adoption

[English](README.md) | 中文

## 概述

本包把旧专利案件目录转换为只读接管预览，并把一个经用户确认的候选提交为新的不可变案件包。它从案卷日志、制图清单、工作流运行记录和制品库发现候选案件根，分类文件和项目线索，解析现行与旧格式案卷日志条目，把引用线索与纳入文件核对，并报告按案去重空间、默认排除、缺失引用和需要用户确认的歧义，不暴露原始路径。扫描不修改源文件，也不写入案件包；只有单独、明确的 `adoptLegacyCandidate` 调用才会把匹配到的文件读入新案件包。

## 目录

- [公共接口](#public-api)
- [发现规则](#discovery-rules)
- [预览与隐私](#preview-and-privacy)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

<a id="public-api"></a>
## 公共接口

`scanLegacyWorkspace(root, options?)` 扫描一个旧工作根目录；`scanLegacyWorkspaces(roots, options?)` 接受目录列表，去除重复的解析路径并合并预览。两者都返回 `AdoptionScanResult`，包含 `preview`、`unassigned`、`space`、`exclusions` 和 `validation`；调用方必须确认 `validation.passed` 为真后，才能把报告作为接管证据。`parseMatterLog` 和 `parseLegacyArtifactIndex` 公开扫描器使用的线索解析器，`validateAdoptionScanResult` 重新计算各计数的一致性检查。

`AdoptionScanError` 使用稳定错误码区分无效选项、空目录或无效根、根目录不存在或不是目录、根目录不可读取以及扫描取消。通过 `options.signal` 传入 `AbortSignal`，可在大型扫描的文件系统读取之间取消操作。

`adoptLegacyCandidate(service, request, scanOptions?)` 执行明确的确认步骤。调用方提供新的 `MatterId`、作为幂等键的新 `OperationId`、已确认的 `previewId` 与 `fingerprint`、已授权工作目录和宿主生产者身份。函数重新扫描根目录，预览缺失或变化时以 `REVISION_STALE` 拒绝；它通过禁止跟随符号链接的描述符重新读取每个确认文件，写入前核对准确摘要和字节长度。随后创建一份 bootstrap、一份接管汇总、每个已确认非共享项目提示的一份 `patent.adoption.project` 记录、每个文件的一份 `patent.adoption.file` 快照及各自资源与初始版本、`_matter-log.md` 和旧 `artifacts/index.json` 的非权威 `patent.adoption.legacy-clue` 记录，以及一个初始提交。相同字节共享一个内容寻址对象，但每个文件保留自己的资源和版本。未确认的项目提示把文件保留为共享资源；所有候选之外的未归属文件不会包含在内。旧文件只被读取，不会改名、移动或修改。既有案件检查与接管提交共同声明案件应用能力集，使重放能够遍历项目、兼容身份与交接记录。

使用同一 `operationId`、完整请求和生产者主体对既有案件包重试会重新扫描已确认的根目录，按计划的准确记录摘要核对既有汇总与提交，并返回已有提交及 `status: 'replayed'`，不重写任何记录；设备本地缺少操作结果时从既有的就绪提交恢复。对已初始化案件使用另一操作、不同请求、不同生产者身份或不同设备主体，或既有汇总、提交与确认计划不一致时，会在写入任何记录前以 `WORKSPACE_CONFLICT` 失败；原提交保持就绪，其资源版本保持可读。判定在写入前比较完整 bootstrap 摘要、生产者、预览身份、项目与既有提交；恢复写入前还会核对计划的资源、版本、项目和汇总身份。案件包包含多份初始化记录时，只有在用户通过 `ctx.patentCase.selectPrimaryBootstrap` 选择了主 bootstrap 并使其匹配本次接管操作与证据指纹后，操作才会继续；未选择或不匹配的主记录都会以 `WORKSPACE_CONFLICT` 失败关闭且不新增记录，未选 bootstrap 原样保留、不会自动并入。使用同一旧材料另建案件时必须提供新的 `MatterId`。同一设备的确认初始化由 `CaseInitializationLock` 串行化，首个提交仍通过正常的案件写入锁发布。

旧 `artifacts/index.json` 只作发现线索，不用来确定当前版本、证明日志引用存在或生成候选与决定状态。确认接管时，其解析条目和案卷日志条目保存在标记 `authoritative: false` 的 `patent.adoption.legacy-clue` 记录中。

<a id="discovery-rules"></a>
## 发现规则

- 目录直接包含 `_matter-log.md`、`workbench-case.json`、`workflow-runs` 目录或 `artifacts` 目录时成为候选根。如果调用方明确扫描的是没有标记文件的单个案件目录，出现 `04-撰写` 等标准布局目录也会把该根作为候选。
- 嵌套候选内的文件归属于最近的候选根；`childCandidateIds` 列出直接子候选。所有候选之外的文件进入 `unassigned`，必须由用户明确决定归属。
- 默认排除策略会剪枝隐藏目录、名称含 `备份`、`backup` 或 `旧版` 的备份目录、程序环境（`venv`、`node_modules`、`site-packages`）、缓存（`__pycache__`、`dist`、`build`、`_build`、`_索引`）、临时目录（`99-临时文件夹`、`_box_xfer`、`tmp`、`temp`）、顶层 `data` 以及 `_patent-case` 案件包目录树。隐藏文件、`.DS_Store`、`Thumbs.db`、`desktop.ini`、临时文件（`*.tmp`、`*.temp`、`*.part`、`*.swp`、`*.swo`、`*.crdownload`、`~$*`、`*~`）、符号链接、不可读条目和其他非常规条目会按原因计数排除。
- 扫描根内的符号链接一律不跟随。目录和文件按确定的 UTF-8 顺序访问；在 POSIX 系统上，扫描只以只读、禁止跟随符号链接的方式打开纳入文件。

<a id="preview-and-privacy"></a>
## 预览与隐私

- 每个候选都有匿名 `previewId`，由解析后的根目录、候选相对位置和覆盖候选纳入文件的 SHA-256 指纹派生。结果不暴露原始路径、文件名或案号。发现阶段 `matterId` 为 `null`；确认接管时由调用方提供新的随机 `MatterId`。
- 内容角色（`received-original`、`draft`、`analysis`、`figure`、`workflow-record`、`unknown`）、项目提示（`application-drafting`、`office-action-response`、`reexamination-or-invalidation`、`figure-workbench`、`shared`）和区域类型都只是目录与文件名线索。每项提示都带 `requiresUserConfirmation: true`。
- `space.estimatedObjectBytes` 汇总各候选按案去重字节与未归属内容的去重字节，表示各候选分别接管且不跨案共享对象时的对象空间下限。`workspaceUniqueBytes` 和 `crossCaseDuplicateBytes` 仅作参考，记录、备份和同步开销不在此估算内。
- `exclusions` 按原因统计剪枝目录、文件和字节数。案卷日志中的产物与取代引用只有解析为扫描根内某个纳入的常规文件时才算找到；被排除、符号链接、缺失或根外目标都保持未定位。

<a id="model-experience"></a>
## Model Experience

### 接管库

#### What the model sees

本包不注册工具、提示词章节或 Session 事件，也不增加模型可见文本；`scanLegacyWorkspace` 和 `adoptLegacyCandidate` 都是直接的库调用。后续接管工具或界面负责向模型解释预览或确认结果。

#### Token effect

无；本库不增加请求 token。

#### KV Cache effect

无；它不改变模型请求或可复用前缀。

## Known Limitations and Deferred Work

- **分类只是启发式线索** —— 内容角色、项目提示和候选区域类型来自目录与文件名；扫描器不读取文档正文、PDF、OCR 或语义关系，所有提示都需要用户确认。
- **接管提交需要调用方明确确认** —— `adoptLegacyCandidate` 只提交一个指纹与确认预览一致的候选。接管未归属文件，以及把旧线索转为正式版本或决定，仍属于独立流程；本包不改动被扫描目录中的任何文件。
- **引用只在单个扫描根内核对** —— 日志引用只有解析为同次扫描中纳入的常规文件时才算找到；根外绝对路径、被排除的备份或临时内容、符号链接和缺失目标都保持未定位。
- **不包含同步状态** —— 发现与接管只针对本机文件系统；iCloud 下载或上传状态、多设备并发接管与冲突协调不在本包范围内。重复初始化的主记录选择由 `@deepseek-ai/dsh-patent-case` 负责。

### 开发备注

无。
