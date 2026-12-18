/**
 * 附图规划：图号、图型、表达目的、依据与排除项。
 *
 * `FigurePlan` 是规划审批的唯一对象。`planDigest` 对排除 `planDigest` 与
 * `approvalReceiptRef` 的 canonical JSON 计算，因此把审批引用写回规划不会改变
 * 摘要。规划只回答“画哪几幅、每幅表达什么、为什么没画其它候选”，不含部件、
 * 关系或标注的语义结论；`figure-plan` receipt 不能替代 `figure-semantic`。
 * @module @deepseek-ai/dsh-patent-tools/figure/plan
 */

import { brandString } from '@deepseek-ai/dsh-brand'
import { contentDigest } from '@deepseek-ai/dsh-patent-core'
import type {
  ApplicationType,
  CaseId,
  ComponentId,
  DrawingTypeId,
  DrawingView,
  FigureContentKind,
  FigureSourceKind,
} from '@deepseek-ai/dsh-patent-core'
import {
  isApplicationType,
  isFigureContentKind,
  isFigureSourceKind,
  resolveDrawingType,
} from './registry.ts'

/** 单幅图的规划视图。 */
export type FigurePlanView = {
  /** 视图种类；与 PDIR 的 `DrawingView.kind` 同一词表。 */
  readonly kind: DrawingView['kind']
  /** 视图名称；省略时由渲染层按图型决定。 */
  readonly name?: string
}

/** 一幅图的规划内容。 */
export type FigurePlanItem = {
  /** 案件内唯一的图号；从 1 起。 */
  readonly figureNumber: number
  /** 规范图型 id；旧工具名在规划中不接受。 */
  readonly typeId: DrawingTypeId
  /** 表达目的，一句；直接作为附图说明的文本来源。 */
  readonly purpose: string
  /** 显式内容类别；缺省由图型推导，不能把性能图改写成结构图。 */
  readonly content?: FigureContentKind
  /** 图面来源；位图容器不等同照片。 */
  readonly source?: FigureSourceKind
  /** 本图引用的案件级组件。 */
  readonly components: readonly ComponentId[]
  /** 本图包含的视图；至少一项。 */
  readonly views: readonly FigurePlanView[]
  /** 为什么需要这一幅；供人工复核。 */
  readonly rationale: string
}

/** 一个被排除的候选图型与可读理由。 */
export type FigurePlanExclusion = {
  /** 规范图型 id。 */
  readonly typeId: DrawingTypeId
  /** 排除理由；空值不接受。 */
  readonly reason: string
}

/** 待签发的规划内容；摘要由 {@link figurePlanDigest} 计算。 */
export type FigurePlanDraft = {
  readonly version: 1
  readonly caseId: CaseId
  readonly applicationType: ApplicationType
  readonly items: readonly FigurePlanItem[]
  readonly excluded: readonly FigurePlanExclusion[]
}

/** 已签发的规划；`planDigest` 与内容一致，可选审批引用。 */
export type FigurePlan = FigurePlanDraft & {
  /** 对排除 `planDigest` 与 `approvalReceiptRef` 的 canonical 规划计算。 */
  readonly planDigest: string
  /** 覆盖同一 `caseId + planDigest` 的 `figure-plan` receipt。 */
  readonly approvalReceiptRef?: string
}

/** 规划内容不可用。 */
export type FigurePlanErrorCode =
  | 'shape-invalid'
  | 'empty-plan'
  | 'invalid-item'
  | 'invalid-exclusion'
  | 'digest-mismatch'

/** 规划 JSON 或摘要不符合契约。 */
export class FigurePlanError extends Error {
  /** 稳定错误分类。 */
  readonly code: FigurePlanErrorCode

  /**
   * @param code - 稳定错误分类。
   * @param message - 面向调用方的具体原因。
   */
  constructor(code: FigurePlanErrorCode, message: string) {
    super(message)
    this.name = 'FigurePlanError'
    this.code = code
  }
}

/** 完整摘要格式；与审批 receipt 的校验一致。 */
const SHA256_PATTERN = /^[0-9a-f]{64}$/

/** 可信存储中的审批信封引用语法。 */
const RECEIPT_REF_PATTERN = /^figure_review@[0-9a-f]{64}$/

/** 视图种类词表；与 `DrawingView.kind` 保持一致。 */
const VIEW_KINDS: ReadonlySet<string> = new Set<DrawingView['kind']>([
  'primary',
  'section',
  'detail',
  'auxiliary',
  'state',
])

/** 待审批规划的顶层字段。 */
const DRAFT_KEYS: ReadonlySet<string> = new Set(['version', 'caseId', 'applicationType', 'items', 'excluded'])

