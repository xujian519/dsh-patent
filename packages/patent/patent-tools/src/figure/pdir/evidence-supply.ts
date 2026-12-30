/**
 * 说明书证据供给：把 `extractFigureSemantics` 抽出的逐对象证据按标号挂回 PDIR-S。
 *
 * 生成输入只描述图面结构，本身没有原文依据。正式交付要求每个部件、关系、视图与
 * 标注都能重读原文；本模块按标号匹配抽取结果，不改写对象语义，也不伪造证据。
 * 匹配不到的 object 进入 `missing`，由调用方决定拒绝正式构建还是作为提示。
 * @module @deepseek-ai/dsh-patent-tools/figure/pdir/evidence-supply
 */

import type {
  Annotation,
  Component,
  ComponentId,
  DrawingView,
  EvidenceRef,
  PdirIssue,
  PdirSemantic,
  Relation,
  SourceContentRef,
} from '@deepseek-ai/dsh-patent-core'
import type { FigureSemanticsExtraction } from '../semantics/extract.ts'
import { extractFigureSemantics } from '../semantics/extract.ts'
import { addSourceRef } from './shared.ts'

/** 未取得证据的对象；`kind` 与 `id` 合起来定位。 */
export type MissingEvidenceObject = {
  readonly kind: 'component' | 'relation' | 'view' | 'annotation'
  readonly id: string
  readonly label: string
}

/** 标注可借用的回退证据及其来源说明。 */
type EvidenceFallback = {
  readonly evidence: readonly EvidenceRef[]
  readonly source: string
}

/** 标注证据结果；`borrowedFrom` 存在时说明证据来自借用而非目标自身。 */
type AnnotationEvidenceResult = {
  readonly evidence: readonly EvidenceRef[]
  readonly borrowedFrom?: string
}

/** 证据供给结果。 */
export type EvidenceSupplyResult = {
  /** 已挂回证据的 PDIR-S；输入不被修改。 */
  readonly pdir: PdirSemantic
  /** 没有匹配到原文证据的对象。 */
  readonly missing: readonly MissingEvidenceObject[]
  /** 抽取阶段发现的证据冲突与未支持事项。 */
  readonly issues: readonly PdirIssue[]
}

/**
 * 把说明书证据挂回 PDIR-S。
 *
 * 部件按标号匹配；关系按两端部件与关系类别匹配，无向关系允许反向。视图沿用本图
 * 第一个部件的证据；标注按目标部件、目标关系或目标视图取证据，图级或无法解析的
 * 目标只能借用回退证据并记录 advisory 借用事项。任何对象都不会得到空证据却被当作通过。
 * @param pdir - 编译后的 PDIR-S。
 * @param source - 说明书全文与可重读来源引用。
 * @returns 带证据的 PDIR-S、缺失对象与抽取事项。
 */
