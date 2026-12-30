/**
 * Domain-neutral description heuristics added after the form checks: background
 * citations, effect comparison, sequence listings, media in the text, term/mark
 * consistency, utility-model drawing content, and utility-model subject matter.
 *
 * Each rule is deterministic and reports a warning or error with the legal
 * basis that makes the defect actionable. None of them decides enablement or
 * support; those stay `not_assessed`.
 * @module @deepseek-ai/dsh-patent-tools/tool/spec-description-extras
 */

import { extractNameNumeralPairs } from '@deepseek-ai/dsh-patent-core'
import type { FigureCheckStatus, FigureContentKind, FilingPreflightFigureContent } from '@deepseek-ai/dsh-patent-core'
import { assessFigureContent, figurePurposeClues } from '../figure/registry.ts'
import type { FigureContentAssessment, FigureEvidenceGroup } from '../figure/registry.ts'
import { claimSubjects } from './internal/claim-subjects.ts'
import { drawingEntries, getDrawingSection } from './spec-figure-marks.ts'
import { sectionBodies } from './spec-placeholder.ts'
import type { PatentType } from './draft-claims.ts'
import type { FigureAnalysisResult, SpecNotAssessed, SpecViolation } from './spec-types.ts'

/**
 * A standard citation carries its number or a recognized code prefix. A bare
 * 「标准」 describes a requirement level, not a document.
 */
const STANDARD_REFERENCE = /(?:标准\s*(?:号|编号)|(?:GB|ISO|IEC|ASTM|JIS|DIN|EN|ANSI)\s*[/／\s-]*[A-Z]?\s*\d)/

/** Non-patent literature wording; a bare「会议」inside「会议系统」names a technical object instead. */
const NON_PATENT_CLAIM = '非专利文献|期刊|论文|会议论文|会议录|会议集|Proceedings'

/** Sentences that claim a specific prior-art document. */
const CITATION_CLAIM = new RegExp(`(?:专利号|公开号|公告号|对比文件\\s*\\d|专利文献|${NON_PATENT_CLAIM})|${STANDARD_REFERENCE.source}`)

/** A jurisdiction token or number prefix in a patent citation. */
const CITATION_COUNTRY = /(?:CN|US|EP|JP|KR|WO|DE|FR|GB|TW)\s*\d|中国|美国|欧洲|日本|韩国|德国|英国|世界知识产权组织/

/** A document number of at least four digits. */
const CITATION_NUMBER = /(?:[A-Z]{2}\s*)?\d{4,}/

/** A publication date in Chinese or numeric form. */
const CITATION_DATE = /\d{4}\s*年|\d{4}\s*[-/.]\s*\d{1,2}|公开日|公告日|申请日/

/** Comparison relations that tie an effect to prior art;「对比度」「对比剂」「对比增强」are compounds, not relations. */
const EFFECT_COMPARISON = /(?:相比|相对于|较(?:现有技术|对比例|比较例|对照例|对比文件)|(?:与|和|同|跟)[^，。；]{1,20}?(?:相比|比较|对比)(?!度|剂|增强))/g

/** Wording before a comparison relation that negates it (「未与现有技术对比」). */
const COMPARISON_NEGATION = /(?:未(?!来)|没有|无需|无须|不再|并非|尚未)/

/** Three-letter amino-acid chains joined by a hyphen. */
const AMINO_ACID_CHAIN =
  '(?:Ala|Arg|Asn|Asp|Cys|Gln|Glu|Gly|His|Ile|Leu|Lys|Met|Phe|Pro|Ser|Thr|Trp|Tyr|Val)[-–—]'

/** Sequence markers: database ids, nucleotide runs, or three-letter amino-acid chains. */
const SEQUENCE_MARKER = new RegExp(`SEQ\\s*ID\\s*NO|[ACGTU]{20,}|${AMINO_ACID_CHAIN}`, 'i')

/** An independent sequence-listing reference. */
const SEQUENCE_LISTING = /序列表|Sequence\s+Listing|ST\.26/i

/** Markdown or HTML image syntax in the specification body. */
const IMAGE_SYNTAX = /!\[[^\]]*\]\([^)]*\)|<img\b/i

