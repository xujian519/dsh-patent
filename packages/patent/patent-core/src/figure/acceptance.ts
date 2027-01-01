/**
 * 附图验收文件的纯类型。
 *
 * `figure-acceptance.json` 按图记录检查结果、artifact 引用与人工复核状态，并汇总
 * 案件级检查。验收记录不是权威：成文前必须按 `artifactRef` 重读 artifact、重算
 * 检查与哈希。`recordDigest` 对排除自身字段的 canonical JSON 计算。
 * @module @deepseek-ai/dsh-patent-core/figure/acceptance
 */

import type { PatentType } from '../claim-draft/index.ts'
import type {
  AnnotationId,
  CaseId,
  ComponentId,
  EvidenceRef,
  FigureContentIdentity,
  RelationId,
  ViewId,
} from './pdir.ts'
import type { FigureCheckReport, FigureCheckStatus } from './status.ts'
import { contentDigest, recordDigest } from './digest.ts'

/** 单图检查名；全部结果都进入验收记录。 */
export type FigureCheckName =
  | 'renderCheck'
  | 'annotationCheck'
  | 'analysisComparison'
  | 'reproducibilityCheck'
  | 'evidenceCheck'

/** 案件级检查名。 */
export type CaseCheckName = 'setConsistency' | 'claimReferenceCheck' | 'claimRelationCheck'

/** 案级检查使用的权项关系声明。 */
export type CaseClaimRelationBinding = {
  /** 源部件标号。 */
  readonly source: string
  /** 目标部件标号。 */
  readonly target: string
  /** 关系类型（权威词汇或旧别名）。 */
  readonly kind: string
  /** 关系方向；缺省按关系类型取默认方向。 */
  readonly direction?: 'directed' | 'undirected'
}

/** 案级检查使用的权项特征到图面标号的绑定。 */
export type CaseClaimBinding = {
  /** 权利要求标识（如 `claim_1`）。 */
  readonly claimId: string
  /** 技术特征原文。 */
  readonly feature: string
  /** 该特征对应的附图标记号。 */
  readonly refNumbers: readonly string[]
  /** 指定图号时只在该图核对；缺省跨图核对。 */
  readonly figureNumber?: number
  /** 该特征声明的图内关系；给出时另行检查关系是否存在。 */
  readonly relation?: CaseClaimRelationBinding
  /** 该绑定只承载权项关系声明；为 true 时不计入技术特征与标号引用绑定数。 */
  readonly relationOnly?: true
}

/** 一条证据的确定性来源检查与人工语义确认结果。 */
export type EvidenceAssessment = {
  /** 对排除 `confirmationReceiptRef` 的 canonical EvidenceRef 计算的完整 SHA-256。 */
  readonly evidenceDigest: string
  /** 来源内容可读、摘要一致、quote 逐字存在且定位可解析。 */
  readonly sourceIntegrity: 'passed' | 'failed' | 'not_assessed'
  /** 审批通道对“原文是否支持该对象”的结论。 */
  readonly semanticSupport: 'approved' | 'rejected' | 'pending' | 'not_assessed'
  /** 覆盖同一 `caseId + evidenceDigest` 的 `evidence-confirmation` receipt。 */
  readonly approvalReceiptRef?: string
}

/** 证据检查针对的对象；逐对象保存，不能只留聚合状态。 */
export type EvidenceObject =
  | { readonly kind: 'component'; readonly id: ComponentId }
  | { readonly kind: 'relation'; readonly id: RelationId }
  | { readonly kind: 'annotation'; readonly id: AnnotationId }
  | { readonly kind: 'view'; readonly id: ViewId }

/** 一个对象的逐条证据评估。 */
export type EvidenceObjectAssessment = {
  readonly object: EvidenceObject
  readonly assessments: readonly EvidenceAssessment[]
}

/**
 * 计算一条证据的 `evidenceDigest`。
 *
 * 摘要排除 `confirmationReceiptRef`，避免确认回执与证据摘要互相引用；
 * `evidence-confirmation` receipt 绑定同一 `caseId + evidenceDigest`。
 * @param evidence - 待摘要的逐对象证据。
 * @returns 64 位十六进制摘要。
 * @throws CanonicalJsonError 证据含 JSON 不可表示的值。
 */
