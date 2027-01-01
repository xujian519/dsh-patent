/**
 * 草稿定稿交付页的图面事实（draft 证据等级）。
 *
 * 定稿工具把冻结页的图面标号与图型事实写进 legacy v1 输入 JSON 的 `draftFacts` 字段；
 * 证据重算与成文预检都读同一份事实：前者校验它随输入字节一起被摘要绑定，后者由
 * `readFigureCaseFacts` 还原为图面分析与标号表，避免 legacy 制品在正式预检里以
 * 「缺少图面分析」阻断。
 * @module @deepseek-ai/dsh-patent-tools/figure/draft-evidence
 */

import { FigureCapabilityError } from '@deepseek-ai/dsh-patent-core'
import type { DrawingTypeId, FigureCheckReport, FigureFinding, FigureReviewCriteria, PatentType } from '@deepseek-ai/dsh-patent-core'
import { isRecord } from '@deepseek-ai/dsh-value'
import { drawingComplianceChecks, measureMinStrokeWidthMm } from './compliance.ts'
import type { DrawingComplianceCheck } from './compliance.ts'
import { figureCaption, officeProfile } from './office-profile.ts'
import { checkFigureRendering } from './render-check.ts'
import type { RenderCheckReport } from './render-check.ts'

/** 交付复核目标法域（与验收复核判据同词表）。 */
type DraftReviewOffice = NonNullable<NonNullable<FigureReviewCriteria['delivery']>['office']>

/** 草稿图面事实的持久化版本。 */
export const DRAFT_EVIDENCE_FACTS_VERSION = 1 as const

/** 定稿工具写入的规则版本（进入 legacy artifact 的 `ruleVersion`）。 */
export const DRAFT_DELIVERY_RULE_VERSION = '1'

/** 草稿交付页形式合规的部署内控阈值。 */
export type DraftComplianceFacts = {
  /** 部署的缩印线宽下限（毫米）；缺省不判线宽。 */
  readonly minStrokeWidthThresholdMm?: number
  /** 部署的图面字高内控下限（毫米）；缺省只按法域档案判定。 */
  readonly minCharHeightThresholdMm?: number
}

/** 草稿交付页的图面事实；随 legacy 输入 JSON 持久化并参与内容摘要。 */
export type DraftFigureFacts = {
  /** 持久化版本。 */
  readonly version: typeof DRAFT_EVIDENCE_FACTS_VERSION
  /** 图号。 */
  readonly figureNumber: number
  /** 规范图型 id。 */
  readonly typeId: DrawingTypeId
  /** 申请类型。 */
  readonly applicationType: PatentType
  /** 图面标号表（去重、按首次出现顺序）。 */
  readonly numerals: readonly string[]
  /** 图面组件（至少含标号号段）。 */
  readonly components: readonly { readonly refNumber: string; readonly name?: string }[]
  /** 形式合规重算用的部署阈值。 */
  readonly compliance: DraftComplianceFacts
}

/**
 * 校验并读取草稿图面事实。
 * @param value - legacy 输入 JSON 里的 `draftFacts` 字段。
 * @returns 已校验的草稿图面事实。
 * @throws FigureCapabilityError 字段类型或版本不合法。
 */
