/**
 * `draft_specification` tool: deterministic patent-specification drafting
 * (technical field / background / summary / drawings / embodiments). Ported from
 * Sati's draftSpecification.ts. No LLM or dsh service dependency.
 * @module @deepseek-ai/dsh-patent-tools/tool/draft-specification
 */

import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { resolveDomain as resolveClaimDomain } from '@deepseek-ai/dsh-patent-core'
import { PatentToolError } from '../error.ts'
import { createToolInputReader, requireNonBlankText } from './internal/tool-input.ts'
import type { PatentType, TechDomain } from './draft-claims.ts'
import { WARNINGS_SCHEMA } from './internal/tool-output.ts'
import {
  AMENDMENT_RESERVE_KINDS,
  amendmentReserveWarnings,
  buildAmendmentReserve,
  type AmendmentReserveResult,
} from './amendment-reserve.ts'
import { parenthesizeMarks } from './spec-abstract.ts'
import {
  buildEmbodimentBlocks,
  numberFeatures,
  renderEmbodimentBlocks,
  type DroppedEmbodimentBlock,
  type EmbodimentBlock,
  type EmbodimentBuild,
  type SpecFigureMark,
} from './spec-blocks.ts'

/** Minimal figure-analysis shape the drafting layer reads (Sati figure/types.ts). */
type FigureAnalysisResult = {
  figureDescription: string
  electrical?: { components: Array<{ ref: string; name: string; value?: string }> }
}

/** Input for the draft_specification tool. */
export type DraftSpecificationInput = {
  /** Invention title (max 25 chars). */
  title: string
  /** Technical domain. */
  tech_domain?: TechDomain
  /** Patent type: invention or utility model (default invention). */
  patent_type?: PatentType
  /** Technical field explicitly supplied for the abstract (optional; never inferred from tech_domain). */
  technical_field?: string
  /** Technical problem to solve (optional). */
  technical_problem?: string
  /** Technical solution description (optional). */
  technical_solution?: string
  /** Beneficial effects (optional). */
  beneficial_effects?: string
  /** Main use explicitly supplied for the abstract (optional; never inferred from beneficial_effects). */
  main_use?: string
  /** Background / prior-art description (optional). */
  background?: string
  /** Drawing descriptions (optional, body only, e.g. "整体结构示意图"; no figure number prefix or terminal punctuation). */
  drawing_descriptions?: string[]
  /** Figure-analysis results (optional): auto-generate drawing descriptions when absent. */
  figure_analysis?: FigureAnalysisResult[]
  /** Embodiments (optional, may be several). */
  embodiments?: string[]
  /** PFIE feature texts; numbered `F1`, `F2`… in input order for block citations. */
  features?: string[]
  /** Source text used to verify each embodiment excerpt; defaults to `technical_solution`. */
  source_text?: string
  /** Figure marks (figure number plus reference numeral) cited by matching blocks. */
  figure_marks?: SpecFigureMark[]
  /** Whether drawings exist (utility models require them). */
  has_drawings?: boolean
  /**
   * Claim text. Independent claims are checked for three disclosure-grounded
   * alternatives. Omit it and the check stays unassessed.
   */
  claims?: string
}

/** One specification section (name, content, and placeholder flag). */
export type SpecificationSection = {
  name: string
  content: string
  /** Whether this is a template guide (missing user input). */
  placeholder: boolean
}

/** Output of the draft_specification tool. */
export type DraftSpecificationOutput = {
  title: string
  tech_domain: TechDomain
  patent_type: PatentType
  /** Deterministic abstract (≤300 characters) carrying the title, problem, solution and effects. */
  abstract: string
  sections: SpecificationSection[]
  /** Kept embodiment blocks with their feature and figure citations. */
  embodiment_blocks: EmbodimentBlock[]
  /** Blocks left out of the specification: empty, unanchored, or missing a required citation. */
  dropped_embodiment_blocks: DroppedEmbodimentBlock[]
  /** Whether every section carries written content rather than a drafting guide. */
  complete: boolean
  /** Sections still holding a drafting guide. */
  missing_inputs: string[]
  warnings: string[]
  /** Article 33 reserve index. Missing alternatives are gaps, not generated text. */
  amendment_reserve: AmendmentReserveResult
}

