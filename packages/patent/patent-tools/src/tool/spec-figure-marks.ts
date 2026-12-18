/**
 * Figure-mark consistency and drawing-description checks: the drawing
 * description, the figure analysis, the specification body, and the claims must
 * agree on the same reference marks and figure numbers.
 *
 * 判据在 `figure/figure-consistency.ts`；本模块只把说明书校验器的输入整形为
 * 判据输入，并把统一发现投影成 `SpecViolation`。文本解析（图号、附图说明条目、
 * 章节切分）在 `figure/figure-text.ts`，旧导出路径继续可用。
 */

import { evaluateFigureConsistency, toConsistencyFigure } from '../figure/figure-consistency.ts'
import type { FigureConsistencyFinding } from '../figure/figure-consistency.ts'
import { drawingEntries, getDrawingSection } from '../figure/figure-text.ts'
import type { FigureAnalysisResult, NumeralTableItem, SpecViolation } from './spec-types.ts'

export {
  countInDrawingSection,
  declaresNoDrawings,
  drawingEntries,
  drawingSectionHasFigures,
  extractClaimMarks,
  figureNumbersIn,
  getDrawingSection,
  hasFigureNumberSuffix,
  parseFigureNumber,
  withoutDrawingSection,
} from '../figure/figure-text.ts'
export type { DrawingEntry } from '../figure/figure-text.ts'

/** 说明书校验器交给统一判据的图面事实。 */
function figuresOf(figureAnalysis: readonly FigureAnalysisResult[]) {
  return figureAnalysis.map(toConsistencyFigure)
}

/** 按发现类别取统一判据的结果。 */
function findingsOf<C extends FigureConsistencyFinding['code']>(
  text: string,
  figureAnalysis: readonly FigureAnalysisResult[],
  claims: string | undefined,
  numeralTable: readonly NumeralTableItem[] | undefined,
  codes: readonly C[],
  declaredDrawingCount?: number,
): Extract<FigureConsistencyFinding, { code: C }>[] {
  const evaluation = evaluateFigureConsistency({
    figures: figuresOf(figureAnalysis),
    specification: text,
    claims,
    numeralTable,
    ...(declaredDrawingCount === undefined ? {} : { declaredDrawingCount }),
  })
  const wanted = new Set<string>(codes)
  return evaluation.findings.filter((finding): finding is Extract<FigureConsistencyFinding, { code: C }> => (
    wanted.has(finding.code)
  ))
}

/** 规约发现为一条说明书违规。 */
function violation(
  rule: string,
  severity: SpecViolation['severity'],
  message: string,
  suggestion?: string,
  section?: string,
): SpecViolation {
  return {
    rule,
    family: 'figures',
    severity,
    ...(section === undefined ? {} : { section }),
    message,
    ...(suggestion === undefined ? {} : { suggestion }),
  }
}

/**
 * Figure-mark consistency: drawing-description marks vs. figure-analysis marks.
 * Unusable figures are skipped per-figure (no all-or-nothing); a mark present in
 * the figure but absent from the drawing description is a warning (漏标), a mark
 * listed in the description but absent from the figure is an error (悬空), and a
 * mark present on the figure but never mentioned in the specification body is a
 * warning. Claims and the numeral table cannot substitute for description or
 * figure evidence. Claim mark references are reported under
 * `claim_figure_mark_reference`, separate from description support and figure presence.
 * @param text - the specification text (drawing-description section).
 * @param figureAnalysis - the figure-analysis results.
 * @param claims - the claims text (optional); bracketed marks there must exist in a figure.
 * @param numeralTable - the scoped numeral table (optional); it is used only by the
 *   registration check and does not suppress a dangling mark.
 * @returns the consistency violations found.
 */