export function evidenceDigest(evidence: EvidenceRef): string {
  return contentDigest(evidence, { exclude: ['confirmationReceiptRef'] })
}

/** 证据检查报告：聚合报告加逐对象明细。 */
export type EvidenceCheckReport = FigureCheckReport & {
  readonly objects: readonly EvidenceObjectAssessment[]
}

/** 逐条标注的几何检查结果；字段与总方案 §8.4 的验收记录对齐。 */
export type AnnotationCheckEntry = {
  /** 标号、引线与辅助文字共享的组 id。 */
  readonly groupId: string
  readonly annotationId: AnnotationId
  /** 图面标号；没有标号的文字注解省略。 */
  readonly numeral?: string
  readonly viewId?: ViewId
  readonly componentId?: ComponentId
  readonly anchorId?: string
  /** 引线端点是否落在声明目标部件上；无部件目标时为 `not_applicable`。 */
  readonly targetOwnership: 'passed' | 'failed' | 'not_assessed' | 'not_applicable'
  /** 目标锚点的逐视图可见性；没有锚点证据时为 `not_assessed`。 */
  readonly targetVisibility: 'visible' | 'occluded' | 'not_assessed' | 'not_applicable'
  /** 源图毫米下的引线到标号文字框净距；当前几何不含字号，未量测时省略。 */
  readonly measuredSourceGapMm?: number
  readonly pageScale?: number
  readonly measuredPaperGapMm?: number
  readonly anchorSource?: 'explicit' | 'auto'
  readonly status: FigureCheckStatus
}

/** 标注检查报告：聚合报告加逐条标注明细，便于成文前定位。 */
export type AnnotationCheckReport = FigureCheckReport & {
  readonly annotations?: readonly AnnotationCheckEntry[]
}

/** 单图全部检查；未执行的检查写 `not_assessed`，不得省略。 */
export type FigureChecks = {
  readonly renderCheck: FigureCheckReport
  readonly annotationCheck: AnnotationCheckReport
  readonly analysisComparison: FigureCheckReport
  readonly reproducibilityCheck: FigureCheckReport
  readonly evidenceCheck: EvidenceCheckReport
  /**
   * 交付复核结论（照片、横向、边框、用语）；缺省表示本次写盘没有交付复核证据。
   * 旧记录没有该字段，读取方按「未评估」理解，不得当成通过。
   */
  readonly deliveryReview?: FigureCheckReport
  /**
   * 形式合规结论（色彩策略、图号、字高、摘要附图缩放）；缺省表示本次写盘没有
   * 合规证据。旧记录没有该字段，读取方按「未评估」理解。
   */
  readonly compliance?: FigureCheckReport
}

/** 图证据等级：`pdir` 为完整五项检查，`basic` 为受控基础证据链，`draft` 为草稿定稿交付证据链（渲染复核、交付复核与形式合规）。 */
export type FigureEvidenceGrade = 'pdir' | 'basic' | 'draft'

/** 交付复核目标法域。 */
export type FigureReviewOffice = 'cnipa' | 'pct' | 'uspto'

/**
 * 验收写盘时使用的复核判据；缺省字段按工具缺省口径重算。
 *
 * 记录这些判据并在成文复核中复用同一组值，使 `basic` 检查能够按写盘口径重算。
 */
export type FigureReviewCriteria = {
  readonly render?: {
    /** 文字与图线净距（毫米）；缺省为工具默认值。 */
    readonly textClearanceMm?: number
    /** 字高下限（毫米）；缺省不判该判据。 */
    readonly minFontMm?: number
    /** 源图标号净距目标（毫米）；缺省不判该判据。 */
    readonly labelGapMm?: number
    /** 源图标号净距容差（毫米）；与 `labelGapMm` 同时使用。 */
    readonly labelGapToleranceMm?: number
  }
  readonly delivery?: {
    /** 目标法域；缺省按中国口径。 */
    readonly office?: FigureReviewOffice
    /** 申请类型；缺省按发明口径。 */
    readonly patentType?: PatentType
  }
}

