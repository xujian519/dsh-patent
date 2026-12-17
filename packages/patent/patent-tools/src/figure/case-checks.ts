/**
 * 案件级三项附图检查：跨图一致性、权项标号引用与权项关系覆盖。
 *
 * 输入是权项正文或已持久化的权项绑定，以及案件全部图的 artifact；结论由本模块
 * 确定性计算，不从模型自评或验收记录借用。输出写入 `CaseAcceptanceRecord.checks`，
 * 由成文门禁与最终交付核验按同一判据重算。
 * @module @deepseek-ai/dsh-patent-tools/figure/case-checks
 */

import { canonicalJson, extractNameNumeralPairMatches, parseClaimDocument } from '@deepseek-ai/dsh-patent-core'
import type {
  CaseCheckName,
  CaseClaimBinding,
  CaseClaimRelationBinding,
  FigureAcceptanceFile,
  FigureAssessmentIssue,
  FigureCheckReport,
  FigureFinding,
  FigureVerificationIssue,
  VersionedDrawingArtifact,
} from '@deepseek-ai/dsh-patent-core'
import { checkClaimFigureCoverage } from './claim-figure-coverage.ts'
import type { ClaimFigureCoverageFinding, ClaimFigureCoverageReport, FigureMarkEntry } from './claim-figure-coverage.ts'
import { checkFigureSetConsistency } from './figure-set-consistency.ts'
import type { FigureSetReport } from './figure-set-consistency.ts'
import { extractClaimNumeralRefs } from './figure-text.ts'
import { resolveDrawingType } from './registry.ts'
import { defaultRelationDirection, relationDataStatus } from './relations.ts'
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

/**
 * 按分句抽取显式关系：两个「名称+标号」与一个关系动词同现时分句才生成关系。
 * @param text - 单条权项正文。
 * @returns 关系声明，按出现顺序去重。
 */
function extractClaimRelations(text: string): ClaimRelation[] {
  const pairs = extractNameNumeralPairMatches(text).map((pair) => {
    const numeralAt = text.indexOf(pair.numeral, pair.offset)
    return { pair, numeralAt: numeralAt >= 0 ? numeralAt : pair.offset }
  })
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
    .map((artifact): FigureMarkEntry => {
      if (artifact.version === 1) {
        return { figureNumber: artifact.figureNumber, components: [] }
      }
      const document = artifact.pdir.document
      const figure = artifact.pdir.figures.find(entry => entry.number === artifact.figureNumber)
      if (figure === undefined) {
        return { figureNumber: artifact.figureNumber, components: [] }
      }
      const componentById = new Map(document.components.map(component => [component.id, component]))
      const components = figure.components.flatMap((id) => {
        const component = componentById.get(id)
        if (component === undefined || component.numeral === undefined) return []
        return [{ refNumber: component.numeral, name: component.name }]
      })
      const relationById = new Map(document.relations.map(relation => [relation.id, relation]))
      const relations = figure.relations.flatMap((id) => {
        const relation = relationById.get(id)
        if (relation === undefined) return []
        const source = componentById.get(relation.source)?.numeral
        const target = componentById.get(relation.target)?.numeral
        if (source === undefined || target === undefined) return []
        return [{
          source,
          target,
          kind: relation.kind,
          direction: relation.direction,
        }]
      })
      const resolution = resolveDrawingType(figure.typeId)
      const escapeHatch = resolution.ok && resolution.type.escapeHatch === true
      const relationStatus = relationDataStatus(figure.typeId, relations.length, escapeHatch)
      return {
        figureNumber: artifact.figureNumber,
        components,
        ...(relationStatus === 'available' ? { relations } : {}),
      }
    })
    .sort((left, right) => left.figureNumber - right.figureNumber)
}

/**
 * 计算三项案级检查。
 * @param input - 权项正文或绑定，以及全部图的标号与关系。
 * @returns 三项检查报告与本次使用的绑定。
 */
export function computeCaseChecks(input: CaseCheckInput): CaseCheckComputation {
  const bindings = input.bindings ?? deriveClaimBindings(input.claims ?? [])
  const claimContext = input.claims !== undefined && input.claims.some(text => text.trim() !== '')
    ? input.claims.join('\n')
    : bindings.map(binding => binding.feature).join('\n')
  const setReport = checkFigureSetConsistency(
    input.figures.map(figure => ({ figureNumber: figure.figureNumber, components: figure.components })),
    claimContext === '' ? undefined : claimContext,
  )
  const coverage = checkClaimFigureCoverage(bindings, input.figures)
  const featureBindingCount = bindings.filter(binding => binding.relationOnly !== true).length
  return {
    checks: {
      setConsistency: setConsistencyReport(setReport),
      claimReferenceCheck: claimReferenceReport(coverage, featureBindingCount),
      claimRelationCheck: claimRelationReport(coverage, bindings.some(binding => binding.relation !== undefined)),
    },
    bindings,
  }
}

