/**
 * M1 图型插件的共享编译步骤：JSON 输入窄化、branded id、组件与关系提升，
 * 以及投影时按 `PdirDocument` 重建旧输入所需的索引。
 *
 * 这里不保存旧输入副本；组件名、标号、关系端点与标签只存在案件级对象里，
 * `projectLegacy()` 必须从这些对象重建旧工具 JSON。
 * @module @deepseek-ai/dsh-patent-tools/figure/pdir/shared
 */

import { brandString } from '@deepseek-ai/dsh-brand'
import { isRecord } from '@deepseek-ai/dsh-value'
import type {
  Annotation,
  AnnotationGroupId,
  AnnotationId,
  Component,
  ComponentId,
  DrawingView,
  FigureId,
  PdirDocument,
  PdirFigure,
  PdirIssue,
  Relation,
  RelationId,
  RelationKind,
  SourceContentRef,
  ViewId,
} from '@deepseek-ai/dsh-patent-core'
import { DotBuildError, sanitizeId } from '../dot-builder.ts'
import { normalizeNumeralInput } from '../primitives/numeral-token.ts'
import type { FigureTypeCompileRequest, FigureTypeCompileResult } from '../pdir.ts'

/** 图型编译失败的代码；调用方按代码映射到工具错误。 */
export type PdirCompileErrorCode = 'invalid-input' | 'invalid-pdir'

/** 图型 payload 编译或投影失败。 */
export class PdirCompileError extends Error {
  /** 失败代码。 */
  readonly code: PdirCompileErrorCode

  /**
   * @param code - 失败代码。
   * @param message - 面向调用方的具体原因。
   */
  constructor(code: PdirCompileErrorCode, message: string) {
    super(message)
    this.name = 'PdirCompileError'
    this.code = code
  }
}

/**
 * 把来源引用登记进去重表；同一 `ref` 的摘要或媒体类型冲突时 fail loud。
 * @param sources - 按 `ref` 索引的去重表。
 * @param source - 待登记来源。
 * @param code - 冲突时的错误分类。
 * @throws PdirCompileError 同一引用出现不同摘要或媒体类型时。
 */
export function addSourceRef(
  sources: Map<string, SourceContentRef>,
  source: SourceContentRef,
  code: PdirCompileErrorCode,
): void {
  const existing = sources.get(source.ref)
  if (existing === undefined) {
    sources.set(source.ref, source)
    return
  }
  if (existing.sha256 !== source.sha256 || existing.mediaType !== source.mediaType) {
    throw new PdirCompileError(code, `来源引用 ${source.ref} 的摘要或媒体类型不一致`)
  }
}

/**
 * 读取数组中的一个对象条目。
 * @param value - 数组条目。
 * @param typeId - 图型 id，用于错误定位。
 * @param what - 条目名称（如「步骤」）。
 * @returns 对象条目。
 * @throws PdirCompileError 条目不是对象时。
 */
export function requireRecord(value: unknown, typeId: string, what: string): Record<string, unknown> {
  if (!isRecord(value)) throw new PdirCompileError('invalid-input', `${typeId} 的${what}必须是对象`)
  return value
}

/**
 * 读取枚举字段。
 * @param value - 原始值。
 * @param allowed - 允许的取值。
 * @param field - 字段名。
 * @param typeId - 图型 id，用于错误定位。
 * @returns 收窄后的枚举值。
 * @throws PdirCompileError 取值不在白名单时。
 */
export function requireEnum<T extends string>(
  value: unknown,
  allowed: readonly T[],
  field: string,
  typeId: string,
): T {
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) {
    throw new PdirCompileError('invalid-input', `${typeId} 的 ${field} 非法：${JSON.stringify(value)}`)
  }
  return value as T
}

/**
 * 读取可选枚举字段。
 * @param value - 原始值。
 * @param allowed - 允许的取值。
 * @param field - 字段名。
 * @param typeId - 图型 id，用于错误定位。
 * @param fallback - 缺省值。
 * @returns 收窄后的枚举值。
 * @throws PdirCompileError 取值不在白名单时。
 */
