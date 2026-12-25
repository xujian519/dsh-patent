/**
 * 附图标记表（作用域级，权威源）。
 *
 * 与 `figure/index-store.ts` 的识图索引是两件事：索引以 `imagePath` 为键、每张图
 * 一条，记的是「这张图被识别出什么」；本表以 `scope`（即出图时的 `figure_family`）
 * 为键、每个作用域一条，记的是「这个案件里某个部件用哪个标号」。生成、回填与校验
 * 三方因此可以读同一份表，「附图标记表是唯一标记源」在存储上成立。
 *
 * 分配与合并都在 `<file>.lock` 文件锁内重新读盘后提交：两个进程并行登记不同部件
 * 时，后来者看到先提交的标号并跳过，不会各自从同一号段起号。锁不可得时分配失败，
 * 生成侧停止出图，不退化为进程内队列或直接覆盖。
 * @module @deepseek-ai/dsh-patent-tools/figure/numeral-store
 */

import { contentDigest } from '@deepseek-ai/dsh-patent-core'
import type { CadComponentRegistry } from '@deepseek-ai/dsh-patent-core'
import { createIndexStore } from '../internal/index-store.ts'
import { assignNumerals } from './dot-builder.ts'
import type { NumeralAssignment } from './dot-builder.ts'

/** 标号表文件版本（结构不兼容时升版，旧文件按空表处理）。 */
export const FIGURE_NUMERAL_STORE_VERSION = 1 as const

/** 标号表文件默认位置（工作区根相对路径）。 */
export const DEFAULT_FIGURE_NUMERALS_RELATIVE_PATH = '.sati/figure-numerals.json'

/** 标号表的一项：一个部件在一个作用域内固定使用的标号。 */
export type FigureNumeralItem = {
  /** 组件标识（出图输入里的组件 id）。 */
  componentId: string
  /** 部件名称（生成时的标签，用于按名称对齐）。 */
  label: string
  /** 附图标记号。 */
  numeral: string
  /**
   * 该部件出现的图号（1 起）；缺省表示未记录。
   * 版本仍为 1：新增字段可选，旧文件缺字段时读取不受影响。
   */
  figureNumbers?: number[]
  /** 该部件在说明书中出现的段落编号（如 `[0012]`）；缺省表示未记录。 */
  specParagraphs?: string[]
  /** 引用该部件的权利要求项号；缺省表示未记录。 */
  claimNumbers?: number[]
}

/** 一个作用域的完整标号表。 */
export type FigureNumeralEntry = {
  /** 作用域，取出生图时的 `figure_family`。 */
  scope: string
  /** 该作用域内的全部标号。 */
  numerals: FigureNumeralItem[]
}

/**
 * 合并时未写入的值。
 *
 * 同一部件改号时 `kept` 是表内旧号、`dropped` 是本次新值；不同部件争用同一
 * 标号时保留表内已有归属，两者都记为该标号（`kept === dropped`），消费方
 * 据此区分两种冲突。
 */
export type NumeralMergeConflict = {
  /** 发生冲突的组件标识；争号时是未写入的一方。 */
  componentId: string
  /** 表内已有的标号。 */
  kept: string
  /** 本次传入但未写入的标号；与 `kept` 相同表示争号。 */
  dropped: string
}

/** 合并写入的结果：合并后的完整标号表与被丢弃的冲突值。 */
export type NumeralMergeResult = {
  merged: FigureNumeralItem[]
  conflicts: NumeralMergeConflict[]
}

/** 一次原子标号分配的请求：本图组件及其可选显式标号。 */
export type NumeralAllocationRequest = {
  /** 组件 id（图内唯一）。 */
  readonly componentId: string
  /** 图面名称；表内没有组件 id 时按唯一同名条目对齐。 */
  readonly label: string
  /** 调用方显式要求的标号；非空且未被其他组件占用时提交。 */
  readonly explicit?: string
}

