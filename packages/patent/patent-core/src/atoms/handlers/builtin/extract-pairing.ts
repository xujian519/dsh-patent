/**
 * extract 的「问题—发明认知」配对契约与严格解析。
 *
 * 配对是 problems 与 insight 的单次产出模式（`output_mode=problem_insight`）：
 * 条目携带唯一 id、问题、可选发明认知与可选上位引用；解析要求整组合法，
 * 父子引用图必须是森林，供 merge 直接落成四元组之间的父子链。
 *
 * @module @deepseek-ai/dsh-patent-core/atoms/handlers/builtin/extract-pairing
 */

/**
 * 把问题与其发明认知放在一次调用里产出的模式；`output_mode` 的唯一支持值。
 *
 * 两路分开抽取时，发明认知那一路看不到 problems，只能按数组下标与 problems 对齐；
 * 单次产出的配对数组让对应关系随条目自身传递，merge 不再依赖跨数组下标。
 */
export const PROBLEM_INSIGHT_MODE = 'problem_insight'

/** `problem_insight` 模式下模型给出的一条问题—发明认知配对。 */
export type ProblemInsightEntry = {
  /** 模型标注的稳定标识；同一次输出内唯一，供审计与降级诊断引用。 */
  id: string
  /** 要解决的技术问题。 */
  problem: string
  /** 使本组特征组合得以奏效的机制层认知；模型未提炼时缺省。 */
  insight?: string
  /** 本条所隶属的上位问题 id；缺省表示本条即顶层构思。 */
  parent?: string
}

/** `problem_insight` 的严格解析结果。 */
type ProblemInsightResult =
  | { ok: true; values: ProblemInsightEntry[] }
  | { ok: false; reason: string }

/**
 * 读取 `output_mode`：缺省表示未启用配对模式，其余取值必须是 {@link PROBLEM_INSIGHT_MODE}。
 * @param value - `state.output_mode` 的原始值。
 * @returns 是否启用配对模式，或配置错误原因。
 */
export function readProblemInsightMode(
  value: unknown,
): { ok: true; enabled: boolean } | { ok: false; reason: string } {
  if (value === undefined) return { ok: true, enabled: false }
  if (typeof value !== 'string') return { ok: false, reason: 'output_mode 不是字符串' }
  if (value !== PROBLEM_INSIGHT_MODE) {
    return { ok: false, reason: `未知的 output_mode：${value}（唯一支持值：${PROBLEM_INSIGHT_MODE}）` }
  }
  return { ok: true, enabled: true }
}

/**
 * 复核配对条目之间的父子引用。引用图必须是森林：merge 直接把 `parent` 落成
 * 四元组之间的父子链，留下悬空引用或环会让下游按层遍历时读到错的组。
 * @param values - 已通过字段校验的配对条目（`id` 在同一次输出内唯一）。
 * @returns 首个问题的原因；引用图是森林时返回 undefined。
 */
function checkPairingGraph(values: readonly ProblemInsightEntry[]): string | undefined {
  const byId = new Map(values.map(entry => [entry.id, entry]))
  for (const entry of values) {
    const parent = entry.parent
    if (parent === undefined) continue
    if (parent === entry.id) return `problem_insight 的 id ${entry.id} 把自己列为上位问题`
    if (!byId.has(parent)) return `problem_insight 的 id ${entry.id} 引用了不存在的上位问题 ${parent}`
  }
  for (const entry of values) {
    if (entry.parent === undefined) continue
    const path: string[] = []
    const onPath = new Set<string>()
    let cursor: ProblemInsightEntry | undefined = entry
    while (cursor !== undefined) {
      if (onPath.has(cursor.id)) return `problem_insight 的父子引用成环：${[...path, cursor.id].join(' → ')}`
      path.push(cursor.id)
      onPath.add(cursor.id)
      cursor = cursor.parent === undefined ? undefined : byId.get(cursor.parent)
    }
  }
  return undefined
}

/**
 * 严格解析 `problem_insight`：整组产出承载交付物，任何一条非法都判整组失败。
 *
 * 保留合法条目、丢掉非法条目会让 merge 用半组问题构造四元组，而摘要看不出缺口；
 * 失败域取整阶段降级，与 problems/effects 的字符串数组解析一致。
 * @param value - LLM 返回的 `problem_insight` 值。
 * @returns 原序配对数组（`id`/`problem` 已去首尾空白，空 insight 与空 parent 视为缺省），或失败原因。
 */
export function parseProblemInsight(value: unknown): ProblemInsightResult {
  if (!Array.isArray(value)) return { ok: false, reason: 'problem_insight 不是数组' }
  const values: ProblemInsightEntry[] = []
  const ids = new Set<string>()
  for (const [index, entry] of value.entries()) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      return { ok: false, reason: `problem_insight 数组含非对象项（下标 ${index}）` }
    }
    const record = entry as Record<string, unknown>
    const id = typeof record['id'] === 'string' ? record['id'].trim() : ''
    if (id === '') return { ok: false, reason: `problem_insight 第 ${index + 1} 项缺少非空 id` }
    if (ids.has(id)) return { ok: false, reason: `problem_insight 的 id 重复：${id}` }
    ids.add(id)
    const problem = typeof record['problem'] === 'string' ? record['problem'].trim() : ''
    if (problem === '') {
      return { ok: false, reason: `problem_insight 第 ${index + 1} 项（id ${id}）缺少非空 problem` }
    }
    const rawInsight = record['insight']
    if (rawInsight !== undefined && typeof rawInsight !== 'string') {
      return { ok: false, reason: `problem_insight 第 ${index + 1} 项（id ${id}）的 insight 不是字符串` }
    }
    const insight = typeof rawInsight === 'string' ? rawInsight.trim() : ''
    const rawParent = record['parent']
    if (rawParent !== undefined && rawParent !== null && typeof rawParent !== 'string') {
      return { ok: false, reason: `problem_insight 第 ${index + 1} 项（id ${id}）的 parent 不是字符串或 null` }
    }
    const parent = typeof rawParent === 'string' ? rawParent.trim() : ''
    values.push({
      id,
      problem,
      ...(insight.length > 0 ? { insight } : {}),
      ...(parent.length > 0 ? { parent } : {}),
    })
  }
  const graph = checkPairingGraph(values)
  if (graph !== undefined) return { ok: false, reason: graph }
  return { ok: true, values }
}
