/**
 * Model-facing patent tool configuration: LLM routes, workflow budgets, knowledge
 * locations, and the figure-rendering deployment knobs.
 * @module @deepseek-ai/dsh-patent-tools/config
 */

import z from '@deepseek-ai/schemastery'
import { SHIPPED_GUIDELINE_REVISION } from '@deepseek-ai/dsh-patent-workflow'
import { STRUCTURE_VIEWS, type StructureViewName } from './figure/freecad-structure-script.ts'
import type { StructureHiddenLineStyle } from './figure/structure-svg-postprocess.ts'
import { DEFAULT_GRAPHVIZ_RENDER_TIMEOUT_MS } from './figure/graphviz-renderer.ts'
import type { LeaderGeometry } from './figure/leader-line.ts'
import { DEFAULT_INKSCAPE_RENDER_TIMEOUT_MS } from './figure/inkscape-renderer.ts'
import { DEFAULT_FREECAD_RENDER_TIMEOUT_MS } from './figure/freecad-renderer.ts'
import { DEFAULT_OPEN_CAD_STUDIO_TIMEOUT_MS } from './figure/cad-base-drawing-adapter-runtime.ts'
import type { FigureRendererMode } from './figure/render-selector.ts'
import type { FigureTargetOffice } from './figure/office-profile.ts'
import type { CadSourceGateMode } from './figure/pdir/cad-source-gate.ts'
import type { CadAdmissionConfig } from './figure/cad-admission.ts'
import { DEFAULT_CAD_ADMISSION_CONFIG } from './figure/cad-admission.ts'

