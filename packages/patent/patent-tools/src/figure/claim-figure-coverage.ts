/**
 * 权利要求技术特征 → 图面元素覆盖：把「特征 → 附图标记（以及可选的关系声明）」与
 * 图面识别到的标号和关系清单做确定性核对。
 *
 * 输入是模型给出的两列事实（特征文本、标号、关系），覆盖结论由本模块**计算**
 * 得出；不读模型的自评。这补的是标号级检查够不到的一层：现有
 * `checkFigureMarkConsistency` 回答「这个标号在不在图/说明书里」，
 * `checkFigureSetConsistency` 回答「同一标号跨图是否同名」，都不回答
 * 「权利要求里的某个技术特征能不能在图面指认到元素及关系」。
 *
 * 输出把标号是否存在、关系是否存在与人工语义确认拆成三个独立状态：
 * `referenceStatus`、`relationStatus` 与 `semanticReviewStatus`。
 *
 * 边界：本模块只保证指认的标号真实存在于指定图面、声明的关系真实存在于同一图面，
 * 不判断「该标号或关系是否真的体现了该特征」——那需要人工语义确认。
 * @module @deepseek-ai/dsh-patent-tools/figure/claim-figure-coverage
 */

import { extractNameNumeralPairs } from '@deepseek-ai/dsh-patent-core'
import type { FigureCheckStatus } from '@deepseek-ai/dsh-patent-core'
import { extractClaimMarks } from './figure-text.ts'
import { defaultRelationDirection, normalizeRelationCore } from './relations.ts'
import type { AnalysisRelationKind, RelationDirection } from './relations.ts'

/** 权项中声明的一条关系。 */
export type ClaimRelationBinding = {
  /** 源部件标号。 */
  source: string
  /** 目标部件标号。 */
  target: string
  /** 关系类型（权威词汇或旧别名）。 */
  kind: string
  /** 关系方向；缺省按关系类型取默认方向。 */
  direction?: string | undefined
}

/** 一条权项特征的图面指认。 */
export type ClaimFeatureBinding = {
  /** 权利要求标识（如 `claim_1`）。 */
  claimId: string
  /** 技术特征原文。 */
  feature: string
  /** 该特征在图面上对应的附图标记号；至少一个才构成指认。 */
  refNumbers: readonly string[]
  /** 指定图号时，标号与关系都只在该图核对；缺省时跨图核对。 */
  figureNumber?: number | undefined
  /** 该特征声明的图内关系；给出时另行检查关系是否存在。 */
  relation?: ClaimRelationBinding | undefined
  /** 该绑定只承载关系声明；为 true 时不计入技术特征与标号引用绑定数。 */
  relationOnly?: true | undefined
}

/** 图面识别出的一条关系。 */
export type FigureMarkRelationEntry = {
  /** 源部件标号。 */
  source: string
  /** 目标部件标号。 */
  target: string
  /** 关系类型。 */
  kind: string
  /** 关系方向；缺省视为无法判断。 */
  direction?: string | undefined
}

/** 一张图面的标号清单；与 `figure-set-consistency` 的 `FigureSetEntry` 同形并可选带关系。 */
export type FigureMarkEntry = {
  /** 图号（1 起）。 */
  figureNumber: number
  /** 该图识别出的标号与名称。 */
  components: readonly { refNumber: string; name: string }[]
  /** 该图识别出的关系；缺省表示没有关系数据。 */
  relations?: readonly FigureMarkRelationEntry[] | undefined
}

/** 一条覆盖发现。 */
export type ClaimFigureCoverageFinding = {
  /** 发现类型。 */
  check:
    | 'feature-empty'
    | 'feature-unbound'
    | 'ref-not-on-figure'
    | 'missing-relation'
    | 'unexpected-relation'
    | 'reversed-relation'
    | 'relation-kind-mismatch'
    | 'relation-figure-mismatch'
  /** 所属权利要求标识。 */
  claimId: string
  /** 该特征原文（特征为空时为空串）。 */
  feature: string
  /** 涉及的附图标记或 `source→target`。 */
  ref?: string
  /** 涉及的图号。 */
  figureNumber?: number
  /** 人类可读说明。 */
  message: string
}

