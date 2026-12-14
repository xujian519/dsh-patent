/**
 * `search_patent_figure` tool: keyword search over the analyzed figure index
 * (produced by analyze_patent_figure). Ported from Sati's searchPatentFigure.ts.
 *
 * The Sati vector/hybrid retrieval path (EmbeddingClient) is not ported — dsh
 * ships keyword-only retrieval. The index file (\`.sati/figures-index.json\`) is
 * loaded through the injected \`loadIndex\` dep (the integrator wires
 * figureIndexStore.load); the tool itself is free of filesystem I/O.
 * @module @deepseek-ai/dsh-patent-tools/tool/search-patent-figure
 */

import { basename } from 'node:path'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { InferValue, ToolDefinition } from '@deepseek-ai/dsh-tools'
import { PatentToolError } from '../error.ts'
import { callCwd, type ToolCwdResolver } from './internal/cwd.ts'
import { findMatterRoot } from './internal/matter-root.ts'
import { isDataRecord, namedLabel } from './internal/json-read.ts'
import { COMPONENT_SCHEMA, FIGURE_COMPONENT_KINDS } from './internal/figure-schemas.ts'
import type { FigureComponentKind } from './internal/figure-schemas.ts'
import { WARNINGS_SCHEMA } from './internal/tool-output.ts'
import { FIGURE_TYPE_NAMES, FIGURE_TYPES } from './analyze-patent-figure.ts'
import type { FigureComponent } from './analyze-patent-figure.ts'
import type { FigureIndexEntry, LoadFigureIndexResult } from '../figure/index-store.ts'

/** 附图索引工作区级共享，检索只返回当前案卷目录（含 `_matter-log.md` 的最近祖先）下的条目。 */

/** Input for the search_patent_figure tool. */
export type SearchPatentFigureInput = {
  /** 检索关键词（技术特征/部件名/附图标记；空串 = 按附图编号列出已分析附图，条数受 limit 约束）。 */
  query: string
  /** 返回条数上限（默认 5，最大 10）。 */
  limit?: number
}

/** One analyzed-figure search result schema. */
const RESULT_ITEM_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    figureNumber: { type: 'integer', required: true },
    figureType: { type: 'string', required: true, enum: FIGURE_TYPES },
    /** 附图图片路径（工作区相对路径）。 */
    imagePath: { type: 'string', required: true },
    /** 相关度 0-1（空查询 = 列表模式，usable ? 1 : 0.5）。 */
    score: { type: 'number', required: true },
    usable: { type: 'boolean', required: true },
    overallDescription: { type: 'string', required: true },
    figureDescription: { type: 'string', required: true },
    components: { type: 'array', required: true, items: COMPONENT_SCHEMA },
    warnings: WARNINGS_SCHEMA,
  },
} as const

/** Output schema of `search_patent_figure`; the exported output type is inferred from it. */
const SEARCH_PATENT_FIGURE_OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    query: { type: 'string', required: true },
    /** 返回条数。 */
    total: { type: 'integer', required: true },
    /** 当前案卷索引内的附图总数；其他案卷的条目已排除。 */
    indexedCount: { type: 'integer', required: true },
    /** 检索方式（当前仅 keyword；向量/混合检索未接入）。 */
    method: { type: 'string', required: true, enum: ['keyword'] },
    /** 非致命说明，无则省略。 */
    note: { type: 'string' },
    /** 非致命提示：空索引、无匹配，或索引规范化时丢弃的旧条目/组件；无则省略。 */
    hint: { type: 'string' },
    results: { type: 'array', required: true, items: RESULT_ITEM_SCHEMA },
  },
} as const

/** Output of the search_patent_figure tool. */
export type SearchPatentFigureOutput = InferValue<typeof SEARCH_PATENT_FIGURE_OUTPUT_SCHEMA>

/** One analyzed-figure search result. */
type SearchPatentFigureResultItem = SearchPatentFigureOutput['results'][number]