const DESCRIPTION = '根据技术交底书或技术方案撰写符合要求的专利说明书草案（技术领域/背景技术/发明内容/附图说明/具体实施方式五部分，无附图发明省略附图说明），具体实施方式按实施例标题分块并复核原文锚点，标注命中的 PFIE 特征编号与附图标记；摘录未命中原文、有特征表却未命中特征、或有附图标记表却未命中标记的实施例块整块丢弃，两项都未命中时记为未命中特征，标题前的总述段不要求这些引用。给出权利要求书时，把交底原文里按「权利要求N」与「结构等同 / 步骤替换 / 数值上下界」写明的替代抄入实施例索引；定位不到的只记缺口，不补写。同时生成不超过 300 字、不含关键词行的确定性摘要：按名称、所属技术领域（technical_field）、技术问题、技术方案要点、主要用途（main_use）组织；缺少技术领域或主要用途时只给提示，不从 tech_domain 枚举标签或有益效果猜测；超长时先按完整句压缩或省略有益效果与修饰，必要要素本身超限则返回可操作的校验错误，不在句中截断或删除必要要素。当用户要求撰写说明书、写专利申请文件时使用，避免自行手写说明书文本。'

/**
 * Render the canonical draft into model-facing Markdown.
 *
 * The five parts are the only headings: the draft body can be carried into the
 * specification as it is, and `validate_specification`'s heading set accepts
 * it. The placeholder marker stays in the section text (each placeholder
 * section's content opens with 【撰写指引】), so the title, the domain line and
 * the warnings are emphasis, not headings.
 * @param value - the drafted sections and warnings.
 * @returns the rendered Markdown text.
 */
export function renderDraftSpecification(value: DraftSpecificationOutput): string {
  const completeness = value.complete ? '完整' : `未完成（缺少：${value.missing_inputs.join('、')}）`
  const lines = [
    `**说明书草案（${value.title}）**`,
    `技术领域: ${value.tech_domain} · 专利类型: ${value.patent_type} · 完整度: ${completeness}`,
    '',
    `摘要: ${value.abstract}`,
    '',
  ]
  for (const section of value.sections) {
    lines.push(`## ${section.name}`, '', section.content, '')
  }
  if (value.warnings.length > 0) lines.push('**警告**', ...value.warnings.map(w => `- ${w}`))
  return lines.join('\n')
}

/** Technical-domain label for the 技术领域 section (general renders empty). */
const DOMAIN_LABELS: Partial<Record<TechDomain, string>> = {
  mechanical: '机械',
  electrical: '电学',
  chemical: '化学',
  software: '软件',
}

function buildTechField(title: string, domain: TechDomain, patentType: PatentType): SpecificationSection {
  const domainLabel = DOMAIN_LABELS[domain] ?? ''
  const subject = title.startsWith('一种') ? title : `一种${title}`
  const subjectTerm = patentType === 'utility_model' ? '本实用新型' : '本发明'
  const content = domainLabel.length > 0
    ? `${subjectTerm}涉及${domainLabel}技术领域，尤其涉及${subject}。`
    : `${subjectTerm}涉及${subject}。`
  return { name: '技术领域', content, placeholder: false }
}

function buildBackground(background?: string): SpecificationSection {
  if (background && background.trim()) return { name: '背景技术', content: background.trim(), placeholder: false }
  return { name: '背景技术', content: '【撰写指引】描述现有技术的不足：① 引证与本申请最接近的现有技术文件并注明出处；② 指出现有技术存在的问题/缺陷，引出本申请要解决的技术问题。', placeholder: true }
}

function buildContent(input: DraftSpecificationInput): SpecificationSection {
  const parts: string[] = []
  const problem = input.technical_problem?.trim()
  const solution = input.technical_solution?.trim()
  const effects = input.beneficial_effects?.trim()
  const subjectTerm = input.patent_type === 'utility_model' ? '本实用新型' : '本发明'
  if (problem) parts.push(`${subjectTerm}要解决的技术问题是：${problem}`)
  else parts.push('【撰写指引】记载要解决的技术问题（与背景技术的缺陷对应）。')
  if (solution) parts.push(`为解决上述技术问题，${subjectTerm}提供如下技术方案：${solution}`)
  else parts.push('【撰写指引】记载技术方案（与权利要求的技术特征对应，问题→方案→效果逻辑链完整）。')
  if (effects) parts.push(`${subjectTerm}的有益效果是：${effects}`)
  else parts.push('【撰写指引】记载有益效果（与区别技术特征对应，有对比实验或理论推导支撑）。')
  return { name: '发明内容', content: parts.join('\n'), placeholder: !(problem && solution && effects) }
}

