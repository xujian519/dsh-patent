/**
 * 技术特征覆盖矩阵：从 FigurePlan、PDIR-S 与说明书重建
 * 「权项特征 → 说明书段落 → 图号/视图 → 部件/关系 → 证据」。
 *
 * 每个特征只给出五类结论之一：`no_figure_needed`（无需图示）、`shown`（已图示）、
 * `text_only`（仅文字支持）、`pending_verification`（待核实）与 `contradiction`
 * （矛盾）。无需图示的特征不会被强行配图；客户来图必须保留原始区域与人工确认，
 * 缺失或未确认时记待核实；`FigurePlan` 或说明书缺失时矩阵明确降级，不伪造完整覆盖。
 * @module @deepseek-ai/dsh-patent-tools/figure/feature-coverage-matrix
 */

import {
  assertCadGeometryFact,
  cadGeometryFactDigest,
  extractNameNumeralPairs,
  locateQuote,
  SPEC_PART_HEADINGS,
} from '@deepseek-ai/dsh-patent-core'
import type {
  CadGeometryFact,
  CaseId,
  Component,
  EvidenceRef,
  PdirSemantic,
  Relation,
  SourceContentRef,
} from '@deepseek-ai/dsh-patent-core'
import type {
  FeatureCoverageEvidence,
  FeatureCoverageFeature,
  FeatureCoverageFigureLink,
  FeatureCoverageGeometryFactSummary,
  FeatureCoverageOriginalRegion,
} from '@deepseek-ai/dsh-patent-core/workbench-types'
import { escapeRegExp } from '@deepseek-ai/dsh-value'
import type { FigurePlan } from './plan.ts'
import { specificationParagraphs } from './semantics/paragraphs.ts'

/** 覆盖矩阵的状态（五类之一）。 */
export type FeatureCoverageStatus =
  | 'no_figure_needed'
  | 'shown'
  | 'text_only'
  | 'pending_verification'
  | 'contradiction'

export type {
  FeatureCoverageEvidence,
  FeatureCoverageFeature,
  FeatureCoverageFigureLink,
  FeatureCoverageGeometryFactSummary,
  FeatureCoverageOriginalRegion,
}

/** 调用方已解析的几何事实及其不可变引用。 */
export type FeatureCoverageGeometryFact = {
  readonly ref: SourceContentRef
  readonly fact: CadGeometryFact
}

/** 覆盖矩阵输入。 */
export type FeatureCoverageMatrixInput = {
  readonly caseId: CaseId
  /** 案件级 PDIR-S。 */
  readonly pdir: PdirSemantic
  /** 图规划；缺省时矩阵降级并仍按 PDIR 映射。 */
  readonly plan?: FigurePlan | undefined
  /** 权项特征清单。 */
  readonly features: readonly FeatureCoverageFeature[]
  /** 说明书全文与可重读来源引用。 */
  readonly specification?: { readonly text: string; readonly sourceRef: string }
  /** 客户来图图号；这些图的特征必须有原始区域和确认记录。 */
  readonly customerFigureNumbers?: readonly number[]
  /** 客户来图的原始区域与确认过程。 */
  readonly originalRegions?: readonly FeatureCoverageOriginalRegion[]
  /** 已解析的事实；与 feature.geometryFactRefs 按引用和摘要匹配。 */
  readonly geometryFacts?: readonly FeatureCoverageGeometryFact[]
}

/** 一条发现（阻断或提示）。 */
export type FeatureCoverageIssue = {
  readonly code:
    | 'component-not-found'
    | 'numeral-name-mismatch'
    | 'relation-endpoint-not-found'
    | 'relation-missing'
    | 'relation-reversed'
    | 'relation-kind-mismatch'
    | 'relation-direction-mismatch'
    | 'plan-figure-missing'
    | 'plan-component-missing'
    | 'figure-not-in-plan'
    | 'missing-evidence'
    | 'specification-support-missing'
    | 'original-region-missing'
    | 'original-region-unconfirmed'
    | 'original-region-no-source'
    | 'figure-needed-not-shown'
    | 'component-not-matched'
  readonly severity: 'blocking' | 'advisory'
  readonly message: string
}

