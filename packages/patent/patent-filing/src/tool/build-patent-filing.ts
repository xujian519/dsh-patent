/**
 * `build_patent_filing` 工具：把结构化内容按模板体例成文为 CNIPA 申请文件 .docx。
 * @module @deepseek-ai/dsh-patent-filing/tool/build-patent-filing
 */

import { defineTool, ToolArgsError } from '@deepseek-ai/dsh-tools'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { callCwd, type ToolCwdResolver } from '../cwd.ts'
import { FILING_REVIEW_REPORT_SCHEMA, SPEC_DRAFT_SCHEMA, renderFilingReviewReport, validateSpecDraft } from '@deepseek-ai/dsh-patent-core'
import type {
  DeliveryProfile,
  FilingBuildResult,
  FilingVerifyResult,
  FigureEvidenceSummary,
  FigurePlacementMetric,
} from '../types.ts'
import type { PatentFilingManagedHost } from '../managed-host.ts'
import { PatentFilingError } from '../types.ts'
import { buildFiling } from '../filing/engine.ts'
import type { BuildEngineOptions } from '../filing/engine.ts'
import { contentFromDraft } from '../filing/fromDraft.ts'
import { composeManagedFilingReview } from '../filing/managed-review.ts'
import type { ManagedFilingReviewOptions, ManagedFilingReviewResult } from '../filing/managed-review.ts'
import { MANAGED_VERIFY_RESULT_SCHEMA, SECTION_TALLY_SCHEMA, VERIFY_RESULT_SCHEMA } from './schemas.ts'

