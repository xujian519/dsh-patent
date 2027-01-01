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
import type { FigureDraftPageMetrics } from './draft.ts'
import { figureCaption, officeProfile } from './office-profile.ts'
import { checkFigureRendering } from './render-check.ts'

/** 交付复核目标法域（与验收复核判据同词表）。 */
type DraftReviewOffice = NonNullable<NonNullable<FigureReviewCriteria['delivery']>['office']>

/** 草稿图面事实的持久化版本。 */
export const DRAFT_EVIDENCE_FACTS_VERSION = 1 as const

/** 定稿工具写入的规则版本（进入 legacy artifact 的 `ruleVersion`）。 */
export const DRAFT_DELIVERY_RULE_VERSION = '1'

/** 草稿交付页形式合规的落版指标；与草稿渲染记录的落版指标同构。 */
export type DraftComplianceMetrics = FigureDraftPageMetrics

/**
 * 按页面 SVG 实测宽高构造缺省落版指标（不含字高量测）。
 * @param report - 渲染复核报告的实测宽高（毫米）。
 * @returns 落版指标：pageScale 为 1，图形与落版宽高取实测值。
 */
export function pageMetricsFromReport(report: {
  readonly widthMm?: number | undefined
  readonly heightMm?: number | undefined
}): FigureDraftPageMetrics {
  const widthMm = report.widthMm ?? 0
  const heightMm = report.heightMm ?? 0
  return {
    pageScale: 1,
    drawingWidthMm: widthMm,
    drawingHeightMm: heightMm,
    placedWidthMm: widthMm,
    placedHeightMm: heightMm,
  }
}

/** 草稿交付页形式合规的输入与部署内控阈值。 */
export type DraftComplianceFacts = {
  /** 部署的缩印线宽下限（毫米）；缺省不判线宽。 */
  readonly minStrokeWidthThresholdMm?: number
  /** 部署的图面字高内控下限（毫米）；缺省只按法域档案判定。 */
  readonly minCharHeightThresholdMm?: number
  /** 渲染时采用的全案附图总数；缺省按图号下限推导。 */
  readonly figureCount?: number
  /** 草稿页是否实际绘有图号；缺省按法域与图号推导。 */
  readonly hasCaption?: boolean
  /** 草稿渲染时的落版指标；缺省按页面 SVG 实测宽高构造。 */
  readonly metrics?: DraftComplianceMetrics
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
  const figureCountRaw = complianceRaw['figureCount']
  if (figureCountRaw !== undefined && (typeof figureCountRaw !== 'number' || !Number.isInteger(figureCountRaw) || figureCountRaw < 1)) {
    throw new FigureCapabilityError('content-mismatch', 'legacy inputContent.draftFacts.compliance.figureCount 必须是正整数')
  }
  const hasCaption = complianceRaw['hasCaption']
  if (hasCaption !== undefined && typeof hasCaption !== 'boolean') {
    throw new FigureCapabilityError('content-mismatch', 'legacy inputContent.draftFacts.compliance.hasCaption 必须是布尔值')
  }
  const metricsRaw = complianceRaw['metrics']
  const metrics = metricsRaw === undefined ? undefined : parseComplianceMetrics(metricsRaw)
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
      ...(figureCountRaw === undefined ? {} : { figureCount: figureCountRaw }),
      ...(hasCaption === undefined ? {} : { hasCaption }),
      ...(metrics === undefined ? {} : { metrics }),
    },
  }
}

/**
 * 校验并读取草稿合规落版指标。
 * @param value - `compliance.metrics` 字段。
 * @returns 已校验的落版指标。
 * @throws FigureCapabilityError 字段类型不合法。
 */