export function attachSpecificationEvidence(
  pdir: PdirSemantic,
  source: { readonly specification: string; readonly sourceRef: string },
): EvidenceSupplyResult {
  const extraction = extractFigureSemantics({
    specification: source.specification,
    sourceRef: source.sourceRef,
  })
  const extractedByNumeral = new Map(
    extraction.components
      .filter(component => component.numeral !== undefined)
      .map(component => [component.numeral as string, component]),
  )
  const extractedNumeralById = new Map(
    extraction.components.map(component => [String(component.id), component.numeral]),
  )
  const componentEvidence = new Map<string, readonly EvidenceRef[]>()

  const components = pdir.document.components.map((component) => {
    const extracted = component.numeral === undefined
      ? undefined
      : extractedByNumeral.get(component.numeral)
    const evidence = extracted?.evidence ?? []
    componentEvidence.set(String(component.id), evidence)
    return { ...component, evidence: [...evidence] }
  })
  const componentIndex = new Map(components.map(component => [String(component.id), component]))
  const componentNumeral = new Map(
    components.flatMap(component => component.numeral === undefined
      ? []
      : [[String(component.id), component.numeral] as const]),
  )

  const relations = pdir.document.relations.map((relation) => {
    const evidence = relationEvidence(relation, componentNumeral, extraction, extractedNumeralById)
    return { ...relation, evidence: [...evidence] }
  })

  const missing: MissingEvidenceObject[] = []
  for (const component of components) {
    if (component.evidence.length === 0) {
      missing.push({ kind: 'component', id: String(component.id), label: `部件 ${String(component.id)}` })
    }
  }
  for (const relation of relations) {
    if (relation.evidence.length === 0) {
      missing.push({ kind: 'relation', id: String(relation.id), label: `关系 ${String(relation.id)}` })
    }
  }

  // 视图与标注没有自身证据时可以借用部件证据。本图部件证据是正常供给；本图
  // 一个部件都没有证据时才回退到抽取结果，这种跨图借用必须记成「借用」而不能
  // 冒充成本对象的命中。标注的图级目标或无法解析的目标只能借用回退证据，同样
  // 留下 advisory，不能把无关部件证据当成精确命中。
  const ownFallback = components.find(component => component.evidence.length > 0)
  const extractedFallback = ownFallback === undefined
    ? extraction.components.find(component => component.evidence.length > 0)
    : undefined
  let fallback: EvidenceFallback | undefined = undefined
  if (ownFallback !== undefined) {
    fallback = { evidence: ownFallback.evidence, source: `本图部件 ${String(ownFallback.id)}` }
  } else if (extractedFallback !== undefined) {
    fallback = { evidence: extractedFallback.evidence, source: `抽取结果中的部件 ${String(extractedFallback.id)}` }
  }
  const fallbackEvidence = fallback?.evidence ?? []
  const borrowIssues: PdirIssue[] = []

  const figures = pdir.figures.map((figure) => {
    const views = figure.views.map((view) => {
      const evidence = viewEvidence(view, figure.components, componentIndex, fallbackEvidence)
      if (evidence.length === 0) {
        missing.push({ kind: 'view', id: String(view.id), label: `图 ${String(figure.number)} 视图 ${String(view.id)}` })
      } else if (evidence === fallbackEvidence && extractedFallback !== undefined) {
        borrowIssues.push(borrowIssue(
          `图 ${String(figure.number)} 视图 ${String(view.id)}`,
          `抽取结果中的部件 ${String(extractedFallback.id)}`,
        ))
      }
      return { ...view, evidence: [...evidence] }
    })
    const annotations = figure.annotations.map((annotation) => {
      const supplied = annotationEvidence(annotation, views, componentIndex, relations, fallback)
      if (supplied.evidence.length === 0) {
        missing.push({
          kind: 'annotation',
          id: String(annotation.id),
          label: `图 ${String(figure.number)} 标注 ${String(annotation.id)}`,
        })
      } else if (supplied.borrowedFrom !== undefined) {
        borrowIssues.push(borrowIssue(
          `图 ${String(figure.number)} 标注 ${String(annotation.id)}`,
          supplied.borrowedFrom,
        ))
      }
      return { ...annotation, evidence: [...supplied.evidence] }
    })
    return { ...figure, views, annotations }
  })

  return {
    pdir: {
      document: { ...pdir.document, components, relations, sources: collectSources(pdir.document.sources, components, relations) },
      figures,
    },
    missing,
    issues: [...extraction.issues, ...borrowIssues],
  }
}

/**
 * 构造「证据借用」提示：对象自身的原文没有命中，借用值不能读成自身证据。
 * @param target - 借用对象（图号 + 视图/标注 id）。
 * @param source - 证据实际来自哪个部件。
 * @returns advisory 级 PDIR 事项。
 */
function borrowIssue(target: string, source: string): PdirIssue {
  return {
    code: 'not-assessed',
    severity: 'advisory',
    message: `${target} 没有自身的原文证据，借用${source}的证据；交付复核需按借用值判断`,
  }
}

/**
 * 收集挂回证据后的来源引用，并与编译期已登记的来源合并。
 *
 * 编译期收集时证据尚未挂回，说明书来源不在 `document.sources` 里；验收与重算都
 * 按该字段判断原始证据是否可重读，因此挂回后必须补齐。
 * @param existing - 编译期已登记的来源。
 * @param components - 已挂回证据的部件。
 * @param relations - 已挂回证据的关系。
 * @returns 去重后的来源列表。
 * @throws PdirCompileError 同一引用出现不同摘要或媒体类型时。
 */
