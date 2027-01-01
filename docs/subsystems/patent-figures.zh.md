# 专利附图

[English](patent-figures.md) | 中文

附图子系统把受控的附图输入变成可提交的图：几何或 Graphviz 渲染、按目标法域落版、渲染复核、文字转路径，以及交给文档通道的位图。[dsh-patent-tools](../../packages/patent/patent-tools/README.zh.md) 负责生成与复核，[dsh-patent-document](../../packages/patent/patent-document/README.zh.md) 负责 claims-spec 的 HTML/PDF，[dsh-patent-filing](../../packages/patent/patent-filing/README.zh.md) 负责 DOCX 申请文件。[附图页码升级指南](../upgrade-guide/v0.2.3-alpha.2/figure-page-numbers/guide.zh.md) 列出用户可见的变化。

## 中国申请规则

| 规则 | 执行位置 |
| --- | --- |
| A4 幅面、25/25/15/15 毫米页边距、图号在图形正下方 | `figure/office-profile` 与 `figure/submission-page` |
| 两幅以上必须逐幅编号；CNIPA 单幅也编号 | `figureCaption` 与成文图号门禁 |
| 一般用黑色墨水；只有色彩承载技术内容时才用彩色 | `drawingComplianceChecks` 的色彩策略 |
| 缩小到三分之二仍能分辨 | 字高代理；可选的线宽代理 |
| 实用新型附图表示形状、构造；位图容器与照片按申请类型处理，须有线稿证据或经确认的照片例外 | `assessFigureContent`、`build_patent_filing` 的 `patentType` 与 `figureContents` |
| 实用新型必须有表示产品形状、构造的附图 | `validate_specification` 的 `utility_model_drawings`（细则第二十条第五款；指南第一部分第二章 7.3） |
| 权项中的附图标记加括号；裸标记给提示 | `claim-lint` 的 `mark-parentheses` |
| 一个标号对应一个部件，一个部件使用一个标号；权项引用、说明书支持和图面存在分别报告 | `validate_specification` 的 `term_mark_consistency`、`claim_coverage`、`claim_figure_mark_reference`、`figure_mark_consistency` |

## 七层管线

1. **输入** —— 结构化块、矢量几何或原始 DOT；`panels` 生成共享标号系列的多张面板。
2. **渲染** —— Graphviz 走内置 WASM 引擎或 `dot` 子进程；矢量图型直接构建 SVG 片段。
3. **落版** —— `buildSubmissionPage`、`buildFigureSheet` 与 `buildAbstractFigure` 共用 `figure/figure-layout`，区分图形本体、主图页和摘要视图。每个结果记录角色、页面策略（`single-page`、`packed-sheet`、`document-one-per-page` 或 `abstract-box`）、旋转、图号角色（`page`、`in-image` 或 `none`）、纸张与可用区尺寸、偏移、实际嵌入尺寸、原图引用 `sourceRef` 与 `layoutDigest`；同一图形本体用于主图页和摘要视图时 `sourceRef` 相同，各版式的布局摘要不同。已落版的主图页或摘要视图再作为图形本体传入会被拒绝，避免双重缩放、重复图号与裁边；横长图与超高图按旋转后的占位等比适配，`assemble_patent_figures` 的 `rotate_deg` 沿用同一套旋转规则。
4. **渲染复核** —— `checkFigureRendering` 量测穿字、净距、叠压、剖面线冲突、越界、字高、引线交叉、中心线与引线/端子相交与共线重叠，以及可选的线宽代理。剖面线碰撞按 `data-dsh-hatch-group` 只归并同一零件的轮廓、孔环与共用 `part_group` 的轮廓，没有共享 `part_group` 的不同零件即使剖面线参数相同也各自成组；标了 `data-dsh-role="centerline"` 的线段不参与剖面线识别。两个生成工具把每张复核过的落版 SVG 以 `{ path, checkedSvgSha256 }` 记进 `checkedSvgs`，哈希取落版之后、文字转路径之前；复核被跳过或未执行时不写条目，`checkedSvgs` 缺失或为空都不等于通过。
5. **文字转路径** —— 开启 `figureTextToPath` 时由 Inkscape 把 `<text>` 换成轮廓，图号 metadata 随图保留。
6. **导出** —— 宿主提供导出端口时，由 Inkscape 从落版 SVG 导出 png/pdf。
7. **文档** —— 成文通道把 SVG 栅格化后嵌入 DOCX 的模板实际版心（纸张尺寸减页边距），不再用固定宽度：超高图按可用高度收缩，横长图不越出可用宽度。每条落版记录带 `role`、`page_policy: document-one-per-page`（拼版路径保持 `packed-sheet`）、`caption_role`、旋转、纸张/可用区/占位毫米、`source_ref` 与 `layout_digest`；同一幅图同时进主图与摘要时共用 `source_ref` 且布局摘要不同，旧引擎缺少落版记录的报告保持可读。页码由文档层提供。

## 预览闭环

`preview_patent_figure` 在不引入浏览器依赖的前提下闭合 SVG 预览闭环：读取已生成或已交付的 SVG，按其它 SVG 输入同一安全校验检查后，解析根元素画布宽高并折算为毫米后换算 `dpi = width × 25.4 / widthMm`（`width` 默认 1200 像素；派生栅格高于 8192 px 或总像素超过 3200 万时拒绝，导出的 PNG 超过 32 MiB 时按超限失败），经宿主 Inkscape 导出端口（`--export-area-page`）写到目标同目录的临时 PNG，再原子 rename 为 `<stem>.preview.png` 或工作区内的显式 `png_path`，源 SVG 始终不被写入。顶层像素尺寸与字节数描述实际导出的 PNG 文件；当前会话模型声明 `image` 输入模态时，PNG 经附件服务入库并与文本一起作为图片内容块返回，其附件原样使用服务返回的规范化引用。文本模型、缺少模型路由或附件服务不可用时保留 PNG，在结果中写明原因与 `analyze_patent_figure`/有图像模态模型的查看指引而不失败；缺少 Inkscape 或 subprocess 报 `setup_required` 并给出预览专用安装引导，取消映射为 `tool_aborted`，失败或取消只删除尚未 rename 的临时 PNG，已有目标保持原样。

## CAD 底图出图

`render_cad_base_drawing` 经宿主 subprocess 服务与本机 `OpenCADStudio`（`Config.openCadStudioExecutable`、`DSH_OPEN_CAD_STUDIO` 或平台候选与 `PATH`）把客户 DWG/DXF 底图渲染为说明书附图页面（SVG 或 PDF）；工具受 `Config.cadBaseDrawingEnabled`（默认 false）门控，未启用、缺 subprocess 服务或缺可执行文件时以 `setup_required` 失败。默认 A4 横向，绘图范围每边外扩 5% 作为页边距，居中适配，`monochrome.ctb` 与 SVG 文字转曲；`cadBaseDrawingPaper`、`cadBaseDrawingPlotStyle` 与 `cadBaseDrawingWindowPaddingRatio` 覆盖纸张、打印样式与外扩比例（比例须大于 0）。出图先写到同目录暂存文件，会话关闭后校验（SVG 检查转曲、无栅格图、黑白绘制颜色、墨迹不越页且有正留白；PDF 仅查 `%PDF-` 文件头），通过后再原子替换到限制在工作区内的目标路径，失败时保留原目标不动；符号链接目标会被拒绝。服务端打不开的文件回退到无有损的临时 `--export` DXF，并在 `used_dxf_fallback` 与警告中说明；OpenCADStudio 未做 HOME/XDG 隔离。

## 库入口

本包发布四个入口。根入口承载 Cordis 插件、模型可见的工具工厂与工作流原子。新代码用 `./figure/engine` 生成附图：图型与体例、PDIR、求解、渲染器、制品、标注、计划与拼版；用 `./figure/checks` 复核附图：渲染量测、跨图一致性与覆盖、证据、分析比对、验收记录与复核。合并的 `./figure` 子路径为存量消费方保留原附图面。两个面把该面的运行时导出分成互不重叠且无遗漏的两半；新增文件若从合并 barrel 导入，`figure-public-subpaths.spec.ts` 失败。

## 页码属于文档

任何附图图片都不画页码。DOCX 模板页脚逐页写 `PAGE` 域；`render_patent_document` 给 PDF 每页盖 `N/M`；HTML 预览件显示总页数，打印时隐藏该行。`generate_patent_figure` 与 `generate_structure_figure` 上的 `sheet_number`、`sheet_index`、`sheet_total` 与 `sheet_font_mm` 是弃用空操作：仍然传值的调用会被接受、给出 warning 且不改变任何结果，迁移方式是从调用中去掉这些参数。它们在 2027-01-01 之后的首个发布删除。该改动删除工具参数、输入类型、提交解析字段、PDIR 旧字段还原键、覆盖矩阵行与已无调用方的 `sheetNumberText`；工具参数根是开放的，因此仍然传值的调用保持被接受并被忽略，而不是变成失败。它同时更新工具描述与 warning、包 README 行与录制的工具 schema，并附升级指南条目。

## 图号证据

可见图号是图形下方的 `<text data-dsh-role="caption">`。成文前按图序期望「图N」核对可见图号范围与唯一性：隐藏、裁切、重复、图1A/1B 静默改号、非 caption 文字与期望不符都不放行，并核对验收绑定图号与最终图面复核。落版页另写 `<metadata data-dsh-caption="图N"/>`，`outlineSvgText` 在 Inkscape 丢掉它时补回；metadata 只辅助文字转路径后的追踪，纯 metadata 没有图形证据时失败，带轮廓证据的图须绑定图号一致且最终图面复核通过。`captionInImage` 只表达图号在图内的来源声明：位图或仅声明来源时记未评估，按 `figureCaptionGate` 提示或拒绝。`assemble_patent_figures` 拒绝源图自带图号与图序不一致的输入，`buildFigureSheet` 同时拒绝源图已有图号又传入新图号的输入，避免重复绘制图号；落版与拼版结果报告可见图号范围与图号承载方（`captionRole`）。图号由文档承载时核对 `word/document.xml` 中图号段落紧随对应附图、顺序完整且不与图内图号重复绘制；`verify_patent_filing` 看不到嵌入图片里的图号，成文门禁仍是图内图号的核验点。

## 缩印样张