export function optionalEnum<T extends string>(
  value: unknown,
  allowed: readonly T[],
  field: string,
  typeId: string,
  fallback: T,
): T {
  if (value === undefined) return fallback
  return requireEnum(value, allowed, field, typeId)
}

/**
 * 读取图型输入对象。
 * @param input - 旧工具 JSON。
 * @param typeId - 图型 id，用于错误定位。
 * @returns 输入对象。
 * @throws PdirCompileError 输入不是 JSON 对象时。
 */
export function inputRecord(input: unknown, typeId: string): Record<string, unknown> {
  if (!isRecord(input)) throw new PdirCompileError('invalid-input', `${typeId} 输入必须是 JSON 对象`)
  return input
}

/**
 * 读取必填数组字段。
 * @param record - 图型输入对象。
 * @param field - 字段名。
 * @param typeId - 图型 id，用于错误定位。
 * @returns 字段数组。
 * @throws PdirCompileError 字段缺失或不是数组时。
 */
export function requireArray(record: Record<string, unknown>, field: string, typeId: string): readonly unknown[] {
  const value = record[field]
  if (!Array.isArray(value)) throw new PdirCompileError('invalid-input', `${typeId} 缺少数组字段 ${field}`)
  return value
}

/**
 * 读取可选数组字段；缺失按空数组处理。
 * @param record - 对象。
 * @param field - 字段名。
 * @param typeId - 图型 id，用于错误定位。
 * @returns 字段数组；字段缺失时为空数组。
 * @throws PdirCompileError 字段存在但不是数组时。
 */
export function optionalArray(record: Record<string, unknown>, field: string, typeId: string): readonly unknown[] {
  const value = record[field]
  if (value === undefined) return []
  if (!Array.isArray(value)) throw new PdirCompileError('invalid-input', `${typeId} 的 ${field} 必须是数组`)
  return value
}

/**
 * 读取必填字符串字段（保留原值，空白由下游图型规则处理）。
 * @param record - 对象。
 * @param field - 字段名。
 * @param typeId - 图型 id，用于错误定位。
 * @returns 原始字符串。
 * @throws PdirCompileError 字段缺失或不是字符串时。
 */
export function requireString(record: Record<string, unknown>, field: string, typeId: string): string {
  const value = record[field]
  if (typeof value !== 'string') throw new PdirCompileError('invalid-input', `${typeId} 的 ${field} 必须是字符串`)
  return value
}

/**
 * 读取可选字符串字段。
 * @param record - 对象。
 * @param field - 字段名。
 * @param typeId - 图型 id，用于错误定位。
 * @returns 字段值；缺失时为 undefined。
 * @throws PdirCompileError 字段存在但不是字符串时。
 */
export function optionalString(record: Record<string, unknown>, field: string, typeId: string): string | undefined {
  const value = record[field]
  if (value === undefined) return undefined
  if (typeof value !== 'string') throw new PdirCompileError('invalid-input', `${typeId} 的 ${field} 必须是字符串`)
  return value
}

/**
 * 读取可选正数。
 * @param record - 对象。
 * @param field - 字段名。
 * @param typeId - 图型 id，用于错误定位。
 * @returns 字段值；缺失时为 undefined。
 * @throws PdirCompileError 字段存在但不是正有限数时。
 */
export function optionalPositiveNumber(
  record: Record<string, unknown>,
  field: string,
  typeId: string,
): number | undefined {
  const value = record[field]
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new PdirCompileError('invalid-input', `${typeId} 的 ${field} 必须是正有限数`)
  }
  return value
}

/**
 * 读取可选布尔字段。
 * @param record - 对象。
 * @param field - 字段名。
 * @param typeId - 图型 id，用于错误定位。
 * @returns 字段值；缺失时为 undefined。
 * @throws PdirCompileError 字段存在但不是布尔值时。
 */
export function optionalBoolean(record: Record<string, unknown>, field: string, typeId: string): boolean | undefined {
  const value = record[field]
  if (value === undefined) return undefined
  if (typeof value !== 'boolean') throw new PdirCompileError('invalid-input', `${typeId} 的 ${field} 必须是布尔值`)
  return value
}

