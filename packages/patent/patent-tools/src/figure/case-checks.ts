/**
 * 案件级三项附图检查：跨图一致性、权项标号引用与权项关系覆盖。
 *
 * 输入是权项正文或已持久化的权项绑定，以及案件全部图的 artifact；结论由本模块
 * 确定性计算，不从模型自评或验收记录借用。输出写入 `CaseAcceptanceRecord.checks`，
 * 由成文门禁与最终交付核验按同一判据重算。
 * @module @deepseek-ai/dsh-patent-tools/figure/case-checks
 */

import {
  aggregateFigureStatus,
  canonicalJson,
  extractNameNumeralPairMatches,
  parseClaimDocument,
} from '@deepseek-ai/dsh-patent-core'
import type {
  CaseCheckName,
  CaseClaimBinding,
  CaseClaimRelationBinding,
  FigureAcceptanceFile,
  FigureAssessmentIssue,
  FigureCheckReport,
  FigureCheckStatus,
  FigureFinding,
  FigureVerificationIssue,
  VersionedDrawingArtifact,
} from '@deepseek-ai/dsh-patent-core'
import { checkClaimFigureCoverage, isRelationCoverageFinding } from './claim-figure-coverage.ts'
import type { ClaimFigureCoverageFinding, ClaimFigureCoverageReport, FigureMarkEntry } from './claim-figure-coverage.ts'
import {
  figureMarkEntryFromArtifact,
  reviewFiguresFromArtifactsSync,
  type CaseReviewFigure,
} from './case-facts.ts'
import { checkFigureSetConsistency, setConsistencyFindings } from './figure-set-consistency.ts'
import type { FigureSetReport } from './figure-set-consistency.ts'
import { extractClaimNumeralRefs } from './figure-text.ts'
import { defaultRelationDirection } from './relations.ts'
import type { RelationKind } from '@deepseek-ai/dsh-patent-core'

/** 关系动词到权威关系类型的映射；更具体的词排在前面。 */
const RELATION_VERBS: readonly { readonly verb: string; readonly kind: RelationKind }[] = [
  { verb: '电连接', kind: 'electrical' },
  { verb: '通信连接', kind: 'message' },
  { verb: '数据传输', kind: 'data_flow' },
  { verb: '控制连接', kind: 'control_flow' },
  { verb: '滑动连接', kind: 'slides' },
  { verb: '转动连接', kind: 'rotates' },
  { verb: '驱动连接', kind: 'drives' },
  { verb: '支撑连接', kind: 'supports' },
  { verb: '同轴', kind: 'coaxial' },
  { verb: '相邻', kind: 'adjacent' },
  { verb: '转动', kind: 'rotates' },
  { verb: '旋转', kind: 'rotates' },
  { verb: '驱动', kind: 'drives' },
  { verb: '支撑', kind: 'supports' },
  { verb: '支承', kind: 'supports' },
  { verb: '连接', kind: 'connects' },
  { verb: '包括', kind: 'contains' },
  { verb: '包含', kind: 'contains' },
]

/** 否定词；长词在前，避免「并不/不能/没有」被拆成单字。 */
const RELATION_NEGATOR =
  '(?:并非|并未|并不|没有|未能|未曾|不曾|无需|无须|不允许|不准|不必|不再|不能|不得|不可|无法|不会|不是|避免|防止|禁止|不|未|没|无|非(?!常))'

/** 否定词与关系动词之间允许的副词。 */
const RELATION_NEGATION_MODIFIER = '(?:直接(?:地)?|相互|彼此|实际|真正)?'

/** 否定词与部件对之间允许的连接词（「不与盖板（2）连接」）。 */
const RELATION_NEGATION_CONNECTOR = '(?:与|和|同|及|跟)?'

/** 位于关系动词前的否定串；连续否定词按奇偶判语义（双重否定为肯定）。 */
const RELATION_NEGATION_TAIL = new RegExp(
  `(?:${RELATION_NEGATOR}${RELATION_NEGATION_MODIFIER}${RELATION_NEGATION_CONNECTOR})+$`,
  'u',
)