/** Injected figure-index loader (tests override; production wires ctx.storage). */
export type SearchPatentFigureDeps = {
  /** Load the analyzed figure index (empty entries when absent). */
  loadIndex: () => Promise<LoadFigureIndexResult>
  /** Working directory used to locate the current case. */
  cwd?: string
  /** Per-call working-directory resolver; the composition uses the session directory. */
  resolveCwd?: ToolCwdResolver
}

/** Whether a disk value is a known figure-component kind. */
function isFigureComponentKind(value: string): value is FigureComponentKind {
  return FIGURE_COMPONENT_KINDS.some(kind => kind === value)
}

/** Component fields declared by the search output schema. */
const COMPONENT_FIELDS = new Set(Object.keys(COMPONENT_SCHEMA.properties))

/**
 * Project one disk component onto the declared output fields.
 * @param value - raw disk component.
 * @param strippedFields - collector for protocol-extra field names.
 * @returns the normalized component, or undefined when required fields are invalid.
 */
function normalizeComponent(value: unknown, strippedFields: Set<string>): FigureComponent | undefined {
  if (!isDataRecord(value)) return undefined
  const { refNumber, name, kind, description } = value
  if (typeof refNumber !== 'string' || typeof name !== 'string' || typeof description !== 'string') return undefined
  if (typeof kind !== 'string' || !isFigureComponentKind(kind)) return undefined
  for (const key of Object.keys(value)) {
    if (!COMPONENT_FIELDS.has(key)) strippedFields.add(key)
  }
  return { refNumber, name, kind, description }
}

/** Maximum index entries whose normalization losses are spelled out in the hint. */
const MAX_INDEX_LOSS_ENTRIES = 3

/**
 * Join per-entry normalization losses into one bounded hint.
 *
 * Normalization covers the whole persisted index, not only the figures this call
 * returns, so the note count must not grow with the index file.
 * @param notes - loss notes collected while normalizing the persisted index.
 * @returns the notes for the model, or undefined when there are none.
 */
function renderIndexLossNotes(notes: readonly string[]): string | undefined {
  if (notes.length === 0) return undefined
  if (notes.length <= MAX_INDEX_LOSS_ENTRIES) return notes.join('；')
  const omitted = notes.length - MAX_INDEX_LOSS_ENTRIES
  return [...notes.slice(0, MAX_INDEX_LOSS_ENTRIES), `另有 ${String(omitted)} 张附图的索引问题未列出`].join('；')
}

/**
 * Normalize persisted index values at the search boundary.
 *
 * Version 1 indexes were validated more loosely than the tool output schema.
 * Unknown figure types are skipped; invalid components and non-string warnings
 * are dropped, and each affected entry contributes one bounded loss note.
 * @param loaded - raw index loader result.
 * @returns entries that satisfy the search output schema.
 */
function normalizeLoadedIndex(loaded: LoadFigureIndexResult): LoadFigureIndexResult {
  const notes = loaded.warning === undefined ? [] : [loaded.warning]
  const entries: FigureIndexEntry[] = []
  for (const entry of loaded.entries) {
    const analysis = entry.analysis
    if (!FIGURE_TYPES.includes(analysis.figureType)) {
      notes.push(`忽略附图 ${entry.imagePath}：未知 figureType ${JSON.stringify(analysis.figureType)}`)
      continue
    }
    const strippedFields = new Set<string>()
    let droppedComponents = 0
    const components: FigureComponent[] = []
    const rawComponents: readonly unknown[] = analysis.components
    for (const component of rawComponents) {
      const normalized = normalizeComponent(component, strippedFields)
      if (normalized === undefined) droppedComponents += 1
      else components.push(normalized)
    }
    const rawWarnings: readonly unknown[] = analysis.warnings
    const normalizedWarnings = rawWarnings.filter((warning): warning is string => typeof warning === 'string')
    const droppedWarnings = rawWarnings.length - normalizedWarnings.length
    const losses = [
      ...(droppedComponents > 0 ? [`忽略 ${String(droppedComponents)} 个非法组件`] : []),
      ...(strippedFields.size > 0
        ? [`剥离 ${String(strippedFields.size)} 个协议外字段（${[...strippedFields].slice(0, 3).join('、')}）`]
        : []),
      ...(droppedWarnings > 0 ? [`忽略 ${String(droppedWarnings)} 条非字符串 warning`] : []),
    ]
    if (losses.length > 0) notes.push(`附图 ${entry.imagePath}：${losses.join('；')}`)
    entries.push({ ...entry, analysis: { ...analysis, components, warnings: normalizedWarnings } })
  }
  const warning = renderIndexLossNotes(notes)
  return { entries, ...(warning === undefined ? {} : { warning }) }
}

