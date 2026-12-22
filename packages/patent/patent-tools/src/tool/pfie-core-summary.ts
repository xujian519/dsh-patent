/**
 * 按需生成每个顶层 PFIE 构思的派生核心摘要。
 * @module @deepseek-ai/dsh-patent-tools/tool/pfie-core-summary
 */

import type { PatentModelPort } from '@deepseek-ai/dsh-patent-core'
import {
  asJsonArray,
  asJsonRecord,
  readJsonString,
  requestPfeCoreViews,
} from '@deepseek-ai/dsh-patent-core'
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import { PatentToolError } from '../error.ts'
import { preparePfieToolRequest } from './internal/pfie-tool.ts'

/** 工具依赖。 */
export type PfieCoreSummaryToolDeps = { model?: PatentModelPort }

/** 工具输入。 */
export type PfieCoreSummaryToolInput = { text: string; pfe_triples: unknown[] }

/** 工具输出。 */
export type PfieCoreSummaryToolOutput = {
  schema_version: number
  views: Array<Record<string, unknown>>
}

function render(value: { views: readonly unknown[] }): string {
  const lines = [
    `pfie_core_summary：${value.views.length} 个顶层构思。`,
    '这些摘要从每个根分别派生，只读，不改变 PFIE、权项策略或说明书。',
  ]
  for (const raw of value.views) {
    const view = asJsonRecord(raw)
    if (view === undefined) continue
    const derived = asJsonArray(view['derivedFromUnitIds'])
      .map(item => readJsonString(item))
      .filter((item): item is string => item !== undefined)
    lines.push(
      '',
      `## ${readJsonString(view['rootId']) ?? ''}`,
      `来源节点：${derived.join('、')}`,
      `- 问题：${readJsonString(view['coreProblem']) ?? ''}`,
      `- 发明认知：${readJsonString(view['coreInsight']) ?? ''}`,
      `- 方案原理：${readJsonString(view['coreSolutionPrinciple']) ?? ''}`,
      `- 效果：${readJsonString(view['coreEffect']) ?? ''}`,
    )
    for (const support of asJsonArray(view['support'])) {
      const quote = asJsonRecord(support)
      const text = quote === undefined ? undefined : readJsonString(quote['quote'])
      if (text !== undefined) lines.push(`- 原文支持：${text}`)
    }
  }
  return lines.join('\n')
}

/**
 * 创建每个根的派生核心摘要工具。
 * @param deps - 可注入的专利模型端口。
 * @returns 可注册的工具定义。
 */
export function createPfieCoreSummaryTool(deps: PfieCoreSummaryToolDeps = {}): ToolDefinition {
  return defineTool({
    name: 'pfie_core_summary',
    description: '为每个没有 parentId 的顶层 PFIE 构思生成一份只读派生摘要。多根分别生成，不制造统一 T0，不把摘要写回 pfe_triples，也不作为权利要求的新特征来源。',
    parameters: {
      text: { type: 'string', required: true, description: '技术交底书或技术方案原文。' },
      pfe_triples: { type: 'array', required: true, items: { type: 'json' }, description: '当前 PFIE 条目数组。' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          schema_version: { type: 'integer', required: true },
          views: { type: 'array', required: true, items: { type: 'json' } },
        },
      },
      render: (_args, value) => [{ type: 'text', text: render(value) }],
    },
    async execute(args, exec) {
      const request = preparePfieToolRequest('pfie_core_summary', args.text, args.pfe_triples, exec, deps.model)
      const outcome = await requestPfeCoreViews(request.model, request.triples, args.text, { signal: exec.signal })
      if (!outcome.ok) {
        throw new PatentToolError('tool_execution_failed', outcome.message, { tool: 'pfie_core_summary' })
      }
      return {
        schema_version: 1,
        views: outcome.views.map(view => ({
          rootId: view.rootId,
          derivedFromUnitIds: [...view.derivedFromUnitIds],
          coreProblem: view.coreProblem,
          coreInsight: view.coreInsight,
          coreSolutionPrinciple: view.coreSolutionPrinciple,
          coreEffect: view.coreEffect,
          support: view.support.map(quote => ({ ...quote })),
          pfeDigest: view.pfeDigest,
          sourceDigest: view.sourceDigest,
        })),
      }
    },
  })
}
