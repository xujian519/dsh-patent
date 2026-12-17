/**
 * 跨图一致性：同一案件多张附图的数字标记归并、跨图名称冲突、图号连续性与
 * 权利要求/说明书引用对齐。
 *
 * 纯函数、无模型依赖。判据本身在 `figure/figure-consistency.ts`；本模块只把
 * `check_patent_figure_consistency` 的输入整理成图面事实，并把统一发现投影回
 * 工具已有的报告字段与四态结论。电学符号与网络（Sati 的 `globalComponents` /
 * `globalNets` / `orphanNets`）不在本模块：电学分析引擎在本仓尚未移植，符号库
 * 与网表没有生产者。
 * @module @deepseek-ai/dsh-patent-tools/figure/figure-set-consistency
 */

import { aggregateFigureStatus, hasNumeralPrefix } from '@deepseek-ai/dsh-patent-core'
import type { FigureCheckOutcome, FigureCheckStatus, FigureFinding } from '@deepseek-ai/dsh-patent-core'
import { evaluateFigureConsistency } from './figure-consistency.ts'
import type { FigureConsistencyConflict } from './figure-consistency.ts'

// 前缀词表与正文标号抽取共用 `patent-core` 的同一份实现，避免两处编号词分叉。
export { hasNumeralPrefix }
export { extractClaimNumeralRefs } from './figure-text.ts'

/** 一张附图参与跨图校验所需的最小事实。 */
export type FigureSetEntry = {
  /** 图号（1 起）。 */
  figureNumber: number
  /** 该图识别出的标记与名称。 */
  components: readonly { readonly refNumber: string; readonly name: string }[]
}

/** 同一数字标记在不同图中的名称不一致。 */
export type FigureSetConflict = FigureConsistencyConflict

/** 跨图一致性报告。 */
export type FigureSetReport = {
  /** 参与校验的附图数量。 */
  figureCount: number
  /** 数字标记的全局索引：同一标记跨图合并后的名称与图号。 */
  numericComponents: Record<string, { name: string; figureNumbers: number[] }>
  /** 跨图名称冲突。 */
  conflicts: FigureSetConflict[]
  /** 1 到最大图号之间缺失的图号。 */
  missingFigureNumbers: number[]
  /** 在输入中重复出现的图号（同一图号标了两张图）。 */
  duplicateFigureNumbers: number[]
  /** 权利要求/说明书引用、但任何图中都未识别的标号。 */
  missingRefs: string[]
  /** 人类可读警告。 */
  warnings: string[]
  /** 四态结论；任一检查未执行时为 `not_assessed`，门禁读本字段。 */
  status: FigureCheckStatus
  /** 文本摘要。 */
  summary: string
}

/**
 * 把跨图一致性报告映射为阻断级发现。
 * @param report - 跨图一致性报告或其中的事实子集。
 * @param refContext - 缺失标号的正文来源描述。
 * @returns 阻断级发现。
 */
export function setConsistencyFindings(
  report: Pick<FigureSetReport, 'conflicts' | 'missingFigureNumbers' | 'duplicateFigureNumbers' | 'missingRefs'>,
  refContext = '权利要求/说明书',
): FigureFinding[] {
  return [
    ...report.conflicts.map(conflict => ({
      check: 'name-conflict',
      severity: 'blocking' as const,
      message: conflict.message,
    })),
    ...report.missingFigureNumbers.map(number => ({
      check: 'figure-number-gap',
      severity: 'blocking' as const,
      message: `缺失图号 ${String(number)}`,
    })),
    ...report.duplicateFigureNumbers.map(number => ({
      check: 'figure-number-duplicate',
      severity: 'blocking' as const,
      message: `重复图号 ${String(number)}`,
    })),
    ...report.missingRefs.map(ref => ({
      check: 'claim-mark-missing',
      severity: 'blocking' as const,
      message: `标记 ${ref} 在${refContext}中出现，但任何附图都未识别`,
    })),
  ]
}

/**
 * 检查多个附图分析结果的一致性。
 *
 * 名称冲突只在两侧名称都非空时报告：空名称是识别缺口，不是「名称不同」。
 * 权利要求对齐仅在附图中确实存在数字标记时启用，否则电学案的普通数字会被判成
 * 「未在附图中识别」的假警告。
 * @param figures - 各图的标记清单（未排序时内部按图号排序）。
 * @param claimContext - 权利要求或说明书文本，用于提取期望出现的标记。
 * @returns 跨图一致性报告。
 */
