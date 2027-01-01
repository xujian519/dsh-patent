/**
 * `FigureVerification` 的提供方：从可重读输入与 artifact 重算检查。
 *
 * 验收记录不是权威。v1 legacy 重读规范化旧输入，重算渲染检查与
 * `legacySemanticDigest`；v2 PDIR 重算三份语义摘要、渲染检查（取
 * `supportingEvidence` 中与交付链哈希一致的 SVG）、标注几何（读
 * `geometryContent` 的 PDIR-G）、分析比对与逐对象证据来源完整性。输入不足的
 * 检查写 `not_assessed`，记录若声称已通过即判定不一致。成文消费方据此拒绝换图、
 * 改字节或手写状态。
 * @module @deepseek-ai/dsh-patent-tools/figure/verification
 */

import { readFile } from 'node:fs/promises'
import {
  canonicalJson,
  FigureCapabilityError,
  isNotMeasuredOnlyReport,
  legacySemanticDigest,
  sha256Hex,
} from '@deepseek-ai/dsh-patent-core'
import { resolveConfinedPath } from '@deepseek-ai/dsh-patent-core-host'
import type {
  ApprovalReceiptVerifier,
  DrawingArtifact,
  FigureAcceptanceRecord,
  FigureCheckReport,
  FigureChecks,
  FigureCheckName,
  FigureVerification,
  FigureVerificationIssue,
  FigureVerificationRequest,
  FigureVerificationResult,
  FigureReviewCriteria,
  LegacyDrawingArtifact,
  SourceContentRef,
  VersionedDrawingArtifact,
} from '@deepseek-ai/dsh-patent-core'
import { ArtifactError, getArtifact } from '@deepseek-ai/dsh-patent-workflow/artifacts'
import { buildFigureFormChecks, buildLegacyFigureChecks } from './acceptance.ts'
import { draftComplianceReport, parseDraftFigureFacts } from './draft-evidence.ts'
import type { DraftFigureFacts } from './draft-evidence.ts'
import { checkFigureDelivery } from './delivery-review.ts'
import type { DeliveryReviewOptions } from './delivery-review.ts'
import { buildPdirFigureChecks, readPdirCheckedSvg, type FigureSourceReader } from './pdir-checks.ts'
import { checkFigureRendering } from './render-check.ts'

/** 内容寻址存储中的 artifact 引用；其余引用按案卷内文件读取。 */
const STORE_REF_PATTERN = /^drawing_artifact@[0-9a-f]{64}$/

/** 五项检查的固定顺序；比对与展示共用。 */
const CHECK_NAMES: readonly FigureCheckName[] = [
  'renderCheck',
  'annotationCheck',
  'analysisComparison',
  'reproducibilityCheck',
  'evidenceCheck',
]

/** legacy 旧输入的可重读字段；未知字段不参与重算。 */
export type LegacyFigureInput = {
  /** 生成时参与渲染检查的最终 SVG；缺省表示该图没有可重算的渲染输入。 */
  readonly svg?: string
  /** 已提交标号分配；与 `legacySemanticDigest` 的计算输入一致。 */
  readonly numerals?: readonly { readonly componentId: string; readonly numeral: string }[]
  /** 生成时使用的标号净距（毫米）。 */
  readonly textClearanceMm?: number
  /** 生成时使用的字高下限（毫米）。 */
  readonly minFontMm?: number
  /** 草稿定稿交付页的图面事实；存在时该输入由 `finalize_patent_figure` 写出。 */
  readonly draftFacts?: DraftFigureFacts
}

/** 复核提供方的部署配置；只影响渲染复核判据。 */
export type FigureVerificationOptions = {
  /** 部署内控的字高下限（毫米，Config.figureMinFontMm）；缺省不判该判据。 */
  readonly minFontMm?: number
  /**
   * 审批校验能力；给出时 v2 证据检查会校验 `semanticConfirmation` 的 receipt。
   * 缺省时证据检查保持 `not_assessed`，正式门禁据此拒绝。
   */
  readonly approvals?: ApprovalReceiptVerifier
  /** Managed source reader replacing case-dir reads for artifact and legacy inputs. */
  readonly readSource?: FigureSourceReader
}

