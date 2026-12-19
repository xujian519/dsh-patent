/**
 * 缩印样张的人工确认与四态报告：逐样张摘要绑定，换图、重排或参数变化后旧确认失效。
 * @module @deepseek-ai/dsh-patent-tools/figure/reduced-copy-review
 */

import { aggregateFigureStatus } from '@deepseek-ai/dsh-patent-core'
import type {
  FigureAssessmentIssue,
  FigureCheckOutcome,
  FigureCheckReport,
  FigureFinding,
} from '@deepseek-ai/dsh-patent-core'
import { formatMm as fmtMm } from './mm-primitives.ts'
import type {
  ReducedCopyLocator,
  ReducedCopySampleKind,
  ReducedCopySampleSet,
} from './reduced-copy.ts'

/** 人工确认记录：逐样张摘要绑定，换图后旧记录不成立。 */
export type ReducedCopyConfirmation = {
  /** 确认记录版本。 */
  readonly version: 1
  /** 人工结论。 */
  readonly decision: 'approved' | 'rejected'
  /** 复核人。 */
  readonly reviewer: string
  /** 复核时间（调用方给出的 ISO 文本）。 */
  readonly reviewedAt: string
  /** 被确认的图形本体引用。 */
  readonly sourceRef: string
  /** 被确认的布局摘要。 */
  readonly layoutDigest: string
  /** 逐样张摘要。 */
  readonly sampleDigests: Readonly<Record<ReducedCopySampleKind, string>>
  /** 被确认的量测版本。 */
  readonly measurementVersion: number
  /** 被确认的量测参数摘要。 */
  readonly paramsDigest: string
  /** 复核备注。 */
  readonly note?: string
}

/** 创建人工确认的输入。 */
export type ReducedCopyConfirmationInput = {
  /** 已生成的样张集合。 */
  readonly sampleSet: ReducedCopySampleSet
  /** 人工结论。 */
  readonly decision: 'approved' | 'rejected'
  /** 复核人。 */
  readonly reviewer: string
  /** 复核时间（调用方给出的 ISO 文本）。 */
  readonly reviewedAt: string
  /** 复核备注。 */
  readonly note?: string
}

/** 确认记录与当前样张不一致或未满足条件的问题码。 */
export type ReducedCopyConfirmationIssueCode =
  | 'not-assessed'
  | 'rejected'
  | 'stale-source'
  | 'stale-layout'
  | 'stale-sample'
  | 'stale-params'
  | 'failed'
  | 'not-measured'

/** 一条确认问题。 */
export type ReducedCopyConfirmationIssue = {
  /** 稳定问题码。 */
  readonly code: ReducedCopyConfirmationIssueCode
  /** 面向调用方的说明。 */
  readonly message: string
}

/** 样张类别的中文标签。 */
const KIND_LABELS: Readonly<Record<ReducedCopySampleKind, string>> = {
  'original-size': '原尺寸',
  'linear-two-thirds': '线性 2/3',
  'abstract-40x60': '40×60 毫米摘要',
}

/**
 * 样张类别标签。
 * @param kind - 样张类别。
 * @returns 中文标签。
 */
function kindLabel(kind: ReducedCopySampleKind): string {
  return KIND_LABELS[kind]
}

/**
 * 记录人工复核结论；逐样张摘要、布局摘要与量测参数一并绑定。
 * @param input - 样张集合、结论、复核人与时间。
 * @returns 人工确认记录。
 * @throws RangeError 复核人或时间为空、或批准时存在未量测/阻断样张时。
 */