export function checkFigureSetConsistency(
  figures: readonly FigureSetEntry[],
  claimContext?: string,
): FigureSetReport {
  const evaluation = evaluateFigureConsistency({ figures, claimContext })
  const sorted = [...figures].sort((left, right) => left.figureNumber - right.figureNumber)
  const missingRefs = evaluation.missingRefs
  const conflicts = evaluation.conflicts
  const warnings: string[] = []
  if (evaluation.missingFigureNumbers.length > 0) {
    warnings.push(`附图编号不连续，缺失图号：${evaluation.missingFigureNumbers.join(', ')}`)
  }
  if (evaluation.duplicateFigureNumbers.length > 0) {
    warnings.push(`附图编号重复：${evaluation.duplicateFigureNumbers.join(', ')}`)
  }
  warnings.push(...conflicts.map(conflict => conflict.message))
  if (missingRefs.length > 0) {
    warnings.push(`权利要求/说明书中引用但未在附图中识别：${missingRefs.join(', ')}`)
  }

  // 权利要求对齐只有在正文确实给出引用且图面确实有数字标号时才可判定：
  // 没有正文是未评估；图面只有 R1 这类非数字标号时该维度不适用，不报假缺陷。
  const numericRefs = Object.keys(evaluation.numericComponents)
  let claimAlignment: FigureCheckStatus = 'passed'
  if (sorted.length === 0) claimAlignment = 'not_applicable'
  else if (!evaluation.claimContextChecked) claimAlignment = 'not_assessed'
  else if (numericRefs.length === 0) {
    claimAlignment = evaluation.claimContextRefs.length > 0 ? 'not_assessed' : 'not_applicable'
  }

  const outcomes: FigureCheckOutcome[] = [
    { check: 'numeric-consistency', status: sorted.length === 0 ? 'not_applicable' : 'passed' },
    { check: 'figure-numbering', status: sorted.length === 0 ? 'not_applicable' : 'passed' },
    { check: 'claim-alignment', status: claimAlignment },
  ]
  const blockingFindings = setConsistencyFindings({
    conflicts,
    missingFigureNumbers: evaluation.missingFigureNumbers,
    duplicateFigureNumbers: evaluation.duplicateFigureNumbers,
    missingRefs,
  })
  const status = aggregateFigureStatus(outcomes, blockingFindings)
  const summary = buildSummary({
    figureCount: sorted.length,
    componentCount: numericRefs.length,
    conflictCount: conflicts.length,
    missingFigureCount: evaluation.missingFigureNumbers.length,
    duplicateFigureCount: evaluation.duplicateFigureNumbers.length,
    missingRefCount: missingRefs.length,
    status,
    claimAlignment,
  })

  return {
    figureCount: sorted.length,
    numericComponents: evaluation.numericComponents,
    conflicts,
    missingFigureNumbers: evaluation.missingFigureNumbers,
    duplicateFigureNumbers: evaluation.duplicateFigureNumbers,
    missingRefs,
    warnings,
    status,
    summary,
  }
}

/** 摘要：只报出发生过的事，通过时明说通过。 */
function buildSummary(stats: {
  figureCount: number
  componentCount: number
  conflictCount: number
  missingFigureCount: number
  duplicateFigureCount: number
  missingRefCount: number
  status: FigureCheckStatus
  claimAlignment: FigureCheckStatus
}): string {
  const parts = [`附图 ${String(stats.figureCount)} 张，合并识别 ${String(stats.componentCount)} 个数字标记。`]
  if (stats.conflictCount > 0) parts.push(`跨图标记冲突 ${String(stats.conflictCount)} 处。`)
  if (stats.missingFigureCount > 0) parts.push(`缺失图号 ${String(stats.missingFigureCount)} 个。`)
  if (stats.duplicateFigureCount > 0) parts.push(`重复图号 ${String(stats.duplicateFigureCount)} 个。`)
  if (stats.missingRefCount > 0) parts.push(`权利要求/说明书中有 ${String(stats.missingRefCount)} 个引用未在附图中识别。`)
  if (stats.claimAlignment === 'not_assessed') parts.push('权利要求/说明书对齐未评估（未提供正文，或图面无数字标号可比）。')
  if (stats.claimAlignment === 'not_applicable') parts.push('数字标号对齐不适用（无数字标号）。')
  if (stats.status === 'passed') parts.push('跨图一致性检查通过。')
  return parts.join('')
}