const DESCRIPTION = [
  '把受控草案按本部署的申请文件模板体例成文为一件 CNIPA 专利申请文件（有附图时 5 节：说明书摘要 / 摘要附图 / 权利要求书 / 说明书 / 说明书附图；无附图发明省略摘要附图与说明书附图两节，为 3 节），并与成品一并给出体例实测与模板指纹。',
  '草案走 draft 参数（非受管调用必填），与 render_patent_document 的 claims-spec 同一份 SpecDraft。claims、abstract、figureFiles 和五个 sections 部分都是 JSON 数组，不要写成带 item 键的对象。权项不带项号。附图说明每幅附图一条列表条目，条数须等于 figureFiles 项数，条目只写图名与描述文字。权项项号、附图说明的「图N为……」与表题「表 N · 名称」由本工具按与 HTML 通道相同的算法生成。旧的 content 参数已删除：非受管调用传 content 会被参数校验以「missing required property draft」拒绝。',
  '受管案件会话中的调用不传 draft：草案从绑定案件的已提交 patent.filing.draft 资源版本读取，默认使用唯一当前头，也可用 draft_resource_id 与 draft_revision_id 锁定已提交的历史版本。受管调用支持 review 与 formal：review 生成待确认稿候选项，formal 强制正式预检与附图证据并通过作用域校验 filing_review_ref、signing_receipt_ref 与交付记录；两者都把 DOCX 与交付记录写入案件不可变对象并登记校验与候选。受管调用不接受内联 draft、outputDir、delivery_pdf 或 figure_number，草案 figureFiles 必须引用 drawing_artifact@<64 位摘要>。',
  '正文体例（字体、字号、行距、首行缩进、分节与页眉）由模板决定，调用方只提供内容，不要自己排格式。',
  '正文是纯文本：草案的文本字段（claims、abstract、段落/列表/表格文本与 meta.title）不得含 LaTeX（$…$、\\frac、_/^ 上下标）、Markdown（**、反引号、# 标题）或 HTML 标签，草案校验会以「含原始标记」拒绝；公式用 Unicode 符号（Σ、Δ、×、≤、₀、ᵢ、²）与普通文字书写，例如「R=R₀−E」。',
  '说明书是否写 `[NNNN]` 段落编号由 spec 的 numbering 声明决定：声明 paragraph 时按 spec 顺序写入，正文里已带编号的先剥后写、与段落顺序不一致会报错而不是静默覆盖；随包 spec 声明 none，说明书不写段落编号——没有法条要求它。',
  '附图按图序传入 draft.figureFiles，其中 draft.abstractFigure 指定的那张（缺省第 1 张）进「摘要附图」节，全部进「说明书附图」节且每图独占一页；`.svg` 源件先栅格化为位图再入文。无附图发明（指南第二部分第二章 2.3）传 figureFiles: []、drawingDescriptions: []，且不要给 abstractFigure。',
  '成文前按图序逐图核验图号：可见「图N」文本（data-dsh-role="caption"）必须唯一、未隐藏、未被裁切且与期望图号一致，拒绝图1位置出现图99、重复图号、图1A/1B 静默改号与非图号文字。data-dsh-caption 只辅助文字转路径追踪：纯 metadata 无图形证据失败，带图形证据的转路径图需验收绑定图号一致且最终图面复核通过才放行。captionInImage 只表达图号在图内的来源声明，位图或仅声明来源时记未评估，需绑定与最终图面复核确认，按 figureCaptionGate 提示或拒绝。图号由文档承载时核对文档图号位置并禁止图内重复绘制。',
  'draft.patentType 声明 invention 或 utility_model，草案、内容模型、PDIR artifact 与验收记录的申请类型必须一致，冲突直接拒绝，不静默采用较宽松者。draft.figureContents 与 figureFiles 等长，逐图声明 content/source/purpose：位图容器（.png/.jpg/.jpeg 或嵌入 <image> 的 SVG）不等同照片，实用新型缺 source=line-art 线稿证据时在成文前拒绝；source=photo 按申请类型处理（实用新型阻断，photoExceptionConfirmed=true 时按经确认的例外放行；发明只提示）。',
  'deliveryProfile 缺省 review：成品文件名附「（待确认稿，非提交件）」，metadata 与报告同样标注，作为可迭代的待确认稿而非提交件。formal 只在同时给出 filing_review_ref、signing_receipt_ref（record_figure_review scope=filing-formal 签发，绑定 caseId、当前 draftDigest 与 deliveryProfile=formal）、caseId 与 draft，且正式提交预检通过、审核 receipt 为 checks-clear、附图证据通过、当前草案摘要一致时接受；正式成品文件名含 draftDigest，不覆盖上一份 formal 成品。',
  '成文后按落版度量核对摘要附图纸面字号：阈值取部署的 figureAbstractMinFontSizeMm（默认 1 mm，仅作部署内控口径，不是法条结论）。formal 档对低于下限或未量测（位图、路径轮廓且无生成元数据、缺失度量）的摘要附图以 filing_figure_font_rejected 拒绝，原因写明实际值、阈值、度量来源与可执行修改建议；review 档只把同一原因写入 warnings。无文字线稿没有可检字形，按不适用处理，不套用字号下限；paperCharHeightMm 当前只记录，不参与判定。',
  '成文在输出目录的暂存文件中写出并立即按 verify_patent_filing 的同一套断言、共享内容卫生策略与实际 DOCX/PDF/媒体读回验证；读回还解析成品 DOCX 的正文图片关系、实际图序、摘要指定、显示尺寸、裁切、替换与重图，不一致以 filing_docx_figures_invalid 拒绝。全部通过后才原子替换目标 DOCX，最后原子写入 v3 交付记录（含 deliveryProfile、draftDigest、逐图 evidenceGrade、preparedImage、实际 DOCX/PDF/媒体摘要、engineVersion、abstractFigureNumber、placements、审核/签认引用与验证摘要）。验证失败不替换旧成品、不写新 formal 记录，结果报告 engineVersion 与验收 info.engineVersion/info.unmeasured。',
  '给出 acceptance_ref（附图验收文件引用）时，成文前由部署的能力提供方按 artifactRef 重读附图制品、重算检查并校验交付审批，结论在 figureEvidence 里。验收文件与审批信封都不是权威；手写状态、换图或改字节会在复核中暴露。有附图时 figureEvidenceGate 默认 error：缺少验收引用、提供方或不一致直接拒绝成文；显式 warning 只记提示并标记降级。案级三项检查（跨图一致性、权项标号引用、权项关系覆盖）同样按草案 claims 与全部图 artifact 重算，failed 或 not_assessed 在 error 下拒绝。',
  '成文前还按 draft 运行正式提交预检：由部署的 patentFigureCapabilities.filingPreflight 从同案、同 artifactDigest 的附图制品异步解析 figure_analysis 与 numeral_table，再调用纯函数预检计算逐规则 blocking 违规、阻断的未评估项与文本投影 draftDigest（独立于 formal 的版本化草案投影 draftDigest），结论在 filingPreflight 里。filingPreflightGate 默认 warning：未通过时把阻断项写入 warnings 作非提交审阅件；设为 error 时在写出 docx 前拒绝阻断项或缺失的图面/标号输入。formal 档强制按 error 预检。预检结论由操作内部重新计算，不信任外部证据。',
  '给出 filing_review_ref（`filing_review@<64 位摘要>`，来自 patent_filing_review_v1 运行）时，成文前按内容寻址引用重读 receipt，校验案件、投影版本、当前 draft 摘要与内部自洽性，结果在 filingReview 里。review 档不因 receipt 质量结论拒绝成文，但展示各门 verdict 与 readiness；formal 档要求全部质量门通过。',
  '内容卫生由共享版本化策略扫描：内部痕迹、正文占位、著录项允许占位与效果来源提示。formal 拒绝内部痕迹与正文占位，著录项中的待补录/____ 允许并在报告列出；效果来源词只提示、不拒绝。部署覆盖在 Config.contentHygienePolicy 配置并在加载时校验。',
].join(' ')

/** 模板反解体例的 JSON schema。 */
const TEMPLATE_STYLE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    sectionCount: { type: 'number', required: true },
    eastAsia: { type: 'string', required: true },
    ascii: { type: 'string', required: true },
    cs: { type: 'string', required: true },
    sizePt: { type: 'number', required: true },
    lineSpacing: { type: 'number', required: true },
    firstLineIndent: { type: 'number', required: true },
    sizesPt: { type: 'array', required: true, items: { type: 'number' } },
    lineSpacings: { type: 'array', required: true, items: { type: 'number' } },
  },
} as const