/** 案级检查重算的输入。 */
export type CaseCheckInput = {
  /** 权项正文；给出时从正文推导权项绑定。 */
  readonly claims?: readonly string[]
  /** 已持久化的权项绑定；与 `claims` 同时给出时优先。 */
  readonly bindings?: readonly CaseClaimBinding[]
  /** 案件全部图的标号与关系。 */
  readonly figures: readonly FigureMarkEntry[]
}

/** 案级检查重算结果。 */
export type CaseCheckComputation = {
  /** 三项案级检查报告。 */
  readonly checks: Readonly<Record<CaseCheckName, FigureCheckReport>>
  /** 本次使用的权项绑定，供验收文件持久化。 */
  readonly bindings: readonly CaseClaimBinding[]
}

/** 整案规则评估的输入；图项按显式图号参与，不依赖数组顺序。 */
export type CaseReviewInput = {
  /** 权项正文；给出时从正文推导权项绑定。 */
  readonly claims?: readonly string[]
  /** 已持久化的权项绑定；与 `claims` 同时给出时优先。 */
  readonly bindings?: readonly CaseClaimBinding[]
  /** 按图收集的规则输入。 */
  readonly figures: readonly CaseReviewFigure[]
}

/** 缺少结构化图面数据的图号与原因。 */
export type UnavailableCaseFigure = {
  /** 图号（1 起）。 */
  readonly figureNumber: number
  /** 无法参与案级规则评估的具体原因。 */
  readonly reason: string
}

/** 整案规则评估结果。 */
export type CaseReviewComputation = CaseCheckComputation & {
  /** 至少一张图提供 PDIR 图面事实时为 true；全部图只有 basic/legacy 数据时为 false。 */
  readonly applicable: boolean
  /** 缺少结构化图面数据的图，按图号升序。 */
  readonly unavailableFigures: readonly UnavailableCaseFigure[]
}

/** 一次案级检查所需的权项上下文。 */
type CaseCheckContext = {
  readonly bindings: readonly CaseClaimBinding[]
  readonly claimContext: string
  readonly featureBindingCount: number
  readonly hasRelationBinding: boolean
}

/** 单条权项关系抽取结果。 */
type ClaimRelation = {
  readonly clause: string
  readonly source: string
  readonly target: string
  readonly kind: RelationKind
  readonly direction: 'directed' | 'undirected'
}

/**
 * 把权项文本拆成逐项正文；带编号的文本按编号切分，否则按行切分。
 * @param claims - 权项文本，每项可带编号。
 * @returns 逐项权项正文。
 */
export function splitClaimTexts(claims: readonly string[]): string[] {
  const texts: string[] = []
  for (const claim of claims) {
    const parsed = parseClaimDocument(claim).claims.map(entry => entry.text.trim()).filter(text => text !== '')
    if (parsed.length > 0) {
      texts.push(...parsed)
      continue
    }
    for (const line of claim.split(/\r?\n/)) {
      const trimmed = line.trim()
      if (trimmed !== '') texts.push(trimmed)
    }
  }
  return texts
}

/**
 * 从权项正文推导案级检查用的绑定。
 *
 * 标号引用用共享的权项标号抽取；关系只在同一分句中出现两个「名称+标号」与一个
 * 关系动词时生成，无法可靠判断的表述不生成关系，避免把自然语言硬套成虚假关系。
 * @param claims - 权项正文。
 * @returns 权项绑定；同一权项可含标号绑定与关系绑定。
 */
export function deriveClaimBindings(claims: readonly string[]): CaseClaimBinding[] {
  const texts = splitClaimTexts(claims)
  const bindings: CaseClaimBinding[] = []
  for (const [index, text] of texts.entries()) {
    const claimId = `claim_${String(index + 1)}`
    const refs = extractClaimNumeralRefs(text)
    if (refs.length > 0) {
      bindings.push({ claimId, feature: text, refNumbers: refs })
    }
    for (const relation of extractClaimRelations(text)) {
      const relationBinding: CaseClaimRelationBinding = {
        source: relation.source,
        target: relation.target,
        kind: relation.kind,
        direction: relation.direction,
      }
      bindings.push({
        claimId,
        feature: relation.clause,
        refNumbers: [relation.source, relation.target],
        relation: relationBinding,
        relationOnly: true,
      })
    }
  }
  return bindings
}

/** 一个分句内的「名称+标号」对与标号位置。 */
type ClausePair = {
  readonly pair: {
    readonly name: string
    readonly numeral: string
  }
  readonly numeralAt: number
}

