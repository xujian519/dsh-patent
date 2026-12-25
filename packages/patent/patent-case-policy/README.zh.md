---
description: "受管专利案件的会话绑定、模型与联网准入和工具执行保护。"
kind: "package-reference"
---

# @deepseek-ai/dsh-patent-case-policy

[English](README.md) | 中文

## 概述

本包为已绑定会话的模型请求、工具发出的模型与联网动作以及普通文件工具执行受管专利案件限制。它为每个会话记录一项持久案件绑定，在每次请求前读取当前限制记录，在受管会话中拒绝未适配工具，并把普通工作区文件写入登记为外部变更，而不生成公共案件提交。

## 目录

- [配置与会话绑定](#configuration-and-session-binding)
- [模型与联网准入](#model-and-network-admission)
- [工具执行策略](#tool-execution-policy)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)

<a id="configuration-and-session-binding"></a>
## 配置与会话绑定

Config.workspaces 是可选的受管工作目录绝对路径列表。为空时，服务使用已挂载的 ctx.patentCase 工作目录，使两个服务共用一份配置。配置的工作目录不得互相重叠。Config.localProviders 列出接收方为本地的模型提供方路由，其他提供方均按远端分类。

配置的工作目录进入持久 `managed-local` 模式后，其中尚未绑定会话不能再使用未适配工具，已适配工具必须给出已接管的 MatterId 以便受管解析器绑定会话，在案件接管或可读文件绑定可用前，普通文件写入返回 `CASE_NOT_ADOPTED`；未能在该工作目录解析到受管案件的已适配调用不会回退到旧案卷存储。读取仍可用于旧案核对，未经激活的工作目录保持原有旧行为。

ctx.patentCasePolicy.bindSession(agent, { workspaceRoot, matterId }) 把一个 Agent 会话绑定到一个已锚定案件。同一案件的重复绑定保持幂等，冲突重绑会被拒绝。绑定是持久化的 patent-case/session-binding 事件；分叉会话继承该绑定，格式无效、互相冲突或工作目录不再受配置管理的绑定会失败关闭。

尚未绑定的会话如果读取的文件只对应一个当前存在的物化案件，或所在工作目录只锚定了一个案件，会在文件工具执行前自动绑定。缺失或不可读的历史绑定不参与该匹配。多案件的模糊目标返回 CASE_NOT_ADOPTED，要求明确选择案件。

`ctx.patentCasePolicy.resolveManagedToolOperation(exec, request)` 根据会话的持久绑定、稳定案件 ID、调用 ID、动作、当前限制代次和指定领域类型中具有生效版本的唯一当前资源版本，为已适配工具调用构造确定性操作。尚未绑定的会话调用 Matter 形式的案件 ID 时，如果该案件只在一个已配置工作目录中接管，会先绑定会话；旧案号仅在工作目录仍为 `legacy` 时走旧路径；`managed-local` 中缺少有效已接管 MatterId 的未绑定调用以 `CASE_NOT_ADOPTED` 失败。缺少、重复或有待解决分支的目标资源，以及冲突的案件 ID，都会失败关闭。请求也可以点名显式的已提交资源版本；非空版本要求资源属于已绑定案件、在给出领域类型时与之相符、解析到唯一已提交版本且内容可用，出现分支后仍可选定较早的已提交版本。显式空版本表示既有资源或新派生资源的首个版本，因此资源记录可以尚不存在；资源已存在时仍须与请求的领域类型相符。`newResources` 声明资源领域类型，策略根据会话、工具调用、案件与操作键派生确定性的资源 ID；派生的资源 ID 一并进入操作基准版本与限制维度。`operationKey` 用于区分同一次工具调用中的多个受管操作。`caseLevel` 声明不带资源基准的案件级操作；它拒绝同时声明基准版本、目标领域类型或新资源，并在限制准入中省略 `resourceIds`，使有效限制按整个案件评估。

<a id="model-and-network-admission"></a>
## 模型与联网准入

服务监听最终路由和提供方选择之后的终端 llm/request-admission 事件。Agent 请求、上下文压缩、会话标题生成、携带在线绑定会话 ID 的直接调用以及提供方重试都会读取当前案件投影。绑定会话按“携带整个案件”保守处理：评估时提供全部当前资源 ID 和修订媒体类型。model.call 会把对话用途或明确辅助用途与 conversation、精确用途字符串、本地或远端分类、提供方 ID 和提供方/模型路由进行匹配。

拒绝会在适配器分派前返回不可重试的 REQUEST_BLOCKED。委托子会话的在线父链若解析到已绑定会话，则在模型、联网与工具准入中继承该绑定。缺少案件服务、绑定无效、限制记录存在安全问题以及案件状态变化或不可读时均失败关闭。DeepSeek 适配器会在请求级文件上传重试和过期文件重试前调用同一个准入回调；没有内部重试的适配器无需增加检查。

已适配的专利工具在自身模型或联网动作前调用 assertOperationAllowed({ context, workspaceRoot, request })。该方法通过 ctx.patentCase.readOperationResult 验证宿主签发的 OperationContext，要求当前限制代次与上下文代次一致，并评估明确提供的维度或整个案件的默认维度。registerManagedTool(name) 声明一个受信任的已适配工具，其释放函数会撤销声明。

`resolveManagedToolBinding(exec, caseId?)` 按同一会话与工作目录规则解析绑定而不启动操作，供宿主在产生副作用前拒绝未适配的受管调用。对受管制品工具，`resolveManagedToolOperation` 提供 `patent-case-tools` 使用的 `OperationStartRequest` 与精确限制维度；仅带 `caseId` 的已适配工具选择共享 `patent.figure.workbench` 投影，只有在项目投影时报告 `REFERENCE_MISSING`。工具适配器会在每次委托读取或写入前重新核对当前策略与会话绑定；授权、状态或组合不可用时，分别以 `POLICY_DENIED`、`RESTRICTION_CHANGED` 或 `SERVICE_UNAVAILABLE` 失败。绑定核对、受管操作解析与模型准入会按 `APPLICATION_CASE_CAPABILITIES` 读取投影，使项目、兼容身份与交接提交仍可遍历。

`registerManagedCoordinationTool(name)` 与 `registerManagedPureComputeTool(name)` 声明已审计、无需 `CaseToolScope` 即可在已绑定或受管会话中运行的工具。编排类声明用于只接触设备侧编排状态的工具；纯计算类声明用于不读写案件、不发起模型请求的确定性工具。两者都拒绝内置文件、联网和交互工具以及三类受管目录中的重复名称，返回释放函数，并继续经过同一模型请求准入与工具执行链。`registerManagedTool(name)` 仍用于通过案件作用域读写案件内容的工具。

<a id="tool-execution-policy"></a>
## 工具执行策略

tools/pre-execute、单调 ctx.tools.guard() 与 tools/execute 构成一条执行链。工具访问类别取自各注册工具的 `access` 元数据（`file`、`network` 或 `interactive`），而不是硬编码工具名，因此改名或新增的内置工具会保持其分类。文件系统解析、补丁解析、Agent 查找与模型请求准入通过 `src/ports.ts` 的窄端口访问宿主，并由 `src/adapters.ts` 绑定到 Cordis 服务；策略服务自身只依赖这些端口契约。read、read_image、write、edit 和 apply_patch 等文件访问工具的目标通过文件系统端口（由 ctx.fs 支撑）解析，包容性检查前会跟随符号链接。读取或写入受管工作区中的 _patent-case 会以 TOOL_NOT_ADAPTED 拒绝。apply_patch 在工具体执行前解析并检查每个新增、更新、删除和移动目标。尚未绑定的旧式文件写入或已适配工具调用会在整个派发期间持有工作目录模式写入屏障，运行时取得屏障后再次核对模式：模式激活先完成时以 `CASE_NOT_ADOPTED` 拒绝旧式写入，旧式写入仍在进行时激活以 `CONCURRENT_WRITE` 失败。

对绑定工作区中可读文件的写入只作为外部变更放行。已派发调用的工具体可能改动任一获准目标时，会话记录包含调用 ID、工具和后端显示路径的 patent-case/external-change：成功结果（含 apply_patch 的结构化部分完成结果）、派发后取消产生的 `ABORTED` 结果或文件系统 `FS_ABORTED` 失败，以及上述结果被下游 tools/post-execute 监听器拦截或下游监听器抛错的情形。记录会在下游监听器错误传播前完成，因此最终工具结果以错误结束时标记仍会写入。派发前被拒绝（策略拒绝、审批不可用、被拒绝或被取消、派发前取消）以及工具体失败但未改动任何文件的调用（edit 失配、patch 预检拒绝、写入失败）不记录任何内容。该标记是审计记录，永远不是公共候选或提交。写入另一个受配置管理的工作区返回 WORKSPACE_CONFLICT。绑定会话中，或工作目录位于含已锚定案件的工作区中的会话中，未适配工具返回 TOOL_NOT_ADAPTED；ask_user_question 仍可使用。

web_fetch 和 web_search 在绑定会话中评估 network.fetch 限制，可用时携带目标主机名和用途标签。缺少 URL、目标无效或案件状态不可读时失败关闭。未绑定的旧目录保持现有工具行为。

<a id="model-experience"></a>
## 模型体验

无，因为本包不注册工具、提示段或模型可见文本；它改变准入结果，并返回带可行下一步的稳定错误类别。

#### KV Cache 影响

无；本包改变准入结果和仅记录日志的事件，不改动工具声明或提示词。

<a id="known-limitations-and-deferred-work"></a>
## 已知限制与后续工作

- **会话级来源**——绑定会话按携带整个案件处理，因为普通对话可能引用任何案件资源；在已适配工具记录精确材料引用之前，按资源限定的规则可能过度阻断。
- **无法检测手工粘贴**——任意文本粘贴进未绑定会话后，仅凭字节无法判定其为案件材料。受管工作应使用绑定会话，外部工作应使用清洁会话。
- **未适配工具失败关闭**——在适配器注册并执行 OperationContext 检查前，shell、检索及其他会接触案件的工具在受治理会话中保持不可用；普通文件工具已直接处理。
- **继承绑定较保守**——分叉会话继承绑定且不能清除；工作目录移出配置根目录后，应使用新的清洁会话。
- **本地提供方需显式分类**——除非部署配置在 localProviders 中列出，未知提供方均按远端处理。

### 开发备注

无。