/** 成文前附图证据复核的摘要 schema。 */
const FIGURE_EVIDENCE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    acceptanceRef: { type: 'string', required: true },
    figureNumber: { type: 'integer', required: true },
    artifactRef: { type: 'string', required: true },
    evidenceGrade: { type: 'string', enum: ['pdir', 'basic', 'draft'] },
    consistent: { type: 'boolean', required: true },
    status: { type: 'string', required: true, enum: ['passed', 'failed', 'not_assessed', 'not_applicable'] },
    manualReview: { type: 'string', required: true, enum: ['pending', 'approved', 'rejected'] },
    approvalReceiptRef: { type: 'string' },
    issues: {
      type: 'array',
      required: true,
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          code: { type: 'string', required: true },
          check: { type: 'string', required: true },
          figureNumber: { type: 'integer' },
          message: { type: 'string', required: true },
        },
      },
    },
  },
} as const

/** 附图源件摘要 schema。 */
const FIGURE_SOURCE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    kind: { type: 'string', required: true, enum: ['svg', 'raster'] },
    path: { type: 'string', required: true },
    widthMm: { type: 'number', required: true },
    heightMm: { type: 'number', required: true },
    pixelWidth: { type: 'number' },
    pixelHeight: { type: 'number' },
    dpiX: { type: 'number' },
    dpiY: { type: 'number' },
    textCount: { type: 'number' },
    outlinedText: { type: 'boolean' },
    hasGenerationMetadata: { type: 'boolean', required: true },
  },
} as const

/** 摘要附图 shadow 判定 schema。 */
const FIGURE_SHADOW_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    metric: { type: 'string', required: true, enum: ['paper_font_size_mm'] },
    thresholdMm: { type: 'number', required: true },
    status: { type: 'string', required: true, enum: ['below-minimum', 'ok', 'not-measured'] },
  },
} as const

/** 单幅附图的落版记录 schema（与拼版页、摘要视图逐项对照）。 */
const FIGURE_PLACEMENT_LAYOUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    role: { type: 'string', required: true, enum: ['main-page', 'abstract-view'] },
    pagePolicy: {
      type: 'string',
      required: true,
      enum: ['single-page', 'packed-sheet', 'document-one-per-page', 'abstract-box'],
    },
    rotationDeg: { type: 'number', required: true },
    captionRole: { type: 'string', required: true, enum: ['none', 'page', 'in-image'] },
    pageWidthMm: { type: 'number', required: true },
    pageHeightMm: { type: 'number', required: true },
    areaWidthMm: { type: 'number', required: true },
    areaHeightMm: { type: 'number', required: true },
    sourceWidthMm: { type: 'number', required: true },
    sourceHeightMm: { type: 'number', required: true },
    placedWidthMm: { type: 'number', required: true },
    placedHeightMm: { type: 'number', required: true },
    scale: { type: 'number', required: true },
    translateXMm: { type: 'number', required: true },
    translateYMm: { type: 'number', required: true },
    sourceRef: { type: 'string', required: true },
    layoutDigest: { type: 'string', required: true },
  },
} as const

/** 单幅附图的落版度量 schema。 */
const FIGURE_METRIC_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    section: { type: 'string', required: true },
    figureIndex: { type: 'number', required: true },
    figureNumber: { type: 'number', required: true },
    widthBasis: { type: 'string', required: true, enum: ['section-box', 'template-width'] },
    boxMm: { type: 'array', items: { type: 'number' } },
    placedWidthMm: { type: 'number', required: true },
    placedHeightMm: { type: 'number', required: true },
    placedScale: { type: 'number', required: true },
    scaleSource: { type: 'string', required: true, enum: ['svg-viewport', 'raster-dpi'] },
    source: { ...FIGURE_SOURCE_SCHEMA, required: true },
    paperFontSizeMm: { type: 'number' },
    fontSizeSource: { type: 'string', required: true, enum: ['figure-input-json', 'svg-text', 'not-measured'] },
    paperCharHeightMm: { type: 'number' },
    charHeightSource: { type: 'string', required: true, enum: ['not-measured', 'text-outline', 'path-outline'] },
    shadow: FIGURE_SHADOW_SCHEMA,
    layout: FIGURE_PLACEMENT_LAYOUT_SCHEMA,
  },
} as const

/* jscpd:ignore-start -- 预检报告是公开工具输出的一部分，重复列出与 validate_specification 相同的违规字段；patent-filing 不依赖 patent-tools，避免为一个 schema 引入跨包依赖。 */
/** 预检阻断违规的 JSON schema。 */
const PREFLIGHT_VIOLATION_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    rule: { type: 'string', required: true },
    family: {
      type: 'string',
      required: true,
      enum: ['structure', 'title', 'abstract', 'description', 'prohibitions', 'figures', 'claims'],
    },
    severity: { type: 'string', required: true, enum: ['error', 'warning'] },
    blocking: { type: 'boolean', required: true },
    section: { type: 'string' },
    message: { type: 'string', required: true },
    suggestion: { type: 'string' },
    line: { type: 'number' },
    matchedSentence: { type: 'string' },
  },
} as const
/* jscpd:ignore-end */