`figure/reduced-copy` 由 B2 布局生成三张真实样张：最终嵌入尺寸的原尺寸、线性 2/3 与 40×60 毫米摘要样张。每张样张记录毫米单位、渲染 DPI 与像素尺寸、自身 SVG 的 `sampleDigest`、原图 `sourceRef`、`layoutDigest`、量测版本与参数摘要。量测读取字形占位框、内容实线宽、标号净距、字形重叠、空文字或隐藏文字、端子尺寸与可见图号；每项发现携带样张类别、样张摘要、量测版本与参数摘要，四态 `reducedCopyCheckReport` 可直接交给现有验收聚合。阈值带 `basis: "deployment"` 并明确写成所内内控口径，不标为法定值。无文字线稿的字形量测为 `not_applicable`；转轮廓文字、位图与扫描无法量测的结构保持 `not_assessed`。`createReducedCopyConfirmation` 把复核人、时间与结论绑定到三张样张摘要；未量测或存在阻断级发现的样张不得批准，换图、布局或参数变化后 `reducedCopyConfirmationIssues` 判旧确认失效。成文包的 `evaluateFigureFontSamples` 用同一组三类样张投影纸面字号门禁，无文字线稿判 `not-applicable`，缺该标记的旧报告保持 `not-measured`。

## 附图体例

附图体例是数据，不是每次渲染的参数。解析分四层：内置法域基线（`cnipa-base`、`pct-base`、`uspto-base`）、图型默认（例如机械剖视 0.5 毫米轮廓线与 3.5 毫米字号、电路 0.35 毫米）、可选的所级文件、可选的案级文件。`resolveDrawingStyle` 合并四层，返回生效的 `DrawingStyle`、继承 `chain`、canonical SHA-256 `digest` 与案级 `overrides`。

曲线图、电路图、时序图、剖视图与外观视图的布局、矢量 SVG 外壳与视图名页眉从 `ResolvedStyle` 取线宽、字号、剖面线与引线放置。FreeCAD 结构线稿的投影描边取 `lineWidthsMm.outline`，件号字高仍按 TechDraw 用户单位。`generate_structure_figure` 传入 `model_paths`（多零件装配体或分解图）时按 `mechanical.assembly` 取体例，单模型或目录批量按 `mechanical.structure`；两者共用 FreeCAD 管线与 PDIR 的 `structure`/`assembly` 载荷，装配图载荷要求至少两个模型路径且每个件号写明所属零件下标。Graphviz 直连通路的字体族与字号来自部署字体解析器，PDIR 通路取 `fonts.family`。`figure/style-defaults.ts` 是内置解析与直接库调用共用的数值基线；`figure-style-single-source.spec.ts` 拒绝新增与这些字段同义的模块级常量。

所级文件位于 `<figureStyleDir>/<office>.yml`；`Config.figureStyleDir` 缺省为工作区根下的 `data/figure-styles`。`extends` 选择同法域内另一个已知的 `{id, version}`。案级文件位于案卷目录的 `figure/style.yml`，只能设置 `lineWidthsMm`、`fonts`、`hatch`、五个引线放置字段与 `sheet.marginsMm`；`floors`、`terminal`、引线策略、引线 `bend` 与 `baseline` 策略、纸面净距下限与引线必需项只能所级设置。`build_pdir_figure_artifact` 通过 `case_style_file` 读取案级文件；`generate_patent_figure` 只解析所级层。案级页边距与字高只能收紧，不能放宽所级值。

`styleRef` 把解析后的 `id`、`version`、`digest`、`chain` 与 `overrides` 带入 `drawing_artifact`；体例取值变化会改变摘要并使旧 artifact 失效。未知字段、未知或循环 `extends`、跨法域父体例、白名单外的案级覆盖与低于所级下限的取值都以 `StyleError` 失败。

## 引线交叉

标了 `data-dsh-role="leader"` 的线段两两比较：真正穿过或共线重叠报 `leader-crossing`，端点相接与 T 形相接不报，少于两条不报；两条共线重叠的收尾段（`data-dsh-leader-part="run"`）不报：共享基准线上的相邻槽位或同一行的水平尾段是并排收尾，不是交叉。超过 200 条引线线段降级为 `not-measured`。未标该角色的客户来图不在自动判定范围，须人工复核。生成产物带该角色，黄金样例断言零交叉。

折线引线在指向段写 `data-dsh-leader-part="point"`、在收尾段写 `"run"`（收尾段指折线的水平尾段，或沿共享基准线的那一段）；共享基准线的引线还在指向段写 `data-dsh-leader-baseline="true"`。`leader-angle` 的轴线偏离部分既不约束 `run` 段，也不约束共享基准线的指向段，因为两者按构造都是轴向的；近平行与剖面线判据仍覆盖每一段。没有这些属性的直线引线沿用原判据。

## 标号净距

`figureLeaderLabelGapMm` 设定引线非部件端到标号文字框边的源图净距（毫米）。缺省不设置：放置沿用历史字号比例，复核只量测不判定。显式设置后，放置把文字框边放到该净距，复核对超出 `figureLeaderLabelGapToleranceMm`（缺省 0.2 毫米）的引线报 `label-gap`；复核按 `data-annotation-id` 配对引线与标号，没有该属性的 SVG 不量测。折线引线的两段共享一个标注组，复核按标注组合并、取离文字框最近的一端，每条标注只量测一次。`verify_patent_figure` 为每条可配对的引线返回实测 `labelGaps`；配置了净距后，超出容差还会报 `label-gap`。`figureLeaderClearanceMm` 是另一个判据：它让引线与标号避开其他图元。拼版对两图一页与摘要附图都按 `sourceMm × pageScale` 报告纸面值。所级体例设置 `leader.paperGapMinMm` 后，主附图纸面值低于下限报 `blocking`、标注检查记 `failed`；摘要附图把同一差距报为 `advisory`，不阻断。每个版式另返回自己的 `layoutArtifact` 哈希，同一图同时用于拼版页与摘要附图时就是两份独立产物。

## 关联标识

生成的引线标注把身份写在既有图元上：命中的 Graphviz 节点组写 `data-dsh-entity="<节点 id>"`；标号与引线共享同一个 `data-annotation-id`，并各自把对象 id 写进 `data-dsh-annotation`。`data-dsh-annotation` 只为 annotation owner 生成，且恒等于 `data-dsh-entity`。直绘图型的稳定 id 随后续身份工作落地。

文字转路径会把标号的 `<text>` 换成 `<path>`，元素属性随之丢失。`outlineSvgText` 在转换前读取元素属性与既有根 `<metadata>` 映射表；转换后有身份缺失时，按完整集合重写为 `<metadata data-dsh-identity="map" …/>` 行。`readSvgIdentities` 合并两路，同一实体的字段不一致即判定失败，不择一放行。

## panels 与图1A

`target_office: 'cnipa'` 下，`panels` 输出会警告：中国申请建议每幅图使用一个整数图号，而 `FIG.1A/1B` 是美国式的局部视图写法。工具不会自动把面板拆成独立整数图号。需要 `图1A` 写法的调用方目前保留面板后缀，按客户约定排版；自动转换留作后续可选项。USPTO 输出保留面板后缀且不警告。

## 四态检查状态

`compare_patent_figure_analysis` 与 `check_patent_figure_consistency` 返回 `status`。`passed` 表示每个检查都执行且没有阻断缺陷；`failed` 表示至少有一项阻断缺陷；`not_assessed` 表示输入不足以支持该检查（两侧都没有标号，或没有提供 `claim_context`）；`not_applicable` 表示该检查不适用。明确缺陷与未量测并存时总为 `failed`；空的发现数组本身不构成通过。`figure-consistency` 原子写出 `figure_consistency_status`，`legal-gaps` 读取它。关系使用 `figure/relations.ts` 的统一 12 种词汇。`compare_patent_figure_analysis` 两侧接受可选 `relations` 与 `figureNumber`，报告 `missing-relation`、`unexpected-relation`、`reversed-relation`、`relation-kind-mismatch`、`relation-figure-mismatch`，并单独返回 `relationStatus`；缺方向或类型为 `unknown` 时记 `not_assessed`。`check_claim_figure_coverage` 的 binding 支持可选 `figure_number` 与 `relation`，各图支持可选 `relations`，返回 `referenceStatus`、`relationStatus` 与 `semanticReviewStatus`。`projectExpectation` 输出 `relationsStatus`（`available`、`not_assessed` 或 `not_applicable`）；未提供 `sections.relations` 的剖视图为 `not_assessed`。工具边界仍以 `invalid_tool_input` 拒绝空 `figures` 或空 `bindings`。

所有一致性判据只有一个实现：`figure/figure-consistency.ts` 把图面、说明书、权利要求、标号表与声明附图数量整理成一份发现列表；`check_patent_figure_consistency`、`validate_specification` 与 `figure-consistency` 原子只做输入整形和发现投影。原差异逐条裁决如下：跨图同号异名只在跨图报告中阻断，因为说明书校验与原子没有逐图名称来源；图号连续性用不同发现码区分（`figure-number-gap` 表示输入图号，`drawing-figure-number-gap` 表示附图说明的图 N 条目）；引用检查保留原来源（`claimContext` 对跨图标记，`claims` 对括号标号，说明书正文对标号表登记）。权项标号引用（`claimMarkReferences`）、技术特征的说明书支持（`claim_coverage`）与说明书文字和图面的双向对应（`markCorrespondenceStatus`）分别报告，不互相替代：权项提及不能证明说明书正文提及，标号表登记不能证明图面存在，步骤号与物理量不算部件标号。任何消费者都不再新增第二套判据；规则变化落在共享求值器。

渲染门禁走同一套投影：`blocking` 发现判渲染检查 `failed`，`advisory` 发现不改变状态，任一 `not-measured` 记为评估缺口并把检查判为 `not_assessed`；`manual` 发现同样不计通过。调用方只读门禁的 `status`，原始发现与评估缺口用于解释结论。

`verify_patent_figure` 是唯一的报告源。`generate_patent_figure` 与 `generate_structure_figure` 只保留同一份发现上的 strict fail-fast 开关，不返回渲染报告。共用码表在 `figure/render-finding.ts`，`figure-render-findings.spec.ts` 守卫其完整性。阻断级渲染发现与 `not-measured` 在 strict 下使生成失败；`centerline-crosses-leader` 报告带中心线角色的线段穿过引线或端子，`centerline-overlap` 报告中心线与非常规中心线的描边线段共线重叠超过 0.2 毫米；提示级渲染发现（`leader-angle`、`leader-over-hatch`、`sheet-underfill`）在生成侧只报告，因为它们是提示级；`figure-hierarchy` 需要 `claims` 与层级一起判断；`font-below-minimum` 只在 verify 请求字高下限时产生；四条交付复核发现在生成侧也只报告，因为 `delivery_review` 只在 verify 中运行。verify 的 `text_clearance_mm` 缺省为 1.5 毫米，生成按图型取净距，因此方框图可能在 0.5 毫米下通过生成、却在 1.5 毫米的 verify 中被报出；需要同口径比较时传入相同值。

