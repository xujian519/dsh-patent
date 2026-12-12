/**
 * 撰写域原子：figure-consistency（附图标记双向一致性）。
 *
 * 标号的唯一权威是 `Config.figureNumeralsFile`（默认 `.sati/figure-numerals.json`）；
 * 本原子直接读该文件，不另存制品。判定三条：
 * - 正文中识别到的标号必须已在标号表登记（细则第二十一条第二款）；
 * - 标号表中的每个标号必须在说明书正文出现（细则第二十一条第二款；可能漏引，记提示）；
 * - 附图说明的图号必须从 1 起连续、按顺序且不重复；正文引用的图号必须在附图说明范围内，
 *   且不超过声明的附图数量（细则第二十一条第一款）。
 *
 * 开关关闭与无附图写不适用；未注入读取器、找不到对应作用域、标号表为空或说明书含带字母
 * 后缀的图号（首期只核纯数字与中文数字图号）写未评估，不使用空表判失败。未评估与不适用
 * 都不触发回退。
 * 标号抽取复用 `extractNameNumeralPairs` 的括号形与直连形两种写法，图号引用已由同一词表
 * 排除（`图1` 不会被当成部件标号）。
 * @module @deepseek-ai/dsh-patent-tools/atoms/figure-consistency
 */

import {
  degraded,
  extractNameNumeralPairs,
  getStateArray,
  getStateString,
  type Atom,
  type PipelineState,
  type StageExecuteInput,
  type StageHandler,
} from '@deepseek-ai/dsh-patent-core'
import { isRecord } from '@deepseek-ai/dsh-value'
import type { FigureNumeralEntry } from '../figure/numeral-store.ts'
import { compareNumerals, normalizeNumeral } from '../figure/numeral-token.ts'
import { evaluateFigureConsistency, toConsistencyFigure } from '../figure/figure-consistency.ts'
import {
  drawingEntries,
  figureNumbersIn,
  getDrawingSection,
  hasFigureNumberSuffix,
  withoutDrawingSection,
} from '../tool/spec-figure-marks.ts'
import type { FigureAnalysisResult } from '../tool/spec-types.ts'

/** 标号表加载结果：条目与存储层给出的非致命提示。 */
export type FigureNumeralTableLoad = {
  /** 文件中的全部作用域条目。 */
  entries: readonly FigureNumeralEntry[]
  /** 文件损坏、版本不兼容或条目被忽略时的提示。 */
  warning?: string
}

/** 标号表加载器：读取 `Config.figureNumeralsFile` 的全部作用域条目。 */
export type FigureNumeralTableLoader = () => Promise<FigureNumeralTableLoad>

/** 附图一致性发现。 */
export type FigureConsistencyFinding = {
  /** 稳定规则编号。 */
  rule:
    | 'numeral-unregistered'
    | 'numeral-unmentioned'
    | 'figure-number-gap'
    | 'figure-number-order'
    | 'figure-number-duplicate'
    | 'figure-reference-missing'
    | 'drawing-count-mismatch'
  /** error 表示未通过；warning 只提示。 */
  severity: 'error' | 'warning'
  /** 可复核的中文说明。 */
  message: string
}

/**
 * 检查状态：`not_assessed`、`not_applicable`，或实际评估所用的标号作用域。
 * 旧值 `unassessed`／`not-applicable` 由 `legal-gaps` 继续读取一个发布周期。
 */
export type FigureConsistencyScope = string

/** 单张数字图号的引用与标号覆盖。 */
export type FigureCoverage = {
  figureNumber: number
  /** 附图说明之外的正文是否出现该图号。 */
  referencedInBody: boolean
  /** 仅在该图视觉结果可用时列出；未评估不等于空。 */
  numeralsOnFigure: string[]
  /** 正文标号与该图图面标号的交集。 */
  numeralsInBody: string[]
  figureAnalysis: 'assessed' | 'not_assessed'
}