/** 预检未评估阻断项的 JSON schema。 */
const PREFLIGHT_NOT_ASSESSED_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string', required: true },
    label: { type: 'string', required: true },
    reason: { type: 'string', required: true },
    blocking: { type: 'boolean', required: true },
  },
} as const

/** 成文预检摘要 schema。 */
const FILING_PREFLIGHT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    formalBlockingPassed: { type: 'boolean', required: true },
    draftDigest: { type: 'string', required: true },
    blockingViolations: { type: 'array', required: true, items: PREFLIGHT_VIOLATION_SCHEMA },
    blockingNotAssessed: { type: 'array', required: true, items: PREFLIGHT_NOT_ASSESSED_SCHEMA },
  },
} as const

const RESULT_COMMON_SCHEMA_PROPERTIES = {
  deliveryProfile: { type: 'string', required: true, enum: ['review', 'formal'] },
  draftDigest: { type: 'string' },
  signingReceiptRef: { type: 'string' },
  pendingBibliographic: {
    type: 'array',
    items: {
      type: 'object',
      additionalProperties: false,
      properties: {
        field: { type: 'string', required: true },
        value: { type: 'string', required: true },
      },
    },
  },
  figures: { type: 'array', required: true, items: { type: 'string' } },
  sections: { type: 'array', required: true, items: SECTION_TALLY_SCHEMA },
  numberingTotal: { type: 'number', required: true },
  upstreamNumberingSeen: { type: 'number', required: true },
  templateStyle: { ...TEMPLATE_STYLE_SCHEMA, required: true },
  templateFingerprint: { type: 'string', required: true },
  warnings: { type: 'array', required: true, items: { type: 'string' } },
  figureMetrics: { type: 'array', items: FIGURE_METRIC_SCHEMA },
  figureEvidence: FIGURE_EVIDENCE_SCHEMA,
  figureEvidenceSummaries: { type: 'array', items: FIGURE_EVIDENCE_SCHEMA },
  figureDeliveryManifestSha256: { type: 'string' },
  engineVersion: { type: 'string' },
  pdfSha256: { type: 'string' },
  filingPreflight: FILING_PREFLIGHT_SCHEMA,
  filingReview: FILING_REVIEW_REPORT_SCHEMA,
} as const

/** 输出 canonical 值的 JSON schema（非受管调用）。 */
const RESULT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    docxPath: { type: 'string', required: true },
    ...RESULT_COMMON_SCHEMA_PROPERTIES,
    deliveryManifestPath: { type: 'string', required: true },
    figureDeliveryRef: { type: 'string' },
    figureDeliveryRefs: { type: 'array', items: { type: 'string' } },
    verification: { ...VERIFY_RESULT_SCHEMA, required: true },
  },
} as const

/** 受管成文对象摘要的 JSON schema。 */
const MANAGED_OBJECT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    digest: { type: 'string', required: true },
    byteLength: { type: 'integer', required: true },
    sha256: { type: 'string', required: true },
  },
} as const

/** 受管成文候选与校验登记的 JSON schema。 */
const MANAGED_OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    candidate: {
      type: 'object',
      required: true,
      additionalProperties: false,
      properties: {
        status: { type: 'string', required: true, enum: ['recorded', 'replayed'] },
        candidateId: { type: 'string', required: true },
        candidateRecordId: { type: 'string', required: true },
        artifactRefs: { type: 'array', required: true, items: { type: 'string' } },
      },
    },
    validation: {
      type: 'object',
      required: true,
      additionalProperties: false,
      properties: {
        recordId: { type: 'string', required: true },
        validationId: { type: 'string', required: true },
        restrictionGeneration: { type: 'integer', required: true },
      },
    },
    docx: { ...MANAGED_OBJECT_SCHEMA, required: true },
    manifest: { ...MANAGED_OBJECT_SCHEMA, required: true },
    result: {
      type: 'object',
      required: true,
      additionalProperties: false,
      properties: {
        ...RESULT_COMMON_SCHEMA_PROPERTIES,
        figureDeliveryRef: { type: 'string' },
        figureDeliveryRefs: { type: 'array', items: { type: 'string' } },
        verification: { ...MANAGED_VERIFY_RESULT_SCHEMA, required: true },
      },
    },
  },
} as const

const BUILD_OUTPUT_SCHEMA = {
  oneOf: [RESULT_SCHEMA, MANAGED_OUTPUT_SCHEMA],
} as const

