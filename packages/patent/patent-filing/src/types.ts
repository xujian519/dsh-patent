/**
 * 本包的接缝词汇：内容模型、报告类型、错误类与随包资产名。
 * @module @deepseek-ai/dsh-patent-filing/types
 */

import { HarnessError } from '@deepseek-ai/dsh-error'
import type {
  FigureCheckStatus,
  FigureContentIdentity,
  FigureEvidenceGrade,
  FilingPreflightNotAssessed,
  FilingPreflightViolation,
  FilingReviewReport,
  PatentType,
} from '@deepseek-ai/dsh-patent-core'
import type { SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'

/**
 * 本包用到的 subprocess 能力：起一个受管子进程并取回它的退出事实。
 *
 * 只收窄到这一个操作，而不是整份 subprocess 服务——本包不解析可执行文件、不开终端、
 * 不管进程生命周期，测试因此不需要重建整个服务。
 */
export type SubprocessSpawner = Pick<SubprocessRuntime, 'spawn'>

/** 说明书主体节点类别：`h3`/`h4` 是法定部分标题，`p` 是正文段，`table` 是表格。 */
export type SpecificationKind = 'h3' | 'h4' | 'p' | 'table'

/**
 * 附图图号核验档位：`off` 不检查，`warning` 把缺证据的图记入结果提示，
 * `error` 拒绝成文。
 */
export type FigureCaptionGate = 'off' | 'warning' | 'error'

/**
 * 附图证据门禁档位：`off` 不读取验收记录；`warning` 把复核结论记入结果提示；
 * `error` 在缺少能力提供方、证据不一致或审批不成立时拒绝成文。
 */
export type FigureEvidenceGate = 'off' | 'warning' | 'error'

/** 成文预检档位：review 记提示继续成文，strict 拒绝成文。 */
export type FilingPreflightGate = 'warning' | 'error'

/** 成文交付档：review 输出待确认稿，formal 只由 build_patent_filing 产生正式提交件。 */
export type DeliveryProfile = 'review' | 'formal'

/** 成品验收读回的内容卫生扫描结果。 */
export interface ContentHygieneReport {
  /** 验收所用的交付档。 */
  deliveryProfile: DeliveryProfile
  /** 共享策略正文摘要。 */
  policyDigest: string
  /** 命中的内部痕迹。 */
  internalTraces: string[]
  /** 命中的正文占位。 */
  bodyPlaceholders: string[]
  /** 命中的著录项允许占位。 */
  bibliographicPlaceholders: string[]
  /** 命中的效果来源提示（不阻断）。 */
  effectSourceHints: string[]
}

/** 著录项中仍为允许占位的字段。 */
export interface PendingBibliographicField {
  /** 草案著录项字段名。 */
  field: string
  /** 实际占位值。 */
  value: string
}

/** 成文预检的结构化摘要：正式阻断结论、草案摘要与阻断项。 */
export interface FilingPreflightSummary {
  /** 逐规则正式阻断预检是否通过。 */
  formalBlockingPassed: boolean
  /** 规范草案文本投影的摘要。 */
  draftDigest: string
  /** 阻断正式提交的规则违规。 */
  blockingViolations: FilingPreflightViolation[]
  /** 阻断正式提交的未评估项（如缺失图面分析或标号表）。 */
  blockingNotAssessed: FilingPreflightNotAssessed[]
}

/** 成文前按验收引用重算附图证据的摘要。 */
export interface FigureEvidenceSummary {
  /** 调用方给出的 `figure_acceptance@<64 位摘要>`。 */
  acceptanceRef: string
  /** 被选定的图号。 */
  figureNumber: number
  /** 记录指向的 `drawing_artifact@<64 位摘要>`。 */
  artifactRef: string
  /** 验收记录给出的图证据等级；v1 记录只有通过完整 PDIR 校验时才报告为 pdir。 */
  evidenceGrade?: FigureEvidenceGrade
  /** 重算结果与验收记录逐项一致时为 true。 */
  consistent: boolean
  /** 五项检查聚合后的四态。 */
  status: FigureCheckStatus
  /** 验收记录中的人工复核状态。 */
  manualReview: 'pending' | 'approved' | 'rejected'
  /** 人工复核通过时的 `figure_review@<64 位摘要>`。 */
  approvalReceiptRef?: string
  /** 重算发现的差异与未评估事项。 */
  issues: { code: string; check: string; figureNumber?: number; message: string }[]
}

/**
 * 说明书主体的一个节点，与模型传入的 JSON 同形。
 *
 * `h3`/`h4`/`p` 用 `text`，`table` 用 `rows`；两者都可选，是因为模型工具的 JSON 参数没有
 * 判别式联合。哪个字段必填由 `validateContent` 按 `kind` 建立，调用方依赖该校验。
 */
export interface SpecificationNode {
  /** 节点类别。 */
  kind: SpecificationKind
  /** `h3`/`h4`/`p` 的文本。 */
  text?: string
  /** `table` 的行列；首行为表头，各行等宽。 */
  rows?: string[][]
}

/**
 * 结构化内容模型：成文工具的唯一正式输入。
 *
 * 这是发布前必须通过的校验面——内容来自模型，属于模型/JSON 边界。
 */
export interface FilingContent {
  /** 说明书摘要正文段。 */
  abstract: string[]
  /** 权利要求项，按项序排列，每项含项号与正文。 */
  claims: string[]
  /** 说明书主体，按文档顺序。 */
  specification: SpecificationNode[]
  /**
   * 附图路径，按图序排列。
   * `.svg` 源件先栅格化为 PNG 再入文；`.png`/`.jpg`/`.jpeg` 直接入文。
   */
  figures: string[]
  /** 「摘要附图」节所用图号：`figures` 的 0 起下标；缺省 0，即第 1 张。 */
  abstractFigureIndex?: number
  /**
   * 专利类型；缺省时不判定实用新型的照片/位图禁令。
   * 实用新型的附图必须是线稿；发明与未声明类型遇到位图只给提示。
   */
  patentType?: PatentType
  /**
   * 逐图内容、来源与用途标识，与 `figures` 等长；缺省时位图容器按未确认处理。
   * `source=line-art` 确认线稿，`source=photo` 确认照片，照片例外由
   * `photoExceptionConfirmed` 标明。
   */
  figureContents?: readonly FigureContentIdentity[]
}

/** 一节实际承载的内容量，用于核对内容落进了正确的节。 */
export interface SectionTally {
  /** spec 里的节键。 */
  key: string
  /** 该节的正文段数（表格计一段）。 */
  paragraphs: number
  /** 该节的图片数。 */
  figures: number
}

/** 摘要附图纸面字号下限（毫米）：formal 档的部署内控下限，review 档只用于提示。 */
export const DEFAULT_FIGURE_ABSTRACT_MIN_FONT_SIZE_MM = 1.0

/** 附图源件摘要：源视口/位图尺寸与可量测的文字元数据。 */
export interface FigureSourceSummary {
  /** 源件类别。 */
  kind: 'svg' | 'raster'
  /** 源件路径。 */
  path: string
  /** 源视口宽或位图物理宽（毫米）。 */
  widthMm: number
  /** 源视口高或位图物理高（毫米）。 */
  heightMm: number
  /** 准备入文位图的像素宽。 */
  pixelWidth?: number
  /** 准备入文位图的像素高。 */
  pixelHeight?: number
  /** 准备入文位图的水平 DPI。 */
  dpiX?: number
  /** 准备入文位图的垂直 DPI。 */
  dpiY?: number
  /** 源 SVG 的 `<text>` 元素数。 */
  textCount?: number
  /**
   * 源 SVG 无 `<text>` 但检出转轮廓文字线索（`aria-label` 或图号 metadata）。
   * 缺省表示旧引擎未报告，无法区分无文字线稿与转轮廓文字。
   */
  outlinedText?: boolean
  /** 源旁存在生成侧 `figure-input.json`。 */
  hasGenerationMetadata: boolean
}

/** 位图实际内容身份：格式、像素尺寸与规范化像素摘要。 */
export interface FigureImageIdentity {
  /** 容器格式；非 PNG/JPEG 记为 other。 */
  readonly format: 'png' | 'jpeg' | 'other'
  /** 解码后的像素宽；无法解码时缺省。 */
  readonly widthPx?: number
  /** 解码后的像素高；无法解码时缺省。 */
  readonly heightPx?: number
  /** 规范化 RGBA8 像素摘要；仅能解码时给出。 */
  readonly pixelSha256?: string
  /** 未量测像素的原因；给出 pixelSha256 时缺省。 */
  readonly unmeasuredReason?: string
}

/** 交付记录中一幅附图的 DOCX 正文落版期望。 */
export interface FigureDeliveryPlacement {
  /** 正文图片顺序（0 起）。 */
  readonly order: number
  /** 图号（1 起）。 */
  readonly figureNumber: number
  /** 承载该图的节键，如 `abstract_figure` 或 `figures`。 */
  readonly section: string
  /** 落版角色。 */
  readonly role: FigurePlacementRole
  /** 期望实际嵌入宽（毫米）。 */
  readonly widthMm: number
  /** 期望实际嵌入高（毫米）。 */
  readonly heightMm: number
  /** 可用区宽（毫米）。 */
  readonly areaWidthMm: number
  /** 可用区高（毫米）。 */
  readonly areaHeightMm: number
  /** 布局摘要；旧报告缺省。 */
  readonly layoutDigest?: string
}

/** 引擎给 verify.py 的成品图落版与内容期望。 */
export interface DocumentFigureExpectations {
  /** 摘要附图图号（1 起）；无摘要节时缺省。 */
  readonly abstractFigureNumber?: number
  /** 按正文图片顺序排列的期望落版。 */
  readonly drawings: readonly DocumentFigureExpectation[]
  /** 期望随报告保留的未测项。 */
  readonly unmeasured?: readonly string[]
}

/** 一幅正文图片的期望落版与图片身份。 */
export interface DocumentFigureExpectation {
  /** 正文图片顺序（0 起）。 */
  readonly order: number
  /** 图号（1 起）。 */
  readonly figureNumber: number
  /** 承载该图的节键，如 `abstract_figure` 或 `figures`。 */
  readonly section: string
  /** 落版角色。 */
  readonly role: FigurePlacementRole
  /** 期望实际嵌入宽（毫米）；旧引擎缺落版度量时缺省。 */
  readonly widthMm?: number
  /** 期望实际嵌入高（毫米）；旧引擎缺落版度量时缺省。 */
  readonly heightMm?: number
  /** 可用区宽（毫米）；缺省时不检查溢出。 */
  readonly areaWidthMm?: number
  /** 可用区高（毫米）；缺省时不检查溢出。 */
  readonly areaHeightMm?: number
  /** 布局摘要；旧报告缺省。 */
  readonly layoutDigest?: string
  /** 期望嵌入图片的字节 SHA-256（准备入文位图）。 */
  readonly mediaSha256: string
  /** 期望图片的内容身份；无法测量时缺省。 */
  readonly image?: FigureImageIdentity
}

/** 纸面字号来源。 */
export type FigureFontSizeSource = 'figure-input-json' | 'svg-text' | 'not-measured'

/** 纸面字高来源；Q3a 不实现轮廓测量，无法量测时固定为 `not-measured`。 */
export type FigureCharHeightSource = 'not-measured' | 'text-outline' | 'path-outline'

/** 摘要附图 shadow 判定（引擎报告）；成文门禁按实际字号重新评估，不直接信任该状态。 */
export interface FigureMetricShadow {
  /** 被判定指标。 */
  metric: 'paper_font_size_mm'
  /** 部署阈值（毫米）。 */
  thresholdMm: number
  /** 相对阈值的阴影状态。 */
  status: 'below-minimum' | 'ok' | 'not-measured'
}

/** 一幅附图在成文路径中的落版角色。 */
export type FigurePlacementRole = 'main-page' | 'abstract-view'

/** 落版策略：DOCX 一图一页与摘要版心分开记录。 */
export type FigurePlacementPolicy = 'single-page' | 'packed-sheet' | 'document-one-per-page' | 'abstract-box'

/** 可见图号由谁承载。 */
export type FigureCaptionRole = 'none' | 'page' | 'in-image'

/** 一幅附图的可比对落版记录：角色、变换、图号、留白、实际嵌入尺寸与摘要。 */
export interface FigurePlacementLayout {
  /** 落版角色：DOCX 主图页或摘要视图。 */
  role: FigurePlacementRole
  /** 页面策略：DOCX 主图为 `document-one-per-page`，摘要为 `abstract-box`。 */
  pagePolicy: FigurePlacementPolicy
  /** 顺时针旋转角（度）。 */
  rotationDeg: number
  /** 图号角色。 */
  captionRole: FigureCaptionRole
  /** 纸张宽（毫米）；摘要视图为版心宽。 */
  pageWidthMm: number
  /** 纸张高（毫米）；摘要视图为版心高。 */
  pageHeightMm: number
  /** 模板实际版心或摘要版心宽（毫米）。 */
  areaWidthMm: number
  /** 模板实际版心或摘要版心高（毫米）。 */
  areaHeightMm: number
  /** 图形本体宽（毫米）。 */
  sourceWidthMm: number
  /** 图形本体高（毫米）。 */
  sourceHeightMm: number
  /** 实际嵌入宽（毫米）。 */
  placedWidthMm: number
  /** 实际嵌入高（毫米）。 */
  placedHeightMm: number
  /** 图形本体到纸面的缩放比。 */
  scale: number
  /** 相对可用区的横向偏移（毫米）。 */
  translateXMm: number
  /** 相对可用区的纵向偏移（毫米）。 */
  translateYMm: number
  /** 原图引用：`sha256:<64 hex>`；同一原图的主图与摘要引用相同。 */
  sourceRef: string
  /** 布局摘要：`sha256:<64 hex>`；主图与摘要分别不同。 */
  layoutDigest: string
}

/** 一幅附图的落版度量与来源。 */
export interface FigurePlacementMetric {
  /** 承载该图的节键。 */
  section: string
  /** 图在 `content.figures` 中的 0 起下标。 */
  figureIndex: number
  /** 图号（下标 + 1）。 */
  figureNumber: number
  /** 落版宽依据：节级 box 或模板图宽。 */
  widthBasis: 'section-box' | 'template-width'
  /** 节级 box 宽高（毫米）；仅节级 box 模式给出。 */
  boxMm?: number[]
  /** 实际入文宽（毫米）。 */
  placedWidthMm: number
  /** 实际入文高（毫米）。 */
  placedHeightMm: number
  /** 入文宽 ÷ 源宽。 */
  placedScale: number
  /** 缩放比的分母来源。 */
  scaleSource: 'svg-viewport' | 'raster-dpi'
  /** 源件摘要。 */
  source: FigureSourceSummary
  /** 纸面字号（毫米）；未量测时缺省。 */
  paperFontSizeMm?: number
  /** 纸面字号来源。 */
  fontSizeSource: FigureFontSizeSource
  /** 纸面字高（毫米）；只在实际测量文字/路径轮廓时给出。 */
  paperCharHeightMm?: number
  /** 纸面字高来源。 */
  charHeightSource: FigureCharHeightSource
  /** 摘要附图 shadow 判定；只对摘要附图节给出。 */
  shadow?: FigureMetricShadow
  /** 与主图/摘要逐项对照的落版记录；旧引擎报告缺该字段时缺省。 */
  layout?: FigurePlacementLayout
}

/** 模板反解出的体例。 */
export interface TemplateStyle {
  /** 模板分节数。 */
  sectionCount: number
  /** 中文字体名。 */
  eastAsia: string
  /** 西文字体名。 */
  ascii: string
  /** 复杂文种字体名。 */
  cs: string
  /** 正文字号（磅）。 */
  sizePt: number
  /** 行距倍数。 */
  lineSpacing: number
  /** 首行缩进（磅）。 */
  firstLineIndent: number
  /** 模板中观测到的全部字号，供不一致时列证。 */
  sizesPt: number[]
  /** 模板中观测到的全部行距，供不一致时列证。 */
  lineSpacings: number[]
}

/** 成文结果。 */
export interface FilingBuildResult {
  /** 写出的 .docx 绝对路径。 */
  docxPath: string
  /** 实际入文的位图路径，按图序。 */
  figures: string[]
  /** 各节承载的内容量。 */
  sections: SectionTally[]
  /** 写入的 `[NNNN]` 段落编号总数。 */
  numberingTotal: number
  /** 从源件读到并核对过的上游编号数（源件不带编号时为 0）。 */
  upstreamNumberingSeen: number
  /** 模板反解出的体例。 */
  templateStyle: TemplateStyle
  /** 本次所用模板的 sha256；与随包模板不一致即说明部署换了模板。 */
  templateFingerprint: string
  /** 成文过程的提示（附图图号核验等）；空数组表示无提示。 */
  warnings: string[]
  /** 给出 `acceptance_ref` 且门禁未关闭时的第一张图证据摘要。 */
  figureEvidence?: FigureEvidenceSummary
  /** 全部附图的证据摘要，按图号顺序。 */
  figureEvidenceSummaries?: FigureEvidenceSummary[]
  /** 第一张图追加交付链后的内容寻址交付引用；未接线时缺省。 */
  figureDeliveryRef?: string
  /** 全部图的内容寻址交付引用，按图号顺序；未接线时缺省。 */
  figureDeliveryRefs?: string[]
  /** 交付记录正文的完整 sha256；成文结果始终给出。 */
  figureDeliveryManifestSha256?: string
  /** 实际成文引擎版本；旧引擎未报告时缺省。 */
  engineVersion?: string
  /** 交付记录（v3）路径；所有成文都写出。 */
  deliveryManifestPath: string
  /** 本次成文的交付档。 */
  deliveryProfile: DeliveryProfile
  /** 当前草案的版本化投影摘要；给出 draft 时存在。 */
  draftDigest?: string
  /** formal 签认 receipt 引用；仅 formal 成文给出。 */
  signingReceiptRef?: string
  /** 著录项中仍使用允许占位（待补录/____）的字段。 */
  pendingBibliographic?: PendingBibliographicField[]
  /** 逐图落版度量（按出现顺序）；旧引擎报告缺该字段时缺省。 */
  figureMetrics?: FigurePlacementMetric[]
  /** 本次进入交付链的 PDF 摘要；未交付 PDF 时缺省。 */
  pdfSha256?: string
  /** 成文预检摘要；调用方带 draft 且提供预检能力时给出。 */
  filingPreflight?: FilingPreflightSummary
  /** 调用方给出 `filing_review_ref` 并通过内容寻址重读校验的提交前审核 receipt。 */
  filingReview?: FilingReviewReport
  /**
   * 成品写出后立刻跑的验收结论。
   *
   * `passed === false` 表示成品已在盘上但未通过断言：成文本身成功，交付前须修正。
   */
  verification: FilingVerifyResult
}

/** 成品验收结果。 */
export interface FilingVerifyResult {
  /** 全部断言是否通过。 */
  passed: boolean
  /** 断言失败明细；空数组即通过。 */
  errors: string[]
  /** 被验收的 .docx 绝对路径。 */
  docxPath: string
  /** 本次所用模板的 sha256。 */
  templateFingerprint: string
  /** 引擎实测摘要（分节、页眉、段落数、权项数、编号区间、表格数、图片数、各节归属与模板体例）。 */
  info: FilingVerifyInfo
  /** 给出 `acceptance_ref` 时的最终交付核验；门禁关闭或未给引用时缺省。 */
  figureDelivery?: FigureDeliveryVerification
}

/** 最终交付核验的一条问题。 */
export interface FigureDeliveryIssue {
  /** 稳定问题码。 */
  code: string
  /** 面向模型的具体原因。 */
  message: string
}

/**
 * 最终交付核验结论。
 *
 * `verified` 表示验收记录、artifact、交付记录与实际 DOCX 逐级一致；`mismatch` 表示
 * 至少一条绑定不成立；`not_assessed` 表示门禁关闭或证据不足以形成结论。
 */
export interface FigureDeliveryVerification {
  /** 三态结论。 */
  status: 'verified' | 'mismatch' | 'not_assessed'
  /** 本次核验使用的验收引用。 */
  acceptanceRef: string
  /** 验收记录给出的图证据等级；v2 记录读取成功时给出，v1 记录仅在完整 PDIR 核验通过后按 pdir 报告。 */
  evidenceGrade?: FigureEvidenceGrade
  /** 验收记录指向的 artifact 引用；读取成功时给出。 */
  artifactRef?: string
  /** 实际 DOCX 的完整 sha256；读回成功时给出。 */
  docxSha256?: string
  /** 实际 DOCX 的内嵌媒体数；读回成功时给出。 */
  mediaCount?: number
  /** 追加交付链后的内容寻址交付引用；交付记录可读时给出。 */
  deliveryArtifactRef?: string
  /** 交付记录正文的完整 sha256；交付记录可读时给出。 */
  deliveryManifestSha256?: string
  /** 本次进入交付链的 PDF 摘要；未交付 PDF 时缺省。 */
  pdfSha256?: string
  /** 本次遍历的图号；单图可省略。 */
  figureNumbers?: number[]
  /** 发现的问题；`verified` 时为空数组。 */
  issues: FigureDeliveryIssue[]
}

/** 引擎实测摘要。 */
export interface FilingVerifyInfo {
  /** 分节数。 */
  sections: number
  /** 各节页眉文本。 */
  headers: string[]
  /** 非空正文段数。 */
  paragraphs: number
  /** 识别到的权利要求项数。 */
  claims: number
  /** 段落编号区间（如 `1..100`），无编号时为 `无`。 */
  numbering: string
  /** 表格数。 */
  tables: number
  /** 内联图片数。 */
  figures: number
  /** 各节实测归属，顺序与 spec 的节序一致。 */
  layout: SectionTally[]
  /** 模板体例实测：分节数、字号集合与行距集合。 */
  template: { sections: number; sizes_pt: number[]; line_spacings: number[] }
  /** 按共享内容卫生策略扫描的结果；旧引擎报告缺该字段时缺省。 */
  contentHygiene?: ContentHygieneReport
  /** 实际验收引擎版本；旧引擎未报告时缺省。 */
  engineVersion?: string
  /** 明确记录的未测项（如实测能力缺失的纸面字高、未量测的像素摘要等）。 */
  unmeasured?: string[]
}

/**
 * 本包的领域错误：输入不合法、资产缺失、解释器缺失或引擎输出不可解析。
 * 继承 `HarnessError`，失败在 `tool/result` 里带稳定错误码；调用点可按需给出更具体的码。
 */
export class PatentFilingError extends HarnessError {
  override readonly name = 'PatentFilingError'

  /**
   * @param message - 面向模型可读的失败说明。
   * @param code - 稳定错误码；缺省为本包的通用失败码。
   * @param options - 标准错误选项，用于保留 `cause` 链。
   */
  constructor(message: string, code = 'patent_filing_failed', options?: ErrorOptions) {
    super(message, code, options)
  }
}