/** 覆盖矩阵的一行。 */
export type FeatureCoverageRow = {
  readonly claimId: string
  readonly feature: string
  readonly status: FeatureCoverageStatus
  readonly reason: string
  readonly specification?: { readonly paragraph: string; readonly quote: string }
  readonly figures: readonly FeatureCoverageFigureLink[]
  readonly evidence: readonly FeatureCoverageEvidence[]
  readonly originalRegions?: readonly FeatureCoverageOriginalRegion[]
  readonly geometryFacts?: readonly FeatureCoverageGeometryFactSummary[]
  readonly issues: readonly FeatureCoverageIssue[]
}

/** 覆盖矩阵结果。 */
export type FeatureCoverageMatrix = {
  readonly caseId: CaseId
  readonly rows: readonly FeatureCoverageRow[]
  readonly counts: Readonly<Record<FeatureCoverageStatus, number>>
  readonly degraded: readonly string[]
  readonly complete: boolean
  readonly summary: string
}

/** 内部状态：逐特征累积匹配对象与问题。 */
type RowState = {
  readonly input: FeatureCoverageFeature
  readonly components: Component[]
  relations: Relation[]
  readonly figures: FeatureCoverageFigureLink[]
  readonly evidence: FeatureCoverageEvidence[]
  readonly issues: FeatureCoverageIssue[]
  specification?: { readonly paragraph: string; readonly quote: string }
  originalRegions: FeatureCoverageOriginalRegion[]
  readonly geometryFacts: FeatureCoverageGeometryFactSummary[]
}

/** 把组件引用文本归一用于匹配。 */
function normalized(value: string): string {
  return value.trim().normalize('NFKC')
}

/** 组件引用是否指向给定组件（id、标号或名称）。 */
function matchesComponent(component: Component, ref: string): boolean {
  const target = normalized(ref)
  if (target === '') return false
  return normalized(String(component.id)) === target
    || normalized(component.numeral ?? '') === target
    || normalized(component.name) === target
}

/** 在文档组件里按引用找组件。 */
function findComponent(components: readonly Component[], ref: string): Component | undefined {
  return components.find(component => matchesComponent(component, ref))
}

/** 组件标签（标号优先）。 */
function componentLabel(component: Component): string {
  const numeral = component.numeral?.trim() ?? ''
  if (numeral !== '') return numeral
  const name = component.name.trim()
  return name === '' ? String(component.id) : name
}

/** 收集对象证据。 */
function pushEvidence(
  state: RowState,
  objectKind: FeatureCoverageEvidence['objectKind'],
  objectId: string,
  evidence: readonly EvidenceRef[],
): void {
  for (const item of evidence) {
    const base = {
      objectKind,
      objectId,
      source: item.source,
      quote: item.quote,
    }
    if (item.source === 'specification' || item.source === 'claims' || item.source === 'abstract') {
      state.evidence.push({ ...base, paragraph: item.paragraph })
    } else if (item.source === 'drawing' || item.source === 'cad-model') {
      state.evidence.push({ ...base, locator: item.locator })
    } else {
      state.evidence.push(base)
    }
  }
}