/** 逐图验收记录的公共字段。 */
type FigureAcceptanceRecordBase = {
  readonly scope: 'figure'
  /** 对排除本字段后的 canonical JSON 计算的完整 SHA-256。 */
  readonly recordDigest: string
  /** 同一图的前一版本记录摘要；首次记录省略。 */
  readonly parentRecordDigest?: string
  /** 产出该文件的工具；只用于展示，不构成真实性证明。 */
  readonly generatedBy: { readonly tool: string; readonly version: string }
  /** `drawing_artifact@<完整 64 位 sha256>`，唯一指向 artifact。 */
  readonly artifactRef: string
  readonly artifactDigest: string
  /** 申请类型；v2 记录取自 artifact 的 PDIR，旧记录缺省。 */
  readonly applicationType?: PatentType
  /** 单图内容、来源与用途标识；旧记录缺省。 */
  readonly content?: FigureContentIdentity
  readonly checks: FigureChecks
  readonly manualReview: {
    readonly status: 'pending' | 'approved' | 'rejected'
    readonly approvalReceiptRef?: string
    readonly note?: string
  }
  /** 验收写盘时使用的复核判据；旧记录没有该字段。 */
  readonly reviewCriteria?: FigureReviewCriteria
}

/** 版本 1 的逐图验收记录；没有证据等级。 */
export type FigureAcceptanceRecordV1 = FigureAcceptanceRecordBase & {
  readonly version: 1
}

/** 版本 2 的逐图验收记录；必须显式给出证据等级。 */
export type FigureAcceptanceRecordV2 = FigureAcceptanceRecordBase & {
  readonly version: 2
  readonly evidenceGrade: FigureEvidenceGrade
}

/** 一张附图的验收记录。 */
export type FigureAcceptanceRecord = FigureAcceptanceRecordV1 | FigureAcceptanceRecordV2

/** 案件级汇总记录的公共字段。 */
type CaseAcceptanceRecordBase = {
  readonly scope: 'case'
  readonly caseId: CaseId
  readonly figures: readonly {
    readonly figureNumber: number
    readonly artifactDigest: string
    readonly recordDigest: string
  }[]
  readonly checks: Readonly<Record<CaseCheckName, FigureCheckReport>>
  readonly summary: string
  /** 案级权项绑定的持久化输入；缺省表示写盘时没有权项正文，案级权项检查按未评估处理。 */
  readonly claimBindings?: readonly CaseClaimBinding[]
}

/** 版本 1 的案件汇总记录。 */
export type CaseAcceptanceRecordV1 = CaseAcceptanceRecordBase & {
  readonly version: 1
}

/** 版本 2 的案件汇总记录。 */
export type CaseAcceptanceRecordV2 = CaseAcceptanceRecordBase & {
  readonly version: 2
}

/** 案件级汇总记录。 */
export type CaseAcceptanceRecord = CaseAcceptanceRecordV1 | CaseAcceptanceRecordV2

/** 验收文件的公共字段。 */
type FigureAcceptanceFileBase = {
  /** 对排除本字段、包含 `parentRecordDigest` 的 canonical JSON 计算的完整 SHA-256。 */
  readonly recordDigest: string
  readonly parentRecordDigest?: string
  readonly generatedBy: { readonly tool: string; readonly version: string }
}

/** 版本 1 的验收文件。 */
export type FigureAcceptanceFileV1 = FigureAcceptanceFileBase & {
  readonly version: 1
  readonly figures: readonly FigureAcceptanceRecordV1[]
  readonly case: CaseAcceptanceRecordV1
}

/** 版本 2 的验收文件。 */
export type FigureAcceptanceFileV2 = FigureAcceptanceFileBase & {
  readonly version: 2
  readonly figures: readonly FigureAcceptanceRecordV2[]
  readonly case: CaseAcceptanceRecordV2
}

/** `figure-acceptance.json` 的根对象。 */
export type FigureAcceptanceFile = FigureAcceptanceFileV1 | FigureAcceptanceFileV2