export function checkFigureMarkConsistency(
  text: string,
  figureAnalysis: FigureAnalysisResult[],
  claims?: string,
  numeralTable?: readonly NumeralTableItem[],
): SpecViolation[] {
  if (figureAnalysis.length === 0) return []
  const findings = findingsOf(text, figureAnalysis, claims, numeralTable, [
    'analysis-unusable',
    'drawing-section-missing',
    'figure-mark-unlisted',
    'figure-mark-dangling',
    'figure-mark-unmentioned',
    'claim-mark-not-on-figure',
  ])
  const violations: SpecViolation[] = []
  for (const finding of findings) {
    switch (finding.code) {
      case 'analysis-unusable':
        violations.push(violation(
          'figure_mark_consistency',
          'warning',
          `附图分析结果不可用或不完整（${String(finding.count)} 张），请人工核对图面标号与附图说明`,
        ))
        break
      case 'drawing-section-missing':
        violations.push(violation(
          'figure_mark_consistency',
          'warning',
          '说明书缺少附图说明章节，无法核验附图标记与图面一致性',
          '补充附图说明章节，逐图列出标号对应的部件',
        ))
        break
      case 'figure-mark-unlisted':
        violations.push(violation(
          'figure_mark_consistency',
          'warning',
          `附图标记 ${finding.refs.join('、')} 未在附图说明中列出`,
          '在附图说明中补充对应标号的部件说明',
          '附图说明',
        ))
        break
      case 'figure-mark-dangling':
        violations.push(violation(
          'figure_mark_consistency',
          'error',
          `附图说明中的标记 ${finding.refs.join('、')} 在附图中不存在`,
          '核对图面标号，删除或更正附图说明中不存在的标号',
          '附图说明',
        ))
        break
      case 'figure-mark-unmentioned':
        violations.push(violation(
          'figure_mark_consistency',
          'warning',
          `附图标记 ${finding.refs.join('、')} 未在说明书正文（具体实施方式）提及`,
          '在具体实施方式中对照附图标记说明对应部件，保持图文一致',
          '具体实施方式',
        ))
        break
      case 'claim-mark-not-on-figure':
        violations.push(violation(
          'claim_figure_mark_reference',
          'warning',
          `权利要求引用的附图标记 ${finding.refs.join('、')} 在附图中不存在`,
          '核对权利要求中的括号标号与图面标号，删除或更正不存在的标号',
          '权利要求书',
        ))
        break
    }
  }
  return violations
}

/**
 * 图面标号必须已在当前作用域的附图标记表中登记。
 *
 * 表为空（未提供）或没有可用标号时不产发现，与 `figure_analysis` 的空数组口径一致：
 * 空表是「没有核对依据」，不是「所有标号都未登记」。只核数字标号，`U1` 这类结构图
 * 占位标号不参与——它们本来就不是登记在表里的部件标号。
 * @param figureAnalysis - 各图的识别结果。
 * @param numeralTable - 调用方从附图标记表读出的当前作用域条目。
 * @returns 未登记标号的发现；全部登记时为空。
 */
export function checkNumeralTableCoverage(
  figureAnalysis: readonly FigureAnalysisResult[],
  numeralTable: readonly NumeralTableItem[],
): SpecViolation[] {
  if (numeralTable.length === 0) return []
  const evaluation = evaluateFigureConsistency({
    figures: figuresOf(figureAnalysis),
    numeralTable,
  })
  const missing = evaluation.findings
    .flatMap(finding => finding.code === 'figure-mark-unregistered' ? finding.refs : [])
  if (missing.length === 0) return []
  return [violation(
    'figure_numeral_table',
    'warning',
    `图面标记 ${missing.join('、')} 未在附图标记表中登记`,
    '用 generate_patent_figure 重新出图以登记标号，或把该标号补进附图标记表',
    '附图说明',
  )]
}

/**
 * Figure numbers must start at 1 and stay contiguous (实施细则第二十一条第一款；
 * 指南第一部分第一章 4.3).
 * @param text - the specification text.
 * @returns the sequence violation, or empty when the numbers are contiguous.
 */
export function checkFigureNumberSequence(text: string): SpecViolation[] {
  const violations: SpecViolation[] = []
  const numbers = drawingEntries(getDrawingSection(text)).map(entry => entry.number)
  const max = numbers.length === 0 ? 0 : Math.max(...numbers)
  for (const finding of findingsOf(text, [], undefined, undefined, ['drawing-figure-number-gap'])) {
    violations.push(violation(
      'figure_number_sequence',
      'error',
      `附图编号不连续，缺少图${finding.figureNumbers.join('、图')}（《专利法实施细则》第二十一条第一款：附图应当按顺序编号）`,
      `按图1至图${String(max)}连续编号，或补上缺失的附图`,
      '附图说明',
    ))
  }
  return violations
}