/** 覆盖检查的可选语义复核输入。 */
export type ClaimFigureCoverageOptions = {
  /** 已由审批通道校验的语义复核结论；缺省 `not_assessed`，不得由确定性结果推定通过。 */
  semanticReviewStatus?: FigureCheckStatus | undefined
  /**
   * 已登记但缺少结构化图面数据的图；这些图不参与标号与关系判定，也不能被当作
   * 「没有标号或关系」而报出确定失败。
   */
  unavailableFigures?: readonly { readonly figureNumber: number; readonly reason: string }[] | undefined
}

/**
 * 权项引用附图标记的独立报告：只回答「权项是否引用标号、引用的标号是否在图面
 * 存在」。技术特征是否在说明书有依据由 `spec-claim-coverage.checkClaimCoverage`
 * 单独报告，说明书文字与图面的双向对应由 `figure-consistency` 单独报告，三者不互相替代。
 */
export type ClaimMarkReferenceReport = {
  /** 权项标号引用状态；无标号引用为 `not_applicable`，缺权项或写法不可靠为 `not_assessed`。 */
  status: FigureCheckStatus
  /** 权项中识别到的括号标号。 */
  referencedMarks: string[]
  /** 引用了但图面不存在的标号。 */
  missingMarks: string[]
  /** 权项中未加括号、无法可靠判定为附图标记的写法。 */
  unreliableMarks: string[]
  /** 人类可读摘要。 */
  summary: string
}

/** 权项标号引用核对所需的最小图面事实；`usable=false` 或缺组件表表示图面未完成识别。 */
export type ClaimMarkReferenceFigure = {
  /** 识图结果是否可用；缺省按可用处理。 */
  readonly usable?: boolean | undefined
  /** 识别出的组件标号；缺省表示没有组件表。 */
  readonly components?: readonly { readonly refNumber: string }[] | undefined
}

/**
 * 核对权利要求是否引用附图标记，以及引用的标记是否出现在图面。
 *
 * 权利要求中的标记按细则第二十二条第四款只认括号形式；未加括号的「名称+数字」
 * 可能是数量、编号或标号，识别不可靠时返回 `not_assessed`，不据此报通过或失败。
 * @param claims - 权利要求书全文；缺失或空白时返回 `not_assessed`。
 * @param figures - 图面识别结果；任一张不可用时，缺失标号只记 `not_assessed`。
 * @returns 独立报告；本结论不替代技术特征的说明书支持或图面语义复核。
 */
export function checkClaimMarkReferences(
  claims: string | undefined,
  figures: readonly ClaimMarkReferenceFigure[],
): ClaimMarkReferenceReport {
  if (claims === undefined || claims.trim() === '') {
    return {
      status: 'not_assessed',
      referencedMarks: [],
      missingMarks: [],
      unreliableMarks: [],
      summary: '未提供权利要求全文，权项是否引用附图标记未评估。',
    }
  }
  const unreliableMarks = [...new Set(
    extractNameNumeralPairs(claims)
      .filter(pair => pair.form === 'bare')
      .map(pair => `${pair.name}${pair.numeral}`),
  )]
  const referencedMarks = extractClaimMarks(claims)
  if (unreliableMarks.length > 0) {
    return {
      status: 'not_assessed',
      referencedMarks,
      missingMarks: [],
      unreliableMarks,
      summary: `权利要求存在未加括号的标号写法（${unreliableMarks.join('、')}），无法可靠识别附图标记引用，未评估。`,
    }
  }
  if (referencedMarks.length === 0) {
    return {
      status: 'not_applicable',
      referencedMarks: [],
      missingMarks: [],
      unreliableMarks: [],
      summary: '权利要求未引用附图标记，权项引用标号检查不适用。',
    }
  }
  const known = new Set<string>()
  let complete = figures.length > 0
  for (const figure of figures) {
    if (figure.usable === false || figure.components === undefined) {
      complete = false
      continue
    }
    for (const component of figure.components) {
      const ref = component.refNumber.trim().normalize('NFKC')
      if (ref !== '') known.add(ref)
    }
  }
  const missingMarks = referencedMarks.filter(mark => !known.has(mark.normalize('NFKC')))
  if (missingMarks.length === 0) {
    return {
      status: 'passed',
      referencedMarks,
      missingMarks: [],
      unreliableMarks: [],
      summary: `权项引用的附图标记 ${referencedMarks.join('、')} 均在图面存在。`,
    }
  }
  if (!complete) {
    return {
      status: 'not_assessed',
      referencedMarks,
      missingMarks,
      unreliableMarks: [],
      summary: `图面分析不完整，权项引用的附图标记 ${missingMarks.join('、')} 是否在图面存在未评估。`,
    }
  }
  return {
    status: 'failed',
    referencedMarks,
    missingMarks,
    unreliableMarks: [],
    summary: `权利要求引用的附图标记 ${missingMarks.join('、')} 在附图中不存在。`,
  }
}

