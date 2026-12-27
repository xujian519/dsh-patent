/**
 * 撰写域原子：spec-check（说明书/权利要求合规检查）。
 *
 * 包装既有的确定性校验器，不新写规则：
 * - `mode: 'spec'`：`validateSpecification` 的完整说明书规则（A26.3 充分公开、
 *   A26.4 清楚支持），传 `claims` 时同时做权项特征覆盖；按违规 `family` 另写
 *   `spec_form_check_passed`、`spec_claims_check_passed`、
 *   `spec_figure_check_passed`、`spec_prohibitions_check_passed` 与 `spec_not_assessed`，
 *   供 legal-gaps 分条映射法条；
 * - `mode: 'claims'`：只跑 `checkClaimViolations`（A26.4 特征覆盖 + A31.1 单一性 +
 *   权项-实施例覆盖），避免把说明书形式规则套到权利要求文本上。
 *
 * 已存在的 `enablement_report` 与 `claim_breadth_report` 只作为评估输入记录：A26.3/A26.4
 * 的实体判定分别由 `enablement-report`、`claim-breadth` 原子作出，确定性规则不重判。
 *
 * 输入键可由阶段参数覆盖：`text_key`、`claims_key`、`title_key`、`abstract_key`、
 * `patent_type_key`、`has_drawings_key`、`figure_analysis_key`、`drawing_count_key`、
 * `abstract_figure_number_key`、`claim_units_key`、`coverage_entries_key`。工作流里
 * 收口阶段的产出落在 `state[stage.id]`，故 W-04 用 `claims_key: 'draft'` 读取布局后的权利要求。
 * `claim_units`、`coverage_entries` 缺失时从权利要求书与说明书确定性派生并写回状态；
 * `numeral_table` 优先读状态，缺失且注入标号表读取器时按案件作用域补入。形状不合法
 * 时跳过对应覆盖检查，并把原因写入 `spec_check_warnings`，不让整个说明书检查降级。
 */

import {
  type Atom,
  type PipelineState,
  type StageExecuteInput,
  type StageHandler,
  degraded,
  getStateArray,
  getStateString,
} from '@deepseek-ai/dsh-patent-core'
import {
  checkClaimViolations,
  computeSpecScore,
  renderSpecification,
  validateSpecification,
} from '../tool/validate-specification.ts'
import type {
  ClaimUnitInput,
  CoverageEntryInput,
  FigureAnalysisResult,
  NumeralTableItem,
  SpecFamily,
  ValidateSpecificationInput,
} from '../tool/spec-types.ts'
import { deriveClaimUnits, deriveCoverageEntries, hasClaimNumbering, hasEmbodimentSection } from '../tool/claim-inputs.ts'
import { resolveFigureNumeralTableScope } from './figure-consistency.ts'
import type { FigureNumeralTableLoader } from './figure-consistency.ts'
import { firstStateString, resolvePatentType, resolveTechDomain } from './state-values.ts'

/** Families whose errors make the specification's form check fail. */
const FORM_FAMILIES: readonly SpecFamily[] = ['structure', 'title', 'abstract', 'description', 'prohibitions', 'figures']

/** 检查模式：说明书规则集或权利要求规则集。 */
export type SpecCheckMode = 'spec' | 'claims'

/** spec-check 原子：说明书合规（spec）或权利要求合规（claims）的确定性检查。 */
export const specCheckAtom: Atom = {
  name: 'spec-check',
  description: '说明书/权利要求合规检查（A26.3/A26.4/A31）：spec 模式校验说明书规则集并输出形式、权项、附图、禁止性条款分项判定与未评估清单（读取 numeral_table 核对图面标号登记），claims 模式校验权项特征覆盖、单一性与实施例覆盖',
  category: 'gate',
  inputSchema: [
    'specification',
    'source_text',
    'claims_draft',
    'claims',
    'claim_units',
    'coverage_entries',
    'title',
    'invention_title',
    'abstract',
    'patent_type',
    'tech_domain',
    'resolved_tech_domain',
    'has_drawings',
    'figure_analysis',
    'numeral_table',
    'drawing_count',
    'abstract_figure_number',
    'enablement_report',
    'claim_breadth_report',
  ],
  outputSchema: [
    'spec_check_report',
    'spec_check_passed',
    'spec_check_score',
    'spec_check_violations',
    'specification_check_report',
    'specification_check_passed',
    'spec_form_check_report',
    'spec_form_check_passed',
    'spec_claims_check_report',
    'spec_claims_check_passed',
    'spec_figure_check_passed',
    'spec_prohibitions_check_passed',
    'spec_not_assessed',
    'spec_check_warnings',
    'claim_units',
    'coverage_entries',
    'numeral_table',
  ],
}