/** A markdown table row. */
const TABLE_ROW = /^\s*\|.*\|\s*$/

/**
 * Background citations: a sentence that names a prior-art document must give
 * its jurisdiction, number, and date; a non-patent document must give its
 * source.
 * @param text - the specification text.
 * @returns one warning per missing citation element.
 */
export function checkBackgroundCitations(text: string): SpecViolation[] {
  const background = sectionBodies(text).find(section => section.name === '背景技术')?.body ?? ''
  if (background.trim().length === 0) return []
  const violations: SpecViolation[] = []
  for (const sentence of background.split(/[。；\n]+/)) {
    const claim = sentence.trim()
    if (claim.length === 0 || !CITATION_CLAIM.test(claim)) continue
    const isPatent = /专利|公开号|公告号|对比文件/.test(claim)
    if (isPatent) {
      const missing: string[] = []
      if (!CITATION_COUNTRY.test(claim)) missing.push('国别')
      if (!CITATION_NUMBER.test(claim)) missing.push('公开号/专利号')
      if (!CITATION_DATE.test(claim)) missing.push('公开日/公告日')
      if (missing.length > 0) {
        violations.push({
          rule: 'background_citation',
          family: 'description',
          severity: 'warning',
          section: '背景技术',
          message: `背景技术的引证缺少${missing.join('、')}：${claim.slice(0, 60)}（《专利审查指南》第二部分第二章 2.2.3）`,
          suggestion: '按「国别+公开号+公开日」写明引证文件；非专利文献写明出处、作者与日期',
        })
      }
    } else if (!/《[^》]+》|出版社/.test(claim) && !STANDARD_REFERENCE.test(claim)) {
      violations.push({
        rule: 'background_citation',
        family: 'description',
        severity: 'warning',
        section: '背景技术',
        message: `背景技术的非专利文献未注明出处：${claim.slice(0, 60)}（《专利审查指南》第二部分第二章 2.2.3）`,
        suggestion: '写明文献名称、作者、出处与公开日期',
      })
    }
  }
  return violations
}

/**
 * Whether an effect passage states a comparison object positively. The
 * relation must be in a clause without a preceding negation, so「未与现有技术
 * 对比」and a bare「现有技术」elsewhere do not count.
 * @param effects - the beneficial-effects passage.
 * @returns true when one clause names a comparison relation positively.
 */
function hasEffectComparison(effects: string): boolean {
  for (const clause of effects.split(/[，,；;。]/)) {
    for (const match of clause.matchAll(EFFECT_COMPARISON)) {
      if (!COMPARISON_NEGATION.test(clause.slice(0, match.index))) return true
    }
  }
  return false
}

/**
 * Beneficial effects must be tied to prior art; an effect sentence without a
 * comparison object cannot support inventiveness.
 * @param text - the specification text.
 * @returns one warning when the effect passage has no comparison object.
 */
export function checkEffectComparison(text: string): SpecViolation[] {
  const summary = sectionBodies(text).find(section => section.name === '发明内容')?.body ?? ''
  const start = summary.indexOf('有益效果')
  if (start < 0) return []
  /* v8 ignore next -- split always yields at least one element. */
  const effects = summary.slice(start).split(/\n{2,}/)[0]?.trim() ?? ''
  if (Array.from(effects).length < 12 || hasEffectComparison(effects)) return []
  return [{
    rule: 'effect_prior_art_comparison',
    family: 'description',
    severity: 'warning',
    section: '发明内容',
    message: '有益效果未与现有技术对比：缺少「相比现有技术」「相对于……」一类对比对象（《专利审查指南》第二部分第二章 2.2.4）',
    suggestion: '补充与最接近现有技术的对比，说明改进幅度或预料不到的技术效果',
  }]
}

/**
 * A sequence in the text requires a separate sequence listing.
 * @param text - the specification text.
 * @returns one warning when a sequence is present without a listing reference.
 */
export function checkSequenceListing(text: string): SpecViolation[] {
  if (!SEQUENCE_MARKER.test(text) || SEQUENCE_LISTING.test(text)) return []
  return [{
    rule: 'sequence_listing',
    family: 'description',
    severity: 'warning',
    message: '说明书出现核苷酸/氨基酸序列，但未提及独立序列表（《专利法实施细则》第二十条第四款；指南第二部分第十章 9.2）',
    suggestion: '把序列写入符合 ST.26 的独立序列表，并在说明书中注明其与本申请的对应关系',
  }]
}