## 附图证据

案级三项检查（`setConsistency`、`claimReferenceCheck`、`claimRelationCheck`）由验收写盘、成文门禁与交付回读共用的按图收集与按规则判断服务计算。图按显式图号参与；没有结构化 PDIR 图面事实的图（legacy v1 或 basic 记录）按图号与原因记为未评估，不会被当作没有标号，其他 PDIR 图之间确定可判的冲突在存在 basic 图时仍报失败。全部图都只有 basic 数据时案级规则对 basic 通路不适用。`verify_patent_figure` 总是把三项报告写入 `case.checks`，给出 `claims` 时推导并持久化 `case.claimBindings`，后续合并沿用已持久化的绑定；局部图集合不冒充整案通过。能力服务同时发布 `caseChecks`；`build_patent_filing` 与 `verify_patent_filing` 从验收文件的全部图重算这三项，并在 `figureEvidenceGate: error` 下拒绝 `failed`、`not_assessed` 或与记录不一致的结论。

附图验收文件（`figure-acceptance.json`）把一张或多张图绑定到内容寻址的 `drawing_artifact@…` 引用。`verify_patent_figure` 把它写入案卷的内容寻址存储并返回 `acceptance.ref`（`figure_acceptance@…`）；`acceptance_out` 只写可选的人工可读副本。传 `parent_acceptance_ref` 会把本次图合并进该案件级文件：已有图号写新记录版本并指向上一版记录，新图号追加，其它图保持不变，工具返回新的 `figure_acceptance@` 引用。`record_figure_review` 再写入宿主审批回执，接受 `acceptance_out` 或 `acceptance_ref`，并返回新的存储引用。验收记录不是权威：带 `acceptance_ref` 的成文会向部署的 `patentFigureCapabilities` 服务重新读取验收文件与 artifact、重算检查、校验语义确认回执并校验交付回执。部署未发布该服务时，`figureEvidenceGate: error` 报 `setup_required`，`warning` 只记录缺口。

验收文件与 artifact 都带版本。`drawing_artifact` v1 是 legacy 形态：按案件绑定，带可重读的 `inputContent` 与 `legacySemanticDigest`，不含 PDIR；v2 增加 PDIR-S/G 与案件摘要。`figure-acceptance.json` v1 为每张图保存一条记录、五项四态检查与 `manualReview`；v2 增加逐图 `evidenceGrade`（`pdir`、`basic` 或 `draft`）与可选 `reviewCriteria`，记录写盘时的渲染与交付复核口径。`recordDigest` 不覆盖自身，文件摘要还覆盖 `parentRecordDigest`；读取方拒绝未知版本、短摘要、摘要不符、文件/案件/记录版本混用以及缺少合法等级的 v2 记录；v1 记录仍可读取，但只路由到完整 PDIR 校验，绝不默认降级为 `basic`。`generatedBy` 与 `approvalSource` 只作展示。PDIR 聚合在记录带 `deliveryReview` 时把它并入总状态：交付复核失败判失败，未评估判未评估，即使五项核心检查全部通过；旧记录缺少该字段时不强制。形式合规在补齐色彩、图号、缩放与摘要角色证据前保持可选，明确记录为失败的合规报告仍作为阻断项报告。

验收链只追加。`appendArtifactChain` 在 artifact 副本上追加交付阶段哈希；`artifactDigest` 不变，新的 `artifactRef` 随内容变化。新的验收版本指向新 artifact，并在文件与改写过的图记录上写入 `parentRecordDigest`。`assertFigureAcceptanceChain` 每次校验相邻两版，多级链由调用方逐对推进；原样带入的记录保留更早的父记录。旧 artifact 与旧验收字节都不会被改写。

`record_figure_review` 是模型面唯一能签发审批凭证的入口。它向宿主 `approval` 服务提问，只有 `allowed-once` 才签发。`figure-plan` 直接接收 canonical `FigurePlan`：工具校验表达目的、依据与排除理由，并自行计算 `plan_digest`；规划审批只绑定规划，不等于语义获批。只有 `figure-delivery` 接受 `acceptance_out` 或 `acceptance_ref`。其余 scope 的绑定：`figure-semantic` 用 `semantic_digest`，`figure-delivery` 用 `artifact_digest` 加 `semantic_digest` 与 `delivered_svg_sha256`，`evidence-confirmation` 用 `evidence_digest`，`filing-formal` 用 `draft_digest` 与 `deliveryProfile=formal`（申请文件正式提交签认）。签发方取 `Config.figureApprovalIssuer`；未配置签发方或未挂载审批服务时报 `setup_required`。配置 `Config.figureApprovalKey` 后，工具用 HMAC-SHA256 给 canonical receipt 签名，校验方拒绝缺失或签名不符的信封；密钥必须放在模型不可读的配置里。

该服务组合六个提供方：`dsh-patent-tools` 的 `FigureVerification`、`FilingPreflightProvider` 与 `FilingReviewReceiptVerifier`，以及 `dsh-patent-workflow` 的 `AcceptanceArtifactReader`、`ApprovalReceiptVerifier` 与交付记录器。`FigureVerification` 在把证据记为 `approved` 前，按 `caseSemanticDigest` 校验 artifact 的 `semanticConfirmation` receipt；没有审批提供方时证据检查保持 `not_assessed`。`FilingPreflightProvider` 暴露异步 `resolveFigureInputs`（按同案 artifact 引用与 `artifactDigest` 绑定读取，从 v2 PDIR 或 legacy v1 `inputContent` 推导 `figure_analysis` 与 `numeral_table`）和同步 `auditDraft`（纯函数 `auditFilingDraft`，返回逐规则 `blocking` 元数据与 `formalBlockingPassed`），由 `buildFiling` 按 `filingPreflightGate` 消费（缺省 `warning`，`error` 在写 DOCX 前拒绝）。`validate_specification` 为每条违规与未评估项标注 `blocking`，独立于 `passed` 报告 `formalBlockingPassed`，并在 `evaluated` 追加规范 `draft` 摘要条目。 `FilingReviewReceiptVerifier` 从案卷制品存储重读 `filing_review@<64 位摘要>` receipt，重算内容寻址引用，校验结构自洽性，并核对案件身份、投影版本与当前草案摘要；`buildFiling` 在 `filing_review_ref` 下消费它，并在 `filingReview` 中报告校验后的 receipt；formal 成文要求全部质量门已清、strict 预检通过、`filing-formal` 签认 receipt 与当前草案摘要校验通过。成文的 v3 交付记录保存 `deliveryProfile`、`draftDigest`、逐图 `evidenceGrade`、实际 DOCX/PDF/媒体摘要、`filingReviewRef`、formal 的 `signingReceiptRef` 与验证摘要；v1/v2 记录仍可读取，绝不自动升级为 formal。review 在文件名、DOCX metadata 与报告中标注「待确认稿，非提交件」；formal 使用带草案摘要的文件名与原子暂存；内容卫生来自 TS 与 `verify.py` 共用的版本化策略。`Config.provideFigureCapabilities`（默认 `false`）发布它；随包的 `patent` preset 把 `patent-tools` 与 `patent-filing` 放在同一个 isolate 领域内，消费方才解析得到提供方。成文结果在 `figureEvidence` 里报告重算状态、证据等级与差异。

带 `acceptance_ref` 时，成文还会按验收图号对草案附图取哈希：SVG 源图必须匹配 artifact 的 delivered SVG 摘要，位图必须匹配 `rasterSha256`。`figureEvidenceGate` 默认 `error`。有附图的成文必须给出案件级 `acceptance_ref`，并逐图 1..N 套用同一等级规则：`pdir` 记录要求带可重读证据且五项检查全部通过的 v2 制品；`basic` 记录在 `renderCheck` 与 `deliveryReview` 通过、检查与重算一致且交付审批校验通过时允许 legacy v1 制品或 v2 制品走受控降级门。任一必需检查未评估、待定或被拒的人工复核、重算差异、任一文件哈希不符、审批凭证未通过校验或提供方缺失都会以 `figure_evidence_rejected` 拒绝成文。`assemble_patent_figures` 通过 `figureAssembleGate` 复用同一案件级引用（默认 `require`；`warn` 把结果标记为 `degraded`）。交付记录为版本 3，保存交付档、草案摘要、全部逐图绑定及其证据等级、审核与签认引用以及验证摘要；版本 2 与版本 1 记录仍可读取，`verify_patent_filing` 遍历全部绑定。

成文在同目录临时目录暂存 DOCX，重新打开实际文件，把每一项 `word/media` 与准备入文的位图比对，验证 PDF 与内容卫生，全部通过后才原子替换目标文件，并把 v3 `<文件名>.figure-delivery.json` 作为唯一提交点最后写出。成品回读在 `docx-media.ts` 解析 `word/_rels/document.xml.rels` 与 `word/document.xml`，按顺序把每个绘制对象解析到嵌入媒体、关系 ID、PNG 的 RGBA 像素摘要与 `wp:extent`；`readDocxFigurePreviews` 从成品 DOCX 实际字节而非源文件生成复核预览。`verify.py` 与 `delivery-verification.ts` 核对图片关系、实际顺序、显示尺寸、缺图与重图、摘要指定和内容一致性；交付记录保存 `engineVersion`、`abstractFigureNumber`、`placements` 与逐图 `preparedImage`，字节摘要只证明相同字节，像素相同的 PNG 转码可接受，缺少期望时报告 `not_assessed`。交付 PDF 必须是派生主干同目录的 `.pdf`（含 review 标记或 formal 草案摘要）；成文拒绝其他路径，因为核验只读该位置。`verify_patent_filing` 接受 `acceptance_ref`、`case_id`、可选 `figure_number` 与 `figure_delivery_ref`，重读 artifact 与检查，再把交付记录、整份 DOCX 摘要和每一项内嵌媒体与盘上文件对照。`error` 门禁要求给出 `figure_delivery_ref`，并拒绝当前 DOCX、交付记录与 PDF 组合无法重算的引用，因此整体替换无法通过；`figureDelivery` 报告 `verified`、`mismatch` 或 `not_assessed`。