export function createReducedCopyConfirmation(input: ReducedCopyConfirmationInput): ReducedCopyConfirmation {
  if (input.reviewer.trim() === '') throw /* plain-error: 人工确认工厂对空复核人按文档契约抛 RangeError */ new RangeError('复核人不能为空')
  if (input.reviewedAt.trim() === '') throw /* plain-error: 人工确认工厂对空复核时间按文档契约抛 RangeError */ new RangeError('复核时间不能为空')
  const { sampleSet } = input
  if (input.decision === 'approved') {
    const unmeasured = sampleSet.samples.filter(sample => sample.status === 'not_assessed')
    if (unmeasured.length > 0) {
      throw /* plain-error: 存在未量测样张时按确认契约拒绝，抛 RangeError 报告原因 */ new RangeError(
        `存在未量测样张（${unmeasured.map(sample => kindLabel(sample.kind)).join('、')}），不能确认通过：未量测不得冒充通过`,
      )
    }
    const failed = sampleSet.samples.filter(sample => sample.status === 'failed')
    if (failed.length > 0) {
      throw /* plain-error: 存在阻断级样张发现时按确认契约拒绝，抛 RangeError 报告原因 */ new RangeError(
        `样张存在阻断级发现（${failed.map(sample => kindLabel(sample.kind)).join('、')}），不能确认通过，请先修正图面`,
      )
    }
  }
  const sampleDigests = {
    'original-size': sampleSet.samples[0].sampleDigest,
    'linear-two-thirds': sampleSet.samples[1].sampleDigest,
    'abstract-40x60': sampleSet.samples[2].sampleDigest,
  } as const
  const first = sampleSet.samples[0]
  return {
    version: 1,
    decision: input.decision,
    reviewer: input.reviewer,
    reviewedAt: input.reviewedAt,
    sourceRef: sampleSet.sourceRef,
    layoutDigest: sampleSet.layoutDigest,
    sampleDigests,
    measurementVersion: first.measurementVersion,
    paramsDigest: sampleSet.paramsDigest,
    ...(input.note === undefined ? {} : { note: input.note }),
  }
}

/**
 * 核对人工确认是否仍绑定当前样张：换图、布局或量测参数变化、样张摘要不一致、
 * 未量测或未批准都返回问题。
 * @param sampleSet - 当前样张集合。
 * @param confirmation - 人工确认记录；缺省表示尚未确认。
 * @returns 问题列表；空数组表示确认有效且全部样张可放行。
 */
export function reducedCopyConfirmationIssues(
  sampleSet: ReducedCopySampleSet,
  confirmation?: ReducedCopyConfirmation,
): ReducedCopyConfirmationIssue[] {
  if (confirmation === undefined) {
    return [{ code: 'not-assessed', message: '缺少人工复核确认：请对照三张样张确认后再放行' }]
  }
  if (confirmation.decision === 'rejected') {
    return [{ code: 'rejected', message: `${confirmation.reviewer} 于 ${confirmation.reviewedAt} 将缩印样张复核结论为 rejected` }]
  }
  const issues: ReducedCopyConfirmationIssue[] = []
  if (confirmation.sourceRef !== sampleSet.sourceRef) {
    issues.push({
      code: 'stale-source',
      message: `人工确认绑定的原图 ${confirmation.sourceRef} 与当前原图 ${sampleSet.sourceRef} 不一致：换图后旧确认失效`,
    })
  }
  if (confirmation.layoutDigest !== sampleSet.layoutDigest) {
    issues.push({
      code: 'stale-layout',
      message: `人工确认绑定的布局 ${confirmation.layoutDigest} 与当前布局 ${sampleSet.layoutDigest} 不一致：重排后旧确认失效`,
    })
  }
  if (confirmation.measurementVersion !== sampleSet.samples[0].measurementVersion
    || confirmation.paramsDigest !== sampleSet.paramsDigest) {
    issues.push({
      code: 'stale-params',
      message: '人工确认绑定的量测版本或参数与当前样张不一致：重新量测后旧确认失效',
    })
  }
  for (const sample of sampleSet.samples) {
    if (confirmation.sampleDigests[sample.kind] !== sample.sampleDigest) {
      issues.push({
        code: 'stale-sample',
        message: `${kindLabel(sample.kind)}样张摘要与人工确认不一致：样张变化后旧确认失效`,
      })
    }
  }
  for (const sample of sampleSet.samples) {
    if (sample.status === 'not_assessed') {
      issues.push({
        code: 'not-measured',
        message: `${kindLabel(sample.kind)}样张未量测：未量测不得冒充通过`,
      })
    } else if (sample.status === 'failed') {
      issues.push({
        code: 'failed',
        message: `${kindLabel(sample.kind)}样张存在阻断级发现`,
      })
    }
  }
  return issues
}