/** 已发布的验收文件版本。 */
export type FigureAcceptanceVersion = FigureAcceptanceFile['version']

/** 验收文件版本或形状不可用。 */
export class FigureAcceptanceError extends Error {
  /** 稳定错误分类。 */
  readonly code: 'unknown-version'

  /**
   * @param message - 面向调用方的具体原因。
   */
  constructor(message: string) {
    super(message)
    this.name = 'FigureAcceptanceError'
    this.code = 'unknown-version'
  }
}

/**
 * 读取验收文件版本号；未知版本直接拒绝。
 * @param value - 已解析的 JSON 对象。
 * @returns 已发布的版本号。
 * @throws FigureAcceptanceError 版本缺失或未发布。
 */
export function readFigureAcceptanceVersion(value: { readonly version?: unknown }): FigureAcceptanceVersion {
  if (value.version === 1 || value.version === 2) return value.version
  throw new FigureAcceptanceError(
    `不支持的附图验收文件版本 ${String(value.version)}；只接受 1 或 2`,
  )
}

/**
 * 读取图记录声明的证据等级。
 *
 * v2 记录返回自身 `evidenceGrade`；v1 记录没有等级，返回 undefined，调用方只按
 * pdir 路由并在完整 PDIR 校验通过后才可把它报告为 pdir，缺失等级不会降级成 basic。
 * @param record - 已通过版本与形状校验的图记录。
 * @returns 声明的等级；v1 记录为 undefined。
 */
export function figureAcceptanceEvidenceGrade(record: FigureAcceptanceRecord): FigureEvidenceGrade | undefined {
  return record.version === 2 ? record.evidenceGrade : undefined
}

/** 验收文件内容或摘要不一致。 */
export class FigureAcceptanceRecordError extends Error {
  /** 稳定错误分类。 */
  readonly code: 'shape-invalid' | 'digest-mismatch' | 'unknown-version' | 'chain-mismatch'

  /**
   * @param code - 稳定错误分类。
   * @param message - 面向调用方的具体原因。
   */
  constructor(code: FigureAcceptanceRecordError['code'], message: string) {
    super(message)
    this.name = 'FigureAcceptanceRecordError'
    this.code = code
  }
}

/**
 * 校验验收文件的版本、摘要与 artifact 引用格式。
 * @param file - 已解析的验收文件。
 * @throws FigureAcceptanceRecordError 版本未发布、摘要不符或引用不是完整 64 位摘要。
 */
export function assertFigureAcceptanceFile(file: FigureAcceptanceFile): void {
  assertFigureAcceptanceShape(file)
  readFigureAcceptanceVersion(file)
  if (recordDigest(file) !== file.recordDigest) {
    throw new FigureAcceptanceRecordError('digest-mismatch', 'figure-acceptance.json 的 recordDigest 与内容不符')
  }
  const recordsByDigest = new Map<string, FigureAcceptanceRecord>()
  for (const record of file.figures) {
    if (!/^drawing_artifact@[0-9a-f]{64}$/.test(record.artifactRef)) {
      throw new FigureAcceptanceRecordError(
        'shape-invalid',
        `验收记录的 artifactRef 必须是完整 64 位摘要：${record.artifactRef}`,
      )
    }
    if (recordDigest(record) !== record.recordDigest) {
      throw new FigureAcceptanceRecordError(
        'digest-mismatch',
        `验收记录 ${record.artifactRef} 的 recordDigest 与内容不符`,
      )
    }
    if (recordsByDigest.has(record.recordDigest)) {
      throw new FigureAcceptanceRecordError(
        'shape-invalid',
        `验收记录摘要重复：${record.recordDigest}`,
      )
    }
    recordsByDigest.set(record.recordDigest, record)
  }
  assertCaseFigureSummaries(file, recordsByDigest)
}

/**
 * Verify the case-level figure summary is a one-to-one, digest-consistent index
 * of the figure records: unique figure numbers and record digests, no missing or
 * extra summary rows, and matching artifact digests.
 * @param file - Parsed acceptance file.
 * @param recordsByDigest - Figure records keyed by their record digest.
 * @throws FigureAcceptanceRecordError when the summary disagrees with the figure records.
 */