/** 读取特征文字中提到的组件：显式 refNumbers 优先，否则用名称+标号对与名称子串。 */
function matchComponents(
  state: RowState,
  documentComponents: readonly Component[],
): void {
  const seen = new Set<string>()
  const add = (component: Component): void => {
    if (seen.has(String(component.id))) return
    seen.add(String(component.id))
    state.components.push(component)
  }
  const refs = state.input.refNumbers
  if (refs !== undefined) {
    for (const ref of refs) {
      const component = findComponent(documentComponents, ref)
      if (component === undefined) {
        state.issues.push({
          code: 'component-not-found',
          severity: 'blocking',
          message: `附图标记 ${ref} 在 PDIR 文档组件中不存在`,
        })
        continue
      }
      add(component)
    }
    return
  }
  // 按 PDIR 已知部件名扫描「名称+紧邻标号」：既支持一句话里出现多个部件，
  // 也能发现「限位套2」这类名称与标号在 PDIR 中不一致的确定性矛盾。
  const knownNames = new Set(documentComponents.map(item => normalized(item.name)))
  for (const component of documentComponents) {
    const name = component.name.trim()
    if (name.length < 2 || !state.input.feature.includes(name)) continue
    const numeral = component.numeral?.trim() ?? ''
    const adjacent = new RegExp(`${escapeRegExp(name)}\\s*[（(]?\\s*([0-9A-Za-z]+)`, 'u')
      .exec(state.input.feature)
    if (numeral !== '' && adjacent !== null && adjacent[1] !== undefined
      && normalized(adjacent[1]) !== normalized(numeral)) {
      state.issues.push({
        code: 'numeral-name-mismatch',
        severity: 'blocking',
        message: `名称 ${name} 在 PDIR 中的标号为 ${numeral}，与特征中紧邻的 ${adjacent[1]} 不符`,
      })
      continue
    }
    add(component)
  }
  for (const pair of extractNameNumeralPairs(state.input.feature)) {
    const pairName = normalized(pair.name)
    if (knownNames.has(pairName)) continue
    // 抽取器会把前面的动词并入名称（如「支撑弹簧2」）；名称以已知部件名结尾时
    // 该部件已在上一轮按名称+紧邻标号处理，不再重复判矛盾。
    if ([...knownNames].some(name => name.length >= 2 && pairName.endsWith(name))) continue
    const byNumeral = documentComponents.find(item => normalized(item.numeral ?? '') === normalized(pair.numeral))
    if (byNumeral !== undefined) {
      state.issues.push({
        code: 'numeral-name-mismatch',
        severity: 'blocking',
        message: `标号 ${pair.numeral} 在 PDIR 中对应 ${byNumeral.name || '未命名部件'}，与特征中的 ${pair.name} 不符`,
      })
    } else {
      state.issues.push({
        code: 'component-not-matched',
        severity: 'advisory',
        message: `特征提到的 ${pair.name}${pair.numeral} 未在 PDIR 组件中标号匹配`,
      })
    }
  }
}

/** 特征显式声明的关系条目。 */
type DeclaredRelation = NonNullable<FeatureCoverageFeature['relation']>

/** 关系类别是否符合声明；未声明类别按存在性匹配。 */
function relationKindMatches(relation: Relation, declaredKind: string | undefined): boolean {
  return declaredKind === undefined || relation.kind === declaredKind
}

/** 关系方向是否符合声明；未声明方向按存在性匹配。 */
function relationDirectionMatches(
  relation: Relation,
  declaredDirection: DeclaredRelation['direction'],
): boolean {
  return declaredDirection === undefined || relation.direction === declaredDirection
}

/** 反向端点候选是否可作为有效匹配：声明或实际为无向关系时允许反向。 */
function reverseOrientationAllowed(
  relation: Relation,
  declaredDirection: DeclaredRelation['direction'],
): boolean {
  return declaredDirection === 'undirected' || relation.direction === 'undirected'
}

/** 在没有满足声明的关系时，从同端点候选中选择最接近的类别或方向诊断。 */
function pushRelationMismatch(
  state: RowState,
  source: Component,
  target: Component,
  candidates: readonly Relation[],
  declaredKind: string | undefined,
  declaredDirection: DeclaredRelation['direction'],
): void {
  const kindMatched = candidates.find(candidate => relationKindMatches(candidate, declaredKind))
  if (kindMatched !== undefined) {
    state.issues.push({
      code: 'relation-direction-mismatch',
      severity: 'blocking',
      message: `关系 ${componentLabel(source)}→${componentLabel(target)} 的方向是 ${kindMatched.direction}，与特征声明的 ${String(declaredDirection)} 不符`,
    })
    return
  }
  const fallback = candidates[0] as Relation
  state.issues.push({
    code: 'relation-kind-mismatch',
    severity: 'blocking',
    message: `关系 ${componentLabel(source)}→${componentLabel(target)} 的类型是 ${fallback.kind}，与特征声明的 ${String(declaredKind)} 不符`,
  })
}