PDIR 通路是唯一正式生成通路。原 `Config.figurePlanning` 开关与 `enforceFigureEvidence` 辅助模块已删除；预览渲染保持原有行为，正式生成始终要求逐对象证据与语义回执；成文证据还允许 legacy v1 制品走受控的 `basic` 路径。带附图时，formal 成文还会按落版度量与 `Config.figureAbstractMinFontSizeMm` 评估摘要附图纸面字号；低于下限或未量测的摘要附图以 `filing_figure_font_rejected` 拒绝并写明实际值、阈值与度量来源，review 成文把同一发现报告为提示。

## PDIR 影子阶段

附图包把受控输入编译成案件级 PDIR-S（`compilePdir`），投影回旧工具输入（`projectPdirInput`），并列出图面必须呈现的内容（`projectExpectation`）。`buildDrawingArtifactV2` 把该 PDIR 与解析后的体例、引擎、配置、规则版本和交付链一起记录。三份摘要都由 PDIR 内容派生，因此重复编译稳定，索引时间戳、图 id 与输出路径不进入摘要。

PDIR 缺少 `semanticConfirmation` 时，v2 制品仍是影子记录；`buildApprovedDrawingArtifactV2` 在写入该字段前按 `caseSemanticDigest` 校验 `figure-semantic` receipt，两个构造器都拒绝过期或格式错误的确认。`assertSemanticApproved` 是渲染前的检查，交付仍需自己的 receipt。在 `figureEvidenceGate: error` 下，`pdir` 记录要求带 `geometryContent` 或 `supportingEvidence` 的 v2 制品；legacy v1 制品只能通过版本 2 且 `evidenceGrade` 为 `basic` 或 `draft` 的记录成文；v2 制品也可以使用 `basic`，但仍逐项重算并比对可用的 PDIR 检查，只要求 `renderCheck`、`deliveryReview` 通过且交付审批校验通过。`draft` 记录把 `compliance` 一并列为必须通过的检查，并按冻结页与 `draftFacts`（保存的落版指标、全案图数与图号事实）重算；核验保留标准四态 `renderCheck` 报告，仅因 `not-measured` 未评估的 `renderCheck` 在 draft 策略下计为通过而报告仍保持 `not_assessed`，阻断级发现仍判失败。验收读取器解析 v1/v2 记录，`createFigureVerification` 按记录的 `reviewCriteria` 重算 `basic` 的渲染与交付复核（旧记录沿用 legacy 输入与默认口径），并重算 v2 的案件摘要、与交付链哈希一致的 SVG 渲染检查、PDIR-G 的标注几何与分析比对，以及逐对象证据来源完整性。标注检查核对标号文字、声明锚点与引线端点归属；分析比对把 PDIR-S 的期望标号与图面文字对照。没有 `geometryContent` 时两项仍记 `not_assessed`。`build_pdir_figure_artifact` 提供正式 v2 路径：`prepare` 编译 PDIR-S 并挂回说明书证据，`build` 校验 `figure-semantic` receipt、求解 PDIR-G、只从 PDIR-G 序列化 SVG，并写出内容寻址制品。`capabilities` 动作与 `prepare` 输出还分开报告可求解、可正式构建与可最终交付三层能力，按请求检查求解器与 Graphviz 布局端口、`Config.figureFontFiles` 实际字体、语义审批提供方、签发配置是否已配置（不输出密钥值）、审批服务和正式成文提供方，每项阻塞附具体补救；无图案件不要求求解器、字体或 CAD。新写入的 `figure-acceptance.json` 为版本 2，版本 1 保留可读兼容。见[正式交付升级指南](../upgrade-guide/v0.2.3-alpha.3/patent-figure-formal-delivery/guide.zh.md)。

`drawingRuleSet` 把发明与实用新型的差异收在图型注册表里，`assessFigureContent` 按单图的内容、来源与用途统一应用这些规则。照片（`figure-photo`）在发明下为 `advisory`、在实用新型下为 `blocking`；仅曲线图（`figure-plot-only`）在发明下为 `allowed`、在实用新型下为 `blocking`；形状构造附图缺口（`figure-shape-structure`）分别为 `advisory` 与 `blocking`。实用新型中，效果/性能图型与流程、状态、时序图型即使图名改成「结构图」也确定失败；结构图型（`mechanical.section`、`mechanical.assembly`、`mechanical.structure`、`electrical.circuit` 与原理示意图）只有在具备可定位的组件、视图或关系证据及线稿/CAD 来源证据时通过，缺证记 `not_assessed` 转人工。图名匹配只作线索，不能替代结构化证据。位图容器（`.png/.jpg/.jpeg` 或 SVG `<image>`）不自动等同照片：交付复核报 `figure-raster-container` 未评估，直到 `figure_content` 声明 `source=line-art` 或 `source=photo`；实用新型照片须有经确认的例外。规划项、PDIR 图、验收记录与预检输入都携带 `FigureContentIdentity`（内容、来源、用途）；引擎与预检检测草案、PDIR artifact 与验收记录的申请类型冲突，不静默采用较宽松者。注册表版本为 2，该版本进入 `typeRef`，规则集之前的 v2 制品不再共享同一图型摘要。`PatentType` 仍只有 `invention | utility_model`；外观设计另行立项。

## 布局求解与 PDIR-G

`solveFigure(pdir, figureId, provider)` 是 PDIR-G 的唯一构造入口。图型提供方给出毫米候选布局：画布尺寸、带五类 owner 之一的 `Geometry` 图元，以及逐视图 `GeometryAnchor`。求解器先要求 PDIR 具备语义确认，再运行提供方，随后拒绝非正画布、空图元集合、重复的图元 id 或锚点三元组、非有限坐标、未在本图登记的 owner id、缺少视图的视图内图元、携带视图的图级图元，以及与标注的视图或目标图不一致的标注图元。结果是渲染器的唯一输入：它携带结构化形状与体例引用，渲染器只做序列化。新结果为 PDIR-G 版本 2：每个图元带类型化的 `fill`、`lineStyle`、`visibility`，文字图元还带 `textAnchor` 与 `textDirection`，`raw` 片段只记录可见性。缺版本或版本 1 的几何保持可读，这些字段保持缺省且不写回默认值，求解器则要求新布局带齐 v2 属性。渲染器把实心/空心填充、实线/虚线/点线/点划线/不描边、文字锚点与竖排旋转序列化为 SVG 属性，跳过隐藏图元，仅在字段缺失时回退旧序列化；锚点遮挡使用同一份填充与可见性推导，空心或隐藏图元不遮挡。核心模块不做任何图型专属的布局决策。`scripts/verify-patent-figure-renderers.ts` 对适配器执行这条边界：渲染器导入布局或求解模块、声明页边距/字号/页面/缩放常量、对图元位置字段做算术，或就地写出数值坐标对，门禁即失败；把已求解坐标读进 `fmt()` 或模板仍合法。

五类直绘图型已实现该合同：`electrical.circuit`、`mechanical.plot`、`mechanical.section`、`software.sequence` 与 `appearance.view`，由 `layoutProviderFor(typeId)` 取用。电路符号与走线归部件和关系；剖视轮廓与剖面线归部件，图级标号归标注；时序参与者与消息映射到部件和关系；曲线图的轴、刻度与数据归图级；外观设计单元格与视图名归各自视图，视图片段保持不透明：PDIR-G 以 `raw` 图元携带其落版毫米坐标与片段本身，渲染器直接嵌入而不重画。每个提供方与旧 SVG 构造器消费同一份毫米布局，迁移后的图型只有一处坐标实现；`figure/solver/providers/presentation` 从同一份图元属性推导 PDIR-G、渲染与遮挡共用的填充、线型、文字锚点、文字方向与可见性。五类布局模块与共用的几何、单位、体例、端子、SVG 片段和 DOT 构建器都收在 `figure/primitives/`；根层旧路径重导出并保留一个发布周期，`figure-primitives-layering.spec.ts` 拒绝提供方导入根层渲染器、或 `primitives/` 导入求解器。等价用例按零容差把旧 SVG 的每个图元与 PDIR-G 图元集合逐项比对。

四类 Graphviz 节点连线图型（`software.flow`、`software.state`、`system.block`、`system.hierarchy`）把坐标留给 Graphviz。每个布局来源从 PDIR-S 重建同一份 DOT，`solveGraphvizFigure(pdir, figureId, options, render)` 再把它交给注入的 `json` 渲染器。返回的绘制指令直接成为 PDIR-G：节点多边形、椭圆、圆角框与圆柱的贝塞尔曲线、箭头与文字基线都从点换算为毫米并翻转 y 轴；节点归部件图元、边归关系图元，节点中心登记为逐视图锚点。Graphviz 绘制指令的大小写区分实心与空心轮廓，前导 `S` 指令保留线型，`T` 对齐方式转成文字锚点，因此它们成为 PDIR-G 的填充、线型与文字锚点。模板与原始 DOT 没有组件语义，保持不透明通路。九类图型现在都可由 `build_pdir_figure_artifact` 经 Solver 求出 PDIR-G 并只从 PDIR-G 序列化正式 SVG；面板、原始 DOT 与内置模板仍走预览通路。

LeaderSolver 是标号落点的唯一实现。`figure/solver/leader` 负责轮廓锚点、按配置顺序生成斜向与正交候选、逐级外推、碰撞判定与首个可用位置选择；目标携带调用方给出的 `groupId`，求解器拒绝空或重复的组 id，放置结果让标号与引线共用该 id。`leader.bend: 'single'` 在同一方向与同一外推档的直线候选之前插入折线候选：指向段落到标号所在行，运行段水平补齐最后一段标号净距。`leader.baseline: 'column'` 必须与 `leader.bend: 'single'` 成对出现（样式解析拒绝未配对的组合），并先把每个目标组排到一条共享的竖直或水平基准线：指向段止于基准线，运行段沿基准线走到该标号的槽位；无法排入的组回退单目标候选，适配器按回退数量输出告警。分组按轮廓中心在 y 轴上的距离聚类；相距超过聚类带的一对标号各自成组。`figure/leader-line` 现在是适配器：解析节点组与边占用、调用 `solveLeaderPlacements` 并序列化结果，不再保留第二套候选顺序或锚点实现。求解使用调用方的长度单位——PDIR-G 用毫米，旧 SVG 适配器用用户单位。

