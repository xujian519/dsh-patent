/**
 * 期望 vs 识图：把出图时的标号与关系清单和 `analyze_patent_figure` 的识别结果做确定性
 * 比对，报告缺标、多标、名称不符、图型不符与关系差异。
 *
 * 纯函数、无模型依赖。闭环由调用方按 `generate → analyze → compare` 串起：生成阶段
 * 的期望是声明值，识图阶段的结果是模型读数，本模块只回答两者是否一致。
 *
 * 关系比对以 `source + target + kind + direction` 为键，并带上图号以报告跨图错配。
 * 识图结果缺少方向或类型为 `unknown` 时不按“无关系”处理，该关系记未评估。
 * @module @deepseek-ai/dsh-patent-tools/figure/figure-comparison
 */

import { aggregateFigureStatus } from '@deepseek-ai/dsh-patent-core'
import type { FigureCheckOutcome, FigureCheckStatus, FigureFinding } from '@deepseek-ai/dsh-patent-core'
import { defaultRelationDirection, normalizeRelationCore } from './relations.ts'
import type { AnalysisRelationKind, RelationDirection } from './relations.ts'

/** 参与比对的一个标号。 */
export type FigureMark = {
  /** 附图标记号（与图面一致）；空串不参与比对。 */
  refNumber: string
  /** 该标号的部件名称。 */
  name: string
}

/** 参与比对的一条关系；端点用附图标记号。 */
export type FigureComparisonRelation = {
  /** 源部件标号。 */
  source: string
  /** 目标部件标号。 */
  target: string
  /** 关系类型（权威 12 种关系词汇或旧别名）。 */
  kind: string
  /** 关系方向；期望侧缺省按关系类型取默认方向，识图侧缺省视为无法判断。 */
  direction?: string | undefined
  /** 图号；缺省取所在侧声明的图号。 */
  figureNumber?: number | undefined
}

/** 比对的一侧（期望或识图结果）。 */
export type FigureComparisonSide = {
  /** 图型名称（如 `flowchart`）；两侧都给出时比对。 */
  figureType?: string | undefined
  /** 图号；关系未单独声明图号时用它。 */
  figureNumber?: number | undefined
  /** 该侧的标号清单。 */
  components: readonly FigureMark[]
  /** 该侧的关系清单；缺省表示本次不请求关系比对。 */
  relations?: readonly FigureComparisonRelation[] | undefined
}

/** 比对参数。 */
export type FigureComparisonInput = {
  /** 出图时声明的期望。 */
  expected: FigureComparisonSide
  /** 识图结果。 */
  actual: FigureComparisonSide
}

/** 一条比对发现的检查类型。 */
export type FigureComparisonCheck =
  | 'figure-type-mismatch'
  | 'missing-mark'
  | 'unexpected-mark'
  | 'name-mismatch'
  | 'missing-relation'
  | 'unexpected-relation'
  | 'reversed-relation'
  | 'relation-kind-mismatch'
  | 'relation-figure-mismatch'

/** 一条比对发现。 */
export type FigureComparisonFinding = {
  /** 发现类型。 */
  check: FigureComparisonCheck
  /** 涉及的标号或 `source→target`；图型不符时为空串。 */
  ref: string
  /** 人类可读说明。 */
  message: string
}

/** 比对报告。 */
export type FigureComparisonReport = {
  /** 期望侧的标号数（去重后）。 */
  expectedCount: number
  /** 识图侧的标号数（去重后）。 */
  actualCount: number
  /** 期望侧的关系数（去重后）。 */
  expectedRelationCount: number
  /** 识图侧的关系数（去重后）。 */
  actualRelationCount: number
  /** 关系比对的独立结论；任一侧未给出关系清单时省略（表示未请求）。 */
  relationStatus?: FigureCheckStatus | undefined
  /** 逐条发现，按图型、缺标、多标、名称、关系的顺序排列。 */
  findings: FigureComparisonFinding[]
  /** 四态结论。 */
  status: FigureCheckStatus
  /** 文本摘要。 */
  summary: string
}

/** 归一后的关系条目。 */
type NormalizedRelation = {
  readonly source: string
  readonly target: string
  readonly kind: AnalysisRelationKind
  readonly direction: RelationDirection | undefined
  readonly figureNumber: number | undefined
  readonly assessable: boolean
}