/** 原子标号分配的选项。 */
export type NumeralAllocationOptions = {
  /** 图号（1 起），决定自动分配系列的起点。 */
  readonly figureNumber?: number
  /** 系列起点覆盖。 */
  readonly numeralStart?: number
  /** 同图步进。 */
  readonly numeralStep?: number
  /**
   * 表内没有记录时的候选标号（例如识图索引的跨图续号）；被占用时改派空闲号，
   * 不作为必须满足的约束。
   */
  readonly preferred?: Readonly<Record<string, string>>
  /**
   * 不分配给本图组件的既有占用号（例如索引里其他部件的号）。
   * 显式标号占用时失败；`preferred` 候选占用时改派空闲号。
   */
  readonly reserved?: readonly string[]
  /** 给出时每条请求必须引用该登记版本中启用的稳定 componentId。 */
  readonly componentRegistry?: CadComponentRegistry
}

/** 一次已提交的原子标号分配。 */
export type NumeralAllocation = {
  /** 本图组件在提交后的标号（按请求顺序）。 */
  readonly assignments: readonly NumeralAssignment[]
  /** 提交后的作用域标号全表（按标号排序）。 */
  readonly entries: readonly FigureNumeralItem[]
  /** 已提交分配的内容摘要（`scope` + 按 `componentId` 排序的 `numeral`）。 */
  readonly digest: string
}

/** 标号分配的失败类别。 */
export type NumeralAllocationErrorCode = 'numeral_conflict' | 'component_not_registered'

/** 标号分配失败：显式标号为空、重复，或与其他部件已提交的号冲突。 */
export class NumeralAllocationError extends Error {
  /** 失败类别。 */
  readonly code: NumeralAllocationErrorCode

  /**
   * @param code - 失败类别。
   * @param message - 面向调用方的具体原因。
   */
  constructor(code: NumeralAllocationErrorCode, message: string) {
    super(message)
    this.name = 'NumeralAllocationError'
    this.code = code
  }
}

/**
 * 计算已提交标号分配的内容摘要：只取 `scope` 与按 `componentId` 排序的
 * `componentId`／`numeral`，不含图号、时间或输出路径，供 artifact 的
 * `figureSourceDigest` 复用。
 * @param scope - 标号作用域。
 * @param entries - 该作用域提交后的标号全表。
 * @returns 64 位小写十六进制摘要。
 */
export function numeralAllocationDigest(scope: string, entries: readonly FigureNumeralItem[]): string {
  const numerals = entries
    .map(item => ({ componentId: item.componentId, numeral: item.numeral }))
    .sort((left, right) => left.componentId.localeCompare(right.componentId, 'en'))
  return contentDigest({ scope, numerals })
}

/** 可选字段是否全是数字（缺省视为合法）。 */
function isOptionalNumberList(value: unknown): boolean {
  return value === undefined || (Array.isArray(value) && value.every(entry => typeof entry === 'number'))
}

/** 可选字段是否全是字符串（缺省视为合法）。 */
function isOptionalStringList(value: unknown): boolean {
  return value === undefined || (Array.isArray(value) && value.every(entry => typeof entry === 'string'))
}

function isNumeralItem(value: unknown): value is FigureNumeralItem {
  if (typeof value !== 'object' || value === null) return false
  const item = value as Partial<FigureNumeralItem>
  return typeof item.componentId === 'string'
    && typeof item.label === 'string'
    && typeof item.numeral === 'string'
    && isOptionalNumberList(item.figureNumbers)
    && isOptionalStringList(item.specParagraphs)
    && isOptionalNumberList(item.claimNumbers)
}

function isFigureNumeralEntry(value: unknown): value is FigureNumeralEntry {
  if (typeof value !== 'object' || value === null) return false
  const entry = value as Partial<FigureNumeralEntry>
  return typeof entry.scope === 'string'
    && Array.isArray(entry.numerals)
    && entry.numerals.every(isNumeralItem)
}

/** 作用域标号表存储实例。 */
export const figureNumeralStore = createIndexStore<FigureNumeralEntry>({
  version: FIGURE_NUMERAL_STORE_VERSION,
  validateEntry: isFigureNumeralEntry,
  entryKey: entry => entry.scope,
  compare: (left, right) => left.scope.localeCompare(right.scope),
  kindLabel: '附图标号表',
})

/**
 * 读一个作用域的标号表。
 * @param filePath - 标号表文件绝对路径。
 * @param scope - 作用域（`figure_family`）。
 * @returns 该作用域的标号项；文件缺失或作用域不存在时为空数组。
 */