/**
 * Images and tables in the description: images never belong in the text;
 * tables belong in 具体实施方式.
 * @param text - the specification text.
 * @returns one image error and one warning per table outside 具体实施方式.
 */
export function checkTextMedia(text: string): SpecViolation[] {
  const violations: SpecViolation[] = []
  if (IMAGE_SYNTAX.test(text)) {
    violations.push({
      rule: 'image_in_text',
      family: 'description',
      severity: 'error',
      message: '说明书文字部分出现图片（Markdown 图片或 <img>）：附图应作为独立附图提交，不能嵌入说明书正文（《专利审查指南》第二部分第二章 2.2.7）',
      suggestion: '删除正文中的图片，改为在「附图说明」中列出并在说明书附图中提交',
    })
  }
  for (const section of sectionBodies(text)) {
    if (section.name === '具体实施方式') continue
    if (!section.body.split('\n').some(line => TABLE_ROW.test(line))) continue
    violations.push({
      rule: 'table_outside_embodiment',
      family: 'description',
      severity: 'warning',
      section: section.name,
      message: `「${section.name}」出现表格：表格仅宜放在具体实施方式，用于参数或对照数据（《专利审查指南》第二部分第二章 2.2.7）`,
      suggestion: '把表格移入具体实施方式，或在正文中以文字叙述',
    })
  }
  return violations
}

/**
 * A reference mark must name one component and a component name must use one
 * mark. Both `名称（数字）` and bare `名称数字` pairs are compared through the
 * shared extractor, which excludes quantities, units, and procedural labels.
 * @param text - the specification text.
 * @returns one warning per mark or name used inconsistently.
 */
export function checkTermConsistency(text: string): SpecViolation[] {
  const byRef = new Map<string, Set<string>>()
  const byName = new Map<string, Set<string>>()
  for (const { name, numeral: ref } of extractNameNumeralPairs(text)) {
    const names = byRef.get(ref) ?? new Set<string>()
    names.add(name)
    byRef.set(ref, names)
    const refs = byName.get(name) ?? new Set<string>()
    refs.add(ref)
    byName.set(name, refs)
  }
  const violations: SpecViolation[] = []
  for (const [ref, names] of byRef) {
    if (names.size < 2) continue
    violations.push({
      rule: 'term_mark_consistency',
      family: 'figures',
      severity: 'warning',
      message: `附图标记 ${ref} 对应多个部件名：${[...names].join('、')}（《专利审查指南》第二部分第二章 2.2.6）`,
      suggestion: '同一标号只对应一个部件，统一部件名称或重新编号',
    })
  }
  for (const [name, refs] of byName) {
    if (refs.size < 2) continue
    violations.push({
      rule: 'term_mark_consistency',
      family: 'figures',
      severity: 'warning',
      message: `部件「${name}」使用了多个附图标记：${[...refs].join('、')}（《专利审查指南》第二部分第二章 2.2.6）`,
      suggestion: '同一部件在全文使用同一标号，或确认是否为不同部件',
    })
  }
  return violations
}

/** 组件类型中能表达产品结构证据的取值。 */
const STRUCTURAL_COMPONENT_KINDS: ReadonlySet<string> = new Set([
  'mechanical', 'electrical', 'interface', 'sensor', 'actuator',
])

/** 连接关系中能表达产品结构证据的取值；流程、数据流与控制流不作为结构依据。 */
const STRUCTURAL_RELATION_KINDS: ReadonlySet<string> = new Set([
  'contains', 'supports', 'connects', 'drives', 'slides', 'rotates', 'coaxial', 'adjacent', 'electrical',
])

/** 实用新型附图内容评估结果；未评估与违规分开返回，供正式预检分别记录。 */
export type UtilityModelFigureContentReport = {
  /** 聚合四态结论。 */
  readonly status: FigureCheckStatus
  /** 已确定的规则违规（仅失败项）；图名线索与缺证不进入 violations。 */
  readonly violations: readonly SpecViolation[]
  /** 缺少结构化证据或识图不可用时的未评估项。 */
  readonly notAssessed: readonly SpecNotAssessed[]
  /** 逐图评估明细。 */
  readonly assessments: readonly FigureContentAssessment[]
}

