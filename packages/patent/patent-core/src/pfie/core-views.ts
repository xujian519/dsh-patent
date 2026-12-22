/**
 * 每个顶层 PFIE 构思的派生核心摘要。
 * @module @deepseek-ai/dsh-patent-core/pfie/core-views
 */

import { isAbortError } from '@deepseek-ai/dsh-value'
import { StageCancelledError } from '../atoms/handler.ts'
import { readPfeHierarchy } from '../atoms/handlers/builtin/extract-merge.ts'
import { tryParseJson } from '../llm-json.ts'
import { collectPortText } from '../model-port.ts'
import { dataBlock } from '../prompt-hygiene.ts'
import type { PatentModelPort } from '../types.ts'
import { pfeDigests, isPfeVersionCurrent } from './digest.ts'
import { asRecord, readStringArray, readText } from './model.ts'
import { verifyPfeSupport } from './support.ts'
import type { PFETriple, PfeCoreView } from './types.ts'

/** 核心摘要结果。 */
export type PfeCoreViewsOutcome =
  | { readonly ok: true; readonly views: readonly PfeCoreView[] }
  | { readonly ok: false; readonly message: string }

/** 纯函数构造结果。 */
export type PfeCoreViewsBuildResult =
  | { readonly ok: true; readonly views: readonly PfeCoreView[] }
  | { readonly ok: false; readonly reason: string }

function subtreeIds(rootId: string, triples: readonly PFETriple[]): string[] {
  const hierarchy = readPfeHierarchy(triples)
  const reached = new Set<string>()
  const visit = (id: string): void => {
    if (reached.has(id)) return
    reached.add(id)
    for (const child of hierarchy.children.get(id) ?? []) visit(child)
  }
  visit(rootId)
  return triples.filter(item => reached.has(item.id)).map(item => item.id)
}

/**
 * 校验模型生成的核心摘要，并由程序计算根、子树范围和 PFIE 版本。
 * @param raw - 模型返回 JSON。
 * @param triples - 当前 PFIE 条目。
 * @param sourceText - 当前原文。
 * @returns 每个根恰好一份、引用均有效的派生摘要。
 */
export function buildPfeCoreViews(
  raw: unknown,
  triples: readonly PFETriple[],
  sourceText: string,
): PfeCoreViewsBuildResult {
  if (triples.length === 0) return { ok: false, reason: 'pfe_triples 为空，无法生成核心摘要' }
  const hierarchy = readPfeHierarchy(triples)
  const roots = triples.filter(item => item.parentId === undefined).map(item => item.id)
  const record = asRecord(raw)
  const rows = record?.['cores']
  if (!Array.isArray(rows)) return { ok: false, reason: '模型结果缺少 cores 数组' }
  const digests = pfeDigests(triples, sourceText)
  const rootSet = new Set(roots)
  const seen = new Set<string>()
  const views: PfeCoreView[] = []
  for (const [index, value] of rows.entries()) {
    const row = asRecord(value)
    if (row === undefined) return { ok: false, reason: `cores 第 ${index + 1} 项不是对象` }
    const rootId = readText(row['root_id'], 'root_id')
    if (rootId === undefined || !rootSet.has(rootId)) {
      return { ok: false, reason: `cores 第 ${index + 1} 项引用了不存在的根 ${rootId ?? ''}` }
    }
    if (seen.has(rootId)) return { ok: false, reason: `根 ${rootId} 出现多份核心摘要` }
    seen.add(rootId)
    const coreProblem = readText(row['core_problem'], 'core_problem')
    const coreInsight = readText(row['core_insight'], 'core_insight')
    const coreSolutionPrinciple = readText(row['core_solution'], 'core_solution')
    const coreEffect = readText(row['core_effect'], 'core_effect')
    if (coreProblem === undefined || coreInsight === undefined || coreSolutionPrinciple === undefined || coreEffect === undefined) {
      return { ok: false, reason: `根 ${rootId} 的核心摘要缺少非空字段` }
    }
    const supportRaw = readStringArray(row['support'], `根 ${rootId} 的 support`)
    if (typeof supportRaw === 'string') return { ok: false, reason: supportRaw }
    const checked = verifyPfeSupport(supportRaw, sourceText)
    if (checked.rejected.length > 0 || checked.accepted.length === 0) {
      return { ok: false, reason: `根 ${rootId} 的支持摘录未通过原文校验` }
    }
    views.push({
      rootId,
      derivedFromUnitIds: subtreeIds(rootId, triples),
      coreProblem,
      coreInsight,
      coreSolutionPrinciple,
      coreEffect,
      support: checked.accepted,
      ...digests,
    })
  }
  for (const rootId of roots) {
    if (!seen.has(rootId)) return { ok: false, reason: `根 ${rootId} 缺少核心摘要` }
  }
  const order = new Map(roots.map((id, index) => [id, index]))
  views.sort((left, right) => (order.get(left.rootId) ?? hierarchy.roots) - (order.get(right.rootId) ?? hierarchy.roots))
  return { ok: true, views }
}