/** 已签发规划的顶层字段。 */
const STORED_KEYS: ReadonlySet<string> = new Set([...DRAFT_KEYS, 'planDigest', 'approvalReceiptRef'])

/** 单个规划项的字段。 */
const ITEM_KEYS: ReadonlySet<string> = new Set([
  'figureNumber',
  'typeId',
  'purpose',
  'content',
  'source',
  'components',
  'views',
  'rationale',
])

/** 单个视图字段。 */
const VIEW_KEYS: ReadonlySet<string> = new Set(['kind', 'name'])

/** 单个排除项的字段。 */
const EXCLUSION_KEYS: ReadonlySet<string> = new Set(['typeId', 'reason'])

/**
 * 计算规划的 `planDigest`。
 *
 * 摘要排除 `planDigest` 自身与 `approvalReceiptRef`：前者避免自引用，后者使
 * 审批引用可以写回规划而不改变被审批的内容。
 * @param plan - 待摘要的规划或规划草稿。
 * @returns 64 位十六进制摘要。
 * @throws CanonicalJsonError 规划含 JSON 不可表示的值。
 */
export function figurePlanDigest(plan: FigurePlanDraft | FigurePlan): string {
  return contentDigest(plan, { exclude: ['planDigest', 'approvalReceiptRef'] })
}

/**
 * 校验并签发一份规划：补齐 `planDigest`，不写入审批引用。
 * @param draft - 待签发的规划内容。
 * @returns 带一致 `planDigest` 的规划。
 * @throws FigurePlanError 字段、图型、目的、视图、排除项或理由不合法。
 */
export function createFigurePlan(draft: FigurePlanDraft): FigurePlan {
  const validated = readFigurePlanDraft(draft)
  return { ...validated, planDigest: figurePlanDigest(validated) }
}

/**
 * 读取待审批的规划 JSON：拒绝自带摘要或审批引用，并返回规范化内容。
 *
 * 图型必须写规范 id；旧工具名只在旧输入通路接受。`excluded` 必须显式给出
 * （可为空数组），使“为什么没有画某一类图”始终可复核。
 * @param value - 来自工具 JSON 或调用方的候选值。
 * @returns 已校验的规划草稿。
 * @throws FigurePlanError 字段、图型、目的、视图、排除项或理由不合法。
 */
export function readFigurePlanDraft(value: unknown): FigurePlanDraft {
  const record = requireRecord(value, 'FigurePlan')
  if (record['planDigest'] !== undefined) {
    throw new FigurePlanError(
      'shape-invalid',
      '待审批的 FigurePlan 不能自带 planDigest；摘要由 record_figure_review 计算',
    )
  }
  if (record['approvalReceiptRef'] !== undefined) {
    throw new FigurePlanError(
      'shape-invalid',
      '待审批的 FigurePlan 不能自带 approvalReceiptRef；审批通过后由工具签发',
    )
  }
  rejectUnknownKeys(record, DRAFT_KEYS, '待审批的 FigurePlan')
  return readPlanFields(record)
}

/**
 * 读取已签发的规划：校验字段、摘要与可选的审批引用。
 * @param value - 来自持久化 JSON 或调用方的候选值。
 * @returns 已校验的规划。
 * @throws FigurePlanError 字段不合法、摘要缺失或与内容不符。
 */
export function readFigurePlan(value: unknown): FigurePlan {
  const record = requireRecord(value, 'FigurePlan')
  rejectUnknownKeys(record, STORED_KEYS, 'FigurePlan')
  const digest = record['planDigest']
  if (typeof digest !== 'string' || !SHA256_PATTERN.test(digest)) {
    throw new FigurePlanError('shape-invalid', 'FigurePlan.planDigest 必须是完整 64 位小写十六进制摘要')
  }
  const receipt = record['approvalReceiptRef']
  if (receipt !== undefined) {
    if (typeof receipt !== 'string') {
      throw new FigurePlanError(
        'shape-invalid',
        `FigurePlan.approvalReceiptRef 必须是 figure_review@<64 位摘要>：${JSON.stringify(receipt)}`,
      )
    }
    if (!RECEIPT_REF_PATTERN.test(receipt)) {
      throw new FigurePlanError(
        'shape-invalid',
        `FigurePlan.approvalReceiptRef 必须是 figure_review@<64 位摘要>：${receipt}`,
      )
    }
  }
  const draft = readPlanFields(record)
  const actual = figurePlanDigest(draft)
  if (actual !== digest) {
    throw new FigurePlanError('digest-mismatch', `FigurePlan.planDigest ${digest} 与内容 ${actual} 不符`)
  }
  return {
    ...draft,
    planDigest: digest,
    ...(receipt === undefined ? {} : { approvalReceiptRef: receipt }),
  }
}

/**
 * 校验规划公共字段并读取图与排除项。
 * @param record - 已确认是 JSON 对象的规划。
 * @returns 已校验的规划草稿。
 */