/**
 * 从识图结果组件推断内容类别（仅在无图型时使用）。
 * @param analysis - 附图分析结果。
 * @returns 能由组件类型与关系类型推出的内容类别。
 */
function inferContentFromAnalysis(analysis: FigureAnalysisResult): FigureContentKind | undefined {
  const components = analysis.components ?? []
  const connections = analysis.connections ?? []
  if (components.some(component => component.kind !== undefined && STRUCTURAL_COMPONENT_KINDS.has(component.kind))) {
    return 'structure'
  }
  if (connections.some(connection => STRUCTURAL_RELATION_KINDS.has(connection.kind))) return 'structure'
  return undefined
}

/**
 * 把一幅图的识图结果转为内容评估输入。
 * @param figureNumber - 图号。
 * @param name - 附图说明中的图名（仅作线索）。
 * @param analysis - 对应的识图结果。
 * @returns 统一评估结果。
 */
function assessAnalysisFigure(
  figureNumber: number,
  name: string,
  analysis: FigureAnalysisResult | undefined,
): FigureContentAssessment {
  if (analysis === undefined) {
    return assessFigureContent({
      figureNumber,
      applicationType: 'utility_model',
      purpose: name,
    })
  }
  if (!analysis.usable) {
    return assessFigureContent({
      figureNumber,
      applicationType: 'utility_model',
      typeId: 'unknown',
      purpose: name,
    })
  }
  const components: FigureEvidenceGroup[] = (analysis.components ?? []).map(component => ({
    id: component.refNumber,
    evidence: [{ locator: component.name ?? component.refNumber }],
  }))
  const relations: FigureEvidenceGroup[] = (analysis.connections ?? []).map(connection => ({
    id: `${connection.source}->${connection.target}`,
    evidence: [{ locator: connection.kind }],
  }))
  const inferred = analysis.figureType === undefined || analysis.figureType.trim() === ''
    ? inferContentFromAnalysis(analysis)
    : undefined
  return assessFigureContent({
    figureNumber,
    applicationType: 'utility_model',
    ...(analysis.figureType === undefined ? {} : { typeId: analysis.figureType }),
    ...(inferred === undefined ? {} : { content: inferred }),
    // 识图结果不携带来源类别；显式记 unknown，让结构/电路图等待线稿或 CAD 来源证据。
    source: 'unknown',
    purpose: name,
    ...(components.length === 0 ? {} : { components }),
    ...(relations.length === 0 ? {} : { relations }),
  })
}

/**
 * 评估实用新型附图是否表达受保护产品的形状、构造。
 *
 * 图型与结构化证据（组件、视图、关系）决定结论；图名正则只保留为线索，用于在缺证
 * 时提示人工复核，不单独判违法。只有流程图、改名性能图或明确非结构图型才判失败；
 * 结构图型缺来源或证据记 `not_assessed`，既不误放行也不伪造确定性违法结论。
 * @param text - 说明书文本。
 * @param patentType - 申请类型；非实用新型不检查。
 * @param figureAnalysis - 识图结果（可选）；缺省时无法证明结构，记未评估。
 * @returns 四态结论、违规与未评估项。
 */
