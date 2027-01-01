/**
 * 附图检查的四态、三档与聚合规则。
 *
 * 四态是交付门禁的共同语言：`findings.length === 0` 不再代表通过，未量测与
 * 未执行必须显式记为 `not_assessed`。三档只决定单项发现对状态的影响；门禁以
 * 生成侧的 `blocking` 口径为准。
 * @module @deepseek-ai/dsh-patent-core/figure/status
 */

/** 一项检查的四态结果。 */
export type FigureCheckStatus = 'passed' | 'failed' | 'not_assessed' | 'not_applicable'

/** 发现的三档严重度；`manual` 表示机器不判、需代理师确认。 */
export type FigureSeverity = 'blocking' | 'advisory' | 'manual'

/** 一条可定位的检查发现。 */
export type FigureFinding = {
  /** 稳定检查标识（如 `missing-mark`）。 */
  readonly check: string
  readonly severity: FigureSeverity
  readonly message: string
  /** 图号、视图、标号或段落定位。 */
  readonly locator?: {
    readonly figureNumber: number
    readonly view?: string
    readonly numeral?: string
    readonly paragraph?: string
  }
}

/** 已发布的评估缺口分类。 */
export type FigureAssessmentCode =
  | 'not-assessed'
  | 'not-measured'
  | 'missing-evidence'
  | 'source-not-assessed'
  | 'semantic-not-approved'
  | 'annotation-geometry-missing'
  | 'annotation-visibility-not-assessed'
  | 'annotation-anchor-unbound'
  /** 图型或输入不受支持；由期望清单从 PDIR 事项透传。 */
  | 'unsupported'
  /** 宿主缺少该检查所需的能力；由期望清单从 PDIR 事项透传。 */
  | 'missing-capability'
  /** 输入不满足检查前提；由期望清单从 PDIR 事项透传。 */
  | 'invalid-input'

/** 检查未能形成发现时的结构化原因（如输入不支持、缺少能力）。 */
export type FigureAssessmentIssue = {
  /** 封闭错误码；消费方按判别符分支。 */
  readonly code: FigureAssessmentCode
  /** 产生该事项的检查标识。 */
  readonly check: string
  /** 该事项定位的图号；输入不涉及单图或无法定位时省略。 */
  readonly figureNumber?: number
  readonly message: string
}

/** 一项检查的声明式结果。 */
export type FigureCheckOutcome = {
  /** 稳定检查标识。 */
  readonly check: string
  readonly status: FigureCheckStatus
}

/** 一份完整的检查报告；`status` 是门禁唯一读取的结论。 */
export type FigureCheckReport = {
  readonly status: FigureCheckStatus
  readonly findings: readonly FigureFinding[]
  readonly assessmentIssues: readonly FigureAssessmentIssue[]
  readonly summary: string
}

/**
 * 按四态与三档聚合总体状态。
 *
 * 规则：任一 `blocking` 发现或任一检查结果为 `failed` 时为 `failed`；无失败但
 * 存在 `manual` 发现、或任一检查未评估时为 `not_assessed`；全部检查不适用时为
 * `not_applicable`；其余为 `passed`。`advisory` 不改变状态。调用方必须为每个
 * 已执行的检查提供 outcome；没有 outcome 也没有发现时按未评估处理，不能用空发现
 * 冒充通过。
 * @param outcomes - 各检查的完成状态；未执行的检查应显式写 `not_assessed`。
 * @param findings - 已产生的发现；严重度决定覆盖关系。
 * @returns 聚合后的总体状态。
 */
export function aggregateFigureStatus(
  outcomes: readonly FigureCheckOutcome[],
  findings: readonly FigureFinding[] = [],
): FigureCheckStatus {
  if (findings.some(finding => finding.severity === 'blocking')) return 'failed'
  if (outcomes.some(outcome => outcome.status === 'failed')) return 'failed'
  if (findings.some(finding => finding.severity === 'manual')) return 'not_assessed'
  if (outcomes.length === 0) return 'not_assessed'
  if (outcomes.some(outcome => outcome.status === 'not_assessed')) return 'not_assessed'
  if (outcomes.every(outcome => outcome.status === 'not_applicable')) return 'not_applicable'
  return 'passed'
}

/**
 * 判断一份检查报告是否只因 `not-measured` 未量测而降级为 `not_assessed`。
 *
 * draft 证据等级按「error 级发现为 0」放行：`not-measured` 是诚实降级而非图面缺陷，
 * 因此只在报告没有阻断或人工确认发现、且全部评估缺口都是 `not-measured` 时返回 true。
 * 该函数不改变报告本身的四态，调用方按证据等级显式套用。
 * @param report - 检查报告。
 * @returns 仅由 `not-measured` 造成的未评估时为 true。
 */
export function isNotMeasuredOnlyReport(report: FigureCheckReport): boolean {
  return report.status === 'not_assessed'
    && report.assessmentIssues.length > 0
    && report.assessmentIssues.every(issue => issue.code === 'not-measured')
    && report.findings.every(finding => finding.severity === 'advisory')
}
