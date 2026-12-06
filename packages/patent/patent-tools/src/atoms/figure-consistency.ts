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
import type { FigureNumeralEntry } from '../figure/numeral-store.ts'
import { compareNumerals, normalizeNumeral } from '../figure/numeral-token.ts'
import {
  checkDrawingCount,
  checkFigureNumberDuplicate,
  checkFigureNumberSequence,
  checkFigureReferenceMissing,
  drawingEntries,
  figureNumbersIn,
  getDrawingSection,
  hasFigureNumberSuffix,
  withoutDrawingSection,
} from '../tool/spec-figure-marks.ts'
import type { SpecViolation } from '../tool/spec-types.ts'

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

/** figure-consistency 原子：附图标记与说明书正文的双向一致性。 */
export const figureConsistencyAtom: Atom = {
  name: 'figure-consistency',
  description:
    '附图标记双向一致性（确定性）：正文引用的标号须在附图标记表登记，标记表条目须在说明书正文出现；图号须连续、按顺序且不超出附图说明与声明的附图数量',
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
  ],
}

/** 构造未评估结果：缺读取器、无可用标号表或图号超出首期词法时使用。 */
function unassessedReport(reason: string, warning?: string): PipelineState {
  return {
    figure_consistency_report: [
      `附图标记一致性检查：未评估。${reason}`,
      ...(warning === undefined ? [] : [`标号表提示：${warning}`]),
      '限制说明：未评估不等于通过，需人工复核或补齐标号表后重跑。',
    ].join('\n'),
    figure_consistency_passed: false,
    figure_consistency_findings: [],
    figure_consistency_scope: 'not_assessed',
    figure_consistency_status: 'not_assessed',
  }
}

