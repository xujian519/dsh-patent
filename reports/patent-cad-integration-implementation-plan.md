# 专利附图与 CAD 建模源贯通实施方案

状态：实施计划（2026-12-24 代码评审后修订），尚未开始编码。

基线：本文以本仓 commit `3878c333d5c`（2026-12-24）、外部插件 `dsh-cad-studio` v0.50.0 和 `neka-nat/freecad-mcp` v0.1.35 为对照。`dsh-cad-studio` 不在本仓、不作为包依赖（沿用 `.agents/plans/2026-12-21-patent-figure-cad-studio-optimization.md` 的裁决：外部只作参考，不 vendoring）。文中 `patentCadSources`、`cad_source_bundle` 等名称都是建议名，进入实现前由接口评审确定。

本次修订说明（对照本仓代码核实后的主要改动）：

- 明确版本术语：仓库中 `PdirDocument.version` 为 `1`（PDIR-S），`StructurePayload` / `AssemblyPayload` 的 `version` 与图型插件 `version` 均为 `1`，`PdirGeometry.version` 为 `2`，`DrawingArtifact.version` 才是 `2`（工具文档中的“PDIR v2 制品”指 `DrawingArtifact` v2）。下文不再混用“PDIR v2”。
- 不改已发布的 `payloadSchema`、图型插件 `version` 和 `DRAWING_TYPE_REGISTRY_VERSION` 作为本期默认路线；新增来源/映射/状态引用通过 `PdirDocument.sources`、`DrawingView.sourceContent` 及既有 `callouts[].point3d` / `callouts[].model` 字段承载。
- 明确来源引用进入哪些摘要：进入 `document.sources` 或 `view.sourceContent` 的引用同时进入 `semanticDigest` 与 `artifactDigest`，换来源必须重走 `figure-semantic` 审批；禁止只放 `supportingEvidence` 充当审批绑定。
- 区分 legacy `ArtifactStore`（`patent-workflow`）与受管 `CaseToolScope`（`patent-case-tools`）两套存储与作用域端口；模型与建模源文件字节需要二进制安全的内容寻址存储，不再只用原始路径字符串作 `ref`。
- `patentCadSources` 采用宿主侧门面 + 多提供方注册模式；已落盘来源的重读校验只依赖宿主内容寻址存储，不要求外部 CAD 插件在线。
- 补充 `reuse` 复用键、影响报告反查来源、可信 `evidence-confirmation` 回执、keyless 会话快照、配置项与持久化核查等仓库门禁要求。
- **评审修订**：保持旧制品索引 `version: 1` 不变，新增与运行记录无关的 CAD 资源目录；部件身份改由独立、不可变的部件登记表拥有，标号只是属性；公开流程统一为“导入 → 登记映射 → 解析快照 → prepare/build”；补充可调用的导入、登记与解析入口以及一个真实参考适配器的外部交付要求。
- 来源完整性改用 `sourceIntegrity: verified | failed | not_assessed`，预览工具不再返回容易被理解为整体合规通过的 `sourceStatus: passed`。遮挡标号和豁免授权分别采用明确规则，不再保留实现时二选一。

## 1. 目标与完成标准

目标是把现有“先在外部 CAD 插件建模，再导出 STEP/BREP，最后交给专利附图工具”的人工流程，变成一条可发现、可校验、可回读的证据链。

完成后，使用者可以从正式机械附图的任意标号追到以下对象：

1. 专利案件（`caseId` 或受管 `ProjectRef { matterId, projectId }`）和项目中的稳定部件身份；
2. 附图、视图和可见锚点；
3. CAD 零件、实例或特征；
4. 建模源、参数和导出参数；
5. 实际用于投影的模型文件本体（已持久化到内容寻址存储）及其摘要；
6. 几何检查、装配状态和人工决定（绑定可信审批回执）。

完成标准：

- 正式机械结构图（`mechanical.structure`）和装配图（`mechanical.assembly`）可以声明并验证一个 CAD 来源；来源不匹配、导出缺失、摘要不符或跨案/跨项目引用均明确失败。
- 专利部件身份不依赖 `Face13`、世界坐标、`model_paths` 数组下标，也不依赖当前 `compileProjection` 按 `assembly_part_<figureId>_<calloutIndex>` 现造的组件 id。拓扑变化后，系统重新解析或报告失效。
- 所有旧制品保持可读且可重算检查：包括走 `assertDrawingArtifactV2`（`figure-artifact-content.ts`、`pdir-checks.ts`）的读取与 PDIR 检查路径。缺少来源信息的旧制品和旧调用报告 `not_assessed`（或按配置门禁档告警），不补造来源。
- 审批继续绑定精确制品：来源、映射或几何发生变化后，旧的 `figure-semantic` 与 `figure-delivery` 回执均不能继续有效（具体覆盖字段见 §4.5）。
- 专利规则、通过条件和版式仍由本项目决定；外部 CAD 插件只提供建模、几何事实和派生产物。

## 2. 范围

第一阶段交付来源绑定、稳定部件映射、几何准入和工作状态。第二阶段增加权项事实证据、三维复核意见和复杂线稿策略（对应 §6 阶段 4–6）。

本期不做以下工作：

- 不在 `patent-tools` 内实现新的 CAD 内核、特征建模器或约束求解器；
- 不把 CAD Studio 的工程图、尺寸、BOM、标题栏或球标引入专利附图；
- 不让系统自动判断一个 CAD 构造在法律语义上等同某项权项特征；
- 不把 FreeCAD MCP 的空间意见文件作为案件审批记录；
- 不就地修改已发布的 `PdirDocument`（保持 `version: 1`）、`DrawingArtifact`（保持 `version: 2`）或已发布的图型 `payloadSchema` 的形状，除非先完成 §4.6 的 `typeRef` 历史版本兼容改造；
- 不为图面引入尺寸文字标注（含孔径文字，如 `4×Ø6`）。

## 3. 模块责任

| 模块 | 责任 |
| --- | --- |
| `patent-core` | 版本化数据类型、纯校验、`canonicalJson`/`contentDigest` 摘要复用、几何身份和状态词汇；不读写文件或启动 CAD。 |
| `patent-workflow` | legacy 案卷目录的旧具名制品格式保持不变；新增独立、版本化的 CAD JSON 资源目录与内容寻址读写，不把没有 workflow run 的记录混入旧 `ArtifactIndex`；不在这里新建第二套附图当前指针实现。 |
| `patent-case-tools` / `patent-case` | 受管案件的 `CaseToolScope` 端口：`matterId` / `projectId` 作用域、`putObject(Uint8Array)` / `readObject` 二进制对象存储、候选与不可变修订（`registerCandidate` / `readRevision`）、每次操作的权限复核（`ensureCurrent`）。 |
| `patent-tools` | 消费已验证的来源，运行 FreeCAD 投影，产生专利附图；持有准入条件、渲染策略、`patentCadSources` 门面（或门面内核心接口）和当前指针发布。 |
| 可选 CAD 提供方（适配器） | 建模、导出、几何测量、状态求解和定位锚点；可以由 CAD Studio、FreeCAD MCP 或其他工具实现，向 `patentCadSources` 门面注册。 |
| 专利工作台（`patent-workbench`） | 只读展示来源与失效范围；以后承载三维意见和人工确认，继续受既有能力与 `ProjectRef` 开关控制。 |

新增一个建议的可选服务 `patentCadSources`：

- **单一门面，多提供方注册**：Cordis 服务名在一个服务领域内只有一个发布者。由 `patent-tools` 发布唯一门面；真实 CAD 适配器以与它共同挂载在同一服务领域的桥接插件交付，桥接插件调用 CAD 工具已有的公开接口，再通过门面的 `registerProvider` 注册。外部进程或另一个 realm 中的插件不能自行发布同名服务，也不依赖隐式全局注册表。注册经 `ctx.effect()` 登记并返回 disposer；`Context` 通过 declaration merging 声明 `patentCadSources`，消费方用 `ctx.get('patentCadSources')` 并对 `undefined` 明确分支。
- **只负责需要外部能力的动作**：从当前 CAD 会话导入建模源、测量/几何检查、解析提供方命名空间内的活对象、生成派生状态。它只返回内容和事实；宿主负责核对、计算精确摘要、写入内容寻址存储和发布当前指针。提供方自报的哈希和成功标志不是可信事实。
- **不负责已落盘制品的离线重读**：已写入 CAS 的清单、映射表和模型文件由宿主直接从 CAS 读取并按 sha256 核对。提供方未安装或离线时，历史来源仍能完整复核。
- 不要直接依赖 `cad_studio_*` 工具名。CAD Studio 只是一个提供方；人工导入的现有 STEP/IGES/BREP 走宿主本地导入路径（`export-only`），不经过外部服务。

