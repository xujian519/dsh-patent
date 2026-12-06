/**
 * 跨图一致性：同一案件多张附图的数字标记归并、跨图名称冲突、图号连续性与
 * 权利要求/说明书引用对齐。
 *
 * 纯函数、无模型依赖：输入是各图已识别的标记（`analyze_patent_figure` 的结果），
 * 输出可直接判定的报告，使识图结论从自由文本变成可校验结果。电学符号与网络
 * （Sati 的 `globalComponents` / `globalNets` / `orphanNets`）不在本模块：电学
 * 分析引擎在本仓尚未移植，符号库与网表没有生产者。
 * @module @deepseek-ai/dsh-patent-tools/figure/figure-set-consistency
 */

import { aggregateFigureStatus, hasNumeralPrefix } from '@deepseek-ai/dsh-patent-core'
import type { FigureCheckOutcome, FigureCheckStatus, FigureFinding } from '@deepseek-ai/dsh-patent-core'
import { capturedNumeral, compareNumerals, createBareRefPattern, createBracketedRefPattern, normalizeNumeral } from './numeral-token.ts'

// 前缀词表与正文标号抽取共用 `patent-core` 的同一份实现，避免两处编号词分叉。
export { hasNumeralPrefix }

/** `matchAll` 的匹配对象总带 `index`。 */
function matchOffset(match: RegExpExecArray): number {
  return match.index
}

/** 日期语境词：出现在四位数字之前时，这个数字是年份而不是部件标号。 */
const DATE_CONTEXT = /(?:申请|公开|公告|授权|优先权|专利|受理|提交|年|月|日)\s*$/

/** 回看日期语境词的字符数（「申请日(2023)」里前文到标号不超过 3 个字符）。 */
const DATE_CONTEXT_WINDOW = 12

/**
 * 四位数字是否其实是年份。
 *
 * 标号词法放宽到四位后，`申请日(2023)` 这类写法会被抽成标号 2023，再在「图中无
 * 此号」处报成假阳性。判据同时要求数值落在 1900–2099 与前文是日期语境，两者都
 * 满足才当年份；`壳体(2023)` 这种没有日期语境的四位标号照常参与比对。
 * @param token - 已归一的标号。
 * @param before - 标号之前的原文。
 * @returns 命中日期语境且数值落在年份区间时 true。
 */
function isYearLikeRef(token: string, before: string): boolean {
  if (token.length !== 4) return false
  const value = Number(token)
  if (value < 1900 || value > 2099) return false
  return DATE_CONTEXT.test(before.slice(-DATE_CONTEXT_WINDOW))
}

/**
 * 抽取权利要求/说明书中的附图标记（机械/实用新型口径：`壳体(10)`、`盖板20`、`阀座(1a)`）。
 *
 * 标号词法来自 `numeral-token`：检查侧接受字母后缀，使真实文本中的 `1a` 能被
 * 抽取出来参与比对，而不是静默退出校验。
 * @param text - 权利要求书或说明书正文。
 * @param limit - 最多收集的标记数。
 * @returns 去重并按标号数值升序排列的标记。
 */
export function extractClaimNumeralRefs(text: string | undefined, limit = 40): string[] {
  if (text === undefined || text === '') return []
  const found = new Set<string>()
  // ① 括号形：`(10)` / `（10）`；边界由共享词法提供，防四位年份被截出三位数字。
  for (const match of text.matchAll(createBracketedRefPattern())) {
    const token = capturedNumeral(match)
    const before = text.slice(0, matchOffset(match))
    if (hasNumeralPrefix(before) || isYearLikeRef(token, before)) continue
    found.add(token)
    if (found.size >= limit) return [...found].sort(compareNumerals)
  }
  // ② 直连形：≥2 个汉字直接跟标号，其后是列举分隔符或行尾；只认枚举式裸标记，
  //    避免把数量词/数值范围判成附图标记。
  for (const match of text.matchAll(createBareRefPattern())) {
    const raw = match.slice(1).join('')
    const token = capturedNumeral(match)
    const tokenStart = matchOffset(match) + match[0].length - raw.length
    const before = text.slice(0, tokenStart)
    if (hasNumeralPrefix(before) || isYearLikeRef(token, before)) continue
    found.add(token)
    if (found.size >= limit) break
  }
  return [...found].sort(compareNumerals)
}

/** 一张附图参与跨图校验所需的最小事实。 */
export type FigureSetEntry = {
  /** 图号（1 起）。 */
  figureNumber: number
  /** 该图识别出的标记与名称。 */
  components: readonly { readonly refNumber: string; readonly name: string }[]
}