/** 附图引用与标号覆盖汇总。 */
export type FigureConsistencyCoverage = {
  status: 'complete' | 'partial' | 'not_assessed' | 'not_applicable'
  figures: FigureCoverage[]
  /** 有视觉标号但缺 figureNumber，无法归入具体图。 */
  unassignedNumerals: string[]
  limitations: string[]
}

/** figure-consistency 原子：附图标记与说明书正文的双向一致性。 */
export const figureConsistencyAtom: Atom = {
  name: 'figure-consistency',
  description:
    '附图标记双向一致性（确定性）：正文引用的标号须在附图标记表登记，标记表条目须在说明书正文出现；图号须连续、按顺序且不超出附图说明与声明的附图数量；另输出正文引用与图面标号覆盖表（图面未评估不等于空）',
  category: 'gate',
  inputSchema: [
    'specification',
    'has_drawings',
    'figure_analysis',
    'figure_files',
    'drawing_count',
    'caseId',
    'title',
    'invention_title',
  ],
  outputSchema: [
    'figure_consistency_report',
    'figure_consistency_passed',
    'figure_consistency_findings',
    'figure_consistency_scope',
    'figure_consistency_status',
    'figure_consistency_coverage',
  ],
}

/**
 * 未评估与不适用共用的结果字段：两者都不携带通过位与发现。
 * @param scope - 结果的 scope/status 取值。
 * @param coverage - 可选的覆盖表。
 * @returns 结果状态键。
 */
function notPassedState(
  scope: 'not_assessed' | 'not_applicable',
  coverage: FigureConsistencyCoverage,
): PipelineState {
  return {
    figure_consistency_passed: false,
    figure_consistency_findings: [],
    figure_consistency_scope: scope,
    figure_consistency_status: scope,
    figure_consistency_coverage: coverage,
  }
}

/** 构造未评估结果：缺读取器、无可用标号表或图号超出首期词法时使用。 */
function unassessedReport(
  reason: string,
  warning: string | undefined,
  coverage: FigureConsistencyCoverage,
): PipelineState {
  return {
    figure_consistency_report: [
      `附图标记一致性检查：未评估。${reason}`,
      ...(warning === undefined ? [] : [`标号表提示：${warning}`]),
      '限制说明：未评估不等于通过，需人工复核或补齐标号表后重跑。',
      renderCoverageSegment(coverage),
    ].join('\n'),
    ...notPassedState('not_assessed', coverage),
  }
}

/** 构造不适用结果：关闭开关或没有附图时使用。 */
function notApplicableReport(reason: string | undefined, coverage: FigureConsistencyCoverage): PipelineState {
  return {
    figure_consistency_report: [
      reason === undefined
        ? '附图标记一致性检查：不适用。未检测到附图（has_drawings=false 且无 figure_analysis、figure_files、drawing_count 或附图说明条目）。'
        : `附图标记一致性检查：不适用。${reason}`,
      '限制说明：不适用不等于通过。',
      renderCoverageSegment(coverage),
    ].join('\n'),
    ...notPassedState('not_applicable', coverage),
  }
}

/** 是否存在可核验的附图。 */
function hasDrawings(state: PipelineState, text: string): boolean {
  if (state['has_drawings'] === true) return true
  const files = getStateArray(state, 'figure_files')
    .filter(value => typeof value === 'string' && value.trim() !== '')
  if (files.length > 0) return true
  if (getStateArray(state, 'figure_analysis').length > 0) return true
  const drawingCount = state['drawing_count']
  if (typeof drawingCount === 'number' && Number.isInteger(drawingCount) && drawingCount > 0) return true
  return drawingEntries(getDrawingSection(text)).length > 0
}

/** 判断值是否为附图分析结果。 */
function isFigureAnalysisResult(value: unknown): value is FigureAnalysisResult {
  if (!isRecord(value)) return false
  if (typeof value['usable'] !== 'boolean') return false
  const figureNumber = value['figureNumber']
  if (figureNumber !== undefined
    && (typeof figureNumber !== 'number' || !Number.isInteger(figureNumber) || figureNumber < 1)) return false
  const components = value['components']
  if (components === undefined) return true
  return Array.isArray(components)
    && components.every(component => isRecord(component) && typeof component['refNumber'] === 'string')
}