## 4. 持久数据

### 4.1 `cad_source_bundle` v1

一个不可变 JSON 清单，引用已经存入内容寻址存储的文件。建议字段：

- `schemaVersion: 1`；
- `provenanceLevel`：`authored`、`export-only` 或 `reference-only`；
- 提供方身份、适配器版本和实际 CAD 内核版本（人工导入时提供方记为宿主导入器及版本）；
- 建模源文件条目：除 `SourceContentRef` 外还显式记录 `role`（特征文档、脚本、参数、草图等）、`format`、`encoding` 和仅供展示的安全文件名提示；`.FCStd`、脚本和参数文件即使都用 `'application/octet-stream'`，也不能靠落盘扩展名猜类别；
- 导出文件引用：`SourceContentRef[]`（实际用于投影的模型文件字节，格式含 STEP、IGES、BREP，`mediaType` 使用已发布的 `'model/step'`、`'model/iges'`、`'application/octet-stream'`），以及单位与导出选项；约定导出统一为毫米（IGES/BREP 文件本身无单位声明，`freecad-renderer.ts` 已注明按数值读入，清单中的 `unit` 字段只是元数据，不能替代导出前换算或毫米约束）；
- 几何身份：规范化算法版本和不能代替精确摘要的比较值；
- 来源限制：例如只有导出文件时明确写“不能从此包重建建模过程”。

`authored` 含建模源与导出文件；`export-only` 只有实际模型文件；`reference-only` 用于不能由 CAD 证明的示意图或外部附图。三者是不同的证据水平。不能把人工导入的 STEP 标成 `authored`。

所有清单内嵌或引用的 `SourceContentRef` 必须满足现有 `requireSourceContent`：`sha256` 是裸 64 位小写十六进制（不含 `sha256:` 前缀），`mediaType` 在 `SOURCE_MEDIA_TYPES` 内。注意 `patent-case` 的 `Digest` 带 `sha256:` 前缀，写入 `SourceContentRef.sha256` 前必须剥离并校验格式。

精确文件摘要用于制品身份和审批。几何身份用于解释两次导出之间的技术变化；它不使新文件取得旧审批。首个版本只记录来源提供方的算法和结果，不在专利核心自创通用几何相等判据。

### 4.2 部件登记与 `cad_binding_table` v1

案件或项目另存不可变、版本化的 `cad_component_registry`。登记项的主键 `componentId` 创建后永不改变，名称和别名可以修改，标号继续由标号表管理并引用同一 `componentId`。改号、改名或同一个 CAD 对象出现在多个图中都不改变部件身份。登记表具有独立当前指针；进入附图制品的是明确版本，不能引用可移动当前指针。

旧记录中以标号充当 `componentId` 的值不自动迁移。只有调用方逐项确认“旧标号对应哪个登记部件”时才能形成迁移记录；未确认的记录继续走旧路径。名称相同、CAD 对象位置接近或标号相同都不足以建立身份。

映射表把一个专利部件身份绑定到 CAD 对象，每次保存产生新的不可变版本（内容寻址 JSON，`SourceContentRef` 可引用）。建议一行包含：

- `componentId`：必须存在于同一作用域指定版本的 `cad_component_registry`；映射表引用该登记版本；
- `cadObject`：提供方命名空间中的文档、对象或实例引用，保持不透明；
- `role`：零件、子装配或几何特征；
- `anchorRules`：允许从哪些语义特征取锚点（例如轴线端点、材料外表面或投影外轮廓），每条规则有稳定 `ruleId`；
- `resolution`：最近一次已验证的来源版本（bundle ref）、解析结果和状态。

`Face13`、边编号或一个世界坐标可以是解析提示，不能成为长期身份；`GeometryAnchor.id` 含视图内候选序号 `anchor:<viewId>:<componentId>:<ordinal>`，同样不得作为跨版本持久身份。没有唯一匹配、对象已删除或规则无法执行时，结果分别是 `ambiguous`、`missing` 或 `not_assessed`。不得因为位置碰巧接近就自动接回旧标号。

映射表的不可变版本 JSON 用 `SourceContentRef`（`mediaType: 'application/json'`）引用；映射表的**当前指针**单独存放、单独管理，且引用进 PDIR 的只能是映射表**不可变版本**的 ref + sha256，绝不引用可移动的当前指针。

### 4.3 派生状态

同一建模源可以有装配、实施例工作位置和爆炸三个状态（建议词汇 `assembled`、`working`、`exploded`）。每个状态形成独立、不可变的派生导出文件（实际模型字节入 CAS）与一份派生状态清单 JSON（记录父来源 bundle ref、状态类型、作者给出的参数或关节值、提供方版本和生成结果摘要），状态清单同样用 `SourceContentRef` 引用。

本项目继续负责投影、标号和版式。CAD 提供方负责求得实例位姿并生成可投影的模型文件。作者指定状态导出的模型已烘焙位姿，交给现有投影路径时载荷中的 `exploded` 保持缺省/`false`；现有 `exploded: true` 自动爆炸（按包围盒中心第一主成分拉开）保留为明确标记的启发式功能，不冒充作者指定的爆炸状态。

### 4.4 几何事实与人工决定分开保存

“模型有一个贯穿开口”“两个零件在该状态重叠”是几何事实；“该开口就是权项中的散热孔”是专业判断。两者使用不同记录：

- 几何事实记录来源 bundle 版本、工作状态引用、提供方、算法版本和单位；
- 专业判断**不得只保存裸的 `confirmedBy` / `confirmedAt` 字符串字段**（仓库纪律：普通 JSON 字段不构成证据，模型可手写）。必须复用宿主签发的 `ApprovalReceipt` `scope: 'evidence-confirmation'`（`evidenceDigest` 覆盖事实集合、来源版本、映射版本与工作状态引用）和 `EvidenceRef` 的 `'user-confirmed'` 分支（`confirmationReceiptRef`、`confirmedBy`、`confirmedAt`、`basis`），由宿主审批服务签发并带 HMAC 签名。

### 4.5 来源、映射和状态引用进入制品与摘要的规则

已核实现有摘要覆盖范围：

- `caseSemanticDigest` = 排除 `semanticConfirmation` 后的整个 `PdirSemantic`（含 `document.sources` 与 `document` 全部字段）的 canonical JSON sha256（`patent-tools/src/figure/pdir/expectation.ts`）。因此任何写进 `document.sources` 或 `view.sourceContent` 的引用都会改变 `semanticDigest`。
- `figureSourceDigest` 覆盖 `typeId`、`payload`、经 `collectFigureSources` 收集的来源（`view.sourceContent`、`payload.sourceContent`，以及 `ref` 命中 `modelPaths` 的 `document.sources` 项）与标号。当前 `collectFigureSources` 按 `source.ref === modelPaths` 字符串匹配模型来源；若模型 `ref` 改为 CAS 引用，必须同步改这里，不能依赖路径字符串相等。
- `recomputeDrawingArtifactDigest` 覆盖 `caseSourceDigest`、`caseSemanticDigest`、`figureSourceDigest`、`typeRef`、`styleRef`、`configDigest`、`environmentDigest`、`engine`、`ruleVersion` 和整个 `pdir` 快照；**不覆盖** `supportingEvidence` 与 `chain`。
- `figure-delivery` 回执绑定 `artifactDigest + semanticDigest + deliveredSvgSha256`（不绑 `artifactRef`）；`figure-semantic` 回执绑定 `semanticDigest`。`artifactRef` 是对含 `chain` 的完整 artifact canonical JSON 取的摘要，内容不同会改变存储 ref。

据此确定本方案的绑定规则：