const ASCII_TOKEN_RE = /[a-zA-Z0-9_]+/g
const CJK_CHAR_RE = /[\u3400-\u9fff]/g

/**
 * 分词：ASCII 词元（小写）+ CJK 单字 + 相邻二元组。
 * @param text - 待分词的文本。
 * @returns 词元列表。
 */
export function tokenizeFigureText(text: string): string[] {
  const tokens: string[] = []
  for (const match of text.toLowerCase().matchAll(ASCII_TOKEN_RE)) tokens.push(match[0])
  const chars = text.match(CJK_CHAR_RE) ?? []
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i]
    /* v8 ignore next -- match() returns a dense array; chars[i] is always defined. */
    if (ch === undefined) continue
    tokens.push(ch)
    if (i + 1 < chars.length) {
      const next = chars[i + 1]
      /* v8 ignore next -- guarded by i + 1 < chars.length, so next is always defined. */
      if (next !== undefined) tokens.push(ch + next)
    }
  }
  return tokens
}

/**
 * 将附图索引条目拼成可检索的图档文本（编号/类型/描述/组件/连接/附图说明/文件名）。
 * @param entry - 附图索引条目。
 * @returns 可检索的图档文本。
 */
function buildFigureDocumentText(entry: FigureIndexEntry): string {
  const analysis = entry.analysis
  const parts = [
    `图${analysis.figureNumber}`,
    FIGURE_TYPE_NAMES[analysis.figureType],
    analysis.overallDescription,
    ...analysis.components.map(component => `${component.refNumber} ${component.name} ${component.description}`),
    ...analysis.connections.map(connection => `${connection.source} ${connection.target} ${connection.description}`),
    analysis.figureDescription,
  ]
  parts.push(basename(entry.imagePath))
  return parts.join('\n')
}

/** 文档频率（含自身）反推 idf。 */
function computeIdf(docTokens: string[][]): Map<string, number> {
  const df = new Map<string, number>()
  for (const tokens of docTokens) {
    for (const token of new Set(tokens)) {
      df.set(token, (df.get(token) ?? 0) + 1)
    }
  }
  const total = docTokens.length
  const idf = new Map<string, number>()
  for (const [token, count] of df) {
    idf.set(token, Math.log(1 + total / (1 + count)))
  }
  return idf
}

/** 词项向量：idf × (1 + ln(1+tf))。 */
function termVector(tokens: string[], idf: Map<string, number>): Map<string, number> {
  const tf = new Map<string, number>()
  for (const token of tokens) tf.set(token, (tf.get(token) ?? 0) + 1)
  const vector = new Map<string, number>()
  for (const [token, count] of tf) {
    const weight = idf.get(token)
    if (weight === undefined) continue
    vector.set(token, weight * (1 + Math.log(1 + count)))
  }
  return vector
}

function sparseCosine(a: Map<string, number>, b: Map<string, number>): number {
  let dot = 0
  let normA = 0
  let normB = 0
  for (const [token, value] of a) {
    dot += value * (b.get(token) ?? 0)
    normA += value * value
  }
  for (const value of b.values()) normB += value * value
  if (normA === 0 || normB === 0) return 0
  return Math.max(0, dot / (Math.sqrt(normA) * Math.sqrt(normB)))
}