/** Model-facing patent plugin configuration: LLM routes, workflow budgets, knowledge locations, and figure knobs. */
export interface Config {
  /**
   * LLM provider route for the LLM-consuming tools (claim_chart_build / workflow run / figure analysis).
   * When this and `model` are unset, each call uses the calling Agent's current model, falling back to
   * the host `agentDefaultModel` selection when the Agent names none. The fallback route is resolved per
   * call, so a later model switch applies without a reload. `analyze_patent_figure` stays on its gated
   * figure route instead, so its image-modality gate and the wire route cannot diverge.
   * Setting only this or only `model` fails plugin load instead of falling back silently.
   */
  provider?: string
  /**
   * LLM model id for the LLM-consuming tools; resolved with `provider` as described above.
   * Setting only one of the two fails plugin load.
   */
  model?: string
  /** Dedicated figure/image model route whose input modalities gate analyze_patent_figure. */
  imageModel?: ImageModelConfig
  /** 知识笔记落盘目录。绝对路径原样使用；相对路径以及缺省的 `99-知识库` 相对于 `sandboxPolicy.workspaceRoot`。没有工作区根时插件加载失败。 */
  noteDir?: string
  /** Max output tokens for the LLM-consuming tools. */
  maxTokens?: number
  /**
   * Maximum search rounds inside the `search` atom (including the first). `1`
   * keeps the single-call behavior. The atom stops early as soon as the
   * coverage threshold is met, so this is a hard cap rather than a fixed count.
   */
  maxSearchRounds?: number
  /**
   * Search-coverage threshold: how many of the four dimensions
   * (keyword-family / source-diversity / time-spread / assignee) must be
   * satisfied. `0` disables coverage assessment and multi-round search.
   */
  coverageThreshold?: number
  /**
   * Hit cap for each search round. Unset keeps the run's `max_results`
   * (the tool's `maxResults`, default 5) as the per-round cap.
   */
  maxResultsPerRound?: number
  /**
   * 《专利审查指南》version the built-in manifests must target. Defaults to the
   * revision shipped with this repository; a deployment running a different
   * patent-law asset sets this to that asset's `revision`, and a manifest still
   * written against another revision fails plugin load.
   */
  guidelineRevision?: string
  /**
   * Maximum stages a single built-in workflow manifest may declare. Plugin load
   * fails when a manifest exceeds it, so stage-list growth cannot silently
   * increase run cost. Defaults to `DEFAULT_WORKFLOW_STAGE_BUDGET`.
   */
  workflowStageBudget?: number
  /**
   * Maximum model-calling stages a single built-in workflow manifest may
   * declare. Stages without an atom (run by the LLM-backed stage executor) and
   * atoms whose contract declares `usesModel` count. Defaults to
   * `DEFAULT_WORKFLOW_LLM_STAGE_BUDGET`.
   */
  workflowLlmStageBudget?: number
  /** 是否注册按需的 `pfie_relation_review` 工具；缺省 false，随包 `patent` 预设在受控试点中开启。 */
  pfieRelationReviewEnabled?: boolean
  /** 是否注册按需的 `pfie_core_summary` 工具；缺省 false，派生摘要不进入默认流程，随包 `patent` 预设在受控试点中开启。 */
  pfieCoreSummaryEnabled?: boolean
  /** 是否注册按需的 `pfie_explore` 工具；缺省 false，随包 `patent` 预设在受控试点中开启；候选始终待人工确认。 */
  pfieExplorationEnabled?: boolean
  /** 是否注册 `record_insight_confirmation` 工具（签发发明认知确认凭证）；缺省 false，随包 `patent` 预设在受控试点中开启。 */
  pfieInsightConfirmationEnabled?: boolean
  /**
   * 附图标记双向一致性检查开关；缺省 `true`。`false` 时 `figure-consistency`
   * 阶段仍运行，但只写不适用报告，`legal_gaps` 记 `not-applicable` 而不是通过。
   */
  figureConsistencyEnabled?: boolean
  /** 附图索引文件。绝对路径原样使用；相对路径以及缺省的 `.sati/figures-index.json` 相对于 `sandboxPolicy.workspaceRoot`。没有工作区根时插件加载失败。 */
  figureIndexFile?: string
  /** 附图标记表文件（作用域级权威标号源）。绝对路径原样使用；相对路径以及缺省的 `.sati/figure-numerals.json` 相对于 `sandboxPolicy.workspaceRoot`。 */
  figureNumeralsFile?: string
  /**
   * 所级体例目录：`<office>.yml` 是所级基准，其余 YAML 是可被 `extends` 引用的体例。
   * 绝对路径原样使用；相对路径以及缺省的 `data/figure-styles` 相对于
   * `sandboxPolicy.workspaceRoot`。缺省目录不存在时只用内置基线；显式配置的目录不可读时体例解析失败。
   */
  figureStyleDir?: string
  /** 化学结构索引文件。绝对路径原样使用；相对路径以及缺省的 `.sati/chemistry-index.json` 相对于 `sandboxPolicy.workspaceRoot`。没有工作区根时插件加载失败。 */
  chemistryIndexFile?: string
  /** Graphviz dot 可执行路径覆盖；默认自动探测（候选路径 + PATH）。 */
  graphvizExecutable?: string
  /** dot CLI 单次渲染超时（毫秒）；默认 60000（慢机/大图可上调）。 */
  graphvizRenderTimeoutMs?: number
  /** 附图渲染引擎：wasm=内置 @viz-js/viz（默认，SVG 零系统依赖）；cli=系统 dot 子进程。png/pdf 在 wasm 模式下自动回退 CLI。 */
  figureRenderer?: FigureRendererMode
  /** 附图分析模式：single=单步（默认，一次模型调用）；two-step=结构抽取+说明生成两次模型调用（成本翻倍，准确率可能更高）。 */
  figureAnalysisMode?: 'single' | 'two-step'
  /**
   * 附图落版的部署默认法域；`none` 表示不落版。缺省 `cnipa`。
   * 单次调用可用 `target_office: 'none'` 退出默认落版。
   */
  figureTargetOffice?: FigureTargetOffice
  /** 附图页面尺寸（提交规格）；缺省不输出页面属性。 */
  figurePageSize?: 'a4' | 'letter'
  /** 附图页面方向；缺省 portrait。 */
  figureOrientation?: 'portrait' | 'landscape'
  /** 附图渲染 DPI（png 栅格生效）；缺省不输出 dpi 属性。 */
  figureDpi?: number
  /** 附图页边距（厘米，四边同值）；与 figurePageSize 同给时收缩绘图区 size。 */
  figureMargin?: number
  /**
   * 附图输出目录的显式覆盖。绝对路径原样使用；相对路径相对于 `sandboxPolicy.workspaceRoot`。
   * 缺省时不回落 `patent/figures`：附图写入已解析案卷目录的 `04-撰写/`，无法解析且没有覆盖时当次生成失败。
   */
  figureOutputDir?: string
  /**
   * 附图导出时把图面文字转成轮廓路径；缺省开启（`true`）。开启后 SVG 不再依赖
   * 阅读器字体（需要 Inkscape，两个附图生成工具、仅 SVG 生效）。本机探测不到
   * Inkscape 时缺省值跳过该步骤、照常出图；显式设为 `true` 时缺 Inkscape 仍
   * fail loud，显式设为 `false` 则保留 `<text>`。
   */
  figureTextToPath?: boolean
  /**
   * 剖视图是否必须给出剖切位置符号（`sections.cutting_marks`）；默认 false。
   * 为 true 时模型未给该参数也按「必须给」处理，缺省即报错（GB/T 4458.6 只在剖切平面
   * 与对称面重合且视图在标准位置时允许省略；本所要求一律标注时设 true）。
   */
  figureRequireCuttingMarks?: boolean
  /**
   * 渲染复核门禁：为 true 时，两个附图生成工具在复核发现除 `not-measured` 外的问题时
   * 判本次生成失败（文件保留供修正，不导出交付件）；默认 false，只把发现折成警告。
   * 非 SVG 直绘通路没有可量测的图面，门禁不生效并给出警告。
   */
  figureFailOnRenderFindings?: boolean
  /**
   * 图面文字字号的部署默认（毫米）：直绘图型的图面字号、DOT 图型的 fontsize 与落版核算
   * 的字高都由它定（小四 = 4.23 毫米、四号 = 4.94 毫米）；模型显式给的字号优先。
   * 必须为正数：0 会让图面文字失去字高，故在加载时由 schema 拒绝。
   */
  figureFontMm?: number
  /**
   * 图面字高内控下限（毫米）；缺省不判。法条只要求「缩小到三分之二时仍能清晰地分辨」
   * （审查指南第一部分第一章 4.3），毫米数由本所按缩印可读性定；给出后
   * verify_patent_figure 在模型未传 min_font_mm 时按它判定。必须为正数：非正值会让
   * 每次判定都失败，故在加载时由 schema 拒绝。
   */
  figureMinFontMm?: number
  /**
   * 落版后图面字高的内控下限（毫米）；缺省不判。
   *
   * 与 `figureMinFontMm` 的区别：后者在渲染复核里按 SVG 字高判定，前者在落版后按
   * 「源图最小实测字号 × 落版缩放」核算，并随合规警告返回。中国档案没有法定毫米数
   * （指南只要求缩小到三分之二仍可辨），需要本所口径时用它补判；PCT/美国的 3.2 毫米
   * 法定值与它同时存在时取较大值。必须为正数，非正值在加载时由 schema 拒绝。
   */
  figureMinCharHeightMm?: number
  /**
   * 拼版证据门禁：`require` 只拼有验收且复核通过的图，`warn` 允许降级产出并标记
   * `degraded`。默认 `require`；工具参数不提供绕过开关。
   */
  figureAssembleGate?: 'require' | 'warn'
  /**
   * 缩印线宽内控下限（毫米）；缺省不判。
   *
   * 附图生成在落版前量测源 SVG 的最细实线描边（剖面线与虚线中心线按分组/线型
   * 排除），按「最细线宽 × 落版缩放 × 2/3」比较。`2/3` 来自审查指南第一部分
   * 第一章 4.3 与 PCT 实施细则 11.13(c) 的缩小复制要求；具体毫米数由本所按缩印
   * 标准定。必须为正数，非正值在加载时由 schema 拒绝。
   */
  figureMinStrokeWidthMm?: number
  /**
   * 版面利用率内控下限（0–1）；缺省 `0` 不判。
   *
   * 渲染复核按「内容包围盒面积 ÷ 该图自己的画布面积」计算，低于下限只报一条
   * 提示级发现（`sheet-underfill`），不阻断交付。分母永远是这张图自己的画布：
   * 生成图已落版到纸面、标准图从附图页裁过，跨图比这个比值没有意义。未落版的
   * 紧致片段画布本就贴着内容，比值接近 1、这条判据没有信息量，故默认关闭；
   * 落版到 A4 的部署可设为 `0.3` 起观察。越界取值（负数或大于 1）在加载时由
   * schema 拒绝。
   */
  figureMinSheetFillRatio?: number
  /**
   * 实际字体文件路径；正式 PDIR v2 artifact 的可复现性依赖逐文件摘要。
   *
   * 只记录部署实际使用的字体文件，不接受 family 名称代替文件。任一文件不可读时
   * 插件加载失败；缺省时 artifact 的可复现性检查保持 `not_assessed`，正式门禁拒绝。
   */
  figureFontFiles?: string[]
  /** Inkscape 可执行路径覆盖；默认自动探测（候选路径 + PATH）。仅 figureTextToPath 使用（两个附图生成工具共用同一端口）。 */
  inkscapeExecutable?: string
  /** Inkscape 单次文字转路径超时（毫秒）；默认 30000。仅 figureTextToPath 使用。 */
  inkscapeRenderTimeoutMs?: number
  /**
   * 在 manifest 审批门处询问本部署的 approval 服务；默认 false 保持「暂停后由
   * approveStageIds 续跑」的契约。开启后，前台运行在门前取一次用户决策，放行即
   * 继续，拒绝/取消/无应答则带原因暂停；后台运行仍暂停（审批服务只回答开着的回合）。
   * 开启时任何运行方式都拒绝 `approveStageIds`，后台运行不能靠自报列表绕过审批门。
   */
  approveStageGates?: boolean
  /**
   * 附图审批 receipt 的签发方标识。`record_figure_review` 用它写入 `issuer`，
   * 审批校验只接受部署配置的可信签发方；未配置时该工具报 `setup_required`，
   * 模型输入不能覆盖。它是部署身份，不是密钥：没有 `figureApprovalKey` 时签发工具
   * 拒绝出件，校验方也不把该签发方列入可信名单——未签名的 receipt 拦不住伪造。
   */
  figureApprovalIssuer?: string
  /**
   * 附图审批 receipt 的部署签名密钥。给出时 `record_figure_review` 用 HMAC-SHA256
   * 签名 receipt，校验方拒绝缺失或签名不符的信封。密钥必须放在模型不可读的部署
   * 配置里（环境变量或工作区外的配置），不能写进案卷或工作区文件。
   */
  figureApprovalKey?: string
  /** CAD 准入豁免 receipt 的独立签发方；未配置时拒绝该 scope。 */
  figureWaiverApprovalIssuer?: string
  /** CAD 准入豁免 receipt 的独立签名密钥；未配置时拒绝该 scope。 */
  figureWaiverApprovalKey?: string
  /**
   * 发明认知确认凭证的签发方标识。`record_insight_confirmation` 用它写入 `issuer`，
   * `flexible_plan` 校验收件引用时只接受该可信签发方；未配置时签发工具报
   * `setup_required`，引用校验拒绝全部确认凭证。
   */
  pfieInsightConfirmationIssuer?: string
  /**
   * 发明认知确认凭证的部署签名密钥。给出时签发工具用 HMAC-SHA256 签名 receipt，
   * 校验方拒绝缺失或签名不符的信封。密钥必须放在模型不可读的部署配置里。
   */
  pfieInsightConfirmationKey?: string
  /**
   * 在插件的服务领域内发布 `patentFigureCapabilities`，供同一领域内的
   * `patent-filing` 在成文前重算附图证据。未发布时成文按 `figureEvidenceGate`
   * 报 `setup_required` 或提示。默认不发布，与只注册工具的部署保持兼容。
   */
  provideFigureCapabilities?: boolean
  /**
   * 注册 `import_cad_source` 并在当前插件服务领域发布 `patentCadSources` 门面。
   * 默认 false；启用后同域桥接插件可注册 CAD provider，工具只写入当前授权工作区。
   */
  cadSourcesEnabled?: boolean
  /**
   * 正式机械附图构建的 CAD 来源门禁：`off` 缺省、`warning` 对有效 export-only
   * 产生警告、`error` 拒绝 export-only。清单/文件摘要等完整性错误任何档位都失败；
   * `generate_structure_figure` 预览不应用本门禁。
   */
  cadSourceGate?: CadSourceGateMode
  /**
   * CAD 几何准入规则；每个阈值都可从部署配置覆盖。`gate` 缺省 `off`，避免升级后
   * 自动阻断旧流程；正式机械图可设 `error`，让缺证据与已测失败都阻止构建。
   */
  cadAdmission?: CadAdmissionConfig
  /** 个人工作台 API 基址覆盖；缺省在 web 组合内自动取本进程 webServer 端口。 */
  workbenchBaseUrl?: string
  /**
   * 可配置工作根目录（相对或绝对路径；其下每案一个 <案号>/，内含 _matter-log.md），
   * 同时作为证据源相对路径的解析基准，以及 HTML/PDF/DOCX 之外附图的默认写入根。
   * `workbench_link_patent_case` 在未配置时仍回退 `<cwd>/patent-workspace`，该回退
   * 不是案卷真源，附图与出件也不使用它。附图工具在未配置时回退部署工作区根
   * （`sandboxPolicy.workspaceRoot`），附图因此默认落到 `<工作区根>/<案号>/04-撰写/`；
   * 工作流工具不套用该回退。
   */
  workbenchCaseRoot?: string
  /**
   * 是否允许案号携带路径形式（绝对路径或含分隔符的相对路径）；默认 false，
   * 只接受单段目录名。需要旧路径形式的部署显式开启。
   */
  allowCasePath?: boolean
  /** DOT 字体名覆盖；默认 Helvetica，含 CJK 文本时按平台候选（PingFang SC / Microsoft YaHei / Noto Sans CJK SC）。 */
  dotFont?: string
  /** FreeCAD freecadcmd 可执行路径覆盖；默认自动探测（候选路径 + PATH）。generate_structure_figure 与剖视图的 sections.source 共用。 */
  freecadExecutable?: string
  /** freecadcmd 单次渲染超时（毫秒）；默认 120000（FreeCAD 冷启动比 dot 慢）。generate_structure_figure 与剖视图的 sections.source 共用。 */
  freecadRenderTimeoutMs?: number
  /** 是否启用 `render_cad_base_drawing` 底图出图；默认 false（与 CAD 隔离约定一致，启用后仍缺 OpenCADStudio 或 subprocess 时 fail-loud）。 */
  cadBaseDrawingEnabled?: boolean
  /** OpenCADStudio 可执行路径覆盖；默认按 覆盖值 → DSH_OPEN_CAD_STUDIO → 平台候选 → PATH 探测。仅 `render_cad_base_drawing` 使用。 */
  openCadStudioExecutable?: string
  /** OpenCADStudio 单次底图出图超时（毫秒）；默认 120000。仅 `render_cad_base_drawing` 使用。 */
  openCadStudioRenderTimeoutMs?: number
  /** 底图出图默认纸张目录名（非空）；缺省 `ISO_A4_(210.00_x_297.00_MM)`（A4 横向）。仅 `render_cad_base_drawing` 使用。 */
  cadBaseDrawingPaper?: string
  /** 底图出图默认打印样式表名（非空）；缺省 `monochrome.ctb`（黑线白底）。仅 `render_cad_base_drawing` 使用。 */
  cadBaseDrawingPlotStyle?: string
  /** 底图出图绘图范围每边外扩比例（大于 0 且不大于 1），作为页边距来源；缺省 0.05。仅 `render_cad_base_drawing` 使用。 */
  cadBaseDrawingWindowPaddingRatio?: number
  /** 结构线稿门禁（generate_structure_figure）；默认 false（CAD 隔离、默认关闭，未开启即 fail-loud）。 */
  structureFigureEnabled?: boolean
  /**
   * 结构线稿（mechanical.structure）正式 PDIR 构建开关；默认 false，需同时挂载
   * subprocess 并安装 FreeCAD 1.1+。与 generate_structure_figure 的开关独立。
   */
  mechanicalStructureEnabled?: boolean
  /**
   * 装配图（mechanical.assembly）正式 PDIR 构建开关；默认 false，需同时挂载
   * subprocess 并安装 FreeCAD 1.1+。与结构线稿开关独立。
   */
  mechanicalAssemblyEnabled?: boolean
  /** 结构线稿 TechDraw 投影比例默认；缺省 1。 */
  structureFigureScale?: number
  /** 结构线稿缺省视图集；缺省 iso/front/top/right。元素受限为受支持视图名（非法值在加载时被 schema 拒绝）。 */
  structureFigureViews?: StructureViewName[]
  /**
   * 结构线稿隐藏线线型的部署默认（generate_structure_figure）：`dashed` 把隐藏线画成
   * 虚线，`solid` 保持 FreeCAD 原始细实线。单次调用的 `hidden_line_style` 优先。
   */
  figureHiddenLineStyle?: StructureHiddenLineStyle
  /**
   * 结构线稿自动中心线默认（generate_structure_figure 与 PDIR 结构/装配正式构建）：
   * 默认 `true`，为视图中实际可见的圆柱特征自动画细点划线；单次调用的
   * `auto_centerlines` 优先，设为 `false` 全局关闭。
   */
  structureFigureAutoCenterlines?: boolean
  /**
   * 引线标号与已放标号、图元之间的净距（毫米）；默认 0.5，与渲染复核对引线
   * 标号图型使用的下限一致。设 0 关闭净距外扩（只判零重叠）。
   */
  figureLeaderClearanceMm?: number
  /**
   * 引线非部件端到标号文字框边的源图净距（毫米）；缺省不设置时不判定。显式设置后
   * 放置期按它定位标号，渲染复核按它 ± 容差判定。与 `figureLeaderClearanceMm`
   * （引线避让图元的净距）是两个独立判据。
   */
  figureLeaderLabelGapMm?: number
  /** 源图标号净距容差（毫米）；缺省 0.2，仅在设置 `figureLeaderLabelGapMm` 后参与判定。 */
  figureLeaderLabelGapToleranceMm?: number
  /** 引线放置冲突时每次向外推的步长（毫米）；默认 2。必须为非负数。 */
  figureLeaderPushStepMm?: number
  /** 引线向外推的距离上限（毫米）；默认 30，超出即换方向、换斜向或退化为内嵌标号。 */
  figureLeaderPushLimitMm?: number
  /**
   * 引线候选尝试顺序：`diagonal-first`（默认）按外推步长先试 45° 斜向、再试正交，
   * 符合 GB/T 4457.2-2003 指向段斜向的实务；`orthogonal-first` 保留历史顺序，
   * 正交四向全部失败后才扫斜向。斜向全被占用时仍回退正交并给出汇总提示。
   */
  figureLeaderGeometry?: LeaderGeometry
}
/** Default cap on stages per built-in workflow manifest. */
export const DEFAULT_WORKFLOW_STAGE_BUDGET = 29