export function evaluateUtilityModelFigureContent(
  text: string,
  patentType: PatentType | undefined,
  figureAnalysis?: readonly FigureAnalysisResult[],
): UtilityModelFigureContentReport {
  if (patentType !== 'utility_model') {
    return { status: 'not_applicable', violations: [], notAssessed: [], assessments: [] }
  }
  const entries = drawingEntries(getDrawingSection(text))
  const analysis = figureAnalysis ?? []
  if (entries.length === 0 && analysis.length === 0) {
    return { status: 'not_applicable', violations: [], notAssessed: [], assessments: [] }
  }
  const count = Math.max(entries.length, analysis.length)
  const assessments: FigureContentAssessment[] = []
  for (let index = 0; index < count; index += 1) {
    const figureNumber = index + 1
    const name = entries[index]?.name.trim() ?? ''
    const found = analysis.find(item => (item.figureNumber ?? index + 1) === figureNumber) ?? analysis[index]
    const base = assessAnalysisFigure(figureNumber, name, found)
    if (found !== undefined && !found.usable) {
      assessments.push({
        ...base,
        status: 'not_assessed',
        findings: [{
          rule: 'figure-shape-structure',
          status: 'not_assessed',
          message: `图 ${String(figureNumber)} 的图面分析不可用：结构表达未评估，需人工复核`,
        }],
        reason: `图 ${String(figureNumber)} 的图面分析不可用：结构表达未评估，需人工复核`,
      })
      continue
    }
    assessments.push(base)
  }
  const failed = assessments.filter(assessment => assessment.status === 'failed')
  const unassessed = assessments.filter(assessment => assessment.status === 'not_assessed')
  const violations: SpecViolation[] = []
  if (failed.length > 0) {
    const messages = failed.map(assessment => assessment.reason)
    violations.push({
      rule: 'utility_model_figure_content',
      family: 'figures',
      severity: 'warning',
      section: '附图说明',
      message: `${messages.join('；')}（《专利审查指南》第一部分第二章 7.3）`,
      suggestion: '补充表示产品形状、构造的结构视图（主视图、剖视图、爆炸图等），删除或标注现有技术图与流程图',
    })
  }
  const notAssessed: SpecNotAssessed[] = []
  const reasons = [...failed, ...unassessed]
    .flatMap((assessment) => {
      if (assessment.status === 'not_assessed') return [assessment.reason]
      return assessment.findings
        .filter(item => item.status === 'failed')
        .map(item => item.message)
    })
  if (unassessed.length > 0) {
    const clues = entries.map(entry => entry.name.trim()).filter((name) => {
      const hint = figurePurposeClues(name)
      return hint.effect || hint.process
    })
    const clueNote = clues.length > 0
      ? `；图名线索（${clues.join('、')}）仅作提示，不单独定论`
      : ''
    notAssessed.push({
      id: 'figure-structure-expression',
      label: '实用新型结构表达',
      reason: `${[...new Set(reasons)].join('；')}${clueNote}`,
      blocking: true,
    })
  }
  const status: FigureCheckStatus = failed.length > 0 ? 'failed' : 'not_assessed'
  return { status, violations, notAssessed, assessments }
}

/**
 * 从同案 PDIR artifact 汇总的逐图评估生成实用新型结构表达结论。
 *
 * 已评估的 `structureStatus` 来自 `assessFigureContent`（PDIR 类型、来源与部件/视图/关系
 * 证据）；图名仍只作为线索附在未评估原因中。任一幅图通过即满足「至少一幅表示形状构造」，
 * 全部失败时报告确定性违规，只有未评估时记未评估项。
 * @param text - 说明书文本。
 * @param patentType - 申请类型；非实用新型不检查。
 * @param contents - 逐图内容、来源、用途与结构表达评估。
 * @returns 四态结论、违规与未评估项。
 */
export function evaluateUtilityModelFigureContents(
  text: string,
  patentType: PatentType | undefined,
  contents: readonly FilingPreflightFigureContent[],
): UtilityModelFigureContentReport {
  if (patentType !== 'utility_model') {
    return { status: 'not_applicable', violations: [], notAssessed: [], assessments: [] }
  }
  if (contents.length === 0) {
    return evaluateUtilityModelFigureContent(text, patentType)
  }
  const names = drawingEntries(getDrawingSection(text))
    .map(entry => entry.name.trim())
    .filter(name => name.length > 0)
  const clues = names.filter((name) => {
    const hint = figurePurposeClues(name)
    return hint.effect || hint.process
  })
  const clueNote = clues.length > 0 ? `；图名线索（${clues.join('、')}）仅作提示，不单独定论` : ''
  const passed = contents.filter(entry => entry.structureStatus === 'passed')
  if (passed.length > 0) {
    return { status: 'passed', violations: [], notAssessed: [], assessments: [] }
  }
  const failed = contents.filter(entry => entry.structureStatus === 'failed')
  const unassessed = contents.filter(entry => entry.structureStatus === 'not_assessed')
  const violations: SpecViolation[] = failed.length === 0
    ? []
    : [{
      rule: 'utility_model_figure_content',
      family: 'figures',
      severity: 'warning',
      section: '附图说明',
      message: `${failed.map(entry => entry.reason).join('；')}${clueNote}（《专利审查指南》第一部分第二章 7.3）`,
      suggestion: '补充表示产品形状、构造的结构视图（主视图、剖视图、爆炸图等），删除或标注现有技术图与流程图',
    }]
  const notAssessed: SpecNotAssessed[] = [{
    id: 'figure-structure-expression',
    label: '实用新型结构表达',
    reason: `${[...unassessed.map(entry => entry.reason), ...failed.map(entry => entry.reason)].join('；')}${clueNote}`,
    blocking: true,
  }]
  const status: FigureCheckStatus = failed.length > 0 ? 'failed' : 'not_assessed'
  return { status, violations, notAssessed, assessments: [] }
}