/** 受控草案参数。JSON 类型在 SPEC_DRAFT_SCHEMA；体例由 validateSpecDraft 补足。 */
const DRAFT_DESCRIPTION = [
  '申请文件受控草案。结构以 schema 为准：claims、abstract、figureFiles、可选的 figureContents 和五个 sections 部分都是 JSON 数组，不要写成带 item 键的对象。权项不带项号。附图说明只写图名与描述文字，不写「图N为」和句末标点。无附图时 figureFiles 与 drawingDescriptions 传空数组，且不要给 abstractFigure。表格只出现在 embodiment。figureContents 与 figureFiles 等长，逐图给出 content、source、purpose；source=line-art 确认线稿，source=photo 确认照片，照片例外用 photoExceptionConfirmed 标明。',
  '文本字段是纯文本：禁止 $…$、\\frac 等 LaTeX 语法、_/^ 上下标记法、**/反引号等 Markdown 标记与 HTML 标签；公式用 Unicode 符号（Σ、Δ、×、≤、₀、ᵢ、²）与普通文字书写。',
  '交付前置门禁按这份草案的文本投影核对 rule_check / validate_specification 的 evaluated 哈希：投影 = 每节「### 节名」+ 空行 + 该节段落以空行连接；权项逐条换行；摘要逐条换行。前置工具必须对同一投影跑过，否则门禁拒绝。',
  '若 sections 的块校验报 matched 0 oneOf branch：去掉包着数组的 item 对象，每个块是 {kind:"paragraph",text}、{kind:"list",items:[...]} 或 {kind:"table",name,header,rows} 之一。',
].join(' ')

/** 毫米数值的可读文本（最多两位小数，去掉尾随零）。 */
function formatMetricMm(value: number): string {
  return String(Math.round(value * 100) / 100)
}

/**
 * 把落版度量渲染为模型可读行。
 * @param metrics - 逐图度量。
 * @returns 每幅一行度量摘要。
 */
function renderFigureMetrics(metrics: readonly FigurePlacementMetric[]): string[] {
  return metrics.map((metric) => {
    const sourceKind = metric.source.kind === 'svg' ? 'SVG' : '位图'
    const font = metric.paperFontSizeMm === undefined
      ? `纸面字号未量测（${metric.fontSizeSource}）`
      : `纸面字号 ${formatMetricMm(metric.paperFontSizeMm)} mm（${metric.fontSizeSource}）`
    const charHeight = metric.paperCharHeightMm === undefined
      ? `纸面字高未量测（${metric.charHeightSource}）`
      : `纸面字高 ${formatMetricMm(metric.paperCharHeightMm)} mm（${metric.charHeightSource}）`
    const shadow = metric.shadow === undefined
      ? ''
      : ` · shadow ${metric.shadow.status}（阈值 ${formatMetricMm(metric.shadow.thresholdMm)} mm）`
    return `落版度量：${metric.section} 图${String(metric.figureNumber)} ${formatMetricMm(metric.placedWidthMm)}×${formatMetricMm(metric.placedHeightMm)} mm`
      + `（${metric.widthBasis}，缩放 ${String(metric.placedScale)}，${metric.scaleSource}，源 ${sourceKind} ${formatMetricMm(metric.source.widthMm)}×${formatMetricMm(metric.source.heightMm)} mm）`
      + ` · ${font} · ${charHeight}${shadow}`
  })
}

/** 把成文预检摘要渲染为模型可读行。 */
function renderFilingPreflight(summary: NonNullable<FilingBuildResult['filingPreflight']>): string {
  const blocked = summary.blockingViolations.length + summary.blockingNotAssessed.length
  const status = summary.formalBlockingPassed ? '通过' : `未通过（${String(blocked)} 项阻断）`
  return `正式提交预检：${status} · draft ${summary.draftDigest.slice(0, 23)}…`
}

type RenderableVerification = Pick<FilingVerifyResult, 'passed' | 'errors' | 'info'>

type RenderableFilingResult = Omit<
  FilingBuildResult,
  'docxPath' | 'deliveryManifestPath' | 'figures' | 'verification'
> & {
  readonly figures: readonly string[]
  readonly verification: RenderableVerification
}

/** 受管成文结果渲染所需的结构字段。 */
interface ManagedFilingRenderValue {
  readonly candidate: {
    readonly status: string
    readonly candidateId: string
    readonly candidateRecordId: string
  }
  readonly validation: {
    readonly validationId: string
    readonly recordId: string
    readonly restrictionGeneration: number
  }
  readonly docx: { readonly digest: string; readonly byteLength: number; readonly sha256: string }
  readonly manifest: { readonly digest: string; readonly byteLength: number; readonly sha256: string }
  readonly result: RenderableFilingResult
}

