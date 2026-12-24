/**
 * PDIR-S 影子编译：按图型插件把旧工具输入编译成单图节点，再把多图结果合并为
 * 一份案件级 `PdirSemantic`。
 *
 * `compilePdirFigure()` 只负责图型解析与插件分派；`assemblePdir()` 是唯一的
 * 案件级提升点：同 id 组件与关系必须逐字段一致，图只引用已登记对象，来源引用
 * 在文档内去重，提交的标号表按清洗后的 `componentId` 对齐到组件。
 *
 * 来源登记只覆盖 PDIR 已经携带完整摘要的引用；CAD 模型字节摘要需要读取文件，
 * 由后续阶段登记，本模块不伪造摘要。
 *
 * 调用方按已解析的图型 id 与逐图旧输入调用；工具层负责展开 `panels` 包装并在
 * 缺省时推断图型，本模块不读取工具级输入结构。
 * @module @deepseek-ai/dsh-patent-tools/figure/pdir/compile
 */

import { canonicalJson } from '@deepseek-ai/dsh-patent-core'
import type {
  ApplicationType,
  CadComponentRegistry,
  CaseId,
  Component,
  DrawingTypeId,
  FigureId,
  PdirFigure,
  PdirSemantic,
  Relation,
  SourceContentRef,
} from '@deepseek-ai/dsh-patent-core'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { APPEARANCE_ESCAPE_PLUGINS } from './appearance-escape.ts'
import { ELECTRICAL_MECHANICAL_PLUGINS } from './electrical-mechanical.ts'
import type {
  FigureTypeCompileRequest,
  FigureTypeCompileResult,
} from '../pdir.ts'
import { resolveDrawingType } from '../registry.ts'
import { addSourceRef, PdirCompileError } from './shared.ts'
import { SOFTWARE_SYSTEM_PLUGINS } from './software-system.ts'

/** M1 已登记的全部图型插件。 */
export const PDIR_FIGURE_PLUGINS = [
  ...SOFTWARE_SYSTEM_PLUGINS,
  ...ELECTRICAL_MECHANICAL_PLUGINS,
  ...APPEARANCE_ESCAPE_PLUGINS,
] as const

/** 已登记插件的联合类型。 */
type RegisteredPdirPlugin = (typeof PDIR_FIGURE_PLUGINS)[number]

/** 规范 id 到插件的索引；旧工具名由注册表先解析。 */
const PLUGINS: ReadonlyMap<string, RegisteredPdirPlugin> = new Map(
  PDIR_FIGURE_PLUGINS.map(plugin => [plugin.typeId, plugin]),
)

/** 一张待编译附图的请求。 */
export type PdirFigureCompileRequest = FigureTypeCompileRequest & {
  /** 规范 id 或旧工具名；与输入里的 `figure_type` 不一致时 fail loud。 */
  readonly typeId: DrawingTypeId
}

/** 一次 PDIR-S 编译请求。 */
export type PdirCompileRequest = {
  readonly caseId: CaseId
  readonly applicationType: ApplicationType
  readonly figures: readonly PdirFigureCompileRequest[]
  /** 标号表已提交的分配；`componentId` 必须是清洗后的组件 id。 */
  readonly numerals?: readonly PdirNumeralAssignment[]
  /** 提供时以稳定登记 componentId 编译机械投影图，不按 figureId/下标现造身份。 */
  readonly componentRegistry?: CadComponentRegistry
}

/** 标号表的一条分配；与 `figure/numeral-store.ts` 的 `componentId` 同源。 */
export type PdirNumeralAssignment = {
  readonly componentId: string
  readonly numeral: string
}

/** 案件级合并请求：输入是已经编译好的单图结果。 */
export type PdirAssemblyRequest = {
  readonly caseId: CaseId
  readonly applicationType: ApplicationType
  readonly figures: readonly FigureTypeCompileResult[]
  readonly numerals?: readonly PdirNumeralAssignment[]
}

/**
 * 解析旧工具名或规范 id，返回已登记插件的规范 id。
 * @param typeId - 规范 id 或旧工具名。
 * @returns 已登记插件的规范 id。
 * @throws PdirCompileError 图型未登记或没有编译插件时。
 */
export function resolveDrawingTypeId(typeId: DrawingTypeId): DrawingTypeId {
  return requirePdirPlugin(typeId).typeId
}

/**
 * 取已登记插件；未登记时 fail loud。
 *
 * 注册表解析规范 id；编译插件逐图型登记，未登记插件的图型在这里被拒绝，
 * 而不是退化成空图。
 * @param typeId - 规范 id 或旧工具名。
 * @returns 插件对象。
 * @throws PdirCompileError 图型未登记或没有编译插件时。
 */