function readPlanFields(record: Readonly<Record<string, unknown>>): FigurePlanDraft {
  const version = record['version']
  if (version !== 1) {
    throw new FigurePlanError('shape-invalid', `FigurePlan.version 只接受 1：${String(version)}`)
  }
  const caseId = record['caseId']
  if (typeof caseId !== 'string' || caseId.trim() === '') {
    throw new FigurePlanError('shape-invalid', 'FigurePlan.caseId 必须是非空字符串')
  }
  const applicationType = record['applicationType']
  if (!isApplicationType(applicationType)) {
    throw new FigurePlanError(
      'shape-invalid',
      `FigurePlan.applicationType 只接受 invention 或 utility_model：${String(applicationType)}`,
    )
  }
  const items = readItems(record['items'])
  const excluded = readExclusions(record['excluded'], items)
  return { version: 1, caseId: brandString<CaseId>(caseId), applicationType, items, excluded }
}

/**
 * 读取规划项：图号唯一、目的与理由非空、视图至少一项、图型可在新案中使用。
 * @param value - `items` 字段。
 * @returns 已校验的规划项。
 */
function readItems(value: unknown): readonly FigurePlanItem[] {
  if (!Array.isArray(value)) {
    throw new FigurePlanError('shape-invalid', 'FigurePlan.items 必须是数组')
  }
  if (value.length === 0) {
    throw new FigurePlanError('empty-plan', 'FigurePlan.items 至少要有一幅图；不需要附图时不要生成规划')
  }
  const items = value.map((item, index) => readItem(item, index))
  const numbers = new Set<number>()
  for (const item of items) {
    if (numbers.has(item.figureNumber)) {
      throw new FigurePlanError('invalid-item', `FigurePlan.items 的图号 ${item.figureNumber} 重复`)
    }
    numbers.add(item.figureNumber)
  }
  return items
}

/**
 * 读取一个规划项。
 * @param value - 候选规划项。
 * @param index - 在 `items` 中的位置，用于错误消息。
 * @returns 已校验的规划项。
 */
function readItem(value: unknown, index: number): FigurePlanItem {
  const label = `FigurePlan.items[${index}]`
  const record = requireRecord(value, label)
  rejectUnknownKeys(record, ITEM_KEYS, label)
  const figureNumber = record['figureNumber']
  if (typeof figureNumber !== 'number' || !Number.isInteger(figureNumber) || figureNumber < 1) {
    throw new FigurePlanError('invalid-item', `${label}.figureNumber 必须是大于 0 的整数：${String(figureNumber)}`)
  }
  const typeId = readPlanningType(record['typeId'], label)
  const purpose = requireText(record['purpose'], 'invalid-item', `${label}.purpose`)
  const content = record['content']
  if (content !== undefined && !isFigureContentKind(content)) {
    throw new FigurePlanError('invalid-item', `${label}.content 不是已登记的内容类别：${JSON.stringify(content)}`)
  }
  const source = record['source']
  if (source !== undefined && !isFigureSourceKind(source)) {
    throw new FigurePlanError('invalid-item', `${label}.source 不是已登记的来源类别：${JSON.stringify(source)}`)
  }
  const rationale = requireText(record['rationale'], 'invalid-item', `${label}.rationale`)
  const components = readComponents(record['components'], label)
  const views = readViews(record['views'], label)
  return {
    figureNumber,
    typeId,
    purpose,
    ...(content === undefined ? {} : { content }),
    ...(source === undefined ? {} : { source }),
    components,
    views,
    rationale,
  }
}

/**
 * 读取规划项引用的组件 id：允许为空，每一项必须非空且不重复。
 * @param value - `components` 字段。
 * @param label - 所属规划项，用于错误消息。
 * @returns 已标记的案件级组件 id。
 */
function readComponents(value: unknown, label: string): readonly ComponentId[] {
  if (!Array.isArray(value)) {
    throw new FigurePlanError('invalid-item', `${label}.components 必须是数组`)
  }
  const seen = new Set<string>()
  return value.map((component, position) => {
    if (typeof component !== 'string' || component.trim() === '') {
      throw new FigurePlanError(
        'invalid-item',
        `${label}.components[${position}] 必须是非空组件 id`,
      )
    }
    if (seen.has(component)) {
      throw new FigurePlanError('invalid-item', `${label}.components 重复引用组件 ${component}`)
    }
    seen.add(component)
    return brandString<ComponentId>(component)
  })
}

/**
 * 读取视图列表：至少一项，种类来自固定词表，名称非空。
 * @param value - `views` 字段。
 * @param label - 所属规划项，用于错误消息。
 * @returns 已校验的视图。
 */