/** 空查询/全符号查询：按附图编号列出（usable 得分 1，否则 0.5）。 */
function listHits(entries: FigureIndexEntry[], limit: number): Array<{ entry: FigureIndexEntry; score: number }> {
  return entries
    .map(entry => ({ entry, score: entry.analysis.usable ? 1 : 0.5 }))
    .sort(
      (a, b) =>
        a.entry.analysis.figureNumber - b.entry.analysis.figureNumber ||
        a.entry.imagePath.localeCompare(b.entry.imagePath),
    )
    .slice(0, limit)
}

/**
 * 关键词检索附图索引条目（idf 加权余弦，0-1）。空查询走列表模式；零分条目过滤。
 * @param entries - the analyzed figure entries.
 * @param query - the search keywords (empty = list mode).
 * @param limit - max hits (>= 1).
 * @returns ranked hits in descending score order.
 */
export function retrieveFiguresKeyword(
  entries: FigureIndexEntry[],
  query: string,
  limit: number,
): Array<{ entry: FigureIndexEntry; score: number }> {
  if (entries.length === 0) return []
  const trimmed = query.trim()
  const documents = entries.map(buildFigureDocumentText)
  const queryTokens = tokenizeFigureText(trimmed)
  if (queryTokens.length === 0) return listHits(entries, limit)
  const docTokens = documents.map(tokenizeFigureText)
  const idf = computeIdf(docTokens)
  const queryVector = termVector(queryTokens, idf)
  const scores = docTokens.map(tokens => sparseCosine(queryVector, termVector(tokens, idf)))
  /* v8 ignore next -- scores is 1:1 with entries (both derive from documents), so the nullish fallback never fires. */
  const scored = entries.map((entry, index) => ({ entry, score: scores[index] ?? 0 }))
  return scored
    .filter(hit => hit.score > 0)
    .sort((a, b) => b.score - a.score || a.entry.analysis.figureNumber - b.entry.analysis.figureNumber)
    .slice(0, limit)
}

/**
 * Render the canonical search value into model-facing Markdown.
 * @param value - the figure search output to render.
 * @returns the rendered Markdown.
 */
export function renderSearchFigure(value: Pick<SearchPatentFigureOutput, 'hint' | 'results'>): string {
  if (value.results.length === 0) {
    return `search_patent_figure: 0 张附图命中。${value.hint ? `\n\n提示：${value.hint}` : ''}`
  }
  const rows = value.results.map((item) => {
    const lines = [
      `## 图${item.figureNumber}（${namedLabel(FIGURE_TYPE_NAMES, item.figureType)} · score ${item.score.toFixed(2)}${item.usable ? '' : ' · 需人工确认'}）`,
      `**image**: ${item.imagePath}`,
      item.overallDescription,
      '',
      item.figureDescription,
    ]
    if (item.components.length > 0) {
      lines.push('', '组件：' + item.components.map(component => `${component.refNumber} ${component.name}`).join('、'))
    }
    const warnings = item.warnings
    if (warnings.length > 0) {
      lines.push('', '**警告**', ...warnings.map(warning => `- ${warning}`))
    }
    return lines.join('\n')
  })
  const hint = value.hint ? `\n\n提示：${value.hint}` : ''
  return [`**search_patent_figure** — ${value.results.length} result(s):`, '', rows.join('\n\n---\n\n')].join('\n') + hint
}

/**
 * Result cap applied when a call omits its own `limit`.
 */
const DEFAULT_RESULT_LIMIT = 5

/**
 * Upper bound on `limit`: one call returns at most this many figures in
 * argument-free listing mode, whatever the caller asks for.
 */
const MAX_RESULT_LIMIT = 10

/**
 * Build the `search_patent_figure` tool over an injected index loader.
 * @param deps - the figure-index loader.
 * @returns a registry-ready tool definition.
 */
