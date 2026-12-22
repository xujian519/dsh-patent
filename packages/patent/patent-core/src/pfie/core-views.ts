/**
 * 每个顶层 PFIE 构思的派生核心摘要。
 * @module @deepseek-ai/dsh-patent-core/pfie/core-views
 */

import { readPfeHierarchy } from '../atoms/handlers/builtin/extract-merge.ts'
import { tryParseJson } from '../llm-json.ts'
import { dataBlock } from '../prompt-hygiene.ts'
import type { PatentModelPort } from '../types.ts'
import { pfeDigests, isPfeVersionCurrent } from './digest.ts'
import { asRecord, readStringArray, readText, type PfeParseResult } from './model.ts'
import { collectPfeModelText } from './model-call.ts'
import { verifyPfeSupport } from './support.ts'
import type { PFETriple, PfeCoreField, PfeCoreView } from './types.ts'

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

function parseCoreField(
  raw: unknown,
  allowedUnitIds: ReadonlySet<string>,
  label: string,
  sourceText: string,
): PfeParseResult<PfeCoreField> {
  const record = asRecord(raw)
  if (record === undefined) return { ok: false, reason: `${label} 不是对象` }
  const status = readText(record['status'], 'status')
  if (status === 'uncertain') {
    if (record['suggestion'] === undefined) return { ok: true, value: { status } }
    const suggestion = readText(record['suggestion'], 'suggestion')
    if (suggestion === undefined) return { ok: false, reason: `${label} 的 suggestion 不是非空字符串` }
    return { ok: true, value: { status, suggestion } }
  }
  if (status !== 'supported') return { ok: false, reason: `${label} 的 status 必须是 supported 或 uncertain` }
  const text = readText(record['text'], 'text')
  if (text === undefined) return { ok: false, reason: `${label} 的 supported 内容缺少非空 text` }
  const sourceRaw = readStringArray(record['source_unit_ids'], 'source_unit_ids')
  if (typeof sourceRaw === 'string') return { ok: false, reason: `${label}：${sourceRaw}` }
  const sourceUnitIds = sourceRaw.map(item => item.trim())
  if (sourceUnitIds.length === 0) return { ok: false, reason: `${label} 必须至少引用一个来源节点` }
  if (new Set(sourceUnitIds).size !== sourceUnitIds.length) {
    return { ok: false, reason: `${label} 的 source_unit_ids 含有重复项` }
  }
  for (const unitId of sourceUnitIds) {
    if (!allowedUnitIds.has(unitId)) {
      return { ok: false, reason: `${label} 引用了当前根子树之外的节点 ${unitId}` }
    }
  }
  const supportRaw = readStringArray(record['support'], 'support')
  if (typeof supportRaw === 'string') return { ok: false, reason: `${label}：${supportRaw}` }
  const checked = verifyPfeSupport(supportRaw, sourceText)
  if (checked.rejected.length > 0 || checked.accepted.length === 0) {
    return { ok: false, reason: `${label} 的 supported 内容缺少可定位的原文支持` }
  }
  return {
    ok: true,
    value: {
      status: 'supported',
      text,
      sourceUnitIds,
      support: checked.accepted,
    },
  }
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
    const derivedFromUnitIds = subtreeIds(rootId, triples)
    const allowed = new Set(derivedFromUnitIds)
    const coreProblem = parseCoreField(row['core_problem'], allowed, `${rootId} 的问题`, sourceText)
    if (!coreProblem.ok) return coreProblem
    const coreInsight = parseCoreField(row['core_insight'], allowed, `${rootId} 的发明认知`, sourceText)
    if (!coreInsight.ok) return coreInsight
    const coreSolution = parseCoreField(row['core_solution'], allowed, `${rootId} 的方案原理`, sourceText)
    if (!coreSolution.ok) return coreSolution
    const coreEffect = parseCoreField(row['core_effect'], allowed, `${rootId} 的效果`, sourceText)
    if (!coreEffect.ok) return coreEffect
    views.push({
      rootId,
      derivedFromUnitIds,
      coreProblem: coreProblem.value,
      coreInsight: coreInsight.value,
      coreSolutionPrinciple: coreSolution.value,
      coreEffect: coreEffect.value,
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

const CORE_FIELD_SCHEMA = {
  type: 'object',
  properties: {
    status: { type: 'string', enum: ['supported', 'uncertain'] },
    text: { type: 'string' },
    source_unit_ids: { type: 'array', items: { type: 'string' } },
    support: { type: 'array', items: { type: 'string' } },
    suggestion: { type: 'string' },
  },
  required: ['status'],
} as const

const CORE_SCHEMA = {
  type: 'object',
  properties: {
    cores: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          root_id: { type: 'string' },
          core_problem: CORE_FIELD_SCHEMA,
          core_insight: CORE_FIELD_SCHEMA,
          core_solution: CORE_FIELD_SCHEMA,
          core_effect: CORE_FIELD_SCHEMA,
        },
        required: ['root_id', 'core_problem', 'core_insight', 'core_solution', 'core_effect'],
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
    '四个核心字段都输出 { status, text?, source_unit_ids?, support?, suggestion? }。',
    '只有现有节点或原文能明确支持时才使用 status=supported，并同时给出 text、该根子树内的 source_unit_ids 和至少一条原文 support。',
    '材料不足时使用 status=uncertain；可把推测写入 suggestion，但它不能成为事实字段。',
    '',
    '【PFIE 根与子树】',
    dataBlock(JSON.stringify(triples, null, 2)),
    '',
    '【交底书原文】',
    dataBlock(sourceText),
    '',
    '请严格输出 JSON：{ cores: [{ root_id, core_problem, core_insight, core_solution, core_effect }] }，四个核心字段均使用上述对象结构。',
  ].join('\n')
}

/**
 * 调用模型生成每个顶层构思的派生核心摘要。
 * @param port - 专利域模型端口。
 * @param triples - 当前 PFIE。
 * @param sourceText - 当前原文。
 * @param options - 取消信号与温度。
 * @returns 已校验、绑定版本的摘要。
 * @throws 调用方取消时原样抛出取消原因或 AbortError。
 */
export async function requestPfeCoreViews(
  port: PatentModelPort,
  triples: readonly PFETriple[],
  sourceText: string,
  options: { readonly signal?: AbortSignal; readonly temperature?: number } = {},
): Promise<PfeCoreViewsOutcome> {
  const call = await collectPfeModelText(port, buildCorePrompt(triples, sourceText), options.signal, {
    temperature: options.temperature ?? 0.1,
    schema: CORE_SCHEMA,
  })
  if (!call.ok) return call
  const parsed = tryParseJson(call.raw)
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
      ...renderCoreField('问题', view.coreProblem),
      ...renderCoreField('发明认知', view.coreInsight),
      ...renderCoreField('方案原理', view.coreSolutionPrinciple),
      ...renderCoreField('效果', view.coreEffect),
    )
  }
  return lines.join('\n')
}

function renderCoreField(label: string, field: PfeCoreField): string[] {
  if (field.status === 'uncertain') {
    return [`- ${label}：待确认${field.suggestion === undefined ? '' : `（模型建议：${field.suggestion}）`}`]
  }
  return [
    `- ${label}：${field.text}`,
    `  - 依据节点：${field.sourceUnitIds.join('、')}`,
    ...field.support.map(item => `  - 原文支持：${item.quote}`),
  ]
}
