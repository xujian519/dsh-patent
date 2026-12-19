/**
 * 附图一致性判据的唯一实现。
 *
 * 三类消费者共用本模块：`check_patent_figure_consistency` 只提供跨图事实，
 * `validate_specification` 提供说明书与权利要求文本，workflow 的
 * `figure-consistency` 原子再加标号表与声明附图数量。本模块把输入整理成同一组
 * 发现（finding）；各消费者只做输入整形和结果投影，不再各自实现「同号异名、图号
 * 连续、正文引用齐全、标号登记」等判据。
 * @module @deepseek-ai/dsh-patent-tools/figure/figure-consistency
 */

import { extractNameNumeralPairs } from '@deepseek-ai/dsh-patent-core'
import type { FigureCheckStatus } from '@deepseek-ai/dsh-patent-core'
import { checkClaimMarkReferences } from './claim-figure-coverage.ts'
import type { ClaimMarkReferenceReport } from './claim-figure-coverage.ts'
import {
  drawingEntries,
  drawingListedMarks,
  extractClaimNumeralRefs,
  figureNumbersIn,
  getDrawingSection,
  mentionedAsToken,
  withoutDrawingSection,
} from './figure-text.ts'
import { compareNumerals, normalizeNumeral } from './numeral-token.ts'

/** 一张图参与一致性判据所需的最小事实；`usable=false` 或缺组件表表示识图未完成。 */
export type FigureConsistencyFigure = {
  /** 图号；跨图工具必填，说明书分析结果可缺省。 */
  readonly figureNumber?: number | undefined
  /** 识图结果是否达到可用阈值；缺省按可用处理。 */
  readonly usable?: boolean | undefined
  /** 识别出的组件；缺省表示没有组件表，等同于不可用。 */
  readonly components?: readonly { readonly refNumber: string; readonly name?: string | undefined }[] | undefined
}

/** 识图结果的最小输入面；说明书校验与原子共用这一份整形。 */
export type FigureConsistencySource = {
  /** 图号；可缺省。 */
  readonly figureNumber?: number | undefined
  /** 识图是否可用。 */
  readonly usable: boolean
  /** 识别出的组件。 */
  readonly components?: readonly { readonly refNumber: string; readonly name?: string | undefined }[] | undefined
}

/**
 * 把识图结果整形为判据图面事实。
 * @param figure - 说明书校验或原子持有的识图结果。
 * @returns 判据输入；缺省字段保持缺省，不用空数组冒充「无标号」。
 */
export function toConsistencyFigure(figure: FigureConsistencySource): FigureConsistencyFigure {
  return {
    ...(figure.figureNumber === undefined ? {} : { figureNumber: figure.figureNumber }),
    usable: figure.usable,
    ...(figure.components === undefined ? {} : { components: figure.components }),
  }
}

/** 一致性判据输入；各消费者只填自己拥有的字段。 */
export type FigureConsistencyInput = {
  /** 各图识别结果。 */
  readonly figures?: readonly FigureConsistencyFigure[] | undefined
  /** 跨图工具的权利要求/说明书正文，用于核对引用标号是否都在图中出现。 */
  readonly claimContext?: string | undefined
  /** 说明书全文，用于附图说明、正文图号与标号核对。 */
  readonly specification?: string | undefined
  /** 权利要求书全文，用于括号标号核对。 */
  readonly claims?: string | undefined
  /** 当前作用域的附图标记表；缺省表示没有登记依据。 */
  readonly numeralTable?: readonly { readonly numeral: string }[] | undefined
  /** 声明的附图数量。 */
  readonly declaredDrawingCount?: number | undefined
}

/** 跨图名称冲突；与工具输出保持同一结构。 */
export type FigureConsistencyConflict = {
  readonly kind: 'name'
  readonly ref: string
  readonly figureNumbers: number[]
  readonly values: { figureNumber: number; value: string }[]
  readonly message: string
}

/** 发现类别；消费者按本表投影，不再各自命名判据。 */
export type FigureConsistencyFindingCode =
  | 'name-conflict'
  | 'figure-number-gap'
  | 'figure-number-duplicate'
  | 'drawing-figure-number-gap'
  | 'drawing-figure-number-duplicate'
  | 'figure-number-order'
  | 'figure-reference-missing'
  | 'figure-reference-missing-section'
  | 'figure-reference-over-count'
  | 'drawing-count-mismatch'
  | 'figure-description-name'
  | 'drawing-section-missing'
  | 'figure-mark-unlisted'
  | 'figure-mark-dangling'
  | 'figure-mark-unmentioned'
  | 'claim-mark-not-on-figure'
  | 'claim-mark-missing'
  | 'numeral-unregistered'
  | 'numeral-unmentioned'
  | 'figure-mark-unregistered'
  | 'analysis-unusable'