1. **主绑定位置**：已验证的 `cad_source_bundle`、指定版本的 `cad_component_registry`、`cad_binding_table` 与解析快照 `SourceContentRef` 写入 `PdirDocument.sources`（沿用并扩展 `mergeModelSources` 或通用 `mergePdirSources`）；实际投影用的导出模型文件 `SourceContentRef`（CAS ref + sha256 + mediaType）写入对应 `DrawingView.sourceContent`，并同步进 `document.sources`（编译期 `assemblePdir.collectSources` 已收集 `view.sourceContent`，编译后合并需显式保证两处一致且同 `ref` 摘要一致）。同步调整 `collectFigureSources`，确保清单与模型 CAS 引用进入 `figureSourceDigest`，而不是只依赖 `ref === modelPaths` 匹配。
2. **审批后果明确化**：由于来源引用进入 `document.sources` / `view.sourceContent`，绑定或更换来源会改变 `caseSemanticDigest` 与 `artifactDigest`。因此**来源绑定后的 `build` 必须持覆盖该来源绑定的 `figure-semantic` receipt**；来源变化后旧 `figure-semantic` 与 `figure-delivery` 回执同时失效。首次绑定应在调用 `prepare` 之前完成，让 `prepare` 直接对已含来源的 PDIR-S 返回 `semanticDigest`，一次审批即可。
3. **禁止用 `supportingEvidence` 做主绑定**：可以把清单 ref 额外放进 `artifact.supportingEvidence` 便于检索，但它不进 `artifactDigest`，单独放在那里会导致换清单后 `figure-delivery` 审批仍然有效，明确禁止作为唯一绑定。
4. **`modelPaths` 与 `ref` 分工**：`structure.modelPaths` / `assembly.modelPaths` 继续保存传给投影解析器的路径字符串（满足现有 `payloadSchema`），而 `SourceContentRef.ref` 使用 CAS 内可重读引用（如 `figure-sources/<sha256>.step` 或带 scheme 的对象引用并配解析器）。`collectFigureSources` 改为按视图关联或来源角色集合收集，不再按路径字符串猜匹配。

### 4.6 制品摘要与 `typeRef` 不变量约束（保护旧制品）

`figureTypeRef(typeId)` 从当前唯一注册的插件计算 `{ id, version, registryVersion: DRAWING_TYPE_REGISTRY_VERSION, digest: contentDigest({ ..., payloadSchema }) }`；`assertDrawingArtifactV2` 要求历史 `artifact.typeRef` 与当前重算值完全相等。因此：

- 阶段 1–5 **不修改** `STRUCTURE_PAYLOAD_SCHEMA`、`ASSEMBLY_PAYLOAD_SCHEMA`、`SECTION_PAYLOAD_SCHEMA`，不 bump 投影插件 `version`（保持 `1`），不 bump `DRAWING_TYPE_REGISTRY_VERSION`（保持 `2`）。来源、映射版本、状态清单均通过 `document.sources`（`SourceContentRef`，`mediaType: 'application/json'`）承载；锚点结果写既有 `callouts[].point3d` / `callouts[].model`。
- 若未来（如阶段 6 扩展 `hatch` 或 `payload` 字段）确需修改上述任何一项，必须先单独立项把 `figureTypeRef` / `assertDrawingArtifactV2` 改为按 `artifact.typeRef.version` 查找历史插件与 payload schema 校验（或提供等效的历史 schema 解析），并补齐历史机械 v2 制品在 `figure-artifact-content.ts` 与 `pdir-checks.ts` 路径上的可读性回归，才允许改 schema。未做该前置改造时不得修改 payload schema。

## 5. 用户流程

1. **导入**：建模者或代理在 CAD 插件中完成零件、参数和装配，先做测量、几何检查与导出回读。真实适配器或模型可见的人工导入工具调用同一个宿主导入操作；宿主计算原始字节 sha256、写入二进制安全内容寻址存储，生成 `cad_source_bundle` 并返回不可变引用。人工导入工具是首个里程碑的正式入口，不能只存在于测试辅助函数中。
2. **登记部件和映射**：宿主创建或选择指定版本的 `cad_component_registry`，再保存引用该登记版本的 `cad_binding_table`。登记和映射都通过可调用操作完成；修改生成新版本，当前指针独立推进。
3. **解析映射快照**：制图员调用独立的映射解析动作，提供不可变模型来源、登记版本和映射版本。`patentCadSources` 路由到指定提供方，返回对象引用、候选锚点和模型下标；宿主把它保存成不可变 `cad_mapping_resolution`。没有真实提供方时明确报告能力缺失。
4. **prepare**：工具只接收已经落盘的 `cad_source_ref`、可选的 `cad_component_registry_ref`、`cad_mapping_resolution_ref` 与 `cad_state_ref`。它从 CAS 重读并核对，把来源引用写入 PDIR-S，把快照中的 `point3d` 与 `model` 下标写进既有 `callouts`，返回 `semanticDigest`。`prepare` 不调用提供方解析对象，不写新 CAS 文件，不签发审批。
5. **build**：宿主从 CAS 重读同样的不可变来源、登记、映射快照和实际模型，核对跨引用与摘要（不调用外部 CAD 插件），校验 `figure-semantic` receipt 和对应准入规则，再运行既有 FreeCAD 投影、PDIR-G 求解、渲染检查、制品存储与当前指针发布。
6. **更新模型**：产生新来源 bundle、解析快照和必要的派生状态。系统比较旧、新版本，列出受影响的图、标号、说明书段落和覆盖判断。它只报告影响范围，不自动迁移审批；受影响图重新解析快照，再依次 prepare、审批和 build。

## 6. 实施阶段

### 阶段 0：用真实样例固定契约

目的：先证明需要保存的信息足够，又不被某一个 CAD 插件的数据布局绑住，并用真实代码验证摘要与存储行为。

任务：

- 用 CAD Studio 建一个含参数、孔和两个装配零件的样例，并记录实际导出内容（`cad_studio_*` 只作样例生产手段，不进接口契约）；
- 再准备一份只有 STEP 的人工导入样例（`export-only`）；
- 写出两类样例的 `cad_source_bundle`、映射和状态清单，核对所有内嵌 `SourceContentRef` 通过 `assertDrawingArtifact` 同款的 `mediaType` / 64 hex `sha256` 规则；
- 明确哪些字段由宿主计算（文件 sha256、CAS ref、规范化 JSON 字节）、哪些由提供方报告（CAD 内核版本、几何指纹、测量值）、哪些由作者提供（工作状态参数）以及哪些由有权限的人确认（`evidence-confirmation` receipt，不能与普通作者输入混同）；
- **用代码 spike 验证 §4.5 的摘要矩阵**：把清单 `SourceContentRef` 放进 `document.sources`、把导出模型 `SourceContentRef` 放进 `view.sourceContent` 后，实测 `caseSemanticDigest`、`caseSourceDigest`、`figureSourceDigest`、`artifactDigest` 的变化及 `approveSemanticPdir` 的通过/拒绝行为，确认不修改任何 `payloadSchema` 也能完成绑定，且 `assertDrawingArtifactV2` 通过。
- 用 spike 验证二进制建模源（如 `.FCStd` zip 字节）写入与读回后 sha256 逐字节一致（验证不经过 UTF-8 字符串转换）。

退出条件：同一份映射 schema 能描述 CAD Studio 的来源和只有 STEP 的来源；清单中没有主机绝对路径（文件定位靠 CAS ref）、任意脚本路径或提供方自报的权威摘要；spike 确认引用位置与 §4.5 摘要矩阵一致。

### 阶段 1：先交付来源完整性

这是第一个可以独立发布的版本（对应“仅来源绑定”，部件映射在阶段 2）。

任务：