## 投影求解、专项检查与版本复核

`mechanical.structure` 与 `mechanical.assembly` 的正式构建经 `solveFreeCadProjection` 和注入的 FreeCAD 投影端口执行。求解器把每个投影视图的 SVG 与 manifest 映射为 PDIR-G 版本 2：按模型给出路径归属，逐视图锚点保留脚本射线消隐的 `visible`/`occluded` 或兜底 `not_assessed` 可见性，分解图的零件归属、局部放大视图的来源视图/窗口/比例、中心线、可见圆柱特征的自动中心线（`auto_centerlines`，缺省取 `Config.structureFigureAutoCenterlines`，以 `centerline` 图元写入，重试/跳过告警与工具链路一致）与隐藏线线型一并进入几何；模型文件摘要进入 `PdirDocument.sources` 与 `figureSourceDigest`，渲染失败映射为类型化的 `FigureSolverError` 码。`Config.mechanicalStructureEnabled` 与 `Config.mechanicalAssemblyEnabled` 默认 `false`；开关未开、缺少 `subprocess` 服务或缺少 `freecadcmd` 时显式报 `setup_required` 与安装指引，`capabilities`/`prepare` 另外报告 `freecadRenderAvailable`，与求解器就绪分开。FreeCAD 脚本为引线、端子、局部放大标记与标号写入 `data-dsh-role` 属性供 PDIR 映射；没有消隐证据的锚点保持 `not_assessed` 并在该视图告警。

D3 专项检查位于 `checkDiagramSpecialty` 与 `DIAGRAM_SPECIALTY_PROFILES`，覆盖 `software.flow`、`software.state`、`system.block`、`software.sequence`、`electrical.circuit` 与 `mechanical.plot`。流程图检查分支、不可达步骤、已标注或未标注循环及期望步骤对应；状态图、框图与时序图检查连接方向、可达性、初始/终止状态、返回先于调用与自环消息；电路检查未接元件、极性证据以及导线几何交叉与连接的区别；曲线检查量纲、坐标范围、越界数据点、多序列图例与数据来源。发现区分提示性工程疑点与确定性矛盾；调用方明确确认的例外（不可达步骤、有意悬空、循环、反向时序）记录后不阻断；各图型档案列出限制，一种图型通过不推定另一种受支持。

D4 覆盖矩阵位于 `buildFeatureCoverageMatrix`。每个权项特征对应一行，状态为 `no_figure_needed`、`shown`、`text_only`、`pending_verification` 或 `contradiction`，并给出说明书段落/引文、图号/视图/部件/关系关联与证据条目。显式 `refNumbers` 与 `relation` 核对缺失或不一致引用；`FigurePlan`、说明书正文与客户来图原始区域分别增加检查，缺少规划、说明书、客户区域或确认时记入 `degraded` 且 `complete: false`，不伪造完整覆盖。`figureNeeded: false` 的特征不被强行配图，客户来图保留原始区域与确认状态。

E2 版本复核位于 `reviewFigureVersion`。它按 PDIR-S、PDIR-G 与摘要对照两个不可变版本，区分仅排版变化（坐标移动或呈现元素）、标号变化、零件/关系增删与修改以及几何变化；仅排版变化不设置 `technicalChanged`，技术变化与未证实的宣称都要求专业复核。宣称来自原始披露的引文必须在原始材料中逐字定位，缺失或不一致成为 `not-found` 或 `contradiction`。旧回执只有在绑定的语义或制品摘要与当前版本一致时才为 `valid`，否则报告 `stale`。

## 标注桥

`bridgeAnnotationHints` 把外部标注器的像素提示转换为绑定制品的 `AnnotationPatch`。`createCoordinateSpace` 先换算 surface 像素到 SVG 用户单位，再换算到毫米，缩放、平移与 90 度旋转都可逆。补丁携带精确的 `artifactRef` 与 `artifactDigest`、必填的 `unresolved` 数组，并且只允许四类操作：`move-annotation`、`relabel`、`remove-numeral` 与 `set-view-name`。移动不改变目标部件与视图；锚点要求部件目标且不得与位置提示同时给出，来自其他视图、其他部件或被遮挡的锚点会被拒绝。位置提示是画布毫米中的文字图元原点并取代旧目标锚点；提供方重建布局时对标注图元应用同一套锚点或提示落位，`set-view-name` 会拒绝标注 id 冲突。新增附图、增删零件与改变归属不进入补丁，仍回到规划与语义审批。

`solveAnnotationPatch` 原样保留全部非标注图元，只平移或删除补丁涉及的标注组，并把结果交给 `assertFigureLayout` 重新校验。`renderAnnotatedFigure` 序列化新的 PDIR-G、清除旧语义确认；窄模式只接受 `relabel` 与 `set-view-name`，返回 `deliveryReceiptEligible: false`，明确不承诺几何稳定。`buildPatchedDrawingArtifact` 产生新 `artifactRef` 与新的 checked／delivered SVG 哈希；`buildApprovedPatchedArtifact` 重新取得语义审批。旧交付审批因 artifactDigest、caseSemanticDigest 与 SVG 哈希同时变化而失效。

`findSpecLinkFindings` 把图面标号与部件名同说明书段落对照，报告缺标号、多标号、名称不一致与图号引用缺失，并给出 `章节#段落` 定位。它只返回发现，不改写说明书正文。

## 正式交付

`generate_patent_figure` 把规范化输入写在预览 SVG 旁并返回 `figureInputPath`。`build_pdir_figure_artifact` 读取该文件，分两阶段执行。`prepare` 编译 PDIR-S，从说明书抽取部件与关系，按标号和关系端点挂回 `EvidenceRef`，再把证据传播到视图与标注，返回 `semanticDigest` 与仍缺证据的对象。`record_figure_review` 用该摘要签发 `figure-semantic` receipt 后，`build` 重新编译同一份 PDIR-S，要求证据完整、校验 receipt、经已登记提供方或注入的 Graphviz JSON 渲染器求 PDIR-G，并只从 PDIR-G 序列化交付 SVG。输入、PDIR-G 与 SVG 按内容寻址写入只读来源 `figure-sources/<sha256>.{input.json,geometry.json,svg}`，说明书来源位于 `figure-sources/specification.<sha256>.md`；每份来源先写入、读回并校验摘要，然后才把制品写入案卷的 `artifacts/`。写入成功后才发布 `figure-sources/current/<figN>.json` 当前版本指针，记录 artifact 与各来源摘要；基于不同旧版本的并发构建以 `file_conflict` 拒绝，相同内容重试返回同一身份。旧来源文件保持只读，摘要不符按缺件报告，不回退到更新版本。

可复现性检查只在制品带 `geometryContent` 且 `Config.figureFontFiles` 记录每个实际字体文件时通过。它不重跑 Graphviz 布局，而是确认几何与环境都已内容寻址、足以重放；缺任一项时保持 `not_assessed`，正式成文门禁拒绝该制品。面板、原始 DOT 与内置模板尚无正式构建器，仍走预览通路。

`build_patent_filing` 通过 `patentFigureCapabilities.deliveries` 把 DOCX 摘要、交付记录摘要与可选 PDF 摘要追加到 artifact 交付链，写入新的 `drawing_artifact` 并报告 `figureDeliveryRef`。`verify_patent_filing` 重算同一引用，并按同目录 PDF 核对交付记录。`error` 门禁下缺少记录器是 setup 失败，不静默跳过。

`dsh-patent-filing` 的 `verifyElectronicFilingPackage` 按已确认的 20240120 标准档案读取官方 WORD 转 XML 案卷包（目录或 zip），校验可选的 `List.xml`（声明文件数、DTDVersion、文件名/路径一致与包内 XML 完整性）、`100001`–`100004` 与可选的 `110101`/`120101` 摘要附图指定，按官方问答问题 28 拒绝跨文件夹同名图片，并把权利要求、发明名称、说明书五部分、段落、表格、列表、公式对象、摘要与附图同已批准草案逐项对照，问题定位到文件、节点与行；PNG 参考图按字节或像素身份比较，JPG/TIF 重编码使用随包 Pillow 比较器按部署容差判定，缺少比较证据时保持 `not_assessed`。标准档案记录 2026-12-19 从官网取得的材料（数据标准、批量接口、编辑器安装包与手册、五书模板、常见问题解答、格式指导与 2023 电子申请指引）；对官方编辑器的静态核对确认编辑器案卷包不含 `List.xml`，输出带 DOCTYPE/stylesheet 处理指令、根元素 `lang="zh" country="CN"`、`p`/`img` 属性与 `<code>_<n>.jpg` 图片，不宣称已完成 Windows 实际导出。`verify_patent_electronic_delivery` 与 `buildElectronicDeliveryReport` 绑定标准、转换工具、正式 DOCX 与 v3 交付记录摘要、案卷包摘要、逐图映射、官方核对视图与人工结论，分别报告「正式成文完成」「电子文件核对通过」「待人工提交」，允许已接受并绑定当前案卷包的人工 `abstractFigureNumber` 只补足缺少请求书的摘要附图指定缺口，重新转换后要求新的人工结论，并只在真实 `official-system` 回执下记录已提交。官方导出样例、核对视图、真实回执与 C4 原生 XML 输出在本机保持阻塞。

## 附图草稿状态

