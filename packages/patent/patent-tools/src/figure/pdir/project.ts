/**
 * PDIR-S 到旧工具 JSON 的投影：图型插件重建图型载荷，本模块补齐图号、视图名、
 * 标号表与覆盖矩阵登记的还原字段。
 *
 * 投影只从 `PdirFigure` 与 `PdirDocument` 读取语义；`restore` 只接受矩阵标为
 * `restored:` 的工具级字段，图型载荷字段由插件重建，不能从旧输入旁路。
 * @module @deepseek-ai/dsh-patent-tools/figure/pdir/project
 */

import type { PdirDocument, PdirFigure } from '@deepseek-ai/dsh-patent-core'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { requirePdirPlugin } from './compile.ts'
import { componentIndex, PdirCompileError } from './shared.ts'

/**
 * 旧工具通路的非语义还原字段。
 *
 * 多数是覆盖矩阵的 `restored:` 项；`caption`、`leader_lines` 与 `target_office`
 * 在影子阶段尚无 PDIR 载体（分别待成文批注、渲染期引线与 artifact 体例落点），
 * 先按还原字段回放旧通路。图型载荷、图号、视图名与标号表不在此集合内：它们
 * 必须由 PDIR 重建。
 */
export const LEGACY_RESTORED_FIELDS: ReadonlySet<string> = new Set([
  'abstract_figure',
  'caption',
  'caption_gap_mm',
  'dpi',
  'engine',
  'export_dxf',
  'figure_count',
  'figure_family',
  'filename',
  'fit_to_page',
  'format',
  'invention_name',
  'leader_lines',
  'margin',
  'numeral_start',
  'numeral_step',
  'orient',
  'page_size',
  'persist_index',
  'require_cutting_marks',
  'require_explicit_hatch',
  'reuse',
  'rotate_deg',
  'sheet_font_mm',
  'sheet_index',
  'sheet_number',
  'sheet_total',
  'style',
  'target_office',
])

/** 旧工具通路的还原字段集合；值来自调用参数、部署配置或旧输入的无损副本。 */
export type PdirLegacyRestore = Readonly<Record<string, JsonValue>>

/** 只有这些图型把 `view_name` 当作图级视图名；结构与外观从视图本身取名称。 */
const VIEW_NAME_TYPES: ReadonlySet<string> = new Set([
  'dot.raw',
  'electrical.circuit',
  'mechanical.plot',
  'mechanical.section',
  'software.flow',
  'software.sequence',
  'software.state',
  'system.block',
  'system.hierarchy',
  'template.generic',
])

/**
 * 把一张 PDIR-S 图节点投影为该图型的旧工具 JSON 片段。
 *
 * 返回对象含 `figure_type` 与图型载荷；图号、视图名、标号表与还原字段由
 * {@link projectPdirInput} 合并。
 * @param figure - PDIR-S 图节点。
 * @param document - 该图引用的案件文档。
 * @returns 旧工具输入片段。
 * @throws PdirCompileError PDIR 与载荷不一致时。
 */
export function projectPdirFigure(figure: PdirFigure, document: PdirDocument): JsonValue {
  return requirePdirPlugin(figure.typeId).projectLegacy(figure, document)
}

/**
 * 从案件文档读出本图组件的显式标号。
 * @param figure - PDIR-S 图节点。
 * @param document - 该图引用的案件文档。
 * @returns 组件 id 到标号的映射；没有显式标号时为空对象。
 * @throws PdirCompileError 图引用的组件未登记时。
 */
export function projectPdirNumerals(
  figure: PdirFigure,
  document: PdirDocument,
): Readonly<Record<string, string>> {
  const components = componentIndex(document)
  const numerals: Record<string, string> = {}
  for (const id of figure.components) {
    const component = components.get(id)
    /* v8 ignore next 3 -- 图型投影先按同一文档校验组件；保留防御分支防止投影顺序漂移。 */
    if (component === undefined) {
      throw new PdirCompileError('invalid-pdir', `图 ${figure.id} 引用的组件未登记：${id}`)
    }
    if (component.numeral !== undefined) numerals[String(id)] = component.numeral
  }
  return numerals
}

/**
 * 把一张 PDIR-S 图节点投影为可交给旧生成工具的完整输入。
 * @param figure - PDIR-S 图节点。
 * @param document - 该图引用的案件文档。
 * @param restore - 覆盖矩阵登记的非语义还原字段；缺省不补。
 * @returns 旧工具输入。
 * @throws PdirCompileError 还原字段不在白名单、PDIR 与载荷不一致或图引用未登记组件时。
 */
export function projectPdirInput(
  figure: PdirFigure,
  document: PdirDocument,
  restore: PdirLegacyRestore = {},
): JsonValue {
  const body = jsonRecord(projectPdirFigure(figure, document), figure.typeId)
  return {
    ...restoreFields(restore),
    ...body,
    ...figureFields(figure, document),
  }
}

/**
 * 校验还原字段并复制为可合并对象。
 * @param restore - 调用方给出的还原字段。
 * @returns 只含白名单字段的对象。
 * @throws PdirCompileError 出现图型载荷或图级语义字段时。
 */
function restoreFields(restore: PdirLegacyRestore): Record<string, JsonValue> {
  const fields: Record<string, JsonValue> = {}
  for (const [key, value] of Object.entries(restore)) {
    if (!LEGACY_RESTORED_FIELDS.has(key)) {
      throw new PdirCompileError(
        'invalid-pdir',
        `还原字段 ${key} 不属于覆盖矩阵的 restored: 项；图型载荷必须从 PDIR 投影`,
      )
    }
    fields[key] = value
  }
  return fields
}

/**
 * 生成图号、视图名与标号表。
 * @param figure - PDIR-S 图节点。
 * @param document - 该图引用的案件文档。
 * @returns 图级字段。
 */
function figureFields(figure: PdirFigure, document: PdirDocument): Record<string, JsonValue> {
  const fields: Record<string, JsonValue> = { figure_number: figure.number }
  if (VIEW_NAME_TYPES.has(figure.typeId) && hasViewNameAnnotation(figure)) {
    const view = figure.views[0]
    if (view?.name !== undefined) fields.view_name = view.name
  }
  if (figure.typeId !== 'mechanical.structure' && figure.typeId !== 'mechanical.assembly') {
    const numerals = projectPdirNumerals(figure, document)
    if (Object.keys(numerals).length > 0) fields.numerals = numerals
  }
  return fields
}

/**
 * 判断图是否有显式视图名注解。
 * @param figure - PDIR-S 图节点。
 * @returns 存在 `view-name` 注解时为 true。
 */
function hasViewNameAnnotation(figure: PdirFigure): boolean {
  return figure.annotations.some(annotation => annotation.kind === 'view-name')
}

/**
 * 把 JSON 值收窄为对象。
 * @param value - 插件投影结果。
 * @param typeId - 图型 id，用于错误定位。
 * @returns JSON 对象。
 * @throws PdirCompileError 投影结果不是对象时。
 */
function jsonRecord(value: JsonValue, typeId: string): Record<string, JsonValue> {
  /* v8 ignore next 3 -- 已登记插件的 projectLegacy 都返回对象；保留防御分支防止插件漂移。 */
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new PdirCompileError('invalid-pdir', `${typeId} 的投影结果不是 JSON 对象`)
  }
  return value
}