/**
 * 创建 v1/v2 的成文复核提供方。
 *
 * 提供方不持有案件状态；每次调用按 `caseDir` 与 artifact 引用读取并重算。
 * @param options - 部署内控判据；必须与验收写盘使用的值一致。
 * @returns 可供 `patent-filing` 注入的 `FigureVerification`。
 */
export function createFigureVerification(options: FigureVerificationOptions = {}): FigureVerification {
  return {
    async verify(request: FigureVerificationRequest): Promise<FigureVerificationResult> {
      const criteria = request.record.reviewCriteria
      const applicationTypeIssue = applicationTypeMismatchIssue(request.artifact, request.record)
      if (request.record.version === 2 && request.record.evidenceGrade === 'draft') {
        const checks = await verifyDraft(
          request.caseDir,
          request.artifact,
          criteria,
          options,
          deliveryReviewed(request.record),
          request.record,
        )
        return compareDraftChecks(request.record.checks, checks)
      }
      if (request.record.version === 2 && request.record.evidenceGrade === 'basic') {
        const checks = await verifyBasic(
          request.caseDir,
          request.artifact,
          criteria,
          options,
          deliveryReviewed(request.record),
          request.record,
        )
        const compared = compareBasicChecks(request.record.checks, checks)
        return applicationTypeIssue === undefined
          ? compared
          : { ...compared, consistent: false, issues: [...compared.issues, applicationTypeIssue] }
      }
      const checks = request.artifact.version === 1
        ? await verifyLegacy(request.caseDir, request.artifact, options.readSource)
        : await verifyPdir(request.caseDir, request.artifact, pdirOptionsFor(criteria, options))
      if (request.artifact.version === 2
        && (request.record.checks.deliveryReview !== undefined || request.record.checks.compliance !== undefined)) {
        const svg = await readPdirCheckedSvg(request.caseDir, request.artifact, options.readSource)
        Object.assign(
          checks,
          svg === undefined || !deliveryReviewed(request.record)
            ? buildFigureFormChecks([], false)
            : buildFigureFormChecks(
              checkFigureDelivery(svg, deliveryOptionsForRecord(criteria?.delivery, request.record)),
              true,
            ),
        )
      }
      const compared = compareChecks(request.record.checks, checks)
      return applicationTypeIssue === undefined
        ? compared
        : { ...compared, consistent: false, issues: [...compared.issues, applicationTypeIssue] }
    },
  }
}

/**
 * 按记录保存的复核判据解析 PDIR 验证选项。
 * @param criteria - 验收记录的复核判据。
 * @param options - 部署配置的默认选项。
 * @returns 使用记录判据的验证选项；记录没有判据时沿用部署选项。
 */
function pdirOptionsFor(
  criteria: FigureReviewCriteria | undefined,
  options: FigureVerificationOptions,
): FigureVerificationOptions {
  if (criteria?.render === undefined) return options
  return {
    ...(options.approvals === undefined ? {} : { approvals: options.approvals }),
    ...(options.readSource === undefined ? {} : { readSource: options.readSource }),
    ...(criteria.render.minFontMm === undefined ? {} : { minFontMm: criteria.render.minFontMm }),
  }
}

/**
 * 检测验收记录、PDIR artifact 与复核判据之间的申请类型冲突。
 * @param artifact - 被复核的 artifact。
 * @param record - 验收记录。
 * @returns 冲突问题；类型一致或旧记录缺字段时 undefined。
 */
function applicationTypeMismatchIssue(
  artifact: VersionedDrawingArtifact,
  record: FigureAcceptanceRecord,
): FigureVerificationIssue | undefined {
  if (artifact.version !== 2) return undefined
  // 损坏的 v2 形状可能缺少 pdir；由后续形状校验报错，这里不提前抛 TypeError。
  const structured: { readonly pdir?: { readonly document?: { readonly applicationType?: string } } } = artifact
  const artifactType = structured.pdir?.document?.applicationType
  if (artifactType === undefined) return undefined
  const declared = record.applicationType
  if (declared !== undefined && declared !== artifactType) {
    return {
      code: 'content-mismatch',
      check: 'applicationType',
      message: `验收记录申请类型 ${declared} 与 artifact 的 PDIR 申请类型 ${artifactType} 不一致；不得静默采用较宽松者`,
    }
  }
  const criteriaType = record.reviewCriteria?.delivery?.patentType
  if (criteriaType !== undefined && criteriaType !== artifactType) {
    return {
      code: 'content-mismatch',
      check: 'deliveryReview',
      message: `验收记录的交付复核申请类型 ${criteriaType} 与 artifact 的 PDIR 申请类型 ${artifactType} 不一致`,
    }
  }
  return undefined
}