PDIR 之外的草稿路线是 `figure/draft.ts` 中的一个小状态对象，由 `figure/draft-store.ts` 按图号存放在 `<caseDir>/figure-drafts/fig-<N>.json`。草稿记录案卷 id、图号、规范图型 id、当前结构化输入、当前修订号、渲染的 SVG 摘要、预览路径与检查发现、每个冻结修订号的附图页摘要，以及可选的渲染上下文（全案图数、是否入图号、落版指标与渲染复核判据）；它不写 PDIR 文档、验收记录或 receipt。每次渲染生成下一个修订号，携带过期基线修订号的修改以 `stale-revision` 失败；`finalizeFigureDraft` 冻结当前修订号与其附图页摘要，之后的修改把草稿重开为下一个修订号，冻结记录保持不变。发布在文件锁内比较磁盘上的修订号并原子写入规范 JSON。`draft_patent_figure` 工具经草稿渲染器注册表渲染直绘图型，落版成附图页，把 `checkFigureRendering` 与 `drawingComplianceChecks` 的结果转为草稿发现，经 Inkscape 端口导出预览 PNG，接受可选 `figure_count` 用于多图案编号与图号落版，并以修订号守卫与渲染上下文写入草稿。Open CAD Studio 绘制端口（`figure/ocs-drawing-port.ts` 与 `figure/cad-base-drawing-adapter-runtime.ts`）把草稿绘制图元下降为 `DSH-` 角色图层（`DSH-INK`、`DSH-LEADER`、`DSH-NUMERAL`、`DSH-CENTERLINE`、`DSH-HATCH`、`DSH-ANNOTATION`）上的 `entities_create` 调用，经 `--serve` 保存中间 DXF 并以 `layer_attributes` 出 SVG，钉住版本 `2026.53`，只在出图保留每个用到的角色图层且通过底图出图校验时接受产物；它不改写客户底图自己的图层。草稿工具按输入形状选择渲染器：矢量字段（`sections`/`circuit`/`plot`/`sequence`/`appearance_views`）走矢量渲染器，`{entities, base_drawing_path?}` 走 `mechanical.section`、`electrical.circuit`、`mechanical.plot` 的 Open CAD Studio 渲染器并按图型裁剪角色；图号追加在 `DSH-CAPTION`，出图请求强制 `orientation: portrait`，输出包含 `dxf_path`。交付复核的整幅图框判据只统计带描边的闭合轮廓，白色页面背景矩形与裁剪矩形不算图框。`finalize_patent_figure`（`tool/finalize-patent-figure.ts`、`figure/draft-delivery.ts`、`figure/draft-evidence.ts`）按冻结页与保存的上下文重算渲染复核（使用保存的渲染判据）、交付复核与形式合规；任一检查出现阻断级发现时询问宿主 `approval` 服务，只有 `allowed-once` 结论才允许代理人带发现定稿（`approved_with_errors: true`）。随后把当前修订号的冻结页与带 `draftFacts`（图号、图型 id、申请类型、标号、组件、合规输入与落版指标）的可重读 legacy 输入 JSON 写入 `figure-drafts/frozen/`，把 legacy v1 制品与 `evidenceGrade: 'draft'` 的版本 2 验收记录写入内容寻址存储，并把草稿状态置为 finalized；冻结修订号不会被覆盖，之后的 `draft_patent_figure` 调用重开下一个修订号。draft 证据等级保留标准四态 `renderCheck` 报告：仅因 `not-measured` 未评估的报告保持 `not_assessed`，由 draft 策略显式接受，阻断级发现仍判失败；核验同时检查 `draftFacts` 与制品及验收记录一致，并重算 `deliveryReview` 与 `compliance`（`draftComplianceReport`），合规使用保存的落版指标与全案图数。存在字高下限而缺少字高量测时，合规显式记 `not_assessed`。`readFigureCaseFacts` 把 `draftFacts` 投影为成文预检的图面分析与标号表；经 `record_figure_review(figure-delivery)` 签发 receipt 并返回新的 `acceptance_ref` 后，`build_patent_filing` 直接接受冻结页而不需升级 PDIR。本期受管案件作用域未启用该定稿工具。

## CAD 来源绑定、映射快照与来源门禁

CAD 来源统一经宿主导入操作进入（`import_cad_source`、`importCadSource`，或由桥接适配器产出同样的原始输入）。宿主对原始字节计算 SHA-256，调用方不能提供摘要。JSON 清单、部件登记、映射表、解析快照、状态清单与豁免写入独立 `cad-resources/scopes/<scope-hash>/`，不改变旧 `artifacts/index.json`；建模源与 STEP/IGES/BREP 导出字节在 legacy 案卷中写入 `figure-sources/<sha256>.<ext>`，在受管案件中写入 `CaseToolScope` 对象。独立插件仓库的 `dsh-cad-studio/patent-bridge` v0.50 参考适配器通过 CAD Studio 公开运行时导出真实 STEP，并解析带模型修订号的特征/场景对象，再在同一服务领域经 `patentCadSources` 注册 `cad-studio` 提供方；它的共享 fixture 由同一宿主导入操作生成引用，fake provider 只作为测试替身。

`cad_component_registry` 持有宿主创建且不可变的 `cmp_*` 身份，以及当前名称、别名与状态；独立标号表把这些身份映射到标号，改号不改变部件身份。`cad_binding_table` 引用一个不可变登记版本，逐行绑定已登记部件、提供方、提供方命名空间内的不透明 CAD 对象、角色与固定锚点规则。`resolve_cad_mapping` 是生成前唯一允许调用提供方的操作，它解析候选并写入不可变 `cad_mapping_resolution` 快照。正式 `build_pdir_figure_artifact` 只接受来源、登记、解析快照（以及 M3 的状态清单）的不可变引用，绝不接受可移动当前指针；其 `prepare`/`build` 只重读 CAS，不调用提供方。

来源清单、模型文件、登记、映射表与解析快照进入 `PdirDocument.sources`，单导出模型同时挂到各视图 `sourceContent`。任一引用变化都会改变 `semanticDigest`、`figureSourceDigest` 与 `artifactDigest`，旧 `figure-semantic` 回执因此失效。`sourceIntegrity` 取 `verified`、`not_assessed` 或 `failed`，只说明清单、文件与跨引用完整性，不代表整图合规；`evidenceLevel` 取 `authored`、`export-only` 或 `reference-only`。`Config.cadSourceGate` 只适用于正式构建：文件缺失/被篡改、摘要不符、清单非法与跨引用冲突在任何档位都失败；无来源的旧调用保持 `not_assessed` 并放行；有效 `authored` 在三档都放行；有效 `export-only` 在 `off` 下记录限制并放行、在 `warning` 下给出明确警告并放行、在 `error` 下拒绝。`generate_structure_figure` 是非正式预览：给出 `cad_source_ref` 时，模型数量与路径只从已核验 bundle 取得，原始外部 `model_path`/`model_paths` 无需继续存在；它报告同一完整性与证据词汇，并把已解析来源加入复用键，但不应用正式门禁。

`Config.cadAdmission` 把几何准入与来源完整性分开评估。纯评估器返回 `FigureCheckStatus`、发现与未评估事项：示意图用途把几何缺陷记为提示级，正式结构与装配则保持缺测量为 `not_assessed`、已测失败为 `failed`。`resolveCadAdmissionConfig` 负责集中解析默认值；当前检查包括实体有效、闭合壳、流形边、干涉体积与最小壁厚。`precheckCadModels` 逐个重读 CAS 模型并重算 SHA-256，在共享截止期与 subprocess 封装内运行 FreeCAD 脚本，只有脚本回传摘要与宿主一致才接受证据；取消、超时、非零退出和坏输出都保持为结构化 `PatentToolError`。提供方证据给出时与宿主来源并列记录，冲突保持显式，由宿主复算控制准入。正式 `build_pdir_figure_artifact` 在 `prepare` 与 `build` 运行已启用的准入：`warning` 保留报告并继续，`error` 阻断 `failed` 与 `not_assessed`；完整性失败和取消在任何档位都失败。因而只有 FreeCAD 而缺干涉或壁厚测量时，要让 `error` 通过，需关闭对应检查或提供匹配证据。

不可变 `cad_state_manifest` 把作者选择的 `assembled`、`working` 或 `exploded` 状态绑定到父 bundle、作者参数、提供方与派生模型摘要。`createLegacyCadStateStore` 与 `createManagedCadStateStore` 为父 bundle、派生字节和清单提供同一状态存储；`persistCadState` 经该端口重验父来源，受管写入还把模型与清单对象纳入同一候选。正式构建经 `cad_state_ref` 绑定：单一派生模型喂入所有普通视图的 `modelPaths` 并成为各视图 `sourceContent`；作者导出的爆炸模型不设置启发式 `exploded`。首版要求同图所有视图共享一份派生状态；`view_states` 或 `view_state_refs` 会被明确拒绝，避免两个状态静默投影同一文件。只有该绑定路径允许 `mechanical.assembly` 使用一份组合派生模型。

`cad_admission_waiver` 是不可变 canonical JSON，包含作用域、精确的 `bundleSha256`、可选 `mappingSha256`、`modelSha256`、一项或多项精确的 `{ checkId, ruleVersion }`、理由与可选失效时间。空范围和通配检查 id 非法。`record_figure_review` 通过独立的 `cad-admission-waiver` 审批范围绑定记录摘要；证据确认与语义审批回执不能授权豁免。该范围要求独立的 `figureWaiverApprovalIssuer` 与 `figureWaiverApprovalKey`，且不同于普通附图审批身份和密钥；校验方按 receipt scope 选择可信签发者与密钥。正式 `build_pdir_figure_artifact` 接收 `cad_admission_waiver_ref` 与 `cad_admission_waiver_receipt_ref`，验证专用回执后只应用结构化 `modelSha256` 与检查 id 精确匹配的阻断发现。生效的记录与回执在计算 `semanticDigest` 前进入 `PdirDocument.sources`。模型、bundle、映射或规则版本变化，记录过期或完整性失败都会使豁免不适用；原发现继续带引用可见，未列阻断项仍失败。

`cad_geometry_fact` 针对不可变 bundle、可选映射/状态引用、毫米单位和可重读 JSON 证据记录 `component_present`、`through_opening`、`adjacent`、`spacing_range` 与 `visible_in_state`。`observed`、`absent`、`not_assessed` 三态分离；孔径和间距数值只允许用于 `observed`，记录本身不含 `EvidenceRef` 或专业结论。覆盖矩阵特征可携带不可变几何事实引用，矩阵行返回引用及 `not_assessed` 或 observed/absent 摘要，但原五态状态与计数保持不变。工作台 DTO `WORKBENCH_DTO_V2` 在 legacy 与项目读取路径中透传这些可选字段。专业结论保存在独立的版本化确认负载中；`cadClaimConfirmationDigest` 把结论、理由、事实 sha256、bundle 与可选映射/状态 sha256 绑定到 `evidence-confirmation` receipt。`verifyCadClaimConfirmation` 只有在受信 `ApprovalReceiptVerifier` 校验通过且全部记录结论为 `supported` 时才返回 `confirmed`；输入变化返回 `stale`，无回执或校验失败返回 `unconfirmed`，有效的 `pending` 或 `unsupported` 仍不通过。