/** 覆盖报告。 */
export type ClaimFigureCoverageReport = {
  /** 已在图面完整指认的特征数。 */
  boundFeatureCount: number
  /** 未在图面完整指认的特征数。 */
  unboundFeatureCount: number
  /** 逐条发现，按输入顺序。 */
  findings: ClaimFigureCoverageFinding[]
  /** 文本摘要。 */
  summary: string
  /** 标号是否存在于指定图面的结论。 */
  referenceStatus: FigureCheckStatus
  /** 声明关系是否存在于图面的结论；无关系声明时为 `not_applicable`。 */
  relationStatus: FigureCheckStatus
  /** 人工语义确认的结论；本模块不负责签发，缺省为 `not_assessed`。 */
  semanticReviewStatus: FigureCheckStatus
}

/** 一条归一后的图面关系。 */
type NormalizedActualRelation = {
  readonly figureNumber: number
  readonly source: string
  readonly target: string
  readonly kind: AnalysisRelationKind
  readonly direction: RelationDirection | undefined
  readonly assessable: boolean
}

/** 关系比对候选结果。 */
type RelationLookup =
  | { readonly result: 'matched' }
  | { readonly result: 'reversed'; readonly found: NormalizedActualRelation }
  | { readonly result: 'kind-mismatch'; readonly found: NormalizedActualRelation }
  | { readonly result: 'figure-mismatch'; readonly found: NormalizedActualRelation }
  | { readonly result: 'unassessed' }
  | { readonly result: 'missing' }

/**
 * 判断发现类型是否属于关系比对。
 * @param check - 发现类型。
 * @returns 属于关系比对时为 true。
 */
export function isRelationCoverageFinding(check: ClaimFigureCoverageFinding['check']): boolean {
  switch (check) {
    case 'missing-relation':
    case 'unexpected-relation':
    case 'reversed-relation':
    case 'relation-kind-mismatch':
    case 'relation-figure-mismatch':
      return true
    default:
      return false
  }
}

/** 归一图面关系：保留无法判断方向/类型的条目，供未评估判定。 */
function normalizeActualRelations(figures: readonly FigureMarkEntry[]): NormalizedActualRelation[] {
  const normalized: NormalizedActualRelation[] = []
  for (const figure of figures) {
    for (const relation of figure.relations ?? []) {
      const core = normalizeRelationCore(relation)
      if (core === undefined) continue
      normalized.push({
        figureNumber: figure.figureNumber,
        ...core,
        assessable: core.kind !== 'unknown' && core.direction !== undefined,
      })
    }
  }
  return normalized
}

/** 组装一条覆盖发现：只写出存在的 ref 与图号。 */
function coverageFinding(
  binding: Pick<ClaimFeatureBinding, 'claimId' | 'figureNumber'>,
  check: ClaimFigureCoverageFinding['check'],
  feature: string,
  ref: string | undefined,
  message: string,
): ClaimFigureCoverageFinding {
  return {
    check,
    claimId: binding.claimId,
    feature,
    ...(ref === undefined ? {} : { ref }),
    ...(binding.figureNumber === undefined ? {} : { figureNumber: binding.figureNumber }),
    message,
  }
}

/** 已经排除 matched/unassessed 的关系比对结果。 */
type RelationMismatchLookup = Exclude<RelationLookup, { readonly result: 'matched' | 'unassessed' }>