/**
 * 按记录保存的交付复核判据解析交付复核选项。
 * @param criteria - 验收记录的交付复核判据。
 * @returns 交付复核选项；记录没有该判据时 undefined（按工具默认口径）。
 */
function deliveryOptionsFor(
  criteria: FigureReviewCriteria['delivery'] | undefined,
): DeliveryReviewOptions | undefined {
  if (criteria === undefined) return undefined
  return {
    ...(criteria.office === undefined ? {} : { office: criteria.office }),
    ...(criteria.patentType === undefined ? {} : { patentType: criteria.patentType }),
  }
}

/**
 * 按记录保存的复核判据与单图内容解析交付复核选项。
 * @param criteria - 验收记录的交付复核判据。
 * @param record - 验收记录，含单图内容与来源标识。
 * @returns 交付复核选项；没有判据也没有内容标识时 undefined。
 */
function deliveryOptionsForRecord(
  criteria: FigureReviewCriteria['delivery'] | undefined,
  record: FigureAcceptanceRecord,
): DeliveryReviewOptions | undefined {
  const base = deliveryOptionsFor(criteria)
  const patentType = base?.patentType ?? record.applicationType
  const options: DeliveryReviewOptions = {
    ...(base?.office === undefined ? {} : { office: base.office }),
    ...(patentType === undefined ? {} : { patentType }),
    ...(record.content === undefined ? {} : { figureContent: record.content }),
  }
  return Object.keys(options).length === 0 ? undefined : options
}

/** basic 等级重算结果；保证包含 deliveryReview 与 compliance。 */
type BasicFigureChecks = FigureChecks & {
  readonly deliveryReview: FigureCheckReport
  readonly compliance: FigureCheckReport
}

/**
 * 交付复核是否实际执行过：记录中 deliveryReview 存在且不是未评估。
 * 写盘时 delivery_review 未启用会留下 not_assessed，重算不能按默认启用处理。
 * @param record - 验收记录。
 * @returns 启用了交付复核时为 true。
 */
function deliveryReviewed(record: FigureAcceptanceRecord): boolean {
  const report = record.checks.deliveryReview
  return report !== undefined && report.status !== 'not_assessed'
}

/**
 * 重算 basic 等级要求的检查：渲染复核与交付复核。
 *
 * v1 legacy 从可重读旧输入取 SVG；v2 从与交付链一致的 supportingEvidence 取 SVG。
 * 记录保存了写盘判据时按同一组判据重算；旧记录没有判据时按 legacy 输入与默认口径。
 * @param caseDir - 案件根目录。
 * @param artifact - 版本化 artifact。
 * @param criteria - 验收记录保存的复核判据。
 * @param options - 部署内控判据。
 * @returns 含 renderCheck 与 deliveryReview 的检查集合。
 */
async function verifyBasic(
  caseDir: string,
  artifact: VersionedDrawingArtifact,
  criteria: FigureReviewCriteria | undefined,
  options: FigureVerificationOptions,
  reviewed: boolean,
  record: FigureAcceptanceRecord,
): Promise<BasicFigureChecks> {
  if (artifact.version === 1) {
    const input = await readLegacyFigureInput(caseDir, artifact, options.readSource)
    assertSemanticDigest(artifact, input)
    const renderReport = recomputeRenderCheck(artifact, input, criteria?.render)
    const deliveryOptions = deliveryOptionsForRecord(criteria?.delivery, record)
    const delivery = input.svg === undefined || !reviewed
      ? buildFigureFormChecks([], false)
      : buildFigureFormChecks(checkFigureDelivery(input.svg, deliveryOptions), true)
    return {
      ...buildLegacyFigureChecks(renderReport, artifact, undefined, delivery),
      deliveryReview: delivery.deliveryReview,
      compliance: delivery.compliance,
    }
  }
  const checks = await verifyPdir(caseDir, artifact, pdirOptionsFor(criteria, options))
  const svg = await readPdirCheckedSvg(caseDir, artifact, options.readSource)
  const deliveryOptions = deliveryOptionsForRecord(criteria?.delivery, record)
  const delivery = svg === undefined || !reviewed
    ? buildFigureFormChecks([], false)
    : buildFigureFormChecks(checkFigureDelivery(svg, deliveryOptions), true)
  return { ...checks, ...delivery }
}

