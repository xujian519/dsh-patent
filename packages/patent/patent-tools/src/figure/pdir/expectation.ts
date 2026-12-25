/**
 * 期望图面清单投影：从一份 PDIR-S 生成单图检查视图。
 *
 * 清单只读 PDIR：组件、关系与标号取案件级文档，图注取图节点注解；不从旧工具
 * 输入重新解析，也不保留 `LegacyExpectation`。摘要辅助同时供影子 artifact v2
 * 复用，读取方必须能由内容重算同一结果。
 *
 * `figureSourceDigest` 覆盖 PDIR 已带完整摘要的 `SourceContentRef`，包含按载荷
 * 模型路径对齐的 CAD 模型内容摘要；文件路径本身不当作内容摘要。
 * @module @deepseek-ai/dsh-patent-tools/figure/pdir/expectation
 */

import { contentDigest } from '@deepseek-ai/dsh-patent-core'
import type {
  Component,
  DrawingTypeId,
  DrawingTypeRef,
  FigureAssessmentIssue,
  FigureExpectationComponent,
  FigureExpectationManifest,
  FigureExpectationRelation,
  PdirDocument,
  PdirFigure,
  PdirIssue,
  PdirSemantic,
  SourceContentRef,
} from '@deepseek-ai/dsh-patent-core'
import { requirePdirPlugin } from './compile.ts'
import { DRAWING_TYPE_REGISTRY_VERSION } from '../registry.ts'
import { SECTION_PAYLOAD_SCHEMA_V1 } from './payload-electrical-mechanical.ts'
import type { FigureTypePayloadSchema } from '../pdir.ts'
import { relationDataStatus } from '../relations.ts'
import { addSourceRef, componentIndex, PdirCompileError, relationIndex } from './shared.ts'

/** 期望清单评估事项的稳定检查标识。 */
const EXPECTATION_CHECK = 'expectation'
const CAD_SOURCE_NAMESPACE = new RegExp(
  '^cad_(source_bundle|component_registry|binding_table|mapping_resolution|state_manifest|admission_waiver)'
  + '@[0-9a-f]{64}$',
  'u',
)

/** 使期望提取不完整的问题类别；`not-assessed` 属于证据状态，不影响结构完整性。 */
const STRUCTURAL_ISSUES: ReadonlySet<PdirIssue['code']> = new Set([
  'invalid-input',
  'missing-capability',
  'unsupported',
])

/**
 * 生成一张图的期望清单。
 * @param pdir - 案件级 PDIR-S。
 * @param figureNumber - 图号（1 起）。
 * @returns 单图期望清单。
 * @throws PdirCompileError 图号不存在、图型未登记或图引用了未登记对象时。
 */
export function projectExpectation(pdir: PdirSemantic, figureNumber: number): FigureExpectationManifest {
  const figure = pdir.figures.find(candidate => candidate.number === figureNumber)
  if (figure === undefined) {
    throw new PdirCompileError('invalid-input', `没有图号为 ${String(figureNumber)} 的附图`)
  }
  const plugin = requirePdirPlugin(figure.typeId)
  const components = projectComponents(figure, pdir.document)
  const relations = projectRelations(figure, pdir.document)
  return {
    version: 1,
    caseId: pdir.document.caseId,
    figureNumber: figure.number,
    typeRef: figureTypeRef(figure.typeId),
    caseSemanticDigest: caseSemanticDigest(pdir),
    figureSourceDigest: figureSourceDigest(pdir, figure),
    extractionStatus: plugin.escapeHatch === true
      ? 'unavailable'
      : extractionIncomplete(figure) ? 'partial' : 'complete',
    components,
    relations,
    relationsStatus: relationDataStatus(figure.typeId, relations.length, plugin.escapeHatch === true),
    captions: projectCaptions(figure),
    assessmentIssues: projectAssessmentIssues(figure),
  }
}

/** 已保留的历史图型版本与当时的载荷 schema。 */
type HistoricalFigureType = {
  readonly version: number
  readonly registryVersion: number
  readonly payloadSchema: FigureTypePayloadSchema
}

/** 历史载荷 schema，用来让旧 `typeRef` 制品继续复算原摘要。 */
const HISTORICAL_FIGURE_TYPES: Readonly<Record<string, readonly HistoricalFigureType[]>> = {
  'mechanical.section': [
    { version: 1, registryVersion: 2, payloadSchema: SECTION_PAYLOAD_SCHEMA_V1 },
  ],
}

/** 按当前或保留的历史版本解析图型定义。 */
function figureTypeDefinition(typeId: DrawingTypeId, version?: number): {
  readonly id: DrawingTypeId
  readonly version: number
  readonly registryVersion: number
  readonly payloadSchema: FigureTypePayloadSchema
} | undefined {
  const plugin = requirePdirPlugin(typeId)
  if (version === undefined || version === plugin.version) {
    return {
      id: plugin.typeId,
      version: plugin.version,
      registryVersion: DRAWING_TYPE_REGISTRY_VERSION,
      payloadSchema: plugin.payloadSchema,
    }
  }
  const historical = HISTORICAL_FIGURE_TYPES[plugin.typeId]?.find(entry => entry.version === version)
  return historical === undefined ? undefined : { id: plugin.typeId, ...historical }
}

