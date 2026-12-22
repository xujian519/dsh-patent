/**
 * 按需生成每个顶层 PFIE 构思的派生核心摘要。
 * @module @deepseek-ai/dsh-patent-tools/tool/pfie-core-summary
 */

import type { PatentModelPort, PfeCoreField } from '@deepseek-ai/dsh-patent-core'
import { requestPfeCoreViews } from '@deepseek-ai/dsh-patent-core'
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import {
  pfieCollectionSchema,
  preparePfieToolRequest,
  runPfieModelRequest,
} from './internal/pfie-tool.ts'
import { renderPfieCoreSummary } from './internal/pfie-render.ts'

/** 工具依赖。 */
export type PfieCoreSummaryToolDeps = { model?: PatentModelPort }

/** 工具输入。 */
export type PfieCoreSummaryToolInput = { text: string; pfe_triples: unknown[] }

/** 工具输出。 */
export type PfieCoreSummaryToolOutput = {
  schema_version: number
  views: Array<Record<string, unknown>>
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
      schema: pfieCollectionSchema('views'),
      render: (_args, value) => [{ type: 'text', text: renderPfieCoreSummary(value) }],
    },
    async execute(args, exec) {
      const request = preparePfieToolRequest('pfie_core_summary', args.text, args.pfe_triples, exec, deps.model)
      const outcome = await runPfieModelRequest(exec, 'pfie_core_summary', () => (
        requestPfeCoreViews(request.model, request.triples, args.text, { signal: exec.signal })
      ))
      return {
        schema_version: 1,
        views: outcome.views.map(view => ({
          rootId: view.rootId,
          derivedFromUnitIds: [...view.derivedFromUnitIds],
          coreProblem: coreFieldOutput(view.coreProblem),
          coreInsight: coreFieldOutput(view.coreInsight),
          coreSolutionPrinciple: coreFieldOutput(view.coreSolutionPrinciple),
          coreEffect: coreFieldOutput(view.coreEffect),
          pfeDigest: view.pfeDigest,
          sourceDigest: view.sourceDigest,
        })),
      }
    },
  })
}

function coreFieldOutput(field: PfeCoreField) {
  if (field.status === 'uncertain') {
    return {
      status: field.status,
      ...(field.suggestion === undefined ? {} : { suggestion: field.suggestion }),
    }
  }
  return {
    status: field.status,
    text: field.text,
    sourceUnitIds: [...field.sourceUnitIds],
    support: field.support.map(quote => ({ ...quote })),
  }
}
