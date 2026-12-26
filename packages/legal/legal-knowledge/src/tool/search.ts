/**
 * `legal_knowledge_search` tool: query the deployment's legal knowledge base.
 *
 * Keeps the service free of model-facing surface: this module owns the schema
 * and result rendering, and consumes the four query methods through
 * `LegalKnowledgeQuery`.
 * @module @deepseek-ai/dsh-legal-knowledge/tool/search
 */

import { HarnessError } from '@deepseek-ai/dsh-error'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { prepareSearchText } from '../shared/fts.ts'
import { normalizeFilterValue } from '../shared/search-normalize.ts'
import { resolveAsOf } from '../shared/validity.ts'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import type {
  CaseLawHit,
  GuidingCaseHit,
  JudicialInterpretationHit,
  LegalLevel,
  LegalRegulationHit,
} from '../types.ts'

/** Result families the tool can query. */
const LEGAL_KNOWLEDGE_SCOPES = [
  'case_law',
  'regulation',
  'judicial_interpretation',
  'guiding_case',
] as const

/** One query family. */
type LegalKnowledgeScope = (typeof LEGAL_KNOWLEDGE_SCOPES)[number]

/** Any hit the tool may return. */
type LegalKnowledgeHit = CaseLawHit | LegalRegulationHit | JudicialInterpretationHit | GuidingCaseHit

/** The slice of the service the tool consumes. */
type LegalKnowledgeQuery = {
  caseLawSearch: (
    query: string,
    options?: { limit?: number; docType?: 'judgment' | 'guiding'; court?: string; caseType?: string },
  ) => CaseLawHit[]
  legalSearch: (
    query: string,
    options?: { limit?: number; level?: LegalLevel; asOf?: string; includeUnverified?: boolean },
  ) => LegalRegulationHit[]
  judicialInterpretationSearch: (
    query: string,
    options?: {
      limit?: number
      interpretationType?: 'judicial-interpretation' | 'guiding-case'
      asOf?: string
      includeUnverified?: boolean
    },
  ) => JudicialInterpretationHit[]
  guidingCaseSearch: (query: string, limit?: number) => GuidingCaseHit[]
}

/** Tool output. */
export type LegalKnowledgeSearchOutput = {
  /** Queried family. */
  scope: LegalKnowledgeScope
  /** The query text that ran. */
  query: string
  /** Number of hits returned. */
  count: number
  /** Matching records, ranked by the backend. */
  hits: LegalKnowledgeHit[]
  /** One-paragraph result summary, including the empty-result meaning. */
  summary: string
}

/**
 * Thrown when the tool input cannot be used as a query.
 * Extends {@link HarnessError} so the identifier reaches `tool/result`.
 */
class LegalKnowledgeSearchToolError extends HarnessError {
  /**
   * @param code - stable failure identifier.
   * @param message - what is wrong with the input.
   */
  constructor(code: string, message: string) {
    super(message, code)
  }
}

/** Default result cap. */
const DEFAULT_LEGAL_KNOWLEDGE_LIMIT = 5

/** Maximum result cap. */
const MAX_LEGAL_KNOWLEDGE_LIMIT = 20

/** Maximum characters of query echoed into the summary. */
const MAX_QUERY_ECHO_LENGTH = 160

/** Maximum characters of one rendered hit field. */
const MAX_HIT_FIELD_LENGTH = 160

/** Maximum characters of a rendered body snippet. */
const MAX_HIT_TEXT_LENGTH = 320

const SCOPE_LABELS: Record<LegalKnowledgeScope, string> = {
  case_law: '案例',
  regulation: '法规条文',
  judicial_interpretation: '司法解释',
  guiding_case: '指导性案例',
}

/** Filter fields accepted by each scope. */
const FILTER_SCOPES: Record<
  'asOf' | 'level' | 'docType' | 'court' | 'caseType' | 'interpretationType',
  readonly LegalKnowledgeScope[]
> = {
  asOf: ['regulation', 'judicial_interpretation'],
  level: ['regulation'],
  docType: ['case_law'],
  court: ['case_law'],
  caseType: ['case_law'],
  interpretationType: ['judicial_interpretation'],
}

/** Every optional filter field the tool schema declares. */
const FILTER_FIELDS = [
  'asOf',
  'level',
  'docType',
  'court',
  'caseType',
  'interpretationType',
] as const