function typeRefOf(definition: NonNullable<ReturnType<typeof figureTypeDefinition>>): DrawingTypeRef {
  return {
    id: definition.id,
    version: definition.version,
    registryVersion: definition.registryVersion,
    digest: contentDigest({
      id: definition.id,
      version: definition.version,
      registryVersion: definition.registryVersion,
      payloadSchema: definition.payloadSchema,
    }),
  }
}

/**
 * 解析制品所声明的 `typeRef` 版本对应的载荷 schema。
 * @param typeId - 规范图型 id 或兼容别名。
 * @param version - 制品声明的 `typeRef` 版本。
 * @returns 对应版本的载荷 schema；版本未保留时返回 `undefined`。
 */
export function figurePayloadSchemaForVersion(
  typeId: DrawingTypeId,
  version: number,
): FigureTypePayloadSchema | undefined {
  return figureTypeDefinition(typeId, version)?.payloadSchema
}

/**
 * 解析当前版本或已保留历史版本的图型引用。
 * @param typeId - 规范图型 id 或兼容别名。
 * @param version - 要解析的 `typeRef` 版本。
 * @returns 对应版本的完整图型引用；版本未保留时返回 `undefined`。
 */
export function figureTypeRefForVersion(typeId: DrawingTypeId, version: number): DrawingTypeRef | undefined {
  const definition = figureTypeDefinition(typeId, version)
  return definition === undefined ? undefined : typeRefOf(definition)
}

/**
 * 构造当前版本的图型引用，其摘要覆盖图型版本、注册表版本与载荷 schema。
 * @param typeId - 规范图型 id 或兼容别名。
 * @returns 当前版本的图型引用。
 * @throws PdirCompileError 图型未登记或没有编译插件时。
 */
export function figureTypeRef(typeId: DrawingTypeId): DrawingTypeRef {
  return typeRefOf(figureTypeDefinition(typeId) as NonNullable<ReturnType<typeof figureTypeDefinition>>)
}

/**
 * 计算案件语义摘要：排除 `semanticConfirmation` 后的 canonical PDIR-S。
 * @param pdir - 案件级 PDIR-S。
 * @returns 64 位小写十六进制摘要。
 * @throws CanonicalJsonError PDIR 含循环引用或非 JSON 值时。
 */
export function caseSemanticDigest(pdir: PdirSemantic): string {
  // 审批字段不参与摘要，否则每次确认都会让旧审批与旧制品失效。
  const { semanticConfirmation: _semanticConfirmation, ...document } = pdir.document
  return contentDigest({ document, figures: pdir.figures })
}

/**
 * 计算案件来源摘要：规范化、去重并按 `ref` 排序的来源引用清单。
 *
 * 只取 `ref`、`sha256` 与 `mediaType`；清单顺序、案件路径、索引时间与输出路径
 * 都不进入摘要。同一引用出现不同摘要或媒体类型时 fail loud。
 * @param pdir - 案件级 PDIR-S。
 * @returns 64 位小写十六进制摘要。
 * @throws PdirCompileError 同一来源引用摘要或媒体类型冲突时。
 */
export function caseSourceDigest(pdir: PdirSemantic): string {
  const sources = new Map<string, SourceContentRef>()
  for (const source of pdir.document.sources) {
    const existing = sources.get(source.ref)
    if (existing === undefined) {
      sources.set(source.ref, source)
      continue
    }
    if (existing.sha256 !== source.sha256 || existing.mediaType !== source.mediaType) {
      throw new PdirCompileError(
        'invalid-pdir',
        `来源引用 ${source.ref} 的摘要或媒体类型不一致`,
      )
    }
  }
  return contentDigest({
    sources: [...sources.values()]
      .map(source => ({ ref: source.ref, sha256: source.sha256, mediaType: source.mediaType }))
      .sort((left, right) => left.ref.localeCompare(right.ref, 'en')),
  })
}

/**
 * 计算单图来源摘要：图型、解析后的载荷、已带摘要的来源引用与已提交标号。
 *
 * 标号只取 `componentId` 与 `numeral`，按 `componentId` 排序；图号、输出路径与
 * 索引时间不进入摘要。来源引用按 `ref` 排序并核对同引用摘要一致。
 * @param pdir - 案件级 PDIR-S。
 * @param figure - 单图节点。
 * @returns 64 位小写十六进制摘要。
 * @throws PdirCompileError 图引用了未登记组件，或同一来源引用摘要冲突时。
 */