/** 同一数字标记在不同图中的名称不一致。 */
export type FigureSetConflict = {
  /** 冲突维度（目前只有名称）。 */
  kind: 'name'
  /** 冲突的标记。 */
  ref: string
  /** 该标记出现过的图号。 */
  figureNumbers: number[]
  /** 各图号下的取值。 */
  values: { figureNumber: number; value: string }[]
  /** 人类可读说明。 */
  message: string
}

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
  /** 旧布尔结论：`status === 'passed'`；保留一个发布周期。 */
  consistent: boolean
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
  const sorted = [...figures].sort((left, right) => left.figureNumber - right.figureNumber)
  const figureNumbers = sorted.map(figure => figure.figureNumber)

  const numericComponents: Record<string, { name: string; figureNumbers: number[] }> = {}
  /**
   * 每个标记首个非空名称及其所在图号，用于冲突报告里的「原值」一侧。
   *
   * 不能把「首个出现该标记的图号」当成原值的归属：首图可以没写名称，名称是后图
   * 补上的，把补上的名称记到首图号下会指错要改的附图。
   */
  const nameOrigins: Record<string, { figureNumber: number; name: string }> = {}
  const conflicts: FigureSetConflict[] = []
  const warnings: string[] = []

  for (const figure of sorted) {
    for (const component of figure.components) {
      const ref = normalizeNumeral(component.refNumber)
      if (ref === undefined) continue
      const name = component.name.trim()
      const existing = numericComponents[ref]
      const figureNumbersForRef = [...new Set([...(existing?.figureNumbers ?? []), figure.figureNumber])].sort((a, b) => a - b)
      if (existing === undefined) {
        numericComponents[ref] = { name, figureNumbers: figureNumbersForRef }
        if (name.length > 0) nameOrigins[ref] = { figureNumber: figure.figureNumber, name }
        continue
      }
      existing.figureNumbers = figureNumbersForRef
      if (name.length > 0) {
        const origin = nameOrigins[ref]
        if (origin === undefined) {
          nameOrigins[ref] = { figureNumber: figure.figureNumber, name }
          existing.name = name
        } else if (origin.name !== name) {
          conflicts.push({
            kind: 'name',
            ref,
            figureNumbers: figureNumbersForRef,
            values: [
              { figureNumber: origin.figureNumber, value: origin.name },
              { figureNumber: figure.figureNumber, value: name },
            ],
            message: `标记 ${ref} 在图 ${origin.figureNumber}、图 ${figure.figureNumber} 中名称不一致：${origin.name} / ${name}`,
          })
        }
      }
    }
  }

  const missingFigureNumbers: number[] = []
  const duplicateFigureNumbers: number[] = []
  if (figureNumbers.length > 0) {
    const max = Math.max(...figureNumbers)
    for (let number = 1; number <= max; number += 1) {
      if (!figureNumbers.includes(number)) missingFigureNumbers.push(number)
    }
    const seen = new Set<number>()
    for (const number of figureNumbers) {
      if (seen.has(number) && !duplicateFigureNumbers.includes(number)) duplicateFigureNumbers.push(number)
      seen.add(number)
    }
  }
  if (missingFigureNumbers.length > 0) warnings.push(`附图编号不连续，缺失图号：${missingFigureNumbers.join(', ')}`)
  if (duplicateFigureNumbers.length > 0) warnings.push(`附图编号重复：${duplicateFigureNumbers.join(', ')}`)
  warnings.push(...conflicts.map(conflict => conflict.message))

  const numericRefs = new Set(Object.keys(numericComponents))
  const claimChecked = claimContext !== undefined && claimContext.trim() !== ''
  const extracted = claimChecked ? extractClaimNumeralRefs(claimContext) : []
  const missingRefs = numericRefs.size === 0 ? [] : extracted.filter(ref => !numericRefs.has(ref))
  if (missingRefs.length > 0) {
    warnings.push(`权利要求/说明书中引用但未在附图中识别：${missingRefs.join(', ')}`)
  }

  // 权利要求对齐只有在正文确实给出引用且图面确实有数字标号时才可判定：
  // 没有正文是未评估；图面只有 R1 这类非数字标号时该维度不适用，不报假缺陷。
  const claimAlignment: FigureCheckStatus = sorted.length === 0
    ? 'not_applicable'
    : !claimChecked
      ? 'not_assessed'
      : numericRefs.size === 0
        ? (extracted.length > 0 ? 'not_assessed' : 'not_applicable')
        : 'passed'

  const outcomes: FigureCheckOutcome[] = [
    { check: 'numeric-consistency', status: sorted.length === 0 ? 'not_applicable' : 'passed' },
    { check: 'figure-numbering', status: sorted.length === 0 ? 'not_applicable' : 'passed' },
    { check: 'claim-alignment', status: claimAlignment },
  ]
  const blockingFindings: FigureFinding[] = [
    ...conflicts.map(conflict => ({ check: 'name-conflict', severity: 'blocking' as const, message: conflict.message })),
    ...missingFigureNumbers.map(number => ({ check: 'figure-number-gap', severity: 'blocking' as const, message: `缺失图号 ${String(number)}` })),
    ...duplicateFigureNumbers.map(number => ({ check: 'figure-number-duplicate', severity: 'blocking' as const, message: `重复图号 ${String(number)}` })),
    ...missingRefs.map(ref => ({ check: 'claim-mark-missing', severity: 'blocking' as const, message: `标记 ${ref} 在权利要求/说明书中出现，但任何附图都未识别` })),
  ]
  const status = aggregateFigureStatus(outcomes, blockingFindings)
  const summary = buildSummary({
    figureCount: sorted.length,
    componentCount: numericRefs.size,
    conflictCount: conflicts.length,
    missingFigureCount: missingFigureNumbers.length,
    duplicateFigureCount: duplicateFigureNumbers.length,
    missingRefCount: missingRefs.length,
    status,
    claimAlignment,
  })

  return {
    figureCount: sorted.length,
    numericComponents,
    conflicts,
    missingFigureNumbers,
    duplicateFigureNumbers,
    missingRefs,
    warnings,
    status,
    summary,
    consistent: status === 'passed',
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