/**
 * 读取必填有限数。
 * @param record - 对象。
 * @param field - 字段名。
 * @param typeId - 图型 id，用于错误定位。
 * @returns 字段值。
 * @throws PdirCompileError 字段缺失或不是有限数时。
 */
export function requireNumber(record: Record<string, unknown>, field: string, typeId: string): number {
  const value = record[field]
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new PdirCompileError('invalid-input', `${typeId} 的 ${field} 必须是有限数`)
  }
  return value
}

/**
 * 读取可选有限数。
 * @param record - 对象。
 * @param field - 字段名。
 * @param typeId - 图型 id，用于错误定位。
 * @returns 字段值；缺失时为 undefined。
 * @throws PdirCompileError 字段存在但不是有限数时。
 */
export function optionalNumber(record: Record<string, unknown>, field: string, typeId: string): number | undefined {
  const value = record[field]
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new PdirCompileError('invalid-input', `${typeId} 的 ${field} 必须是有限数`)
  }
  return value
}

/**
 * 读取必填整数。
 * @param record - 对象。
 * @param field - 字段名。
 * @param typeId - 图型 id，用于错误定位。
 * @returns 字段值。
 * @throws PdirCompileError 字段缺失、不是有限数或不是整数时。
 */
export function requireInteger(record: Record<string, unknown>, field: string, typeId: string): number {
  const value = requireNumber(record, field, typeId)
  if (!Number.isInteger(value)) throw new PdirCompileError('invalid-input', `${typeId} 的 ${field} 必须是整数`)
  return value
}

/**
 * 读取必填正数。
 * @param record - 对象。
 * @param field - 字段名。
 * @param typeId - 图型 id，用于错误定位。
 * @returns 字段值。
 * @throws PdirCompileError 字段缺失、不是有限数或不为正时。
 */
export function requirePositiveNumber(record: Record<string, unknown>, field: string, typeId: string): number {
  const value = requireNumber(record, field, typeId)
  if (value <= 0) throw new PdirCompileError('invalid-input', `${typeId} 的 ${field} 必须是正数`)
  return value
}

/**
 * 读取可选整数。
 * @param record - 对象。
 * @param field - 字段名。
 * @param typeId - 图型 id，用于错误定位。
 * @returns 字段值；缺失时为 undefined。
 * @throws PdirCompileError 字段存在但不是整数时。
 */
export function optionalInteger(record: Record<string, unknown>, field: string, typeId: string): number | undefined {
  const value = optionalNumber(record, field, typeId)
  if (value === undefined) return undefined
  if (!Number.isInteger(value)) throw new PdirCompileError('invalid-input', `${typeId} 的 ${field} 必须是整数`)
  return value
}

/**
 * 读取可选整数并校验下界（含）。
 * @param record - 对象。
 * @param field - 字段名。
 * @param min - 允许的最小值。
 * @param typeId - 图型 id，用于错误定位。
 * @returns 字段值；缺失时为 undefined。
 * @throws PdirCompileError 字段存在但不是整数或小于下界时。
 */
export function optionalIntegerAtLeast(
  record: Record<string, unknown>,
  field: string,
  min: number,
  typeId: string,
): number | undefined {
  const value = optionalInteger(record, field, typeId)
  if (value !== undefined && value < min) {
    throw new PdirCompileError('invalid-input', `${typeId} 的 ${field} 不能小于 ${String(min)}`)
  }
  return value
}

/**
 * 读取可选整数并校验闭区间范围；边界与 payload schema 同源。
 * @param record - 对象。
 * @param field - 字段名。
 * @param min - 允许的最小值。
 * @param max - 允许的最大值。
 * @param typeId - 图型 id，用于错误定位。
 * @returns 字段值；缺失时为 undefined。
 * @throws PdirCompileError 字段存在但不是整数或超出范围时。
 */
