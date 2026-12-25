/**
 * CAD 几何准入的纯评估器。
 *
 * 本模块不读文件、不启动子进程，只消费宿主已核验的来源与几何测量证据。
 * 它区分“示意图提示”和“正式图准入”，并把缺证据保留为 `not_assessed`，
 * 不让调用方用空发现推断通过。
 * @module @deepseek-ai/dsh-patent-tools/figure/cad-admission
 */

import { aggregateFigureStatus } from '@deepseek-ai/dsh-patent-core'
import type {
  FigureAssessmentIssue,
  FigureCheckOutcome,
  FigureCheckReport,
  FigureFinding,
  SourceContentRef,
} from '@deepseek-ai/dsh-patent-core'
import type { VerifiedCadSource } from './pdir/cad-source-store.ts'

/** 准入采用的附图用途；只有正式用途会把几何缺陷作为阻断发现。 */
export type CadAdmissionPurpose = 'schematic' | 'formal-structure' | 'formal-assembly'

/** 准入报告如何作用于构建门禁。 */
export type CadAdmissionGateMode = 'off' | 'warning' | 'error'

/** 构建方按档位对一份客观准入报告得到的处置。 */
export type CadAdmissionDisposition = 'accepted' | 'warning' | 'blocked'

/** 可供 `Config.cadAdmission` 覆盖的准入阈值。 */
export interface CadAdmissionConfig {
  /** 本批评定规则版本；豁免必须精确绑定它。 */
  readonly rulesVersion?: 1
  /** 缺省 `off`，不改变旧部署的阻断行为。 */
  readonly gate?: CadAdmissionGateMode
  /** 要求 FreeCAD 复算的实体有效。 */
  readonly requireValidShape?: boolean
  /** 要求实体由闭合壳构成。 */
  readonly requireClosedShell?: boolean
  /** 要求实体在 FreeCAD 检查中为流形。 */
  readonly requireManifold?: boolean
  /** 是否评估装配干涉体积。 */
  readonly requireInterferenceCheck?: boolean
  /** 允许的最大零件干涉体积（立方毫米）。 */
  readonly maxInterferenceMm3?: number
  /** 是否评估最小壁厚。 */
  readonly requireWallThicknessCheck?: boolean
  /** 允许的最小壁厚（毫米）。 */
  readonly minWallThicknessMm?: number
}

/** 全部默认值已解析的准入配置。 */
export type ResolvedCadAdmissionConfig = Required<CadAdmissionConfig>

/** 未经覆盖时的准入阈值；正式构建还须显式开启门禁档位。 */
export const DEFAULT_CAD_ADMISSION_CONFIG: Readonly<ResolvedCadAdmissionConfig> = Object.freeze({
  rulesVersion: 1,
  gate: 'off',
  requireValidShape: true,
  requireClosedShell: true,
  requireManifold: true,
  requireInterferenceCheck: true,
  maxInterferenceMm3: 0,
  requireWallThicknessCheck: true,
  minWallThicknessMm: 1,
})

/**
 * 解析准入配置，把所有缺省集中到一处。
 * @param config - 部署配置或部分覆盖值。
 * @returns 字段完整、可交给评估器的配置。
 */
export function resolveCadAdmissionConfig(config: CadAdmissionConfig = {}): ResolvedCadAdmissionConfig {
  return {
    rulesVersion: config.rulesVersion ?? DEFAULT_CAD_ADMISSION_CONFIG.rulesVersion,
    gate: config.gate ?? DEFAULT_CAD_ADMISSION_CONFIG.gate,
    requireValidShape: config.requireValidShape ?? DEFAULT_CAD_ADMISSION_CONFIG.requireValidShape,
    requireClosedShell: config.requireClosedShell ?? DEFAULT_CAD_ADMISSION_CONFIG.requireClosedShell,
    requireManifold: config.requireManifold ?? DEFAULT_CAD_ADMISSION_CONFIG.requireManifold,
    requireInterferenceCheck: config.requireInterferenceCheck ?? DEFAULT_CAD_ADMISSION_CONFIG.requireInterferenceCheck,
    maxInterferenceMm3: config.maxInterferenceMm3 ?? DEFAULT_CAD_ADMISSION_CONFIG.maxInterferenceMm3,
    requireWallThicknessCheck: config.requireWallThicknessCheck ?? DEFAULT_CAD_ADMISSION_CONFIG.requireWallThicknessCheck,
    minWallThicknessMm: config.minWallThicknessMm ?? DEFAULT_CAD_ADMISSION_CONFIG.minWallThicknessMm,
  }
}