/** Default cap on model-calling stages per built-in workflow manifest. */
export const DEFAULT_WORKFLOW_LLM_STAGE_BUDGET = 14
/** Figure/image model route used by the figure-analysis tool. */
export interface ImageModelConfig {
  /** LLM provider route for figure/image analysis. */
  provider?: string
  /** LLM model id for figure/image analysis. */
  model?: string
}
/** Schemastery configuration: optional LLM route/model for the LLM-consuming tools. */
export const Config: z<Config> = z.object({
  provider: z.string(),
  model: z.string(),
  imageModel: z.object({ provider: z.string(), model: z.string() }),
  maxTokens: z.number(),
  maxSearchRounds: z.number().step(1).min(1).max(10).default(1),
  coverageThreshold: z.number().step(1).min(0).max(4).default(0),
  maxResultsPerRound: z.number().step(1).min(1).max(50),
  guidelineRevision: z.string().default(SHIPPED_GUIDELINE_REVISION),
  workflowStageBudget: z.number().step(1).min(1).default(DEFAULT_WORKFLOW_STAGE_BUDGET),
  workflowLlmStageBudget: z.number().step(1).min(1).default(DEFAULT_WORKFLOW_LLM_STAGE_BUDGET),
  pfieRelationReviewEnabled: z.boolean().default(false),
  pfieCoreSummaryEnabled: z.boolean().default(false),
  pfieExplorationEnabled: z.boolean().default(false),
  pfieInsightConfirmationEnabled: z.boolean().default(false),
  figureConsistencyEnabled: z.boolean().default(true),
  noteDir: z.string(),
  figureIndexFile: z.string(),
  figureNumeralsFile: z.string(),
  figureStyleDir: z.string(),
  chemistryIndexFile: z.string(),
  graphvizExecutable: z.string(),
  graphvizRenderTimeoutMs: z.number().step(1).min(1).default(DEFAULT_GRAPHVIZ_RENDER_TIMEOUT_MS),
  figureRenderer: z.union(['wasm', 'cli']),
  figureAnalysisMode: z.union(['single', 'two-step']),
  figureTargetOffice: z.union(['cnipa', 'pct', 'uspto', 'none']).default('cnipa'),
  figurePageSize: z.union(['a4', 'letter']),
  figureOrientation: z.union(['portrait', 'landscape']),
  figureDpi: z.number(),
  figureMargin: z.number(),
  figureOutputDir: z.string(),
  figureTextToPath: z.boolean(),
  figureRequireCuttingMarks: z.boolean(),
  figureFailOnRenderFindings: z.boolean(),
  figureFontMm: z.number().min(Number.MIN_VALUE),
  figureMinFontMm: z.number().min(Number.MIN_VALUE),
  figureMinCharHeightMm: z.number().min(Number.MIN_VALUE),
  figureAssembleGate: z.union(['require', 'warn']).default('require'),
  figureMinStrokeWidthMm: z.number().min(Number.MIN_VALUE),
  figureMinSheetFillRatio: z.number().min(0).max(1),
  figureFontFiles: z.array(z.string()),
  inkscapeExecutable: z.string(),
  inkscapeRenderTimeoutMs: z.number().step(1).min(1).default(DEFAULT_INKSCAPE_RENDER_TIMEOUT_MS),
  approveStageGates: z.boolean(),
  figureApprovalIssuer: z.string(),
  figureApprovalKey: z.string(),
  figureWaiverApprovalIssuer: z.string(),
  figureWaiverApprovalKey: z.string(),
  pfieInsightConfirmationIssuer: z.string(),
  pfieInsightConfirmationKey: z.string(),
  provideFigureCapabilities: z.boolean().default(false),
  cadSourcesEnabled: z.boolean().default(false),
  cadSourceGate: z.union(['off', 'warning', 'error']).default('off'),
  cadAdmission: z.object({
    rulesVersion: z.const(1).default(1),
    gate: z.union(['off', 'warning', 'error']).default('off'),
    requireValidShape: z.boolean().default(true),
    requireClosedShell: z.boolean().default(true),
    requireManifold: z.boolean().default(true),
    requireInterferenceCheck: z.boolean().default(true),
    maxInterferenceMm3: z.number().min(0).default(0),
    requireWallThicknessCheck: z.boolean().default(true),
    minWallThicknessMm: z.number().min(0).default(1),
  }).default({ ...DEFAULT_CAD_ADMISSION_CONFIG }),
  workbenchBaseUrl: z.string(),
  workbenchCaseRoot: z.string(),
  allowCasePath: z.boolean().default(false),
  dotFont: z.string(),
  freecadExecutable: z.string(),
  freecadRenderTimeoutMs: z.number().step(1).min(1).default(DEFAULT_FREECAD_RENDER_TIMEOUT_MS),
  cadBaseDrawingEnabled: z.boolean(),
  openCadStudioExecutable: z.string(),
  openCadStudioRenderTimeoutMs: z.number().step(1).min(1).default(DEFAULT_OPEN_CAD_STUDIO_TIMEOUT_MS),
  cadBaseDrawingPaper: z.string().min(1),
  cadBaseDrawingPlotStyle: z.string().min(1),
  cadBaseDrawingWindowPaddingRatio: z.number().min(Number.MIN_VALUE).max(1),
  structureFigureEnabled: z.boolean(),
  mechanicalStructureEnabled: z.boolean(),
  mechanicalAssemblyEnabled: z.boolean(),
  structureFigureScale: z.number(),
  structureFigureViews: z.array(z.union(STRUCTURE_VIEWS)),
  figureHiddenLineStyle: z.union(['solid', 'dashed']),
  structureFigureAutoCenterlines: z.boolean().default(true),
  figureLeaderClearanceMm: z.number().min(0),
  figureLeaderLabelGapMm: z.number().min(0),
  figureLeaderLabelGapToleranceMm: z.number().min(0),
  figureLeaderPushStepMm: z.number().min(0),
  figureLeaderPushLimitMm: z.number().min(0),
  figureLeaderGeometry: z.union(['diagonal-first', 'orthogonal-first']).default('diagonal-first'),
})
