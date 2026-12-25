/**
 * `patent-tools` 的 PDIR 入口：重导出 `patent-core` 的纯类型，并冻结图型插件的
 * 编译、投影与载荷 schema 槽位。
 *
 * 本模块不包含运行时行为：实际上图型插件在 M1 登记实现。把槽位放在工具层，
 * 是为了让渲染器实现与坐标解析留在本包，而案件级数据契约留在 `patent-core`。
 * @module @deepseek-ai/dsh-patent-tools/figure/pdir
 */

import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type {
  CadComponentRegistry,
  Component,
  DrawingTypeId,
  FigureId,
  PdirDocument,
  PdirFigure,
  PdirIssue,
  Relation,
} from '@deepseek-ai/dsh-patent-core'

export type * from '@deepseek-ai/dsh-patent-core'

/**
 * 一个图型载荷的 JSON Schema。
 *
 * Schema 本身是运行期数据，但它的类型在 P0 冻结；M1 的图型插件按本类型登记，
 * 校验器读取同一份 schema，避免 TypeScript 类型与 JSON 边界各写一套。
 */
export type FigureTypePayloadSchema = Readonly<Record<string, JsonValue>>

/**
 * 逐图型 JSON Schema 的合并扩展点；与 `FigureTypePayloadMap` 同步登记。
 *
 * 未登记的图型解析为 `never`，注册表必须 fail loud，不能退回任意 JSON。
 */
export interface FigureTypePayloadSchemaMap {
  /** 原始 DOT 的 opaque 载荷 schema。 */
  'dot.raw': FigureTypePayloadSchema
  /** 内置模板的 opaque 载荷 schema。 */
  'template.generic': FigureTypePayloadSchema
}

/** 指定图型的载荷 schema；未注册的图型为 `never`。 */
export type FigureTypePayloadSchemaFor<T extends DrawingTypeId> = T extends keyof FigureTypePayloadSchemaMap
  ? FigureTypePayloadSchemaMap[T]
  : never

/** 图型编译请求：调用方已分配附图身份，输入是该图型的旧工具 JSON。 */
export type FigureTypeCompileRequest = {
  readonly figureId: FigureId
  readonly figureNumber: number
  readonly input: JsonValue
  /** 提供时按稳定登记身份编译机械图；缺省保持旧 `figureId + 下标` 规则。 */
  readonly componentRegistry?: CadComponentRegistry
  /** 登记 `componentId` 到当前标号的独立分配；给出登记时用于关联 callout。 */
  readonly numeralAssignments?: readonly { readonly componentId: string; readonly numeral: string }[]
  /** 宿主已绑定单一作者派生状态；允许装配图用一份组合导出模型表达整个状态。 */
  readonly cadStateBound?: boolean
}

/** 图型编译结果：图节点、提升到案件级的组件与关系，以及本次编译发现的事项。 */
export type FigureTypeCompileResult = {
  readonly figure: PdirFigure
  /** 本图涉及的案件级组件；同一 `id` 跨图必须是同一个对象。 */
  readonly components: readonly Component[]
  /** 本图涉及的案件级关系；`figure.relations` 给出图内顺序。 */
  readonly relations: readonly Relation[]
  /** 与 `figure.issues` 相同；保留顶层字段便于 `compile(input)` 汇总。 */
  readonly issues: readonly PdirIssue[]
}

/** 把一个图型的旧工具输入无损编译成 PDIR-S 图节点。 */
export type FigureTypeCompiler = (request: FigureTypeCompileRequest) => FigureTypeCompileResult

/** 把 PDIR-S 图节点投影回该图型的旧工具输入，供 legacy 通路逐字节回放。 */
export type FigureTypeLegacyProjector = (figure: PdirFigure, document: PdirDocument) => JsonValue

/** 一个图型插件在注册表中登记的纯类型槽位。 */
export type FigureTypePlugin<T extends DrawingTypeId> = {
  readonly typeId: T
  /** 载荷契约版本；与 `FigureTypePayloadMap` 条目的 `version` 同步。 */
  readonly version: number
  readonly payloadSchema: FigureTypePayloadSchemaFor<T>
  readonly compile: FigureTypeCompiler
  readonly projectLegacy: FigureTypeLegacyProjector
  /**
   * Escape hatch 标记：原始 DOT 与内置模板只允许旧通路投影，新案 `resolve()`
   * 不得返回这些图型。
   */
  readonly escapeHatch?: true
}