function renderResultBodyLines(
  value: RenderableFilingResult,
  middle: readonly string[],
  footer: readonly string[],
): string[] {
  const style = value.templateStyle
  return [
    ...(value.draftDigest === undefined ? [] : [`草案摘要：${value.draftDigest}`]),
    ...(value.signingReceiptRef === undefined ? [] : [`签认 receipt：${value.signingReceiptRef}`]),
    ...(value.pendingBibliographic === undefined || value.pendingBibliographic.length === 0
      ? []
      : [`待补录著录项：${value.pendingBibliographic.map(entry => `${entry.field}=${entry.value}`).join('、')}`]),
    ...(value.engineVersion === undefined ? [] : [`引擎版本：${value.engineVersion}`]),
    ...renderVerification(value.verification),
    ...(value.figureEvidence === undefined ? [] : renderFigureEvidence(value.figureEvidence)),
    ...middle,
    ...(value.filingPreflight === undefined ? [] : [renderFilingPreflight(value.filingPreflight)]),
    ...(value.filingReview === undefined ? [] : renderFilingReviewReport(value.filingReview)),
    ...value.warnings.map(warning => `提示：${warning}`),
    ...footer,
    `体例（模板反解）：${style.eastAsia} / ${style.ascii} ${style.sizePt}pt 行距 ${style.lineSpacing} 首行缩进 ${style.firstLineIndent}pt`,
    `分节：${value.sections.map(tally => `${tally.key} ${tally.paragraphs} 段/${tally.figures} 图`).join(' · ')}`,
    ...(value.figureMetrics === undefined ? [] : renderFigureMetrics(value.figureMetrics)),
    `段落编号：${value.numberingTotal} 条（源件已带编号 ${value.upstreamNumberingSeen} 条）`,
    `附图：${value.figures.length} 张`,
    `模板指纹：sha256 ${value.templateFingerprint.slice(0, 16)}…`,
  ]
}

function deliveryProfileLine(profile: DeliveryProfile): string {
  return profile === 'formal'
    ? '交付档：formal（正式提交件）'
    : '交付档：review（待确认稿，非提交件）'
}

/**
 * 把成文结果渲染为模型可读文本。
 * @param value - 成文结果。
 * @returns 多行路径 + 体例实测 + 分节承载量。
 */
export function renderBuildResult(value: FilingBuildResult): string {
  const pdfSuffix = value.pdfSha256 === undefined ? '' : `（PDF ${value.pdfSha256.slice(0, 16)}…）`
  const deliveryLines: string[] = []
  if (value.figureDeliveryRefs !== undefined) {
    deliveryLines.push(`附图交付引用：${value.figureDeliveryRefs.join('、')}${pdfSuffix}`)
  } else if (value.figureDeliveryRef !== undefined) {
    deliveryLines.push(`附图交付引用：${value.figureDeliveryRef}${pdfSuffix}`)
  }
  const lines = [
    `成品：${value.docxPath}`,
    deliveryProfileLine(value.deliveryProfile),
    ...renderResultBodyLines(value, deliveryLines, [
      `交付记录：${value.deliveryManifestPath}（sha256 ${value.figureDeliveryManifestSha256?.slice(0, 16) ?? ''}…）`,
    ]),
  ]
  return lines.join('\n')
}

/**
 * 把受管成文结果渲染为模型可读文本。
 * @param value - 受管成文候选、对象摘要与成文报告。
 * @returns 多行候选摘要 + 交付档与共享成文报告字段。
 */
function renderManagedBuildResult(value: ManagedFilingRenderValue): string {
  const deliveryLines = value.result.figureDeliveryRefs === undefined
    ? []
    : [`附图交付引用：${value.result.figureDeliveryRefs.join('、')}`]
  const lines = [
    `受管成文候选：${value.candidate.candidateId}（${value.candidate.status}）`,
    `候选记录：${value.candidate.candidateRecordId}`,
    `成文校验：${value.validation.validationId}（记录 ${value.validation.recordId} · 限制代次 ${String(value.validation.restrictionGeneration)}）`,
    `成品对象：${value.docx.digest}（${String(value.docx.byteLength)} 字节，sha256 ${value.docx.sha256.slice(0, 16)}…）`,
    `交付记录对象：${value.manifest.digest}（${String(value.manifest.byteLength)} 字节，sha256 ${value.manifest.sha256.slice(0, 16)}…）`,
    deliveryProfileLine(value.result.deliveryProfile),
    ...renderResultBodyLines(value.result, deliveryLines, []),
  ]
  return lines.join('\n')
}

function managedFilingToolOutput(result: ManagedFilingReviewResult) {
  return {
    candidate: {
      status: result.candidate.status,
      candidateId: result.candidate.candidateId,
      candidateRecordId: result.candidate.candidateRecordId,
      artifactRefs: [...result.candidate.artifactRefs],
    },
    validation: {
      recordId: result.validation.recordId,
      validationId: result.validation.validationId,
      restrictionGeneration: result.validation.restrictionGeneration,
    },
    docx: {
      digest: result.docx.digest,
      byteLength: result.docx.byteLength,
      sha256: result.docx.sha256,
    },
    manifest: {
      digest: result.manifest.digest,
      byteLength: result.manifest.byteLength,
      sha256: result.manifest.sha256,
    },
    result: {
      ...result.result,
      figures: [...result.result.figures],
      verification: { ...result.result.verification },
    },
  }
}

/**
 * 把附图证据复核摘要渲染为模型可读行。
 * @param evidence - 按验收引用重算的摘要。
 * @returns 复核结论与逐条差异。
 */