/** 读取附图分析结果。 */
function figureAnalysisOf(state: PipelineState): FigureAnalysisResult[] {
  return getStateArray(state, 'figure_analysis').filter(isFigureAnalysisResult)
}

/** 去重并按标号语义排序。 */
function uniqueNumerals(values: readonly (string | undefined)[]): string[] {
  return [...new Set(values.filter((value): value is string => value !== undefined))].sort(compareNumerals)
}

/** 构造不计算覆盖的空结果。 */
function emptyCoverage(status: 'not_assessed' | 'not_applicable', limitation: string): FigureConsistencyCoverage {
  return { status, figures: [], unassignedNumerals: [], limitations: [limitation] }
}

/**
 * 收集符合筛选条件的可用图面标号。
 * @param analysis - 视觉分析结果。
 * @param matches - 判断一条结果是否属于目标图。
 * @returns 规范化后的标号。
 */
function collectNumerals(
  analysis: readonly FigureAnalysisResult[],
  matches: (entry: FigureAnalysisResult) => boolean,
): string[] {
  return uniqueNumerals(analysis.flatMap(entry => (
    matches(entry) && entry.usable && entry.components !== undefined
      ? entry.components.map(component => normalizeNumeral(component.refNumber))
      : []
  )))
}

/** 收集某张图可用视觉结果中的标号。 */
function figureNumerals(analysis: readonly FigureAnalysisResult[], figureNumber: number): string[] {
  return collectNumerals(analysis, entry => entry.figureNumber === figureNumber)
}

/** 收集缺 figureNumber 的可用图面标号。 */
function unassignedFigureNumerals(analysis: readonly FigureAnalysisResult[]): string[] {
  return collectNumerals(analysis, entry => entry.figureNumber === undefined)
}

/** 把未知值渲染成可读文本，避免对象走默认字符串化。 */
function formatUnknown(value: unknown): string {
  return JSON.stringify(value)
}

/**
 * 构造正文引用与图面标号覆盖表。
 *
 * 图的宇宙取附图说明条目、`figure_analysis[].figureNumber`、合法的
 * `1..drawing_count` 与附图说明之外的正文图号四处并集。覆盖表不依赖标号表，
 * 标号表缺失或读取失败时仍按视觉与正文事实计算。
 * @param state - 阶段执行输入（含附图分析与声明数量）。
 * @param text - 说明书全文。
 * @returns 覆盖汇总；未评估不等于空集合，异常路径写 limitations。
 */