/** 附图说明描述允许自带的图号前缀：`图1为`、`图 2是`、`附图3：`。 */
const FIGURE_PREFIX = /^\s*(?:图|附图)\s*(?:\d+|[一二三四五六七八九十百]+)\s*(?:为|是|：|:)?\s*/

/** 去掉描述自带的图号前缀；图号统一由 buildDrawings 按图序生成。 */
function stripFigurePrefix(text: string): string {
  return text.replace(FIGURE_PREFIX, '')
}

function buildDrawings(
  descriptions: string[] | undefined,
  hasDrawings: boolean | undefined,
  patentType: PatentType,
): SpecificationSection | undefined {
  if (descriptions && descriptions.length > 0) {
    const content = descriptions.map((d, i) => `图${i + 1}为${stripFigurePrefix(d.trim())}`).join('\n')
    return { name: '附图说明', content, placeholder: false }
  }
  if (hasDrawings === true || patentType === 'utility_model') {
    return { name: '附图说明', content: '【撰写指引】按图序逐图说明：图1为整体结构示意图，图2为局部放大图（按实际附图调整）。', placeholder: true }
  }
  // 指南第二部分第二章 2.3：发明专利可以没有附图，此时不输出空的附图说明章节。
  return undefined
}

function buildEmbodiments(build: EmbodimentBuild, patentType: PatentType | undefined, indexText: string): SpecificationSection {
  const base = build.blocks.length > 0
    ? { name: '具体实施方式', content: renderEmbodimentBlocks(build.blocks), placeholder: false }
    : { name: '具体实施方式', content: `【撰写指引】撰写至少一个实施例，使所属领域技术人员能够实现：① 实施例的操作步骤/参数/条件记载完整；② 数值范围给出端点值和至少一个中间值的实施例；③ 有益效果有定量效果数据；④ 有与最接近现有技术的对比实验数据（${patentType === 'utility_model' ? '实用新型' : '创造性'}判断的关键支撑）。`, placeholder: true }
  if (indexText.length === 0) return base
  return { ...base, content: `${base.content}\n\n实施例索引\n${indexText}` }
}

/** 摘要字符上限（按 Unicode 码点计）。 */
const ABSTRACT_CHAR_LIMIT = 300

/** 读取并规范化一个摘要来源字段：去首尾空白与句末标点，再统一给裸附图标记补括号。 */
function abstractField(text: string | undefined): string {
  return parenthesizeMarks((text ?? '').trim().replace(/[。；;，,！？!?]+$/u, '').trim())
}

/** 按 Unicode 码点计算文本长度。 */
function codepointLength(text: string): number {
  return Array.from(text).length
}

/**
 * 把可选效果按完整句截到字符预算内；不从中截断句子。
 * @param text - 可选效果全文。
 * @param budget - 可容纳的字符数。
 * @returns 能完整容纳的效果句；一句都放不下时为空串。
 */
function fitEffectSentences(text: string, budget: number): string {
  const sentences = [...text.matchAll(/[^\s。；;！？!?][^。；;！？!?]*[。；;！？!?]?/gu)].map(match => match[0])
  let result = ''
  for (const sentence of sentences) {
    const candidate = result + sentence
    if (codepointLength(candidate) > budget) break
    result = candidate
  }
  return result
}

/** 摘要组合结果：正文、缺失来源要素与效果压缩标记。 */
type ComposedAbstract = {
  readonly abstract: string
  readonly missingElements: readonly string[]
  readonly effectsOmitted: boolean
}

/**
 * 按显式来源组合五要素摘要，并返回缺少来源的要素。
 *
 * 必要要素（名称、已提供的技术领域/技术问题/技术方案/主要用途）保持全文，
 * 不在句中截断；总长超过 300 字时先按完整句压缩或省略可选的有益效果与修饰，
 * 必要要素本身超限则抛出可操作的校验错误。
 * @param input - the specification-drafting request.
 * @returns the abstract text, missing element labels and whether effects were reduced.
 */