/**
 * 把关系动词之前的部件名与标号替换为空白，避免名称里含「无」等字样时被当成否定词。
 * @param clause - 当前分句。
 * @param clauseStart - 分句在权项正文中的起点。
 * @param clausePairs - 分句内的部件对。
 * @param keywordAt - 关系动词在权项正文中的位置。
 * @returns 供否定词检查的动词前文本（去掉尾部空白）。
 */
function maskedRelationPrefix(
  clause: string,
  clauseStart: number,
  clausePairs: readonly ClausePair[],
  keywordAt: number,
): string {
  const chars = clause.split('')
  for (const entry of clausePairs) {
    const numeralLocal = entry.numeralAt - clauseStart
    const start = Math.max(clause.lastIndexOf(entry.pair.name, numeralLocal), 0)
    const end = numeralLocal + entry.pair.numeral.length
    for (let index = start; index < end && index < chars.length; index += 1) chars[index] = ' '
  }
  return chars.join('').slice(0, keywordAt - clauseStart).replace(/[\s）)]+$/u, '')
}

/**
 * 判断关系动词前是否存在奇数次否定。
 * @param prefix - 已遮住部件名称的动词前文本。
 * @returns 关系被否定时为 true；双重否定返回 false。
 */
function isNegatedRelation(prefix: string): boolean {
  const tail = RELATION_NEGATION_TAIL.exec(prefix)
  if (tail === null) return false
  const negators = new RegExp(RELATION_NEGATOR, 'gu')
  return [...tail[0].matchAll(negators)].length % 2 === 1
}

/**
 * 按分句抽取显式关系：两个「名称+标号」与一个关系动词同现时分句才生成关系。
 * @param text - 单条权项正文。
 * @returns 关系声明，按出现顺序去重。
 */
function extractClaimRelations(text: string): ClaimRelation[] {
  const pairs = extractNameNumeralPairMatches(text).map(pair => ({
    pair,
    numeralAt: text.indexOf(pair.numeral, pair.offset),
  }))
  if (pairs.length < 2) return []
  const relations: ClaimRelation[] = []
  const seen = new Set<string>()
  const separator = /[，,；;。]/gu
  let start = 0
  const ranges: { start: number; end: number }[] = []
  for (const match of text.matchAll(separator)) {
    ranges.push({ start, end: match.index })
    start = match.index + match[0].length
  }
  ranges.push({ start, end: text.length })
  for (const range of ranges) {
    const clause = text.slice(range.start, range.end)
    if (clause.trim() === '') continue
    const clausePairs = pairs.filter(entry => entry.numeralAt >= range.start && entry.numeralAt < range.end)
    // 只处理恰好两个标号的分句：三件以上的句子无法仅凭词法确定关系端点，宁可不生成。
    if (clausePairs.length !== 2) continue
    const hit = RELATION_VERBS.find(entry => clause.includes(entry.verb))
    if (hit === undefined) continue
    const keywordAt = range.start + clause.indexOf(hit.verb)
    const [first, second] = clausePairs
    /* v8 ignore next -- 上方的长度判断保证两项都存在。 */
    if (first === undefined || second === undefined) continue
    const keywordBetween = first.numeralAt < keywordAt && second.numeralAt > keywordAt
    const keywordTrailing = first.numeralAt < keywordAt && second.numeralAt < keywordAt
    // 只有关系动词位于两标号之间，或作为“A 与 B 连接”的谓语跟在两标号之后时成立；
    // “装置包括 A 和 B”一类总起句不生成关系。
    if (!keywordBetween && !(keywordTrailing && hit.kind !== 'contains')) continue
    const sourceEntry = first
    const targetEntry = second
    if (sourceEntry.pair.numeral === targetEntry.pair.numeral) continue
    if (isNegatedRelation(maskedRelationPrefix(clause, range.start, clausePairs, keywordAt))) continue
    const direction = defaultRelationDirection(hit.kind)
    const key = `${sourceEntry.pair.numeral}|${targetEntry.pair.numeral}|${hit.kind}|${direction}`
    if (seen.has(key)) continue
    seen.add(key)
    relations.push({
      clause: clause.trim(),
      source: sourceEntry.pair.numeral,
      target: targetEntry.pair.numeral,
      kind: hit.kind,
      direction,
    })
  }
  return relations
}

