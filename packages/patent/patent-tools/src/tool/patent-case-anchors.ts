/**
 * `patent_case_anchors` tool: look up representative decision summaries in the
 * shipped case-anchor index, grouped by topic. The index is generated from the
 * cnlaw decision corpus; an anchor is persuasive material and never a rule's
 * legal basis, so the render states that beside every result.
 * @module @deepseek-ai/dsh-patent-tools/tool/patent-case-anchors
 */

import { defineTool } from '@deepseek-ai/dsh-tools'
import type { InferValue, ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { CaseAnchor, CaseAnchorQuery } from '@deepseek-ai/dsh-patent-knowledge'
import { resolveResultLimit } from './internal/query-limit.ts'

/** Input for the patent_case_anchors tool. */
export type PatentCaseAnchorsInput = {
  /** Topic or subtopic name (创造性, 技术启示, 新颖性, 充分公开, 清楚与支持, 修改超范围, 证据认定…). */
  topic?: string
  /** Normalized statute label (A22.3, A22.2, A26.3, A26.4, A33, A9…). */
  basis?: string
  /** Result cap (default 8, max 30). */
  limit?: number
}

/** One anchor schema. */
const ANCHOR_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string', required: true },
    basis: { type: 'array', required: true, items: { type: 'string' } },
    topic: { type: 'string', required: true },
    subtopic: { type: 'string', required: true },
    proposition: { type: 'string', required: true },
    decisionNumber: { type: 'string', required: true },
    caseNumber: { type: 'string', required: true },
    decisionType: { type: 'string', required: true },
    result: { type: 'string', required: true },
    inventionName: { type: 'string', required: true },
    sourcePath: { type: 'string', required: true },
  },
} as const

/** Output schema of `patent_case_anchors`. */
const PATENT_CASE_ANCHORS_OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    total: { type: 'integer', required: true },
    anchors: { type: 'array', required: true, items: ANCHOR_SCHEMA },
    /** 索引性质说明，随结果输出，避免被当成法律依据。 */
    indexNote: { type: 'string', required: true },
  },
} as const

/** Output of the patent_case_anchors tool. */
export type PatentCaseAnchorsOutput = InferValue<typeof PATENT_CASE_ANCHORS_OUTPUT_SCHEMA>

/** Injected anchor search (production: ctx.patentKnowledge.caseAnchorSearch). */
export type PatentCaseAnchorsDeps = {
  search?: (query?: CaseAnchorQuery) => CaseAnchor[]
}

const INDEX_NOTE = '随包索引：从无效/复审决定语料机械抽取，未经人工核验；决定不是法律渊源，只作说服性参考，正式文书引用法条与审查指南。'

const DESCRIPTION = '按争点查询代表判例的要点句（无效/复审决定，随包索引）。用于 OA 答复、复审、无效答辩时先找到同争点的在先决定，再按决定号用 patent_case_search 取全文。支持 topic（主题/子主题：创造性、技术启示、区别特征、公知常识、新颖性、隐含公开、充分公开、清楚与支持、修改超范围、证据认定等）与 basis（法条标签：A22.3、A22.2、A26.3、A26.4、A33、A9）过滤。索引为机械抽取、未经人工核验，决定只作说服性参考，不是法律依据。'

/** Render the canonical anchor value into model-facing prose. */
function renderAnchors(value: Pick<PatentCaseAnchorsOutput, 'anchors' | 'indexNote'>): string {
  const header = [`**patent_case_anchors** — ${value.anchors.length} 条`, value.indexNote]
  if (value.anchors.length === 0) {
    return [...header, '', '0 条命中：该主题下没有收录的要点句，可改用 patent_case_search 全文检索。'].join('\n')
  }
  const rows = value.anchors.map((anchor) => {
    const title = anchor.decisionNumber === '' ? anchor.id : `第 ${anchor.decisionNumber} 号`
    const lines = [`## ${title}（${anchor.decisionType} · ${anchor.result}）`]
    lines.push(`**主题**：${anchor.topic} / ${anchor.subtopic} · **法条**：${anchor.basis.join('、')}`)
    lines.push(anchor.proposition)
    if (anchor.inventionName !== '') lines.push(`**涉案**：${anchor.inventionName}`)
    lines.push(`**来源**：${anchor.sourcePath}`)
    return lines.join('\n')
  })
  return [...header, '', rows.join('\n\n---\n\n')].join('\n')
}

/**
 * Build the `patent_case_anchors` tool over an injectable anchor search.
 * @param deps - the anchor search function.
 * @returns a registry-ready tool definition.
 */
export function createPatentCaseAnchorsTool(deps: PatentCaseAnchorsDeps): ToolDefinition {
  return defineTool({
    name: 'patent_case_anchors',
    description: DESCRIPTION,
    parameters: {
      topic: { type: 'string', description: '主题或子主题名（如 创造性、技术启示、区别特征、公知常识、新颖性、隐含公开、充分公开、修改超范围）' },
      basis: { type: 'string', description: '法条标签（如 A22.3、A22.2、A26.3、A26.4、A33、A9）' },
      limit: { type: 'number', description: '返回条数上限（默认 8，最大 30）' },
    },
    output: {
      schema: PATENT_CASE_ANCHORS_OUTPUT_SCHEMA,
      render: (_args, value) => [{ type: 'text', text: renderAnchors(value) }],
    },
    // oxlint-disable-next-line typescript/require-await -- tool contract requires async execute
    async execute(args) {
      const limit = resolveResultLimit(args.limit, 8, 30)
      const anchors = deps.search?.({
        ...(args.topic !== undefined ? { topic: args.topic } : {}),
        ...(args.basis !== undefined ? { basis: args.basis } : {}),
        limit,
      }) ?? []
      return {
        total: anchors.length,
        anchors: anchors.map(anchor => ({
          id: anchor.id,
          basis: [...anchor.basis],
          topic: anchor.topic,
          subtopic: anchor.subtopic,
          proposition: anchor.proposition,
          decisionNumber: anchor.decisionNumber,
          caseNumber: anchor.caseNumber,
          decisionType: anchor.decisionType,
          result: anchor.result,
          inventionName: anchor.inventionName,
          sourcePath: anchor.sourcePath,
        })),
        indexNote: INDEX_NOTE,
      }
    },
  })
}