function assertCaseFigureSummaries(
  file: FigureAcceptanceFile,
  recordsByDigest: ReadonlyMap<string, FigureAcceptanceRecord>,
): void {
  if (file.case.figures.length !== file.figures.length) {
    throw new FigureAcceptanceRecordError(
      'shape-invalid',
      `case.figures 与 figures 数量不一致：${String(file.case.figures.length)} 对 ${String(file.figures.length)}`,
    )
  }
  const recordDigests = new Set<string>()
  const figureNumbers = new Set<number>()
  for (const [index, entry] of file.case.figures.entries()) {
    if (!Number.isSafeInteger(entry.figureNumber) || entry.figureNumber <= 0) {
      throw new FigureAcceptanceRecordError(
        'shape-invalid',
        `case.figures[${String(index)}].figureNumber 必须是正整数`,
      )
    }
    if (figureNumbers.has(entry.figureNumber)) {
      throw new FigureAcceptanceRecordError(
        'shape-invalid',
        `case.figures figureNumber 重复：${String(entry.figureNumber)}`,
      )
    }
    figureNumbers.add(entry.figureNumber)
    if (recordDigests.has(entry.recordDigest)) {
      throw new FigureAcceptanceRecordError(
        'shape-invalid',
        `case.figures recordDigest 重复：${entry.recordDigest}`,
      )
    }
    recordDigests.add(entry.recordDigest)
    const record = recordsByDigest.get(entry.recordDigest)
    if (record === undefined) {
      throw new FigureAcceptanceRecordError(
        'shape-invalid',
        `case.figures 引用了不存在的验收记录 ${entry.recordDigest}`,
      )
    }
    if (entry.artifactDigest !== record.artifactDigest) {
      throw new FigureAcceptanceRecordError(
        'digest-mismatch',
        `case.figures 图 ${String(entry.figureNumber)} 的 artifactDigest 与验收记录不一致`,
      )
    }
  }
}

/**
 * 校验验收文件的容器字段，避免缺字段时把形状错误变成 TypeError。
 * @param value - 已解析的 JSON 对象。
 * @throws FigureAcceptanceRecordError 顶层、图记录或案件汇总不是对象或数组。
 */
function assertFigureAcceptanceShape(value: unknown): void {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new FigureAcceptanceRecordError('shape-invalid', 'figure-acceptance.json 必须是 JSON 对象')
  }
  const record = value as Record<string, unknown>
  const version = record['version']
  const figures = record['figures']
  if (!Array.isArray(figures)) {
    throw new FigureAcceptanceRecordError('shape-invalid', 'figure-acceptance.json 的 figures 必须是数组')
  }
  for (const [index, entry] of figures.entries()) {
    const where = `figures[${String(index)}]`
    assertFigureRecordShape(entry, where)
    const figureRecord = entry as Record<string, unknown>
    assertReviewCriteriaShape(figureRecord['reviewCriteria'], `${where}.reviewCriteria`)
    assertApplicationTypeField(figureRecord['applicationType'], `${where}.applicationType`)
    assertFigureContentField(figureRecord['content'], `${where}.content`)
    if (version === 1 || version === 2) {
      if (figureRecord['version'] !== version) {
        throw new FigureAcceptanceRecordError(
          'shape-invalid',
          `${where}.version 必须是 ${String(version)}，收到 ${String(figureRecord['version'])}`,
        )
      }
      if (version === 2
        && figureRecord['evidenceGrade'] !== 'pdir'
        && figureRecord['evidenceGrade'] !== 'basic'
        && figureRecord['evidenceGrade'] !== 'draft') {
        throw new FigureAcceptanceRecordError(
          'shape-invalid',
          `${where}.evidenceGrade 必须是 pdir、basic 或 draft`,
        )
      }
    }
  }
  const acceptanceCase = record['case']
  if (typeof acceptanceCase !== 'object' || acceptanceCase === null || Array.isArray(acceptanceCase)) {
    throw new FigureAcceptanceRecordError('shape-invalid', 'figure-acceptance.json 的 case 必须是对象')
  }
  const caseRecord = acceptanceCase as Record<string, unknown>
  const caseFigures = caseRecord['figures']
  if (!Array.isArray(caseFigures)) {
    throw new FigureAcceptanceRecordError('shape-invalid', 'figure-acceptance.json 的 case.figures 必须是数组')
  }
  for (const [index, entry] of caseFigures.entries()) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      throw new FigureAcceptanceRecordError('shape-invalid', `case.figures[${String(index)}] 必须是对象`)
    }
    const summary = entry as Record<string, unknown>
    if (typeof summary['figureNumber'] !== 'number' || typeof summary['recordDigest'] !== 'string') {
      throw new FigureAcceptanceRecordError(
        'shape-invalid',
        `case.figures[${String(index)}] 必须含 figureNumber 与 recordDigest`,
      )
    }
  }
  if ((version === 1 || version === 2) && caseRecord['version'] !== version) {
    throw new FigureAcceptanceRecordError(
      'shape-invalid',
      `验收文件 version ${String(version)} 与 case.version ${String(caseRecord['version'])} 不一致`,
    )
  }
}