`cad_review_thread` v1 以 canonical JSON 记录不可变三维复核线程：身份为稳定的 `componentId` 与 `ruleId`（拒绝 `Face13` 等拓扑编号与 `anchor:*` 标识），并保存来源/映射/状态引用、消息、可重读附件（含 PNG/JPEG/WebP 截图）与定位提示；`closed` 必须携带 `figure_review@` 形式的 `resolutionReceiptRef`，新修订用 `parentRevisionSha256` 链接父摘要且不覆盖旧字节。`saveCadReviewThread`/`loadCadReviewThread` 与受管 `saveScopedCadReviewThread`/`loadScopedCadReviewThread` 经内容寻址存储读写，`verifyCadReviewThreadAttachments` 重读附件核对 sha256。`appendAgentNote` 只追加代理消息并把 `open` 最多推进到 `addressed`，忽略调用方伪造的状态或审批字段；`closeReviewThread` 只接受宿主 `ApprovalReceiptVerifier` 验证通过且绑定当前 canonical 摘要的 `evidence-confirmation` 回执；`relocateThreadsForSource` 在新来源上按 `componentId` 与 `ruleId` 经 `PatentCadSources.resolveObjects` 解析，唯一命中时更新位置并重开已关闭或失效的线程，歧义、缺失或未评估时写 `invalidated` 新版本并保留原消息、附件、定位提示与旧版本字节。`projectCadReviewThreads` 把每条意见投影到 PDIR-G 共享毫米画布：只使用该意见自己部件在各视图的锚点，同视图有多个锚点时必须提供精确锚点 id，不跨视图或跨部件借用结论，无证据保持 `not_assessed`，显式视图毫米提示缺共享画布偏移时标 `offset-required`，不读取 SVG viewBox。

`listCadSourceReviewThreads` 与显式 `ProjectRef` 的 `listProjectCadSourceReviewThreads` 是只读工作台端点：每个 `threadId` 先按 `parentRevisionSha256` 链排除父版本选出头版本，分叉时再按消息时间与引用确定性挑选，返回来源、映射、状态与关闭回执校验状态、失效范围与逐视图投影；关闭线程只有在其未改动版本把受信 `evidence-confirmation` 回执绑定到父摘要时才标记为已验证。受管模式只读取经 `ctx.patentCase` 已提交的 `cad_review_thread` 证据记录，共享读取只收 `case` 作用域，项目读取只收匹配 `matterId` 与 `projectId` 的 `project` 作用域线程，缺项目、错项目或跨 Matter 的引用返回 `PROJECT_REQUIRED` 或 `PROJECT_NOT_FOUND`；两个端点对分享查看者保持 owner-only，默认能力表把只读的 `cad-source-review-threads` 与 `read-only` 一并标为可用，编辑与正式交付能力保持不可用。浏览器面板尚未接入这些只读端点。

当前 `mechanical.section` schema（图型/typeRef 版本 2，载荷版本 1）的 `SectionHatch` 接受 `'solid'`，同时保留旧 v1 schema 供历史制品使用。`assertDrawingArtifactV2` 按 artifact 声明的版本解析 typeRef 与 PDIR 载荷 schema，因此携带 v2 才允许的涂黑变体、即使重算过摘要的 v1 制品也会被拒绝；`figurePayloadSchemaForVersion` 向其他校验方公开同一份版本化 schema。手工 `generate_patent_figure` 剖视与 `sections.source` CAD 切剖均接受 `'solid'`；来源路径跳过剖面线线段生成，避免给涂黑零件附带剖面线。涂黑零件用一条带 `fill-rule="evenodd"` 的黑色填充路径绘制外轮廓与孔环（`Geometry.fillRule`），孔洞保持不填充；渲染复核把黑色实心填充纳入文字压盖判定，文字框落在实心涂黑上时报告 `text-clearance`。未开启涂黑的旧 hatch payload 与 SVG 输出保持不变。

提供非空 `structureEdgePolicy` 时，FreeCAD 脚本按模型边几何为每个投影 path 写入 `data-dsh-edge-kind`：直线边界为 `outline`，圆角/样条曲线为 `curve`，模型接缝为 `seam`；FreeCAD TechDraw 自身只按线宽区分可见/隐藏线组，不输出这些语义类别。分类在直线中点与三次贝塞尔曲线内部点采样，共享顶点不会决定整条路径的类别。FreeCAD 26.3.0 实测中，圆角 fixture 同时产出 `outline` 与 `curve` path，闭合样条拉伸在隐藏线投影中暴露接缝，删除 `seam` 时全部 `curve`/`outline` 路径保持不变。策略只允许删除非技术类别 `seam`，`outline` 与 `curve` 始终保留。每个受影响视图把原投影与处理后 SVG 分别写入 `figure-sources/<sha>.original.svg` 与 `figure-sources/<sha>.processed.svg`（列入 artifact `supportingEvidence`），按视图报告删除类别与数量；未提供非空策略的构建逐字节不变。`build_pdir_figure_artifact` 通过 `structure_edge_policy.drop_edge_kinds` 接受策略，并在 `projectionSvgs` 返回逐视图证据与统计。未知边类别、标签或非 translate 变换仍 fail loud。

`generateCadSourceImpactReport` 写入 canonical `cad_source_impact` 资源，不改变指针或审批。legacy 反查扫描 `figure-sources/current/*.json`，按 `artifactRef` 读取制品并检查 `PdirDocument.sources`，因此经 `putContentAddressed` 写入而 `index.json` 未登记的制品仍可找到。`ManagedCadSourceImpactReader` 只使用一个显式 `ProjectRef` 及其项目概要与快照，保持同案不同项目隔离。每张受影响图记录旧/预期语义与来源摘要、当前制品身份、失效的 `figure-semantic` 与 `figure-delivery` 范围、`requiresProfessionalReview`，以及提供说明书时的 `SpecLinkFinding` 建议。几何指纹只解释差异，绝不延续审批；即使摘要相同的字节伴随冲突指纹，也要求新的专业决定。

## 逐视图锚点可见性

结构线稿的 manifest 锚点带 `view`、三维来源点、投影二维点与 `visibility`。FreeCAD 渲染器可注入 HLR 证据端口；未注入时每个锚点保持 `not_assessed`，该视图另记一条警告。未绑定来源的旧调用中，判为 `occluded` 的锚点仍保留引线并在该视图的警告里点名。来源绑定候选路径中，脚本在每个视图内按固定规则优先级检查候选，复核可见性与所属零件投影占位，并选第一个可见候选；某视图全部候选被遮挡或未评估时不画该标号与引线，manifest 保持 `occluded` 或 `not_assessed`，另一视图的可见结论绝不改写本视图。正式来源绑定构建要求每个必需部件在指定视图里至少有一个可见锚点，否则阻断；`assertFigureLayout` 仍对实际生成的图元执行全部呈现属性检查。同一个 3D 点可以在一个视图可见、在另一个视图被挡住。

新渲染的结构 manifest 在逐视图条目上带 `cylinders` 数组（旧录制 manifest 省略该字段）：每项含 `featureId`、`role`（`through_hole`、`blind_hole` 或 `shaft`）、模型坐标轴线、中心、直径、轴向区间、初始与重试投影中心线候选，以及以投影消隐几何为凭的 `visibleInView`。仅当至少一个视图带 `cylinders` 时，`generate_structure_figure` 才返回 `cylinderSummary`，按图号、模型路径、规范轴、中心、轴向区间与直径跨视图去重物理特征，并报告计数、直径与绘制/缩短/跳过的中心线组数。自动中心线只在普通投影视图尝试：手工 `centerlines` 保持原样，每个按显示去重的组依次尝试初始线段、缩短重试，仍有冲突则跳过，每次缩短或跳过都写成带图号、视图、特征、角色、直径与动作的 warning；`figure/structure-auto-centerlines` 这一共享实现同时服务工具链路与 `solveFreeCadProjection`。

结构 manifest 在已载入模型 `isValid()` 为假或存在未闭合壳时，顶层还会带不阻断的 `modelWarnings`；零面或零边模型在投影前走现有渲染失败路径；`generate_structure_figure` 与 `solveFreeCadProjection` 把这些说明并入各自的 warnings，没有 `modelWarnings` 的旧 manifest 仍可读。

结构线稿的三维建模交给外部 dsh-cad-studio 插件：在其中完成建模，用 `cad_studio_measure` 与 `cad_studio_check` 校核尺寸和几何，再用 `cad_studio_export` 把 STEP/BREP 导出到案卷目录（建议同时保留 `04-撰写/cad-models/*.json` 建模源副本或记录插件版本作为建模源留档）。随后由本仓 `generate_structure_figure` 与正式的 `mechanical.structure`/`mechanical.assembly` PDIR 构建消费该模型文件，完成投影、件号、局部放大、中心线、落版与复核；现有求解器把模型文件摘要绑定进 `PdirDocument.sources` 与 `figureSourceDigest`，`auto_centerlines` 作为 PDIR 载荷字段随审批与制品摘要绑定。`cad_studio_sheet` 只用于内部工程图校核，不得作为说明书附图提交：其图框、标题栏、尺寸、BOM、球标与文字标注不符合《专利审查指南》第一部分第一章 4.3 的要求。

`figure/solver/anchors` 持有锚点身份与选择规则。id 由视图、部件与候选序号组成，同一部件在两个视图得到不同 id，各自保存自己的可见性。`buildViewAnchors` 保留全部候选，并把缺失的观测记成 `not_assessed`。`selectVisibleAnchor` 只在该视图与部件的候选里取第一个可见锚点，没有可见候选就返回 `not_assessed`，不复用遮挡点。`figure/solver/providers/freecad` 把 manifest 的视图名与零件下标映射为 PDIR 标识，缺少所需映射即 fail loud，且不会从另一个视图读取可见性。

## 引线端子

`figure/primitives/terminal` 持有端子选型。涂黑材料用图型的 `blackened` 规则，局部材料厚度不超过 `thinWallMaxMm` 用 `thinWall`，其余用 `default`；图型没有声明规则时用 `DrawingStyle.terminal.fallback`。薄壁阈值冻结为 3.0 毫米。厚度取锚点到最近材料边界的距离；边界点沿内法向量向对侧投射。圆点必须落在材料上且不在空腔内；箭头尖必须落在材料上、箭尾必须离开材料；两者都要避开其它零件轮廓与标号文字框。直绘 SVG 通路（`figure/section-diagram`）画实心圆或三角形并写 `data-dsh-role="terminal"`，FreeCAD 结构脚本按毫米画同一种端子。四类 Graphviz 图型的规则都是 `none`，将来需要端子的 Graphviz 图型必须改绑 SVG 发射器。渲染复核把端子当作符号，不参与线条判据。