const SPEC_TEXT_KEYS = ['specification', 'source_text', 'text'] as const
const CLAIMS_TEXT_KEYS = ['claims_draft', 'claims', 'claim_text'] as const

/**
 * 读取可选数组键。
 * @param state - 阶段执行态。
 * @param key - 参数指定的键；为空时使用默认键。
 * @param fallback - 默认键。
 * @returns 数组值；缺失或非数组时返回 undefined。
 */
function optionalArray(state: PipelineState, key: string, fallback: string): unknown[] | undefined {
  const value = state[key.length > 0 ? key : fallback]
  return Array.isArray(value) ? value : undefined
}

/**
 * 解析检查模式。
 * @param state - 阶段执行态（阶段参数已合入）。
 * @returns 合法模式；未知值返回 undefined。
 */
function resolveMode(state: PipelineState): SpecCheckMode | undefined {
  const mode = getStateString(state, 'mode', 'spec')
  return mode === 'spec' || mode === 'claims' ? mode : undefined
}

/**
 * 读取可选数值键（正整数）。
 * @param state - 阶段执行态。
 * @param key - 状态键。
 * @returns 数值；缺失、非数字或非正整数时返回 undefined。
 */
function stateNumber(state: PipelineState, key: string): number | undefined {
  const value = state[key]
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined
}

/** 形状合法的附图标记表项。 */
function isNumeralTableItem(value: unknown): value is NumeralTableItem {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const numeral = (value as { numeral?: unknown }).numeral
  return typeof numeral === 'string' && numeral.trim() !== ''
}

/**
 * 读取附图标记表；形状不合法时返回提示而不是抛错。
 *
 * 标号表由上游阶段写入状态。形状非法只说明本次无法做覆盖检查，不能让整个
 * 说明书检查降级；调用方从 `spec_check_warnings` 读到该提示。
 * @param state - 阶段执行态。
 * @returns 合法表项与提示；状态里没有表时两者都缺省。
 */
function readNumeralTable(state: PipelineState): { table?: NumeralTableItem[]; warning?: string } {
  const raw = getStateArray(state, 'numeral_table')
  if (raw.length === 0) return {}
  const table: NumeralTableItem[] = []
  for (const [index, entry] of raw.entries()) {
    if (!isNumeralTableItem(entry)) {
      return { warning: `numeral_table[${index}] 形状不合法（每项须为 { numeral: 非空字符串 }）：本次未做标号表覆盖检查` }
    }
    table.push({ numeral: entry.numeral })
  }
  return { table }
}

/** 派生出的权项输入与提示。 */
type DerivedClaimInputs = {
  claimUnits?: ClaimUnitInput[]
  coverageEntries?: CoverageEntryInput[]
  warnings: string[]
}

/**
 * 读取状态里的权项输入；缺失时从权利要求书与说明书派生。
 * @param state - 阶段执行态（读取 `claim_units_key` / `coverage_entries_key` 覆盖）。
 * @param claims - 权利要求书全文。
 * @param text - 说明书全文。
 * @returns 权项、覆盖条目与派生提示。
 */
function resolveClaimInputs(state: PipelineState, claims: string, text: string): DerivedClaimInputs {
  const suppliedClaimUnits = optionalArray(state, getStateString(state, 'claim_units_key'), 'claim_units') as
    | ClaimUnitInput[]
    | undefined
  const suppliedCoverageEntries = optionalArray(
    state,
    getStateString(state, 'coverage_entries_key'),
    'coverage_entries',
  ) as CoverageEntryInput[] | undefined
  // 工作流没有上游阶段写这两键时，从权利要求书与说明书确定性派生，让 A31.1 与
  // A26.4 矩阵真正执行；显式提供的数组（含空数组）保持原样。
  const warnings: string[] = []
  let claimUnits = suppliedClaimUnits
  let coverageEntries = suppliedCoverageEntries
  if (claims.trim() !== '') {
    if (claimUnits === undefined) {
      claimUnits = deriveClaimUnits(claims)
      if (!hasClaimNumbering(claims)) {
        warnings.push('权利要求书未识别到权项编号，已按单项处理，A31.1 单一性检查未执行')
      }
    }
    if (coverageEntries === undefined) {
      coverageEntries = deriveCoverageEntries(claims, text)
      if (!hasEmbodimentSection(text)) {
        warnings.push('说明书未找到非空的「具体实施方式」章节，A26.4 覆盖矩阵未执行')
      } else if (coverageEntries.length < claimUnits.length) {
        warnings.push(`有 ${String(claimUnits.length - coverageEntries.length)} 条权利要求未提取到技术特征，A26.4 覆盖矩阵未覆盖这些权项`)
      }
    }
  }
  return {
    ...(claimUnits === undefined ? {} : { claimUnits }),
    ...(coverageEntries === undefined ? {} : { coverageEntries }),
    warnings,
  }
}