/**
 * 从案件全部图的 artifact 提取标号与关系。
 *
 * v2 从 PDIR 投影：组件取 `numeral` 与本图引用集合，关系取本图引用集合；
 * 剖视图未给关系时省略 `relations`，让关系检查记未评估而不是“无关系”。
 * v1 legacy 不含结构化 PDIR，按没有标号与关系数据返回。
 * @param artifacts - 案件全部图的 artifact。
 * @returns 按图号排序的图面事实。
 */
export function figureMarkEntriesFromArtifacts(
  artifacts: readonly VersionedDrawingArtifact[],
): FigureMarkEntry[] {
  return artifacts
    .map(figureMarkEntryFromArtifact)
    .sort((left, right) => left.figureNumber - right.figureNumber)
}

/**
 * 计算三项案级检查。
 * @param input - 权项正文或绑定，以及全部图的标号与关系。
 * @returns 三项检查报告与本次使用的绑定。
 */
export function computeCaseChecks(input: CaseCheckInput): CaseCheckComputation {
  const computed = evaluateCaseReview({
    ...(input.claims === undefined ? {} : { claims: input.claims }),
    ...(input.bindings === undefined ? {} : { bindings: input.bindings }),
    figures: input.figures.map(figure => ({ figureNumber: figure.figureNumber, marks: figure })),
  })
  return { checks: computed.checks, bindings: computed.bindings }
}

/**
 * 从权项正文或持久化绑定解析案级检查上下文。
 * @param input - 权项正文或绑定输入。
 * @returns 绑定、正文上下文与计数。
 */
function caseCheckContext(input: {
  readonly claims?: readonly string[]
  readonly bindings?: readonly CaseClaimBinding[]
}): CaseCheckContext {
  const bindings = input.bindings ?? deriveClaimBindings(input.claims ?? [])
  const claimContext = input.claims !== undefined && input.claims.some(text => text.trim() !== '')
    ? input.claims.join('\n')
    : bindings.map(binding => binding.feature).join('\n')
  return {
    bindings,
    claimContext,
    featureBindingCount: bindings.filter(binding => binding.relationOnly !== true).length,
    hasRelationBinding: bindings.some(binding => binding.relation !== undefined),
  }
}

/**
 * 对全部可用的图面事实计算三项案级检查。
 * @param input - 权项上下文与图面事实。
 * @param context - 已解析的权项上下文。
 * @returns 三项检查报告与绑定。
 */
function computeAvailableCaseChecks(
  input: CaseCheckInput,
  context: CaseCheckContext = caseCheckContext(input),
): CaseCheckComputation {
  const setReport = checkFigureSetConsistency(
    input.figures.map(figure => ({ figureNumber: figure.figureNumber, components: figure.components })),
    context.claimContext === '' ? undefined : context.claimContext,
  )
  const coverage = checkClaimFigureCoverage(context.bindings, input.figures)
  return {
    checks: {
      setConsistency: setConsistencyReport(setReport),
      claimReferenceCheck: claimReferenceReport(coverage, context.featureBindingCount),
      claimRelationCheck: claimRelationReport(coverage, context.hasRelationBinding),
    },
    bindings: context.bindings,
  }
}

/**
 * 按图收集的整案规则评估。
 *
 * 全部图都提供 PDIR 图面事实时与 {@link computeCaseChecks} 输出一致；存在缺少结构化
 * 图面数据的图时，仍对可用图计算确定可判的失败，未评估项按图号与原因列出，不把
 * 局部数据当成整案通过。全部图都只有 basic/legacy 数据时 `applicable` 为 false。
 * @param input - 权项上下文与按图收集的图面事实。
 * @returns 三项检查、绑定、适用性与不可评估图清单。
 */
