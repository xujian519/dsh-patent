# 专利代码写入与限制执行面清单

日期：2026-12-20
基线：2026-12-20 主线基线（完整标识见外部归档 revisions.txt）

本清单来自 packages/patent 下生产 TypeScript 文件的静态检索，再按用途分类。检索关键词包括直接文件写入、原子写、追加、重命名、旧 ArtifactStore、模型端口和网络或子进程。它是阶段 0 候选清单，完成前仍需阅读每个命中点，不能把搜索结果直接当作受管模式允许列表。

## 1. 必须在受管写入启用前接入

| 文件 | 当前写入或作用 | 处置 | 目标 |
|---|---|---|---|
| packages/patent/patent-workflow/src/artifacts/store.ts | 写入 artifacts/ 内容寻址文件和可变索引 | 保留 legacy 实现；受管模式换公共制品适配器 | T1C-2 |
| packages/patent/patent-workflow/src/artifacts/collect.ts | 通过制品库收集阶段产物 | 通过同一端口，不直接调用受管模式旧库 | T1C-2、T2-3 |
| packages/patent/patent-workflow/src/artifacts/index.ts | 导出制品 API，调用者分散 | 提供公共端口与 legacy 适配 | T1C-1、T1C-2 |
| packages/patent/patent-workflow/src/artifacts/review.ts | 写入审核或复核制品 | 受管模式改为专业记录与候选 | T1C-2、T2-3 |
| packages/patent/patent-workbench/src/revision-writer.ts | 写 shadow artifact、批准制品并推进当前指针 | 拆专业输出；受管路径只写暂存并经公共提交，场景关闭旧写者 | T1F-2、C1F-3 |
| packages/patent/patent-tools/src/figure/capabilities.ts | 图面验收与交付能力封装，调用制品库 | 由 patent-case-tools 提供受管实现 | T1C-2 |
| packages/patent/patent-tools/src/figure/pdir/artifact-build.ts | 构建并保存 PDIR artifact | 专业构建留在暂存；登记受管资源 | T1C-2、T2-3 |
| packages/patent/patent-tools/src/figure/pdir/index.ts | PDIR 保存与引用 | 不把旧 artifacts 索引写为权威 | T1C-2 |
| packages/patent/patent-tools/src/figure/pdir/source-store.ts | 保存图面源和来源记录 | 源文件进入公共快照；保持专业摘要语义 | T1C-2 |
| packages/patent/patent-tools/src/tool/record-figure-review.ts | 审批后写 figure_review 和 acceptance | 经受管制品与审批适配，绑定版本、限制和输出 | T1C-2、T1F-2 |
| packages/patent/patent-tools/src/tool/verify-patent-figure.ts | 写图面验收与复核结果 | 同上 | T1C-2、T1F-2 |
| packages/patent/patent-tools/src/tool/patent-workflow-run.ts | 运行审核或工作流并写制品和状态 | legacy 保留；受管调用经操作上下文和制品适配 | T2-3 |
| packages/patent/patent-filing/src/filing/engine.ts | 解析案件目录、调用制品记录、写 DOCX/PDF 清单并替换目标 | 先拆分专业核心和发布；受管编排只写暂存 | T2-1、T2-2 |
| packages/patent/patent-filing/src/filing/delivery-manifest.ts | 写交付清单及最终文件 | 受管结果进入暂存和提交，旧路径保留 | T2-1、T2-2 |
| packages/patent/patent-tools/src/tool/matter-log-append.ts | 直接追加 _matter-log.md | 受管模式写不可变事件，再重建派生视图 | T2-4 |
| packages/patent/patent-tools/src/tool/internal/workflow-helpers.ts | 解析案卷路径并创建 ArtifactStore，控制工作流工具 | 改为接收操作上下文和受管端口，不能回退旧根 | T1C-1、T2-3 |
| packages/patent/patent-document/src/tool/render-patent-document.ts | 工具解析案件与输出目录并调用渲染 | 受管门禁和输出路径走公共适配；legacy 保留 | T2-4 或明确在受管中拒绝 |

## 2. 专业生成与临时输出

这些程序可以继续使用文件系统输出，但受管模式只能取得本次操作暂存路径。产物成为候选或正式版本必须经过公共案件服务。未适配前，不能因为调用者给出日常目录路径就直接执行。