/**
 * One figure number must not label two drawings.
 * @param text - the specification text.
 * @returns the duplicate violation, or empty when every number is unique.
 */
export function checkFigureNumberDuplicate(text: string): SpecViolation[] {
  const violations: SpecViolation[] = []
  for (const finding of findingsOf(text, [], undefined, undefined, ['drawing-figure-number-duplicate'])) {
    violations.push(violation(
      'figure_number_duplicate',
      'error',
      `附图编号重复：图${finding.figureNumbers.join('、图')}`,
      '为每幅附图分配唯一图号，并同步修改正文引用',
      '附图说明',
    ))
  }
  return violations
}

/**
 * Body references must name a figure the drawing description defines.
 * @param text - the specification text.
 * @returns the missing-reference violation, or empty when every reference resolves.
 */
export function checkFigureReferenceMissing(text: string): SpecViolation[] {
  const violations: SpecViolation[] = []
  for (const finding of findingsOf(text, [], undefined, undefined, ['figure-reference-missing'])) {
    violations.push(violation(
      'figure_reference_missing',
      'error',
      `正文引用的图${finding.figureNumbers.join('、图')}不在附图说明中`,
      '在附图说明中补充这些附图的图名，或更正正文中的图号',
    ))
  }
  return violations
}

/**
 * Every drawing-description entry must name what the figure shows.
 * @param text - the specification text.
 * @returns one violation per unnamed entry.
 */
export function checkFigureDescriptionName(text: string): SpecViolation[] {
  const violations: SpecViolation[] = []
  for (const finding of findingsOf(text, [], undefined, undefined, ['figure-description-name'])) {
    for (const number of finding.figureNumbers) {
      violations.push(violation(
        'figure_description_name',
        'error',
        `图${String(number)}未写明图名（《专利审查指南》第二部分第二章 2.2.5：附图说明应写明各幅附图的图名和内容）`,
        `写作「图${String(number)}为……示意图」，说明该图展示的内容`,
        '附图说明',
      ))
    }
  }
  return violations
}

/**
 * The declared drawing count must match the drawing-description entries.
 * @param text - the specification text.
 * @param declared - the caller-supplied drawing count.
 * @returns the count violation, or empty when the count matches or is absent.
 */
export function checkDrawingCount(text: string, declared: number | undefined): SpecViolation[] {
  if (declared === undefined) return []
  const violations: SpecViolation[] = []
  for (const finding of findingsOf(text, [], undefined, undefined, ['drawing-count-mismatch'], declared)) {
    violations.push(violation(
      'drawing_count',
      'error',
      `声明的附图数量为 ${String(finding.declared)} 幅，附图说明实际列出 ${String(finding.actual)} 幅`,
      '核对附图清单，保证声明的附图数量与附图说明、图面一致',
      '附图说明',
    ))
  }
  return violations
}

/**
 * 本申请已有的图号集合：优先取附图分析结果中的图号，其次从附图说明章节的「图N」提取。
 * @param text - 说明书全文。
 * @param figureAnalysis - 附图分析结果（可选）。
 * @returns 升序去重的图号列表。
 */
export function knownFigureNumbers(text: string, figureAnalysis?: FigureAnalysisResult[]): number[] {
  const numbers = new Set<number>()
  for (const figure of figureAnalysis ?? []) {
    if (figure.figureNumber !== undefined) numbers.add(figure.figureNumber)
  }
  // 两个来源都要合并：分析结果只覆盖读过的图，附图说明才是作者声明的完整图号表；
  // 有分析结果就丢掉附图说明会漏掉尚未读图的编号。
  const section = getDrawingSection(text)
  if (section !== '') {
    for (const number of drawingEntries(section).map(entry => entry.number)) numbers.add(number)
  }
  return [...numbers].sort((a, b) => a - b)
}