1. **核心类型与纯校验（`patent-core`）**：在 `packages/patent/patent-core/src/figure/` 新增 `cad-source.ts`（建议名），声明 `cad_source_bundle` v1、`provenanceLevel`、严格 JSON 读取（未知版本/未知必填字段 fail loud）、规范化序列化（复用现有 `canonicalJson` / `contentDigest`）和纯一致性检查（`authored` 必须有建模源和导出文件、文件 sha256 格式、`mediaType` 白名单、无路径型 ref 越界等）。从包入口导出类型与函数并补 JSDoc（含 `@param`/`@returns`）。
2. **二进制安全的内容寻址存储**：
   - **legacy `caseDir` 路径**：旧 `artifacts/index.json`、`ArtifactName`、`ARTIFACT_SPECS`、`ArtifactMeta` 和 `putContentAddressed` 的含义保持不变。为 `cad_source_bundle`、`cad_component_registry`、`cad_binding_table`、`cad_mapping_resolution`、`cad_state_manifest` 与 `cad_admission_waiver` 增加独立的 CAD JSON 资源目录和目录文件；资源名、版本、摘要和可读引用由新接口验证，不要求伪造 workflow run 元数据，也不要求旧 `listArtifacts()` 收录。受管案件使用 `CaseToolScope.putObject` 与显式资源修订记录，不复用依赖 run 的制品索引。
   - **模型与建模源文件字节**：新增二进制 CAS 写入/读取（例如 `writeImmutableBytes` / `readImmutableBytes`，直接对 `Buffer`/`Uint8Array` 计算 sha256，写后 `chmod 0o444`、读回按原始字节复核摘要，参照 `writeImmutableSource` 的不可变模式但不做 UTF-8 转换）。legacy 落 `caseDir/figure-sources/<sha256>.<ext>`；受管案件落 `CaseToolScope.putObject(Uint8Array)`（按 `matterId` 存对象），适配器负责 `Digest`（`sha256:<hex>`）与 `SourceContentRef`（裸 64 hex `sha256` + 可定位 `ref`）之间的转换。
3. **存储落点归属**：清单与映射 JSON 的 CAS 读写封装放在宿主侧存储适配模块；`patent-workflow` 只扩展通用 `ArtifactStore` 能力，不把来源业务逻辑塞进通用存储。当前指针**不在 `patent-workflow` 新建**，复用 `patent-tools/src/figure/pdir/source-store.ts` 已验证的 `writeImmutableSource` 模式（扩展二进制版本）与 `publishCurrentPointer`（文件锁 + `expectedBaseRef` CAS）模式；来源 bundle 的当前指针单独命名（不与 `figure-sources/current/fig<N>.json` 混用）。
4. **可调用入口、`patentCadSources` 门面与真实适配器**：在 `patent-tools` 提供模型可见的来源导入工具，调用统一宿主导入操作并返回不可变引用；同时声明 `Context['patentCadSources']`，实现单一门面、provider 注册表和 `ctx.effect()` 生命周期。仓库内测试提供方只验证契约；首个里程碑另要求在独立插件仓库交付至少一个真实参考适配器，能读取 CAD Studio v0.50 的真实导出与模型对象标识，并由双方契约测试固定。人工导入工具与真实适配器调用同一宿主校验和存储操作。提供方未安装不影响已落盘来源的重读和机械图构建。
5. **来源作用域与项目隔离**：
   - legacy 调用（现有 `build_pdir_figure_artifact` 走 `case_id` + `caseDir` + `artifactStore`）保持可用，作用域键含 `caseId`（核对 `caseDir` 与 bundle 记录的作用域一致）。
   - 受管调用接入 `src/managed-scope.ts` 的 `resolveManagedToolAccess`（或明确的受管导入入口），获得 `CaseToolScope` 的 `matterId` / `projectId` / `ensureCurrent` 权限复核。`build_pdir_figure_artifact` 若声明支持受管项目构建，需补项目作用域解析（当前参数只有 `case_id`，没有 `project_id`/`matter_id`）；不支持时明确报错，不得静默写入共享兼容目录。当前指针键包含完整作用域（`caseId` 或 `matterId + projectId`），满足“不同项目得到隔离的当前指针”；不同项目引用同一不可变 CAS blob 允许共享字节，但当前指针和映射作用域互不覆盖。
6. **机械正式构建绑定来源**：
   - 在 `build_pdir_figure_artifact` 参数（`PARAMETERS`）增加统一形状的不可变引用：`cad_source_ref`、可选 `cad_component_registry_ref`、`cad_mapping_resolution_ref` 与 `cad_state_ref`，每个都使用 `{ ref, sha256, mediaType }`；不接收映射表当前指针。同步更新输入输出 JSON Schema。
   - 在 `prepare` 与 `build` 两侧以完全相同的纯 CAS 读取逻辑重读清单与模型字节、核对 sha256（原始字节哈希，非 UTF-8 字符串重编码哈希），调用纯校验核对 `provenanceLevel` 与文件清单，再执行 §4.5 的来源合并与 `view.sourceContent` 写入。模型导出字节在本次构建前已写入 `figure-sources/<sha256>.step`（或对应受管对象库），替换或补充当前仅存外部路径的 `projection-sources.ts` 行为。
   - 同步修改 `figure/pdir/projection-sources.ts` 与 `figure/pdir/expectation.ts`：模型来源的 `SourceContentRef` 使用可重读的 CAS ref，且 `collectFigureSources` 不再只按 `ref === modelPaths` 收集（确保清单与模型摘要都进入 `figureSourceDigest`）。`freecad-pdir.ts` 继续接收解析后的本地模型绝对路径列表（`resolvedModelPaths`），投影前从 CAS ref 解析到受限目录内的实际文件，不执行任何来自清单的脚本。
   - **主要落点修正**（在原计划基础上补全）：
     - `packages/patent/patent-core/src/figure/`（新清单类型与纯校验）；
     - `packages/patent/patent-workflow/src/artifacts/`（新增独立 CAD 资源目录及读取器，不改旧 `store.ts` 的索引格式）与 `packages/patent/patent-case-tools/src/managed-artifacts.ts`（受管对象与显式资源修订）；
     - `packages/patent/patent-tools/src/figure/pdir/`：`artifact-build.ts`、`projection-sources.ts`、`expectation.ts`、`source-store.ts`（二进制不可变写入）；
     - `packages/patent/patent-tools/src/tool/build-pdir-figure-artifact.ts`（`cad_source_ref` 参数、`prepare`/`build` 同源解析、schema）；
     - `packages/patent/patent-tools/src/tool/generate-structure-figure.ts`（见下方旧工具口径）。
7. **`generate_structure_figure` 旧工具的口径**：该工具是非 PDIR 正式制品通路（不写 `DrawingArtifact`，不要求语义回执），但支持同一套 FreeCAD 投影与复用缓存。阶段 1 让它可选接受同一 `cad_source_ref`，重读核对后将来源信息写入工具结果（同步 `STRUCTURE_FIGURE_OUTPUT_SCHEMA` 和 `structure-types.ts` 类型），并**把 bundle ref（含 sha256）与来源完整性规则版本加入 `structureReuseKey`**。来源不合法时始终失败；未传来源时维持现有行为并返回 `sourceIntegrity: 'not_assessed'`。该预览工具不返回整体 `passed` 状态，正式准入只出现在 `FigureCheckReport` 或正式构建结果中。
8. **工具结果状态词汇分离**：不把证据等级和检查结论混在一个枚举里。工具返回拆为：
   - `provenanceLevel`：`'authored' | 'export-only' | 'reference-only'`（仅在有来源时返回）；
   - `sourceIntegrity`：`verified | not_assessed | failed`，只说明来源清单与文件可重读、跨引用和摘要一致；它不是几何、映射或整图合规结论；
   - 门禁开关模式复用仓库既有 `'off' | 'warning' | 'error'`（放入 `Config`，见 §8）。

主要文档与持久化核查落点：

- 受影响包的 `README.md` 与 `README.zh.md`（及 `.i18n.yaml` 配对）、`docs/subsystems/patent-figures.md` 与 `.zh.md`（说明来源摘要、CAS 布局、门禁档与投影输入边界）、`docs/tool-catalog.md` 重新生成；
- 运行 `pnpm --silent run verify-persistence-changes` 核查是否触及 Session 持久化根类型（`SessionHeader` / Session 事件）。案卷目录 JSON 文件本身不在 `docs/persistence-schema.json` 覆盖范围内，**不需要**因新增案卷 JSON 就运行 `persistence-changes --record`；只有当工具 schema 变更实际改变了 Session 事件持久化类型时，才按 `docs/cookbook/reviewing-persistence-type-changes.md` 记录确认。

必须覆盖的行为测试：