export function optionalIntegerInRange(
  record: Record<string, unknown>,
  field: string,
  min: number,
  max: number,
  typeId: string,
): number | undefined {
  const value = optionalInteger(record, field, typeId)
  if (value !== undefined && (value < min || value > max)) {
    throw new PdirCompileError('invalid-input', `${typeId} 的 ${field} 必须在 ${String(min)}–${String(max)} 之间`)
  }
  return value
}

/**
 * 读取图面毫米坐标点。
 * @param value - 原始值。
 * @param typeId - 图型 id，用于错误定位。
 * @param what - 点名称（如「引线标号落点」）。
 * @returns 两个有限数的只读元组。
 * @throws PdirCompileError 不是两个有限数时。
 */
export function readPoint(value: unknown, typeId: string, what: string): readonly [number, number] {
  if (!Array.isArray(value) || value.length !== 2) {
    throw new PdirCompileError('invalid-input', `${typeId} 的${what}必须是两个有限数`)
  }
  const x: unknown = value[0]
  const y: unknown = value[1]
  if (typeof x !== 'number' || !Number.isFinite(x) || typeof y !== 'number' || !Number.isFinite(y)) {
    throw new PdirCompileError('invalid-input', `${typeId} 的${what}必须是两个有限数`)
  }
  return [x, y]
}

/**
 * 读取可选的图面毫米坐标点。
 * @param value - 原始值。
 * @param typeId - 图型 id，用于错误定位。
 * @param what - 点名称。
 * @returns 两个有限数的只读元组；缺失时为 undefined。
 * @throws PdirCompileError 存在但不是两个有限数时。
 */
export function optionalPoint(
  value: unknown,
  typeId: string,
  what: string,
): readonly [number, number] | undefined {
  return value === undefined ? undefined : readPoint(value, typeId, what)
}

/**
 * 读取定长数值向量（模型 3D 坐标与尺寸）。
 * @param value - 原始值。
 * @param length - 期望的元素个数。
 * @param typeId - 图型 id，用于错误定位。
 * @param what - 向量名称。
 * @returns 只读有限数数组。
 * @throws PdirCompileError 元素个数不符或含非有限数时。
 */
export function readVector(value: unknown, length: number, typeId: string, what: string): readonly number[] {
  if (!Array.isArray(value) || value.length !== length) {
    throw new PdirCompileError('invalid-input', `${typeId} 的${what}必须是 ${String(length)} 个有限数`)
  }
  const entries: number[] = []
  for (const entry of value) {
    if (typeof entry !== 'number' || !Number.isFinite(entry)) {
      throw new PdirCompileError('invalid-input', `${typeId} 的${what}必须是 ${String(length)} 个有限数`)
    }
    entries.push(entry)
  }
  return entries
}

/**
 * 读取可选的定长数值向量。
 * @param value - 原始值。
 * @param length - 期望的元素个数。
 * @param typeId - 图型 id，用于错误定位。
 * @param what - 向量名称。
 * @returns 只读有限数数组；缺失时为 undefined。
 * @throws PdirCompileError 存在但格式不符时。
 */
export function optionalVector(
  value: unknown,
  length: number,
  typeId: string,
  what: string,
): readonly number[] | undefined {
  return value === undefined ? undefined : readVector(value, length, typeId, what)
}

/**
 * 读取输入里的显式标号；键按 DOT id 规范化，值按生成侧标号词法归一。
 * @param record - 图型输入对象。
 * @param typeId - 图型 id，用于错误定位。
 * @returns 规范化 id 到标号的映射；未给出时为空。
 * @throws PdirCompileError 值不是字符串或数字、标号为空、标号不满足生成侧词法、或 id 不合法时。
 */