export async function loadNumerals(filePath: string, scope: string): Promise<FigureNumeralItem[]> {
  const { entries } = await figureNumeralStore.load(filePath)
  const entry = entries.find(candidate => candidate.scope === scope)
  return entry === undefined ? [] : entry.numerals.map(item => ({ ...item }))
}

/**
 * 合并写入一个作用域的标号表。
 *
 * 同一 `componentId` 已有标号时保留表内旧号，本次传入的不同值列入 `conflicts`
 * 而不覆盖：改号是正常操作，调用方可用显式 `numerals` 参数表达意图，合并本身不
 * 替它作决定。不同部件争用同一标号时同样保留表内已有归属，本次条目不写入并列
 * 入 `conflicts`。
 * @param filePath - 标号表文件绝对路径。
 * @param scope - 作用域（`figure_family`）。
 * @param incoming - 本次要登记的标号项。
 * @returns 合并后的完整标号表与被丢弃的冲突值。
 */
export async function mergeNumerals(
  filePath: string,
  scope: string,
  incoming: readonly FigureNumeralItem[],
): Promise<NumeralMergeResult> {
  let result: NumeralMergeResult = { merged: [], conflicts: [] }
  await figureNumeralStore.update(filePath, (entries) => {
    const current = entries.find(candidate => candidate.scope === scope)?.numerals ?? []
    result = mergeScope(current, incoming)
    return [...entries.filter(candidate => candidate.scope !== scope), { scope, numerals: result.merged }]
  })
  return result
}

/**
 * 原子分配一个作用域的标号并提交：锁内读取最新表，沿用已提交的部件标号，
 * 再为其余部件取空闲号。
 *
 * 表内已有的部件标号优先，除非调用方给出显式标号；显式标号与其他部件已提交的
 * 号冲突、为空、重复或占用保留号时失败。分配在渲染之前提交，生成侧必须使用
 * 返回的 `assignments` 出图，不能用更早读到的种子。
 * @param filePath - 标号表文件绝对路径。
 * @param scope - 作用域（`figure_family`）。
 * @param requests - 本图组件；顺序决定自动分配顺序。
 * @param options - 图号、系列参数、候选标号与额外占用号。
 * @returns 已提交的本图分配、作用域全表与分配摘要。
 * @throws NumeralAllocationError 显式标号为空、重复、与其他部件冲突或占用保留号时。
 * @throws DotBuildError 系列起点或步进非法时。
 */
export async function allocateNumerals(
  filePath: string,
  scope: string,
  requests: readonly NumeralAllocationRequest[],
  options: NumeralAllocationOptions = {},
): Promise<NumeralAllocation> {
  if (options.componentRegistry !== undefined) {
    const registered = new Map(options.componentRegistry.components.map(component => [component.componentId, component]))
    for (const request of requests) {
      const component = registered.get(request.componentId)
      if (component === undefined || component.status !== 'active') {
        throw new NumeralAllocationError(
          'component_not_registered',
          `标号分配引用了登记版本中不存在或已停用的部件：${request.componentId}`,
        )
      }
    }
  }
  let assignments: NumeralAssignment[] = []
  let committed: FigureNumeralItem[] = []
  await figureNumeralStore.update(filePath, (entries) => {
    const current = entries.find(candidate => candidate.scope === scope)?.numerals ?? []
    const allocated = allocateScope(current, requests, options)
    assignments = allocated.assignments
    committed = allocated.entries
    return [...entries.filter(candidate => candidate.scope !== scope), { scope, numerals: committed }]
  })
  return {
    assignments,
    entries: committed,
    digest: numeralAllocationDigest(scope, committed),
  }
}

/**
 * 合并可选数组：并集、去重、排序；两侧都缺省时保持缺省。
 * @param kept - 表内已有的值。
 * @param incoming - 本次传入的值；缺省时不改动表内值。
 * @param compare - 排序比较器。
 * @returns 合并后的数组；两侧都没有时为 undefined。
 */