/** 测量来源；宿主复算与提供方自报不能混成同一种证据。 */
export type CadGeometryEvidenceSource = {
  readonly kind: 'host-freecad' | 'provider'
  readonly implementation: string
  readonly version: string
}

/** 一份模型证据；`null` 表示该几何属性未评估，不能当作通过。 */
export type CadGeometryEvidence = {
  readonly modelSha256: string
  readonly source: CadGeometryEvidenceSource
  /** 宿主能否不依赖提供方重算这份证据。 */
  readonly recomputable: boolean
  readonly shapeNull: boolean
  readonly isValid: boolean
  readonly faces: number
  readonly edges: number
  readonly closedShell: boolean | null
  readonly manifold: boolean | null
  readonly volumeMm3: number | null
  readonly boundingBoxMm: readonly [number, number, number] | null
  readonly interferenceVolumeMm3?: number | null
  readonly minWallThicknessMm?: number | null
}

/** 锚点的投影可见性；未评估不会被当作可见。 */
export type CadAdmissionAnchorEvidence = {
  readonly componentId: string
  readonly status: 'visible' | 'occluded' | 'not_assessed'
}

/** 映射解析结果；与锚点可见性一起决定必需标号是否可用。 */
export type CadAdmissionMappingEvidence = {
  readonly resolution: 'resolved' | 'ambiguous' | 'missing' | 'not_assessed'
  readonly anchors?: readonly CadAdmissionAnchorEvidence[]
}

/** 纯评估器输入；结构化接受已核验来源，不要求调用方伪造文件路径。 */
export type CadAdmissionInput = {
  readonly purpose: CadAdmissionPurpose
  readonly source?: Pick<VerifiedCadSource, 'bundleRef' | 'exportFiles'> & {
    readonly evidenceLevel?: VerifiedCadSource['evidenceLevel']
  }
  readonly geometry?: readonly CadGeometryEvidence[]
  readonly mapping?: CadAdmissionMappingEvidence
  readonly config: CadAdmissionConfig
}

/** 带可选模型绑定字段的准入发现，供按模型精确豁免。 */
export type CadAdmissionFinding = FigureFinding & {
  readonly modelSha256?: string
  readonly waived?: true
  readonly waiverRef?: string
  readonly waiverReceiptRef?: string
}

/** 带规则版本和分项结果的结构化准入报告。 */
export type CadAdmissionReport = Omit<FigureCheckReport, 'findings'> & {
  readonly purpose: CadAdmissionPurpose
  readonly rulesVersion: number
  readonly outcomes: readonly FigureCheckOutcome[]
  readonly findings: readonly CadAdmissionFinding[]
  readonly modelRefs: readonly SourceContentRef[]
  /** 证据与原文件绑定失败等完整性错误，任何档位都必须阻断。 */
  readonly integrityFailed: boolean
}

type FindingSeverity = 'advisory' | 'blocking'

function severityFor(purpose: CadAdmissionPurpose): FindingSeverity {
  return purpose === 'schematic' ? 'advisory' : 'blocking'
}

function failedStatus(severity: FindingSeverity): 'passed' | 'failed' {
  return severity === 'blocking' ? 'failed' : 'passed'
}

function addMeasuredCheck(
  outcomes: FigureCheckOutcome[],
  findings: CadAdmissionFinding[],
  issues: FigureAssessmentIssue[],
  args: {
    readonly check: string
    readonly purpose: CadAdmissionPurpose
    readonly modelSha256: string
    readonly measured: boolean
    readonly passed: boolean
    readonly failure: string
    readonly missing: string
  },
): void {
  if (!args.measured) {
    outcomes.push({ check: args.check, status: 'not_assessed' })
    issues.push({
      code: 'not-measured',
      check: args.check,
      message: `${args.modelSha256}: ${args.missing}`,
    })
    return
  }
  if (args.passed) {
    outcomes.push({ check: args.check, status: 'passed' })
    return
  }
  const severity = severityFor(args.purpose)
  outcomes.push({ check: args.check, status: failedStatus(severity) })
  findings.push({
    check: args.check,
    severity,
    modelSha256: args.modelSha256,
    message: `${args.modelSha256}: ${args.failure}`,
  })
}