export function readExplicitNumerals(record: Record<string, unknown>, typeId: string): ReadonlyMap<string, string> {
  const raw = record.numerals
  if (raw === undefined) return new Map()
  if (!isRecord(raw)) throw new PdirCompileError('invalid-input', `${typeId} 的 numerals 必须是对象`)
  const numerals = new Map<string, string>()
  for (const [rawId, value] of Object.entries(raw)) {
    if (typeof value !== 'string' && typeof value !== 'number') {
      throw new PdirCompileError('invalid-input', `${typeId} 的 numerals["${rawId}"] 必须是标号字符串或数字`)
    }
    const numeral = normalizeNumeralInput(value)
    if (numeral === undefined) {
      throw new PdirCompileError(
        'invalid-input',
        `${typeId} 的 numerals["${rawId}"] 以数字开头时必须是 1–4 位纯数字：`
        + '附图标记只写纯数字，字母后缀、连字符与括号都不进图面',
      )
    }
    if (numeral === '') throw new PdirCompileError('invalid-input', `${typeId} 的 numerals["${rawId}"] 不能为空`)
    numerals.set(sanitizedId(rawId, typeId), numeral)
  }
  return numerals
}

/**
 * 规范化组件 id。
 * @param rawId - 旧输入里的 id。
 * @param typeId - 图型 id，用于错误定位。
 * @returns 品牌化组件 id。
 * @throws PdirCompileError 规范化后为空时。
 */
export function componentId(rawId: string, typeId: string): ComponentId {
  return brandString<ComponentId>(sanitizedId(rawId, typeId))
}

/**
 * 规范化 DOT id；把 `DotBuildError` 转成图型编译错误。
 * @param rawId - 旧输入里的 id。
 * @param typeId - 图型 id，用于错误定位。
 * @returns 清理后的 id。
 * @throws PdirCompileError 清理后为空时。
 */
export function sanitizedId(rawId: string, typeId: string): string {
  try {
    return sanitizeId(rawId)
  } catch (error) {
    /* v8 ignore next 2 -- sanitizeId 只抛 DotBuildError；保留 rethrow 防止不变量漂移。 */
    if (!(error instanceof DotBuildError)) throw error
    throw new PdirCompileError('invalid-input', `${typeId} 的组件 id 不合法：${JSON.stringify(rawId)}`)
  }
}

/** 提升为案件级组件前的逐节点输入。 */
export type ComponentInput = {
  readonly id: string
  readonly name: string
  readonly kind: Component['kind']
  readonly parent?: string
}

/**
 * 把图型节点提升为案件级组件，并挂上显式标号。
 * @param inputs - 按图面顺序给出的节点。
 * @param numerals - 规范化 id 到标号的映射。
 * @param typeId - 图型 id，用于错误定位。
 * @returns 组件对象与按图面顺序的 branded id。
 * @throws PdirCompileError id 重复或父节点 id 不合法时。
 */
export function buildComponents(
  inputs: readonly ComponentInput[],
  numerals: ReadonlyMap<string, string>,
  typeId: string,
): { readonly components: readonly Component[]; readonly ids: readonly ComponentId[] } {
  const seen = new Set<string>()
  const components: Component[] = []
  const ids: ComponentId[] = []
  for (const input of inputs) {
    const cleaned = sanitizedId(input.id, typeId)
    if (seen.has(cleaned)) {
      throw new PdirCompileError('invalid-input', `${typeId} 的组件 id 重复（经 DOT 规范化后）：${input.id}`)
    }
    seen.add(cleaned)
    const id = brandString<ComponentId>(cleaned)
    const numeral = numerals.get(cleaned)
    const parent = input.parent === undefined ? undefined : componentId(input.parent, typeId)
    components.push({
      id,
      name: input.name,
      kind: input.kind,
      evidence: [],
      ...(numeral === undefined ? {} : { numeral }),
      ...(parent === undefined ? {} : { parent }),
    })
    ids.push(id)
  }
  return { components, ids }
}

/** 提升为案件级关系前的逐边输入。 */
export type RelationInput = {
  readonly source: string
  readonly target: string
  readonly kind: RelationKind
  readonly label?: string
  /** 关系方向；缺省 `directed`，电气连线等无向关系显式给 `undirected`。 */
  readonly direction?: Relation['direction']
}

/**
 * 把图型边提升为案件级关系。
 * @param figureId - 本图 id，用于生成稳定的关系 id。
 * @param inputs - 按图面顺序给出的边。
 * @param known - 本图组件 id 集合（规范化后）。
 * @param typeId - 图型 id，用于错误定位。
 * @returns 关系对象与按图面顺序的 branded id。
 * @throws PdirCompileError 端点不存在或关系 id 冲突时。
 */