export function evaluateCaseReview(input: CaseReviewInput): CaseReviewComputation {
  const figures = [...input.figures].sort((left, right) => left.figureNumber - right.figureNumber)
  const available = figures.flatMap((figure): FigureMarkEntry[] => (
    figure.marks === undefined ? [] : [{ ...figure.marks, figureNumber: figure.figureNumber }]
  ))
  const unavailable: UnavailableCaseFigure[] = figures
    .filter(figure => figure.marks === undefined)
    .map(figure => ({
      figureNumber: figure.figureNumber,
      reason: figure.unavailableReason ?? `图 ${String(figure.figureNumber)} 缺少结构化图面数据，无法参与整案检查`,
    }))
  if (unavailable.length === 0) {
    const context = caseCheckContext(input)
    const computed = computeAvailableCaseChecks({
      ...(input.claims === undefined ? {} : { claims: input.claims }),
      ...(input.bindings === undefined ? {} : { bindings: input.bindings }),
      figures: available,
    }, context)
    return { ...computed, applicable: true, unavailableFigures: [] }
  }
  const context = caseCheckContext(input)
  const coverage = checkClaimFigureCoverage(context.bindings, available, {
    unavailableFigures: unavailable,
  })
  return {
    checks: {
      setConsistency: partialSetConsistencyReport(figures, available, unavailable, context.claimContext),
      claimReferenceCheck: claimReferenceReport(coverage, context.featureBindingCount, unavailable),
      claimRelationCheck: claimRelationReport(coverage, context.hasRelationBinding, unavailable),
    },
    bindings: context.bindings,
    applicable: available.length > 0,
    unavailableFigures: unavailable,
  }
}

/**
 * 图面数据不完整时的跨图一致性报告：保留可用图之间确定可判的冲突与图号缺陷。
 * @param figures - 全部按图收集输入。
 * @param available - 可评估的图面事实。
 * @param unavailable - 不可评估的图与原因。
 * @param claimContext - 权项/说明书正文上下文。
 * @returns 跨图一致性检查报告。
 */
function partialSetConsistencyReport(
  figures: readonly CaseReviewFigure[],
  available: readonly FigureMarkEntry[],
  unavailable: readonly UnavailableCaseFigure[],
  claimContext: string,
): FigureCheckReport {
  const entries = figures.map(figure => ({
    figureNumber: figure.figureNumber,
    components: figure.marks === undefined ? [] : figure.marks.components,
  }))
  const report = checkFigureSetConsistency(
    entries,
    claimContext === '' ? undefined : claimContext,
  )
  const findings = setConsistencyFindings({
    conflicts: report.conflicts,
    missingFigureNumbers: report.missingFigureNumbers,
    duplicateFigureNumbers: report.duplicateFigureNumbers,
    missingRefs: [],
  })
  const numericStatus: FigureCheckStatus = report.conflicts.length > 0 ? 'failed' : 'not_assessed'
  const status = aggregateFigureStatus([
    { check: 'numeric-consistency', status: numericStatus },
    { check: 'figure-numbering', status: 'passed' },
    { check: 'claim-alignment', status: 'not_assessed' },
  ], findings)
  const assessmentIssues: FigureAssessmentIssue[] = status === 'not_assessed'
    ? [{ code: 'not-assessed', check: 'claim-alignment', message: '未提供权项正文或图面无数字标号，跨图权项对齐未评估' }]
    : []
  for (const figure of unavailable) {
    assessmentIssues.push({
      code: 'not-assessed',
      check: 'set-consistency',
      figureNumber: figure.figureNumber,
      message: figure.reason,
    })
  }
  const parts = [
    `附图 ${String(figures.length)} 张：${String(available.length)} 张可评估，${String(unavailable.length)} 张缺少结构化图面数据。`,
    `合并识别 ${String(Object.keys(report.numericComponents).length)} 个数字标记。`,
  ]
  if (report.conflicts.length > 0) parts.push(`跨图标记冲突 ${String(report.conflicts.length)} 处。`)
  if (report.missingFigureNumbers.length > 0) parts.push(`缺失图号 ${String(report.missingFigureNumbers.length)} 个。`)
  if (report.duplicateFigureNumbers.length > 0) parts.push(`重复图号 ${String(report.duplicateFigureNumbers.length)} 个。`)
  if (status === 'failed') {
    parts.push('跨图一致性检查未通过。')
  } else {
    parts.push('整案图面数据不完整，跨图一致性未评估。')
  }
  return {
    status,
    findings,
    assessmentIssues,
    summary: parts.join(''),
  }
}

/**
 * 把跨图一致性报告转成案级检查报告。
 * @param report - `checkFigureSetConsistency` 的结果。
 * @returns 案级检查报告。
 */