function evaluateGeometry(
  input: CadAdmissionInput,
  config: ResolvedCadAdmissionConfig,
  outcomes: FigureCheckOutcome[],
  findings: CadAdmissionFinding[],
  issues: FigureAssessmentIssue[],
): boolean {
  const expected = input.source?.exportFiles.map(file => file.source) ?? []
  const evidence = input.geometry ?? []
  let integrityFailed = false
  const expectedDigests = new Set(expected.map(source => source.sha256))
  for (const item of evidence) {
    if (expectedDigests.has(item.modelSha256)) continue
    integrityFailed = true
    findings.push({
      check: 'cad-geometry-evidence',
      severity: 'blocking',
      modelSha256: item.modelSha256,
      message: `几何证据声明的模型摘要 ${item.modelSha256} 不在已核验来源中`,
    })
  }
  if (!integrityFailed) outcomes.push({ check: 'cad-geometry-evidence', status: 'passed' })
  else outcomes.push({ check: 'cad-geometry-evidence', status: 'failed' })
  if (expected.length === 0) {
    outcomes.push({ check: 'cad-geometry-evidence', status: 'not_assessed' })
    issues.push({
      code: 'missing-evidence',
      check: 'cad-geometry-evidence',
      message: '已绑定 CAD 来源没有可评估的导出模型，几何准入不能判为通过',
    })
  }

  for (const model of expected) {
    const measured = evidence.find(item => item.modelSha256 === model.sha256)
    if (measured === undefined) {
      outcomes.push({ check: 'cad-geometry-evidence', status: 'not_assessed' })
      issues.push({
        code: 'missing-evidence',
        check: 'cad-geometry-evidence',
        message: `模型 ${model.ref}（${model.sha256}）缺少几何预检证据`,
      })
      continue
    }
    if (config.requireValidShape) {
      const passed = !measured.shapeNull && measured.isValid
      const failure = measured.shapeNull ? 'FreeCAD 未读出有效 shape' : 'FreeCAD isValid() 返回 false'
      addMeasuredCheck(outcomes, findings, issues, {
        check: 'cad-shape-valid',
        purpose: input.purpose,
        modelSha256: model.sha256,
        measured: true,
        passed,
        failure,
        missing: '缺少实体有效性测量',
      })
    }
    if (config.requireClosedShell) {
      addMeasuredCheck(outcomes, findings, issues, {
        check: 'cad-shell-closed',
        purpose: input.purpose,
        modelSha256: model.sha256,
        measured: measured.closedShell !== null,
        passed: measured.closedShell === true,
        failure: '模型不是闭合壳',
        missing: '缺少闭合壳测量',
      })
    }
    if (config.requireManifold) {
      addMeasuredCheck(outcomes, findings, issues, {
        check: 'cad-manifold',
        purpose: input.purpose,
        modelSha256: model.sha256,
        measured: measured.manifold !== null,
        passed: measured.manifold === true,
        failure: '模型不是流形',
        missing: '缺少流形测量',
      })
    }
    if (config.requireInterferenceCheck) {
      const volume = measured.interferenceVolumeMm3
      addMeasuredCheck(outcomes, findings, issues, {
        check: 'cad-interference-limit',
        purpose: input.purpose,
        modelSha256: model.sha256,
        measured: typeof volume === 'number',
        passed: typeof volume === 'number' && volume <= config.maxInterferenceMm3,
        failure: `干涉体积 ${String(volume)} mm³ 超过上限 ${String(config.maxInterferenceMm3)} mm³`,
        missing: '缺少装配干涉测量',
      })
    }
    if (config.requireWallThicknessCheck) {
      const thickness = measured.minWallThicknessMm
      addMeasuredCheck(outcomes, findings, issues, {
        check: 'cad-min-wall-thickness',
        purpose: input.purpose,
        modelSha256: model.sha256,
        measured: typeof thickness === 'number',
        passed: typeof thickness === 'number' && thickness >= config.minWallThicknessMm,
        failure: `最小壁厚 ${String(thickness)} mm 低于下限 ${String(config.minWallThicknessMm)} mm`,
        missing: '缺少最小壁厚测量',
      })
    }
  }
  return integrityFailed
}