/**
 * 重算 draft 证据等级要求的检查：渲染复核、交付复核与形式合规。
 *
 * draft 等级只接受 legacy v1 制品的草稿交付页：从可重读旧输入取 SVG 重算渲染复核，
 * 按记录保存的判据重算交付复核与形式合规。记录必须与重算逐项一致，三项都要通过。
 * @param caseDir - 案卷根目录。
 * @param artifact - 草稿交付页的 legacy v1 制品。
 * @param criteria - 验收记录保存的复核判据。
 * @param options - 部署内控判据。
 * @param reviewed - 交付复核是否实际执行过。
 * @param record - 验收记录（提供申请类型与内容标识以解析交付复核选项）。
 * @returns 含 renderCheck、deliveryReview 与 compliance 的检查集合。
 */
async function verifyDraft(
  caseDir: string,
  artifact: VersionedDrawingArtifact,
  criteria: FigureReviewCriteria | undefined,
  options: FigureVerificationOptions,
  reviewed: boolean,
  record: FigureAcceptanceRecord,
): Promise<BasicFigureChecks> {
  if (artifact.version !== 1) {
    throw new FigureCapabilityError('content-mismatch', 'draft 证据等级只接受 legacy v1 草稿交付页制品')
  }
  const input = await readLegacyFigureInput(caseDir, artifact, options.readSource)
  assertSemanticDigest(artifact, input)
  const renderReport = recomputeRenderCheck(artifact, input, criteria?.render)
  if (renderReport === undefined || input.svg === undefined) {
    throw new FigureCapabilityError('content-mismatch', 'draft 制品的旧输入缺少 svg，无法重算渲染复核')
  }
  const deliveryOptions = deliveryOptionsForRecord(criteria?.delivery, record)
  const delivery = !reviewed
    ? buildFigureFormChecks([], false)
    : buildFigureFormChecks(checkFigureDelivery(input.svg, deliveryOptions), true)
  if (input.draftFacts === undefined) {
    throw new FigureCapabilityError('content-mismatch', 'draft 证据等级要求旧输入携带 draftFacts，无法重算形式合规')
  }
  const facts = input.draftFacts
  if (facts.figureNumber !== artifact.figureNumber) {
    throw new FigureCapabilityError(
      'content-mismatch',
      `draftFacts.figureNumber ${String(facts.figureNumber)} 与 artifact 图号 ${String(artifact.figureNumber)} 不一致`,
    )
  }
  if (facts.typeId !== artifact.typeRef.id) {
    throw new FigureCapabilityError(
      'content-mismatch',
      `draftFacts.typeId ${facts.typeId} 与 artifact 图型 ${artifact.typeRef.id} 不一致`,
    )
  }
  const declaredType = record.applicationType
  if (declaredType !== undefined && facts.applicationType !== declaredType) {
    throw new FigureCapabilityError(
      'content-mismatch',
      `draftFacts.applicationType ${facts.applicationType} 与验收记录申请类型 ${declaredType} 不一致`,
    )
  }
  const criteriaType = criteria?.delivery?.patentType
  if (criteriaType !== undefined && facts.applicationType !== criteriaType) {
    throw new FigureCapabilityError(
      'content-mismatch',
      `draftFacts.applicationType ${facts.applicationType} 与交付复核申请类型 ${criteriaType} 不一致`,
    )
  }
  const compliance = draftComplianceReport({
    svg: input.svg,
    facts,
    office: criteria?.delivery?.office ?? 'cnipa',
  })
  return {
    ...buildLegacyFigureChecks(renderReport, artifact, undefined, delivery),
    deliveryReview: delivery.deliveryReview,
    compliance,
  }
}