export function parseDraftFigureFacts(value: unknown): DraftFigureFacts {
  if (!isRecord(value)) {
    throw new FigureCapabilityError('content-mismatch', 'legacy inputContent.draftFacts 必须是对象')
  }
  if (value['version'] !== DRAFT_EVIDENCE_FACTS_VERSION) {
    throw new FigureCapabilityError(
      'content-mismatch',
      `legacy inputContent.draftFacts.version 只接受 ${DRAFT_EVIDENCE_FACTS_VERSION}`,
    )
  }
  const figureNumber = value['figureNumber']
  if (typeof figureNumber !== 'number' || !Number.isInteger(figureNumber) || figureNumber < 1) {
    throw new FigureCapabilityError('content-mismatch', 'legacy inputContent.draftFacts.figureNumber 必须是正整数')
  }
  const typeId = value['typeId']
  if (typeof typeId !== 'string' || typeId.trim() === '') {
    throw new FigureCapabilityError('content-mismatch', 'legacy inputContent.draftFacts.typeId 必须是非空字符串')
  }
  const applicationType = value['applicationType']
  if (applicationType !== 'invention' && applicationType !== 'utility_model') {
    throw new FigureCapabilityError('content-mismatch', 'legacy inputContent.draftFacts.applicationType 只接受 invention 或 utility_model')
  }
  const numeralsRaw = value['numerals']
  if (!Array.isArray(numeralsRaw)) {
    throw new FigureCapabilityError('content-mismatch', 'legacy inputContent.draftFacts.numerals 必须是非空字符串数组')
  }
  const numerals: string[] = []
  for (const item of numeralsRaw) {
    if (typeof item !== 'string' || item.trim() === '') {
      throw new FigureCapabilityError('content-mismatch', 'legacy inputContent.draftFacts.numerals 必须是非空字符串数组')
    }
    numerals.push(item)
  }
  const componentsRaw = value['components']
  if (!Array.isArray(componentsRaw)) {
    throw new FigureCapabilityError('content-mismatch', 'legacy inputContent.draftFacts.components 必须是数组')
  }
  const components = componentsRaw.map((component, index): { refNumber: string; name?: string } => {
    if (!isRecord(component)) {
      throw new FigureCapabilityError('content-mismatch', `legacy inputContent.draftFacts.components[${String(index)}] 必须是对象`)
    }
    const refNumber = component['refNumber']
    if (typeof refNumber !== 'string' || refNumber.trim() === '') {
      throw new FigureCapabilityError(
        'content-mismatch',
        `legacy inputContent.draftFacts.components[${String(index)}].refNumber 必须是非空字符串`,
      )
    }
    const name = component['name']
    if (name !== undefined && typeof name !== 'string') {
      throw new FigureCapabilityError(
        'content-mismatch',
        `legacy inputContent.draftFacts.components[${String(index)}].name 必须是字符串`,
      )
    }
    return { refNumber, ...(name === undefined ? {} : { name }) }
  })
  const complianceRaw = value['compliance']
  if (!isRecord(complianceRaw)) {
    throw new FigureCapabilityError('content-mismatch', 'legacy inputContent.draftFacts.compliance 必须是对象')
  }
  const minStrokeWidthThresholdMm = complianceRaw['minStrokeWidthThresholdMm']
  if (minStrokeWidthThresholdMm !== undefined
    && (typeof minStrokeWidthThresholdMm !== 'number' || !Number.isFinite(minStrokeWidthThresholdMm) || minStrokeWidthThresholdMm <= 0)) {
    throw new FigureCapabilityError(
      'content-mismatch',
      'legacy inputContent.draftFacts.compliance.minStrokeWidthThresholdMm 必须是正有限数字',
    )
  }
  const minCharHeightThresholdMm = complianceRaw['minCharHeightThresholdMm']
  if (minCharHeightThresholdMm !== undefined
    && (typeof minCharHeightThresholdMm !== 'number' || !Number.isFinite(minCharHeightThresholdMm) || minCharHeightThresholdMm <= 0)) {
    throw new FigureCapabilityError(
      'content-mismatch',
      'legacy inputContent.draftFacts.compliance.minCharHeightThresholdMm 必须是正有限数字',
    )
  }
  return {
    version: DRAFT_EVIDENCE_FACTS_VERSION,
    figureNumber,
    typeId,
    applicationType,
    numerals,
    components,
    compliance: {
      ...(minStrokeWidthThresholdMm === undefined ? {} : { minStrokeWidthThresholdMm }),
      ...(minCharHeightThresholdMm === undefined ? {} : { minCharHeightThresholdMm }),
    },
  }
}