const DESCRIPTION = [
  '- 检索本部署的法律知识库，覆盖法规条文、裁判文书、司法解释与指导性案例四类记录。',
  '- 法规与司法解释结果带 `validity`（in-force/expired/not-yet-effective/unverified），可用 `asOf` 按指定日期判断有效性。',
  '- 检索结果是部署数据：空结果表示本部署的知识库未命中，不证明该规范或案例不存在；引用前仍需回到官方法源核验原文。',
  '- `via` 说明命中通道（fts 全文、like 降级匹配、memory 内存记录）；结果已按当前后端从相关到不相关排序，`relevanceScore` 只在同一 `via` 内解释：fts 的 BM25 越小越相关，memory 的匹配词数越大越相关，like 不以分数区分。',
  '',
  'Usage notes:',
  '  - 先用法条检索确定现行有效条文，再用案例检索补充适用方式；不要颠倒。',
  '  - 过滤参数仅适用于对应 scope：case_law 支持 docType/court/caseType，regulation 支持 level/asOf，judicial_interpretation 支持 interpretationType/asOf，guiding_case 不接受过滤；传入不匹配参数会返回错误。',
  '  - 逐条引用时同时给出条目 id（regulationId/caseId/interpretationId）与条文或案号。',
  '  - 单次最多返回 20 条；需要更多时缩小查询范围，而不是重复同一查询。',
].join('\n')

/**
 * Create the `legal_knowledge_search` tool.
 * @param knowledge - the legal-knowledge service or an equivalent query surface.
 * @returns the tool definition.
 */
export function createLegalKnowledgeSearchTool(knowledge: LegalKnowledgeQuery): ToolDefinition {
  return defineTool({
    name: 'legal_knowledge_search',
    description: DESCRIPTION,
    parameters: {
      query: { type: 'string', description: '检索关键词或短语', required: true },
      scope: {
        type: 'string',
        description: '检索的记录类别（默认 regulation）',
        enum: [...LEGAL_KNOWLEDGE_SCOPES],
      },
      limit: {
        type: 'number',
        description: `返回条数上限（1-${MAX_LEGAL_KNOWLEDGE_LIMIT}，默认 ${DEFAULT_LEGAL_KNOWLEDGE_LIMIT}）`,
      },
      asOf: { type: 'string', description: '有效性判断日期 YYYY-MM-DD（仅法规与司法解释）' },
      level: {
        type: 'string',
        description: '法规层级过滤（仅 regulation）',
        enum: ['法律', '行政法规', '司法解释', '地方性法规', '部门规章', '其他'],
      },
      docType: {
        type: 'string',
        description: '文书类型过滤（仅 case_law）',
        enum: ['judgment', 'guiding'],
      },
      court: { type: 'string', description: '法院名称片段（仅 case_law）' },
      caseType: { type: 'string', description: '案件类型精确值（仅 case_law）' },
      interpretationType: {
        type: 'string',
        description: '司法解释类型过滤（仅 judicial_interpretation）',
        enum: ['judicial-interpretation', 'guiding-case'],
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          scope: { type: 'string' },
          query: { type: 'string' },
          count: { type: 'number' },
          hits: {
            type: 'array',
            items: { type: 'object', additionalProperties: true },
          },
          summary: { type: 'string' },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: renderOutput(value as LegalKnowledgeSearchOutput),
      }],
    },
    execute: (input): Promise<LegalKnowledgeSearchOutput> => {
      const query = prepareSearchText(input.query)
      if (query.length === 0) {
        throw new LegalKnowledgeSearchToolError('empty-query', 'query 不能为空')
      }
      const scope = input.scope ?? 'regulation'
      validateScopeFilters(scope, input)
      const limit = input.limit === undefined
        ? DEFAULT_LEGAL_KNOWLEDGE_LIMIT
        : Math.min(MAX_LEGAL_KNOWLEDGE_LIMIT, Math.max(1, Math.trunc(input.limit)))
      const rawAsOf = normalizeFilterValue(input.asOf)
      let asOf: string | undefined
      if (rawAsOf !== undefined && (scope === 'regulation' || scope === 'judicial_interpretation')) {
        try {
          asOf = resolveAsOf(rawAsOf)
        } catch (error) {
          /* v8 ignore next -- resolveAsOf throws Error instances */
          const message = error instanceof Error ? error.message : String(error)
          throw new LegalKnowledgeSearchToolError('invalid-as-of', message)
        }
      }

      const hits = searchScope(knowledge, scope, query, limit, {
        ...(asOf !== undefined ? { asOf } : {}),
        ...(input.level !== undefined ? { level: input.level } : {}),
        ...(input.docType !== undefined ? { docType: input.docType } : {}),
        ...(input.court !== undefined ? { court: input.court } : {}),
        ...(input.caseType !== undefined ? { caseType: input.caseType } : {}),
        ...(input.interpretationType !== undefined ? { interpretationType: input.interpretationType } : {}),
      })

      return Promise.resolve({
        scope,
        query,
        count: hits.length,
        hits,
        summary: renderSummary(scope, query, hits.length),
      })
    },
  })
}