/**
 * 逐项比对 basic 或 draft 等级的重算结果与验收记录。
 *
 * 五项检查都要求记录与重算一致以防篡改；basic 要求 renderCheck 与 deliveryReview
 * 评估通过，其余三项允许未评估；draft 另要求 compliance 存在、一致且通过。
 * @param recorded - 验收记录中的检查。
 * @param recomputed - 本次重算的检查。
 * @param grade - 证据等级。
 * @returns 重算结果、一致性结论与差异/未评估事项。
 */
function compareReducedGradeChecks(
  recorded: FigureChecks,
  recomputed: BasicFigureChecks,
  grade: 'basic' | 'draft',
): FigureVerificationResult {
  const issues = mismatchIssues(recorded, recomputed)
  if (recorded.deliveryReview === undefined) {
    issues.push({
      code: 'content-mismatch',
      check: 'deliveryReview',
      message: `验收记录缺少 deliveryReview：${grade} 等级必须交付复核结论`,
    })
  } else if (canonicalJson(recorded.deliveryReview) !== canonicalJson(recomputed.deliveryReview)) {
    issues.push({
      code: 'content-mismatch',
      check: 'deliveryReview',
      message: '验收记录的 deliveryReview 与按 artifact 重算的结果不一致',
    })
  }
  if (grade === 'draft' && recorded.compliance === undefined) {
    issues.push({
      code: 'content-mismatch',
      check: 'compliance',
      message: '验收记录缺少 compliance：draft 等级必须形式合规结论',
    })
  } else if (recorded.compliance !== undefined && canonicalJson(recorded.compliance) !== canonicalJson(recomputed.compliance)) {
    issues.push({
      code: 'content-mismatch',
      check: 'compliance',
      message: '验收记录的 compliance 与按 artifact 重算的结果不一致',
    })
  }
  const required: readonly (readonly [string, FigureCheckReport])[] = [
    ['renderCheck', recomputed.renderCheck],
    ['deliveryReview', recomputed.deliveryReview],
    ...(grade === 'draft' ? [['compliance', recomputed.compliance] as const] : []),
  ]
  for (const [name, report] of required) {
    if (report.status === 'failed') {
      issues.push({ code: 'check-failed', check: name, message: report.summary })
    } else if (report.status !== 'passed') {
      if (grade === 'draft' && name === 'renderCheck' && isNotMeasuredOnlyReport(report)) continue
      issues.push({ code: 'not-assessed', check: name, message: report.summary })
    }
  }
  return {
    checks: recomputed,
    consistent: issues.every(issue => issue.code !== 'content-mismatch'),
    issues,
  }
}

/**
 * 逐项比对 draft 等级的重算结果与验收记录。
 * @param recorded - 验收记录中的检查。
 * @param recomputed - 本次重算的检查。
 * @returns 重算结果、一致性结论与差异/未评估事项。
 */
function compareDraftChecks(recorded: FigureChecks, recomputed: BasicFigureChecks): FigureVerificationResult {
  return compareReducedGradeChecks(recorded, recomputed, 'draft')
}

/**
 * 重算 legacy v1 的五项检查。
 * @param caseDir - 案件根目录。
 * @param artifact - legacy artifact。
 * @returns 五项检查；只有渲染检查可重算。
 */
async function verifyLegacy(
  caseDir: string,
  artifact: LegacyDrawingArtifact,
  readSource?: FigureSourceReader,
): Promise<FigureChecks> {
  const input = await readLegacyFigureInput(caseDir, artifact, readSource)
  assertSemanticDigest(artifact, input)
  return buildLegacyFigureChecks(recomputeRenderCheck(artifact, input), artifact)
}

