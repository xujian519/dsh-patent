/**
 * 按需 PFIE 关系审查工具。结果只读、带原文引用和版本摘要，不进入默认披露流程。
 * @module @deepseek-ai/dsh-patent-tools/tool/pfie-relation-review
 */

import type { PatentModelPort } from '@deepseek-ai/dsh-patent-core'
import {
  asJsonArray,
  asJsonRecord,
  readJsonNumber,
  readJsonString,
  requestPfeRelationReview,
} from '@deepseek-ai/dsh-patent-core'
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import { PatentToolError } from '../error.ts'
import { preparePfieToolRequest, runPfieModelRequest } from './internal/pfie-tool.ts'

/** 工具依赖。 */
export type PfieRelationReviewToolDeps = { model?: PatentModelPort }

/** 工具输入。 */
export type PfieRelationReviewToolInput = {
  text: string
  pfe_triples: unknown[]
  unit_ids?: string[]
  max_units?: number
}

/** 工具输出。 */
export type PfieRelationReviewToolOutput = {
  schema_version: number
  pfe_digest: string
  source_digest: string
  findings: Array<Record<string, unknown>>
  coverage: Record<string, unknown>
}

function render(value: { findings: readonly unknown[]; coverage: unknown }): string {
  const coverage = asJsonRecord(value.coverage) ?? {}
  const counts = new Map<string, number>()
  for (const raw of value.findings) {
    const item = asJsonRecord(raw)
    const verdict = readJsonString(item?.['verdict']) ?? 'uncertain'
    counts.set(verdict, (counts.get(verdict) ?? 0) + 1)
  }
  const lines = [
    `pfie_relation_review：支持 ${counts.get('supported') ?? 0}，缺口 ${counts.get('gap') ?? 0}，无法判断 ${counts.get('uncertain') ?? 0}。`,
    `覆盖：请求 ${readJsonNumber(coverage['requestedUnits']) ?? 0}/${readJsonNumber(coverage['totalUnits']) ?? 0} 个节点，完整审查 ${readJsonNumber(coverage['reviewedUnits']) ?? 0} 个；无效支持 ${readJsonNumber(coverage['invalidSupportCount']) ?? 0} 条。`,
    '结果只读：不修改 pfe_triples，不触发工作流回退。',
  ]
  for (const raw of value.findings) {
    const item = asJsonRecord(raw)
    if (item === undefined) continue
    lines.push('', `- ${readJsonString(item['unitId']) ?? ''} · ${readJsonString(item['relation']) ?? ''} · ${readJsonString(item['verdict']) ?? 'uncertain'}：${readJsonString(item['reason']) ?? ''}`)
    for (const support of asJsonArray(item['support'])) {
      const quote = asJsonRecord(support)
      const text = quote === undefined ? undefined : readJsonString(quote['quote'])
      if (text !== undefined) lines.push(`  - 原文支持：${text}`)
    }
  }
  return lines.join('\n')
}

/**
 * 创建按需关系审查工具。
 * @param deps - 可注入的专利模型端口。
 * @returns 可注册的工具定义。
 */
export function createPfieRelationReviewTool(deps: PfieRelationReviewToolDeps = {}): ToolDefinition {
  return defineTool({
    name: 'pfie_relation_review',
    description: '只读审查 PFIE 单元的三组语义关系：发明认知是否体现为特征方案、方案是否针对技术问题、方案是否产生所写效果。模型负责语义判断，程序校验关系枚举、引用原文和 PFIE 版本；结果不修改 pfe_triples，也不触发回退。',
    parameters: {
      text: { type: 'string', required: true, description: '技术交底书或技术方案原文。' },
      pfe_triples: { type: 'array', required: true, items: { type: 'json' }, description: '待审查的 PFIE 条目数组。' },
      unit_ids: { type: 'array', items: { type: 'string' }, description: '可选显式节点列表；省略时按 PFIE 顺序选择。' },
      max_units: { type: 'integer', description: '可选正整数上限；省略时审查全部请求节点。' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          schema_version: { type: 'integer', required: true },
          pfe_digest: { type: 'string', required: true },
          source_digest: { type: 'string', required: true },
          findings: { type: 'array', required: true, items: { type: 'json' } },
          coverage: { type: 'object', required: true, additionalProperties: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: render(value) }],
    },
    async execute(args, exec) {
      const request = preparePfieToolRequest('pfie_relation_review', args.text, args.pfe_triples, exec, deps.model)
      const outcome = await runPfieModelRequest(exec, 'pfie_relation_review', () => (
        requestPfeRelationReview(request.model, request.triples, args.text, {
          ...(args.unit_ids === undefined ? {} : { unitIds: args.unit_ids }),
          ...(args.max_units === undefined ? {} : { maxUnits: args.max_units }),
          signal: exec.signal,
        })
      ))
      if (!outcome.ok) {
        throw new PatentToolError('tool_execution_failed', outcome.message, { tool: 'pfie_relation_review' })
      }
      return {
        schema_version: outcome.review.schemaVersion,
        pfe_digest: outcome.review.pfeDigest,
        source_digest: outcome.review.sourceDigest,
        findings: outcome.review.findings.map(item => ({
          unitId: item.unitId,
          relation: item.relation,
          verdict: item.verdict,
          reason: item.reason,
          support: item.support.map(quote => ({ ...quote })),
        })),
        coverage: {
          ...outcome.review.coverage,
          requestedUnitIds: [...outcome.review.coverage.requestedUnitIds],
          reviewedUnitIds: [...outcome.review.coverage.reviewedUnitIds],
        },
      }
    },
  })
}