/**
 * 把确定的关系不符投影为一条覆盖发现。
 * @param binding - 权项关系绑定。
 * @param feature - 特征文本。
 * @param relation - 声明的关系。
 * @param lookup - 已确定的不符类型与图面关系。
 * @returns 覆盖发现。
 */
function relationCoverageFinding(
  binding: ClaimFeatureBinding,
  feature: string,
  relation: ClaimRelationBinding,
  lookup: RelationMismatchLookup,
): ClaimFigureCoverageFinding {
  const ref = `${relation.source.trim()}→${relation.target.trim()}`
  if (lookup.result === 'reversed') {
    return coverageFinding(
      binding,
      'reversed-relation',
      feature,
      ref,
      `${binding.claimId} 的特征「${feature}」声明关系 ${ref}（${relation.kind}），图面方向或端点顺序相反`,
    )
  }
  if (lookup.result === 'kind-mismatch') {
    return coverageFinding(
      binding,
      'relation-kind-mismatch',
      feature,
      ref,
      `${binding.claimId} 的特征「${feature}」声明关系 ${ref} 为 ${relation.kind}，图面为 ${lookup.found.kind}`,
    )
  }
  if (lookup.result === 'figure-mismatch') {
    return coverageFinding(
      binding,
      'relation-figure-mismatch',
      feature,
      ref,
      `${binding.claimId} 的特征「${feature}」声明关系 ${ref}，只在图 ${String(lookup.found.figureNumber)} 中找到，与指定图号不符`,
    )
  }
  return coverageFinding(
    binding,
    'missing-relation',
    feature,
    ref,
    `${binding.claimId} 的特征「${feature}」声明关系 ${ref}（${relation.kind}），但图面未识别到该关系`,
  )
}

/** 端点相同（无向关系不区分先后）。 */
function endpointsMatch(
  source: string,
  target: string,
  candidate: NormalizedActualRelation,
  undirected: boolean,
): boolean {
  if (source === candidate.source && target === candidate.target) return true
  return undirected && source === candidate.target && target === candidate.source
}

/** 比对一条声明关系在图面中的存在性。 */
function lookupRelation(
  relation: ClaimRelationBinding,
  bindingFigure: number | undefined,
  actuals: readonly NormalizedActualRelation[],
  figures: readonly FigureMarkEntry[],
): RelationLookup {
  const core = normalizeRelationCore(relation)
  if (core === undefined || core.kind === 'unknown') return { result: 'unassessed' }
  const { source, target, kind } = core
  const direction = core.direction ?? defaultRelationDirection(kind)
  const scoped = bindingFigure === undefined
    ? actuals
    : actuals.filter(actual => actual.figureNumber === bindingFigure)
  const relationDataUnknown = bindingFigure === undefined
    ? figures.some(figure => figure.relations === undefined)
    : !figures.some(figure => figure.figureNumber === bindingFigure && figure.relations !== undefined)

  const exact = scoped.some(actual =>
    actual.assessable
    && actual.kind === kind
    && actual.direction === direction
    && endpointsMatch(source, target, actual, direction === 'undirected'))
  if (exact) return { result: 'matched' }

  const reversed = scoped.find(actual =>
    actual.assessable
    && actual.kind === kind
    && (
      (direction === 'directed'
        && actual.direction === 'directed'
        && actual.source === target
        && actual.target === source)
      || (actual.direction !== direction
        && ((source === actual.source && target === actual.target)
          || (source === actual.target && target === actual.source)))
    ))
  if (reversed !== undefined) return { result: 'reversed', found: reversed }

  const kindMismatch = scoped.find(actual =>
    actual.assessable
    && actual.kind !== kind
    && ((source === actual.source && target === actual.target)
      || (source === actual.target && target === actual.source)))
  if (kindMismatch !== undefined) return { result: 'kind-mismatch', found: kindMismatch }

  const figureMismatch = bindingFigure === undefined || relationDataUnknown
    ? undefined
    : actuals.find(actual =>
      actual.assessable
      && actual.figureNumber !== bindingFigure
      && actual.kind === kind
      && actual.direction === direction
      && endpointsMatch(source, target, actual, direction === 'undirected'))
  if (figureMismatch !== undefined) return { result: 'figure-mismatch', found: figureMismatch }

  const unassessed = scoped.some(actual =>
    !actual.assessable
    && endpointsMatch(source, target, actual, direction === 'undirected'))
  if (unassessed || relationDataUnknown) return { result: 'unassessed' }
  return { result: 'missing' }
}