function composeAbstractParts(input: DraftSpecificationInput): ComposedAbstract {
  const title = input.title.trim()
  const subject = title.startsWith('一种') ? title : `一种${title}`
  const term = input.patent_type === 'utility_model' ? '本实用新型' : '本发明'
  // 摘要正文与摘要校验共用同一标号判据：来源字段里的裸标号先补括号，避免草稿自己生成的摘要被自己的检查拒绝。
  const field = abstractField(input.technical_field)
  const problem = abstractField(input.technical_problem)
  const solution = abstractField(input.technical_solution)
  const use = abstractField(input.main_use)
  const effects = abstractField(input.beneficial_effects)
  const missingElements: string[] = []
  if (field.length === 0) missingElements.push('技术领域（technical_field）')
  if (problem.length === 0) missingElements.push('技术问题（technical_problem）')
  if (solution.length === 0) missingElements.push('技术方案（technical_solution）')
  if (use.length === 0) missingElements.push('主要用途（main_use）')
  const parts = [`${term}公开了${subject}`]
  if (field.length > 0) parts.push(`，属于${field}`)
  if (problem.length > 0) parts.push(`，要解决的技术问题是${problem}`)
  if (solution.length > 0) parts.push(`。技术方案：${solution}`)
  if (use.length > 0) parts.push(`。主要用途：${use}`)
  const core = parts.join('')
  const withEffects = (effectText: string): string => `${core}${effectText.length > 0 ? `。有益效果：${effectText}` : ''}。`
  const coreOnly = withEffects('')
  if (codepointLength(coreOnly) > ABSTRACT_CHAR_LIMIT) {
    const fields = Object.entries({
      title,
      technical_field: field,
      technical_problem: problem,
      technical_solution: solution,
      main_use: use,
    }).filter(([, value]) => value.length > 0)
      .map(([name, value]) => `${name} ${String(codepointLength(value))} 字`)
      .join('、')
    throw new PatentToolError(
      'invalid_tool_input',
      `摘要必要要素超过 ${String(ABSTRACT_CHAR_LIMIT)} 字上限（当前 ${String(codepointLength(coreOnly))} 字；${fields}）。请压缩必要输入后重新生成；不会在句中截断或删除必要要素换取长度。`,
      { tool: 'draft_specification' },
    )
  }
  if (effects.length === 0) {
    return { abstract: coreOnly, missingElements, effectsOmitted: false }
  }
  const full = withEffects(effects)
  if (codepointLength(full) <= ABSTRACT_CHAR_LIMIT) {
    return { abstract: full, missingElements, effectsOmitted: false }
  }
  const prefix = `${core}。有益效果：`
  const budget = ABSTRACT_CHAR_LIMIT - codepointLength(prefix) - 1
  const fitted = fitEffectSentences(effects, budget)
  return {
    abstract: fitted.length === 0 ? coreOnly : withEffects(fitted),
    missingElements,
    effectsOmitted: true,
  }
}

/**
 * Compose a deterministic abstract from the same fields the draft uses.
 *
 * The abstract never cites a claim number and carries no keyword line; bare
 * component marks are parenthesized so the result passes `checkAbstract`.
 * Optional effects are reduced at sentence boundaries before a core-element
 * overrun is rejected as an invalid tool input.
 * @param input - the specification-drafting request.
 * @returns the abstract text (1..300 characters).
 * @throws PatentToolError 必要要素本身超过 300 字上限时。
 */
export function composeAbstract(input: DraftSpecificationInput): string {
  return composeAbstractParts(input).abstract
}

function resolveDomain(hint: TechDomain | undefined, title: string, input: DraftSpecificationInput): TechDomain {
  // 用特征/权项判断，不用整段技术方案：背景与参数段落里的“接口/数据”会让
  // 机械装置先命中 software；特征表直接反映本发明所属领域。
  const features = input.features ?? []
  if (features.length === 0 && input.claims !== undefined) features.push(input.claims)
  return resolveClaimDomain(hint, title, features)
}

/** Enrich a figure description with electrical component detail (Step3), when present. */
function enrichFigureDescription(figure: FigureAnalysisResult): string {
  const base = figure.figureDescription.trim()
  const electrical = figure.electrical
  if (!electrical || electrical.components.length === 0) return base
  const hasAllRefs = electrical.components.every(component => base.includes(component.ref))
  if (hasAllRefs) return base
  const details = electrical.components.map(component => `${component.ref}-${component.name}${component.value ? `（${component.value}）` : ''}`).join('；')
  return base.length > 0 ? `${base}\n图中：${details}；` : `电路原理图；图中：${details}；`
}