/** spec-check 执行器：按模式调用既有校验器并输出结构化违规项。 */
export class SpecCheckHandler implements StageHandler {
  readonly name = 'spec-check'
  readonly category = 'gate' as const
  /** 附图标记表读取器；给定且状态未带 `numeral_table` 时按作用域补入。 */
  private readonly loadNumeralTables: FigureNumeralTableLoader | undefined

  /**
   * @param deps - 可选的附图标记表读取器（与 figure-consistency 同源文件）。
   */
  constructor(deps: { loadNumeralTables?: FigureNumeralTableLoader } = {}) {
    this.loadNumeralTables = deps.loadNumeralTables
  }

  /**
   * 读取附图标记表：状态优先；缺失且注入读取器时按作用域从配置文件补入。
   * @param state - 阶段执行态（案件标识/标题决定标号作用域）。
   * @param figureAnalysis - 附图分析结果；没有图面标号时不读取标号表。
   * @returns 标号表与读取提示。
   */
  private async resolveNumeralTable(
    state: PipelineState,
    figureAnalysis: readonly FigureAnalysisResult[] | undefined,
  ): Promise<{ numeral: { table?: NumeralTableItem[]; warning?: string }; warnings: string[] }> {
    let numeral = readNumeralTable(state)
    const warnings: string[] = []
    if (numeral.warning !== undefined) warnings.push(numeral.warning)
    if (
      numeral.table === undefined
      && (figureAnalysis?.length ?? 0) > 0
      && this.loadNumeralTables !== undefined
    ) {
      try {
        const loaded = await this.loadNumeralTables()
        const table = resolveFigureNumeralTableScope(state, loaded.entries)
        if (table === undefined) {
          warnings.push('未找到与本案匹配的附图标记表作用域，本次未做标号表覆盖检查')
        } else {
          numeral = { table: table.numerals.map(item => ({ numeral: item.numeral })) }
        }
        if (loaded.warning !== undefined) warnings.push(loaded.warning)
      } catch (error) {
        warnings.push(`读取附图标记表失败：${error instanceof Error ? error.message : String(error)}`)
      }
    }
    return { numeral, warnings }
  }