/**
 * 核对权项特征在图面的覆盖。
 *
 * 标号按原样比较（含 `U1` 这类结构图无标号部件的占位标号）：与
 * `spec-figure-marks` 只认纯数字不同，这里不限定标号形态，因为结构线稿的无标号
 * 部件由 `analyze_patent_figure` 以 `U1/U2…` 表示。
 * @param bindings - 特征到标号及可选关系的指认清单。
 * @param figures - 各图的标号与可选关系清单。
 * @param options - 已校验的语义复核结论；缺省 `not_assessed`。
 * @returns 覆盖报告与三个独立状态；每个特征至少有一个标号且全部标号都在图面时计入已指认。
 */
export function checkClaimFigureCoverage(
  bindings: readonly ClaimFeatureBinding[],
  figures: readonly FigureMarkEntry[],
  options: ClaimFigureCoverageOptions = {},
): ClaimFigureCoverageReport {
  const knownRefs = new Set<string>()
  const refsByFigure = new Map<number, Set<string>>()
  for (const figure of figures) {
    const refs = new Set<string>()
    for (const component of figure.components) {
      const ref = component.refNumber.trim()
      if (ref !== '') {
        knownRefs.add(ref)
        refs.add(ref)
      }
    }
    refsByFigure.set(figure.figureNumber, refs)
  }

  const unavailableNumbers = new Set((options.unavailableFigures ?? []).map(figure => figure.figureNumber))
  const featureBindings = bindings.filter(binding => binding.relationOnly !== true)
  const findings: ClaimFigureCoverageFinding[] = []
  let boundFeatureCount = 0
  let referenceUnassessed = false

  for (const binding of featureBindings) {
    const feature = binding.feature.trim()
    if (feature === '') {
      findings.push(coverageFinding(binding, 'feature-empty', '', undefined, `${binding.claimId} 有一条技术特征为空，无法核对图面覆盖`))
      continue
    }

    const refs = binding.refNumbers.map(ref => ref.trim()).filter(ref => ref !== '')
    if (refs.length === 0) {
      findings.push(coverageFinding(binding, 'feature-unbound', feature, undefined, `${binding.claimId} 的技术特征「${feature}」未指定任何附图标记`))
      continue
    }

    if (binding.figureNumber !== undefined && unavailableNumbers.has(binding.figureNumber)) {
      referenceUnassessed = true
      continue
    }
    const scopedRefs = binding.figureNumber === undefined
      ? knownRefs
      : refsByFigure.get(binding.figureNumber) ?? new Set<string>()
    const missing = refs.filter(ref => !scopedRefs.has(ref))
    let bindingUnassessed = false
    for (const ref of missing) {
      if (binding.figureNumber === undefined && unavailableNumbers.size > 0) {
        bindingUnassessed = true
        continue
      }
      const message = binding.figureNumber === undefined
        ? `${binding.claimId} 的技术特征「${feature}」指向标号 ${ref}，但该标号不在任何附图中`
        : `${binding.claimId} 的技术特征「${feature}」指向标号 ${ref}，但该标号不在图 ${String(binding.figureNumber)} 中`
      findings.push(coverageFinding(binding, 'ref-not-on-figure', feature, ref, message))
    }
    if (bindingUnassessed) {
      referenceUnassessed = true
      continue
    }
    if (missing.length === 0) boundFeatureCount += 1
  }

  const actualRelations = normalizeActualRelations(figures)
  const relationBindings = bindings.filter((binding): binding is ClaimFeatureBinding & { relation: ClaimRelationBinding } =>
    binding.relation !== undefined)
  let relationUnassessed = false
  for (const binding of relationBindings) {
    const relation = binding.relation
    const feature = binding.feature.trim()
    if (binding.figureNumber !== undefined && unavailableNumbers.has(binding.figureNumber)) {
      relationUnassessed = true
      continue
    }
    const lookup = lookupRelation(relation, binding.figureNumber, actualRelations, figures)
    if (lookup.result === 'matched') continue
    if (binding.figureNumber === undefined && unavailableNumbers.size > 0) {
      relationUnassessed = true
      continue
    }
    if (lookup.result === 'unassessed') {
      relationUnassessed = true
      continue
    }
    findings.push(relationCoverageFinding(binding, feature, relation, lookup))
  }

  const referenceFindings = findings.filter(finding =>
    finding.check === 'feature-empty' || finding.check === 'feature-unbound' || finding.check === 'ref-not-on-figure')
  const relationFindings = findings.filter(finding => isRelationCoverageFinding(finding.check))

  let referenceStatus: FigureCheckStatus
  if (featureBindings.length === 0) {
    referenceStatus = 'not_assessed'
  } else if (referenceFindings.length > 0) {
    referenceStatus = 'failed'
  } else if (referenceUnassessed || unavailableNumbers.size > 0) {
    referenceStatus = 'not_assessed'
  } else {
    referenceStatus = 'passed'
  }
  let relationStatus: FigureCheckStatus
  if (relationBindings.length === 0) {
    relationStatus = 'not_applicable'
  } else if (relationFindings.length > 0) {
    relationStatus = 'failed'
  } else if (relationUnassessed || unavailableNumbers.size > 0) {
    relationStatus = 'not_assessed'
  } else {
    relationStatus = 'passed'
  }
  const semanticReviewStatus: FigureCheckStatus = options.semanticReviewStatus ?? 'not_assessed'

  return {
    boundFeatureCount,
    unboundFeatureCount: featureBindings.length - boundFeatureCount,
    findings,
    summary: buildSummary(featureBindings.length, findings, relationBindings.length, relationStatus),
    referenceStatus,
    relationStatus,
    semanticReviewStatus,
  }
}