/** Reject filter fields that the selected scope does not consume. */
function validateScopeFilters(
  scope: LegalKnowledgeScope,
  input: Partial<Record<(typeof FILTER_FIELDS)[number], unknown>>,
): void {
  for (const field of FILTER_FIELDS) {
    if (input[field] === undefined) continue
    const allowed = FILTER_SCOPES[field]
    if (!allowed.includes(scope)) {
      throw new LegalKnowledgeSearchToolError(
        'invalid_tool_input',
        `${field} 仅适用于 ${allowed.join(' / ')} scope，当前 scope 为 ${scope}`,
      )
    }
  }
}

/** Options shared by the two dated scopes. */
type SearchFilters = {
  asOf?: string
  level?: LegalLevel
  docType?: 'judgment' | 'guiding'
  court?: string
  caseType?: string
  interpretationType?: 'judicial-interpretation' | 'guiding-case'
}

/** Dispatch one query to the selected family. */
function searchScope(
  knowledge: LegalKnowledgeQuery,
  scope: LegalKnowledgeScope,
  query: string,
  limit: number,
  filters: SearchFilters,
): LegalKnowledgeHit[] {
  switch (scope) {
    case 'case_law':
      return knowledge.caseLawSearch(query, {
        limit,
        ...(filters.docType !== undefined ? { docType: filters.docType } : {}),
        ...(filters.court !== undefined ? { court: filters.court } : {}),
        ...(filters.caseType !== undefined ? { caseType: filters.caseType } : {}),
      })
    case 'regulation':
      return knowledge.legalSearch(query, {
        limit,
        ...(filters.level !== undefined ? { level: filters.level } : {}),
        ...(filters.asOf !== undefined ? { asOf: filters.asOf } : {}),
      })
    case 'judicial_interpretation':
      return knowledge.judicialInterpretationSearch(query, {
        limit,
        ...(filters.interpretationType !== undefined ? { interpretationType: filters.interpretationType } : {}),
        ...(filters.asOf !== undefined ? { asOf: filters.asOf } : {}),
      })
    case 'guiding_case':
      return knowledge.guidingCaseSearch(query, limit)
  }
}

/**
 * Encode one display value as a single bounded line.
 * @param value - raw text to display.
 * @param maxLength - maximum characters after encoding.
 * @returns single-line text with control line breaks escaped.
 */
function encodeDisplayText(value: string, maxLength: number): string {
  const escaped = value
    .replaceAll('\\', '\\\\')
    .replace(/\u0000/g, '')
    .replace(/\r\n|\r|\n/g, '\\n')
    .replace(/\t/g, '\\t')
    .replace(/\u0085/g, '\\u0085')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
  const chars = Array.from(escaped)
  if (chars.length <= maxLength) return escaped
  return `${chars.slice(0, Math.max(0, maxLength - 1)).join('')}…`
}

/** Format a finite relevance score without non-JSON values. */
function formatScore(score: number): string {
  /* v8 ignore next -- lossless-JSON output validation rejects non-finite scores before rendering */
  return Number.isFinite(score) ? String(score) : 'n/a'
}

/** Render the result summary. */
function renderSummary(scope: LegalKnowledgeScope, query: string, count: number): string {
  const label = SCOPE_LABELS[scope]
  const safeQuery = encodeDisplayText(query, MAX_QUERY_ECHO_LENGTH)
  if (count === 0) {
    return `知识库未检索到${label}（查询：${safeQuery}）。空结果只说明本部署没有命中，不能据此认定该规范或案例不存在；请换用官方法源继续核验。`
  }
  return `知识库检索到 ${count} 条${label}（查询：${safeQuery}）。引用前请核对条目 id、条文或案号，并回到官方法源确认原文与现行有效性。`
}

/** Render the full model-visible tool output: summary and every hit's evidence fields. */
function renderOutput(output: LegalKnowledgeSearchOutput): string {
  const lines: string[] = [output.summary]
  if (output.hits.length === 0) return lines.join('\n')
  lines.push('', '── 命中记录 ──')
  output.hits.forEach((hit, index) => {
    lines.push(...renderHit(output.scope, hit, index + 1))
  })
  return lines.join('\n')
}