function parseComplianceMetrics(value: unknown): DraftComplianceMetrics {
  if (!isRecord(value)) {
    throw new FigureCapabilityError('content-mismatch', 'legacy inputContent.draftFacts.compliance.metrics 必须是对象')
  }
  const numberField = (key: string, positive: boolean): number => {
    const raw = value[key]
    if (typeof raw !== 'number' || !Number.isFinite(raw) || (positive ? raw <= 0 : raw < 0)) {
      throw new FigureCapabilityError(
        'content-mismatch',
        `legacy inputContent.draftFacts.compliance.metrics.${key} 必须是${positive ? '正' : '非负'}有限数字`,
      )
    }
    return raw
  }
  const charHeightMm = value['charHeightMm']
  if (charHeightMm !== undefined && (typeof charHeightMm !== 'number' || !Number.isFinite(charHeightMm) || charHeightMm < 0)) {
    throw new FigureCapabilityError(
      'content-mismatch',
      'legacy inputContent.draftFacts.compliance.metrics.charHeightMm 必须是非负有限数字',
    )
  }
  return {
    pageScale: numberField('pageScale', true),
    ...(charHeightMm === undefined ? {} : { charHeightMm }),
    drawingWidthMm: numberField('drawingWidthMm', false),
    drawingHeightMm: numberField('drawingHeightMm', false),
    placedWidthMm: numberField('placedWidthMm', false),
    placedHeightMm: numberField('placedHeightMm', false),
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
  const complianceInput = input.compliance
  const compliance: DraftComplianceFacts = {
    ...(complianceInput?.minStrokeWidthThresholdMm === undefined
      ? {}
      : { minStrokeWidthThresholdMm: complianceInput.minStrokeWidthThresholdMm }),
    ...(complianceInput?.minCharHeightThresholdMm === undefined
      ? {}
      : { minCharHeightThresholdMm: complianceInput.minCharHeightThresholdMm }),
    ...(complianceInput?.figureCount === undefined ? {} : { figureCount: complianceInput.figureCount }),
    ...(complianceInput?.hasCaption === undefined ? {} : { hasCaption: complianceInput.hasCaption }),
    ...(complianceInput?.metrics === undefined ? {} : { metrics: complianceInput.metrics }),
  }
  return {
    version: DRAFT_EVIDENCE_FACTS_VERSION,
    figureNumber: input.figureNumber,
    typeId: input.typeId,
    applicationType: input.applicationType,
    numerals,
    components: numerals.map(numeral => ({ refNumber: numeral })),
    compliance,
  }
}

/**
 * 把形式合规核算结果转换为验收记录的检查报告。
 * @param checks - `drawingComplianceChecks` 的结果。
 * @returns 合规检查报告：error 记阻断，warning 记提示，标 `notAssessed` 的 info 记人工确认。
 */
export function complianceReportFromChecks(checks: readonly DrawingComplianceCheck[]): FigureCheckReport {
  const findings: FigureFinding[] = checks.map((check) => {
    let severity: FigureFinding['severity'] = 'advisory'
    if (check.severity === 'error') severity = 'blocking'
    else if (check.severity === 'warning') severity = 'advisory'
    else if (check.notAssessed === true) severity = 'manual'
    return { check: check.id, severity, message: check.message }
  })
  const blocking = findings.filter(finding => finding.severity === 'blocking').length
  const manual = findings.filter(finding => finding.severity === 'manual').length
  const advisory = findings.length - blocking - manual
  let status: FigureCheckReport['status'] = 'passed'
  if (blocking > 0) status = 'failed'
  else if (manual > 0) status = 'not_assessed'
  let summary = '形式合规无问题项。'
  if (blocking > 0 && advisory > 0) {
    summary = `形式合规有 ${String(blocking)} 条阻断项、${String(advisory)} 条提示。`
  } else if (blocking > 0) {
    summary = `形式合规有 ${String(blocking)} 条阻断项。`
  } else if (manual > 0) {
    summary = `形式合规有 ${String(manual)} 项待人工确认${advisory > 0 ? `，${String(advisory)} 条提示` : ''}。`
  } else if (advisory > 0) {
    summary = `形式合规无阻断项，${String(advisory)} 条提示。`
  }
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
 * 按草稿事实与交付页重算形式合规检查报告。
 *
 * 定稿写盘与成文复核共用这一处口径：图号是否入图与全案图数取渲染时记录的事实
 * （缺省按图号下限推导）；落版指标与字高取草稿渲染记录（缺省按页面实测宽高构造）。
 * 部署或法域要求字高下限而缺少字高量测时，显式记未评估而不是静默通过。
 * @param input - 冻结页 SVG、草稿图面事实与目标法域。
 * @returns 形式合规检查报告。
 */
export function draftComplianceReport(input: {
  readonly svg: string
  readonly facts: DraftFigureFacts
  readonly office: DraftReviewOffice
}): FigureCheckReport {
  const profile = officeProfile(input.office)
  const compliance = input.facts.compliance
  const figureCount = compliance.figureCount ?? Math.max(1, input.facts.figureNumber)
  let hasCaption: boolean
  if (compliance.hasCaption !== undefined) {
    hasCaption = compliance.hasCaption
  } else {
    hasCaption = figureCaption(profile, input.facts.figureNumber, figureCount) !== undefined
  }
  const report = checkFigureRendering(input.svg, {})
  const metrics: DraftComplianceMetrics = compliance.metrics ?? pageMetricsFromReport(report)
  const minStrokeWidthMm = measureMinStrokeWidthMm(input.svg)
  const checks: DrawingComplianceCheck[] = [...drawingComplianceChecks({
    profile,
    style: 'grayscale',
    figureCount,
    hasCaption,
    metrics,
    ...(minStrokeWidthMm === undefined ? {} : { minStrokeWidthMm }),
    ...(compliance.minStrokeWidthThresholdMm === undefined
      ? {}
      : { minStrokeWidthThresholdMm: compliance.minStrokeWidthThresholdMm }),
    ...(compliance.minCharHeightThresholdMm === undefined
      ? {}
      : { minCharHeightThresholdMm: compliance.minCharHeightThresholdMm }),
  })]
  const charHeightRequired = profile.minCharHeightMm !== undefined || compliance.minCharHeightThresholdMm !== undefined
  if (charHeightRequired && metrics.charHeightMm === undefined) {
    checks.push({
      id: 'char-height',
      severity: 'info',
      notAssessed: true,
      message: '缺少图面字高量测：草稿未记录字高（如 Open CAD Studio 出图页），无法评估字高下限',
    })
  }
  return complianceReportFromChecks(checks)
}
