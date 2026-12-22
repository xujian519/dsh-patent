/** PFIE 旁路工具共用的文本渲染。 */

import { asJsonArray, asJsonRecord, readJsonString } from '@deepseek-ai/dsh-patent-core'
import { readPfieQuoteTexts, readPfieStringArray } from './pfie-tool.ts'

function renderCoreField(label: string, raw: unknown): string[] {
  const field = asJsonRecord(raw)
  if (field === undefined) return [`- ${label}：待确认`]
  if (readJsonString(field['status']) === 'uncertain') {
    const suggestion = readJsonString(field['suggestion'])
    return [`- ${label}：待确认${suggestion === undefined ? '' : `（模型建议：${suggestion}）`}`]
  }
  const sourceUnitIds = readPfieStringArray(field['sourceUnitIds'])
  const support = readPfieQuoteTexts(field['support']).map(text => `  - 原文支持：${text}`)
  return [
    `- ${label}：${readJsonString(field['text']) ?? ''}`,
    `  - 依据节点：${sourceUnitIds.join('、')}`,
    ...support,
  ]
}

/**
 * 渲染每个顶层构思的核心摘要。
 * @param value - 工具输出对象。
 * @returns 供模型读取的文本。
 */
export function renderPfieCoreSummary(value: Record<string, unknown>): string {
  const views = asJsonArray(value['views'])
  const lines = [
    `pfie_core_summary：${views.length} 个顶层构思。`,
    '这些摘要从每个根分别派生，只读，不改变 PFIE、权项策略或说明书。',
  ]
  for (const raw of views) {
    const view = asJsonRecord(raw)
    if (view === undefined) continue
    const derived = readPfieStringArray(view['derivedFromUnitIds'])
    lines.push(
      '',
      `## ${readJsonString(view['rootId']) ?? ''}`,
      `来源节点：${derived.join('、')}`,
      ...renderCoreField('问题', view['coreProblem']),
      ...renderCoreField('发明认知', view['coreInsight']),
      ...renderCoreField('方案原理', view['coreSolutionPrinciple']),
      ...renderCoreField('效果', view['coreEffect']),
    )
  }
  return lines.join('\n')
}

/**
 * 渲染待发明人确认的探索候选。
 * @param value - 工具输出对象。
 * @returns 供模型读取的文本。
 */
export function renderPfieExplore(value: Record<string, unknown>): string {
  const candidates = asJsonArray(value['candidates'])
  const lines = [
    `pfie_explore：${candidates.length} 条候选，状态均为 pending-inventor-confirmation。`,
    '候选与事实层隔离，发明人确认前不得写入 pfe_triples、权利要求策略或说明书。',
  ]
  for (const raw of candidates) {
    const candidate = asJsonRecord(raw)
    if (candidate === undefined) continue
    const features = readPfieStringArray(candidate['features'])
    const effects = readPfieStringArray(candidate['effects'])
    lines.push(
      '',
      `## ${readJsonString(candidate['id']) ?? ''} · ${readJsonString(candidate['operator']) ?? ''} · 来源 ${readJsonString(candidate['sourceUnitId']) ?? ''}`,
      `- 理由：${readJsonString(candidate['rationale']) ?? ''}`,
      ...(readJsonString(candidate['problem']) === undefined ? [] : [`- 问题：${readJsonString(candidate['problem'])}`]),
      ...(readJsonString(candidate['insight']) === undefined ? [] : [`- 发明认知：${readJsonString(candidate['insight'])}`]),
      ...(features.length === 0 ? [] : [`- 候选特征：${features.join('；')}`]),
      ...(effects.length === 0 ? [] : [`- 候选效果：${effects.join('；')}`]),
    )
    const supports = readPfieQuoteTexts(candidate['support'])
    if (supports.length === 0) lines.push('- 原文支持：无（属于模型建议）')
    for (const text of supports) lines.push(`- 原文支持：${text}`)
  }
  return lines.join('\n')
}