- 清单引用的文件缺失、内容被替换（含外部原路径文件被改但 CAS 字节不变时的行为区分：投影只读 CAS 字节或重读核对后失败）或摘要不符时失败；
- 提供方报告的摘要错误不改变宿主计算出的引用；
- 同一内容重复导入得到同一 CAS ref，不同 `caseDir` / 不同 `ProjectRef` 得到隔离的当前指针；
- 只有导出文件时 `provenanceLevel` 只能是 `export-only`，伪报 `authored` 在纯校验处拒绝；
- 没有来源引用的旧制品（含历史 `drawing_artifact` v2）在 `assertDrawingArtifact` 和 `assertDrawingArtifactV2`、`pdir-checks` 路径上保持可读与检查通过，旧调用维持现有行为并返回 `sourceIntegrity: 'not_assessed'`；
- 绑定来源后改变模型字节：`semanticDigest` 与 `artifactDigest` 改变，旧 `figure-semantic` receipt 在 `build` 被拒，旧 `figure-delivery` 回执重算校验失败；
- `source-store` 不可变来源（含二进制文件）损坏后读取明确报摘要错误，不静默回退；
- 模型文件以非 UTF-8 字节（含二进制 `.FCStd` 或二进制 BREP）往返 CAS 后逐字节一致；
- 在真实 FreeCAD 投影链（`freecadcmd` 存在时运行的真实渲染测试，如既有 `figure-freecad-pdir-real.spec.ts` 同组）上，从最终机械附图能回到来源清单和 CAS 中的实际模型字节，篡改 CAS 中任一文件都会被发现。

### 阶段 2：贯通专利部件身份和 CAD 对象

前置约束：不改 `payloadSchema`（§4.6），不依赖按 `figureId + 下标` 现造的组件 id 作为长期身份。

任务：

1. **独立部件登记与稳定 `componentId`（本阶段前置任务）**：
   - 现状：`structure-render.ts` 把 `callout.numeral` 当作 `componentId`，`compileProjection` 又可按 `figureId + calloutIndex` 现造 id；`numeral-store.ts` 以调用方传入的 `componentId` 为键。标号表可以保存已有身份，却不能负责创建或证明身份。
   - 做法：新增 `cad_component_registry` v1 和独立当前指针。宿主创建不可变 `componentId`；名称、别名和状态可以修改并形成新版本。登记表不保存标号，标号表单独保存 `componentId → numeral` 的分配并引用登记版本，避免同一个对应关系有两份可改事实；改号或调整标号表不改变 `componentId`，也不产生新的部件登记版本。提供模型可见或宿主可调用的登记入口，调用方不能在登记时自选已有任意字符串来覆盖另一个部件。
   - 机械图命中指定登记版本时用其中的 `componentId` 编译；未提供登记版本的旧输入仍走原 id 规则。`compilePdir` 的 `numerals` 参数接收清洗后的登记 `componentId`，接线时统一清洗口径并处理标号冲突。
   - 旧标号即身份的记录不自动迁移。新增显式迁移操作，调用方逐项确认旧标号到新登记身份的对应关系；未确认项保留旧行为且不能进入来源绑定正式流程。跨案/跨项目核对使用作用域内的登记版本，不能靠字符串自证归属。
2. **映射表不可变版本存储**：复用阶段 1 的 JSON CAS 与当前指针机制保存映射表版本。当前指针单独管理（含 `caseId`/`projectId` 与基线比较）；映射修改产生新 sha256 与新 ref，不覆盖旧版本。进入 PDIR 的是映射表**不可变版本**的 `SourceContentRef`（放 `document.sources`），不是当前指针路径。
3. **核心锚点规则与不透明引用（`patent-core`）**：定义 `anchorRules`（含稳定 `ruleId`）、解析状态（`'resolved' | 'ambiguous' | 'missing' | 'not_assessed'`）和不透明 `cadObject` 引用类型。核心不得解析 FreeCAD 内部特征命名或插件私有标识。

   紧接提供独立的映射解析操作和模型可见工具：输入是不可变的来源、登记版本、映射版本和提供方标识，调用提供方解析候选点与模型下标，成功后写出不可变 `cad_mapping_resolution` 并返回 `SourceContentRef`。该操作是唯一允许在生成附图之前调用外部提供方的公开入口；它不修改映射表，不发布附图当前指针，也不签发审批。
4. **用 `componentId` / 映射指定标号对象，同时保留旧输入**：
   - 输入层现状：用户 `callouts` 用 `numeral`（必填字符串）+ 可选 `point3d` / `model` 描述；装配强制 `model` 下标。为不改 `payloadSchema`，工具层接受已落盘的 `cad_mapping_resolution_ref`（其本身绑定登记版本与映射版本），编译前只读取快照并整形为**既有** `callouts` 项：
     - 解析快照中的 `componentId` 经指定登记版本核对后，把其当前标号写入 `callouts[].numeral`（供现有 `compileProjection` 消费）；
     - 解析出的 3D 锚点写 `callouts[].point3d`，解析出的所属模型文件下标写 `callouts[].model`（映射服务必须给出 `cadObject` 对应本次导出文件列表中的下标，装配必填）。
   - 未传映射的旧图和人工 `point3d` 调用完全走现有 `readProjection` 与 `compileProjection` 路径，载荷逐字节不变。
5. **脚本入参协议与逐视图消隐（需要改 Python 脚本与 TS spec，但不改 PDIR `payloadSchema`）**：
   - 现状：`StructureRenderSpec.callouts[].point3d` 只有一个三维点，脚本投影到所有视图；`anchor_visibility` 用射线投射（非 HLR 片段）逐视图判定可见性并写入 manifest `anchors[].visibility`；`callout_svg` 在 `apply_anchor_visibility` 之前生成并无条件画出，遮挡锚点的引线照样进 SVG；`selectVisibleAnchor` 在 `solver/anchors.ts` 存在但生产代码未调用；机械图 `figure.annotations` 为空数组，引线/数字由脚本直画后解析成 `role: 'leader'/'numeral'` 图元。
   - 做法（扩展内部 `StructureRenderSpec` 与 `freecad-structure-script.py` 的 `PARAMS`，这些不属于 `payloadSchema`）：
     - 来源绑定路径允许为每个 callout 传**候选三维锚点列表**（由 `anchorRules` 解析，带 `ruleId`）以及按视图选择策略；脚本在每个视图内选择该视图可见的候选点（复用射线检测，必要时结合该视图 HLR 片段校验落点在该零件投影轮廓内），**按视图生成各自的引线落点**，不再强求一个三维点在所有视图都可见。
     - 若某视图所有候选均 `occluded`，普通预览可以省略该视图的引线和件号；来源绑定正式附图允许一个必需部件在个别视图中不可见，但每个必需部件必须在至少一个指定视图中可见并取得有效标号。可见性为 `not_assessed` 时报告未评估；必需部件在所有指定视图均不可见或始终未评估时，正式构建阻断，不能省略后仍报通过。manifest 对每个视图分别记 `occluded`/`not_assessed`，绝不回退到另一部件或随机顶点。PDIR-G 使用现有逐视图锚点结构记录结论，不共享跨视图可见性。
     - 旧调用（无来源映射绑定）保持脚本现有“先画引线、只回写可见性”的行为，保证旧基线 SVG 不变。
6. **消隐证据入制品（按需）**：脚本逐视图可见性结论与中间依据（使用的候选点、判定结果、脚本/算法版本）写入 `figure-sources/` 或 CAS 的 JSON 证据文件；若放入 `DrawingArtifact.supportingEvidence`，注意其只作诊断证据（不进 `artifactDigest`），正式的部件-锚点绑定已由 `pdir` 与 `figureSourceDigest` 覆盖。
7. **映射核对与现有一致性检查衔接**：映射核对输出结构化发现（`FigureFinding`，`severity: 'blocking' | 'advisory' | 'manual'`），检查：
   - 同一 `componentId` 绑到多个冲突 `cadObject`（或同一对象映射到同图多个语义互斥身份）；
   - 一图多部件共用一号：复用/衔接现有 `figure-consistency.ts` 的同号异名/标号冲突检查与 `annotation/spec-link.ts` 的 `numeral-duplicate-in-figure` 逻辑（机械图当前 `figure.annotations` 为空，不能指望标号注解自动覆盖此检查，需在部件/标号层补充或映射发现中覆盖）；
   - 未映射的必需部件（本图声明要求映射的部件清单中缺失项），结果交给现有标号与证据规则处理（`FigureCheckStatus` 四态聚合：`blocking` → `failed`，未评估/含 `manual` → `not_assessed`）。