/**
 * 按标号归并一侧的标记；同一标号重复出现时保留第一个非空名称。
 * @param side - 期望或识图结果。
 * @returns 标号到名称的映射，按标号排序。
 */
function indexMarks(side: FigureComparisonSide): Map<string, string> {
  const marks = new Map<string, string>()
  for (const component of side.components) {
    const ref = component.refNumber.trim()
    if (ref === '') continue
    const name = component.name.trim()
    const existing = marks.get(ref)
    if (existing === undefined || (existing === '' && name !== '')) marks.set(ref, name)
  }
  return new Map([...marks].sort(([left], [right]) => left.localeCompare(right, 'en', { numeric: true })))
}

/** 两侧图型是否不符：两侧都非空且忽略大小写后不同。输入已 trim。 */
function figureTypeMismatch(expected: string, actual: string): boolean {
  if (expected === '' || actual === '') return false
  return expected.toLowerCase() !== actual.toLowerCase()
}

/**
 * 归一关系清单：过滤空端点、去重，并按期望侧/识图侧规则补方向。
 * @param relations - 原始关系清单。
 * @param sideFigureNumber - 所在侧声明的图号。
 * @param inferDirection - 期望侧缺省按类型取默认方向；识图侧不推断。
 * @returns 归一后的关系条目。
 */
function normalizeRelations(
  relations: readonly FigureComparisonRelation[],
  sideFigureNumber: number | undefined,
  inferDirection: boolean,
): NormalizedRelation[] {
  const seen = new Set<string>()
  const normalized: NormalizedRelation[] = []
  for (const relation of relations) {
    const core = normalizeRelationCore(relation)
    if (core === undefined) continue
    const { source, target, kind } = core
    let direction = core.direction
    if (kind !== 'unknown' && direction === undefined && inferDirection) {
      direction = defaultRelationDirection(kind)
    }
    const figureNumber = relation.figureNumber ?? sideFigureNumber
    const key = relationKey({ source, target, kind, direction, figureNumber, assessable: true })
    if (seen.has(key)) continue
    seen.add(key)
    normalized.push({
      source,
      target,
      kind,
      direction,
      figureNumber,
      assessable: kind !== 'unknown' && direction !== undefined,
    })
  }
  return normalized
}

/** 关系比较键：无向关系规范化端点顺序。 */
function relationKey(relation: Omit<NormalizedRelation, 'source' | 'target'> & {
  readonly source: string
  readonly target: string
}): string {
  let source = relation.source
  let target = relation.target
  if (relation.direction === 'undirected' && source.localeCompare(target) > 0) {
    source = relation.target
    target = relation.source
  }
  return [
    relation.figureNumber ?? '',
    source,
    target,
    relation.kind,
    relation.direction ?? 'unknown',
  ].join('\u0000')
}

/** 两侧是否指向同一图号；任一侧未声明图号时视为可比。 */
function sameFigure(expected: NormalizedRelation, actual: NormalizedRelation): boolean {
  return expected.figureNumber === undefined
    || actual.figureNumber === undefined
    || expected.figureNumber === actual.figureNumber
}

/** 两侧端点是否相同（无向关系不区分先后）。 */
function sameEndpoints(expected: NormalizedRelation, actual: NormalizedRelation, undirected: boolean): boolean {
  if (expected.source === actual.source && expected.target === actual.target) return true
  return undirected && expected.source === actual.target && expected.target === actual.source
}


/** 关系差异计数字段。 */
type RelationStats = {
  expectedRelationCount: number
  actualRelationCount: number
  missingRelation: number
  unexpectedRelation: number
  reversedRelation: number
  kindMismatch: number
  figureMismatch: number
}