/**
 * 重算 v2 PDIR 的检查。
 *
 * 语义摘要由 {@link assertDrawingArtifactV2} 按 PDIR 重算；渲染检查取
 * `supportingEvidence` 中与交付链哈希一致的 SVG；标注几何与分析比对读
 * `geometryContent` 的 PDIR-G；证据检查重读逐条来源并核对对象结构。
 * @param caseDir - 案件根目录。
 * @param artifact - v2 artifact。
 * @param options - 部署内控判据。
 * @returns 五项检查。
 * @throws FigureCapabilityError artifact 摘要、来源引用、PDIR-G 或语义确认不成立。
 */
async function verifyPdir(
  caseDir: string,
  artifact: DrawingArtifact,
  options: FigureVerificationOptions,
): Promise<FigureChecks> {
  return buildPdirFigureChecks({
    caseDir,
    artifact,
    ...(options.minFontMm === undefined ? {} : { renderOptions: { minFontMm: options.minFontMm } }),
    ...(options.approvals === undefined ? {} : { approvals: options.approvals }),
    ...(options.readSource === undefined ? {} : { readSource: options.readSource }),
  })
}

/**
 * 读取并解析 artifact 的规范化旧输入。
 * @param caseDir - 案件根目录。
 * @param artifact - legacy artifact。
 * @param readSource - 可选的受管来源读取器；给出时绕过案卷目录读取对象。
 * @returns 已校验的旧输入。
 * @throws FigureCapabilityError 引用不可读、字节摘要不符或 JSON 形状不合法。
 */
export async function readLegacyFigureInput(
  caseDir: string,
  artifact: LegacyDrawingArtifact,
  readSource?: FigureSourceReader,
): Promise<LegacyFigureInput> {
  const text = await readInputText(caseDir, artifact.inputContent, readSource)
  const actual = sha256Hex(text)
  if (actual !== artifact.inputContent.sha256) {
    throw new FigureCapabilityError(
      'content-mismatch',
      `inputContent 的内容摘要 ${actual} 与 artifact 声明 ${artifact.inputContent.sha256} 不符`,
    )
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new FigureCapabilityError('content-mismatch', 'legacy inputContent 不是合法 JSON')
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new FigureCapabilityError('content-mismatch', 'legacy inputContent 必须是 JSON 对象')
  }
  return parseLegacyFigureInput(parsed as Record<string, unknown>)
}

/**
 * 按引用读取旧输入正文。
 * @param caseDir - 案件根目录。
 * @param source - 旧输入来源引用。
 * @param readSource - 受管读取回调；给出时替代案卷目录读取。
 * @returns 正文。
 * @throws FigureCapabilityError 读取失败或引用不可用。
 */
async function readInputText(
  caseDir: string,
  source: SourceContentRef,
  readSource?: FigureSourceReader,
): Promise<string> {
  if (readSource !== undefined) {
    const text = await readSource(source.ref, source)
    if (text === undefined) {
      throw new FigureCapabilityError('artifact-unreadable', `inputContent ${source.ref} 不可读`)
    }
    return text
  }
  const ref = source.ref
  if (STORE_REF_PATTERN.test(ref)) {
    try {
      return (await getArtifact(caseDir, ref)).text
    } catch (error) {
      const code = error instanceof ArtifactError && error.code === 'digest-mismatch'
        ? 'content-mismatch'
        : 'artifact-unreadable'
      throw new FigureCapabilityError(code, `inputContent ${ref} 不可读：${String(error)}`)
    }
  }
  try {
    return await readFile(
      resolveConfinedPath(ref, caseDir, 'inputContent', message => new FigureCapabilityError('content-mismatch', message)),
      'utf8',
    )
  } catch (error) {
    if (error instanceof FigureCapabilityError) throw error
    throw new FigureCapabilityError(
      'artifact-unreadable',
      `inputContent 文件不可读：${ref}：${String(error)}`,
    )
  }
}

/**
 * 校验旧输入的字段类型；未知字段忽略。
 * @param record - 已解析的 JSON 对象。
 * @returns 参与重算的字段。
 * @throws FigureCapabilityError 字段类型不合法。
 */