/**
 * 从草稿的结构化输入与图型推导图面事实。
 *
 * 标号取自图面标注：OCS 绘制图元的 `numeral` 文本、剖视图 `sections.labels[].text`、
 * 电路元件 `label`、时序图参与者 `label`；只收纯数字标号（专利附图标记的常见形态），
 * 其余文本不冒充标号。
 * @param input - 图号、规范图型 id、申请类型与草稿的结构化输入。
 * @returns 草稿图面事实。
 */
export function deriveDraftFigureFacts(input: {
  readonly figureNumber: number
  readonly typeId: DrawingTypeId
  readonly applicationType: PatentType
  readonly figureInput: Readonly<Record<string, unknown>>
  readonly compliance?: DraftComplianceFacts | undefined
}): DraftFigureFacts {
  const numerals: string[] = []
  const seen = new Set<string>()
  const add = (value: unknown): void => {
    if (typeof value !== 'string') return
    const trimmed = value.trim()
    if (!/^\d+$/u.test(trimmed) || seen.has(trimmed)) return
    seen.add(trimmed)
    numerals.push(trimmed)
  }
  const entities = input.figureInput['entities']
  if (Array.isArray(entities)) {
    for (const entity of entities) {
      if (isRecord(entity) && entity['type'] === 'text' && entity['role'] === 'numeral') add(entity['text'])
    }
  }
  const sections = input.figureInput['sections']
  if (isRecord(sections) && Array.isArray(sections['labels'])) {
    for (const label of sections['labels']) {
      if (isRecord(label)) add(label['text'])
    }
  }
  const circuit = input.figureInput['circuit']
  if (isRecord(circuit) && Array.isArray(circuit['components'])) {
    for (const component of circuit['components']) {
      if (isRecord(component)) add(component['label'])
    }
  }
  const sequence = input.figureInput['sequence']
  if (isRecord(sequence) && Array.isArray(sequence['participants'])) {
    for (const participant of sequence['participants']) {
      if (isRecord(participant)) add(participant['label'])
    }
  }
  const minStrokeThreshold = input.compliance?.minStrokeWidthThresholdMm
  const minCharThreshold = input.compliance?.minCharHeightThresholdMm
  return {
    version: DRAFT_EVIDENCE_FACTS_VERSION,
    figureNumber: input.figureNumber,
    typeId: input.typeId,
    applicationType: input.applicationType,
    numerals,
    components: numerals.map(numeral => ({ refNumber: numeral })),
    compliance: {
      ...(minStrokeThreshold === undefined ? {} : { minStrokeWidthThresholdMm: minStrokeThreshold }),
      ...(minCharThreshold === undefined ? {} : { minCharHeightThresholdMm: minCharThreshold }),
    },
  }
}

/**
 * 把形式合规核算结果转换为验收记录的检查报告。
 * @param checks - `drawingComplianceChecks` 的结果。
 * @returns 合规检查报告：error 记阻断，warning 记提示，标 `notAssessed` 的 info 记人工确认。
 */
function complianceReportFromChecks(checks: readonly DrawingComplianceCheck[]): FigureCheckReport {
  const findings: FigureFinding[] = checks.map((check) => {
    const severity: FigureFinding['severity'] = check.severity === 'error'
      ? 'blocking'
      : check.severity === 'warning'
        ? 'advisory'
        : check.notAssessed === true ? 'manual' : 'advisory'
    return { check: check.id, severity, message: check.message }
  })
  const blocking = findings.filter(finding => finding.severity === 'blocking').length
  const manual = findings.filter(finding => finding.severity === 'manual').length
  const advisory = findings.length - blocking - manual
  const status = blocking > 0 ? 'failed' : manual > 0 ? 'not_assessed' : 'passed'
  let summary = '形式合规无问题项。'
  if (blocking > 0 && advisory > 0) summary = `形式合规有 ${String(blocking)} 条阻断项、${String(advisory)} 条提示。`
  else if (blocking > 0) summary = `形式合规有 ${String(blocking)} 条阻断项。`
  else if (manual > 0) summary = `形式合规有 ${String(manual)} 项待人工确认${advisory > 0 ? `，${String(advisory)} 条提示` : ''}。`
  else if (advisory > 0) summary = `形式合规无阻断项，${String(advisory)} 条提示。`
  return {
    status,
    findings,
    assessmentIssues: findings
      .filter(finding => finding.severity === 'manual')
      .map(finding => ({ code: 'not-assessed' as const, check: finding.check, message: finding.message })),
    summary,
  }
}