必须覆盖的行为测试：

- CAD 内部拓扑编号（如 `Face13` 变化）改变但语义对象仍在时，绑定继续成立并得到新解析位置（使用测试提供方模拟对象引用重定位）；
- 对象被删除、重命名后无法唯一解析时分别报 `missing` / `ambiguous`，不自动吸附到最近几何；
- 一个锚点在视图 A 被遮挡时保持 `occluded`/`not_assessed`（且来源绑定路径下视图 A 不画出错误引线），其他视图可可见，同一视图不得借用另一视图的结论；
- `AnchorId` 候选序号漂移不影响映射身份（映射只存 `componentId + ruleId`，不持久化 `anchor:<...>:<ordinal>`）；
- 未提供映射的旧图仍可由人工三维点和现有 `numeral`/`point3d`/`model` 路径生成，载荷与既有 golden 字节一致；
- 映射引用其他案件或其他项目（`ProjectRef`）的部件、映射当前指针被并发推进时，明确失败（`file_conflict` 或跨案拒绝）。

退出条件：测试模型经过一次实质几何修改后，系统能列出仍有效、需移动、已失效的标号，并把变化传给复核人；旧 v2 制品读取与检查全部通过。

### 阶段 3：几何准入、状态和变更影响

任务：

1. **准入条件与 `Config` 化（`patent-tools`）**：为不同用途定义准入条件。示意图可以保留提示级问题；正式结构图和装配图在来源绑定路径下要求：清单与导出模型 CAS 字节 sha256 核对通过、所需视图非空（`normalManifest.length` 与非空几何校验）、绑定的必需锚点可解析且非遮挡/未评估（按准入档）、导出内容摘要与清单一致。实体有效、闭合、非流形、干涉和最小壁厚等条件的**适用项与阈值放进 `patent-tools/src/config.ts` 的 `Config`**（zod schema 校验 + 显式 `resolve` 步骤，不在插件里散落硬编码常量或只靠 `DEFAULT_*`）。是否通过由本包规则判定，不由提供方替本项目判定。
2. **区分宿主可重算与需外部执行的事实**：
   - 宿主**不启动外部进程即可重做**的确定性验证只有：文件存在性/可读性（在 CAS 内）、原始字节 sha256、文件大小、格式头/媒体类型与清单声明一致、单位约定检查。宿主纯 TS 代码**不能**脱离 FreeCAD 内核实现在 STEP/BREP 上做 `isValid()` 或非流形验证。
   - 几何有效性（`isValid()`、闭合壳、流形、干涉、最小壁厚）需要 `freecadcmd` 子进程（可复用本仓 FreeCAD 子进程封装新增独立校验模式，或复用投影脚本扩展字段）或可信提供方证据。注意当前 Python 预检把 `isValid()` 为假/未闭合壳写成非阻断 `modelWarnings`（`freecad-structure-script.py:210-218`），PDIR 路径只并入 `warnings` 不阻断；正式准入路径必须把本包要求强制检查的失败项提升为阻断（`FigureCheckStatus: 'failed'` 或 `blocking` finding），不受 `modelWarnings` 提示级语义影响。
   - 提供方报告记录所用算法和版本，宿主在能重算（例如换用本仓 FreeCAD 复核某尺寸/包围盒/体积）时核对；不能重算的项目在证据记录中标注来源与限制，不写成宿主实测通过。
3. **准入结果接入 `FigureCheckStatus` 四态**：来源准入作为一个检查 outcome 接入现有四态（`'passed' | 'failed' | 'not_assessed' | 'not_applicable'`，`aggregateFigureStatus`），在 PDIR 检查报告（`FigureCheckReport` / `assessmentIssues`）或构建结果中呈现；`not_assessed` 不会被当成通过。门禁启用档位用 `Config` 的 `'off' | 'warning' | 'error'`。
4. **接入派生状态**：`assembled`、`working`、`exploded` 三类的派生状态清单与模型文件均入 CAS（§4.3）。一个图只能引用明确的 bundle 版本与状态清单版本；同图多视图默认共用它们（`DrawingView.sourceContent` 指向同一模型或各视图按状态模型对应），一个文件同时展示两个工作状态（例如两视图为不同状态导出）时，每个视图显式记录自己的状态清单引用（视图级来源或独立状态引用清单入 `document.sources` 并在映射中标注视图关联），并在校验中拒绝含糊归属。作者指定状态导出模型喂入现有 `modelPaths` 时载荷 `exploded` 保持缺省/`false`（§4.3）；`exploded: true` 启发式分解图保留原标记。注意现有编译禁止 `exploded: true` 与 `details` 同时使用，作者状态路径与局部放大视图组合时须补测试。
5. **显式豁免记录**：豁免本身也是不可变 JSON 记录入 CAS，并由专门的 `cad-admission-waiver` 审批范围签发；该范围授予的是“允许忽略指定阻断项”的权限，不能复用仅确认事实成立的 `evidence-confirmation` 业务范围。宿主为该范围配置独立授权主体，并在服务运行时把非证据审批范围与本部署内控门禁区分开。豁免记录只能列明被豁免的检查 id、适用检查规则版本、适用 bundle/模型 sha256、有效期或案件范围与理由；新模型、新来源、新映射版本或新检查规则版本使豁免自动失效，不能给出通用“通过”。
6. **版本比较与影响报告**：
   - 技术变化与影响对象输出独立的影响报告 JSON（内容寻址保存，不进被比较制品自身）。
   - **反查受影响图的数据源**：不能依赖 `ArtifactStore.listArtifacts()`（`putContentAddressed` 历史行为及历史已写条目可能不在 `index.json` 中）。legacy 路径扫描 `caseDir/figure-sources/current/*.json` 当前指针并读取对应 `drawing_artifact`（或扫描 `figure-sources/` 输入索引后核对当前指针）；受管路径遍历该案件/项目的投影与修订记录（`ProjectRef` 范围），不得跨项目串报。
   - 输出复用现有类型与逻辑：版本差异对比衔接 `patent-tools/src/figure/version-review.ts` 与工作台 E2 `compareFigureVersions`（含旧回执失效报告、`requiresProfessionalReview`），说明书段落影响输出复用 `SpecLinkFinding`（`numeral-missing-in-spec`、`figure-ref-mismatch` 等），不新造平行说明书联动格式。
   - 精确制品仍因新内容取得新身份（新 `artifactRef` / 新 `artifactDigest`）；几何指纹只用来解释技术变化分类，不能延续审批。

退出条件：在开启正式来源准入（`error` 档）后，无效或过期模型不能在正式机械图路径中静默继续（返回结构化失败或 `failed` 检查结论）；作者指定的工作状态和爆炸顺序能直接进入专利附图；每次变更都有确定的影响报告，且影响列表不漏 `putContentAddressed` 写入的制品。

### 阶段 4：权项事实证据

这一阶段依赖稳定的部件映射和可信几何事实，不能提前做成一个接受任意声明的字段。

先明确“覆盖矩阵”的落点：本阶段指 `packages/patent/patent-tools/src/figure/feature-coverage-matrix.ts`（五态 `no_figure_needed | shown | text_only | pending_verification | contradiction`，工作台 D4 `readCoverageMatrix` 暴露）及其 DTO，**不是** `patent-core/src/claim-coverage/coverage.ts` 的“权项—实施例文本覆盖矩阵”（`full | partial | none`）。改工作台 DTO 时检查 `WORKBENCH_DTO_V1` 版本与 `patent-core/src/workbench/` 类型契约，前端展示若涉及文案走 typed locale 字典（`verify-client-ui-i18n`），不写死文案。

任务：