function setConsistencyReport(report: FigureSetReport): FigureCheckReport {
  const findings = setConsistencyFindings(report, '权利要求')
  const assessmentIssues: FigureAssessmentIssue[] = report.status === 'not_assessed'
    ? [{ code: 'not-assessed', check: 'claim-alignment', message: '未提供权项正文或图面无数字标号，跨图权项对齐未评估' }]
    : []
  return {
    status: report.status,
    findings,
    assessmentIssues,
    summary: report.summary,
  }
}

/**
 * 把权项覆盖发现投影为阻断级检查发现。
 * @param finding - 权项覆盖发现。
 * @returns 案级检查报告使用的发现条目。
 */
function blockingCoverageFinding(finding: ClaimFigureCoverageFinding): FigureFinding {
  return {
    check: finding.check,
    severity: 'blocking',
    message: finding.message,
    ...(finding.figureNumber === undefined
      ? {}
      : { locator: { figureNumber: finding.figureNumber } }),
  }
}

/**
 * 把权项覆盖报告的标号结论转成案级检查报告。
 * @param coverage - 权项图面覆盖报告。
 * @param bindingCount - 权项绑定条数。
 * @param unavailable - 缺少结构化图面数据的图与原因。
 * @returns 案级检查报告。
 */
function claimReferenceReport(
  coverage: ClaimFigureCoverageReport,
  bindingCount: number,
  unavailable: readonly UnavailableCaseFigure[] = [],
): FigureCheckReport {
  const findings = coverage.findings
    .filter(finding =>
      finding.check === 'feature-empty'
      || finding.check === 'feature-unbound'
      || finding.check === 'ref-not-on-figure')
    .map(blockingCoverageFinding)
  const referenceIssueMessage = bindingCount === 0
    ? '权项正文没有可核对的附图标记绑定'
    : '图面标号数据不足，权项标号引用未评估'
  const assessmentIssues: FigureAssessmentIssue[] = coverage.referenceStatus === 'not_assessed'
    ? [{
      code: 'not-assessed',
      check: 'claim-reference',
      message: referenceIssueMessage,
    }]
    : []
  for (const figure of unavailable) {
    assessmentIssues.push({
      code: 'not-assessed',
      check: 'claim-reference',
      figureNumber: figure.figureNumber,
      message: figure.reason,
    })
  }
  const missingNote = unavailable.length === 0
    ? ''
    : `图面数据缺失：${unavailable.map(figure => `图 ${String(figure.figureNumber)}`).join('、')}。`
  return {
    status: coverage.referenceStatus,
    findings,
    assessmentIssues,
    summary: `权项标号引用：${coverage.referenceStatus}；绑定 ${String(bindingCount)} 条。${coverage.summary}${missingNote}`,
  }
}

/**
 * 把权项覆盖报告的关系结论转成案级检查报告。
 * @param coverage - 权项图面覆盖报告。
 * @param hasRelationBinding - 权项是否声明了关系。
 * @param unavailable - 缺少结构化图面数据的图与原因。
 * @returns 案级检查报告。
 */
function claimRelationReport(
  coverage: ClaimFigureCoverageReport,
  hasRelationBinding: boolean,
  unavailable: readonly UnavailableCaseFigure[] = [],
): FigureCheckReport {
  const findings = coverage.findings
    .filter(finding => isRelationCoverageFinding(finding.check))
    .map(blockingCoverageFinding)
  const assessmentIssues: FigureAssessmentIssue[] = coverage.relationStatus === 'not_assessed' && hasRelationBinding
    ? [{
      code: 'not-assessed',
      check: 'claim-relation',
      message: '权项声明了关系，但图面关系数据不足或无法可靠判断',
    }]
    : []
  if (hasRelationBinding) {
    for (const figure of unavailable) {
      assessmentIssues.push({
        code: 'not-assessed',
        check: 'claim-relation',
        figureNumber: figure.figureNumber,
        message: figure.reason,
      })
    }
  }
  const relationPresence = hasRelationBinding ? '存在' : '不存在'
  const missingNote = !hasRelationBinding || unavailable.length === 0
    ? ''
    : `图面数据缺失：${unavailable.map(figure => `图 ${String(figure.figureNumber)}`).join('、')}。`
  const summary = coverage.relationStatus === 'not_applicable'
    ? '权项未声明关系，关系检查不适用。'
    : `权项关系检查：${coverage.relationStatus}；声明关系 ${relationPresence}。${coverage.summary}${missingNote}`
  return {
    status: coverage.relationStatus,
    findings,
    assessmentIssues,
    summary,
  }
}