/**
 * 判断派生核心摘要是否仍适用于当前 PFIE 与原文。
 * @param views - 既有核心摘要。
 * @param triples - 当前 PFIE。
 * @param sourceText - 当前原文。
 * @returns 所有摘要均未过期且集合非空时为 true。
 */
export function isPfeCoreViewsCurrent(
  views: readonly PfeCoreView[],
  triples: readonly PFETriple[],
  sourceText: string,
): boolean {
  return views.length > 0 && views.every(view => isPfeVersionCurrent(view, triples, sourceText))
}

const CORE_SCHEMA = {
  type: 'object',
  properties: {
    cores: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          root_id: { type: 'string' },
          core_problem: { type: 'string' },
          core_insight: { type: 'string' },
          core_solution: { type: 'string' },
          core_effect: { type: 'string' },
          support: { type: 'array', items: { type: 'string' } },
        },
        required: ['root_id', 'core_problem', 'core_insight', 'core_solution', 'core_effect', 'support'],
      },
    },
  },
  required: ['cores'],
} as const

function buildCorePrompt(triples: readonly PFETriple[], sourceText: string): string {
  return [
    '你是专利交底书分析助手。请为每一个没有 parentId 的顶层 PFIE 构思生成一份派生核心摘要。',
    '一个 PFIE 节点的 features 数组整体表示 Solution。',
    '每个根单独生成一份摘要；不要合并多个根，不要制造覆盖全部根的 T0。',
    '摘要只用于帮助人理解，不得添加原节点或原文没有的技术特征，也不得成为权利要求的新特征。',
    '每份摘要都必须提供至少一条逐字出现在原文中的支持摘录。',
    '',
    '【PFIE 根与子树】',
    dataBlock(JSON.stringify(triples, null, 2)),
    '',
    '【交底书原文】',
    dataBlock(sourceText),
    '',
    '请严格输出 JSON：{ cores: [{ root_id, core_problem, core_insight, core_solution, core_effect, support: [string] }] }。',
  ].join('\n')
}

/**
 * 调用模型生成每个顶层构思的派生核心摘要。
 * @param port - 专利域模型端口。
 * @param triples - 当前 PFIE。
 * @param sourceText - 当前原文。
 * @param options - 取消信号与温度。
 * @returns 已校验、绑定版本的摘要。
 * @throws {StageCancelledError} 调用被取消时。
 */
export async function requestPfeCoreViews(
  port: PatentModelPort,
  triples: readonly PFETriple[],
  sourceText: string,
  options: { readonly signal?: AbortSignal; readonly temperature?: number } = {},
): Promise<PfeCoreViewsOutcome> {
  let raw: string
  try {
    raw = await collectPortText(port, buildCorePrompt(triples, sourceText), options.signal, {
      temperature: options.temperature ?? 0.1,
      schema: CORE_SCHEMA,
    })
  } catch (error) {
    if (error instanceof StageCancelledError) throw error
    if (options.signal?.aborted === true || isAbortError(error)) {
      throw new StageCancelledError('pfie-core-views')
    }
    const message = error instanceof Error ? error.message : String(error)
    return { ok: false, message: `模型调用失败：${message}` }
  }
  const parsed = tryParseJson(raw)
  if (parsed === undefined) return { ok: false, message: '模型输出不是可解析的 JSON 对象' }
  const built = buildPfeCoreViews(parsed, triples, sourceText)
  return built.ok ? { ok: true, views: built.views } : { ok: false, message: built.reason }
}

/**
 * 渲染派生核心摘要。
 * @param views - 核心摘要。
 * @returns 每个根一节的模型可读文本。
 */
export function renderPfeCoreViews(views: readonly PfeCoreView[]): string {
  const lines = [`PFIE 派生核心摘要：${views.length} 个顶层构思。这些摘要只读，不改变 PFIE、权项策略或说明书。`]
  for (const view of views) {
    lines.push(
      '',
      `## ${view.rootId}`,
      `来源节点：${view.derivedFromUnitIds.join('、')}`,
      `- 问题：${view.coreProblem}`,
      `- 发明认知：${view.coreInsight}`,
      `- 方案原理：${view.coreSolutionPrinciple}`,
      `- 效果：${view.coreEffect}`,
      ...view.support.map(item => `- 原文支持：${item.quote}`),
    )
  }
  return lines.join('\n')
}