function unionList<T>(
  kept: readonly T[] | undefined,
  incoming: readonly T[] | undefined,
  compare: (a: T, b: T) => number,
): T[] | undefined {
  if (incoming === undefined) return kept === undefined ? undefined : [...kept]
  return [...new Set([...(kept ?? []), ...incoming])].sort(compare)
}

/** 合并一个作用域的标号：保留已提交的号，记录本次被丢弃的不同值。 */
function mergeScope(
  current: readonly FigureNumeralItem[],
  incoming: readonly FigureNumeralItem[],
): NumeralMergeResult {
  const byId = new Map<string, FigureNumeralItem>()
  const numeralOwner = new Map<string, string>()
  for (const item of current) {
    byId.set(item.componentId, { ...item })
    if (!numeralOwner.has(item.numeral)) numeralOwner.set(item.numeral, item.componentId)
  }

  const conflicts: NumeralMergeConflict[] = []
  for (const item of incoming) {
    if (item.componentId.trim() === '') continue
    // 生成侧以组件 id 登记，回填侧只有图面标签；两者键空间不同，按 id 找不到时
    // 用标签对齐到同一部件，避免同一部件在表里长出两条互不相认的条目。
    const existing = byId.get(item.componentId) ?? [...byId.values()].find(candidate =>
      item.label.trim() !== '' && candidate.label.trim() === item.label.trim(),
    )
    if (existing === undefined) {
      // 同一标号只能属于一个部件；不同部件争用同一号时保留表内已有归属。
      // existing 未命中说明表里没有本部件，残留的 owner 一定属于其他部件。
      const owner = numeralOwner.get(item.numeral)
      if (owner !== undefined) {
        conflicts.push({ componentId: item.componentId, kept: item.numeral, dropped: item.numeral })
        continue
      }
      byId.set(item.componentId, { ...item })
      // owner 未命中即说明该号尚未登记，直接记下本次归属。
      numeralOwner.set(item.numeral, item.componentId)
      continue
    }
    if (existing.numeral !== item.numeral) {
      conflicts.push({ componentId: existing.componentId, kept: existing.numeral, dropped: item.numeral })
      continue
    }
    // 标号一致才合并登记位置；冲突时保留旧号与原记录。
    const figureNumbers = unionList(existing.figureNumbers, item.figureNumbers, (a, b) => a - b)
    if (figureNumbers !== undefined) existing.figureNumbers = figureNumbers
    const specParagraphs = unionList(
      existing.specParagraphs,
      item.specParagraphs,
      (a, b) => a.localeCompare(b, 'en', { numeric: true }),
    )
    if (specParagraphs !== undefined) existing.specParagraphs = specParagraphs
    const claimNumbers = unionList(existing.claimNumbers, item.claimNumbers, (a, b) => a - b)
    if (claimNumbers !== undefined) existing.claimNumbers = claimNumbers
  }

  return { merged: sortNumerals([...byId.values()]), conflicts }
}

/** 按标号（数字口径）排序，保持表与摘要输入稳定。 */
function sortNumerals(items: FigureNumeralItem[]): FigureNumeralItem[] {
  return items.sort((left, right) => left.numeral.localeCompare(right.numeral, 'en', { numeric: true }))
}

/** 一次分配的计划：本图组件与其已确定或待自动分配的标号。 */
type AllocationPlan = {
  numerals: Map<string, string>
  existing: Map<string, FigureNumeralItem>
}

/**
 * 在锁内条目上分配标号：已提交的部件沿用旧号，显式标号优先，其余取空闲号。
 * @param current - 该作用域在锁内的最新标号。
 * @param requests - 本图组件。
 * @param options - 图号、系列参数、候选标号与额外占用号。
 * @returns 本图分配与提交后的作用域全表。
 */