function renderFigureEvidence(evidence: FigureEvidenceSummary): string[] {
  const headline = `附图证据：${evidence.acceptanceRef} → 图 ${String(evidence.figureNumber)}（${evidence.artifactRef}）`
  const grade = evidence.evidenceGrade === undefined ? '' : ` · 证据等级 ${evidence.evidenceGrade}`
  const status = `复核：${evidence.consistent ? '一致' : '不一致'}${grade} · 检查状态 ${evidence.status} · 人工复核 ${evidence.manualReview}`
  return [
    headline,
    status,
    ...evidence.issues.map(issue => `  - [${issue.code}] ${issue.check}：${issue.message}`),
  ]
}

/**
 * 把成文后自动验收的结论渲染为模型可读行。
 * @param verification - 成文后立刻跑出的验收结论。
 * @returns 一行结论，或结论加逐条未通过断言。
 */
function renderVerification(verification: RenderableVerification): string[] {
  const { info } = verification
  if (verification.passed) {
    return [`验收：✅ 断言全部通过（分节 ${info.sections} · 权项 ${info.claims} · 附图 ${info.figures}）`]
  }
  return [
    `验收：❌ ${verification.errors.length} 项未通过——成品未交付，修正草案后重新成文：`,
    ...verification.errors.map(error => `  - ${error}`),
  ]
}

/** 工具工厂依赖：与成文引擎的调用参数同形，另加每次调用的路径基准与受管宿主桥。 */
export type BuildPatentFilingToolOptions = BuildEngineOptions & {
  /** 按调用解析会话工作目录；缺省使用进程目录（无 Agent 的库调用）。 */
  readonly resolveCwd?: ToolCwdResolver
  /** 按调用查取受管宿主桥；缺省或服务未挂载时保持旧成文路径。 */
  readonly managedHost?: () => PatentFilingManagedHost | undefined
}

/**
 * 构造 `build_patent_filing` 工具。
 * @param options - 工具依赖与引擎覆盖。
 * @returns 可注册的工具定义。
 */