## 数值容差（P0-6）

`tests/fixtures/figure-baseline/manifest.json` 登记 M3 的比较容差，`figure-tolerances.spec.ts` 把它们与代码常量逐项核对；改动任一值就是改动验收口径，需要评审。五类直绘图型按 1e-9 毫米比较画布与图元，即同一布局函数的浮点舍入上限。四类 Graphviz 图型在换算后按 0.01 点（0.0035 毫米）比较点坐标。结构线稿的件号锚点必须落在零件 0.5 毫米内，剖切来源回放按 0 毫米比较录制几何。端子为直径 1.0 毫米的圆点、长 3.0 宽 1.0 毫米的箭头与 3.0 毫米薄壁阈值。引线标号容差为 0.2 毫米；按图型的净距下限为：剖视、结构线与内嵌标号 Graphviz 1.5 毫米，引线标号 Graphviz 与原始 DOT 0.5 毫米，电路与时序 0.7 毫米，曲线 0.9 毫米，外观设计不判。

## 未评估项

- 逐视图锚点可见性：FreeCAD 脚本逐锚点记录几何射线消隐的 `visible`/`occluded`；没有可用脚本结论且未注入 HLR 证据端口时，锚点保持 `not_assessed`，并由该视图告警。
- 外观设计（E3）：`PatentType` 仍为 `invention | utility_model`；`appearance.view` 只做排版，系统不宣称支持外观设计申请。
- 专项检查与覆盖矩阵：确定性检查与矩阵行反映调用方提供的特征、期望步骤、客户区域与确认项；语义等价、客户区域识别与未确认宣称保持 `pending_verification` 或要求专业复核。
- 客户来图中的端子几何：只有生成的 SVG 写 `data-dsh-role="terminal"`；未标记的圆点与箭头按普通墨迹量测。
- 涂黑剖面填充：当前 `mechanical.section` schema 接受 `hatch: 'solid'`；布局输出一条带 `fill-rule="evenodd"` 的黑色复合路径使孔洞保持空心，端子求解器对落在该材料上的标号应用 `blackened` 规则。
- 正式通路中的面板与 escape hatch：`build_pdir_figure_artifact` 从一份规范化输入构建一张图；面板需逐面板构建，原始 DOT 与内置模板没有 PDIR 求解器，仍走预览通路。
- 正式通路中的字体摘要：没有 `Config.figureFontFiles` 时，可复现性检查保持 `not_assessed`，正式门禁拒绝该制品。
- 评审路径的线宽：评审只消费证据、没有源 SVG，2/3 线宽代理在那里保持未评估。
- 嵌入 DOCX 图片内部的图号：验收器读 DOCX，不读图片字节。
- 未标 `data-annotation-id` 的客户 SVG：复核不猜测引线与标号的配对，这些引线保持未量测。
- 未标 `data-dsh-role` 的客户 SVG：交叉、净距与角色只在生成产物上可量测。
- 图纸在技术上是否清楚：规则量测几何与排版，内容由审查员判断。
- 官方 XML 导出样例与核对视图：macOS 开发主机没有 Windows/Word 转换工具与预览插件；官方标准、模板、手册与编辑器输出规则已记录，测试夹具是标准一致的内部测试，C4 原生 XML 输出保持未评估。

## 制图工作台 DTO

`@deepseek-ai/dsh-patent-core` 以 `WORKBENCH_DTO_V2` 作为当前工作台版本，并保留 `WORKBENCH_DTO_V1` 作为历史词汇，按该包的废弃策略在 2027-01-01 之后退役；工作台契约包括 `CaseSummary`、`FigureCaseSnapshot`、`FigureIssue`、`AnnotationPatchRequest` 与 `AnnotationPatchResult`。V2 在覆盖矩阵特征上增加可选几何事实引用、在矩阵行增加观察摘要，但不改变五态结果。快照携带案件与图身份、`artifactRef`/`artifactDigest`、PDIR-S 与可选 PDIR-G 及其摘要、交付 SVG 与媒体摘要、四态检查报告、带实测值与规则来源的问题、来源摘要与能力限制；请求绑定旧 artifact、artifact 摘要与 SVG 摘要，结果返回新快照或结构化 `WorkbenchError`。DTO 不含密钥或任意文件路径：Host 在受限根内解析案件，并独占来源、制品与审批写入。

## 工作台服务

`@deepseek-ai/dsh-patent-workbench` 在配置的案件根目录上暴露 `patentWorkbench` Remote 命名空间。它读取当前与历史的不可变 artifact，通过 `buildPdirFigureChecks` 配合已配置的审批校验器重算四态检查而不跳过审批，从 PDIR-G 解析问题区域、从可重读来源解析说明书段落，暴露 D4 覆盖矩阵的 `readCoverageMatrix`、E2 只读版本复核的 `compareFigureVersions`（含原始披露定位、宣称原始依据核验与旧回执失效报告）与只读 CAD 复核线程查询 `listCadSourceReviewThreads`，并以稳定的 `WorkbenchError` 码拒绝路径穿越与跨案引用。`restrictedEdit`、`approvalIssuer` 与 `approvalKey` 默认关闭，`coverageMatrix`、`mechanicalStructure` 与 `mechanicalAssembly` 也默认关闭；工作台能力行默认把 `read-only` 与只读的 `cad-source-review-threads` 标为可用，不宣称可编辑或可正式交付，B3/B4、D4、机械结构/装配、电子交付与原生 XML 在对应部署开关启用前保持不可用并附原因；配置受限编辑与签发字段后，受限编辑以及显式启用的功能行变为可用，Web 与 SDK 两个 `patent` preset 的提供方与签发配置口径由能力契约测试对照。`restrictedEdit` 启用时，`applyAnnotationPatch` 经标注桥与 Solver 校验绑定的 artifact 引用、摘要、SVG 哈希、视图、部件与可见锚点，写入新的不可变来源与影子 artifact，重算 PDIR-G/SVG/检查，并以 `awaiting-approval` 发布当前指针，旧审批仍绑定旧摘要。`approveRevision` 签发新的 `figure-semantic` receipt 并发布已审批 artifact；窄模式修订不能取得交付资格。`@deepseek-ai/dsh-client-ui-patent-workbench` 在该命名空间上注册 `patent-workbench` 会话视图：三栏分别显示案件与 PDIR-S 树、共享同一 SVG 字节的正式原图/摘要图/缩印预览、检查/问题/能力面板，以及受能力开关控制的受限编辑控件、待审批与 stale 反馈、旧版本并排回读；支持 50%–200% 缩放、窄屏面板切换与本地化空态和错误态。缺证据显示 `not_assessed`；浏览器视图仍把 B3 缩印复核、B4 成品文档复核、电子交付与原生 XML 输出作为明确限制展示，而 Host 在可选能力开关下暴露 D4 覆盖矩阵与 E2 版本复核端点，liveshare 端点表把这两个方法保持为 owner-only。在受管模式（配置 `mode: 'managed'` 与获授权的 `workspaceRoot`）下，服务通过 `ctx.patentCase` 读取已提交案件包，绝不回退到 `caseRoot`，并暴露以 `ProjectRef { matterId, projectId }` 为参数的显式项目级方法：`listProjects`、项目摘要/版本/快照/媒体/段落/覆盖矩阵/版本复核读取、`applyProjectAnnotationPatch` 与 `approveProjectRevision`。只带 `caseId` 的 Remote 方法只读取 `scope: 'shared'` 共享兼容投影；仅含项目投影的案件在只带 `caseId` 的读取中返回 `PROJECT_REQUIRED` 并被 `listCases` 跳过，项目读取则通过显式 `ProjectRef` 访问。不同项目的同名图在摘要、快照、版本、媒体、修订、队列身份和 `04-撰写/projects/<matterId>/<projectId>/figure-sources/<figureId>/` 下的物化路径之间保持隔离；项目缺失、错误或歧义分别以 `PROJECT_NOT_FOUND` 或 `PROJECT_AMBIGUOUS` 失败关闭，项目写入绝不修改共享兼容投影。浏览器视图按案件分组列出已提交项目，要求显式选择项目，并在项目或版本变化时重置请求、缓存与错误状态；所有 `patentWorkbench/*` Remote 端点对分享查看者保持 owner-only。

## 相关页面

- [专利子系统](patent.zh.md) —— 服务、工具与工作流 manifest。
- [dsh-patent-tools README](../../packages/patent/patent-tools/README.zh.md) —— 配置、附图工具与复核输出。
- [正式交付升级指南](../upgrade-guide/v0.2.3-alpha.3/patent-figure-formal-delivery/guide.zh.md) —— PDIR v2 构建器、语义审批、字体摘要与交付引用。
- [附图页码升级指南](../upgrade-guide/v0.2.3-alpha.2/figure-page-numbers/guide.zh.md) —— 页码、图号与成文门禁的迁移。
- [实用新型照片门禁](../upgrade-guide/v0.2.3-alpha.2/utility-model-figure-photos/guide.zh.md) —— 位图拒绝与 `patentType`。
- [图形内容与申请类型升级指南](../upgrade-guide/v0.3.0-rc.4/patent-figure-content-type/guide.zh.md) —— 内容/来源/用途、位图容器与照片区分，以及申请类型冲突。
- [图号身份与图序升级指南](../upgrade-guide/v0.3.0-rc.4/patent-figure-caption-identity/guide.zh.md) —— 期望图号、metadata 转路径绑定、来源声明与文档承载图号。
- [附图体例升级指南](../upgrade-guide/v0.2.3-alpha.3/patent-figure-drawing-style/guide.zh.md) —— 所级与案级体例文件、白名单覆盖与回滚。
- [影子制品升级指南](../upgrade-guide/v0.2.3-alpha.3/patent-figure-shadow-artifact/guide.zh.md) —— PDIR v2 记录只用于复核，不进入交付。
- [附图证据升级指南](../upgrade-guide/v0.2.3-alpha.3/patent-figure-evidence/guide.zh.md) —— 验收引用、审批回执与正式 v2 门禁。
- [标注桥升级指南](../upgrade-guide/v0.2.3-alpha.3/patent-figure-annotation-bridge/guide.zh.md) —— 坐标换算、受限补丁与重新审批。