/**
 * 实用新型附图内容检查的便捷入口，仅返回已确定的违规。
 *
 * 图名正则降为线索：缺结构化图面分析时不再依据图名直接报违法，而是由
 * {@link evaluateUtilityModelFigureContent} 返回未评估项。
 * @param text - the specification text.
 * @param patentType - the application type; other types are not checked.
 * @param figureAnalysis - 识图结果（可选）。
 * @returns 已确定的违规；缺证由调用方从评估结果取未评估项。
 */
export function checkUtilityModelFigureContent(
  text: string,
  patentType: PatentType | undefined,
  figureAnalysis?: readonly FigureAnalysisResult[],
): SpecViolation[] {
  return [...evaluateUtilityModelFigureContent(text, patentType, figureAnalysis).violations]
}

/** 权利要求主题名称落在末尾的方法或工艺表述（实用新型不含方法主题）。 */
const METHOD_SUBJECT = /(?:方法|工艺|步骤)$/

/** 权利要求主题名称落在末尾的组合物或无固定形状产品表述。 */
const COMPOSITION_SUBJECT = /(?:组合物|混合物|配方|涂料|润滑脂|溶液|乳液|悬浮液|粉体|粉末)$/

/**
 * A utility model protects only a product's shape, structure, or their
 * combination, so a claim whose subject is a method or a composition is not
 * admissible subject matter for it. Only independent claims are checked: a
 * dependent claim's subject is read after「所述」(「所述方法」), so it repeats
 * the independent claim's subject instead of introducing its own. The subject's
 * ending alone decides, so a device named for the process it performs
 * («用于制造螺栓的模具») is not flagged.
 * @param claims - the claims text; absent or blank input is not checked.
 * @param patentType - the application type; only `utility_model` is checked.
 * @returns one error per offending claim, in claim order.
 */
export function checkUtilityModelSubjectMatter(
  claims: string | undefined,
  patentType: PatentType | undefined,
): SpecViolation[] {
  if (patentType !== 'utility_model') return []
  if (claims === undefined || claims.trim().length === 0) return []
  const violations: SpecViolation[] = []
  for (const { number, subject } of claimSubjects(claims)) {
    if (METHOD_SUBJECT.test(subject)) {
      violations.push({
        rule: 'utility_model_method_claim',
        family: 'claims',
        severity: 'error',
        message: `实用新型不得包含方法主题：第 ${number} 项权利要求的主题为「${subject}」，《专利法》第二条第三款只保护产品的形状、构造或者其结合`,
        suggestion: '方法主题不属于实用新型客体：将方法另案申请发明，本案改写为产品权利要求，或整体改以发明提出申请',
      })
      continue
    }
    if (COMPOSITION_SUBJECT.test(subject)) {
      violations.push({
        rule: 'utility_model_composition',
        family: 'claims',
        severity: 'error',
        message: `实用新型不得保护组合物或无固定形状产品：第 ${number} 项权利要求的主题为「${subject}」，《专利法》第二条第三款只保护产品的形状、构造或者其结合`,
        suggestion: '组合物与无固定形状的产品不属于实用新型客体：改以发明提出申请，或把主题改写为具有确定形状、构造的产品',
      })
    }
  }
  return violations
}