export function buildCoverage(state: PipelineState, text: string): FigureConsistencyCoverage {
  if (text.trim() === '') return emptyCoverage('not_assessed', '正文缺失，未计算覆盖。')
  if (hasFigureNumberSuffix(text)) {
    return emptyCoverage('not_assessed', '说明书含带字母后缀的图号（如图1A），首期不计算覆盖。')
  }
  const analysis = figureAnalysisOf(state)
  const limitations: string[] = []
  const section = getDrawingSection(text)
  const drawingNumbers = drawingEntries(section).map(entry => entry.number)
  const bodyNumbers = figureNumbersIn(withoutDrawingSection(text))
  const analysisNumbers = analysis.flatMap(entry => entry.figureNumber === undefined ? [] : [entry.figureNumber])
  const drawingCount = state['drawing_count']
  let countNumbers: number[] = []
  if (drawingCount !== undefined) {
    if (typeof drawingCount === 'number' && Number.isInteger(drawingCount) && drawingCount >= 1 && drawingCount <= 999) {
      countNumbers = Array.from({ length: drawingCount }, (_unused, index) => index + 1)
    } else {
      limitations.push(`drawing_count 不是 1..999 的整数（${formatUnknown(drawingCount)}），未展开为图号。`)
    }
  }
  const universe = [...new Set([...drawingNumbers, ...analysisNumbers, ...countNumbers, ...bodyNumbers])]
    .sort((left, right) => left - right)
  const drawings = hasDrawings(state, text)
  if (!drawings && universe.length === 0) {
    return {
      status: 'not_applicable',
      figures: [],
      unassignedNumerals: [],
      limitations: [...limitations, '未检测到附图。'],
    }
  }
  const bodyNumeralSet = new Set(uniqueNumerals(
    extractNameNumeralPairs(withoutDrawingSection(text)).map(pair => normalizeNumeral(pair.numeral)),
  ))
  const figures: FigureCoverage[] = universe.map((figureNumber) => {
    const numeralsOnFigure = figureNumerals(analysis, figureNumber)
    const assessed = analysis.some(entry => (
      entry.figureNumber === figureNumber && entry.usable && entry.components !== undefined
    ))
    return {
      figureNumber,
      referencedInBody: bodyNumbers.includes(figureNumber),
      numeralsOnFigure,
      numeralsInBody: uniqueNumerals(numeralsOnFigure.filter(numeral => bodyNumeralSet.has(numeral))),
      figureAnalysis: assessed ? 'assessed' : 'not_assessed',
    }
  })
  const unassignedNumerals = unassignedFigureNumerals(analysis)
  if (!drawings) limitations.push('无附图事实，正文图号仅登记，图面标号未评估。')
  if (figures.some(figure => figure.figureAnalysis === 'not_assessed')) {
    limitations.push('存在缺少可用视觉结果的图，图面标号未评估。')
  }
  if (unassignedNumerals.length > 0) {
    limitations.push(`有 ${String(unassignedNumerals.length)} 个图面标号缺少 figureNumber，未归入具体图。`)
  }
  if (universe.length === 0) limitations.push('未发现可覆盖的图号。')
  const status = figures.length > 0
    && figures.every(figure => figure.figureAnalysis === 'assessed')
    && unassignedNumerals.length === 0
    ? 'complete'
    : 'partial'
  return { status, figures, unassignedNumerals, limitations }
}

/** 渲染降级原因里的紧凑覆盖摘要。 */
function compactCoverage(coverage: FigureConsistencyCoverage): string {
  /* v8 ignore next -- degraded paths never carry not_applicable coverage. */
  if (coverage.status === 'not_applicable') return '正文引用覆盖：不适用'
  if (coverage.status === 'not_assessed') {
    return `正文引用覆盖：未评估（${coverage.limitations.join('；')}）`
  }
  const refs = coverage.figures.slice(0, 5)
    .map(figure => `图${String(figure.figureNumber)}${figure.referencedInBody ? '已引用' : '未引用'}`)
  const more = coverage.figures.length > 5 ? `等 ${String(coverage.figures.length)} 张图` : ''
  return `正文引用覆盖：${refs.length === 0 ? '无可覆盖图号' : `${refs.join('、')}${more}`}`
}

/** 覆盖段标题：不适用与未评估各自独立，其余按完整/部分区分。 */
function coverageHeader(status: FigureConsistencyCoverage['status']): string {
  if (status === 'not_applicable') return '正文引用覆盖：不适用。'
  if (status === 'not_assessed') return '正文引用覆盖：未评估。'
  return `正文引用覆盖（${status === 'complete' ? '完整' : '部分'}）：`
}

