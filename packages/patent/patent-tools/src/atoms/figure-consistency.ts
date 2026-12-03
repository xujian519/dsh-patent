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
 * 开关关闭、无附图、未注入读取器或找不到对应作用域时写未评估/不适用，不使用空表判失败。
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
  drawingEntries,
  figureNumbersIn,
  getDrawingSection,
  withoutDrawingSection,
} from '../tool/spec-figure-marks.ts'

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

/** 检查状态：`unassessed`、`not-applicable`，或实际评估所用的标号作用域。 */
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
  ],
}

/** 构造未评估结果：关闭开关、缺读取器或无可用标号表时使用。 */
function unassessedReport(reason: string, warning?: string): PipelineState {
  return {
    figure_consistency_report: [
      `附图标记一致性检查：未评估。${reason}`,
      ...(warning === undefined ? [] : [`标号表提示：${warning}`]),
      '限制说明：未评估不等于通过，需人工复核或补齐标号表后重跑。',
    ].join('\n'),
    figure_consistency_passed: false,
    figure_consistency_findings: [],
    figure_consistency_scope: 'unassessed',
  }
}

/** 构造不适用结果：没有附图时使用。 */
function notApplicableReport(): PipelineState {
  return {
    figure_consistency_report: [
      '附图标记一致性检查：不适用。未检测到附图（has_drawings=false 且无 figure_analysis、figure_files、drawing_count 或附图说明条目）。',
      '限制说明：不适用不等于通过。',
    ].join('\n'),
    figure_consistency_passed: false,
    figure_consistency_findings: [],
    figure_consistency_scope: 'not-applicable',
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
    candidates.push(trimmed)
    const base = trimmed.split(/[\\/]/).filter(Boolean).at(-1)
    if (base !== undefined && base !== trimmed) candidates.push(base)
  }
  return [...new Set(candidates)]
}

/** 选取标号作用域：优先匹配案件标识或标题；只有一条表时直接采用。 */
function resolveScope(state: PipelineState, tables: readonly FigureNumeralEntry[]): FigureNumeralEntry | undefined {
  const candidates = scopeCandidates(state)
  const matched = tables.find(entry => candidates.includes(entry.scope))
  if (matched !== undefined) return matched
  if (tables.length === 1) return tables[0]
  return undefined
}

/** 图号连续、顺序、重复、正文引用与声明数量判定。 */
function figureNumberFindings(state: PipelineState, text: string): FigureConsistencyFinding[] {
  const findings: FigureConsistencyFinding[] = []
  const section = getDrawingSection(text)
  const numbers = drawingEntries(section).map(entry => entry.number)
  const described = new Set(numbers)
  const unique = [...described].sort((left, right) => left - right)

  if (unique.length > 0) {
    const max = unique.reduce((highest, number) => Math.max(highest, number), 0)
    const missing: number[] = []
    for (let number = 1; number <= max; number += 1) {
      if (!described.has(number)) missing.push(number)
    }
    if (missing.length > 0) {
      findings.push({
        rule: 'figure-number-gap',
        severity: 'error',
        message: `图号不连续：缺少图${missing.join('、图')}（《专利法实施细则》第二十一条第一款：附图应当按顺序编号）`,
      })
    }
    const seenNumbers = new Set<number>()
    const duplicates = new Set<number>()
    for (const number of numbers) {
      if (seenNumbers.has(number)) duplicates.add(number)
      seenNumbers.add(number)
    }
    if (duplicates.size > 0) {
      findings.push({
        rule: 'figure-number-duplicate',
        severity: 'error',
        message: `图号重复：图${[...duplicates].join('、图')}（《专利法实施细则》第二十一条第一款）`,
      })
    }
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
  }

  const bodyNumbers = [...new Set(figureNumbersIn(withoutDrawingSection(text)))].sort((left, right) => left - right)
  if (section.trim() === '' && bodyNumbers.length > 0) {
    findings.push({
      rule: 'figure-reference-missing',
      severity: 'warning',
      message: '正文引用了附图，但说明书缺少附图说明章节，无法核验图号顺序。',
    })
  } else {
    for (const number of bodyNumbers) {
      if (described.has(number)) continue
      findings.push({
        rule: 'figure-reference-missing',
        severity: 'error',
        message: `正文引用的图${number}不在附图说明中（《专利法实施细则》第二十一条第一款）`,
      })
    }
  }

  const drawingCount = state['drawing_count']
  if (typeof drawingCount === 'number' && Number.isInteger(drawingCount) && drawingCount >= 0) {
    if (unique.length !== drawingCount) {
      findings.push({
        rule: 'drawing-count-mismatch',
        severity: 'error',
        message: `声明的附图数量为 ${drawingCount} 幅，附图说明实际列出 ${unique.length} 幅。`,
      })
    }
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
      return unassessedReport('本程序已关闭附图标记一致性检查（figureConsistencyEnabled=false）。')
    }
    if (!hasDrawings(state, text)) return notApplicableReport()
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
    const passed = !findings.some(finding => finding.severity === 'error')
    return {
      figure_consistency_report: renderReport(
        scope,
        numeralsResult.bodyNumerals,
        [...tableNumerals].sort(compareNumerals),
        findings,
        loaded.warning,
      ),
      figure_consistency_passed: passed,
      figure_consistency_findings: findings,
      figure_consistency_scope: scope,
    }
  }
}