function evaluateMapping(
  input: CadAdmissionInput,
  outcomes: FigureCheckOutcome[],
  findings: CadAdmissionFinding[],
  issues: FigureAssessmentIssue[],
): void {
  const mapping = input.mapping
  if (mapping === undefined) {
    outcomes.push({ check: 'cad-mapping-anchors', status: 'not_applicable' })
    return
  }
  if (mapping.resolution === 'not_assessed') {
    outcomes.push({ check: 'cad-mapping-anchors', status: 'not_assessed' })
    issues.push({ code: 'source-not-assessed', check: 'cad-mapping-anchors', message: 'CAD 部件映射尚未评估' })
    return
  }
  const resolutionFailed = mapping.resolution !== 'resolved'
  const anchors = mapping.anchors ?? []
  const hidden = anchors.filter(anchor => anchor.status === 'occluded')
  const unassessed = anchors.filter(anchor => anchor.status === 'not_assessed')
  if (resolutionFailed) {
    const severity = severityFor(input.purpose)
    outcomes.push({ check: 'cad-mapping-anchors', status: failedStatus(severity) })
    findings.push({
      check: 'cad-mapping-anchors',
      severity,
      message: `CAD 映射解析状态为 ${mapping.resolution}`,
    })
  }
  if (hidden.length > 0) {
    const severity = severityFor(input.purpose)
    outcomes.push({ check: 'cad-mapping-anchors', status: failedStatus(severity) })
    findings.push({
      check: 'cad-mapping-anchors',
      severity,
      message: `必需锚点被遮挡：${hidden.map(anchor => anchor.componentId).join('、')}`,
    })
  }
  if (unassessed.length > 0) {
    outcomes.push({ check: 'cad-mapping-anchors', status: 'not_assessed' })
    issues.push({
      code: 'annotation-visibility-not-assessed',
      check: 'cad-mapping-anchors',
      message: `必需锚点可见性未评估：${unassessed.map(anchor => anchor.componentId).join('、')}`,
    })
  }
  if (!resolutionFailed && hidden.length === 0 && unassessed.length === 0) {
    outcomes.push({ check: 'cad-mapping-anchors', status: 'passed' })
  }
}

/**
 * 评估已核验 CAD 来源的几何准入。
 * @param input - 用途、来源、几何与映射证据以及已解析配置。
 * @returns 四态报告；正式用途的缺失证据为 `not_assessed`，已测失败为 `failed`。
 */
export function evaluateCadAdmission(input: CadAdmissionInput): CadAdmissionReport {
  const config = resolveCadAdmissionConfig(input.config)
  if (input.source === undefined) {
    return {
      status: 'not_applicable',
      findings: [],
      assessmentIssues: [],
      summary: '本次附图没有绑定 CAD 来源，几何准入不适用',
      purpose: input.purpose,
      rulesVersion: config.rulesVersion,
      outcomes: [{ check: 'cad-source-binding', status: 'not_applicable' }],
      modelRefs: [],
      integrityFailed: false,
    }
  }
  const findings: CadAdmissionFinding[] = []
  const assessmentIssues: FigureAssessmentIssue[] = []
  const outcomes: FigureCheckOutcome[] = [{ check: 'cad-source-binding', status: 'passed' }]
  const integrityFailed = evaluateGeometry(input, config, outcomes, findings, assessmentIssues)
  evaluateMapping(input, outcomes, findings, assessmentIssues)
  const status = aggregateFigureStatus(outcomes, findings)
  let summary: string
  if (status === 'passed') {
    summary = 'CAD 几何准入检查通过'
  } else if (status === 'failed') {
    summary = 'CAD 几何准入检查发现阻断项'
  } else if (status === 'not_assessed') {
    summary = 'CAD 几何准入尚未完成评估'
  } else {
    summary = 'CAD 几何准入不适用'
  }
  return {
    status,
    findings,
    assessmentIssues,
    summary,
    purpose: input.purpose,
    rulesVersion: config.rulesVersion,
    outcomes,
    modelRefs: input.source.exportFiles.map(file => file.source),
    integrityFailed,
  }
}

/**
 * 把客观报告映射为构建门禁处置，不改写报告自身的四态结论。
 * @param report - 准入报告。
 * @param gate - 当前部署的准入档位。
 * @returns 接受、警告或阻断的处置。
 */
export function cadAdmissionDisposition(
  report: CadAdmissionReport,
  gate: CadAdmissionGateMode,
): CadAdmissionDisposition {
  if (report.integrityFailed) return 'blocked'
  if (report.status === 'passed' || report.status === 'not_applicable') return 'accepted'
  if (gate === 'error') return 'blocked'
  if (gate === 'warning') return 'warning'
  return 'accepted'
}