function allocateScope(
  current: readonly FigureNumeralItem[],
  requests: readonly NumeralAllocationRequest[],
  options: NumeralAllocationOptions,
): { assignments: NumeralAssignment[]; entries: FigureNumeralItem[] } {
  const entries = current.map(item => ({ ...item }))
  const requestIds = new Set<string>()
  for (const request of requests) {
    if (requestIds.has(request.componentId)) {
      throw new NumeralAllocationError('numeral_conflict', `组件 id 重复：${request.componentId}`)
    }
    requestIds.add(request.componentId)
  }
  const byId = new Map<string, FigureNumeralItem>()
  const byLabel = new Map<string, FigureNumeralItem | undefined>()
  for (const item of entries) {
    byId.set(item.componentId, item)
    const label = item.label.trim()
    if (label === '') continue
    // 同名条目不止一条时不能用标签对齐，否则两个部件会认领同一个号。
    byLabel.set(label, byLabel.has(label) ? undefined : item)
  }
  const used = new Map<string, string>()
  for (const item of entries) {
    const owner = used.get(item.numeral)
    // 同一作用域内一个标号只能属于一个部件；表自身的重复记录同样按冲突拒绝。
    if (owner !== undefined && owner !== item.componentId) {
      throw new NumeralAllocationError(
        'numeral_conflict',
        `标号 ${item.numeral} 同时属于部件 ${owner} 与 ${item.componentId}`,
      )
    }
    used.set(item.numeral, item.componentId)
  }

  const plan: AllocationPlan = { numerals: new Map(), existing: new Map() }
  const claimed = new Set<FigureNumeralItem>()
  for (const request of requests) {
    const matched = byId.get(request.componentId)
      ?? (request.label.trim() === '' ? undefined : byLabel.get(request.label.trim()))
    // 一条旧记录只能被一个组件认领；否则 id 命中与标签命中会给两个部件同一个号。
    const existing = matched !== undefined && claimed.has(matched) ? undefined : matched
    if (existing !== undefined) {
      claimed.add(existing)
      plan.existing.set(request.componentId, existing)
    }
    const explicit = request.explicit?.trim()
    if (request.explicit !== undefined && explicit === '') {
      throw new NumeralAllocationError('numeral_conflict', `显式标号不能为空：${request.componentId}`)
    }
    if (explicit !== undefined) {
      const owner = used.get(explicit)
      if (owner !== undefined && owner !== request.componentId && owner !== existing?.componentId) {
        throw new NumeralAllocationError(
          'numeral_conflict',
          `标号 ${explicit} 已由部件 ${owner} 占用，不能分配给 ${request.componentId}`,
        )
      }
      // reserved 是其他图已占用的号；显式号也不能占用它，除非该号本就是本部件的旧号。
      if (options.reserved?.includes(explicit) === true && existing?.numeral !== explicit) {
        throw new NumeralAllocationError(
          'numeral_conflict',
          `标号 ${explicit} 已被其他图占用（保留号），不能分配给 ${request.componentId}`,
        )
      }
      plan.numerals.set(request.componentId, explicit)
      used.set(explicit, request.componentId)
      continue
    }
    if (existing !== undefined) {
      plan.numerals.set(request.componentId, existing.numeral)
      used.set(existing.numeral, request.componentId)
      continue
    }
    const preferred = options.preferred?.[request.componentId]?.trim()
    if (
      preferred !== undefined
      && preferred !== ''
      && !used.has(preferred)
      && options.reserved?.includes(preferred) !== true
    ) {
      plan.numerals.set(request.componentId, preferred)
      used.set(preferred, request.componentId)
    }
  }

  const remaining = requests
    .map(request => request.componentId)
    .filter(id => !plan.numerals.has(id))
  if (remaining.length > 0) {
    const assignments = assignNumerals(remaining, {
      ...options.figureNumber === undefined ? {} : { figureNumber: options.figureNumber },
      ...options.numeralStart === undefined ? {} : { start: options.numeralStart },
      ...options.numeralStep === undefined ? {} : { step: options.numeralStep },
      explicit: Object.fromEntries(plan.numerals),
      reserved: [...used.keys(), ...(options.reserved ?? [])],
    })
    for (const assignment of assignments) plan.numerals.set(assignment.id, assignment.numeral)
  }

  for (const request of requests) {
    const numeral = plan.numerals.get(request.componentId) as string
    const existing = plan.existing.get(request.componentId)
    if (existing === undefined) {
      entries.push({ componentId: request.componentId, label: request.label, numeral })
    } else {
      existing.numeral = numeral
    }
  }

  return {
    assignments: requests.map(request => ({ id: request.componentId, numeral: plan.numerals.get(request.componentId) as string })),
    entries: sortNumerals(entries),
  }
}