/**
 * Pure entry point: assemble a five-part specification draft.
 * @param input - the specification-drafting request.
 * @returns the drafted sections and warnings.
 */
export function draftSpecification(input: DraftSpecificationInput): DraftSpecificationOutput {
  const title = input.title.trim()
  const patentType: PatentType = input.patent_type ?? 'invention'
  const domain = resolveDomain(input.tech_domain, title, input)
  const warnings: string[] = []
  if (input.patent_type === undefined) warnings.push('未声明专利类型，草案按发明专利处理')
  if (title.length > 25) warnings.push(`发明名称 ${title.length} 字，超过 25 字限制`)
  if (patentType === 'utility_model' && !input.has_drawings) warnings.push('实用新型必须有附图，请确认补充附图')
  const explicitDescriptions = input.drawing_descriptions && input.drawing_descriptions.length > 0 ? input.drawing_descriptions : undefined
  const autoDescriptions = input.figure_analysis?.map(f => enrichFigureDescription(f).trim()).filter(d => d.length > 0) ?? []
  const drawingDescriptions = explicitDescriptions ?? (autoDescriptions.length > 0 ? autoDescriptions : undefined)
  if (!explicitDescriptions && autoDescriptions.length > 0) warnings.push('附图说明由附图智能分析自动生成，请人工核对附图标记与图面一致')
  const splitSource = input.source_text ?? input.technical_solution
  const featureTable = numberFeatures(input.features)
  const embodimentBuild = buildEmbodimentBlocks({
    ...(splitSource === undefined ? {} : { sourceText: splitSource }),
    // 显式实施例的空锚点源表示“未提供原文”，跳过复核而不是拿技术方案代填。
    anchorText: input.source_text ?? '',
    ...(input.embodiments === undefined ? {} : { embodiments: input.embodiments }),
    ...(featureTable.length === 0 ? {} : { features: featureTable }),
    ...(input.figure_marks === undefined ? {} : { figureMarks: input.figure_marks }),
  })
  warnings.push(...embodimentBuild.warnings)
  const amendmentReserve = buildAmendmentReserve({
    sourceText: splitSource ?? '',
    claimsText: input.claims ?? '',
  })
  warnings.push(...amendmentReserveWarnings(amendmentReserve))
  const abstractParts = composeAbstractParts(input)
  if (abstractParts.missingElements.length > 0) {
    warnings.push(`摘要缺少必要要素：${abstractParts.missingElements.join('、')}（首期 warning；不从 tech_domain 枚举标签或有益效果句推断，请补充对应显式输入）`)
  }
  if (abstractParts.effectsOmitted) {
    warnings.push('摘要超过 300 字预算：已按完整句压缩或省略有益效果，必要要素全文保留')
  }
  const sections = [
    buildTechField(title, domain, patentType),
    buildBackground(input.background),
    buildContent(input),
    buildDrawings(drawingDescriptions, input.has_drawings, patentType),
    buildEmbodiments(embodimentBuild, patentType, amendmentReserve.indexText),
  ].filter((section): section is SpecificationSection => section !== undefined)
  const missingInputs = sections.filter(section => section.placeholder).map(section => section.name)
  return {
    title,
    tech_domain: domain,
    patent_type: patentType,
    abstract: abstractParts.abstract,
    sections,
    embodiment_blocks: embodimentBuild.blocks,
    dropped_embodiment_blocks: embodimentBuild.dropped,
    complete: missingInputs.length === 0,
    missing_inputs: missingInputs,
    warnings,
    amendment_reserve: amendmentReserve,
  }
}

const SECTION_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    name: { type: 'string', required: true },
    content: { type: 'string', required: true },
    placeholder: { type: 'boolean', required: true },
  },
} as const

const FIGURE_MARK_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    figure_number: { type: 'number', required: true },
    ref_number: { type: 'string', required: true },
  },
} as const

const EMBODIMENT_BLOCK_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    index: { type: 'number', required: true },
    heading: { type: 'string' },
    preamble: { type: 'boolean' },
    text: { type: 'string', required: true },
    feature_ids: { type: 'array', required: true, items: { type: 'string' } },
    figure_marks: { type: 'array', required: true, items: FIGURE_MARK_SCHEMA },
    anchor_reason: { type: 'string', required: true, enum: ['exact', 'normalized', 'not-found', 'empty'] },
  },
} as const