export function createBuildPatentFilingTool(options: BuildPatentFilingToolOptions): ToolDefinition {
  return defineTool({
    name: 'build_patent_filing',
    description: DESCRIPTION,
    parameters: {
      draft: { ...SPEC_DRAFT_SCHEMA, description: DRAFT_DESCRIPTION },
      draft_resource_id: {
        type: 'string',
        description: '受管成文可选：精确的已提交专利成文草案资源 ID；与 draft_revision_id 同时给出以锁定历史已提交版本，省略时由受管宿主解析唯一当前草案头。非受管调用不接受。',
      },
      draft_revision_id: {
        type: 'string',
        description: '受管成文可选：与 draft_resource_id 配套的已提交草案版本 ID。',
      },
      project_id: {
        type: 'string',
        description: '受管成文可选：目标项目 ID（project_<32 位小写十六进制>）；案件含多个项目时用于选定申请稿与图面返回校验的项目。非受管调用不接受。',
      },
      outputName: {
        type: 'string',
        required: true,
        description: '输出文件名主干（不含扩展名），如「②件_权利要求书与说明书」；不得含路径分隔符、`..` 或首尾空白。实际文件名按交付档派生：review 附「（待确认稿，非提交件）」，formal 附 .formal-<draftDigest>',
      },
      deliveryProfile: {
        type: 'string',
        enum: ['review', 'formal'] as const,
        description: '交付档：缺省 review（待确认稿，非提交件）；formal 需要 filing_review_ref 与 signing_receipt_ref（非受管还要求 draft 与 caseId），并通过严格预检、质量审核与摘要附图纸面字号下限',
      },
      signing_receipt_ref: {
        type: 'string',
        description: 'formal 签认 receipt 引用 `figure_review@<64 位摘要>`（record_figure_review scope=filing-formal 签发）；formal 必填，受管 formal 经作用域审批提供方校验',
      },
      caseId: {
        type: 'string',
        description: '案号。与插件配置 workbenchCaseRoot 一起选定案卷目录。未传 outputDir 时，成品写在该案卷目录的 04-撰写/。受管调用用它核对绑定案件。',
      },
      outputDir: {
        type: 'string',
        description: '可选显式输出目录（按工作目录解析；真实位置落在工作目录之外的路径会被拒绝）；受管调用不接受',
      },
      captionInImage: {
        type: 'array',
        items: { type: 'boolean' },
        description: '逐图来源声明：true 只表示图号已在图内，与 draft.figureFiles 等长。声明不能代替可见图号、绑定与最终图面复核；可见图号仍按期望图号与图序核验，位图与仅声明来源时记未评估。长度不一致会被拒绝。',
      },
      acceptance_ref: {
        type: 'string',
        description: '附图验收文件引用 `figure_acceptance@<64 位摘要>`；给出时按它重读 artifact 并重算附图证据，门禁档位由部署的 figureEvidenceGate 决定',
      },
      figure_number: {
        type: 'integer',
        description: '验收文件含多图记录时选定图号；单图可省略；受管调用不接受',
      },
      delivery_pdf: {
        type: 'string',
        description: '同时交付的 PDF 路径；必须与按交付档派生的成品同目录同主干（review 含「（待确认稿，非提交件）」，formal 含 .formal-<draftDigest>），给出时其摘要进入交付链与交付记录；受管调用不接受',
      },
      filing_review_ref: {
        type: 'string',
        description: '申请文件提交前审核 receipt 引用 `filing_review@<64 位摘要>`；给出时按引用重读并校验当前草案 digest 与案件一致性，结论展示在 filingReview',
      },
    },
    output: {
      schema: BUILD_OUTPUT_SCHEMA,
      render: (_args, value) => [
        {
          type: 'text',
          text: 'candidate' in value ? renderManagedBuildResult(value) : renderBuildResult(value),
        },
      ],
    },
    async execute(args, exec) {
      const draftResourceId = args.draft_resource_id
      const draftRevisionId = args.draft_revision_id
      if ((draftResourceId === undefined) !== (draftRevisionId === undefined)) {
        throw new PatentFilingError('draft_resource_id 与 draft_revision_id 必须同时给出', 'invalid_tool_input')
      }
      const projectId = args.project_id
      const managed = await options.managedHost?.()?.resolveManagedFilingScope(exec, {
        ...(args.caseId === undefined ? {} : { caseId: args.caseId }),
        ...(projectId === undefined ? {} : { projectId }),
        ...(draftResourceId === undefined || draftRevisionId === undefined
          ? {}
          : { draftRevision: { resourceId: draftResourceId, revisionId: draftRevisionId } }),
        request: args,
      })
      if (managed !== undefined) {
        if (args.draft !== undefined) {
          throw new PatentFilingError(
            '受管成文不接受内联 draft：草案必须来自已提交的受管专利成文草案资源版本，请省略 draft',
            'invalid_tool_input',
          )
        }
        if (args.outputDir !== undefined
          || args.delivery_pdf !== undefined
          || args.figure_number !== undefined) {
          throw new PatentFilingError(
            '受管成文不支持 outputDir、delivery_pdf 或 figure_number：成品写入受管案件对象存储',
            'invalid_tool_input',
          )
        }
        if (args.deliveryProfile !== 'formal' && args.signing_receipt_ref !== undefined) {
          throw new PatentFilingError(
            'review 受管成文不接受 signing_receipt_ref；正式签认仅用于 formal',
            'invalid_tool_input',
          )
        }
        const cwd = await callCwd(options, exec)
        const reviewOptions: ManagedFilingReviewOptions = {
          ...options, figureCapabilities: managed.figureCapabilities, inputChecks: managed.inputChecks,
        }
        return managedFilingToolOutput(await composeManagedFilingReview(
          managed.scope,
          {
            outputName: args.outputName,
            ...(args.deliveryProfile === undefined ? {} : { deliveryProfile: args.deliveryProfile }),
            ...(args.acceptance_ref === undefined ? {} : { acceptanceRef: args.acceptance_ref }),
            ...(args.captionInImage === undefined ? {} : { captionInImage: args.captionInImage }),
            ...(args.filing_review_ref === undefined ? {} : { filingReviewRef: args.filing_review_ref }),
            ...(args.signing_receipt_ref === undefined ? {} : { signingReceiptRef: args.signing_receipt_ref }),
          },
          reviewOptions,
          cwd,
          exec.signal,
        ))
      }
      if (draftResourceId !== undefined) {
        throw new PatentFilingError('draft_resource_id/draft_revision_id 仅用于受管案件成文；当前调用不是受管案件', 'invalid_tool_input')
      }
      if (projectId !== undefined) {
        throw new PatentFilingError('project_id 仅用于受管案件成文；当前调用不是受管案件', 'invalid_tool_input')
      }
      if (args.draft === undefined) throw new ToolArgsError(['missing required property "draft"'])
      const draft = validateSpecDraft(args.draft)
      const content = contentFromDraft(draft)
      const cwd = await callCwd(options, exec)
      return buildFiling(
        {
          content,
          draft,
          outputName: args.outputName,
          ...(args.deliveryProfile !== undefined ? { deliveryProfile: args.deliveryProfile } : {}),
          ...(args.caseId !== undefined ? { caseId: args.caseId } : {}),
          ...(args.outputDir !== undefined ? { outputDir: args.outputDir } : {}),
          ...(args.captionInImage !== undefined ? { captionInImage: args.captionInImage } : {}),
          ...(args.acceptance_ref !== undefined ? { acceptanceRef: args.acceptance_ref } : {}),
          ...(args.figure_number !== undefined ? { figureNumber: args.figure_number } : {}),
          ...(args.delivery_pdf !== undefined ? { deliveryPdf: args.delivery_pdf } : {}),
          ...(args.filing_review_ref !== undefined ? { filingReviewRef: args.filing_review_ref } : {}),
          ...(args.signing_receipt_ref !== undefined ? { signingReceiptRef: args.signing_receipt_ref } : {}),
        },
        options,
        cwd,
        exec.signal,
      )
    },
  })
}