export function buildRelations(
  figureId: FigureId,
  inputs: readonly RelationInput[],
  known: ReadonlySet<string>,
  typeId: string,
): { readonly relations: readonly Relation[]; readonly ids: readonly RelationId[] } {
  const relations: Relation[] = []
  const ids: RelationId[] = []
  inputs.forEach((input, index) => {
    const source = sanitizedId(input.source, typeId)
    const target = sanitizedId(input.target, typeId)
    if (!known.has(source)) throw new PdirCompileError('invalid-input', `${typeId} 的关系起点不存在：${input.source}`)
    if (!known.has(target)) throw new PdirCompileError('invalid-input', `${typeId} 的关系终点不存在：${input.target}`)
    const id = brandString<RelationId>(`rel:${figureId}:${String(index)}`)
    relations.push({
      id,
      source: brandString<ComponentId>(source),
      target: brandString<ComponentId>(target),
      kind: input.kind,
      direction: input.direction ?? 'directed',
      evidence: [],
      ...(input.label === undefined ? {} : { label: input.label }),
    })
    ids.push(id)
  })
  return { relations, ids }
}

/**
 * 为影子图建立视图：当前一个主视图，名称来自 `view_name` 或图型名。
 * @param figureId - 本图 id。
 * @param name - 视图名；空白时调用方已替换为图型名。
 * @returns 视图对象。
 */
export function primaryView(figureId: FigureId, name: string): DrawingView {
  return {
    id: brandString<ViewId>(`view:${figureId}`),
    kind: 'primary',
    name,
    evidence: [],
    projection: 'first-angle',
  }
}

/**
 * 读取视图名；省略或空白时用图型中文名。
 * @param record - 图型输入对象。
 * @param fallback - 图型中文名。
 * @param typeId - 图型 id，用于错误定位。
 * @returns 去掉首尾空白的视图名。
 */
export function viewName(record: Record<string, unknown>, fallback: string, typeId: string): string {
  const raw = optionalString(record, 'view_name', typeId)
  return raw === undefined || raw.trim() === '' ? fallback : raw.trim()
}

/**
 * 显式视图名产生的 `view-name` 注解；省略或空白时不产生。
 *
 * 投影据此决定是否回写旧输入的 `view_name`：显式名称会让直绘图型在绘图区上方
 * 额外画一行视图名，缺省名称不画。
 * @param figureId - 本图 id，也是主视图 id 的来源。
 * @param record - 图型输入对象。
 * @param typeId - 图型 id，用于错误定位。
 * @returns 零条或一条视图名注解。
 * @throws PdirCompileError `view_name` 存在但不是字符串时。
 */
export function viewAnnotations(
  figureId: FigureId,
  record: Record<string, unknown>,
  typeId: string,
): readonly Annotation[] {
  const name = optionalString(record, 'view_name', typeId)?.trim()
  if (name === undefined || name === '') return []
  const viewId = brandString<ViewId>(`view:${figureId}`)
  // 每个视图的视图名标注各自成组；固定 id 会让第二个视图的补丁与第一个同 id。
  return [{
    id: brandString<AnnotationId>(`annotation:${figureId}:view-name:${viewId}`),
    groupId: brandString<AnnotationGroupId>(`annotation-group:${figureId}:view-name:${viewId}`),
    kind: 'view-name',
    target: { kind: 'view', viewId },
    text: name,
    evidence: [],
  }]
}

/**
 * 影子编译阶段的证据缺口说明；M2 接入逐对象证据后由真实评估替换。
 * @param figureId - 本图 id。
 * @returns 一条 advisory 级别的 `not-assessed` 事项。
 */
export function evidenceIssue(figureId: FigureId): PdirIssue {
  return {
    code: 'not-assessed',
    message: '本图未接入逐对象来源证据，evidence 为空。',
    severity: 'advisory',
    figureId,
  }
}