  /**
   * 执行检查阶段。
   * @param input - 阶段执行输入（state 中已合入阶段参数）。
   * @returns 下一管线状态：报告、通过标记、得分与违规项。
   */
  async execute(input: StageExecuteInput): Promise<PipelineState> {
    const { state } = input
    const mode = resolveMode(state)
    if (mode === undefined) {
      return degraded('spec-check', `未知 mode：${getStateString(state, 'mode')}（只支持 spec/claims）`)
    }

    const text = firstStateString(state, [getStateString(state, 'text_key'), ...SPEC_TEXT_KEYS])
    const claims = firstStateString(state, [getStateString(state, 'claims_key'), ...CLAIMS_TEXT_KEYS])
    if (text.trim().length === 0) {
      return degraded('spec-check', `输入为空（mode=${mode}，说明书文本缺失）`)
    }
    if (mode === 'claims' && claims.trim().length === 0) {
      return degraded('spec-check', '输入为空（mode=claims，权利要求文本缺失）')
    }

    const claimInputs = resolveClaimInputs(state, claims, text)
    const claimUnits = claimInputs.claimUnits
    const coverageEntries = claimInputs.coverageEntries
    const warnings = [...claimInputs.warnings]
    const techDomain = resolveTechDomain(state)
    const title = firstStateString(state, [getStateString(state, 'title_key', 'title'), 'title', 'invention_title'])
    const abstract = firstStateString(state, [getStateString(state, 'abstract_key', 'abstract'), 'abstract'])
    const patentType = resolvePatentType(state)
    const hasDrawings = state[getStateString(state, 'has_drawings_key', 'has_drawings')]
    const figureAnalysis = optionalArray(
      state,
      getStateString(state, 'figure_analysis_key', 'figure_analysis'),
      'figure_analysis',
    ) as FigureAnalysisResult[] | undefined
    const drawingCount = stateNumber(state, getStateString(state, 'drawing_count_key', 'drawing_count'))
    const abstractFigureNumber = stateNumber(
      state,
      getStateString(state, 'abstract_figure_number_key', 'abstract_figure_number'),
    )
    const enablementReport = firstStateString(state, ['enablement_report'])
    const claimBreadthReport = firstStateString(state, ['claim_breadth_report'])
    const numeralResult = await this.resolveNumeralTable(state, figureAnalysis)
    const numeral = numeralResult.numeral
    warnings.push(...numeralResult.warnings)
    const validationInput: ValidateSpecificationInput = {
      text,
      ...(claims.trim().length > 0 ? { claims } : {}),
      ...(techDomain !== undefined ? { tech_domain: techDomain } : {}),
      ...(title.length > 0 ? { title } : {}),
      ...(abstract.length > 0 ? { abstract } : {}),
      ...(patentType !== undefined ? { patent_type: patentType } : {}),
      ...(typeof hasDrawings === 'boolean' ? { has_drawings: hasDrawings } : {}),
      ...(figureAnalysis !== undefined ? { figure_analysis: figureAnalysis } : {}),
      ...(numeral.table === undefined ? {} : { numeral_table: numeral.table }),
      ...(drawingCount !== undefined ? { drawing_count: drawingCount } : {}),
      ...(abstractFigureNumber !== undefined ? { abstract_figure_number: abstractFigureNumber } : {}),
      ...(claimUnits !== undefined ? { claim_units: claimUnits } : {}),
      ...(coverageEntries !== undefined ? { coverage_entries: coverageEntries } : {}),
      // 已存在的 enablement-report 报告只作为评估输入记录；降级标记不是报告。
      ...(enablementReport.length > 0 && !enablementReport.startsWith('[WORKFLOW_DEGRADED]')
        ? { enablement_report: enablementReport }
        : {}),
      ...(claimBreadthReport.length > 0 && !claimBreadthReport.startsWith('[WORKFLOW_DEGRADED]')
        ? { claim_breadth_report: claimBreadthReport }
        : {}),
    }

    if (mode === 'spec') {
      const output = validateSpecification(validationInput)
      const formViolations = output.violations.filter(v => FORM_FAMILIES.includes(v.family))
      const claimsViolations = output.violations.filter(v => v.family === 'claims')
      const blockingFormNotAssessed = output.not_assessed.filter(item => item.blocking === true)
      const formCheckPassed = !formViolations.some(v => v.blocking === true)
        && blockingFormNotAssessed.length === 0
      return {
        spec_check_report: renderSpecification(output, '说明书合规检查（A26.3/A26.4）'),
        spec_check_passed: output.passed,
        spec_check_score: output.score,
        spec_check_violations: output.violations,
        specification_check_report: renderSpecification(output, '说明书合规检查（A26.3/A26.4）'),
        specification_check_passed: output.passed,
        spec_form_check_report: renderSpecification(
          {
            ...output,
            violations: formViolations,
            not_assessed: blockingFormNotAssessed,
            formalBlockingPassed: formCheckPassed,
          },
          '说明书形式检查（细则第20/21条、指南第二部分第二章）',
        ),
        spec_form_check_passed: formCheckPassed,
        ...(claims.trim().length > 0
          ? {
            spec_claims_check_report: renderSpecification(
              { ...output, violations: claimsViolations, not_assessed: [] },
              '权利要求支持与单一性检查（A26.4/A31.1）',
            ),
            spec_claims_check_passed: !claimsViolations.some(v => v.severity === 'error'),
          }
          : {}),
        spec_figure_check_passed: !output.violations.some(v => v.family === 'figures' && v.severity === 'error'),
        spec_prohibitions_check_passed: !output.violations.some(v => v.family === 'prohibitions' && v.severity === 'error'),
        spec_not_assessed: output.not_assessed,
        spec_check_warnings: warnings,
        ...(claimUnits === undefined ? {} : { claim_units: claimUnits }),
        ...(coverageEntries === undefined ? {} : { coverage_entries: coverageEntries }),
        ...(numeral.table === undefined ? {} : { numeral_table: numeral.table }),
      }
    }

    const violations = checkClaimViolations(validationInput, text)
    const scored = computeSpecScore(violations)
    const report = renderSpecification(
      {
        passed: scored.passed,
        score: scored.score,
        formalBlockingPassed: scored.passed,
        draftDigest: '',
        violations,
        not_assessed: [],
        evaluated: [],
      },
      '权利要求合规检查（A26.4/A31.1）',
    )
    return {
      spec_check_report: report,
      spec_check_passed: scored.passed,
      spec_check_score: scored.score,
      spec_check_violations: violations,
      spec_claims_check_report: report,
      spec_claims_check_passed: scored.passed,
      spec_check_warnings: warnings,
      // mode=claims 已在入口拒绝空权利要求，派生结果必然存在。
      // oxlint-disable-next-line typescript/no-non-null-assertion -- claims 非空时派生数组存在
      claim_units: claimUnits!,
      // oxlint-disable-next-line typescript/no-non-null-assertion -- claims 非空时派生数组存在
      coverage_entries: coverageEntries!,
      ...(numeral.table === undefined ? {} : { numeral_table: numeral.table }),
    }
  }
}