/** 摘要：只报出发生过的事，通过时明说通过。 */
function buildSummary(
  total: number,
  findings: readonly ClaimFigureCoverageFinding[],
  relationBindingCount: number,
  relationStatus: FigureCheckStatus,
): string {
  if (total === 0) return '未提供任何权利要求技术特征，无法核对图面覆盖。'
  const parts = [`共 ${String(total)} 条权利要求技术特征。`]
  const empty = findings.filter(finding => finding.check === 'feature-empty').length
  const unbound = findings.filter(finding => finding.check === 'feature-unbound').length
  const missing = findings.filter(finding => finding.check === 'ref-not-on-figure').length
  if (empty > 0) parts.push(`特征文本为空 ${String(empty)} 条。`)
  if (unbound > 0) parts.push(`未指定附图标记 ${String(unbound)} 条。`)
  if (missing > 0) parts.push(`指向的标号不在图面 ${String(missing)} 处。`)
  if (relationBindingCount > 0) {
    const relationMissing = findings.filter(finding => finding.check === 'missing-relation').length
    const relationReversed = findings.filter(finding => finding.check === 'reversed-relation').length
    const relationKind = findings.filter(finding => finding.check === 'relation-kind-mismatch').length
    const relationFigure = findings.filter(finding => finding.check === 'relation-figure-mismatch').length
    parts.push(`声明关系 ${String(relationBindingCount)} 条。`)
    if (relationMissing > 0) parts.push(`关系不存在 ${String(relationMissing)} 条。`)
    if (relationReversed > 0) parts.push(`关系反接或方向不符 ${String(relationReversed)} 条。`)
    if (relationKind > 0) parts.push(`关系类型不符 ${String(relationKind)} 条。`)
    if (relationFigure > 0) parts.push(`关系图号不符 ${String(relationFigure)} 条。`)
    if (relationStatus === 'not_assessed') parts.push('关系未评估：图面关系数据不足或无法可靠判断。')
    if (relationStatus === 'passed') parts.push('关系检查通过。')
  }
  if (findings.length === 0) parts.push('权项要素图面覆盖检查通过。')
  return parts.join('')
}
