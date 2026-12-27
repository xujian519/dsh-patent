/**
 * 本包的接缝词汇：内容模型、报告类型、错误类与随包资产名。
 * @module @deepseek-ai/dsh-patent-filing/types
 */

import { HarnessError } from '@deepseek-ai/dsh-error'
import type { DeliveryProfile } from '@deepseek-ai/dsh-patent-capabilities'
import type {
  FigureCheckStatus,
  FigureContentIdentity,
  FigureEvidenceGrade,
  SpecDraft,
  FilingPreflightNotAssessed,
  FilingPreflightViolation,
  FilingReviewReport,
  PatentType,
} from '@deepseek-ai/dsh-patent-core'
import type { SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'

export type { DeliveryProfile } from '@deepseek-ai/dsh-patent-capabilities'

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

/** 电子交付核验的一条问题；定位到文件与 XML 节点/行。 */
export interface ElectronicFilingIssue {
  /** 稳定问题码。 */
  code: string
  /** 面向模型的具体原因。 */
  message: string
  /** 是否阻断电子文件核对通过。 */
  blocking: boolean
  /** 问题所在文件（包内相对路径或磁盘路径）。 */
  file?: string
  /** 问题所在 XML 节点路径（如 `cn-application-body/cn-claims/claim[2]`）。 */
  node?: string
  /** 问题所在行号（1 起）。 */
  line?: number
}

/** 官方转换件中一幅图片的引用与内容身份。 */
export interface ElectronicImageReference {
  /** 图号（说明书附图）或公式/表格序号；正文内其他图片可缺省。 */
  figureNumber?: number
  /** 所属文件编码。 */
  book: string
  /** XML 中 `img/@file` 的值。 */
  file: string
  /** 包内解析后的相对路径。 */
  entryPath: string
  /** XML 节点路径。 */
  node: string
  /** 行号。 */
  line: number
  /** 声明的 `img-format`。 */
  declaredFormat: string
  /** 声明的宽（毫米）。 */
  widthMm?: number
  /** 声明的高（毫米）。 */
  heightMm?: number
  /** 文件字节 sha256；文件缺失时缺省。 */
  sha256?: string
  /** 解析出的图片身份；文件缺失或无法解码时缺省/带原因。 */
  image?: FigureImageIdentity
}

/** 供比对使用的参考图：本系统成文准备入文或成品 DOCX 内嵌的图片。 */
export interface ElectronicReferenceImage {
  /** 图号（1 起）。 */
  figureNumber: number
  /** 参考图来源（成品媒体名或草案图路径）。 */
  source?: string
  /** 参考图字节；与 `path` 至少给出一个。 */
  bytes?: Uint8Array
  /** 参考图文件路径；与 `bytes` 至少给出一个。 */
  path?: string
  /** 参考图显示宽（毫米）。 */
  widthMm?: number
  /** 参考图显示高（毫米）。 */
  heightMm?: number
}

/** 单张图片内容比对结论。 */
export type ElectronicImageContentComparison =
  | { readonly status: 'same'; readonly reason?: string }
  | { readonly status: 'different'; readonly reason: string }
  | { readonly status: 'unmeasured'; readonly reason: string }

/** 图片内容比较器：官方 JPG/TIF 重编码等内容比对由调用方注入。 */
export type ElectronicImageComparator = (input: {
  readonly reference: ElectronicReferenceImage & { readonly bytes: Uint8Array }
  readonly candidate: ElectronicImageReference & { readonly bytes: Uint8Array }
}) => Promise<ElectronicImageContentComparison> | ElectronicImageContentComparison

/** 官方转换件回读与草案对照的单图映射结果。 */
export interface ElectronicFigureMapping {
  /** 图号（1 起）。 */
  figureNumber: number
  /** 草案源图路径。 */
  sourceFigure?: string
  /** 成品 DOCX 媒体名。 */
  docxMediaName?: string
  /** 成品 DOCX 媒体字节 sha256。 */
  docxMediaSha256?: string
  /** 成品 DOCX 显示宽（毫米）。 */
  docxWidthMm?: number
  /** 成品 DOCX 显示高（毫米）。 */
  docxHeightMm?: number
  /** 官方转换件图片路径。 */
  officialFile?: string
  /** 官方声明的图片格式。 */
  officialFormat?: string
  /** 官方声明的宽（毫米）。 */
  officialWidthMm?: number
  /** 官方声明的高（毫米）。 */
  officialHeightMm?: number
  /** 官方图片字节 sha256。 */
  officialSha256?: string
  /** 图片内容核对状态。 */
  contentStatus: 'same' | 'different' | 'unmeasured' | 'missing'
  /** 内容核对原因。 */
  contentReason?: string
}

/** 官方转换件回读与草案对照输入。 */
export interface ElectronicFilingComparisonInput {
  /** 已批准草案（由调用方用 SpecDraft 类型保证）。 */
  readonly draft: SpecDraft
  /** 官方转换生成的案卷包目录或 zip。 */
  readonly packagePath: string
  /** 参考图；缺省时尝试读取草案的位图文件，SVG 记未测。 */
  readonly referenceImages?: readonly ElectronicReferenceImage[]
  /** 解析相对路径的基准目录。 */
  readonly cwd?: string
  /** 官方图片重编码内容比较器；缺省只比较 PNG 像素/字节。 */
  readonly imageComparator?: ElectronicImageComparator
}

/** 官方转换件回读与草案对照结果。 */
export interface ElectronicFilingComparisonResult {
  /** `passed` 仅在无阻断问题且无未测差异时给出。 */
  readonly status: 'passed' | 'failed' | 'not_assessed'
  /** 标准标识。 */
  readonly standardId: string
  /** 标准版本；无法确认时缺省。 */
  readonly standardVersion?: string
  /** 规范案卷包摘要（排序路径与文件 sha256）。 */
  readonly packageDigest: string
  /** 识别到的文件与内容计数。 */
  readonly books: readonly {
    readonly code: string
    readonly file?: string
    readonly present: boolean
  }[]
  /** 逐图映射与内容结果。 */
  readonly figures: readonly ElectronicFigureMapping[]
  /** 摘要附图指定核对结果。 */
  readonly abstractFigure: {
    readonly expected?: number
    readonly designated?: number
    readonly sourceFile?: string
    readonly node?: string
    readonly status: 'matched' | 'mismatch' | 'not_assessed'
  }
  /** 允许差异说明（来自标准档案）。 */
  readonly allowedDifferences: readonly string[]
  /** 阻断与提示问题；全部按文件与节点定位。 */
  readonly issues: readonly ElectronicFilingIssue[]
}

/** 官方核对视图引用（XML 检查或预览窗口截图/导出件）。 */
export interface ElectronicDeliveryVerificationView {
  /** 视图文件路径。 */
  readonly path: string
  /** 生成视图的官方工具版本。 */
  readonly toolVersion: string
  /** 视图类型。 */
  readonly kind?: 'official-xml-check' | 'official-preview'
  /** 可选内容寻址引用。 */
  readonly ref?: string
}

/** 人工结论：绑定本次案卷包摘要；摘要变化后旧结论不再有效。 */
export interface ElectronicDeliveryManualReview {
  /** 复核人。 */
  readonly reviewer: string
  /** 复核决定。 */
  readonly decision: 'pending' | 'accepted' | 'rejected'
  /** 该结论核对过的案卷包摘要。 */
  readonly packageDigest: string
  /** 人工在官方请求书或预览中核对到的摘要附图图号（1 起）；用于补足编辑器案卷包不含请求书时的摘要附图指定。 */
  readonly abstractFigureNumber?: number
  /** 复核说明。 */
  readonly note?: string
  /** 复核时间（调用方记录）。 */
  readonly reviewedAt?: string
}

/** 真实提交回执；没有回执时报告停在待人工提交。 */
export interface ElectronicDeliverySubmissionReceipt {
  /** 官方系统回执编号。 */
  readonly receiptId: string
  /** 收到时间（调用方记录）。 */
  readonly receivedAt: string
  /** 回执来源；只接受官方系统。 */
  readonly source: 'official-system'
  /** 可选回执文件摘要。 */
  readonly digest?: string
  /** 可选回执引用。 */
  readonly ref?: string
}

/** 官方转换工具与输入绑定信息。 */
export interface ElectronicDeliveryConversionInfo {
  /** 转换工具名称。 */
  readonly tool: string
  /** 转换工具版本。 */
  readonly version: string
  /** 运行平台。 */
  readonly platform?: string
  /** 转换时间（调用方记录）。 */
  readonly convertedAt?: string
}

/** 电子交付报告输入。 */
export interface ElectronicDeliveryReportInput extends ElectronicFilingComparisonInput {
  /** 正式完成的申请文件 DOCX。 */
  readonly docxPath: string
  /** 官方转换工具信息。 */
  readonly conversion: ElectronicDeliveryConversionInfo
  /** 官方核对视图。 */
  readonly verificationView?: ElectronicDeliveryVerificationView
  /** 人工结论。 */
  readonly manualReview?: ElectronicDeliveryManualReview
  /** 真实提交回执。 */
  readonly submissionReceipt?: ElectronicDeliverySubmissionReceipt
  /** 期望的案卷包摘要；用于识别重新转换后的变化。 */
  readonly expectedPackageDigest?: string
  /** 当前草案的版本化投影摘要；给出时核对正式交付记录绑定的草案摘要。 */
  readonly expectedDraftDigest?: string
}

/** 电子交付报告：分别给出正式成文、电子文件核对与人工提交三阶段状态。 */
export interface ElectronicDeliveryReport {
  /** 报告版本。 */
  readonly reportVersion: 1
  /** 绑定的标准信息。 */
  readonly standard: {
    readonly id: string
    readonly version?: string
    readonly dtd: string
    readonly dataStandardName: string
    readonly noticePublishedAt: string
    readonly effectiveAt: string
  }
  /** 三阶段状态。 */
  readonly stages: {
    readonly formalDocument: {
      readonly label: '正式成文完成'
      readonly status: 'complete' | 'incomplete'
      readonly deliveryProfile?: string
      readonly docxSha256?: string
      readonly manifestSha256?: string
      readonly issues: readonly ElectronicFilingIssue[]
    }
    readonly electronicCheck: {
      readonly label: '电子文件核对通过'
      readonly status: 'passed' | 'failed' | 'not_assessed'
      readonly packageDigest?: string
      readonly issues: readonly ElectronicFilingIssue[]
    }
    readonly manualSubmission: {
      readonly label: '待人工提交'
      readonly status: 'awaiting_manual_submission' | 'submitted'
      readonly receipt?: ElectronicDeliverySubmissionReceipt
    }
  }
  /** 转换工具与摘要绑定。 */
  readonly conversion: ElectronicDeliveryConversionInfo & {
    readonly inputDocxSha256?: string
    readonly inputManifestSha256?: string
    readonly packageDigest: string
  }
  /** 逐图映射。 */
  readonly figureMappings: readonly ElectronicFigureMapping[]
  /** 允许差异说明。 */
  readonly allowedDifferences: readonly string[]
  /** 官方核对视图及其摘要。 */
  readonly verificationView?: {
    readonly path: string
    readonly sha256: string
    readonly toolVersion: string
    readonly kind: string
    readonly ref?: string
  }
  /** 人工结论与是否仍绑定当前案卷包。 */
  readonly manualReview?: ElectronicDeliveryManualReview & { readonly boundToCurrentPackage: boolean }
  /** 汇总问题。 */
  readonly issues: readonly ElectronicFilingIssue[]
  /** 正式成文完成且电子文件核对通过时为 true。 */
  readonly electronicReady: boolean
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