/** 一条一致性发现；分析图号与附图说明图号使用不同的 code（`figure-number-gap` / `drawing-figure-number-gap`）。 */
export type FigureConsistencyFinding =
  | { readonly code: 'name-conflict'; readonly severity: 'error'; readonly conflict: FigureConsistencyConflict }
  | { readonly code: 'figure-number-gap'; readonly severity: 'error'; readonly figureNumbers: number[] }
  | { readonly code: 'figure-number-duplicate'; readonly severity: 'error'; readonly figureNumbers: number[] }
  | { readonly code: 'drawing-figure-number-gap'; readonly severity: 'error'; readonly figureNumbers: number[] }
  | { readonly code: 'drawing-figure-number-duplicate'; readonly severity: 'error'; readonly figureNumbers: number[] }
  | { readonly code: 'figure-number-order'; readonly severity: 'error'; readonly figureNumbers: number[] }
  | { readonly code: 'figure-reference-missing'; readonly severity: 'error'; readonly figureNumbers: number[] }
  | { readonly code: 'figure-reference-missing-section'; readonly severity: 'warning' }
  | {
    readonly code: 'figure-reference-over-count'
    readonly severity: 'error'
    readonly figureNumbers: number[]
    readonly declaredCount: number
  }
  | { readonly code: 'drawing-count-mismatch'; readonly severity: 'error'; readonly declared: number; readonly actual: number }
  | { readonly code: 'figure-description-name'; readonly severity: 'error'; readonly figureNumbers: number[] }
  | { readonly code: 'drawing-section-missing'; readonly severity: 'warning' }
  | { readonly code: 'figure-mark-unlisted'; readonly severity: 'warning'; readonly refs: string[] }
  | { readonly code: 'figure-mark-dangling'; readonly severity: 'error'; readonly refs: string[] }
  | { readonly code: 'figure-mark-unmentioned'; readonly severity: 'warning'; readonly refs: string[] }
  | { readonly code: 'claim-mark-not-on-figure'; readonly severity: 'warning'; readonly refs: string[] }
  | { readonly code: 'claim-mark-missing'; readonly severity: 'error'; readonly refs: string[] }
  | { readonly code: 'numeral-unregistered'; readonly severity: 'error'; readonly refs: string[] }
  | { readonly code: 'numeral-unmentioned'; readonly severity: 'warning'; readonly refs: string[] }
  | { readonly code: 'figure-mark-unregistered'; readonly severity: 'warning'; readonly refs: string[] }
  | { readonly code: 'analysis-unusable'; readonly severity: 'warning'; readonly count: number }

/** 判据结果：既有跨图字段、逐条发现与消费者投影所需的中间事实。 */
export type FigureConsistencyEvaluation = {
  /** 参与判据的图数量。 */
  readonly figureCount: number
  /** 数字标号的全局索引：同一标号跨图合并后的名称与图号。 */
  readonly numericComponents: Record<string, { name: string; figureNumbers: number[] }>
  /** 跨图名称冲突。 */
  readonly conflicts: FigureConsistencyConflict[]
  /** 分析图号 1..最大值之间缺失的图号。 */
  readonly missingFigureNumbers: number[]
  /** 分析输入中重复的图号。 */
  readonly duplicateFigureNumbers: number[]
  /** 跨图正文引用了、但任何图都未识别的标号。 */
  readonly missingRefs: string[]
  /** 全部发现，按跨图、附图说明、标号表的稳定顺序排列。 */
  readonly findings: FigureConsistencyFinding[]
  /** 是否提供了可判定的跨图正文。 */
  readonly claimContextChecked: boolean
  /** 跨图正文中抽取到的标号。 */
  readonly claimContextRefs: string[]
  /** 说明书正文中抽取到的标号（按首次出现顺序）。 */
  readonly bodyNumerals: string[]
  /** 标号表中可用的数字标号（按数值升序）。 */
  readonly tableNumerals: string[]
  /** 可用图面标号（按首次出现顺序）。 */
  readonly figureMarks: string[]
  /** 权项引用附图标记的独立判定；不替代说明书支持或图面语义复核。 */
  readonly claimMarkReferences: ClaimMarkReferenceReport
  /**
   * 说明书文字与图面标号双向对应的独立状态：悬空标号 error 为 `failed`，
   * 图面分析不完整、缺少图面标号或缺少附图说明为 `not_assessed`，无说明书为
   * `not_applicable`，其余为 `passed`。
   */
  readonly markCorrespondenceStatus: FigureCheckStatus
}