/**
 * 校验可选的复核判据字段。
 * @param value - 已解析的 `reviewCriteria` 值。
 * @param where - 面向消息的位置。
 * @throws FigureAcceptanceRecordError 对象、数值、法域或申请类型不合法。
 */
function assertReviewCriteriaShape(value: unknown, where: string): void {
  if (value === undefined) return
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new FigureAcceptanceRecordError('shape-invalid', `${where} 必须是对象`)
  }
  const criteria = value as Record<string, unknown>
  const render = criteria['render']
  if (render !== undefined) {
    if (typeof render !== 'object' || render === null || Array.isArray(render)) {
      throw new FigureAcceptanceRecordError('shape-invalid', `${where}.render 必须是对象`)
    }
    const renderRecord = render as Record<string, unknown>
    const textClearance = renderRecord['textClearanceMm']
    if (textClearance !== undefined
      && (typeof textClearance !== 'number' || !Number.isFinite(textClearance) || textClearance < 0)) {
      throw new FigureAcceptanceRecordError(
        'shape-invalid',
        `${where}.render.textClearanceMm 必须是非负有限数字`,
      )
    }
    const minFont = renderRecord['minFontMm']
    if (minFont !== undefined
      && (typeof minFont !== 'number' || !Number.isFinite(minFont) || minFont <= 0)) {
      throw new FigureAcceptanceRecordError(
        'shape-invalid',
        `${where}.render.minFontMm 必须是正有限数字`,
      )
    }
    const labelGap = renderRecord['labelGapMm']
    if (labelGap !== undefined
      && (typeof labelGap !== 'number' || !Number.isFinite(labelGap) || labelGap <= 0)) {
      throw new FigureAcceptanceRecordError(
        'shape-invalid',
        `${where}.render.labelGapMm 必须是正有限数字`,
      )
    }
    const labelTolerance = renderRecord['labelGapToleranceMm']
    if (labelTolerance !== undefined
      && (typeof labelTolerance !== 'number' || !Number.isFinite(labelTolerance) || labelTolerance < 0)) {
      throw new FigureAcceptanceRecordError(
        'shape-invalid',
        `${where}.render.labelGapToleranceMm 必须是非负有限数字`,
      )
    }
  }
  const delivery = criteria['delivery']
  if (delivery !== undefined) {
    if (typeof delivery !== 'object' || delivery === null || Array.isArray(delivery)) {
      throw new FigureAcceptanceRecordError('shape-invalid', `${where}.delivery 必须是对象`)
    }
    const deliveryRecord = delivery as Record<string, unknown>
    const office = deliveryRecord['office']
    if (office !== undefined && office !== 'cnipa' && office !== 'pct' && office !== 'uspto') {
      throw new FigureAcceptanceRecordError('shape-invalid', `${where}.delivery.office 非法：${JSON.stringify(office)}`)
    }
    const patentType = deliveryRecord['patentType']
    if (patentType !== undefined && patentType !== 'invention' && patentType !== 'utility_model') {
      throw new FigureAcceptanceRecordError(
        'shape-invalid',
        `${where}.delivery.patentType 非法：${JSON.stringify(patentType)}`,
      )
    }
  }
}