/** 渲染覆盖段；不带 severity 前缀，最多列 20 张图。 */
function renderCoverageSegment(coverage: FigureConsistencyCoverage): string {
  const header = coverageHeader(coverage.status)
  const lines = [header]
  if (coverage.status === 'not_applicable' || coverage.status === 'not_assessed') {
    for (const limitation of coverage.limitations) lines.push(`- 限制：${limitation}`)
    return lines.join('\n')
  }
  const shown = coverage.figures.slice(0, 20)
  for (const figure of shown) {
    const reference = figure.referencedInBody ? '正文已引用' : '正文未引用'
    if (figure.figureAnalysis === 'assessed') {
      const onFigure = figure.numeralsOnFigure.length === 0 ? '无' : figure.numeralsOnFigure.join('、')
      const inBody = figure.numeralsInBody.length === 0 ? '无' : figure.numeralsInBody.join('、')
      lines.push(`- 图${String(figure.figureNumber)}：${reference}；图面标号 ${onFigure}；正文标号 ${inBody}`)
    } else {
      lines.push(`- 图${String(figure.figureNumber)}：${reference}；图面标号未评估`)
    }
  }
  if (coverage.figures.length > shown.length) {
    lines.push(`- 另有 ${String(coverage.figures.length - shown.length)} 张图未列示`)
  }
  if (coverage.unassignedNumerals.length > 0) {
    lines.push(`- 未归图标号：${coverage.unassignedNumerals.join('、')}`)
  }
  for (const limitation of coverage.limitations) lines.push(`- 限制：${limitation}`)
  return lines.join('\n')
}

/** 作用域候选：案件 id 及其末段、标题与发明名称。 */
function scopeCandidates(state: PipelineState): string[] {
  const values = [
    getStateString(state, 'caseId'),
    getStateString(state, 'title'),
    getStateString(state, 'invention_title'),
  ]
  const candidates: string[] = []
  for (const value of values) {
    const trimmed = value.trim()
    if (trimmed === '') continue
    const base = trimmed.split(/[\\/]/).filter(Boolean).at(-1)
    // 只由分隔符组成的值不构成案件标识；否则它会挡住单表回退。
    if (base === undefined) continue
    candidates.push(trimmed)
    if (base !== trimmed) candidates.push(base)
  }
  return [...new Set(candidates)]
}

/** 选取标号作用域：优先匹配案件标识或标题；没有案件标识且只有一条表时采用该表。 */
function resolveScope(state: PipelineState, tables: readonly FigureNumeralEntry[]): FigureNumeralEntry | undefined {
  const candidates = scopeCandidates(state)
  const matched = tables.find(entry => candidates.includes(entry.scope))
  if (matched !== undefined) return matched
  if (tables.length === 1 && candidates.length === 0) return tables[0]
  return undefined
}

/**
 * 供其他原子复用同一作用域判定：案件标识/标题优先，单表且无案件标识时回退。
 * @param state - 阶段执行态。
 * @param tables - 标号表文件中的全部作用域条目。
 * @returns 匹配的标号表；无法确定时 undefined。
 */
export function resolveFigureNumeralTableScope(
  state: PipelineState,
  tables: readonly FigureNumeralEntry[],
): FigureNumeralEntry | undefined {
  return resolveScope(state, tables)
}

/**
 * 把统一判据的发现投影成本原子的规则编号、严重级与中文说明。
 *
 * 原子只认标号双向一致与图号事实；图面标号与附图说明、权利要求之间的判定由
 * `validate_specification` 投影，避免两个入口对同一事实给出不同结论。
 * @param text - 说明书全文。
 * @param scope - 标号表作用域，用于错误说明。
 * @param tableNumerals - 归一后的标号表标号。
 * @param analysis - 附图分析结果。
 * @param drawingCount - 可判定的声明附图数量。
 * @returns 原子发现与投影所需的正文标号。
 */