export function figureSourceDigest(pdir: PdirSemantic, figure: PdirFigure): string {
  const components = componentIndex(pdir.document)
  const numerals = figure.components
    .map((id): Component => {
      const component = components.get(id)
      if (component === undefined) {
        throw new PdirCompileError('invalid-pdir', `图 ${figure.id} 引用的组件未登记：${id}`)
      }
      return component
    })
    .flatMap(component => component.numeral === undefined
      ? []
      : [{ componentId: String(component.id), numeral: component.numeral }])
    .sort((left, right) => left.componentId.localeCompare(right.componentId, 'en'))
  return contentDigest({
    typeId: figure.typeId,
    payload: figure.payload,
    sources: collectFigureSources(figure, pdir.document),
    numerals,
  })
}

/**
 * 按图引用顺序投影部件。
 * @param figure - 单图节点。
 * @param document - 案件级文档。
 * @returns 期望清单部件。
 * @throws PdirCompileError 图引用了未登记组件时。
 */
function projectComponents(
  figure: PdirFigure,
  document: PdirDocument,
): readonly FigureExpectationComponent[] {
  const components = componentIndex(document)
  return figure.components.map((id) => {
    const component = components.get(id)
    if (component === undefined) {
      throw new PdirCompileError('invalid-pdir', `图 ${figure.id} 引用的组件未登记：${id}`)
    }
    return {
      id: component.id,
      refNumber: component.numeral ?? '',
      name: component.name,
      kind: component.kind,
    }
  })
}

/**
 * 按图引用顺序投影关系。
 * @param figure - 单图节点。
 * @param document - 案件级文档。
 * @returns 期望清单关系。
 * @throws PdirCompileError 图引用了未登记关系时。
 */
function projectRelations(
  figure: PdirFigure,
  document: PdirDocument,
): readonly FigureExpectationRelation[] {
  const relations = relationIndex(document)
  return figure.relations.map((id) => {
    const relation = relations.get(id)
    if (relation === undefined) {
      throw new PdirCompileError('invalid-pdir', `图 ${figure.id} 引用的关系未登记：${id}`)
    }
    return {
      id: relation.id,
      source: relation.source,
      target: relation.target,
      kind: relation.kind,
      direction: relation.direction,
      ...(relation.label === undefined ? {} : { label: relation.label }),
    }
  })
}

/**
 * 读取图注文字；只有非空 `caption` 注解进入清单。
 * @param figure - 单图节点。
 * @returns 图注文字，按注解顺序。
 */
function projectCaptions(figure: PdirFigure): readonly string[] {
  const captions: string[] = []
  for (const annotation of figure.annotations) {
    if (annotation.kind !== 'caption') continue
    const text = annotation.text?.trim()
    if (text !== undefined && text !== '') captions.push(text)
  }
  return captions
}

/**
 * 把图节点的未支持与未量测事项转成清单评估问题。
 * @param figure - 单图节点。
 * @returns 评估问题；保留原事项顺序。
 */
function projectAssessmentIssues(figure: PdirFigure): readonly FigureAssessmentIssue[] {
  return figure.issues.map(issue => ({
    code: issue.code,
    check: EXPECTATION_CHECK,
    message: issue.message,
  }))
}

/**
 * 判断图是否带结构性未支持事项。
 * @param figure - 单图节点。
 * @returns 存在 `unsupported`、`missing-capability` 或 `invalid-input` 时为 true。
 */
function extractionIncomplete(figure: PdirFigure): boolean {
  return figure.issues.some(issue => STRUCTURAL_ISSUES.has(issue.code))
}

/**
 * 收集图内已带完整摘要的来源引用，按 `ref` 排序并核对摘要一致。
 * @param figure - 单图节点。
 * @returns 去重后的来源引用。
 * @throws PdirCompileError 同一引用出现不同摘要或媒体类型时。
 */
function collectFigureSources(figure: PdirFigure, document: PdirDocument): readonly SourceContentRef[] {
  const sources = new Map<string, SourceContentRef>()
  const add = (source: SourceContentRef): void => {
    addSourceRef(sources, source, 'invalid-pdir')
  }
  for (const view of figure.views) {
    if (view.sourceContent !== undefined) add(view.sourceContent)
  }
  if ('sourceContent' in figure.payload) {
    add(figure.payload.sourceContent)
  }
  // CAD 模型内容摘要按载荷里的模型路径对齐；模型字节变化会改变单图来源摘要。
  const modelPaths = new Set(figureModelPaths(figure))
  for (const source of document.sources) {
    if (modelPaths.has(source.ref)) add(source)
    // CAD 清单和后续登记/映射/状态引用进入单图来源摘要；无来源旧图不含这些命名空间。
    if (CAD_SOURCE_NAMESPACE.test(source.ref)) {
      add(source)
    }
  }
  return [...sources.values()].sort((left, right) => left.ref.localeCompare(right.ref, 'en'))
}

/** 读出图载荷引用的 CAD 模型路径；没有模型来源时为空数组。 */
function figureModelPaths(figure: PdirFigure): readonly string[] {
  if ('structure' in figure.payload) return figure.payload.structure.modelPaths
  if ('assembly' in figure.payload) return figure.payload.assembly.modelPaths
  if ('cross_section' in figure.payload) {
    const source = figure.payload.cross_section.source
    return source === undefined ? [] : [source.modelPath]
  }
  return []
}