/** 读取特征声明的或推断的关系。 */
function matchRelations(state: RowState, documentRelations: readonly Relation[], documentComponents: readonly Component[]): void {
  const relation = state.input.relation
  if (relation !== undefined) {
    const source = findComponent(documentComponents, relation.source)
    const target = findComponent(documentComponents, relation.target)
    if (source === undefined || target === undefined) {
      state.issues.push({
        code: 'relation-endpoint-not-found',
        severity: 'blocking',
        message: `特征声明的关系端点 ${relation.source}→${relation.target} 在 PDIR 组件中不存在`,
      })
      return
    }
    const declaredKind = relation.kind
    const declaredDirection = relation.direction
    const exact = documentRelations.filter(candidate =>
      candidate.source === source.id && candidate.target === target.id)
    const reverse = documentRelations.filter(candidate =>
      candidate.source === target.id && candidate.target === source.id)
    if (exact.length === 0 && reverse.length === 0) {
      state.issues.push({
        code: 'relation-missing',
        severity: 'blocking',
        message: `特征声明的关系 ${componentLabel(source)}→${componentLabel(target)} 在 PDIR 中不存在`,
      })
      return
    }
    const exactMatch = exact.find(candidate =>
      relationKindMatches(candidate, declaredKind) && relationDirectionMatches(candidate, declaredDirection))
    const reverseUsable = reverse.filter(candidate => reverseOrientationAllowed(candidate, declaredDirection))
    const reverseMatch = reverseUsable.find(candidate =>
      relationKindMatches(candidate, declaredKind) && relationDirectionMatches(candidate, declaredDirection))
    const matched = exactMatch ?? reverseMatch
    if (matched === undefined) {
      if (exact.length > 0) {
        pushRelationMismatch(state, source, target, exact, declaredKind, declaredDirection)
        return
      }
      if (reverseUsable.length > 0) {
        pushRelationMismatch(state, source, target, reverseUsable, declaredKind, declaredDirection)
        return
      }
      state.issues.push({
        code: 'relation-reversed',
        severity: 'blocking',
        message: `特征声明的关系 ${componentLabel(source)}→${componentLabel(target)} 在 PDIR 中方向相反`,
      })
      return
    }
    state.relations.push(matched)
    for (const component of [source, target]) {
      if (!state.components.some(existing => existing.id === component.id)) state.components.push(component)
    }
    return
  }
  if (state.components.length < 2) return
  const componentIds = new Set(state.components.map(component => String(component.id)))
  for (const relation of documentRelations) {
    if (componentIds.has(String(relation.source)) && componentIds.has(String(relation.target))) {
      state.relations.push(relation)
    }
  }
}

/** 在说明书里定位特征或匹配组件出现的段落。 */
function locateSpecification(
  state: RowState,
  specification: FeatureCoverageMatrixInput['specification'],
): void {
  if (specification === undefined) return
  const paragraphs = specificationParagraphs(specification.text)
  const featureAnchor = locateQuote(state.input.feature, specification.text)
  if (featureAnchor.matched && featureAnchor.range !== undefined) {
    const quote = specification.text.slice(featureAnchor.range.start, featureAnchor.range.end)
    for (const paragraph of paragraphs) {
      if (locateQuote(quote, paragraph.text).matched) {
        state.specification = {
          paragraph: `${SPEC_PART_HEADINGS[paragraph.partId]}#${String(paragraph.index)}`,
          quote,
        }
        return
      }
    }
  }
  let best: { readonly paragraph: (typeof paragraphs)[number]; readonly score: number } | undefined
  for (const paragraph of paragraphs) {
    let score = 0
    for (const component of state.components) {
      const name = component.name.trim()
      if (name.length >= 2 && paragraph.text.includes(name)) score += 1
      else {
        const numeral = component.numeral?.trim() ?? ''
        if (numeral !== '' && new RegExp(`(?:^|[^0-9A-Za-z])${escapeRegExp(numeral)}(?:$|[^0-9A-Za-z])`, 'u').test(paragraph.text)) {
          score += 1
        }
      }
    }
    if (score > 0 && (best === undefined || score > best.score)) best = { paragraph, score }
  }
  if (best !== undefined) {
    state.specification = {
      paragraph: `${SPEC_PART_HEADINGS[best.paragraph.partId]}#${String(best.paragraph.index)}`,
      quote: best.paragraph.text,
    }
  }
}