function parseLegacyFigureInput(record: Record<string, unknown>): LegacyFigureInput {
  const svg = record['svg']
  if (svg !== undefined && typeof svg !== 'string') {
    throw new FigureCapabilityError('content-mismatch', 'legacy inputContent.svg 必须是字符串')
  }
  const textClearanceMm = optionalNonNegativeNumber(record['textClearanceMm'], 'textClearanceMm')
  const minFontMm = optionalPositiveNumber(record['minFontMm'], 'minFontMm')
  const numerals = parseNumerals(record['numerals'])
  const draftFacts = record['draftFacts'] === undefined ? undefined : parseDraftFigureFacts(record['draftFacts'])
  return {
    ...(svg === undefined ? {} : { svg }),
    ...(numerals === undefined ? {} : { numerals }),
    ...(textClearanceMm === undefined ? {} : { textClearanceMm }),
    ...(minFontMm === undefined ? {} : { minFontMm }),
    ...(draftFacts === undefined ? {} : { draftFacts }),
  }
}

/**
 * 校验可选的数值字段。
 * @param value - 候选值。
 * @param field - 字段名。
 * @returns 数值或 undefined。
 * @throws FigureCapabilityError 值不是正数。
 */
function optionalPositiveNumber(value: unknown, field: string): number | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new FigureCapabilityError('content-mismatch', `legacy inputContent.${field} 必须是正数`)
  }
  return value
}

/**
 * 校验可选的非负数值字段。标号净距 0 表示关闭该判据（与生成侧
 * `text_clearance_mm: 0` 一致），不能按正数拒绝，否则记了 0 的图无法复核。
 * @param value - 候选值。
 * @param field - 字段名。
 * @returns 数值或 undefined。
 * @throws FigureCapabilityError 值不是非负数。
 */
function optionalNonNegativeNumber(value: unknown, field: string): number | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new FigureCapabilityError('content-mismatch', `legacy inputContent.${field} 必须是非负数`)
  }
  return value
}

/**
 * 校验标号分配。
 * @param value - 候选值。
 * @returns 标号分配或 undefined。
 * @throws FigureCapabilityError 数组或字段类型不合法。
 */
function parseNumerals(value: unknown): readonly { readonly componentId: string; readonly numeral: string }[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value)) {
    throw new FigureCapabilityError('content-mismatch', 'legacy inputContent.numerals 必须是数组')
  }
  return value.map((entry, index) => {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      throw new FigureCapabilityError('content-mismatch', `legacy inputContent.numerals[${String(index)}] 必须是对象`)
    }
    const item = entry as Record<string, unknown>
    const componentId = item['componentId']
    const numeral = item['numeral']
    if (typeof componentId !== 'string' || componentId.length === 0 || typeof numeral !== 'string' || numeral.length === 0) {
      throw new FigureCapabilityError(
        'content-mismatch',
        `legacy inputContent.numerals[${String(index)}] 必须同时含 componentId 与 numeral`,
      )
    }
    return { componentId, numeral }
  })
}

/**
 * 重算 `legacySemanticDigest`，确认标号分配与输入摘要同 artifact 声明一致。
 * @param artifact - legacy artifact。
 * @param input - 已解析旧输入。
 * @throws FigureCapabilityError 摘要不符。
 */
function assertSemanticDigest(artifact: LegacyDrawingArtifact, input: LegacyFigureInput): void {
  const actual = legacySemanticDigest(artifact.inputContent.sha256, input.numerals ?? [])
  if (actual !== artifact.digests.legacySemanticDigest) {
    throw new FigureCapabilityError(
      'content-mismatch',
      `legacySemanticDigest ${actual} 与 artifact 声明 ${artifact.digests.legacySemanticDigest} 不符`,
    )
  }
}

/**
 * 从旧输入中的 SVG 重算渲染检查。
 * @param artifact - legacy artifact。
 * @param input - 已解析旧输入。
 * @returns 渲染报告；没有 SVG 时为 undefined。
 * @throws FigureCapabilityError SVG 字节与 artifact 链不一致。
 */