function readViews(value: unknown, label: string): readonly FigurePlanView[] {
  if (!Array.isArray(value)) {
    throw new FigurePlanError('invalid-item', `${label}.views 必须是数组`)
  }
  if (value.length === 0) {
    throw new FigurePlanError('invalid-item', `${label}.views 至少要有一个视图`)
  }
  return value.map((view, position) => {
    const viewLabel = `${label}.views[${position}]`
    const record = requireRecord(view, viewLabel)
    rejectUnknownKeys(record, VIEW_KEYS, viewLabel)
    const kind = record['kind']
    if (typeof kind !== 'string' || !VIEW_KINDS.has(kind)) {
      throw new FigurePlanError(
        'invalid-item',
        `${viewLabel}.kind 必须是 primary/section/detail/auxiliary/state：${String(kind)}`,
      )
    }
    const name = record['name']
    if (name === undefined) return { kind: kind as DrawingView['kind'] }
    return { kind: kind as DrawingView['kind'], name: requireText(name, 'invalid-item', `${viewLabel}.name`) }
  })
}

/**
 * 读取排除项：理由可读、图型唯一，且不能与已规划的图型冲突。
 * @param value - `excluded` 字段。
 * @param items - 已读取的规划项。
 * @returns 已校验的排除项。
 */
function readExclusions(
  value: unknown,
  items: readonly FigurePlanItem[],
): readonly FigurePlanExclusion[] {
  if (!Array.isArray(value)) {
    throw new FigurePlanError(
      'invalid-exclusion',
      'FigurePlan.excluded 必须显式给出数组（可为空），以便复核为什么没有画某一类图',
    )
  }
  const planned = new Set(items.map(item => item.typeId))
  const seen = new Set<string>()
  return value.map((exclusion, index) => {
    const label = `FigurePlan.excluded[${index}]`
    const record = requireRecord(exclusion, label)
    rejectUnknownKeys(record, EXCLUSION_KEYS, label)
    const typeId = readPlanningType(record['typeId'], label, 'invalid-exclusion')
    const reason = requireText(record['reason'], 'invalid-exclusion', `${label}.reason`)
    if (planned.has(typeId)) {
      throw new FigurePlanError(
        'invalid-exclusion',
        `${label} 排除了已规划的图型 ${typeId}；同一图型不能既规划又排除`,
      )
    }
    if (seen.has(typeId)) {
      throw new FigurePlanError('invalid-exclusion', `${label} 重复排除图型 ${typeId}`)
    }
    seen.add(typeId)
    return { typeId, reason }
  })
}

/**
 * 解析规划可用的规范图型 id：旧名与 escape hatch 都拒绝。
 * @param value - `typeId` 字段。
 * @param label - 所属对象，用于错误消息。
 * @param code - 失败分类。
 * @returns 规范图型 id。
 */
function readPlanningType(
  value: unknown,
  label: string,
  code: 'invalid-item' | 'invalid-exclusion' = 'invalid-item',
): DrawingTypeId {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new FigurePlanError(code, `${label}.typeId 必须是非空图型 id`)
  }
  const resolution = resolveDrawingType(value, { planning: true })
  if (!resolution.ok) {
    throw new FigurePlanError(code, `${label}.typeId 不可用于新案规划：${resolution.message}`)
  }
  if (resolution.type.id !== value) {
    throw new FigurePlanError(
      code,
      `${label}.typeId 使用了旧图型名 ${value}；FigurePlan 必须写规范 id ${resolution.type.id}`,
    )
  }
  return resolution.type.id
}

/**
 * 读取必填文本并拒绝全空白值。
 * @param value - 候选文本。
 * @param code - 失败分类。
 * @param label - 字段路径，用于错误消息。
 * @returns 原文本。
 */
function requireText(value: unknown, code: FigurePlanErrorCode, label: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new FigurePlanError(code, `${label} 必须是非空文本`)
  }
  return value
}

/**
 * 确认候选值是普通 JSON 对象。
 * @param value - 候选值。
 * @param label - 对象名，用于错误消息。
 * @returns 同一对象的只读记录视图。
 */
function requireRecord(value: unknown, label: string): Readonly<Record<string, unknown>> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new FigurePlanError('shape-invalid', `${label} 必须是 JSON 对象`)
  }
  return value as Readonly<Record<string, unknown>>
}

/**
 * 拒绝未登记字段，避免拼写错误静默进入摘要。
 * @param record - 候选对象。
 * @param allowed - 允许的字段名。
 * @param label - 对象名，用于错误消息。
 */
function rejectUnknownKeys(
  record: Readonly<Record<string, unknown>>,
  allowed: ReadonlySet<string>,
  label: string,
): void {
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) {
      throw new FigurePlanError('shape-invalid', `${label} 不接受字段 ${key}`)
    }
  }
}