/** 内容类别词表；与 `FigureContentKind` 保持同步。 */
const FIGURE_CONTENT_KINDS: ReadonlySet<string> = new Set([
  'structure', 'circuit', 'effect', 'process', 'schematic', 'appearance', 'unknown',
])

/** 来源类别词表；位图容器与照片分开登记。 */
const FIGURE_SOURCE_KINDS: ReadonlySet<string> = new Set([
  'cad-model', 'vector', 'line-art', 'raster-container', 'photo', 'unknown',
])

/**
 * 校验可选的申请类型字段。
 * @param value - 待校验值。
 * @param where - 面向消息的位置。
 * @throws FigureAcceptanceRecordError 不是 invention/utility_model 时。
 */
function assertApplicationTypeField(value: unknown, where: string): void {
  if (value === undefined) return
  if (value !== 'invention' && value !== 'utility_model') {
    throw new FigureAcceptanceRecordError(
      'shape-invalid',
      `${where} 非法：${JSON.stringify(value)}；只接受 invention 或 utility_model`,
    )
  }
}

/**
 * 校验可选的内容、来源与用途字段。
 * @param value - 待校验值。
 * @param where - 面向消息的位置。
 * @throws FigureAcceptanceRecordError 内容、来源或用途不合法时。
 */
function assertFigureContentField(value: unknown, where: string): void {
  if (value === undefined) return
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new FigureAcceptanceRecordError('shape-invalid', `${where} 必须是对象`)
  }
  const record = value as Record<string, unknown>
  const content = record['content']
  if (typeof content !== 'string' || !FIGURE_CONTENT_KINDS.has(content)) {
    throw new FigureAcceptanceRecordError('shape-invalid', `${where}.content 非法：${JSON.stringify(content)}`)
  }
  const source = record['source']
  if (typeof source !== 'string' || !FIGURE_SOURCE_KINDS.has(source)) {
    throw new FigureAcceptanceRecordError('shape-invalid', `${where}.source 非法：${JSON.stringify(source)}`)
  }
  if (typeof record['purpose'] !== 'string' || record['purpose'].trim() === '') {
    throw new FigureAcceptanceRecordError('shape-invalid', `${where}.purpose 必须是非空字符串`)
  }
  if (record['photoExceptionConfirmed'] !== undefined && typeof record['photoExceptionConfirmed'] !== 'boolean') {
    throw new FigureAcceptanceRecordError('shape-invalid', `${where}.photoExceptionConfirmed 必须是布尔值`)
  }
}

/**
 * 校验一条图记录的必需字段。
 * @param entry - 候选项。
 * @param where - 面向消息的位置。
 * @throws FigureAcceptanceRecordError 不是对象或缺少 artifactRef/recordDigest。
 */
function assertFigureRecordShape(entry: unknown, where: string): void {
  if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
    throw new FigureAcceptanceRecordError('shape-invalid', `${where} 必须是对象`)
  }
  const record = entry as Record<string, unknown>
  if (typeof record['artifactRef'] !== 'string' || typeof record['recordDigest'] !== 'string') {
    throw new FigureAcceptanceRecordError(
      'shape-invalid',
      `${where} 必须含 artifactRef 与 recordDigest`,
    )
  }
}

/**
 * 校验相邻两版验收文件的追加关系。
 *
 * 子文件的 `parentRecordDigest` 必须等于父文件摘要；每条带 `parentRecordDigest`
 * 的图记录必须在父文件里找到同图号、同摘要的前一记录。新文件指向新 artifact，
 * 父文件与父记录保持不变。只校验相邻两版；多级链由调用方逐对调用。
 * @param parent - 上一版验收文件。
 * @param child - 指向它的下一版验收文件。
 * @throws FigureAcceptanceRecordError 任一文件的摘要或引用无效，或父子关系不成立。
 */