- 为 `feature-coverage-matrix` 增加从权项特征到几何事实的可选引用（不改变缺省五态行为；新引用缺失或未启用开关时保持旧矩阵结果），引用的事实类型例如部件存在、贯穿开口、邻接、间距范围、指定状态下的可见性；
- 每项几何事实记录提供方、来源 bundle 版本（sha256/ref）、工作状态清单 ref、部件映射版本 ref、单位和证据文件 `SourceContentRef`；
- 系统报告事实观察状态（复用词汇：`observed`（事实已观察，附证据）/ `absent`（未观察到，注意区分“已观察不存在”与“未评估”）/ `not_assessed`（缺数据或能力）），避免把 `absent` 直接等同于法律上的“权项不满足”；专业人员再给出“支持、不支持或待确认”结论；
- **专业确认只接受宿主签发的 `evidence-confirmation` 回执**：回执的 `evidenceDigest` 对规范化确认负载（事实集合 sha256 列表 + 来源 bundle ref/sha256 + 映射版本 ref + 状态清单 ref + 人工结论 + 理由）计算；确认记录通过 `EvidenceRef` 的 `user-confirmed`（带 `confirmationReceiptRef`）或专门的确认信封引用保存；
- 重算 `evidenceDigest` 所需任一输入（相关几何模型 sha256、部件映射版本、工作状态引用、事实证据文件 sha256）变化后，旧专业确认自动标为失效（重算摘要不再匹配或 receipt 对应 payload 不符），不因未变化的部分自动恢复；
- 未通过可信回执校验或结论为“不支持/待确认”的项不能写成通过。法律上的语义等同保持人工结论（`requiresProfessionalReview` / `manual` severity）。

退出阶段示例：模型中有孔只能证明孔存在；权项写“贯穿开设于底板的散热孔”时，系统能列出贯穿、底板归属（几何邻接/包含关系）和开口位置等事实，最终仍由有权限的人通过 `evidence-confirmation` 审批确认它是否对应全部限定。

### 阶段 5：三维复核意见

先做数据与宿主接口，再接工作台界面。

任务：

- 案件（或 `ProjectRef` 项目）保存独立的复核线程，每条意见持久化 `componentId`、`ruleId`（映射锚点规则 id）和来源 bundle 版本 ref，提供方的点、面、边 id 或截图只作为定位输入与诊断证据（截图等媒体文件入 CAS，不存外部临时路径）；
- **不把 PDIR-G 的 `AnchorId`（含候选序号）或 FreeCAD 的 `Face13` 当作跨版本重定位键**；
- 把意见按当前视图投影关系换算到相关专利视图（结合记录的 `point3d` 提示与 `componentId`），使用脚本射线可见性结论报告可见或遮挡（未核对时 `not_assessed`）；
- 复核线程状态机包含“代理提交处理说明”和“关闭”两个不同动作：代理（模型/非授权角色）只能追加处理说明，只有具备部署权限的主体（宿主审批/授权配置，参考 `patentWorkbench` 的 `restrictedEdit`、签发配置和 Remote owner-only 限制）能关闭；关闭动作如影响交付口径须绑定对应回执；
- 修改几何后形成新来源版本，意见按 `componentId + anchorRules` 在新来源上重新定位；无法唯一确认时标为失效/待处理并保留原不可变记录（通过不可变修订版本实现，不原地改旧 JSON）；
- CAD Studio 的改动账本和 FreeCAD MCP 的空间意见可以作为提供方交互输入方式（经适配器转成宿主线程数据），案件状态与关闭权限仍以本项目为准。

二维标号补丁继续只修改标注（`annotation-patch.ts` 的四种 op）。需明确并展示现有限制：`applyAnnotationPatch` 产生的窄模式修订 `deliveryEligible: false`，`approveRevision` 只签新 `figure-semantic` 回执，窄模式补丁不能取得正式交付资格。任何改变构造的意见都进入 CAD 来源修订和重新出图（重新 prepare/审批/build）流程。

### 阶段 6：复杂线稿与材料表达

这部分放在证据链稳定之后，避免把视觉偏好写进几何身份。若本阶段需要给 `SectionPayload` 或投影 `payload` 增加字段，**必须先完成 §4.6 的 `figureTypeRef` 历史 schema 兼容改造**。

- **可见边类别**：先用真实的圆角、接缝和样条零件在本机支持的 FreeCAD 版本（当前文档实测 FreeCAD 1.1.3）确认 `viewPartAsSvg` 能分别输出/控制哪些可见边类别（轮廓、相切、折弯接缝等），再定义 office 或案级的轮廓策略。当前 TS 侧 `freecad-pdir.ts` 的 `toGeometryElement` 靠**描边宽度是否小于最大描边**区分 `edge`（隐藏线）与 `outline`（可见线），且 `parseViewSvg` 只接受 `translate` 变换和白名单标签（其他直接 fail loud）——细分边类别必须同步扩展脚本的 SVG 标记（如显式 `data-dsh-role` 类别）与 `parseViewSvg` / `toGeometryElement` 解析，不能只改线宽猜测。
- 保留原投影与处理结果，按视图报告删除了哪类边（清单入 CAS，`SourceContentRef` 关联）；技术边界（如结构轮廓）不能只因缩印拥挤而默认删除。
- **剖视涂黑**：剖视剖面参数在 `SectionPayload.cross_section.parts[].hatch`（当前类型为 `{ angleDeg, spacingMm, direction } | 'none'`，`SECTION_HATCH_SCHEMA` 为 `oneOf`），涂黑状态应作为 `hatch` 的新变体（如 `{ kind: 'solid' }` 或约定字面量，接口评审定）扩展，并在 `solver/providers/section.ts` / `section-layout.ts` 生成实心填充图元（PDIR-G `Geometry.fill` 已支持 `'solid'`）。贯通点：
  - `section-layout` / `section.ts` 的剖面线生成与材料轮廓（孔洞要排除在实心区域外）；
  - 渲染检查：实心 `fill: 'solid'` 图元会触发锚点遮挡（`solver/providers/common.ts` 已有实心图元遮挡逻辑）与文字压盖/净距检查，涂黑零件上的标号引线起点和文字须按既有 `terminal`（引线端部实心端子标记及其检查）与文字检查规则复核；
  - 术语澄清：代码中的 `material-region.ts` 是“点是否落在材料轮廓内（扣除孔环）”的几何归属函数，`terminal` 是引线端子标记；涂黑贯通的是剖面 `hatch` 生成、轮廓填充与渲染复核，不是给 `material-region` 增加材质属性。
  - 适用涂黑的情形（如极薄剖面）受法域体例约束，默认关闭，由显式参数开启。

## 7. 提交拆分

实施时拆成可以分别审查和回退的提交，避免一个提交同时增加数据格式、存储、工具参数和界面。仓库遵守 ESM、`strict`、无新增 `as unknown`、跨边界 branded id、注册走 `ctx.effect()` 等规则（详见根与 `packages/AGENTS.md`）。

1. 来源清单类型、纯校验、规范化序列化与摘要测试（`patent-core`，含设计契约说明）；
2. 独立 CAD 资源目录与二进制存储：旧运行制品索引保持不变；新增无 run 元数据的 JSON 资源目录、原始字节 CAS（legacy 文件与受管 `putObject` 适配）以及案件/项目隔离测试；
3. `patentCadSources` 门面、来源导入工具、真实参考适配器契约、provider 注册表、HMR/dispose 测试与宿主 CAS 重读模块；
4. 机械正式构建绑定来源（`build-pdir-figure-artifact.ts`、`artifact-build.ts`、`projection-sources.ts`、`expectation.ts`、`source-store.ts`）与工具报告、`structureReuseKey` 更新、`generate_structure_figure` 来源报告；含真实 FreeCAD 回归、keyless 会话快照更新；
5. 独立部件登记与不可变版本、显式旧身份迁移、映射表及登记工具、独立解析快照工具、核心锚点规则与逐视图锚点；
6. FreeCAD 脚本逐视图候选点与遮挡不画引线协议（`StructureRenderSpec` + `freecad-structure-script.py` + `freecad-pdir.ts`）及逐视图锚点回归（含旧路径字节不变验证）；
7. 准入条件（含 `Config` 字段）、派生状态、豁免回执和影响报告；
8. 后续的事实证据（含 `evidence-confirmation` 回执校验）、复核线程（先数据与接口后 UI）和线稿/涂黑策略各自再拆；涉及 payload schema 的先行做 `typeRef` 历史版本改造独立提交。

每个行为提交先写失败测试，再修改拥有该行为的模块。生成工具只做输入整形与编排；清单、映射和来源摘要规则由核心拥有，CAS 读写由宿主存储层拥有；投影仍由现有 FreeCAD 路径拥有。