/**
 * 把跨图一致性报告转成案级检查报告。
 * @param report - `checkFigureSetConsistency` 的结果。
 * @returns 案级检查报告。
 */
function setConsistencyReport(report: FigureSetReport): FigureCheckReport {
  const findings: FigureFinding[] = [
    ...report.conflicts.map(conflict => ({
      check: 'name-conflict',
      severity: 'blocking' as const,
      message: conflict.message,
    })),
    ...report.missingFigureNumbers.map(number => ({
      check: 'figure-number-gap',
      severity: 'blocking' as const,
      message: `缺失图号 ${String(number)}`,
    })),
    ...report.duplicateFigureNumbers.map(number => ({
      check: 'figure-number-duplicate',
      severity: 'blocking' as const,
      message: `重复图号 ${String(number)}`,
    })),
    ...report.missingRefs.map(ref => ({
      check: 'claim-mark-missing',
      severity: 'blocking' as const,
      message: `标记 ${ref} 在权利要求中出现，但任何附图都未识别`,
    })),
  ]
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
 * @returns 案级检查报告。
 */
function claimReferenceReport(coverage: ClaimFigureCoverageReport, bindingCount: number): FigureCheckReport {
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
  return {
    status: coverage.referenceStatus,
    findings,
    assessmentIssues,
    summary: `权项标号引用：${coverage.referenceStatus}；绑定 ${String(bindingCount)} 条。${coverage.summary}`,
  }
}

/**
 * 把权项覆盖报告的关系结论转成案级检查报告。
 * @param coverage - 权项图面覆盖报告。
 * @param hasRelationBinding - 权项是否声明了关系。
 * @returns 案级检查报告。
 */
function claimRelationReport(coverage: ClaimFigureCoverageReport, hasRelationBinding: boolean): FigureCheckReport {
  const findings = coverage.findings
    .filter(finding =>
      finding.check === 'missing-relation'
      || finding.check === 'unexpected-relation'
      || finding.check === 'reversed-relation'
      || finding.check === 'relation-kind-mismatch'
      || finding.check === 'relation-figure-mismatch')
    .map(blockingCoverageFinding)
  const assessmentIssues: FigureAssessmentIssue[] = coverage.relationStatus === 'not_assessed' && hasRelationBinding
    ? [{
      code: 'not-assessed',
      check: 'claim-relation',
      message: '权项声明了关系，但图面关系数据不足或无法可靠判断',
    }]
    : []
  const relationPresence = hasRelationBinding ? '存在' : '不存在'
  const summary = coverage.relationStatus === 'not_applicable'
    ? '权项未声明关系，关系检查不适用。'
    : `权项关系检查：${coverage.relationStatus}；声明关系 ${relationPresence}。${coverage.summary}`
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
 * 从已读取的验收文件与全部图 artifact 重算并比对案级检查。
 * @param input - 案卷目录、验收文件、已读取的 artifact、可选权项正文与已读取的验收引用。
 * @returns 重算结果、一致性与发现。
 */
export function verifyCaseChecksForAcceptance(input: {
  readonly acceptance: FigureAcceptanceFile
  readonly artifacts: readonly VersionedDrawingArtifact[]
  readonly claims?: readonly string[]
}): CaseCheckComputation & { readonly consistent: boolean; readonly issues: readonly FigureVerificationIssue[] } {
  const bindings = input.claims !== undefined && input.claims.some(text => text.trim() !== '')
    ? undefined
    : input.acceptance.case.claimBindings
  const computed = computeCaseChecks({
    ...(input.claims === undefined ? {} : { claims: input.claims }),
    ...(bindings === undefined ? {} : { bindings }),
    figures: figureMarkEntriesFromArtifacts(input.artifacts),
  })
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
      issues.push({
        code: 'check-failed',
        check: name,
        message: report.findings[0]?.message ?? `${name} 未通过`,
      })
    } else if (report.status === 'not_assessed') {
      issues.push({
        code: 'not-assessed',
        check: name,
        message: report.assessmentIssues[0]?.message ?? `${name} 未评估`,
      })
    }
  }
  return { ...computed, consistent, issues }
}