export function createSearchPatentFigureTool(deps: SearchPatentFigureDeps): ToolDefinition {
  return defineTool({
    name: 'search_patent_figure',
    description: '检索已分析的专利附图：按技术特征、部件名称或附图标记关键词返回最相关附图及其分析结果——附图编号、类型、组件与标号、附图说明。撰写说明书/具体实施方式时用于确认技术特征对应的附图与标记。索引由 analyze_patent_figure 写入（见 Config.figureIndexFile）。当前仅关键词检索（向量/语义检索未接入）。',
    parameters: {
      query: { type: 'string', required: true, description: '检索关键词（技术特征/部件名/附图标记；空串 = 按附图编号列出已分析附图，条数受 limit 约束）' },
      limit: { type: 'number', description: `返回条数上限（默认 ${String(DEFAULT_RESULT_LIMIT)}，最大 ${String(MAX_RESULT_LIMIT)}）` },
    },
    output: {
      schema: SEARCH_PATENT_FIGURE_OUTPUT_SCHEMA,
      render: (_args, value) => [{ type: 'text', text: renderSearchFigure(value) }],
    },
    async execute(args, exec) {
      let rawIndex: LoadFigureIndexResult
      try {
        rawIndex = await deps.loadIndex()
      } catch (error) {
        // 配置类失败（未接线的 fail-loud 桩）保留 setup_required 码，供按码路由的调用方判别。
        if (error instanceof PatentToolError && error.code === 'setup_required') throw error
        throw new PatentToolError(
          'tool_execution_failed',
          `读取附图索引失败：${error instanceof Error ? error.message : String(error)}`,
          { tool: 'search_patent_figure' },
        )
      }
      const caseDir = findMatterRoot(await callCwd(deps, exec))
      if (caseDir === undefined) {
        throw new PatentToolError(
          'invalid_tool_input',
          'search_patent_figure: 当前工作目录不在任何案卷内（未找到 _matter-log.md）。附图索引工作区级共享，检索必须按案卷隔离；请在案卷目录内调用。',
          { tool: 'search_patent_figure' },
        )
      }
      const own = rawIndex.entries.filter(entry => entry.caseDir === caseDir)
      const otherCaseCount = rawIndex.entries.length - own.length
      const indexedCount = own.length
      const loaded = normalizeLoadedIndex({ ...rawIndex, entries: own })
      const limit = Math.min(Math.max(args.limit ?? DEFAULT_RESULT_LIMIT, 1), MAX_RESULT_LIMIT)
      const query = args.query
      const hits = retrieveFiguresKeyword(loaded.entries, query, limit)
      const results: SearchPatentFigureResultItem[] = hits.map((hit) => {
        const analysis = hit.entry.analysis
        return {
          figureNumber: analysis.figureNumber,
          figureType: analysis.figureType,
          imagePath: analysis.imagePath,
          score: hit.score,
          usable: analysis.usable,
          overallDescription: analysis.overallDescription,
          figureDescription: analysis.figureDescription,
          components: analysis.components,
          warnings: analysis.warnings,
        }
      })

      let hint: string | undefined
      if (loaded.warning !== undefined) {
        hint = loaded.warning
      } else if (indexedCount === 0) {
        hint = otherCaseCount === 0
          ? '附图索引为空：尚未分析任何附图，先调用 analyze_patent_figure 写入索引。'
          : `索引含 ${String(otherCaseCount)} 张其他案卷或无案卷记录的附图，已排除；先在本案卷调用 analyze_patent_figure 写入索引。`
      } else if (results.length === 0 && query.trim() !== '') {
        hint = '未检索到匹配附图，可尝试更换关键词，或先分析更多附图。'
      }

      const output: SearchPatentFigureOutput = {
        query,
        total: results.length,
        indexedCount,
        method: 'keyword',
        ...(hint === undefined ? {} : { hint }),
        results,
      }
      return output
    },
  })
}