模型可见或用户可见输出变化的提交必须同步：
- 相关 keyless recorded-session 快照（`pnpm run test:snapshot` 验证；按 `snapshots/AGENTS.md` 的目录归属规则放置）；
- 工具输出/schema 单测与 `docs/tool-catalog.md`（经仓库生成脚本更新，不手改生成物）；
- 受影响的图型 baseline / golden（遵守冻结基线纪律：不重录既有冻结基线冒充不变，必要的新行为新建基线用例或显式声明升级）；
- 受影响 README 中英对与子系统文档中英对，运行 `pnpm run test:docs`（跨文档结构变更按需 `doc-sync`）。

## 8. 兼容与发布

- 新资源使用新名字和独立版本；`PdirDocument` 保持 `version: 1`、`DrawingArtifact` 保持 `version: 2`、图型 `payload` 与 `payloadSchema` 保持 `version: 1`，不改变已发布 `typeRef`（不 bump `DRAWING_TYPE_REGISTRY_VERSION` 与投影插件 `version`）。
- 可选提供方未安装时，需要在线提供方能力的动作（从活会话导入、活对象重解析、提供方专属测量）明确报告能力缺失（`setup_required` 或结构化能力缺失码）；已落盘 CAS 的来源重读、旧人工导入流程和无来源旧调用继续可用。
- 来源完整性不是可调档位：文件缺失、摘要不符、跨作用域引用和来源清单非法在任何配置与任何调用路径都失败。独立的 `cadSourceGate` 只有 `'off' | 'warning' | 'error'`，默认 `'off'`，只控制“来源完整但证据水平或准入项不足”的处置：未传来源的旧调用三档均不阻断；传入有效的 `export-only` 来源时，`off` 接受并记录事实，`warning` 对正式构建给出源无法重建的警告，`error` 对要求完整建模源的正式构建拒绝；`authored` 不产生这项来源缺口。M3 再加入几何准入缺口后沿用同一矩阵，并在对应 README 列出每项缺口。`generate_structure_figure` 始终只检查完整性，不应用正式准入门禁。变更默认档位或扩大 `error` 影响面时写升级指南。
- 工件摘要、语义摘要和审批继续由现有构造器重算（`buildApprovedDrawingArtifactV2` / `assertDrawingArtifactV2`），不引入外部提供方代填的摘要字段。新增来源按 §4.5 进入 `pdir` 后，`caseSemanticDigest` 与 `artifactDigest` 改变，旧 `figure-semantic` 与 `figure-delivery` 回执按现有规则失效（`record_figure_review` 与成文证据门禁重算时拒绝）。
- 只读工作台先展示来源、映射状态和失效范围（新增只读 Remote 方法遵守既有 `patentWorkbench` 命名空间与跨案拒绝约定）。写入能力仍受现有范围与授权开关控制（`restrictedEdit`、签发配置、`workbenchCaseRoot` / managed 模式），所有 Remote 写端点保持 owner-only；`liveshare` 端点表如需新增方法须同步并默认 owner-only。

## 9. 风险与对应措施

| 风险 | 措施 |
| --- | --- |
| 数据模型最后变成 CAD Studio 的内部格式 | 专利核心只保存提供方不透明引用和 CAS 可重读文件；适配器拥有专有细节。用第二个只有 STEP（`export-only`）的来源检验抽象。 |
| 改 payload schema 导致全部历史机械 v2 制品无法通过 `typeRef` 校验 | 阶段 1–5 不改 `payloadSchema` / 插件版本 / 注册表版本；引用走 `document.sources` 与 `view.sourceContent`；未来确需改 schema 先做 `typeRef` 历史版本查找与旧制品回归。 |
| 来源 ref 只放 `supportingEvidence` 导致换模型后旧交付审批仍有效 | 主绑定放 `document.sources` 与 `view.sourceContent`；测试断言来源变化使 `semanticDigest`、`figureSourceDigest`、`artifactDigest` 改变且旧 receipt 失效。 |
| `prepare` 与 `build` 之间外部服务漂移导致 `semanticDigest` 不一致 | `prepare` 之前完成导入落盘；两侧只按不可变 `ref + sha256` 从 CAS 重读，不在 `prepare` 写盘、不依赖可移动的当前指针算摘要。 |
| 二进制建模源/模型被 UTF-8 文本存储损坏 | 模型与 `.FCStd` 等文件走原始字节 sha256 和二进制 CAS；只有 JSON 清单走 UTF-8 文本存储。 |
| 拓扑变化造成错标或组件 id 随标号/图号/下标漂移 | 独立部件登记表拥有不可变 `componentId`；名称和标号是可改属性。旧标号键记录经显式确认才迁移；面、边和坐标只作提示。 |
| 锚点标 `occluded` 但 SVG 仍画出错误引线 | 预览可省略当前视图不可见标号；正式附图要求每个必需部件至少在一个指定视图可见并标号，全部不可见阻断，未评估不倒推为可见。旧路径行为保持不变并加基线测试。 |
| 扩展旧制品索引导致旧读取器拒绝整个案卷 | 新 CAD JSON 资源使用独立版本化目录和受管对象修订，不改变旧 `ArtifactIndex`、`ArtifactMeta` 或制品名白名单。 |
| 将事实确认权限当作缺陷豁免权限 | 新增 `cad-admission-waiver` 业务范围和独立授权主体；证据确认不能豁免几何门禁。 |
| `reuse: true` 复用旧结构线稿结果掩盖来源/映射变化 | 把 bundle ref/sha256、映射版本 ref、来源校验版本纳入 `structureReuseKey`；并测试旧收据失效。 |
| 几何指纹被误当审批依据 | 精确制品与文件 sha256 决定身份与审批；指纹只分类变化，所有新内容重新审批。 |
| 提供方夸大检查结果或宿主误称纯 TS 可验实体 | 明确区分宿主可重算项（CAS sha256/字节/格式）与需 FreeCAD/提供方执行的几何项；记录算法与版本，能重算则重算，不能重算写明来源与限制。 |
| 专业确认被模型手写人名/时间伪造，或被读成法律结论 | 专业确认绑定宿主 HMAC 签名 `evidence-confirmation` 回执与 `user-confirmed` `confirmationReceiptRef`；几何事实与专业判断分开；覆盖矩阵保留人工结论与失效状态。 |
| 多 CAD 插件各自发布 `patentCadSources` 冲突或 realm 不可见；插件卸载后旧来源无法重读 | 单一宿主门面 + `ctx.effect()` provider 注册表，同服务领域发布；已落盘来源重读只读宿主 CAS，不依赖 provider 在线。 |
| 引入新的长任务和崩溃面 | 本计划只定义作用域内的来源与任务结果，不在 `patent-tools` 内嵌入常驻 CAD 内核；进程隔离、超时与取消复用现有 `subprocess` 与 `freecadcmd` 封装并传 `exec.signal`。 |
| 外部插件或模型取得主机任意路径/脚本权限 | Web 和 Remote 只传 CAS ref 或受限相对 ref；宿主用 `resolveConfinedPath` 在授权根内解析；建模源中的脚本仅作哈希存证的文件，永不作为代码交给专利工具或 FreeCAD 执行。 |
| 影响报告漏掉内容寻址制品 | 反查基于当前指针文件或受管项目修订投影，不依赖 `ArtifactStore.listArtifacts()` 单一路径。 |

## 10. 首个里程碑

首个里程碑只包含阶段 1 和阶段 2（以阶段 0 的契约与代码 spike 完成为前置），并包含可调用的人工导入、部件登记、映射保存与映射解析入口，以及至少一个真实参考适配器。

完成后，使用者可以用 CAD Studio 或其他兼容工具建模，经人工导入或真实适配器把来源写入案卷，在独立部件登记中创建稳定身份，保存映射并解析出不可变快照，再由 `prepare/build` 生成正式机械图。生成阶段只读取不可变快照，不再访问 CAD 插件。任何模型、登记、映射或来源更新都会产生新制品并使旧审批失效，同时指出失效的标号、映射项和审批范围，而不破坏任何历史制品读取、旧运行索引或其他旧调用。

这个里程碑验证了整条架构。几何准入、工作状态、权项事实和三维复核都建立在同一不可变来源 ref、稳定部件映射和版本身份上，不需要再修一套连接方式；只有在阶段 4–6 需要扩展 `payload` 字段时，才按 §4.6 先补 `typeRef` 历史版本解析这一处扩展点。