/** 把特征关联到 PDIR 各图并核对 FigurePlan。 */
function linkFigures(
  state: RowState,
  pdir: PdirSemantic,
  plan: FigurePlan | undefined,
): void {
  const componentIds = new Set(state.components.map(component => String(component.id)))
  const relationIds = new Set(state.relations.map(relation => String(relation.id)))
  const planByNumber = new Map(plan?.items.map(item => [item.figureNumber, item]) ?? [])
  for (const figure of pdir.figures) {
    const figureComponents = figure.components.filter(id =>
      componentIds.has(String(id)) || state.relations.some(relation =>
        (componentIds.has(String(relation.source)) && id === relation.source)
        || (componentIds.has(String(relation.target)) && id === relation.target)))
    const figureRelations = figure.relations.filter((id) => {
      if (relationIds.has(String(id))) return true
      const relation = pdir.document.relations.find(candidate => candidate.id === id)
      return relation !== undefined
        && componentIds.has(String(relation.source))
        && componentIds.has(String(relation.target))
    })
    if (figureComponents.length === 0 && figureRelations.length === 0) continue
    const planItem = plan === undefined ? undefined : planByNumber.get(figure.number)
    if (plan !== undefined && planItem === undefined) {
      state.issues.push({
        code: 'figure-not-in-plan',
        severity: 'blocking',
        message: `图 ${String(figure.number)} 未列入 FigurePlan`,
      })
    }
    if (planItem !== undefined) {
      for (const componentId of figureComponents) {
        if (!planItem.components.some(id => id === componentId)) {
          state.issues.push({
            code: 'plan-component-missing',
            severity: 'blocking',
            message: `FigurePlan 图 ${String(figure.number)} 未列出部件 ${String(componentId)}`,
          })
        }
      }
    }
    state.figures.push({
      figureNumber: figure.number,
      figureId: figure.id,
      viewIds: figure.views.map(view => view.id),
      components: [...new Set([...figureComponents, ...state.relations.flatMap(relation =>
        [relation.source, relation.target].filter(id => figure.components.includes(id)))])],
      relations: figureRelations,
    })
    for (const component of state.components) {
      if (!figure.components.includes(component.id)) continue
      if (component.evidence.length === 0) {
        state.issues.push({
          code: 'missing-evidence',
          severity: 'blocking',
          message: `部件 ${componentLabel(component)} 缺少可重读证据`,
        })
      }
      pushEvidence(state, 'component', String(component.id), component.evidence)
    }
    for (const relation of state.relations) {
      if (!figure.relations.includes(relation.id)) continue
      if (relation.evidence.length === 0) {
        state.issues.push({
          code: 'missing-evidence',
          severity: 'blocking',
          message: `关系 ${String(relation.id)} 缺少可重读证据`,
        })
      }
      pushEvidence(state, 'relation', String(relation.id), relation.evidence)
    }
    for (const view of figure.views) {
      pushEvidence(state, 'view', String(view.id), view.evidence)
    }
  }
}

/** 核对客户来图的原始区域与确认过程。 */
function validateOriginalRegions(
  state: RowState,
  input: FeatureCoverageMatrixInput,
): void {
  const customerFigures = new Set(input.customerFigureNumbers ?? [])
  const matchedFigures = new Set(state.figures.map(link => link.figureNumber))
  for (const figureNumber of matchedFigures) {
    if (!customerFigures.has(figureNumber)) continue
    const regions = (input.originalRegions ?? []).filter((entry) => {
      if (entry.figureNumber !== figureNumber) return false
      if (entry.componentRef === undefined) return true
      const ref = normalized(entry.componentRef)
      return state.components.some(component =>
        normalized(String(component.id)) === ref
        || normalized(component.numeral ?? '') === ref
        || normalized(component.name) === ref)
    })
    if (regions.length === 0) {
      state.issues.push({
        code: 'original-region-missing',
        severity: 'blocking',
        message: `客户来图图 ${String(figureNumber)} 缺少对应特征的原始区域与确认记录`,
      })
      continue
    }
    for (const region of regions) {
      state.originalRegions.push(region)
      if (!region.confirmed) {
        state.issues.push({
          code: 'original-region-unconfirmed',
          severity: 'blocking',
          message: `客户来图图 ${String(figureNumber)} 的原始区域尚未经人工确认`,
        })
      }
      if ((region.sourceQuote?.trim() ?? '') === '') {
        state.issues.push({
          code: 'original-region-no-source',
          severity: 'blocking',
          message: `客户来图图 ${String(figureNumber)} 的原始区域缺少来源说明`,
        })
      }
    }
  }
}