function consistencyFindings(
  text: string,
  scope: string,
  tableNumerals: readonly string[],
  analysis: readonly FigureAnalysisResult[],
  drawingCount: number | undefined,
): { findings: FigureConsistencyFinding[]; bodyNumerals: string[] } {
  const evaluation = evaluateFigureConsistency({
    figures: analysis.map(toConsistencyFigure),
    specification: text,
    numeralTable: tableNumerals.map(numeral => ({ numeral })),
    ...(drawingCount === undefined ? {} : { declaredDrawingCount: drawingCount }),
  })
  const findings: FigureConsistencyFinding[] = []
  const push = (rule: FigureConsistencyFinding['rule'], severity: FigureConsistencyFinding['severity'], message: string): void => {
    findings.push({ rule, severity, message })
  }
  for (const finding of evaluation.findings) {
    if (finding.code !== 'numeral-unregistered') continue
    for (const ref of finding.refs) {
      push(
        'numeral-unregistered',
        'error',
        `正文标号 ${ref} 未在附图标记表（作用域 ${scope}）中登记（《专利法实施细则》第二十一条第二款）`,
      )
    }
  }
  for (const finding of evaluation.findings) {
    if (finding.code !== 'numeral-unmentioned') continue
    for (const ref of finding.refs) {
      push(
        'numeral-unmentioned',
        'warning',
        `附图标记表中的标号 ${ref} 未在说明书正文出现（可能漏引；《专利法实施细则》第二十一条第二款）`,
      )
    }
  }
  for (const finding of evaluation.findings) {
    if (finding.code === 'drawing-figure-number-gap') {
      push(
        'figure-number-gap',
        'error',
        `附图编号不连续，缺少图${finding.figureNumbers.join('、图')}（《专利法实施细则》第二十一条第一款：附图应当按顺序编号）`,
      )
    }
    if (finding.code === 'drawing-figure-number-duplicate') {
      push('figure-number-duplicate', 'error', `附图编号重复：图${finding.figureNumbers.join('、图')}`)
    }
    if (finding.code === 'figure-number-order') {
      push(
        'figure-number-order',
        'error',
        `附图说明的图号未按顺序排列：${finding.figureNumbers.map(number => `图${String(number)}`).join('、')}（《专利法实施细则》第二十一条第一款）`,
      )
    }
    if (finding.code === 'figure-reference-missing-section') {
      push('figure-reference-missing', 'warning', '正文引用了附图，但说明书缺少附图说明章节，无法核验图号顺序。')
    }
    if (finding.code === 'figure-reference-missing') {
      push('figure-reference-missing', 'error', `正文引用的图${finding.figureNumbers.join('、图')}不在附图说明中`)
    }
    if (finding.code === 'drawing-count-mismatch') {
      push(
        'drawing-count-mismatch',
        'error',
        `声明的附图数量为 ${String(finding.declared)} 幅，附图说明实际列出 ${String(finding.actual)} 幅`,
      )
    }
    if (finding.code === 'figure-reference-over-count') {
      for (const number of finding.figureNumbers) {
        push(
          'figure-reference-missing',
          'error',
          `正文引用的图${String(number)}超出声明的附图数量 ${String(finding.declaredCount)}（《专利法实施细则》第二十一条第一款）`,
        )
      }
    }
  }
  return { findings, bodyNumerals: evaluation.bodyNumerals }
}

/** 渲染可复核的中文报告。 */
function renderReport(
  scope: string,
  bodyNumerals: readonly string[],
  tableNumerals: readonly string[],
  findings: readonly FigureConsistencyFinding[],
  warning: string | undefined,
  coverage: FigureConsistencyCoverage,
): string {
  const errors = findings.filter(finding => finding.severity === 'error').length
  const warnings = findings.length - errors
  const header = errors === 0
    ? `附图标记一致性检查（作用域 ${scope}）：通过（${warnings} 项提示）`
    : `附图标记一致性检查（作用域 ${scope}）：未通过（${errors} 项错误，${warnings} 项提示）`
  return [
    header,
    `正文标号：${bodyNumerals.length === 0 ? '无' : bodyNumerals.join('、')}；标记表标号：${tableNumerals.join('、')}`,
    ...(warning === undefined ? [] : [`标号表提示：${warning}`]),
    ...findings.map(finding =>
      `- [${finding.severity === 'error' ? '错误' : '提示'}] ${finding.message}`,
    ),
    '限制说明：本检查只核对标号与图号的机械一致性，不判断部件命名或附图内容是否正确。',
    renderCoverageSegment(coverage),
  ].join('\n')
}

/** figure-consistency 执行器：读取标号表并核对正文与图号。 */
export class FigureConsistencyHandler implements StageHandler {
  readonly name = 'figure-consistency'
  readonly category = 'gate' as const
  private readonly enabled: boolean
  private readonly loadTables: FigureNumeralTableLoader | undefined