/**
 * 建立组件索引。
 * @param document - 案件级 PDIR 文档。
 * @returns 组件 id 到对象的只读映射。
 */
export function componentIndex(document: PdirDocument): ReadonlyMap<string, Component> {
  return new Map(document.components.map(component => [component.id, component]))
}

/**
 * 建立关系索引。
 * @param document - 案件级 PDIR 文档。
 * @returns 关系 id 到对象的只读映射。
 */
export function relationIndex(document: PdirDocument): ReadonlyMap<string, Relation> {
  return new Map(document.relations.map(relation => [relation.id, relation]))
}

/**
 * 投影时取出被引用的组件；缺失即 PDIR 不一致。
 * @param index - 组件索引。
 * @param id - 被引用的组件 id。
 * @param typeId - 图型 id，用于错误定位。
 * @returns 组件对象。
 * @throws PdirCompileError 组件未登记时。
 */
export function requireComponent(index: ReadonlyMap<string, Component>, id: ComponentId, typeId: string): Component {
  const component = index.get(id)
  if (component === undefined) throw new PdirCompileError('invalid-pdir', `${typeId} 引用的组件未登记：${id}`)
  return component
}

/**
 * 投影时取出被引用的关系；缺失即 PDIR 不一致。
 * @param index - 关系索引。
 * @param id - 被引用的关系 id。
 * @param typeId - 图型 id，用于错误定位。
 * @returns 关系对象。
 * @throws PdirCompileError 关系未登记时。
 */
export function requireRelation(index: ReadonlyMap<string, Relation>, id: RelationId, typeId: string): Relation {
  const relation = index.get(id)
  if (relation === undefined) throw new PdirCompileError('invalid-pdir', `${typeId} 引用的关系未登记：${id}`)
  return relation
}

/**
 * 建立影子图节点。
 * @param args - 身份、类型、组件/关系顺序、payload、注释与事项。
 * @returns PDIR-S 图节点。
 */
export function buildFigure(args: {
  readonly figureId: FigureId
  readonly figureNumber: number
  readonly typeId: string
  readonly view: DrawingView
  /** 多视图图型的完整视图列表；缺省为单个主视图。 */
  readonly views?: readonly DrawingView[]
  readonly componentIds: readonly ComponentId[]
  readonly relationIds: readonly RelationId[]
  readonly payload: PdirFigure['payload']
  readonly annotations?: readonly Annotation[]
  readonly issues: readonly PdirIssue[]
}): PdirFigure {
  return {
    id: args.figureId,
    number: args.figureNumber,
    typeId: args.typeId,
    views: args.views ?? [args.view],
    components: args.componentIds,
    relations: args.relationIds,
    payload: args.payload,
    annotations: args.annotations ?? [],
    constraints: [],
    issues: args.issues,
  }
}

/**
 * 用一次编译请求装配影子图节点、提升对象与事项。
 * @param request - 编译请求，提供图 id 与图号。
 * @param args - 图型、视图、组件/关系、payload、注释与提升对象。
 * @returns 编译结果。
 */
export function compileFigureResult(
  request: FigureTypeCompileRequest,
  args: {
    readonly typeId: string
    readonly view: DrawingView
    readonly views?: readonly DrawingView[]
    readonly componentIds: readonly ComponentId[]
    readonly relationIds: readonly RelationId[]
    readonly payload: PdirFigure['payload']
    readonly annotations?: readonly Annotation[]
    readonly components: readonly Component[]
    readonly relations: readonly Relation[]
  },
): FigureTypeCompileResult {
  const issues = [evidenceIssue(request.figureId)]
  return {
    figure: buildFigure({
      figureId: request.figureId,
      figureNumber: request.figureNumber,
      typeId: args.typeId,
      view: args.view,
      ...(args.views === undefined ? {} : { views: args.views }),
      componentIds: args.componentIds,
      relationIds: args.relationIds,
      payload: args.payload,
      ...(args.annotations === undefined ? {} : { annotations: args.annotations }),
      issues,
    }),
    components: args.components,
    relations: args.relations,
    issues,
  }
}
