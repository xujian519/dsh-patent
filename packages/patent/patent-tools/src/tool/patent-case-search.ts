/**
 * `patent_case_search` tool: full-text patent case-law search over the external
 * knowledge.db (documents/chunks/docs_fts, FTS5 BM25 first). Ported from Sati's
 * patentCaseSearch.ts. The semantic (embedding) recall path is not ported — dsh
 * ships keyword/FTS only (see the P1.3 package scope).
 * @module @deepseek-ai/dsh-patent-tools/tool/patent-case-search
 */

import { existsSync } from 'node:fs'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { InferValue, ToolDefinition } from '@deepseek-ai/dsh-tools'
import { errorMessage } from '@deepseek-ai/dsh-value'
import { toJsonValue } from './internal/json-value.ts'
import type { CaseLawDocType, CaseLawHit, CaseLawSearchOptions, CorpusInfo } from '@deepseek-ai/dsh-patent-knowledge'
import type { SearchStrategy } from '@deepseek-ai/dsh-patent-core'
import { PatentToolError } from '../error.ts'
import { CORPUS_SCHEMA, renderCorpusLine } from './internal/corpus.ts'
import { knowledgeInstallGuidance, truncateSnippet } from './internal/knowledge.ts'
import { resolveResultLimit } from './internal/query-limit.ts'

/** Input for the patent_case_search tool. */
export type PatentCaseSearchInput = {
  /** Search keywords (e.g. 创造性 三步法, 技术启示, 区别特征 预料不到的效果). */
  query: string
  /** Document-kind filter: case=invalidation decision, judgment=patent ruling. */
  doc_type?: CaseLawDocType
  /** Court substring filter (e.g. 最高人民法院; applies to judgment rows). */
  court?: string
  /** Result cap (default 5, max 10). */
  limit?: number
  /** Attach hit snippets (default true, truncated to ~800 chars). */
  include_content?: boolean
}

/** One case-law search result schema. */
const RESULT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    documentId: { type: 'string', required: true },
    docType: { type: 'string', required: true },
    title: { type: 'string', required: true },
    decisionNumber: { type: 'string' },
    caseNumber: { type: 'string' },
    court: { type: 'string' },
    source: { type: 'string' },
    charCount: { type: 'integer', required: true },
    snippet: { type: 'string' },
    ftsRank: { type: 'number' },
    via: { type: 'string', required: true, enum: ['fts', 'like'] },
  },
} as const

/** Normalized retrieval strategy schema. */
const SEARCH_STRATEGY_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    /** 本次检索的查询串。 */
    query: { type: 'string', required: true },
    /** IPC 分类号（检索范围），如 ["G06"]。 */
    ipc: { type: 'array', items: { type: 'string' } },
    /** 检索关键词。 */
    keywords: { type: 'array', items: { type: 'string' } },
    /** 结构化过滤条件。 */
    filters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        docType: { type: 'string' },
        court: { type: 'string' },
      },
    },
    /** 命中数。 */
    hits: { type: 'number' },
  },
} as const

/** Output schema of `patent_case_search`; the exported output type is inferred from it. */
const PATENT_CASE_SEARCH_OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    total: { type: 'integer', required: true },
    results: { type: 'array', required: true, items: RESULT_SCHEMA },
    dbPath: { type: 'string' },
    /** 语料新鲜度（上游索引时间、schema 版本、规模与本机副本时间）；知识库未接线时省略。 */
    corpus: CORPUS_SCHEMA,
    /** 标准化检索策略记录。 */
    searchStrategy: { ...SEARCH_STRATEGY_SCHEMA, required: true },
  },
} as const

/** Output of the patent_case_search tool. */
export type PatentCaseSearchOutput = InferValue<typeof PATENT_CASE_SEARCH_OUTPUT_SCHEMA>

/** Injected case-law search (tests override; production wires ctx.patentKnowledge.caseLawSearch). */
export type PatentCaseSearchDeps = {
  search?: ((query: string, options?: CaseLawSearchOptions) => CaseLawHit[]) | undefined
  /** Resolved knowledge.db path, used for the setup-required check and surfaced as the output's `dbPath` field. */
  dbPath?: string | undefined
  /** Corpus freshness reader (production: ctx.patentKnowledge.corpusInfo). */
  corpusInfo?: (() => CorpusInfo) | undefined
}

const INSTALL_GUIDANCE = knowledgeInstallGuidance('判例库')

function toResult(hit: CaseLawHit, includeContent: boolean): PatentCaseSearchOutput['results'][number] {
  return {
    documentId: hit.documentId,
    docType: hit.docType,
    title: hit.title,
    ...(hit.decisionNumber !== undefined ? { decisionNumber: hit.decisionNumber } : {}),
    ...(hit.caseNumber !== undefined ? { caseNumber: hit.caseNumber } : {}),
    ...(hit.court !== undefined ? { court: hit.court } : {}),
    ...(hit.source !== undefined ? { source: hit.source } : {}),
    charCount: hit.charCount,
    ...(includeContent ? { snippet: truncateSnippet(hit.snippet) } : {}),
    ...(hit.ftsRank !== undefined && hit.ftsRank !== null ? { ftsRank: hit.ftsRank } : {}),
    via: hit.via,
  }
}

const DESCRIPTION = '检索本地专利判例全文（无效复审决定/专利判决，knowledge.db，FTS5 BM25 优先）。用于无效宣告分析、OA 答复时检索相似在先决定的理由论证与证据认定。支持 doc_type（case=无效决定/judgment=判决）与 court（法院，仅适用于判决；doc_type=case 与 court 同时给出按 invalid_tool_input 拒绝）过滤。默认排除 wiki 审查标准卡片（审查标准请用 patent_wiki_search）。检索端口缺失或库路径不存在报 setup_required，检索执行异常报 tool_execution_failed。输出另带 corpus（上游索引时间、schema 版本、规模与本机副本时间），报告要写明所引判例出自哪一版语料时用它，不要用调用时间代替。'