| 文件组 | 当前作用 | 受管处置 |
|---|---|---|
| packages/patent/patent-document/src/document/renderPatentDocument.ts、pdfPageNumbers.ts | 渲染文档、分页和输出 | 由文档服务或后续入口适配，输出暂存 |
| packages/patent/patent-filing/src/filing/electronic/python-image-compare.ts | 图像比对临时文件 | 限于操作暂存，不写案件权威 |
| packages/patent/patent-tools/src/figure/inkscape-renderer.ts、freecad-renderer.ts、graphviz-renderer.ts、viz-wasm-renderer.ts、render-reuse.ts | 图面渲染和缓存 | 只写操作暂存或宿主缓存；缓存不进入案件 |
| packages/patent/patent-tools/src/figure/primitives/vector-figure.ts、reduced-copy.ts、submission-page.ts、submission-sheet.ts | 图面构建和交付版式 | 专业输出进暂存；需适配后才允许正式提交 |
| packages/patent/patent-tools/src/tool/generate-patent-figure.ts、figure-panels.ts、figure-render-plan.ts、figure-submission.ts、figure-delivery.ts、add-patent-figure-references.ts、assemble-patent-figures.ts、structure-render.ts | 生成、组装、引用或交付图面 | 阶段 5 前在 managed 模式拒绝；适配后经专业服务登记 |
| packages/patent/patent-tools/src/tool/patent-pdf-download.ts、patent-pdf-download-transfer.ts、patent-pdf-download-ego.ts | 下载或转存 PDF 到案件 | 属于外部输入，必须经操作上下文和管理模型与网络限制；未适配拒绝 |
| packages/patent/tool-literature/src/tool/paper-download.ts | 下载文献并写文件 | 外部输入；受管模式先拒绝，后续由文献服务登记 |

## 3. 不属于案件正文的持久状态

| 文件 | 当前状态 | 处置 |
|---|---|---|
| packages/patent/patent-core/src/persist-utils.ts | 通用原子 JSON 写入和文件存储辅助 | 可复用基础原则，不能替代案件协议；调用方决定是否进入案件 |
| packages/patent/patent-teams/src/mailbox.ts、team-lock.ts | 团队成员邮箱、租约和锁 | 属于团队运行状态，按 V0.3 D19 保留入口或宿主存储，不变成案件正文 |
| 渲染器内部缓存和浏览器缓存 | 可重建临时数据 | 留宿主私有缓存，不进入案件包 |

## 4. 模型、检索和网络入口

这些文件需要核查实际请求装配，不能仅通过调用函数名判断是否外发。阶段 1C 的统一执行点必须同时覆盖专利工具、Agent 主模型请求和通用网络工具。

| 范围 | 文件 | 要求 |
|---|---|---|
| 模型端口与运行注入 | packages/patent/patent-core/src/model-port.ts、types.ts；packages/patent/patent-tools/src/wiring.ts；patent-rule/src/index.ts | 请求前核对案件来源、接收方和限制代次；测试调用和重试 |
| 图面、权项、工作流和 TRIZ 模型调用 | patent-tools/src/figure/image-capability.ts；tool/analyze-patent-figure.ts；tool/claim-chart-build.ts；tool/internal/approval-gate.ts；tool/patent-workflow-run.ts；tool/triz-contradiction-analysis.ts | 工具模型调用及重试受统一检查；不能只查工具参数 |
| 团队与审批模型入口 | patent-teams/src/approval.ts、index.ts、members.ts、service.ts、types.ts | 成员或审批者调用模型或外部服务仍受案件限制；团队内部状态不进案件内容 |
| 外部检索与下载 | patent-core/src/network-fetch.ts；patent-data/src/cnipr-receipt.ts、ego-session.ts、index.ts、patsnap-channel.ts、subprocess-runner.ts、types.ts；patent-law/src/cnlaw-declaration.ts、index.ts；patent-tools/src/tool/evaluate-evidence.ts；tool-literature/src/runtime/connectors/*、runtime/http.ts、tool/paper-download.ts | 带受管案件材料、查询式或证据的外部调用必须核对用途和限制；来源和结果登记 |

## 5. 通用宿主工具

普通 write、edit、文件预览、下载和网络工具位于 packages/patent 之外，不在上面的静态清单内。T0-6 必须直接在正式宿主工具执行点和 Agent 主模型请求装配处验证：

- 任何写入 _patent-case 内部路径的通用工具调用被拒绝。
- 写日常可读文件可以发生，但变化只作为外部修改候选。
- 会话已携带受管案件材料时，通用网络工具和主模型请求受同一限制代次约束。
- 没有明确受管操作上下文时不得回退到某个旧 caseRoot。

## 6. 使用规则

本清单是允许列表的输入，不是自动放行表。阶段 1C 建立 patent-case-tools 后，每个受管工具必须通过操作上下文取得暂存和制品接口。阶段 5 逐步移除旧写入路径时，每移除一项都要从本清单标记阶段、测试证据和剩余拒绝行为。静态搜索可能漏掉间接调用，T0-3 还需检查导入关系；但任何已知未适配并仍可写案件的路径都会阻止开放 managed-local。