/** 与旧报告一致的图号连续性结论。 */
function numberingOf(figureNumbers: readonly number[]): {
  missing: number[]
  duplicates: number[]
} {
  const missing: number[] = []
  const duplicates: number[] = []
  if (figureNumbers.length > 0) {
    const max = Math.max(...figureNumbers)
    for (let number = 1; number <= max; number += 1) {
      if (!figureNumbers.includes(number)) missing.push(number)
    }
    const seen = new Set<number>()
    for (const number of figureNumbers) {
      if (seen.has(number) && !duplicates.includes(number)) duplicates.push(number)
      seen.add(number)
    }
  }
  return { missing, duplicates }
}

/** 归一标号表；非数字占位标号不参与比对。 */
function tableNumeralsOf(table: readonly { readonly numeral: string }[] | undefined): string[] {
  const values = new Set<string>()
  for (const item of table ?? []) {
    const numeral = normalizeNumeral(item.numeral)
    if (numeral !== undefined) values.add(numeral)
  }
  return [...values].sort(compareNumerals)
}

/** 附图说明的图号检查：连续、重复、顺序、正文引用与声明数量。 */
function drawingNumberFindings(
  specification: string,
  declaredDrawingCount: number | undefined,
): FigureConsistencyFinding[] {
  const findings: FigureConsistencyFinding[] = []
  const section = getDrawingSection(specification)
  const entries = drawingEntries(section)
  const numbers = entries.map(entry => entry.number)
  const unique = [...new Set(numbers)]
  const max = unique.length === 0 ? 0 : Math.max(...unique)
  const missing: number[] = []
  for (let number = 1; number <= max; number += 1) {
    if (!unique.includes(number)) missing.push(number)
  }
  if (missing.length > 0) {
    findings.push({ code: 'drawing-figure-number-gap', severity: 'error', figureNumbers: missing })
  }
  const seen = new Set<number>()
  const duplicates = new Set<number>()
  for (const number of numbers) {
    if (seen.has(number)) duplicates.add(number)
    seen.add(number)
  }
  if (duplicates.size > 0) {
    findings.push({
      code: 'drawing-figure-number-duplicate',
      severity: 'error',
      figureNumbers: [...duplicates],
    })
  }
  let previous: number | undefined
  for (const number of numbers) {
    if (previous !== undefined && number < previous) {
      findings.push({ code: 'figure-number-order', severity: 'error', figureNumbers: numbers })
      break
    }
    previous = number
  }

  const bodyNumbers = [...new Set(figureNumbersIn(withoutDrawingSection(specification)))].sort((left, right) => left - right)
  if (section.trim() === '' && bodyNumbers.length > 0) {
    findings.push({ code: 'figure-reference-missing-section', severity: 'warning' })
  } else {
    const described = new Set(numbers)
    const unbound = bodyNumbers.filter(number => !described.has(number))
    if (unbound.length > 0) {
      findings.push({ code: 'figure-reference-missing', severity: 'error', figureNumbers: unbound })
    }
  }

  if (declaredDrawingCount !== undefined) {
    const actual = new Set(numbers).size
    if (actual !== declaredDrawingCount) {
      findings.push({
        code: 'drawing-count-mismatch',
        severity: 'error',
        declared: declaredDrawingCount,
        actual,
      })
    }
    const beyond = bodyNumbers.filter(number => number > declaredDrawingCount)
    if (beyond.length > 0) {
      findings.push({
        code: 'figure-reference-over-count',
        severity: 'error',
        figureNumbers: beyond,
        declaredCount: declaredDrawingCount,
      })
    }
  }

  const unnamed = entries.filter(entry => entry.name.trim().length === 0).map(entry => entry.number)
  if (unnamed.length > 0) {
    findings.push({ code: 'figure-description-name', severity: 'error', figureNumbers: unnamed })
  }
  return findings
}

/**
 * 说明书文字与图面标号之间的双向标号检查。
 *
 * 图面标号必须在附图说明列出并在说明书正文提及；附图说明列出的标号必须在
 * 图面存在。权利要求与标号表的出现不能证明说明书正文或图面提及。
 */