/**
 * 比较验收记录与重算的三项案级检查是否逐项一致。
 * @param recorded - 验收记录中的案级检查。
 * @param computed - 重算的案级检查。
 * @returns 三项检查都一致时为 true。
 */
export function caseChecksConsistent(
  recorded: Readonly<Record<CaseCheckName, FigureCheckReport>>,
  computed: Readonly<Record<CaseCheckName, FigureCheckReport>>,
): boolean {
  const names: readonly CaseCheckName[] = ['setConsistency', 'claimReferenceCheck', 'claimRelationCheck']
  return names.every(name => canonicalJson(recorded[name]) === canonicalJson(computed[name]))
}

/**
 * 从已读取的验收文件与按图收集的事实重算并比对案级检查。
 *
 * 缺少 `figures` 时按 artifact 图号同步收集；legacy v1 制品没有图面分析数据，不会被
 * 当作「没有标号」。全部图都只有 basic/legacy 数据时案级规则不适用，返回计算出的
 * 未评估报告与空问题列表；混合数据仍报确定失败并按图定位未评估项。
 * @param input - 验收文件、已读取的 artifact 或按图收集事实、可选权项正文。
 * @returns 重算结果、适用性、一致性与问题。
 */
export function verifyCaseChecksForAcceptance(input: {
  readonly acceptance: FigureAcceptanceFile
  readonly artifacts: readonly VersionedDrawingArtifact[]
  readonly claims?: readonly string[]
  readonly figures?: readonly CaseReviewFigure[]
}): CaseCheckComputation & {
  readonly applicable: boolean
  readonly unavailableFigures: readonly UnavailableCaseFigure[]
  readonly consistent: boolean
  readonly issues: readonly FigureVerificationIssue[]
} {
  const figures = input.figures ?? reviewFiguresFromArtifactsSync(input.artifacts)
  const bindings = input.claims !== undefined && input.claims.some(text => text.trim() !== '')
    ? undefined
    : input.acceptance.case.claimBindings
  const computed = evaluateCaseReview({
    ...(input.claims === undefined ? {} : { claims: input.claims }),
    ...(bindings === undefined ? {} : { bindings }),
    figures,
  })
  if (!computed.applicable) {
    return { ...computed, consistent: true, issues: [] }
  }
  const consistent = caseChecksConsistent(input.acceptance.case.checks, computed.checks)
  const issues: FigureVerificationIssue[] = []
  if (!consistent) {
    issues.push({
      code: 'content-mismatch',
      check: 'case-checks',
      message: '按全部图 artifact 与权项输入重算的案级检查与验收记录不一致',
    })
  }
  for (const name of ['setConsistency', 'claimReferenceCheck', 'claimRelationCheck'] as const) {
    const report = computed.checks[name]
    if (report.status === 'failed') {
      const finding = report.findings[0]
      const figureNumber = finding?.locator?.figureNumber
      /* v8 ignore next -- failed reports always carry at least one finding. */
      const baseMessage = finding?.message ?? `${name} 未通过`
      issues.push({
        code: 'check-failed',
        check: name,
        ...(figureNumber === undefined ? {} : { figureNumber }),
        message: figureNumber === undefined ? baseMessage : `图 ${String(figureNumber)}：${baseMessage}`,
      })
    } else if (report.status === 'not_assessed') {
      const figureIssues = report.assessmentIssues.filter(issue => issue.figureNumber !== undefined)
      const selected = figureIssues.length > 0 ? figureIssues : report.assessmentIssues.slice(0, 1)
      for (const assessment of selected) {
        issues.push({
          code: 'not-assessed',
          check: name,
          ...(assessment.figureNumber === undefined ? {} : { figureNumber: assessment.figureNumber }),
          /* v8 ignore next -- not-assessed reports always explain their assessment issue. */
          message: assessment.message,
        })
      }
    }
  }
  return { ...computed, consistent, issues }
}