  /**
   * @param deps - 部署开关与标号表加载器；`loadTables` 缺省时本原子记未评估。
   */
  constructor(deps: { enabled?: boolean; loadTables?: FigureNumeralTableLoader } = {}) {
    this.enabled = deps.enabled ?? true
    this.loadTables = deps.loadTables
  }

  /**
   * 执行附图标记双向一致性检查。
   * @param input - 阶段执行输入（state 含说明书、附图事实与案件标识）。
   * @returns 报告、通过标记、发现列表与所用作用域。
   */
  async execute(input: StageExecuteInput): Promise<PipelineState> {
    const { state } = input
    const text = getStateString(state, 'specification')
    if (text.trim() === '') {
      const coverage = buildCoverage(state, text)
      return {
        ...degraded('figure-consistency', `输入为空（specification 缺失）；${compactCoverage(coverage)}`),
        figure_consistency_coverage: coverage,
      }
    }
    if (!this.enabled) {
      const coverage = emptyCoverage('not_applicable', '本程序已关闭附图标记一致性检查（figureConsistencyEnabled=false）。')
      return notApplicableReport('本程序已关闭附图标记一致性检查（figureConsistencyEnabled=false）。', coverage)
    }
    if (!hasDrawings(state, text)) {
      return notApplicableReport(undefined, buildCoverage(state, text))
    }
    if (hasFigureNumberSuffix(text)) {
      return unassessedReport(
        '说明书含带字母后缀的图号（如图1A），首期只核纯数字与中文数字图号，本次未评估。',
        undefined,
        buildCoverage(state, text),
      )
    }
    if (this.loadTables === undefined) {
      return unassessedReport('未注入附图标记表读取器，本次未评估。', undefined, buildCoverage(state, text))
    }

    let loaded: FigureNumeralTableLoad
    try {
      loaded = await this.loadTables()
    } catch (error) {
      const coverage = buildCoverage(state, text)
      return {
        ...degraded(
          'figure-consistency',
          `读取附图标记表失败：${error instanceof Error ? error.message : String(error)}；${compactCoverage(coverage)}`,
        ),
        figure_consistency_coverage: coverage,
      }
    }

    const tables = loaded.entries
    const table = resolveScope(state, tables)
    if (table === undefined) {
      const available = tables.map(entry => entry.scope).join('、')
      return unassessedReport(
        tables.length === 0
          ? '附图标记表为空或不存在，本次未评估。'
          : `未找到案件对应的标号作用域（可用作用域：${available}），本次未评估。`,
        loaded.warning,
        buildCoverage(state, text),
      )
    }
    const scope = table.scope
    const tableNumerals = new Set(
      table.numerals
        .map(item => normalizeNumeral(item.numeral))
        .filter((numeral): numeral is string => numeral !== undefined),
    )
    if (tableNumerals.size === 0) {
      return unassessedReport(
        `作用域 ${scope} 的附图标记表没有可用标号，本次未评估。`,
        loaded.warning,
        buildCoverage(state, text),
      )
    }

    const coverage = buildCoverage(state, text)
    const drawingCount = state['drawing_count']
    const checkedCount = typeof drawingCount === 'number' && Number.isInteger(drawingCount) && drawingCount >= 0
      ? drawingCount
      : undefined
    const evaluated = consistencyFindings(text, scope, [...tableNumerals].sort(compareNumerals), figureAnalysisOf(state), checkedCount)
    const findings = evaluated.findings
    const failed = findings.some(finding => finding.severity === 'error')
    const status = failed ? 'failed' as const : 'passed' as const
    return {
      figure_consistency_report: renderReport(
        scope,
        evaluated.bodyNumerals,
        [...tableNumerals].sort(compareNumerals),
        findings,
        loaded.warning,
        coverage,
      ),
      figure_consistency_passed: status === 'passed',
      figure_consistency_findings: findings,
      figure_consistency_scope: scope,
      figure_consistency_status: status,
      figure_consistency_coverage: coverage,
    }
  }
}