const DROPPED_EMBODIMENT_BLOCK_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    text: { type: 'string', required: true },
    reason: { type: 'string', required: true, enum: ['empty', 'anchor-not-found', 'feature-not-found', 'figure-mark-not-found'] },
  },
} as const

const input = createToolInputReader('draft_specification')
const invalidToolInput = input.invalid
const requireString = input.requireString

/**
 * Validate `figure_analysis` before drafting reads it. The tool schema types the
 * items as JSON, so a null entry or an object without `figureDescription` would
 * otherwise reach `.trim()` / `.length` as a bare TypeError.
 */
function parseFigureAnalysis(raw: unknown): FigureAnalysisResult[] {
  /* v8 ignore next -- the tool schema rejects a non-array before execute; the guard serves direct callers */
  if (!Array.isArray(raw)) throw invalidToolInput('figure_analysis 必须是数组')
  return raw.map((entry, index) => {
    const field = `figure_analysis[${index}]`
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      throw invalidToolInput(`${field} 必须是对象`)
    }
    const record = entry as Record<string, unknown>
    const figureDescription = requireString(record.figureDescription, `${field}.figureDescription`)
    if (record.electrical === undefined) return { figureDescription }
    if (record.electrical === null || typeof record.electrical !== 'object' || Array.isArray(record.electrical)) {
      throw invalidToolInput(`${field}.electrical 必须是对象`)
    }
    const electrical = record.electrical as Record<string, unknown>
    if (!Array.isArray(electrical.components)) {
      throw invalidToolInput(`${field}.electrical.components 必须是数组`)
    }
    const components = electrical.components.map((component, componentIndex) => {
      const componentField = `${field}.electrical.components[${componentIndex}]`
      if (component === null || typeof component !== 'object' || Array.isArray(component)) {
        throw invalidToolInput(`${componentField} 必须是对象`)
      }
      const item = component as Record<string, unknown>
      const value = item.value === undefined ? undefined : requireString(item.value, `${componentField}.value`)
      return {
        ref: requireString(item.ref, `${componentField}.ref`),
        name: requireString(item.name, `${componentField}.name`),
        ...(value === undefined ? {} : { value }),
      }
    })
    return { figureDescription, electrical: { components } }
  })
}

/** Arguments before figure analysis validation; the tool schema types every other field. */
type DraftSpecificationArgs = Omit<DraftSpecificationInput, 'figure_analysis'> & { figure_analysis?: unknown }

/** Build the typed drafting input from the model's JSON arguments. */
function parseDraftSpecificationInput(args: DraftSpecificationArgs): DraftSpecificationInput {
  const { figure_analysis: rawFigureAnalysis, ...rest } = args
  const figureAnalysis = rawFigureAnalysis === undefined ? undefined : parseFigureAnalysis(rawFigureAnalysis)
  return {
    ...rest,
    ...(figureAnalysis === undefined ? {} : { figure_analysis: figureAnalysis }),
  }
}

/**
 * 33 条替代的命中条目和缺口共用权利要求编号与替代种类。
 * @param extra - 该列表独有的字段。
 * @returns 工具输出 schema 中的数组字段。
 */
function amendmentReserveList<const Extra extends Record<string, { type: 'string' | 'number'; required?: true; enum?: readonly string[] }>>(extra: Extra) {
  return {
    type: 'array' as const,
    required: true as const,
    items: {
      type: 'object' as const,
      additionalProperties: false as const,
      properties: {
        claim_no: { type: 'number' as const, required: true as const },
        kind: { type: 'string' as const, required: true as const, enum: AMENDMENT_RESERVE_KINDS },
        ...extra,
      },
    },
  }
}

/**
 * Build the `draft_specification` tool (pure, no dependencies).
 * @returns a registry-ready tool definition.
 */