/** Render the canonical case-search value into model-facing prose. */
function renderCaseSearch(value: Pick<PatentCaseSearchOutput, 'results' | 'searchStrategy' | 'corpus'>): string {
  const header = [
    `**patent_case_search** — ${value.results.length} result(s):`,
    ...(value.corpus === undefined ? [] : [renderCorpusLine(value.corpus)]),
  ]
  let line = `检索式：${value.searchStrategy.query}`
  const ipc = value.searchStrategy.ipc ?? []
  /* v8 ignore next -- this tool never writes an IPC field into its search strategy */
  if (ipc.length > 0) line += `（IPC ${ipc.join('、')}）`
  header.push(line)
  if (value.results.length === 0) {
    return [...header, '', '0 条判例命中；换个检索词或放宽过滤再查，命中为空不得据此下结论。'].join('\n')
  }
  const rows = value.results.map((r) => {
    const lines = [`## ${r.title}`]
    lines.push(`**documentId**: ${r.documentId} · ${r.docType} · via ${r.via}`)
    if (r.decisionNumber) lines.push(`**decision**: ${r.decisionNumber}`)
    if (r.caseNumber) lines.push(`**case**: ${r.caseNumber}`)
    if (r.court) lines.push(`**court**: ${r.court}`)
    if (r.source) lines.push(`**source**: ${r.source}`)
    if (r.snippet) lines.push(r.snippet)
    return lines.join('\n')
  })
  return [...header, '', rows.join('\n\n---\n\n')].join('\n')
}

/**
 * Build the `patent_case_search` tool over an injectable case-law search function.
 * @param deps - the case-law search function plus the resolved knowledge.db path.
 * @returns a registry-ready tool definition.
 */
export function createPatentCaseSearchTool(deps: PatentCaseSearchDeps): ToolDefinition {
  return defineTool({
    name: 'patent_case_search',
    description: DESCRIPTION,
    parameters: {
      query: { type: 'string', required: true, description: '检索关键词（如 创造性 三步法、技术启示、区别特征 预料不到的效果）' },
      doc_type: { type: 'string', enum: ['case', 'judgment'], description: '文档类型过滤：case=无效复审决定，judgment=专利判决（缺省全部）' },
      court: { type: 'string', description: '审理法院过滤（子串匹配，如 最高人民法院）' },
      limit: { type: 'number', description: '返回条数上限（默认 5，最大 10）' },
      include_content: { type: 'boolean', description: '是否附命中片段（默认 true，截断约 800 字）' },
    },
    output: {
      schema: PATENT_CASE_SEARCH_OUTPUT_SCHEMA,
      render: (_args, value) => [{ type: 'text', text: renderCaseSearch(value) }],
    },
    // oxlint-disable-next-line typescript/require-await -- tool contract requires async execute
    async execute(args) {
      if (deps.search === undefined) {
        throw new PatentToolError('setup_required', INSTALL_GUIDANCE, { tool: 'patent_case_search' })
      }
      if (deps.dbPath !== undefined && !existsSync(deps.dbPath)) {
        throw new PatentToolError('setup_required', INSTALL_GUIDANCE, { tool: 'patent_case_search' })
      }
      if (args.doc_type === 'case' && args.court !== undefined && args.court.trim() !== '') {
        throw new PatentToolError(
          'invalid_tool_input',
          'patent_case_search: doc_type=case 是无效复审决定，没有审理法院；court 只适用于判决（doc_type=judgment）。去掉 doc_type 或改查 judgment。',
          { tool: 'patent_case_search' },
        )
      }
      const limit = resolveResultLimit(args.limit, 5, 10)
      const includeContent = args.include_content ?? true
      let hits: CaseLawHit[]
      try {
        hits = deps.search(args.query, { limit, ...(args.doc_type !== undefined ? { docType: args.doc_type } : {}), ...(args.court !== undefined ? { court: args.court } : {}), excludeSource: 'wiki' })
      } catch (err) {
        throw new PatentToolError('tool_execution_failed', `判例检索失败：${errorMessage(err)}`, {
          tool: 'patent_case_search',
          cause: errorMessage(err),
        })
      }
      const searchStrategy: SearchStrategy = {
        query: args.query,
        ...(args.doc_type !== undefined || args.court !== undefined
          ? {
            filters: {
              ...(args.doc_type !== undefined ? { docType: args.doc_type } : {}),
              ...(args.court !== undefined ? { court: args.court } : {}),
            },
          }
          : {}),
        ...(hits.length > 0 ? { hits: hits.length } : {}),
      }
      let corpus: CorpusInfo | undefined
      if (deps.corpusInfo !== undefined) {
        try {
          corpus = deps.corpusInfo()
        } catch (err) {
          const detail = errorMessage(err)
          throw new PatentToolError('setup_required', `${INSTALL_GUIDANCE}（读取语料信息失败：${detail}）`, {
            tool: 'patent_case_search',
            cause: detail,
          })
        }
      }
      return {
        total: hits.length,
        results: hits.map(hit => toResult(hit, includeContent)),
        ...(deps.dbPath !== undefined ? { dbPath: deps.dbPath } : {}),
        ...(corpus === undefined ? {} : { corpus }),
        searchStrategy: toJsonValue(searchStrategy),
      }
    },
  })
}