/** 比对关系清单并返回发现与是否需要未评估标记。 */
function compareRelations(
  expected: readonly NormalizedRelation[],
  actual: readonly NormalizedRelation[],
  findings: FigureComparisonFinding[],
): { readonly stats: RelationStats; readonly unassessed: boolean } {
  const used = new Set<number>()
  let unassessed = false
  const relationRef = (relation: NormalizedRelation): string => `${relation.source}→${relation.target}`
  const describe = (relation: NormalizedRelation): string => {
    /* v8 ignore next -- describe is only called for assessable relations, which always have a resolved direction. */
    const direction = relation.direction === undefined ? '' : `/${relation.direction}`
    return `${relationRef(relation)}（${relation.kind}${direction}${relation.figureNumber === undefined ? '' : `，图 ${String(relation.figureNumber)}`}）`
  }

  for (const wanted of expected) {
    if (!wanted.assessable) {
      unassessed = true
      const candidate = actual.findIndex((entry, index) =>
        !used.has(index)
        && sameEndpoints(wanted, entry, true))
      if (candidate >= 0) used.add(candidate)
      continue
    }
    const matchesKindAndDirection = (candidate: NormalizedRelation): boolean =>
      candidate.assessable
      && candidate.kind === wanted.kind
      && candidate.direction === wanted.direction
    const exact = actual.findIndex((candidate, index) =>
      !used.has(index)
      && matchesKindAndDirection(candidate)
      && sameFigure(wanted, candidate)
      && sameEndpoints(wanted, candidate, wanted.direction === 'undirected'))
    if (exact >= 0) {
      used.add(exact)
      continue
    }

    const figureMismatch = actual.findIndex((candidate, index) =>
      !used.has(index)
      && matchesKindAndDirection(candidate)
      && sameEndpoints(wanted, candidate, wanted.direction === 'undirected')
      && wanted.figureNumber !== undefined
      && candidate.figureNumber !== undefined
      && wanted.figureNumber !== candidate.figureNumber)
    if (figureMismatch >= 0) {
      used.add(figureMismatch)
      const found = actual[figureMismatch] as NormalizedRelation
      findings.push({
        check: 'relation-figure-mismatch',
        ref: relationRef(wanted),
        message: `关系 ${describe(wanted)} 只在图 ${String(found.figureNumber)} 中找到，与期望图号不符`,
      })
      continue
    }

    const reversed = actual.findIndex((candidate, index) =>
      !used.has(index)
      && candidate.assessable
      && candidate.kind === wanted.kind
      && wanted.direction === 'directed'
      && candidate.direction === 'directed'
      && sameFigure(wanted, candidate)
      && wanted.source === candidate.target
      && wanted.target === candidate.source)
    if (reversed >= 0) {
      used.add(reversed)
      findings.push({
        check: 'reversed-relation',
        ref: relationRef(wanted),
        message: `关系反接：期望 ${wanted.source}→${wanted.target}（${wanted.kind}），识图为 ${actual[reversed]?.source}→${actual[reversed]?.target}`,
      })
      continue
    }

    const directionMismatch = actual.findIndex((candidate, index) =>
      !used.has(index)
      && candidate.assessable
      && candidate.kind === wanted.kind
      && candidate.direction !== undefined
      && candidate.direction !== wanted.direction
      && sameFigure(wanted, candidate)
      && ((wanted.source === candidate.source && wanted.target === candidate.target)
        || (wanted.source === candidate.target && wanted.target === candidate.source)))
    if (directionMismatch >= 0) {
      used.add(directionMismatch)
      const found = actual[directionMismatch] as NormalizedRelation
      /* v8 ignore next -- assessable expected relations always have a resolved direction. */
      const wantedDirection = wanted.direction ?? '未知'
      /* v8 ignore next -- direction mismatches only match candidates with a concrete direction. */
      const foundDirection = found.direction ?? '未知'
      findings.push({
        check: 'reversed-relation',
        ref: relationRef(wanted),
        message: `关系方向不符：期望 ${wanted.source}→${wanted.target} 为 ${wantedDirection}，识图为 ${foundDirection}`,
      })
      continue
    }

    const kindMismatch = actual.findIndex((candidate, index) =>
      !used.has(index)
      && candidate.assessable
      && candidate.kind !== wanted.kind
      && sameFigure(wanted, candidate)
      && sameEndpoints(wanted, candidate, wanted.direction === 'undirected'))
    if (kindMismatch >= 0) {
      used.add(kindMismatch)
      const found = actual[kindMismatch] as NormalizedRelation
      findings.push({
        check: 'relation-kind-mismatch',
        ref: relationRef(wanted),
        message: `关系类型不符：${describe(wanted)} 在识图中为 ${found.kind}`,
      })
      continue
    }

    const coveredByUnknown = actual.some((candidate, index) =>
      !candidate.assessable
      && !used.has(index)
      && (sameEndpoints(wanted, candidate, wanted.direction === 'undirected')
        || (wanted.source === candidate.target && wanted.target === candidate.source)))
    if (coveredByUnknown) {
      unassessed = true
      continue
    }

    findings.push({
      check: 'missing-relation',
      ref: relationRef(wanted),
      message: `关系缺失：期望 ${describe(wanted)}，识图未识别到`,
    })
  }

  for (const [index, candidate] of actual.entries()) {
    if (used.has(index)) continue
    if (!candidate.assessable) {
      unassessed = true
      continue
    }
    findings.push({
      check: 'unexpected-relation',
      ref: relationRef(candidate),
      message: `多出关系：识图识别到 ${describe(candidate)}，期望清单里没有`,
    })
  }

  return {
    stats: {
      expectedRelationCount: expected.length,
      actualRelationCount: actual.length,
      missingRelation: findings.filter(finding => finding.check === 'missing-relation').length,
      unexpectedRelation: findings.filter(finding => finding.check === 'unexpected-relation').length,
      reversedRelation: findings.filter(finding => finding.check === 'reversed-relation').length,
      kindMismatch: findings.filter(finding => finding.check === 'relation-kind-mismatch').length,
      figureMismatch: findings.filter(finding => finding.check === 'relation-figure-mismatch').length,
    },
    unassessed,
  }
}