/** Render one hit with stable identifiers, evidence fields, validity, and body snippet. */
function renderHit(scope: LegalKnowledgeScope, hit: LegalKnowledgeHit, index: number): string[] {
  switch (scope) {
    case 'regulation': {
      const item = hit as LegalRegulationHit
      return [
        `[${index}] id=${encodeDisplayText(item.regulationId, MAX_HIT_FIELD_LENGTH)} | 法规=${encodeDisplayText(item.regulationName, MAX_HIT_FIELD_LENGTH)} | 条号=${item.articleNumber} | 层级=${encodeDisplayText(item.level, MAX_HIT_FIELD_LENGTH)} | validity=${item.validity} | via=${item.via} | relevanceScore=${formatScore(item.relevanceScore)}`,
        `    生效日=${encodeDisplayText(item.effectiveDate, MAX_HIT_FIELD_LENGTH)} | 失效日=${encodeDisplayText(item.expiryDate ?? '', MAX_HIT_FIELD_LENGTH)} | expired=${item.expired === undefined ? '未记录' : String(item.expired)}`,
        `    条文: ${encodeDisplayText(item.articleText, MAX_HIT_TEXT_LENGTH)}`,
      ]
    }
    case 'judicial_interpretation': {
      const item = hit as JudicialInterpretationHit
      return [
        `[${index}] id=${encodeDisplayText(item.interpretationId, MAX_HIT_FIELD_LENGTH)} | 司法解释=${encodeDisplayText(item.interpretationName, MAX_HIT_FIELD_LENGTH)} | 文号=${encodeDisplayText(item.documentNumber, MAX_HIT_FIELD_LENGTH)} | 类型=${item.interpretationType} | 条号=${item.articleNumber} | validity=${item.validity} | via=${item.via} | relevanceScore=${formatScore(item.relevanceScore)}`,
        `    发布机关=${encodeDisplayText(item.issuingBody, MAX_HIT_FIELD_LENGTH)} | 生效日=${encodeDisplayText(item.effectiveDate, MAX_HIT_FIELD_LENGTH)}`,
        `    条文: ${encodeDisplayText(item.articleText, MAX_HIT_TEXT_LENGTH)}`,
      ]
    }
    case 'case_law': {
      const item = hit as CaseLawHit
      return [
        `[${index}] id=${encodeDisplayText(item.caseId, MAX_HIT_FIELD_LENGTH)} | 案例=${encodeDisplayText(item.caseName, MAX_HIT_FIELD_LENGTH)} | 案号=${encodeDisplayText(item.caseNumber, MAX_HIT_FIELD_LENGTH)} | 法院=${encodeDisplayText(item.court, MAX_HIT_FIELD_LENGTH)} | 裁判日期=${encodeDisplayText(item.decisionDate, MAX_HIT_FIELD_LENGTH)} | 案件类型=${encodeDisplayText(item.caseType, MAX_HIT_FIELD_LENGTH)} | docType=${item.docType} | via=${item.via} | relevanceScore=${formatScore(item.relevanceScore)}`,
        `    正文: ${encodeDisplayText(item.fullText, MAX_HIT_TEXT_LENGTH)}`,
        ...(item.summary === undefined
          ? []
          : [`    摘要: ${encodeDisplayText(item.summary, MAX_HIT_TEXT_LENGTH)}`]),
      ]
    }
    case 'guiding_case': {
      const item = hit as GuidingCaseHit
      return [
        `[${index}] id=${encodeDisplayText(item.caseId, MAX_HIT_FIELD_LENGTH)} | 指导案例号=${encodeDisplayText(item.guidingCaseNumber, MAX_HIT_FIELD_LENGTH)} | 案例=${encodeDisplayText(item.caseName, MAX_HIT_FIELD_LENGTH)} | 法院=${encodeDisplayText(item.court, MAX_HIT_FIELD_LENGTH)} | 裁判日期=${encodeDisplayText(item.decisionDate, MAX_HIT_FIELD_LENGTH)} | 案件类型=${encodeDisplayText(item.caseType, MAX_HIT_FIELD_LENGTH)} | 相关法条=${encodeDisplayText(item.relatedLaws.join('、'), MAX_HIT_FIELD_LENGTH)} | via=${item.via} | relevanceScore=${formatScore(item.relevanceScore)}`,
        `    裁判要点: ${encodeDisplayText(item.keyPoints, MAX_HIT_TEXT_LENGTH)}`,
        `    全文: ${encodeDisplayText(item.fullText, MAX_HIT_TEXT_LENGTH)}`,
      ]
    }
  }
}