export function assertFigureAcceptanceChain(parent: FigureAcceptanceFile, child: FigureAcceptanceFile): void {
  assertFigureAcceptanceFile(parent)
  assertFigureAcceptanceFile(child)
  if (child.parentRecordDigest !== parent.recordDigest) {
    throw new FigureAcceptanceRecordError(
      'chain-mismatch',
      `验收文件的 parentRecordDigest ${String(child.parentRecordDigest)} 与上一版 ${parent.recordDigest} 不符`,
    )
  }
  if (parent.case.caseId !== child.case.caseId) {
    throw new FigureAcceptanceRecordError(
      'chain-mismatch',
      `验收文件追加到另一案件：${parent.case.caseId} → ${child.case.caseId}`,
    )
  }
  const parentRecords = new Set(parent.figures.map(record => record.recordDigest))
  const previousFigures = new Map(
    parent.case.figures.map(entry => [entry.recordDigest, entry.figureNumber]),
  )
  const childFigures = new Map(
    child.case.figures.map(entry => [entry.recordDigest, entry.figureNumber]),
  )
  const parentFigureNumbers = new Map(
    parent.case.figures.map(entry => [entry.figureNumber, entry.recordDigest]),
  )
  for (const record of child.figures) {
    // 原样带入的记录仍指向前几版的记录，只有本版改写的记录才需要指向直接父记录。
    if (parentRecords.has(record.recordDigest)) continue
    const figureNumber = childFigures.get(record.recordDigest)
    if (record.parentRecordDigest === undefined) {
      if (figureNumber === undefined || parentFigureNumbers.has(figureNumber)) {
        throw new FigureAcceptanceRecordError(
          'chain-mismatch',
          `记录 ${record.recordDigest} 缺少 parentRecordDigest，且不是新增图号`,
        )
      }
      continue
    }
    const previousFigure = previousFigures.get(record.parentRecordDigest)
    if (previousFigure === undefined || previousFigure !== figureNumber) {
      throw new FigureAcceptanceRecordError(
        'chain-mismatch',
        `记录 ${record.recordDigest} 的 parentRecordDigest ${record.parentRecordDigest} 未指向上一版的同一图号`,
      )
    }
  }
  for (const [figureNumber, parentDigest] of parentFigureNumbers) {
    const childEntry = child.case.figures.find(entry => entry.figureNumber === figureNumber)
    if (childEntry === undefined) {
      throw new FigureAcceptanceRecordError(
        'chain-mismatch',
        `子文件缺少上一版已有图 ${String(figureNumber)} 的记录`,
      )
    }
    if (childEntry.recordDigest === parentDigest) continue
    const updated = child.figures.find(record => record.recordDigest === childEntry.recordDigest)
    if (updated === undefined || updated.parentRecordDigest !== parentDigest) {
      throw new FigureAcceptanceRecordError(
        'chain-mismatch',
        `图 ${String(figureNumber)} 的新记录未指向上一版记录 ${parentDigest}`,
      )
    }
  }
}

/**
 * 解析并校验验收文件 JSON。
 * @param text - `figure-acceptance.json` 正文。
 * @returns 已校验的验收文件。
 * @throws FigureAcceptanceRecordError JSON 非法、版本未发布或摘要不符。
 */
export function parseFigureAcceptanceJson(text: string): FigureAcceptanceFile {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new FigureAcceptanceRecordError('shape-invalid', 'figure-acceptance.json 不是合法 JSON')
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new FigureAcceptanceRecordError('shape-invalid', 'figure-acceptance.json 必须是 JSON 对象')
  }
  try {
    readFigureAcceptanceVersion(parsed)
  } catch (error) {
    /* v8 ignore if -- readFigureAcceptanceVersion 只抛 FigureAcceptanceError；其余是运行时缺陷 */
    if (!(error instanceof FigureAcceptanceError)) throw error
    throw new FigureAcceptanceRecordError('unknown-version', error.message)
  }
  const file = parsed as FigureAcceptanceFile
  assertFigureAcceptanceFile(file)
  return file
}