export function requirePdirPlugin(typeId: DrawingTypeId): RegisteredPdirPlugin {
  const resolution = resolveDrawingType(typeId)
  if (!resolution.ok) throw new PdirCompileError('invalid-input', resolution.message)
  const plugin = PLUGINS.get(resolution.type.id)
  /* v8 ignore next -- every registered drawing type ships a compile plugin; unknown types fail above. */
  if (plugin === undefined) throw new PdirCompileError('invalid-input', `图型没有登记插件：${typeId}`)
  return plugin
}

/**
 * 校验输入里的 `figure_type`（若给出）与请求的图型一致。
 * @param input - 旧工具输入。
 * @param canonical - 请求解析后的规范 id。
 * @throws PdirCompileError 声明了未知图型或与请求不一致时。
 */
function assertFigureTypeConsistent(input: JsonValue, canonical: DrawingTypeId): void {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return
  const declared = input.figure_type
  if (typeof declared !== 'string') return
  if (resolveDrawingTypeId(declared) !== canonical) {
    throw new PdirCompileError(
      'invalid-input',
      `输入的 figure_type=${declared} 与请求的图型 ${canonical} 不一致`,
    )
  }
}

/**
 * 编译一张附图。
 * @param request - 图身份、图型与旧工具输入。
 * @returns 单图编译结果。
 * @throws PdirCompileError 图型未登记、声明不一致或图型输入非法时。
 */
export function compilePdirFigure(request: PdirFigureCompileRequest): FigureTypeCompileResult {
  const plugin = requirePdirPlugin(request.typeId)
  assertFigureTypeConsistent(request.input, plugin.typeId)
  return plugin.compile(request)
}

/**
 * 编译一组附图并合并为案件级 PDIR-S。
 * @param request - 案件身份、附图请求与可选标号表分配。
 * @returns 案件级 PDIR-S。
 * @throws PdirCompileError 任一图型输入非法或跨图对象不一致时。
 */
export function compilePdir(request: PdirCompileRequest): PdirSemantic {
  const figures = request.figures.map(figure => compilePdirFigure({
    ...figure,
    ...(request.componentRegistry === undefined ? {} : { componentRegistry: request.componentRegistry }),
    ...(request.componentRegistry === undefined || request.numerals === undefined
      ? {}
      : { numeralAssignments: request.numerals }),
  }))
  return assemblePdir({
    caseId: request.caseId,
    applicationType: request.applicationType,
    figures,
    ...(request.numerals === undefined ? {} : { numerals: request.numerals }),
  })
}

/**
 * 把已编译的单图结果合并为案件级 PDIR-S。
 *
 * 组件与关系按 `id` 去重；同 id 的定义必须逐字段一致，否则说明两张图对同一部件
 * 给出了不同语义，编译失败。图只能引用文档中已登记的组件与关系，图内关系的
 * 端点还必须属于该图的组件集合。
 * @param request - 案件身份、单图结果与可选标号表分配。
 * @returns 案件级 PDIR-S。
 * @throws PdirCompileError 图列表为空、图号或图 id 重复、跨图对象冲突、引用缺失、
 *   标号冲突或来源引用摘要冲突时。
 */