function markFindings(
  specification: string,
  figureMarks: readonly string[],
  analysisComplete: boolean,
): FigureConsistencyFinding[] {
  if (figureMarks.length === 0) return []
  const findings: FigureConsistencyFinding[] = []
  const section = getDrawingSection(specification)
  if (section.trim() === '') {
    findings.push({ code: 'drawing-section-missing', severity: 'warning' })
    return findings
  }
  const listed = drawingListedMarks(section)
  const listedMarks = [...listed]
  const figureSet = new Set(figureMarks)
  const unlisted = figureMarks.filter(mark => !listed.has(mark))
  if (unlisted.length > 0) {
    findings.push({ code: 'figure-mark-unlisted', severity: 'warning', refs: unlisted })
  }
  const dangling = listedMarks.filter(mark => !figureSet.has(mark))
  if (analysisComplete && dangling.length > 0) {
    findings.push({ code: 'figure-mark-dangling', severity: 'error', refs: dangling })
  }

  const outside = withoutDrawingSection(specification)
  const unmentioned = figureMarks.filter(mark => !mentionedAsToken(outside, mark))
  if (unmentioned.length > 0) {
    findings.push({ code: 'figure-mark-unmentioned', severity: 'warning', refs: unmentioned })
  }
  return findings
}

/** 正文标号与标号表的双向检查，以及图面标号的登记检查。 */
function tableFindings(
  specification: string,
  tableNumerals: readonly string[],
): FigureConsistencyFinding[] {
  if (tableNumerals.length === 0) return []
  const findings: FigureConsistencyFinding[] = []
  const table = new Set(tableNumerals)
  const body = [...new Set(extractNameNumeralPairs(specification).map(pair => pair.numeral.normalize('NFKC')))]
  const unregistered = body.filter(numeral => !table.has(numeral))
  if (unregistered.length > 0) {
    findings.push({ code: 'numeral-unregistered', severity: 'error', refs: unregistered })
  }
  const bodySet = new Set(body)
  const unmentioned = tableNumerals.filter(numeral => !bodySet.has(numeral))
  if (unmentioned.length > 0) {
    findings.push({ code: 'numeral-unmentioned', severity: 'warning', refs: unmentioned })
  }
  return findings
}

/** 图面标号与标号表登记的对齐；不依赖说明书正文。 */
function figureMarkRegistrationFindings(
  figureMarks: readonly string[],
  tableNumerals: readonly string[],
): FigureConsistencyFinding[] {
  if (tableNumerals.length === 0 || figureMarks.length === 0) return []
  const table = new Set(tableNumerals)
  const unregistered = figureMarks.filter(mark => !table.has(mark))
  return unregistered.length === 0
    ? []
    : [{ code: 'figure-mark-unregistered', severity: 'warning', refs: unregistered }]
}

/**
 * 求一次完整的一致性判据。
 * @param input - 图面、正文、权利要求、标号表与声明数量中的任意可用子集。
 * @returns 跨图字段、逐条发现与投影所需事实。
 */