/**
 * 比对期望与识图结果。
 * @param input - 期望与识图两侧。
 * @returns 逐条发现与摘要；名称只在两侧都非空且不同时算不符。
 */
export function compareFigureAnalysis(input: FigureComparisonInput): FigureComparisonReport {
  const expected = indexMarks(input.expected)
  const actual = indexMarks(input.actual)
  const findings: FigureComparisonFinding[] = []

  const expectedType = input.expected.figureType?.trim() ?? ''
  const actualType = input.actual.figureType?.trim() ?? ''
  if (figureTypeMismatch(expectedType, actualType)) {
    findings.push({
      check: 'figure-type-mismatch',
      ref: '',
      message: `图型不符：期望 ${expectedType}，识图为 ${actualType}`,
    })
  }

  for (const [ref, name] of expected) {
    const recognized = actual.get(ref)
    if (recognized === undefined) {
      findings.push({
        check: 'missing-mark',
        ref,
        message: `标号 ${ref}${name === '' ? '' : `（${name}）`} 在期望中出现，但识图未识别到`,
      })
      continue
    }
    if (name !== '' && recognized !== '' && name !== recognized) {
      findings.push({
        check: 'name-mismatch',
        ref,
        message: `标号 ${ref} 名称不符：期望「${name}」，识图为「${recognized}」`,
      })
    }
  }

  for (const ref of actual.keys()) {
    if (expected.has(ref)) continue
    findings.push({
      check: 'unexpected-mark',
      ref,
      message: `标号 ${ref} 只出现在识图结果中，期望清单里没有`,
    })
  }

  const relationsRequested = input.expected.relations !== undefined || input.actual.relations !== undefined
  const bothRelationsProvided = input.expected.relations !== undefined && input.actual.relations !== undefined
  const expectedRelations = normalizeRelations(input.expected.relations ?? [], input.expected.figureNumber, true)
  const actualRelations = normalizeRelations(input.actual.relations ?? [], input.actual.figureNumber, false)
  let relationStatus: FigureCheckStatus | undefined
  let relationStats: RelationStats | undefined
  let relationUnassessed = false
  if (relationsRequested) {
    if (!bothRelationsProvided) {
      relationStatus = 'not_assessed'
      relationUnassessed = true
    } else {
      const compared = compareRelations(expectedRelations, actualRelations, findings)
      relationStats = compared.stats
      relationUnassessed = compared.unassessed
      const relationFindings = findings.filter(finding => finding.check.endsWith('-relation')
        || finding.check.startsWith('relation-'))
      if (relationFindings.length > 0) relationStatus = 'failed'
      else if (expectedRelations.length === 0 && actualRelations.length === 0) relationStatus = 'not_assessed'
      else if (compared.unassessed) relationStatus = 'not_assessed'
      else relationStatus = 'passed'
    }
  }

  // 两侧都没有标号时没有可比对象：不是通过，而是未评估。只要一侧有标号，
  // 另一侧的缺失/多余就是可判定的明确缺陷。
  const bothEmpty = expected.size === 0 && actual.size === 0
  const outcomes: FigureCheckOutcome[] = [
    { check: 'mark-comparison', status: bothEmpty ? 'not_assessed' : 'passed' },
  ]
  if (relationStatus !== undefined) {
    outcomes.push({ check: 'relation-comparison', status: relationStatus })
  }
  const blockingFindings: FigureFinding[] = findings.map(finding => ({
    check: finding.check,
    severity: 'blocking',
    message: finding.message,
  }))
  const status = aggregateFigureStatus(outcomes, blockingFindings)

  const missing = findings.filter(finding => finding.check === 'missing-mark').length
  const unexpected = findings.filter(finding => finding.check === 'unexpected-mark').length
  const renamed = findings.filter(finding => finding.check === 'name-mismatch').length
  const relationFindingCount = relationStats === undefined
    ? 0
    : relationStats.missingRelation
      + relationStats.unexpectedRelation
      + relationStats.reversedRelation
      + relationStats.kindMismatch
      + relationStats.figureMismatch
  const summary = buildSummary({
    expectedCount: expected.size,
    actualCount: actual.size,
    missing,
    unexpected,
    renamed,
    typeMismatch: findings.length > missing + unexpected + renamed + relationFindingCount,
    status,
    ...(relationStatus === undefined
      ? {}
      : {
        relationStatus,
        relationUnassessed,
        relationStats: relationStats ?? {
          expectedRelationCount: expectedRelations.length,
          actualRelationCount: actualRelations.length,
          missingRelation: 0,
          unexpectedRelation: 0,
          reversedRelation: 0,
          kindMismatch: 0,
          figureMismatch: 0,
        },
      }),
  })

  return {
    expectedCount: expected.size,
    actualCount: actual.size,
    expectedRelationCount: expectedRelations.length,
    actualRelationCount: actualRelations.length,
    ...(relationStatus === undefined ? {} : { relationStatus }),
    findings,
    status,
    summary,
  }
}