export function assemblePdir(request: PdirAssemblyRequest): PdirSemantic {
  if (request.figures.length === 0) {
    throw new PdirCompileError('invalid-input', 'PDIR-S 至少需要一张附图')
  }
  const components = new Map<string, { readonly component: Component; readonly figureId: FigureId }>()
  const relations = new Map<string, { readonly relation: Relation; readonly figureId: FigureId }>()
  const figureIds = new Set<string>()
  const figureNumbers = new Set<number>()
  const figures: PdirFigure[] = []
  for (const result of request.figures) {
    const figure = result.figure
    if (figureIds.has(figure.id)) {
      throw new PdirCompileError('invalid-input', `附图 id 重复：${figure.id}`)
    }
    if (figureNumbers.has(figure.number)) {
      throw new PdirCompileError('invalid-input', `图号重复：${String(figure.number)}`)
    }
    figureIds.add(figure.id)
    figureNumbers.add(figure.number)
    for (const component of result.components) {
      const existing = components.get(component.id)
      if (existing === undefined) {
        components.set(component.id, { component, figureId: figure.id })
        continue
      }
      if (canonicalJson(existing.component) !== canonicalJson(component)) {
        throw new PdirCompileError(
          'invalid-input',
          `组件 ${component.id} 在图 ${existing.figureId} 与 ${figure.id} 的语义不一致`,
        )
      }
    }
    for (const relation of result.relations) {
      const existing = relations.get(relation.id)
      if (existing === undefined) {
        relations.set(relation.id, { relation, figureId: figure.id })
        continue
      }
      if (canonicalJson(existing.relation) !== canonicalJson(relation)) {
        throw new PdirCompileError(
          'invalid-input',
          `关系 ${relation.id} 在图 ${existing.figureId} 与 ${figure.id} 的语义不一致`,
        )
      }
    }
    figures.push(figure)
  }
  for (const { relation } of relations.values()) {
    if (!components.has(relation.source) || !components.has(relation.target)) {
      throw new PdirCompileError(
        'invalid-input',
        `关系 ${relation.id} 的端点未登记为案件组件：${relation.source} → ${relation.target}`,
      )
    }
  }
  for (const figure of figures) {
    for (const id of figure.components) {
      if (!components.has(id)) {
        throw new PdirCompileError('invalid-input', `图 ${figure.id} 引用的组件未登记：${id}`)
      }
    }
    const figureComponents = new Set<string>(figure.components)
    for (const id of figure.relations) {
      const entry = relations.get(id)
      if (entry === undefined) {
        throw new PdirCompileError('invalid-input', `图 ${figure.id} 引用的关系未登记：${id}`)
      }
      const relation = entry.relation
      if (!figureComponents.has(relation.source) || !figureComponents.has(relation.target)) {
        throw new PdirCompileError(
          'invalid-input',
          `图 ${figure.id} 的关系 ${relation.id} 端点不在该图组件集合内：${relation.source} → ${relation.target}`,
        )
      }
    }
  }
  const mergedComponents = applyNumerals(
    [...components.values()].map(entry => entry.component),
    request.numerals ?? [],
  )
  const mergedRelations = [...relations.values()].map(entry => entry.relation)
  return {
    document: {
      version: 1,
      caseId: request.caseId,
      applicationType: request.applicationType,
      components: mergedComponents,
      relations: mergedRelations,
      sources: collectSources(mergedComponents, mergedRelations, request.figures),
    },
    figures,
  }
}

/**
 * 把提交的标号表对齐到案件组件；组件自带的显式标号与表冲突时失败。
 * @param components - 合并后的案件组件。
 * @param assignments - 标号表分配；可能覆盖本编译未包含的其它图组件。
 * @returns 对齐后的组件数组，顺序不变。
 * @throws PdirCompileError 标号为空、同组件分配冲突或与显式标号冲突时。
 */
function applyNumerals(
  components: readonly Component[],
  assignments: readonly PdirNumeralAssignment[],
): readonly Component[] {
  if (assignments.length === 0) return components
  const numerals = new Map<string, string>()
  for (const assignment of assignments) {
    const numeral = assignment.numeral.trim()
    if (numeral === '') {
      throw new PdirCompileError('invalid-input', `标号表的组件 ${assignment.componentId} 标号为空`)
    }
    const existing = numerals.get(assignment.componentId)
    if (existing !== undefined && existing !== numeral) {
      throw new PdirCompileError(
        'invalid-input',
        `标号表对组件 ${assignment.componentId} 给出了冲突标号：${existing} 与 ${numeral}`,
      )
    }
    numerals.set(assignment.componentId, numeral)
  }
  return components.map((component) => {
    const numeral = numerals.get(component.id)
    if (numeral === undefined) return component
    if (component.numeral !== undefined && component.numeral !== numeral) {
      throw new PdirCompileError(
        'invalid-input',
        `组件 ${component.id} 的显式标号 ${component.numeral} 与标号表 ${numeral} 不一致`,
      )
    }
    return { ...component, numeral }
  })
}

/**
 * 收集文档内已带完整摘要的来源引用，按首次出现顺序去重。
 * @param components - 对齐后的案件组件。
 * @param relations - 案件关系。
 * @param figures - 单图编译结果。
 * @returns 去重后的来源列表。
 * @throws PdirCompileError 同一引用出现不同摘要或媒体类型时。
 */
function collectSources(
  components: readonly Component[],
  relations: readonly Relation[],
  figures: readonly FigureTypeCompileResult[],
): readonly SourceContentRef[] {
  const sources = new Map<string, SourceContentRef>()
  const add = (source: SourceContentRef): void => {
    addSourceRef(sources, source, 'invalid-input')
  }
  for (const component of components) {
    for (const evidence of component.evidence) add(evidence.sourceContent)
  }
  for (const relation of relations) {
    for (const evidence of relation.evidence) add(evidence.sourceContent)
  }
  for (const result of figures) {
    for (const view of result.figure.views) {
      if (view.sourceContent !== undefined) add(view.sourceContent)
    }
    const payload = result.figure.payload
    if ('sourceContent' in payload) add(payload.sourceContent)
  }
  return [...sources.values()]
}