/** 构造不适用结果：关闭开关或没有附图时使用。 */
function notApplicableReport(reason?: string): PipelineState {
  return {
    figure_consistency_report: [
      reason === undefined
        ? '附图标记一致性检查：不适用。未检测到附图（has_drawings=false 且无 figure_analysis、figure_files、drawing_count 或附图说明条目）。'
        : `附图标记一致性检查：不适用。${reason}`,
      '限制说明：不适用不等于通过。',
    ].join('\n'),
    figure_consistency_passed: false,
    figure_consistency_findings: [],
    figure_consistency_scope: 'not_applicable',
    figure_consistency_status: 'not_applicable',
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

/** 把说明书校验器的违规映射成本原子发现；规则编号由调用方按检查项指定。 */
function violationsToFindings(
  violations: readonly SpecViolation[],
  rule: FigureConsistencyFinding['rule'],
): FigureConsistencyFinding[] {
  return violations.map(violation => ({
    rule,
    severity: violation.severity,
    message: violation.message,
  }))
}

/** 图号连续、顺序、重复、正文引用与声明数量判定。 */
function figureNumberFindings(state: PipelineState, text: string): FigureConsistencyFinding[] {
  const findings: FigureConsistencyFinding[] = [
    ...violationsToFindings(checkFigureNumberSequence(text), 'figure-number-gap'),
    ...violationsToFindings(checkFigureNumberDuplicate(text), 'figure-number-duplicate'),
  ]
  const section = getDrawingSection(text)
  const numbers = drawingEntries(section).map(entry => entry.number)
  let previous: number | undefined
  let outOfOrder = false
  for (const number of numbers) {
    if (previous !== undefined && number < previous) {
      outOfOrder = true
      break
    }
    previous = number
  }
  if (outOfOrder) {
    findings.push({
      rule: 'figure-number-order',
      severity: 'error',
      message: `附图说明的图号未按顺序排列：${numbers.map(number => `图${number}`).join('、')}（《专利法实施细则》第二十一条第一款）`,
    })
  }

  const bodyNumbers = [...new Set(figureNumbersIn(withoutDrawingSection(text)))].sort((left, right) => left - right)
  if (section.trim() === '' && bodyNumbers.length > 0) {
    findings.push({
      rule: 'figure-reference-missing',
      severity: 'warning',
      message: '正文引用了附图，但说明书缺少附图说明章节，无法核验图号顺序。',
    })
  } else {
    findings.push(...violationsToFindings(checkFigureReferenceMissing(text), 'figure-reference-missing'))
  }

  const drawingCount = state['drawing_count']
  if (typeof drawingCount === 'number' && Number.isInteger(drawingCount) && drawingCount >= 0) {
    findings.push(...violationsToFindings(checkDrawingCount(text, drawingCount), 'drawing-count-mismatch'))
    for (const number of bodyNumbers) {
      if (number <= drawingCount) continue
      findings.push({
        rule: 'figure-reference-missing',
        severity: 'error',
        message: `正文引用的图${number}超出声明的附图数量 ${drawingCount}（《专利法实施细则》第二十一条第一款）`,
      })
    }
  }

  return findings
}

/** 双向标号比对：正文标号必须在表内，表内标号必须在正文出现。 */
function numeralFindings(
  text: string,
  scope: string,
  tableNumerals: ReadonlySet<string>,
): { findings: FigureConsistencyFinding[]; bodyNumerals: string[] } {
  const findings: FigureConsistencyFinding[] = []
  const bodyNumerals = [...new Set(extractNameNumeralPairs(text).map(pair => pair.numeral.normalize('NFKC')))]
  for (const numeral of bodyNumerals) {
    if (tableNumerals.has(numeral)) continue
    findings.push({
      rule: 'numeral-unregistered',
      severity: 'error',
      message: `正文标号 ${numeral} 未在附图标记表（作用域 ${scope}）中登记（《专利法实施细则》第二十一条第二款）`,
    })
  }
  const mentioned = new Set(bodyNumerals)
  for (const numeral of [...tableNumerals].sort(compareNumerals)) {
    if (mentioned.has(numeral)) continue
    findings.push({
      rule: 'numeral-unmentioned',
      severity: 'warning',
      message: `附图标记表中的标号 ${numeral} 未在说明书正文出现（可能漏引；《专利法实施细则》第二十一条第二款）`,
    })
  }
  return { findings, bodyNumerals }
}

/** 渲染可复核的中文报告。 */
function renderReport(
  scope: string,
  bodyNumerals: readonly string[],
  tableNumerals: readonly string[],
  findings: readonly FigureConsistencyFinding[],
  warning: string | undefined,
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
    if (text.trim() === '') return degraded('figure-consistency', '输入为空（specification 缺失）')
    if (!this.enabled) {
      return notApplicableReport('本程序已关闭附图标记一致性检查（figureConsistencyEnabled=false）。')
    }
    if (!hasDrawings(state, text)) return notApplicableReport()
    if (hasFigureNumberSuffix(text)) {
      return unassessedReport('说明书含带字母后缀的图号（如图1A），首期只核纯数字与中文数字图号，本次未评估。')
    }
    if (this.loadTables === undefined) {
      return unassessedReport('未注入附图标记表读取器，本次未评估。')
    }

    let loaded: FigureNumeralTableLoad
    try {
      loaded = await this.loadTables()
    } catch (error) {
      return degraded(
        'figure-consistency',
        `读取附图标记表失败：${error instanceof Error ? error.message : String(error)}`,
      )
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
      )
    }
    const scope = table.scope
    const tableNumerals = new Set(
      table.numerals
        .map(item => normalizeNumeral(item.numeral))
        .filter((numeral): numeral is string => numeral !== undefined),
    )
    if (tableNumerals.size === 0) {
      return unassessedReport(`作用域 ${scope} 的附图标记表没有可用标号，本次未评估。`, loaded.warning)
    }

    const numeralsResult = numeralFindings(text, scope, tableNumerals)
    const findings = [...numeralsResult.findings, ...figureNumberFindings(state, text)]
    const failed = findings.some(finding => finding.severity === 'error')
    const status = failed ? 'failed' as const : 'passed' as const
    return {
      figure_consistency_report: renderReport(
        scope,
        numeralsResult.bodyNumerals,
        [...tableNumerals].sort(compareNumerals),
        findings,
        loaded.warning,
      ),
      figure_consistency_passed: status === 'passed',
      figure_consistency_findings: findings,
      figure_consistency_scope: scope,
      figure_consistency_status: status,
    }
  }
}
