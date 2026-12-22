/**
 * 按需 PFIE 探索工具。候选始终待人工确认，不进入事实层或正式撰写流程。
 * @module @deepseek-ai/dsh-patent-tools/tool/pfie-explore
 */

import type { PatentModelPort } from '@deepseek-ai/dsh-patent-core'
import { requestPfieCandidates } from '@deepseek-ai/dsh-patent-core'
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import {
  pfieCollectionSchema,
  preparePfieToolRequest,
  runPfieModelRequest,
} from './internal/pfie-tool.ts'
import { renderPfieExplore } from './internal/pfie-render.ts'

/** 探索工具依赖。 */
export type PfieExploreToolDeps = { model?: PatentModelPort }

/** 探索工具输入。 */
export type PfieExploreToolInput = {
  text: string
  pfe_triples: unknown[]
  source_unit_id: string
  operator: 'clarify' | 'decompose' | 'evaluate' | 'extend'
}

/** 探索工具输出。 */
export type PfieExploreToolOutput = {
  schema_version: number
  candidates: Array<Record<string, unknown>>
}

/**
 * 创建按需 PFIE 探索工具。
 * @param deps - 可注入的专利模型端口。
 * @returns 可注册的工具定义。
 */
export function createPfieExploreTool(deps: PfieExploreToolDeps = {}): ToolDefinition {
  return defineTool({
    name: 'pfie_explore',
    description: '围绕一个选定 PFIE 节点执行 clarify、decompose、evaluate 或 extend，产生 pending-inventor-confirmation 候选。候选按程序分配 id，与 pfe_triples、权利要求策略和说明书隔离；该工具在试点门槛通过前由部署配置保持关闭。',
    parameters: {
      text: { type: 'string', required: true, description: '技术交底书或技术方案原文。' },
      pfe_triples: { type: 'array', required: true, items: { type: 'json' }, description: '当前 PFIE 条目数组。' },
      source_unit_id: { type: 'string', required: true, description: '本次探索直接围绕的 PFIE 节点 id。' },
      operator: {
        type: 'string',
        required: true,
        enum: ['clarify', 'decompose', 'evaluate', 'extend'],
        description: 'clarify/decompose 对应 WHAT；evaluate 对应 SO WHAT；extend 对应 WHAT NEXT。',
      },
    },
    output: {
      schema: pfieCollectionSchema('candidates'),
      render: (_args, value) => [{ type: 'text', text: renderPfieExplore(value) }],
    },
    async execute(args, exec) {
      const request = preparePfieToolRequest('pfie_explore', args.text, args.pfe_triples, exec, deps.model)
      const outcome = await runPfieModelRequest(exec, 'pfie_explore', () => (
        requestPfieCandidates(request.model, request.triples, args.text, {
          sourceUnitId: args.source_unit_id,
          operator: args.operator,
          signal: exec.signal,
        })
      ))
      return {
        schema_version: 1,
        candidates: outcome.candidates.map(candidate => ({
          id: candidate.id,
          sourceUnitId: candidate.sourceUnitId,
          operator: candidate.operator,
          status: candidate.status,
          ...(candidate.problem === undefined ? {} : { problem: candidate.problem }),
          ...(candidate.insight === undefined ? {} : { insight: candidate.insight }),
          ...(candidate.features === undefined ? {} : { features: [...candidate.features] }),
          ...(candidate.effects === undefined ? {} : { effects: [...candidate.effects] }),
          rationale: candidate.rationale,
          references: [...candidate.references],
          support: candidate.support.map(quote => ({ ...quote })),
          pfeDigest: candidate.pfeDigest,
          sourceDigest: candidate.sourceDigest,
        })),
      }
    },
  })
}