function collectSources(
  existing: readonly SourceContentRef[],
  components: readonly Component[],
  relations: readonly Relation[],
): readonly SourceContentRef[] {
  const sources = new Map<string, SourceContentRef>()
  for (const source of existing) addSourceRef(sources, source, 'invalid-input')
  for (const component of components) {
    for (const evidence of component.evidence) addSourceRef(sources, evidence.sourceContent, 'invalid-input')
  }
  for (const relation of relations) {
    for (const evidence of relation.evidence) addSourceRef(sources, evidence.sourceContent, 'invalid-input')
  }
  return [...sources.values()]
}

/** 取关系证据：两端部件与关系类别一致，无向关系允许反向。 */
function relationEvidence(
  relation: Relation,
  componentNumeral: ReadonlyMap<string, string>,
  extraction: FigureSemanticsExtraction,
  extractedNumeralById: ReadonlyMap<string, string | undefined>,
): readonly EvidenceRef[] {
  const source = componentNumeral.get(String(relation.source))
  const target = componentNumeral.get(String(relation.target))
  if (source === undefined || target === undefined) return []
  const match = extraction.relations.find((candidate) => {
    if (candidate.kind !== relation.kind) return false
    const candidateSource = extractedNumeralById.get(String(candidate.source))
    const candidateTarget = extractedNumeralById.get(String(candidate.target))
    /* v8 ignore next -- 抽取器只从带标号的部件生成关系；缺标号是抽取器不变量漂移。 */
    if (candidateSource === undefined || candidateTarget === undefined) return false
    if (candidateSource === source && candidateTarget === target) return true
    return relation.direction === 'undirected'
      && candidateSource === target
      && candidateTarget === source
  })
  return match?.evidence ?? []
}

/** 视图证据：优先本图第一个有证据的部件；没有时用案件级回退。 */
function viewEvidence(
  view: DrawingView,
  figureComponents: readonly ComponentId[],
  componentIndex: ReadonlyMap<string, Component>,
  fallback: readonly EvidenceRef[],
): readonly EvidenceRef[] {
  for (const id of figureComponents) {
    const evidence = componentIndex.get(String(id))?.evidence
    if (evidence !== undefined && evidence.length > 0) return evidence
  }
  if (view.evidence.length > 0) return view.evidence
  return fallback
}

/**
 * 取标注证据：目标自身优先；图级或无法解析的目标借用回退证据并标明借用。
 * @param annotation - 待取证的标注。
 * @param views - 已挂回证据的视图。
 * @param componentIndex - 已挂回证据的部件索引。
 * @param relations - 已挂回证据的关系。
 * @param fallback - 无目标证据时可借用的部件证据。
 * @returns 目标或借用的证据及借用来源。
 */
function annotationEvidence(
  annotation: Annotation,
  views: readonly DrawingView[],
  componentIndex: ReadonlyMap<string, Component>,
  relations: readonly Relation[],
  fallback: EvidenceFallback | undefined,
): AnnotationEvidenceResult {
  const evidence = annotationTargetEvidence(annotation.target, views, componentIndex, relations)
  if (evidence !== undefined && evidence.length > 0) return { evidence }
  if (fallback === undefined) return { evidence: [] }
  return { evidence: fallback.evidence, borrowedFrom: fallback.source }
}

/** 按目标类型查自身证据；图级目标没有可取自证据的登记项。 */
function annotationTargetEvidence(
  target: Annotation['target'],
  views: readonly DrawingView[],
  componentIndex: ReadonlyMap<string, Component>,
  relations: readonly Relation[],
): readonly EvidenceRef[] | undefined {
  if (target.kind === 'relation') {
    return relations.find(relation => relation.id === target.relationId)?.evidence
  }
  if (target.kind === 'component') {
    return componentIndex.get(String(target.componentId))?.evidence
  }
  if (target.kind === 'view') {
    return views.find(view => view.id === target.viewId)?.evidence
  }
  return undefined
}