/**
 * 把样张逐项结果与人工确认投影为四态检查报告，供现有验收聚合消费。
 * @param sampleSet - 当前样张集合。
 * @param confirmation - 人工确认记录；缺省时报告为未评估。
 * @returns 四态检查报告；每项发现绑定样张摘要、量测版本与参数摘要。
 */
export function reducedCopyCheckReport(
  sampleSet: ReducedCopySampleSet,
  confirmation?: ReducedCopyConfirmation,
): FigureCheckReport {
  const findings: FigureFinding[] = []
  const assessmentIssues: FigureAssessmentIssue[] = []
  for (const sample of sampleSet.samples) {
    const label = kindLabel(sample.kind)
    for (const finding of sample.findings) {
      const locator = finding.locator === undefined ? '' : `（定位 ${locatorText(finding.locator)}）`
      findings.push({
        check: finding.check,
        severity: finding.severity,
        message: `${label}样张 ${finding.sampleDigest}（量测 v${String(finding.measurementVersion)}，参数 ${finding.paramsDigest}）${locator}：${finding.message}`,
      })
    }
    for (const issue of sample.assessmentIssues) {
      assessmentIssues.push({
        code: issue.code,
        check: issue.check,
        message: `${label}样张 ${issue.sampleDigest}（量测 v${String(issue.measurementVersion)}，参数 ${issue.paramsDigest}）：${issue.message}`,
      })
    }
  }
  for (const issue of reducedCopyConfirmationIssues(sampleSet, confirmation)) {
    if (issue.code === 'not-assessed' || issue.code === 'not-measured') {
      assessmentIssues.push({
        code: issue.code,
        check: 'reduced-copy-confirmation',
        message: issue.message,
      })
    } else {
      findings.push({
        check: 'reduced-copy-confirmation',
        severity: 'blocking',
        message: issue.message,
      })
    }
  }
  const allNotApplicable = sampleSet.samples.every(sample => sample.status === 'not_applicable')
  let reducedCopyStatus: FigureCheckOutcome['status']
  if (assessmentIssues.length > 0) reducedCopyStatus = 'not_assessed'
  else if (allNotApplicable) reducedCopyStatus = 'not_applicable'
  else reducedCopyStatus = 'passed'
  const outcomes: FigureCheckOutcome[] = [{
    check: 'reduced-copy',
    status: reducedCopyStatus,
  }]
  const status = aggregateFigureStatus(outcomes, findings)
  const blocking = findings.filter(finding => finding.severity === 'blocking').length
  const advisory = findings.length - blocking
  const notes: string[] = []
  if (blocking > 0) notes.push(`${String(blocking)} 条阻断级发现`)
  if (assessmentIssues.length > 0) notes.push(`${String(assessmentIssues.length)} 项未评估或未量测`)
  if (advisory > 0) notes.push(`${String(advisory)} 条提示`)
  const summary = notes.length === 0
    ? '缩印样张逐项量测通过，人工确认与当前样张一致。'
    : `缩印样张：${notes.join('；')}。`
  return { status, findings, assessmentIssues, summary }
}

/**
 * 定位的文字表示（坐标两位小数，文字加引号）。
 * @param locator - 定位。
 * @returns 可读文本。
 */
function locatorText(locator: ReducedCopyLocator): string {
  const parts: string[] = []
  if (locator.text !== undefined) parts.push(`文字「${locator.text}」`)
  if (locator.coordinates !== undefined) {
    parts.push(`x=${fmtMm(locator.coordinates.xMm, 2)}、y=${fmtMm(locator.coordinates.yMm, 2)} 毫米`)
  }
  return parts.join('，')
}