export function evaluateFigureConsistency(input: FigureConsistencyInput): FigureConsistencyEvaluation {
  const figures = [...(input.figures ?? [])].sort((left, right) => (
    (left.figureNumber ?? Number.POSITIVE_INFINITY) - (right.figureNumber ?? Number.POSITIVE_INFINITY)
  ))
  const figureNumbers: number[] = []
  for (const figure of figures) {
    if (figure.figureNumber !== undefined) figureNumbers.push(figure.figureNumber)
  }
  const numbering = numberingOf(figureNumbers)
  const findings: FigureConsistencyFinding[] = []

  const numericComponents: Record<string, { name: string; figureNumbers: number[] }> = {}
  const nameOrigins: Record<string, { figureNumber: number; name: string }> = {}
  const conflicts: FigureConsistencyConflict[] = []
  const figureMarkOrder: string[] = []
  const figureMarkSet = new Set<string>()
  let analysisUnusableCount = 0

  for (const figure of figures) {
    if (figure.usable === false || figure.components === undefined) {
      analysisUnusableCount += 1
      continue
    }
    for (const component of figure.components) {
      const ref = normalizeNumeral(component.refNumber)
      if (ref === undefined) continue
      if (!figureMarkSet.has(ref)) {
        figureMarkSet.add(ref)
        figureMarkOrder.push(ref)
      }
      const name = (component.name ?? '').trim()
      const existing = numericComponents[ref]
      const figureNumber = figure.figureNumber
      const nextNumbers = figureNumber === undefined
        ? [...(existing?.figureNumbers ?? [])]
        : [...new Set([...(existing?.figureNumbers ?? []), figureNumber])].sort((a, b) => a - b)
      if (existing === undefined) {
        numericComponents[ref] = { name, figureNumbers: nextNumbers }
        if (name.length > 0 && figureNumber !== undefined) {
          nameOrigins[ref] = { figureNumber, name }
        }
        continue
      }
      existing.figureNumbers = nextNumbers
      if (name.length === 0 || figureNumber === undefined) continue
      const origin = nameOrigins[ref]
      if (origin === undefined) {
        nameOrigins[ref] = { figureNumber, name }
        existing.name = name
      } else if (origin.name !== name) {
        conflicts.push({
          kind: 'name',
          ref,
          figureNumbers: nextNumbers,
          values: [
            { figureNumber: origin.figureNumber, value: origin.name },
            { figureNumber, value: name },
          ],
          message: `标记 ${ref} 在图 ${origin.figureNumber}、图 ${figureNumber} 中名称不一致：${origin.name} / ${name}`,
        })
      }
    }
  }

  if (numbering.missing.length > 0) {
    findings.push({ code: 'figure-number-gap', severity: 'error', figureNumbers: numbering.missing })
  }
  if (numbering.duplicates.length > 0) {
    findings.push({
      code: 'figure-number-duplicate',
      severity: 'error',
      figureNumbers: numbering.duplicates,
    })
  }
  for (const conflict of conflicts) {
    findings.push({ code: 'name-conflict', severity: 'error', conflict })
  }

  const claimContextChecked = input.claimContext !== undefined && input.claimContext.trim() !== ''
  const claimContextRefs = claimContextChecked ? extractClaimNumeralRefs(input.claimContext) : []
  const numericRefs = new Set(Object.keys(numericComponents))
  const missingRefs = numericRefs.size === 0 ? [] : claimContextRefs.filter(ref => !numericRefs.has(ref))
  if (missingRefs.length > 0) {
    findings.push({ code: 'claim-mark-missing', severity: 'error', refs: missingRefs })
  }

  const specification = input.specification ?? ''
  const tableNumerals = tableNumeralsOf(input.numeralTable)
  const claimMarkReferences = checkClaimMarkReferences(input.claims, input.figures ?? [])
  if (specification !== '') {
    if (analysisUnusableCount > 0) {
      findings.push({ code: 'analysis-unusable', severity: 'warning', count: analysisUnusableCount })
    }
    findings.push(...markFindings(specification, figureMarkOrder, analysisUnusableCount === 0))
    findings.push(...drawingNumberFindings(specification, input.declaredDrawingCount))
    findings.push(...tableFindings(specification, tableNumerals))
  }
  if (claimMarkReferences.status === 'failed') {
    findings.push({
      code: 'claim-mark-not-on-figure',
      severity: 'warning',
      refs: claimMarkReferences.missingMarks,
    })
  }
  findings.push(...figureMarkRegistrationFindings(figureMarkOrder, tableNumerals))
  let markCorrespondenceStatus: FigureCheckStatus
  if (specification === '') {
    markCorrespondenceStatus = 'not_applicable'
  } else if (
    analysisUnusableCount > 0
    || figureMarkOrder.length === 0
    || findings.some(finding => finding.code === 'drawing-section-missing')
  ) {
    markCorrespondenceStatus = 'not_assessed'
  } else if (findings.some(finding => finding.code === 'figure-mark-dangling')) {
    markCorrespondenceStatus = 'failed'
  } else {
    markCorrespondenceStatus = 'passed'
  }

  return {
    figureCount: figures.length,
    numericComponents,
    conflicts,
    missingFigureNumbers: numbering.missing,
    duplicateFigureNumbers: numbering.duplicates,
    missingRefs,
    findings,
    claimContextChecked,
    claimContextRefs,
    bodyNumerals: [...new Set(extractNameNumeralPairs(specification).map(pair => pair.numeral.normalize('NFKC')))],
    tableNumerals,
    figureMarks: figureMarkOrder,
    claimMarkReferences,
    markCorrespondenceStatus,
  }
}

/** 供消费者复用的状态类型，避免各自重定义四态。 */
export type FigureConsistencyStatus = FigureCheckStatus
