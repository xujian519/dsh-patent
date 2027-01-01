---
description: "面向 DeepSeek Harness 的申请文件出件：按随包模板（体例的唯一真相源）把 CNIPA 申请文件（摘要 / 摘要附图 / 权利要求书 / 说明书 / 说明书附图）成文为一件 DOCX，并对成品跑体例与内容断言。"
kind: "package-reference"
---

# @deepseek-ai/dsh-patent-filing

[English](README.md) | 中文

## 概述

把一件 CNIPA 专利申请文件——说明书摘要、摘要附图、权利要求书、说明书、说明书附图——成文为一件 DOCX，并对成品跑断言。体例的唯一真相源是随包模板：字体、字号、行距、首行缩进、分节数与页眉都由模板反解，`style` 块与模板不一致会在成文之前失败。内容以结构化模型传入；段落编号按 spec 的节声明执行——声明 `paragraph` 时引擎先剥掉源稿编号再按自己的序号重写。

## 目录

- [build_patent_filing 工具](#build_patent_filing-tool)
- [save_patent_filing_draft 工具](#save_patent_filing_draft-tool)
- [草案映射](#draft-mapping)
- [专业成文核心](#library-composition-core)
- [verify_patent_filing 工具](#verify_patent_filing-tool)
- [电子交付核对](#electronic-delivery-verification)
- [随包资产](#filing-assets)
- [配置](#configuration)
- [模型体验](#model-experience)
- [已知限制与暂缓事项](#known-limitations-and-deferred-work)

-----

<a id="build_patent_filing-tool"></a>
## build_patent_filing 工具

build_patent_filing 接收受控 `draft`（与 `render_patent_document` 的 claims-spec 模板同一份 `SpecDraft`，由 `dsh-patent-core` 的 `validateSpecDraft` 校验）、`outputName`、可选 `deliveryProfile`（缺省 `review`，或 `formal`），以及可选的 `caseId`/`outputDir`，写出一件五节的 DOCX。`outputDir` 按调用会话的工作目录解析（与 `read`/`write` 相同），真实位置落在工作目录之外时在写入之前即被拒绝；相对 `caseId` 也按该目录解析，裸案号唯一命中工作台的 `<案号>_<名称>` 目录时按该目录解析。`draft.figureFiles` 的路径按调用会话的工作目录或 `workbenchCaseRoot` 解析并受限于该根；越出根目录、符号链接解析到根外、非常规文件、超出单图或合计字节上限的附图，以及含脚本、事件处理、`javascript:` 或外部引用的 SVG 会在栅格化之前被拒绝。成文先写同目录暂存文件，按实际 DOCX、内嵌媒体、PDF 摘要与内容卫生扫描验证通过后再原子替换目标文件；验证失败以 `filing_verification_failed` 拒绝，旧成品与旧交付记录保持不变。review 文件名附「（待确认稿，非提交件）」，metadata（`docProps` 的 category/subject/comments）与结果报告同样标注非提交件；formal 文件名含 `.formal-<draftDigest hex>`，不同草案不会覆盖上一份 formal 成品。成品旁的 v3 交付记录保存 `deliveryProfile`、`draftDigest`、逐图 `evidenceGrade`、`preparedImage` 内容身份、DOCX/PDF/媒体摘要、`filingReviewRef`、formal 的 `signingReceiptRef`、著录项待补录、`engineVersion`、`abstractFigureNumber`、`placements` 与验证摘要；v1/v2 记录仍可读取，绝不自动升级为 formal。暂存后成文重新打开实际 DOCX，按落版期望核对正文图序、已解析的图片关系、嵌入媒体与 PNG 像素身份、摘要指定、实际显示尺寸、裁切与重图；不一致时在发布 DOCX 与交付记录之前以 `filing_docx_figures_invalid` 拒绝，像素相同的 PNG 转码可接受。结果还返回成品路径、位图、各节承载量、落版度量、段落编号、反解体例、模板 SHA-256、引擎版本、验收结论（含 `info.engineVersion` 与 `info.unmeasured`）与二值的 `deliveryProfile`。旧的 `content` 参数已删除：调用方再传它会在执行器参数校验处被「missing required property \"draft\"」拒绝。

在已绑定的受管案件会话中，`build_patent_filing` 改由宿主的 `patentFilingManaged` 服务解析受管操作，不再接受内联 `draft` 或写本地文件。调用使用唯一的当前 `patent.filing.draft` 资源头，或由 `draft_resource_id` 与 `draft_revision_id` 指定的已提交版本，携带绑定同一作用域的图面提供方执行 `composeManagedFilingReview`，返回候选 ID、校验记录、保存的 DOCX 与交付记录对象摘要以及成文报告。受管调用支持 `review` 与 `formal`，拒绝 `draft`、`outputDir`、`delivery_pdf` 与 `figure_number`；`signing_receipt_ref` 只用于 `formal`。`review` 生成待确认稿候选；`formal` 强制附图证据与成文预检按错误门禁执行，经受管提供方校验 `checks-clear` 的提交前审核 receipt 与 `filing-formal` 签认 receipt，经受管交付记录器登记逐图交付记录并返回交付引用。草案的 `figureFiles` 必须引用 `drawing_artifact@<64 位十六进制>`，且不写案卷目录或旧制品索引。存在图面返回记录时，不带项目标识的作用域会从案件的项目级资源与返回记录解析唯一项目；同一案件存在多个项目时失败关闭，直到支持显式项目绑定。申请稿按要求更新后，专利成文草案版本必须在这些更新之后提交，联合校验并绑定确切的成文草案版本与文本摘要。

调用给出 `draft` 时，成文操作内部还会在启动引擎工作目录前运行正式提交预检：部署的 `patentFigureCapabilities.filingPreflight` 从引用与 `artifactDigest` 均匹配验收绑定的同案制品中异步解析 `figure_analysis` 与 `numeral_table`，再调用纯函数同步预检。`filingPreflightGate: warning`（缺省）下，阻断违规与阻断的未评估项写入 `filingPreflight` 与 `warnings`，同时继续写出非提交审阅件；`error` 下，这些阻断项或缺失的图面输入在写出任何 DOCX 前以 `filing_preflight_rejected` 拒绝成文，缺少提供方报 `setup_required`，缺少 draft 报 `invalid_tool_input`。成文操作不信任门面或预置结论：它按阻断违规与阻断的未评估项重算 `formalBlockingPassed`，并要求 `report.draftDigest` 等于当前草案的文本投影摘要后才采信报告。`filingPreflight.draftDigest` 就是该文本投影摘要，与 formal 审核和签认使用的版本化草案投影 `draftDigest` 相互独立。

调用给出 `filing_review_ref`（来自 `patent_filing_review_v1` 的 `filing_review@<64 位摘要>`）时，成文操作通过 `patentFigureCapabilities.filingReview` 从 `<caseDir>/artifacts/` 重读 receipt，按当前草案文本、预检解析的附图输入与 `acceptance_ref` 重算版本化草案投影，并在写出任何 DOCX 前拒绝案件、投影版本、摘要、结构或内部一致性不符的 receipt。通过校验的 receipt 在 `filingReview` 中报告各门 verdict、计数、降级阶段、修订账本状态与 readiness；review 档展示质量失败或未评估结果且不强制运行该 manifest，formal 档则要求 `completed=true`、`degradedSteps=[]`、`failed=0`、`unassessed=0`、修订账本已清且 `readiness=checks-clear`。formal 还必须提供 `caseId`、`draft`、`filing_review_ref` 与 `signing_receipt_ref`（经 `patentFigureCapabilities.approvals` 按 `scope=filing-formal`、`deliveryProfile=formal` 与当前草案摘要校验），并通过 strict 正式提交预检。带附图的 formal 成文还会在摘要附图纸面字号低于 `Config.figureAbstractMinFontSizeMm` 或无法量测（位图、无生成元数据的路径轮廓 SVG、缺失落版度量）时以 `filing_figure_font_rejected` 拒绝，并在原因中写明实际值、阈值与度量来源；review 成文在给出落版度量时把同一原因写入 `warnings`。评估结果带 `thresholdBasis: "deployment"`；无文字线稿 SVG（`text_count: 0`、`outlined_text: false`）没有可检字形，按 `not-applicable` 处理而不拒绝，缺 `outlined_text` 的旧报告保持 `not-measured`。`evaluateFigureFontSamples` 按同一部署口径投影原尺寸、线性 2/3 与 40×60 毫米摘要字号，并绑定布局的 `sourceRef` 与 `layoutDigest`。review 成文不强制运行该 manifest，但调用方给出引用时必须校验。

内容卫生策略是 TS 与 `verify.py` 共用的一份版本化 JSON（`assets/spec/content-hygiene.json`）；部署经 `Config.contentHygienePolicy` 按类别覆盖并在插件加载时校验，成文把解析后的 canonical 策略与摘要交给 `verify.py`。formal 拒绝实际 DOCX 正文中的 `internalTraces` 与 `bodyPlaceholders`；`draft.meta` 的著录项允许 `待补录`/`____` 并在 `pendingBibliographic` 列出；`未试制`/`估算`/`须另行核定` 等 `effectSourceHints` 只作为提示上报，不做全局子串拒绝。

五节即法定节序：说明书摘要、摘要附图、权利要求书、说明书、说明书附图。附图按 `draft.figureFiles` 给定的图序入文——第 1 张进摘要附图节并在 40×60 毫米版心内等比适配，说明书附图节按模板实际版心（纸张尺寸减页边距）嵌入、每图独占一页，超高图按可用高度收缩以避免溢出或裁边。每条落版记录在既有宽度/缩放字段旁新增 `layout`：角色（`main-page` 或 `abstract-view`）、`page_policy`（`document-one-per-page`，与拼版路径的 `packed-sheet` 分开）、`rotation_deg`、`caption_role`、纸张与可用区毫米、实际嵌入尺寸、原图引用 `source_ref` 与 `layout_digest`。同一幅图同时进主图页与摘要视图时共用 `source_ref` 且各自持有不同的 `layout_digest`；超出可用区、原图引用不一致或布局摘要相同的度量以 `filing_figure_layout_invalid` 拒绝，旧引擎缺少 `layout` 的报告仍可读取且不补默认值。源件摘要对无 `<text>` 但带转轮廓线索（`aria-label` 或图号 metadata）的 SVG 写入 `outlined_text`，使成文与字号门禁能区分无文字线稿与转轮廓文字，不只凭 `<text>` 数为零猜测。`.svg` 源件先经 headless Chrome 栅格化，`.png`/`.jpg`/`.jpeg` 直接使用；`readDocxFigurePreviews` 从成品 DOCX 的实际字节（嵌入媒体字节、像素身份、显示尺寸与节序）生成复核预览，不读取源文件；已落版的 A4 页或摘要视图 SVG 会给出提示，因为再次嵌入等于把已落版页再缩放一次。

节标题、权项项号、附图说明图号与表题全部由草案结构生成、不由模型撰写：`contentFromDraft` 把五部分映射为法定 `h3` 标题、给权项加项号前缀、把附图说明列表项改写为「图N为……；/。」正文段，并在每个表格前生成「表 N · 名称」表题段——与 HTML 通道同一算法，两通道成文不可能分叉。段落编号按 spec 的节声明处理：声明 `paragraph` 时引擎写入 `[0001]` 形态的编号、剥掉正文里残留的源稿编号，编号与段落顺序不一致会报错（表题段既不计数也不占号）；随包 spec 的说明书节声明 `none`——没有法条要求段落编号——引擎既不写也不剥，段落原样入文。

<a id="save_patent_filing_draft-tool"></a>
## save_patent_filing_draft 工具

`save_patent_filing_draft` 经宿主的 `patentFilingManaged` 服务创建或更新受管 `patent.filing.draft` 资源。它校验受控 `SpecDraft`，要求每个 `figureFiles` 条目都是 `drawing_artifact@<64 位十六进制>` 引用，把草案规范化为 JSON 字节并保存为不可变案件对象，先登记以新资源或精确已提交基准版本为目标的候选，再在第二个确定性操作中提交对应版本。同时省略 `draft_resource_id` 与 `draft_revision_id` 会创建新资源；两者同时给出则基于该精确已提交版本更新，当前头已变化时以 `REVISION_STALE` 拒绝。同一次工具调用重放相同的候选与提交；候选暂存后若限制代次发生变化，提交以 `RESTRICTION_CHANGED` 拒绝。结果返回 `resourceId`、`revisionId`、`snapshotDigest`（已提交草案快照字节的摘要）、`byteLength` 以及候选和提交标识，可供 `build_patent_filing` 或后续更新使用；本工具只保存草案，不成文也不提交申请。`serializeManagedFilingDraft` 为宿主适配器提供同一份校验与规范化。

<a id="draft-mapping"></a>
## 草案映射

`contentFromDraft(draft)` 是确定性的 `SpecDraft` → `FilingContent` 桥：内容模型没有列表节点，一个 `list` 块落成逐项正文段；表题全文档连续编号（「表 N · 名称」），表题段在前、`table` 节点（首行表头）在后。`tests/from-draft.spec.ts` 里的一致性测试把同一份草案的权项项号、表题与附图说明图号与 HTML 通道 `renderSpecDraftSections` 的输出逐一对齐钉住。

`filingTextsFromDraft(draft)` 把同一份映射投影为纯文本，供交付时的同一性核对：说明书摊平为 `### ` 标题行与正文段、按空行相连，权项带项号逐行，摘要逐段一行，外加发明名称。预置的交付前置门禁对这些投影取 digest，证明前置检查读过的就是本次交付的文本；成文操作内部的正式提交预检扫描的也是这份摊平结果，被校验的文本与被写出的文本因此同源。

无附图发明（《专利审查指南》第二部分第二章 2.3）传 `figureFiles: []` 与空的 `drawingDescriptions` 部分：`contentFromDraft` 省略「附图说明」标题，成文时删掉「摘要附图」「说明书附图」两个可选节，验收按三节成品核对并把「附图说明」视为可选标题。实用新型仍必须有附图；该要求由 `spec-check` 执行，不在本包。

<a id="library-composition-core"></a>
## 专业成文核心

`composeFiling(input, options, cwd, signal)` 是从包入口导出的专业成文与校验核心。它接收已校验内容与调用方已备齐的附图路径、已解析的附图证据绑定与警告、已核验的草案与审核事实，以及暂存目录与输出文件名主干。它只在暂存目录内写出并验收暂存 DOCX，返回读回交付事实、序列化交付记录和发布前的成文结果字段，不解析案件根、不核验案件凭证、不把制品登记进案件索引，也不发布最终文件。

`buildFiling` 仍是面向既有目录的兼容编排层：它解析案卷目录、读取附图证据与凭证、执行预检、派生最终输出路径、登记交付记录，并发布暂存 DOCX 与交付记录。发布时对输出 DOCX 持有跨进程文件锁，在锁内替换暂存 DOCX 并写入交付记录；交付记录写入失败时，仅当当前 DOCX 仍匹配本次成文摘要才恢复旧件或删除本次成品，否则因其他写入者已替换该文件而报告 `filing_delivery_manifest_write_failed`。两个函数共用同一套专业校验、附图准备、成文/验收引擎调用与交付记录构造，旧调用方保持原有输出，受管案件适配器则可在不重写专业成文逻辑的前提下提供暂存输入与自己的凭证适配器。

`composeManagedFilingReview(scope, request, options, cwd, signal)` 是绑定逐调用 `CaseToolScope` 的受管 `review` 与 `formal` 成文编排。它经 `scope.readRevision` 读取唯一的基准草案版本，解析受控 `SpecDraft` JSON，要求每个 `figureFiles` 条目都是 `drawing_artifact@<64 位十六进制>` 引用，在成文前以解析后的草案与交付档调用可选的 `inputChecks` 回调，供宿主断言当前输入绑定的规则与法条校验；记录缺失或过期时在写入任何输出对象或候选前失败，从受管对象存储物化各图已交付 SVG，经注入的提供方执行受管附图证据、预检以及审核或签认 receipt 校验，再在临时暂存目录运行 `composeFiling`。它把 DOCX 与序列化交付记录保存为不可变案件对象。`review` 登记绑定草案快照与两项输出摘要、采用独立整合模式的 `patent.filing.review` 校验；`formal` 强制两项门禁按错误档执行，校验 `checks-clear` 提交前审核 receipt 与 `filing-formal` 签认 receipt，经受管记录器登记附图交付，并登记绑定成文档、准确草案版本与投影摘要、附图引用、验收引用、提交前审核与签认 receipt 引用及交付引用的 `patent.filing.formal.joint` 联合校验。它登记要求该校验的单个候选；任一输入、规则、实现版本或限制代次变化都会使校验过期；整个过程不使用案卷目录、旧制品索引或最终输出路径。

<a id="verify_patent_filing-tool"></a>
## verify_patent_filing 工具

verify_patent_filing 接收一个 `docx` 路径，返回 `passed`、未通过的断言明细与实测摘要。它断言的是读者平时看不见、只有复核时才暴露的体例缺陷——分节数、各节页眉、行距、首行缩进（图片段与说明书名称行按顶格核对）、字号（含表格）、以及是否出现任何非黑色文字（标题落进 Word 内置样式就是这样现形的）——加上内容断言：说明书五部分齐备、说明书名称（spec 声明 `specification_title` 时：首行等于权利要求 1 的主题名称、左右居中、其后空一行）、每一节都承载了内容、至少 1 项权利要求、段落编号从 1 起连续（按 spec 的节声明生效——没有节声明编号时该断言无主体），以及按解析后的共享策略扫描的内容卫生（`info.contentHygiene`）；独立验收缺省按 formal 档把内部痕迹与正文占位列为错误。每一节的有效默认页脚还必须含 `PAGE` 域；检查沿链接页脚回溯，并且只在文档启用首页不同或奇偶页不同时检查对应的首页/偶数页页脚。逐节断言抓的是「内容没落进那一节」：分节数、页眉与编号连续性在一份少了一节正文的成品上照样通过。它同时反解模板体例，模板漂移会被判为失败。嵌入图片内部的图号不在 DOCX 读取器可测量的范围内；`build_patent_filing` 在栅格化之前对附图源件做这项检查。给出 `acceptance_ref` 与 `case_id`（验收文件含多图记录时再给 `figure_number`）时，它还会重读 artifact、重算检查，并把交付记录、整份 DOCX 摘要与每一项内嵌媒体同盘上文件对照；结论在 `figureDelivery` 里报告，`figureEvidenceGate: error` 下不一致直接拒绝。它还核对成品正文附图结构：每个绘制对象的关系都解析到存在的 `word/media` 图片，正文图序与摘要指定符合记录的落版位置，实际显示尺寸不超出所在节可用区与期望值，非零 `a:srcRect` 裁切与重图被拒绝，缺少或未量测的检查记入 `info.unmeasured` 而不冒充通过；`info.engineVersion` 记录验收引擎版本，缺少摘要指定或落版位置的旧交付记录把文档级核对报告为 `not_assessed`。

<a id="filing-assets"></a>
## 随包资产

三份资产随包分发在包根，源码与打包两种执行位置都用 `import.meta.url` 定位。桌面打包时资产留在 `app.asar` 之外（`apps/desktop` 的 `asarUnpack`）：引擎、模板与 spec 都由 Python 子进程经真实文件系统读取，因此解析落在并列的 `app.asar.unpacked/`；资产未解包则解析失败，而不是把子进程读不到的路径交出去：

| 资产 | 职责 |
|---|---|
| `assets/template/申请文件模板.docx` | 体例的唯一真相源。`assets/template/TEMPLATE-IDENTITY.md` 记录该文件的指纹与 `docProps` 部件的去标识化动作。 |
| `assets/spec/申请文件.json` | 文书契约：节序、编号口径，以及验收要跑的断言。它的 `style` 块是模板体例的投影，`numbering_pattern` 是成文写入与验收核对共用的那一份匹配式。 |
| `assets/spec/content-hygiene.json` | 版本化共享内容卫生策略：内部痕迹、正文占位、著录项允许占位与效果来源提示，TS 与 `verify.py` 共用。 |
| `assets/engine/` | Python 引擎：`style.py` 反解体例、`build.py` 成文、`verify.py` 验收、`render_figures.py` 栅格化 SVG 源件、`compare_images.py` 比较参考 PNG 与官方 JPG/TIF 图片。 |

改体例就改模板。部署若自带模板，必须连同 `specPath` 一起核对：`style` 块与模板不一致会中断成文——这道检查正是本包存在的理由，用另一份模板悄悄排版出来的成品才是要防的缺陷。节的 `kind`、来源键或附图下标与内容对不上时同样中断成文，理由一样：空掉的那一节照样满足分节数、页眉与编号。

<a id="configuration"></a>
## 配置

Schemastery 配置，全部字段可选。

| 键 | 类型 | 缺省 | 含义 |
| --- | --- | --- | --- |
| pythonPath | string | 自动探测 | Python 解释器绝对路径。探测顺序：本字段、`DSH_PYTHON_PATH`、`DSH_PRIMARY_RUNTIME`、Harness home（`DSH_HOME`，缺省 `~/.dsh`）下的随包运行时、`PATH`。配置了却不存在时在加载期失败，不回落；什么都探测不到的主机仍会挂上本插件，由每次工具调用报出缺解释器。 |
| chromePath | string | 自动探测 | `.svg` 栅格化用的 Chrome 可执行文件绝对路径；覆盖 `DSH_CHROME_PATH`/`CHROME_PATH` 探测。 |
| templatePath | string | 随包模板 | 模板绝对路径；体例的唯一真相源。 |
| specPath | string | 随包 spec | spec 绝对路径；换模板时必须一并核对。 |
| outputRoot | string | 未设置 | 显式目录。仅当案卷目录无法解析、调用未传 `outputDir`、且调用未点名案号时使用。 |
| workbenchCaseRoot | string | 未设置 | 工作根目录。一个案卷是 `<根>/<案号>/`。DOCX 写在该目录的 `04-撰写/`。 |
| figureScale | number | 3 | 栅格化倍率，作用于附图自身的宽高。 |
| figureCaptionGate | `off` \| `warning` \| `error` | warning | 成文前的附图图号门禁：`warning` 把提示记入结果，`error` 拒绝成文。下一版本缺省改为 `error`。 |
| figureEvidenceGate | `off` \| `warning` \| `error` | error | 带 `acceptance_ref` 的成文或最终核验的证据门禁：`off` 不重算，`warning` 报告复核结论与缺口，`error` 还会在缺少 `patentFigureCapabilities` 提供方、案级检查失败或未评估、检查未评估、人工复核未完成、源图或 DOCX 哈希不符、或复核不一致时拒绝。 |
| filingPreflightGate | `warning` \| `error` | warning | 带 `draft` 的成文正式提交预检档位：`warning` 把阻断违规与阻断的未评估项写入 `warnings` 与 `filingPreflight` 并继续写出非提交审阅件；`error` 在写出任何 DOCX 前拒绝这些阻断项、缺失的图面输入或缺少提供方。 |
| figureAbstractMinFontSizeMm | number | 1 | 摘要附图纸面字号下限（毫米）：formal 成文拒绝低于该阈值或无法量测（位图、无生成元数据的转路径 SVG、缺失落版度量）的摘要附图，原因写明实际值、阈值与度量来源；review 成文只提示。默认 1.0；这是部署内控口径，不是法条结论。 |
| contentHygienePolicy | object | 随包策略 | 按类别完整替换 `internalTraces`、`bodyPlaceholders`、`bibliographicPlaceholders`、`effectSourceHints` 词表；未知类别或空词条在插件加载时拒绝。 |
| timeoutMs | number | 120000 | 单次引擎调用超时；SIGTERM→SIGKILL 宽限（3 秒）与单流输出上限固定不变。 |

引擎需要 `python-docx`，随包运行时载荷已带；解释器探测只判存在性、不预跑导入，因此应把它指向自带该库的解释器——第一次调用若撞上缺库的解释器，报错会点名是哪个解释器，而不是给一句看不出所以然的失败。`.svg` 栅格化需要可探测到的 Chrome，且只有 `figures` 里以 `.svg` 结尾的条目会走这条路。

`draft.patentType`（`invention` 或 `utility_model`）决定图形内容规则，`draft.figureContents`（与 `figureFiles` 等长）逐图声明内容、来源与用途。位图容器（`.png/.jpg/.jpeg` 或嵌入 `<image>` 的 SVG）不自动等同照片：未声明 `source=line-art` 时，实用新型在栅格化前以 `filing_raster_container_unverified` 拒绝（指南第一部分第二章 7.3(1)），发明只给容器提示；`source=photo` 在实用新型下拒绝，除非 `photoExceptionConfirmed` 为真，发明下只提示。草案、内容模型、PDIR artifact 与验收记录的申请类型必须一致，冲突以 `filing_application_type_conflict` 失败，不采用较宽松类型。栅格化之前按图序期望「图N」逐图核验图号：图内须有唯一、未隐藏、未裁切且与期望一致的可见 `<text data-dsh-role="caption">`；图1位置出现图99、重复图号、图1A/1B 改号与非图号文字都拒绝。`data-dsh-caption` metadata 只辅助文字转路径追踪：纯 metadata 无图形证据失败，带图形证据时须验收绑定图号一致且最终图面复核通过才放行。`captionInImage` 只表达图号在图内的来源声明，长度必须与 `figureFiles` 一致，位图与仅声明来源时记未评估，按 `figureCaptionGate` 提示或拒绝。图号由文档承载时，读回 `word/document.xml` 核对图号段落紧随对应附图、顺序完整且不与图内图号重复绘制。`verify_patent_filing` 只读 DOCX，看不到嵌入图片里的图号；成文时的这道门禁仍是图内图号的检查点。

带 `acceptance_ref`（`figure_acceptance@<64 位摘要>`；验收文件含多图记录时再给 `figure_number`）的调用会解析部署的 `patentFigureCapabilities` 服务，重新读取验收文件及其 `drawing_artifact@…` 目标、重算检查并校验交付审批回执。结果里的 `figureEvidence` 报告重算后的四态、是否与记录一致、人工复核状态与每一处差异。手写验收文件、换图或改字节都会在这里暴露；部署未发布该服务时，`figureEvidenceGate: error` 报 `setup_required`，`warning` 记录缺口。验收记录为版本 2，逐图带 `evidenceGrade` 与可选 `reviewCriteria`：`pdir` 保持完整五项检查的 PDIR 路径，要求带 `geometryContent` 或 `supportingEvidence` 的 v2 制品；`basic` 允许 legacy v1 制品或 v2 制品走受控降级门，但须 `renderCheck` 与 `deliveryReview` 通过、交付审批 receipt 校验为 `approved`，且案件、artifact、源图与检查保持一致；记录的判据让核验复现写盘时的渲染与交付复核口径。`draft` 以 legacy v1 制品承载定稿草稿页，旧输入带 `draftFacts`；核验先核对 `draftFacts` 与制品及验收记录一致，再按页面与事实重算 `renderCheck`、`deliveryReview` 与 `compliance`，要求三项都通过且交付审批校验通过、案件与制品一致，成文预检则把 `draftFacts` 投影为图面分析与标号表。draft 策略下仅因 `not-measured` 未评估的 `renderCheck` 计为通过而报告仍保持 `not_assessed`，阻断级发现仍判失败。`figureEvidence`、`figureEvidenceSummaries` 与交付核验都会报告等级；v1 验收记录只有在通过完整 PDIR 校验时才按 pdir 处理，绝不默认降级为 basic。

带 `acceptance_ref` 时，同一门禁按验收图号对草案附图取哈希（SVG 源图必须匹配 artifact 的 delivered SVG 摘要，位图必须匹配 `rasterSha256`）。DOCX 暂存后，成文重新打开实际文件，把每一项 `word/media` 与准备入文的位图比对，并始终在最终 DOCX 旁把 v3 `<输出名>.figure-delivery.json` 作为最后一个原子提交点写出；未带 `acceptance_ref` 的成文记录空的逐图绑定。`error`（以及 formal 档始终）下，未评估的检查、人工复核未完成、源图哈希不符、媒体不符、暂存验收失败或 DOCX 不可读都会拒绝成文，且不替换旧成品。

`figureEvidenceGate: error` 下，成文与最终核验还会通过共用的按图收集服务从验收文件的全部图重算案级三项检查；PDIR 图之间确定可判的冲突在存在 basic 图时仍报失败，缺少结构化数据的项按具体图号与原因报告，全部为 basic 的案级规则对 basic 通路不适用。结论为 `failed`、`not_assessed` 或与验收记录不一致时拒绝调用；图序按显式图号而非数组位置处理。

<a id="electronic-delivery-verification"></a>
## 电子交付核对

自 2026-01-01 起，国家知识产权局只接受 XML 格式的专利电子文件。`filing/electronic/standard.ts` 的已确认档案记录 2025-11-12 通知、20240120 数据标准与批量接口、运行于 Windows 10 及以上配合 Word 2013 及以上或 WPS 专业版 2015 及以上的 `V4.3_2_20261125` WORD 转 XML 编辑器安装包及其手册、五书模板、常见问题解答与格式指导，以及 2023-06-02 电子申请指引。档案记录文件编码 `100001`–`100004`（权利要求书、说明书、说明书附图、说明书摘要）、已停用的 `100005` 以及改为在请求书 `110101`/`120101` 的 `摘要附图/图号` 指定摘要附图、扁平 `<code>/<code>.xml` 与相对引用图片，以及 JPG/TIF/ST.33/ST.35 图片要求（指引为 JPEG/TIF、72–300 dpi、30 MiB、165×245 毫米、TIF Group 4、图号以文字形式位于图片外）。对官方 `V4.3_2_20261125` 安装包的静态核对确认：编辑器案卷包不含 `List.xml`（客户端/系统包生成，存在时校验）；输出 XML 带 DOCTYPE `/dtdandxsl/cn-application-body-20080416.dtd`、`xml-stylesheet` 处理指令、根元素 `lang="zh" country="CN"`、`p` 的 `id`/`num`/`Italic` 与 `img` 属性，图片为 JPG 并按 `<code>_<n>.jpg` 命名；这是静态证据，不是 Windows 实际导出结果。本链路先把 PNG 写入 DOCX，作为官方转换前的参考图。`ELECTRONIC_FIELD_MAPPINGS`、`ELECTRONIC_ALLOWED_DIFFERENCES` 与 `ELECTRONIC_STANDARD_BLOCKERS` 分别是 C1 字段映射表、允许差异清单与阻塞清单；`tests/fixtures/electronic-filing` 下三套标准一致的测试样包不是官方导出证据。官方导出件与核对视图、转换工具平台限制、真实提交回执与 C4 原生 XML 输出仍保持阻塞。

`verifyElectronicFilingPackage` 读取目录或 zip 形式的转换件，限制路径与大小（压缩文件本身在加载前即限制为 64 MiB，ZIP 解压按实际解压分块累计计数而不是信任头字段），剥离统一案卷包根目录，校验可选的 `List.xml`（声明文件数、条目、DTDVersion、`WENJIANBZ`/`XIANGDUILJ` 文件名一致与包内 XML 完整性），识别标准版本 1.0，并解析四书与可选请求书。它把权利要求、发明名称、说明书五部分、段落、表格、列表、公式/图片对象、摘要段落、图号标签与图序、图片格式/宽高比/大小以及摘要附图指定与已批准 `SpecDraft` 对照，每条问题定位到文件、XML 节点路径与行号。按官方问答问题 28，不同文件夹存在同名图片即拒绝，无论字节是否相同。图片内容按字节相等、PNG 像素摘要或随包 Pillow `compare_images.py` 核对；JPG/TIF 重编码按部署容差（平均绝对差不超过 2、显著变化像素比例不超过 0.005）比较，缺少比较证据时保持 `not_assessed`。适配器只在显式调用时执行，不改写历史制品。

`verify_patent_electronic_delivery` 与 `buildElectronicDeliveryReport` 绑定标准、转换工具与版本、正式 DOCX 与 v3 交付记录摘要、案卷包摘要、逐图映射、官方核对视图摘要、人工结论以及可选的真实回执。正式 DOCX、交付 PDF 摘要与官方核对视图均采用 64 MiB 有界读取，交付清单采用 16 MiB 读取，比对参考图采用既有的 30 MiB 图片上限；超大核对视图报告 `verification-view-too-large`，取消信号会中断这些读取。报告分别显示「正式成文完成」「电子文件核对通过」「待人工提交」：正式成文完成要求 v3 formal 交付记录与 DOCX 摘要一致、验收通过且能读出 DOCX 主图参考；电子文件核对通过要求适配器通过、核对视图存在、人工结论已接受并绑定当前案卷包摘要、期望案卷包摘要一致；除非给出带回执编号与收到时间的 `official-system` 回执，否则人工提交阶段一直保持待人工提交。由于编辑器案卷包不含请求书，已接受并绑定当前案卷包摘要的人工结论可携带 `abstractFigureNumber`；与草案一致时只补足缺少请求书造成的摘要附图指定证据缺口，不会消除确定性不一致。重新转换会改变案卷包摘要并使旧人工结论失效；工具不执行提交，也不合成回执。

<a id="model-experience"></a>
## 模型体验

<a id="build_patent_filing-tool-model-experience"></a>
### build_patent_filing 工具

#### What the model sees

一个名为 `build_patent_filing` 的注册工具，旧成文调用必填 `draft` 对象（共享的 `SpecDraft`：`meta`、不带项号的 `claims`、`abstract`、`figureFiles`、`abstractFigure`（哪幅附图进「摘要附图」节，缺省 1）、可选 `patentType`，以及按五部分组织的 `paragraph`/`list`/`table` 块（附图说明部分每幅附图一条列表项，每项只写图名与描述文字，不含图号前缀与句末标点））与 `outputName`，可选 `deliveryProfile`（缺省 `review` 或 `formal`）、`caseId`、`outputDir`、`captionInImage`（逐图一个布尔值，只作来源声明）、附图证据门禁用的 `acceptance_ref`/`figure_number`、可选的 `filing_review_ref`（已校验的提交前审核 receipt）与 formal 签认用的 `signing_receipt_ref`。受管调用省略 `draft`，可用 `draft_resource_id` 与 `draft_revision_id` 锁定已提交版本，或两者都省略以使用唯一当前草案头；也可提供 `project_id` 在多项目案件中选定目标项目；受管调用支持 `review` 与 `formal`，`formal` 必须提供 `filing_review_ref` 与 `signing_receipt_ref`。旧调用以 `caseId` 与 `workbenchCaseRoot` 选定案卷目录；未传 `outputDir` 时，DOCX 写在该目录的 `04-撰写/`。结果渲染为 Markdown 散文：成品路径、交付档行、草案摘要、签认 receipt、待补录著录项、验收结论、给出验收引用时的附图证据结论、正式提交预检摘要、提交前审核摘要（引用、草案摘要前缀、readiness、计数、修订账本与逐门 verdict）、提示、交付记录路径与摘要、反解体例、各节段落与图片数、逐图度量、段落编号、附图张数与模板指纹；受管结果渲染候选 ID、校验记录、保存对象摘要与同一份成文报告，不含本地 DOCX 与交付记录路径。schema 本身见[工具目录](../../../docs/tool-catalog.zh.md#deepseek-aidsh-patent-filing)。

#### Token effect

工具启用期间每个请求都有固定的定义成本；每次结果约八行短文本、外加每幅已落版附图一行、每个未通过断言一行与每个预检阻断项一行，只在压缩之前重发。

#### KV Cache effect

追加式；新出现的结论文本跟在可复用的请求前缀之后，不会使既有 KV 缓存条目失效。

<a id="save_patent_filing_draft-tool-model-experience"></a>
### save_patent_filing_draft 工具

#### What the model sees

一个名为 `save_patent_filing_draft` 的注册工具，必填 `draft` 对象（同一份 `SpecDraft`），可选成对给出的 `draft_resource_id` 与 `draft_revision_id` 以基于精确已提交版本更新，以及可选 `caseId`。结果渲染为四行短文本：已提交或已重放的资源与版本标识、规范草案摘要与字节数、候选与提交标识，以及供 `build_patent_filing` 或再次更新使用的下一步提示。

#### Token effect

工具启用期间每个请求都有固定的定义成本；每次提交或重放的结果为四行短文本，只在压缩之前重发。

#### KV Cache effect

追加式；新出现的结果文本跟在可复用的请求前缀之后，不会使既有 KV 缓存条目失效。

<a id="verify_patent_filing-tool-model-experience"></a>
### verify_patent_filing 工具

#### What the model sees

一个名为 `verify_patent_filing` 的注册工具，必填一个 `docx` 路径，可选 `acceptance_ref` 与 `case_id`（两者须同时给出），以及可选 `figure_number`。结果渲染为 Markdown：通过/未通过的结论行、逐条未通过断言，然后是实测的分节数与页眉、段落/权项/编号/表格/附图计数、各节归属、截断的模板指纹，以及给出验收引用时的附图交付结论与逐条问题。

#### Token effect

工具启用期间每个请求都有固定的定义成本；通过时结果只有几行，未通过时每个失败断言一行。

#### KV Cache effect

追加式；新出现的结论文本跟在可复用的请求前缀之后，不会使既有 KV 缓存条目失效。

<a id="verify-patent-electronic-delivery-tool-model-experience"></a>
### verify_patent_electronic_delivery 工具

#### What the model sees

一个名为 `verify_patent_electronic_delivery` 的注册工具，必填 `draft`、`docx`、`package`、`conversion_tool` 与 `conversion_version`；可选转换平台/时间、官方核对视图（`verification_view`，以及可选工具版本与类型）、复核人/决定/案卷包摘要、人工核对的 `review_abstract_figure_number` 及说明/时间、提交回执（`submission_receipt_id`、`submission_receipt_received_at`、`submission_receipt_source`）与 `expected_package_digest`。结果渲染为三个阶段的结论行、标准与转换工具标识、案卷包摘要、可选核对视图行、逐图映射一行，以及每条带文件/节点/行号的问题。

#### Token effect

工具启用期间每个请求都有固定的定义成本；每次结果约六行、外加每幅图映射一行与每个问题一行。

#### KV Cache effect

追加式；新出现的结论文本跟在可复用的请求前缀之后，不会使既有 KV 缓存条目失效。

<a id="known-limitations-and-deferred-work"></a>
## 已知限制与暂缓事项

- **附图以位图进入成品** — `.svg` 源件在入文前被栅格化，因此 DOCX 里是图片而非矢量图。改图后重跑成文即可；记录的模板指纹不覆盖附图源件。
- **复核稿 HTML 不是输入** — 上游 `claims-spec` 复核稿以结构化内容模型交付，交付方要交出内容而不是一个文件路径。刻意没做渲染 HTML 的导入器：迁移记录里的四个缺陷全部来自从该 HTML 里读元素结构。
- **不断言页数** — 验收比对的是体例参数、分节边界与内容；真实 Word 的分页受字体度量影响。LibreOffice 对同一份文件给出的页数明显不同，不能作仲裁。
- **开发机未在真实 Word 中打开过 DOCX** — 移植记录同样如此，当时的页数仲裁基准是 genoffice。
- **模板里没有表格，故表格字号无来源** — 随包模板不含表格，`table_size_pt` 是模板唯一无法反解的体例项；它在 spec 中声明，并由 `max_sizes_pt` 断言。
- **部署自带模板时必须连同 spec 一起复核** — 随包 spec 断言五个法定节与各节页眉；分节计划不同的模板会让成文失败，而不是自行适配。
- **尚未取得官方转换样例** — 本机为 macOS，没有 Windows/Word 环境运行官方转换工具或预览插件；官方标准、五书模板、手册与编辑器输出规则已记录，三套测试样包是标准一致的内部测试，官方导出证据与核对视图保持阻塞，C4 原生 XML 输出没有开关，也没有真实提交回执。

### 开发备注

无。