/**
 * 把草稿渲染复核报告投影为验收记录的检查报告（draft 证据等级口径）。
 *
 * 与通用 `renderCheckReport` 的差别：`not-measured` 是诚实降级（声明哪些事实没量测），
 * 不是图面缺陷；draft 等级按草稿发现的 `error` 级为 0 放行，因此记作提示级发现而不是
 * 未评估事项。阻断级发现仍使报告失败。定稿写盘与成文复核共用这一投影。
 * @param report - `checkFigureRendering` 的结果。
 * @returns 渲染复核检查报告。
 */
export function draftRenderCheckReport(report: RenderCheckReport): FigureCheckReport {
  const findings: FigureFinding[] = report.findings.map(finding => finding.check === 'not-measured'
    ? { check: finding.check, severity: 'advisory', message: finding.message }
    : {
      check: finding.check,
      severity: finding.advisory === true ? 'advisory' : 'blocking',
      message: finding.message,
    })
  const blocking = findings.filter(finding => finding.severity === 'blocking').length
  const advisory = findings.length - blocking
  const status = blocking > 0 ? 'failed' : 'passed'
  let summary = '未发现图面缺陷。'
  if (blocking > 0) {
    summary = advisory > 0
      ? `发现 ${String(blocking)} 个阻断级图面问题、${String(advisory)} 条提示。`
      : `发现 ${String(blocking)} 个阻断级图面问题。`
  } else if (advisory > 0) {
    summary = `无阻断级图面问题，${String(advisory)} 条提示。`
  }
  return { status, findings, assessmentIssues: [], summary }
}

/**
 * 按草稿事实与交付页重算形式合规检查报告。
 *
 * 定稿写盘与成文复核共用这一处口径：图号是否入图按法域与图号（草稿总数取图号下限）
 * 推导，落版指标取页面实测宽高（`pageScale` 1，不声明字高），最细线宽量测交付页
 * 本身，部署阈值取自随输入持久化的 `draftFacts.compliance`。
 * @param input - 冻结页 SVG、草稿图面事实与目标法域。
 * @returns 形式合规检查报告。
 */
export function draftComplianceReport(input: {
  readonly svg: string
  readonly facts: DraftFigureFacts
  readonly office: DraftReviewOffice
}): FigureCheckReport {
  const profile = officeProfile(input.office)
  const figureCount = Math.max(1, input.facts.figureNumber)
  const hasCaption = figureCaption(profile, input.facts.figureNumber, figureCount) !== undefined
  const report = checkFigureRendering(input.svg, {})
  const metrics = {
    pageScale: 1,
    drawingWidthMm: report.widthMm ?? 0,
    drawingHeightMm: report.heightMm ?? 0,
    placedWidthMm: report.widthMm ?? 0,
    placedHeightMm: report.heightMm ?? 0,
  }
  const minStrokeWidthMm = measureMinStrokeWidthMm(input.svg)
  return complianceReportFromChecks(drawingComplianceChecks({
    profile,
    style: 'grayscale',
    figureCount,
    hasCaption,
    metrics,
    ...(minStrokeWidthMm === undefined ? {} : { minStrokeWidthMm }),
    ...(input.facts.compliance.minStrokeWidthThresholdMm === undefined
      ? {}
      : { minStrokeWidthThresholdMm: input.facts.compliance.minStrokeWidthThresholdMm }),
    ...(input.facts.compliance.minCharHeightThresholdMm === undefined
      ? {}
      : { minCharHeightThresholdMm: input.facts.compliance.minCharHeightThresholdMm }),
  }))
}