/** 摘要：只报出发生过的事，通过时明说通过。 */
function buildSummary(stats: {
  expectedCount: number
  actualCount: number
  missing: number
  unexpected: number
  renamed: number
  typeMismatch: boolean
  status: FigureCheckStatus
  relationStatus?: FigureCheckStatus
  relationUnassessed?: boolean
  relationStats?: RelationStats
}): string {
  const parts = [`期望 ${String(stats.expectedCount)} 个标号，识图 ${String(stats.actualCount)} 个。`]
  if (stats.typeMismatch) parts.push('图型不符。')
  if (stats.missing > 0) parts.push(`缺标 ${String(stats.missing)} 个。`)
  if (stats.unexpected > 0) parts.push(`多标 ${String(stats.unexpected)} 个。`)
  if (stats.renamed > 0) parts.push(`名称不符 ${String(stats.renamed)} 个。`)
  if (stats.relationStats !== undefined) {
    parts.push(`期望 ${String(stats.relationStats.expectedRelationCount)} 条关系，识图 ${String(stats.relationStats.actualRelationCount)} 条。`)
    if (stats.relationStats.missingRelation > 0) parts.push(`漏关系 ${String(stats.relationStats.missingRelation)} 条。`)
    if (stats.relationStats.unexpectedRelation > 0) parts.push(`多关系 ${String(stats.relationStats.unexpectedRelation)} 条。`)
    if (stats.relationStats.reversedRelation > 0) parts.push(`关系反接或方向不符 ${String(stats.relationStats.reversedRelation)} 条。`)
    if (stats.relationStats.kindMismatch > 0) parts.push(`关系类型不符 ${String(stats.relationStats.kindMismatch)} 条。`)
    if (stats.relationStats.figureMismatch > 0) parts.push(`关系图号不符 ${String(stats.relationStats.figureMismatch)} 条。`)
  }
  if (stats.status === 'not_assessed') {
    if (stats.relationStatus === 'not_assessed' && !stats.relationUnassessed && stats.expectedCount === 0 && stats.actualCount === 0) {
      parts.push('未评估：两侧都没有可比对的标号与关系。')
    } else if (stats.relationStatus === 'not_assessed' && stats.expectedCount + stats.actualCount > 0) {
      parts.push('未评估：关系方向或类型无法可靠判断。')
    } else if (stats.relationStatus === 'not_assessed' && stats.relationStats !== undefined
      && stats.relationStats.expectedRelationCount + stats.relationStats.actualRelationCount > 0) {
      parts.push('未评估：关系清单缺失或无法可靠判断。')
    } else {
      parts.push('未评估：两侧都没有可比对的标号。')
    }
  } else if (stats.status === 'passed') {
    parts.push('图文比对通过。')
  }
  return parts.join('')
}