/** 把引用与已解析事实匹配为观察摘要；缺失、无效或摘要不符一律降为 not_assessed。 */
function summarizeGeometryFacts(state: RowState, resolved: FeatureCoverageMatrixInput['geometryFacts']): void {
  for (const ref of state.input.geometryFactRefs ?? []) {
    const candidate = resolved?.find(item => item.ref.ref === ref.ref
      && item.ref.sha256 === ref.sha256
      && item.ref.mediaType === ref.mediaType)
    if (candidate === undefined) {
      state.geometryFacts.push({
        ref,
        factSha256: ref.sha256,
        observation: 'not_assessed',
      })
      continue
    }
    try {
      assertCadGeometryFact(candidate.fact)
      const factSha256 = cadGeometryFactDigest(candidate.fact)
      if (factSha256 !== ref.sha256) {
        state.geometryFacts.push({ ref, factSha256, observation: 'not_assessed' })
        continue
      }
      state.geometryFacts.push({
        ref,
        factSha256,
        kind: candidate.fact.kind,
        observation: candidate.fact.observation,
        providerId: candidate.fact.providerId,
      })
    } catch {
      state.geometryFacts.push({ ref, factSha256: ref.sha256, observation: 'not_assessed' })
    }
  }
}

/** 会直接判为矛盾的发现码；其余阻断发现（缺证据、客户来图待确认）归待核实。 */
const CONTRADICTION_CODES: ReadonlySet<FeatureCoverageIssue['code']> = new Set([
  'component-not-found',
  'numeral-name-mismatch',
  'relation-endpoint-not-found',
  'relation-missing',
  'relation-reversed',
  'relation-kind-mismatch',
  'relation-direction-mismatch',
  'plan-figure-missing',
  'plan-component-missing',
  'figure-not-in-plan',
])

/** 追加必需图示但未定位的事项；供仅文字与无图/无说明书两个分支共用。 */
function pushFigureNeededIssue(state: RowState): void {
  state.issues.push({
    code: 'figure-needed-not-shown',
    severity: 'blocking',
    message: '特征声明需要图示，但当前未在附图中定位',
  })
}

/** 判定一行结论。 */
function classifyRow(
  state: RowState,
  _input: FeatureCoverageMatrixInput,
): FeatureCoverageRow {
  if (state.input.figureNeeded === false) {
    return rowOf(state, 'no_figure_needed', '特征明确无需图示，不强制关联图面', {
      figures: [],
      evidence: [],
      originalRegions: state.originalRegions,
    })
  }
  const contradiction = state.issues.find(issue =>
    issue.severity === 'blocking' && CONTRADICTION_CODES.has(issue.code))
  if (contradiction !== undefined) {
    return rowOf(state, 'contradiction', contradiction.message)
  }
  const pending = state.issues.find(issue => issue.severity === 'blocking')
  if (pending !== undefined) {
    return rowOf(state, 'pending_verification', pending.message)
  }
  if (state.figures.length > 0) {
    if (state.specification === undefined) {
      return rowOf(state, 'pending_verification', '图面已有依据，但说明书段落未定位，待核实')
    }
    return rowOf(state, 'shown', '权项特征已关联图号/视图、部件/关系与可重读证据')
  }
  if (state.specification !== undefined) {
    if (state.input.figureNeeded === true) {
      pushFigureNeededIssue(state)
      return rowOf(state, 'pending_verification', '仅说明书文字支持，尚未图示（特征要求需图示）')
    }
    return rowOf(state, 'text_only', '仅说明书文字支持，未在附图中定位')
  }
  if (state.input.figureNeeded === true) {
    pushFigureNeededIssue(state)
  }
  return rowOf(state, 'pending_verification', '既未定位图面对象，也未定位说明书段落，待核实')
}