function recomputeRenderCheck(
  artifact: LegacyDrawingArtifact,
  input: LegacyFigureInput,
  renderCriteria?: FigureReviewCriteria['render'],
): ReturnType<typeof checkFigureRendering> | undefined {
  if (input.svg === undefined) return undefined
  const svgSha256 = sha256Hex(input.svg)
  if (svgSha256 !== artifact.chain.checkedSvgSha256 && svgSha256 !== artifact.chain.deliveredSvgSha256) {
    throw new FigureCapabilityError(
      'content-mismatch',
      `inputContent 的 SVG 哈希 ${svgSha256} 与 artifact 的 checked/delivered 哈希都不一致`,
    )
  }
  const textClearanceMm = renderCriteria === undefined ? input.textClearanceMm : renderCriteria.textClearanceMm
  const minFontMm = renderCriteria === undefined ? input.minFontMm : renderCriteria.minFontMm
  const labelGapMm = renderCriteria?.labelGapMm
  const labelGapToleranceMm = renderCriteria?.labelGapToleranceMm
  return checkFigureRendering(input.svg, {
    ...(textClearanceMm === undefined ? {} : { textClearanceMm }),
    ...(minFontMm === undefined ? {} : { minFontMm }),
    ...(labelGapMm === undefined ? {} : { labelGapMm }),
    ...(labelGapToleranceMm === undefined ? {} : { labelGapToleranceMm }),
  })
}

/**
 * 比对五项固定检查的验收记录与重算结果，返回内容不一致项。
 * @param recorded - 验收记录中的检查。
 * @param recomputed - 本次重算的检查。
 * @returns 内容不一致问题列表。
 */
function mismatchIssues(recorded: FigureChecks, recomputed: FigureChecks): FigureVerificationIssue[] {
  const issues: FigureVerificationIssue[] = []
  for (const name of CHECK_NAMES) {
    if (canonicalJson(recorded[name]) !== canonicalJson(recomputed[name])) {
      issues.push({
        code: 'content-mismatch',
        check: name,
        message: `验收记录的 ${name} 与按 artifact 重算的结果不一致`,
      })
    }
  }
  return issues
}

/**
 * 逐项比对 basic 等级的重算结果与验收记录。
 * @param recorded - 验收记录中的检查。
 * @param recomputed - 本次重算的检查。
 * @returns 重算结果、一致性结论与差异/未评估事项。
 */
function compareBasicChecks(recorded: FigureChecks, recomputed: BasicFigureChecks): FigureVerificationResult {
  return compareReducedGradeChecks(recorded, recomputed, 'basic')
}

/**
 * 逐项比对重算结果与验收记录。
 * @param recorded - 验收记录中的检查。
 * @param recomputed - 本次重算的检查。
 * @returns 重算结果、一致性结论与差异/未评估事项。
 */
function compareChecks(recorded: FigureChecks, recomputed: FigureChecks): FigureVerificationResult {
  const issues = mismatchIssues(recorded, recomputed)
  for (const name of CHECK_NAMES) {
    if (recomputed[name].status === 'not_assessed') {
      issues.push({
        code: 'not-assessed',
        check: name,
        message: recomputed[name].summary,
      })
    }
    // 记录与重算一致不等于检查通过：如实记下 failed 的验收记录仍是「已知不合格」，
    // 交付消费方只按 issues 阻断，所以 failed 必须单独成为一条问题。
    if (recomputed[name].status === 'failed') {
      issues.push({
        code: 'check-failed',
        check: name,
        message: recomputed[name].summary,
      })
    }
  }
  for (const name of ['deliveryReview', 'compliance'] as const) {
    const expected = recomputed[name]
    const actual = recorded[name]
    if (actual !== undefined && (expected === undefined || canonicalJson(actual) !== canonicalJson(expected))) {
      issues.push({
        code: 'content-mismatch',
        check: name,
        message: `验收记录的 ${name} 与按 artifact 重算的结果不一致`,
      })
    }
  }
  if (recomputed.deliveryReview !== undefined) {
    const report = recomputed.deliveryReview
    if (report.status === 'failed') {
      issues.push({ code: 'check-failed', check: 'deliveryReview', message: report.summary })
    } else if (report.status !== 'passed') {
      issues.push({ code: 'not-assessed', check: 'deliveryReview', message: report.summary })
    }
  }
  return {
    checks: recomputed,
    consistent: issues.every(issue => issue.code !== 'content-mismatch'),
    issues,
  }
}