export function createDraftSpecificationTool(): ToolDefinition {
  return defineTool({
    name: 'draft_specification',
    description: DESCRIPTION,
    parameters: {
      title: { type: 'string', required: true, description: '发明名称（不超过 25 字）' },
      tech_domain: { type: 'string', enum: ['mechanical', 'electrical', 'chemical', 'software', 'general'], description: '技术领域（为空时自动识别）' },
      patent_type: { type: 'string', enum: ['invention', 'utility_model'], description: '专利类型：发明或实用新型（默认 invention）' },
      technical_field: { type: 'string', description: '所属技术领域（可选，摘要直接引用的显式来源；缺省时摘要不写技术领域并提示，不从 tech_domain 枚举推断）' },
      technical_problem: { type: 'string', description: '要解决的技术问题（可选，摘要与发明内容使用）' },
      technical_solution: { type: 'string', description: '技术方案描述（可选，摘要与发明内容使用）' },
      beneficial_effects: { type: 'string', description: '有益效果（可选，摘要超长时优先按完整句压缩或省略）' },
      main_use: { type: 'string', description: '主要用途（可选，摘要直接引用的显式来源；缺省时摘要不写主要用途并提示，不从有益效果推断）' },
      background: { type: 'string', description: '背景技术/现有技术描述（可选）' },
      drawing_descriptions: { type: 'array', items: { type: 'string' }, description: '附图说明（可选，每项只写图名与描述文字，不含图号与句末标点，如 "整体结构示意图"）' },
      figure_analysis: { type: 'array', items: { type: 'json' }, description: '附图智能分析结果（可选，未提供 drawing_descriptions 时自动生成附图说明）' },
      embodiments: { type: 'array', items: { type: 'string' }, description: '具体实施方式（可选，可多个实施例；未给出时按 source_text 的实施例标题切分）' },
      features: { type: 'array', items: { type: 'string' }, description: 'PFIE 特征文本（可选，按数组顺序编号 F1、F2…；实施例块引用命中特征的编号）' },
      source_text: { type: 'string', description: '交底书原文（可选，用于复核实施例摘录；缺省取 technical_solution）' },
      claims: { type: 'string', description: '权利要求书原文（可选）。给出时核对每条独权在交底原文中是否已有结构等同、步骤替换、数值上下界三条替代；缺省则不评估，也不补写' },
      figure_marks: { type: 'array', items: FIGURE_MARK_SCHEMA, description: '附图标记（可选，图号 + 数字标记；实施例块正文出现该标记时写入引用）' },
      has_drawings: { type: 'boolean', description: '是否有附图（实用新型必须有附图）' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          title: { type: 'string', required: true },
          tech_domain: { type: 'string', required: true, enum: ['mechanical', 'electrical', 'chemical', 'software', 'general'] },
          patent_type: { type: 'string', required: true, enum: ['invention', 'utility_model'] },
          abstract: { type: 'string', required: true, description: '确定性摘要（≤300 字，不含关键词行，不引用权利要求编号）' },
          sections: { type: 'array', required: true, items: SECTION_SCHEMA },
          embodiment_blocks: { type: 'array', required: true, items: EMBODIMENT_BLOCK_SCHEMA, description: '保留的实施例块及其特征/附图引用' },
          dropped_embodiment_blocks: { type: 'array', required: true, items: DROPPED_EMBODIMENT_BLOCK_SCHEMA, description: '未进入说明书的实施例块：空块、摘录未命中原文、有特征表却未命中特征、有附图标记表却未命中标记' },
          complete: { type: 'boolean', required: true },
          missing_inputs: { type: 'array', required: true, items: { type: 'string' } },
          warnings: WARNINGS_SCHEMA,
          amendment_reserve: {
            type: 'object',
            required: true,
            additionalProperties: false,
            description: '33 条替代索引。缺口只记录，不包含补写的替代正文',
            properties: {
              status: { type: 'string', required: true, enum: ['passed', 'failed', 'not-assessed'] },
              entries: amendmentReserveList({
                embodiment_index: { type: 'number' },
                quote: { type: 'string', required: true },
              }),
              gaps: amendmentReserveList({
                reason: { type: 'string', required: true, enum: ['missing', 'empty', 'anchor-not-found'] },
              }),
              indexText: { type: 'string', required: true },
            },
          },
        },
      },
      render: (_args, value) => [{ type: 'text', text: renderDraftSpecification(value) }],
    },
    // oxlint-disable-next-line typescript/require-await -- tool contract requires async execute
    async execute(args) {
      requireNonBlankText(args.title, 'draft_specification', 'title 为空（须为发明名称）')
      return draftSpecification(parseDraftSpecificationInput(args))
    },
  })
}