/** 组装一行，缺省沿用累积字段。 */
function rowOf(
  state: RowState,
  status: FeatureCoverageStatus,
  reason: string,
  overrides: Partial<Pick<FeatureCoverageRow, 'specification' | 'figures' | 'evidence' | 'originalRegions'>> = {},
): FeatureCoverageRow {
  const specification = overrides.specification ?? state.specification
  const figures = overrides.figures ?? state.figures
  const evidence = overrides.evidence ?? state.evidence
  const originalRegions = overrides.originalRegions ?? state.originalRegions
  return {
    claimId: state.input.claimId,
    feature: state.input.feature,
    status,
    reason,
    ...(specification === undefined ? {} : { specification }),
    figures,
    evidence,
    ...(originalRegions.length === 0 ? {} : { originalRegions }),
    ...(state.geometryFacts.length === 0 ? {} : { geometryFacts: state.geometryFacts }),
    issues: state.issues,
  }
}

/**
 * 构造案件级技术特征覆盖矩阵。
 *
 * @param input - PDIR-S、可选 FigurePlan/说明书、权项特征与客户来图区域。
 * @returns 逐行矩阵、五类状态计数、降级原因与摘要。
 */
export function buildFeatureCoverageMatrix(input: FeatureCoverageMatrixInput): FeatureCoverageMatrix {
  const degraded: string[] = []
  if (input.plan === undefined) {
    degraded.push('未提供 FigurePlan：图号/视图按 PDIR 直接映射，未核对规划范围')
  } else {
    const pdirNumbers = new Set(input.pdir.figures.map(figure => figure.number))
    for (const item of input.plan.items) {
      if (!pdirNumbers.has(item.figureNumber)) {
        degraded.push(`FigurePlan 图 ${String(item.figureNumber)} 在 PDIR 中不存在`)
      }
    }
    const planNumbers = new Set(input.plan.items.map(item => item.figureNumber))
    for (const figure of input.pdir.figures) {
      if (!planNumbers.has(figure.number)) {
        degraded.push(`PDIR 图 ${String(figure.number)} 未列入 FigurePlan`)
      }
    }
  }
  if (input.specification === undefined) {
    degraded.push('未提供说明书：说明书段落列未评估')
  }
  for (const figureNumber of input.customerFigureNumbers ?? []) {
    const regions = (input.originalRegions ?? []).filter(entry => entry.figureNumber === figureNumber)
    if (regions.length === 0) {
      degraded.push(`客户来图图 ${String(figureNumber)} 缺少原始区域`)
      continue
    }
    if (regions.some(region => !region.confirmed)) {
      degraded.push(`客户来图图 ${String(figureNumber)} 的原始区域尚未经人工确认`)
    }
    if (regions.some(region => (region.sourceQuote?.trim() ?? '') === '')) {
      degraded.push(`客户来图图 ${String(figureNumber)} 的原始区域缺少来源说明`)
    }
  }
  const rows = input.features.map((feature): FeatureCoverageRow => {
    const state: RowState = {
      input: feature,
      components: [],
      relations: [],
      figures: [],
      evidence: [],
      issues: [],
      originalRegions: [],
      geometryFacts: [],
    }
    matchComponents(state, input.pdir.document.components)
    matchRelations(state, input.pdir.document.relations, input.pdir.document.components)
    locateSpecification(state, input.specification)
    summarizeGeometryFacts(state, input.geometryFacts)
    if (feature.figureNeeded === false) {
      return classifyRow(state, input)
    }
    linkFigures(state, input.pdir, input.plan)
    validateOriginalRegions(state, input)
    return classifyRow(state, input)
  })
  const counts: Record<FeatureCoverageStatus, number> = {
    no_figure_needed: 0,
    shown: 0,
    text_only: 0,
    pending_verification: 0,
    contradiction: 0,
  }
  for (const row of rows) counts[row.status] += 1
  const complete = degraded.length === 0
    && rows.length > 0
    && counts.contradiction === 0
    && counts.pending_verification === 0
  const summary = `技术特征覆盖矩阵：已图示 ${String(counts.shown)}、仅文字支持 ${String(counts.text_only)}、无需图示 ${String(counts.no_figure_needed)}、待核实 ${String(counts.pending_verification)}、矛盾 ${String(counts.contradiction)}${degraded.length > 0 ? `；降级 ${String(degraded.length)} 项` : ''}`
  return {
    caseId: input.caseId,
    rows,
    counts,
    degraded,
    complete,
    summary,
  }
}
