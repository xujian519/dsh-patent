/**
 * Service Definition for the knowledge.db query seam (ctx.patentKnowledge):
 * case-law full-text search, legal full-text search, wiki-card lookups, and
 * knowledge-graph queries over node:sqlite, plus the patent-knowledge:install
 * data bootstrap (exported, never auto-run).
 *
 * The service owns no model-facing surface; consumers own tool schemas and
 * result rendering. All engines open the resolved knowledge.db read-only and
 * fail loud (KnowledgeDbVersionError) when the database is absent, unreadable,
 * or carries a mismatched schema version. Cached engines reopen when the
 * database file is replaced on disk. FTS degradations and wiki-scan warnings
 * are logged through the service logger.
 * @module @deepseek-ai/dsh-patent-knowledge
 */

import { statSync } from 'node:fs'
import { Context, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { errorMessage } from '@deepseek-ai/dsh-value'
import { resolveKnowledgePaths } from './config.ts'
import { CaseLawSearchEngine } from './case-law/case-law-search.ts'
import { CaseAnchorIndex, resolveCaseAnchorAssetPath } from './case-anchors/index.ts'
import type { CaseAnchor, CaseAnchorQuery } from './case-anchors/types.ts'
import { KnowledgeLawSearch } from './legal/knowledge-law-search.ts'
import { WikiCardLoader } from './patent/wiki-card-loader.ts'
import { KgStore } from './shared/kg-store.ts'
import { PatentKgAdapter } from './patent/patent-kg-adapter.ts'
import { readCorpusInfo } from './shared/corpus-info.ts'
import type { Config, CorpusInfo, KnowledgePaths } from './types.ts'
import { DEFAULT_NODE_CACHE_MAX_ENTRIES } from './shared/kg-store.ts'
import type { CaseLawHit, CaseLawSearchOptions } from './case-law/types.ts'
import type { LawSearchResult } from './legal/types.ts'
import type { KnowledgeLawSearchOptions } from './legal/knowledge-law-search.ts'
import type { WikiCardMeta } from './patent/wiki-card-loader.ts'
import type { KgNode } from './patent/types.ts'
import type { PatentKgSearchOptions, RelevantHit } from './patent/patent-kg-adapter.ts'

// Data-bootstrap command and database-open error (exported; the bin wraps install; never runs on load).
export { installKnowledgeDb } from './install.ts'
export { KnowledgeDbVersionError } from './shared/db-version.ts'
export type { InstallKnowledgeDbOptions, InstallResult, Config, CorpusInfo, KnowledgePaths } from './types.ts'

// Statutory validity helpers used by consumers to build queries and report visibility.
export { resolveAsOf } from './legal/validity.ts'
export type { LawValidity, LawValidityInput } from './legal/validity.ts'

// Case-law surface types.
export type { CaseLawChunk, CaseLawDocType, CaseLawHit, CaseLawRecord, CaseLawSearchOptions } from './case-law/types.ts'

// Case-anchor surface (types only; the loader reaches consumers through ctx.patentKnowledge).
export type { CaseAnchor, CaseAnchorQuery, CaseAnchorsDocument } from './case-anchors/types.ts'

// Legal surface types.
export type { KnowledgeDocType, KnowledgeLawSearchOptions } from './legal/knowledge-law-search.ts'
export type { LawCategory, LawLevel, LawRecord, LawSearchResult, LegalSearchSource } from './legal/types.ts'

// Knowledge-graph surface.
export { resolveNodeTypes } from './patent/patent-kg-adapter.ts'
export type { KgSearchOptions } from './shared/kg-store.ts'
export type { KgNeighbor } from './shared/kg/graph-traversal.ts'
export type { KgSchema, KgStoreIntrospection, KgStoreStatements } from './shared/kg/schema-introspector.ts'
export type { FtsHit, NodeRow } from './shared/kg/row-mapper.ts'
export type { PatentKgSearchOptions, RelevantHit } from './patent/patent-kg-adapter.ts'
export type { KgEdge, KgNode, KgNodeType } from './patent/types.ts'

// Patent wiki surface types (the loader reaches consumers through ctx.patentKnowledge).
export type { WikiCardContent, WikiCardLoaderOptions, WikiCardMeta } from './patent/wiki-card-loader.ts'

/**
 * Resolve `Config.nodeCacheMaxEntries` at load. The bound reaches the lazily
 * constructed `LruCache`, so an invalid value would otherwise surface as a
 * `RangeError` on the first graph query instead of during loading.
 * @param value - configured bound, or `undefined` for the default.
 * @returns the validated bound.
 */
function resolveNodeCacheMaxEntries(value: number | undefined): number {
  if (value === undefined) return DEFAULT_NODE_CACHE_MAX_ENTRIES
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error(`patent-knowledge Config: nodeCacheMaxEntries must be a positive integer, got ${String(value)}`)
  }
  return value
}

/**
 * PatentKnowledge service: the knowledge.db query seam (ctx.patentKnowledge).
 * It lazily opens the resolved knowledge.db read-only and delegates to the
 * ported engines; the engines close when the owning fiber unloads. Lazy DB
 * engines reopen after the database file is replaced on disk, and engine
 * warnings reach the Cordis logger. `wikiCardsIn`/`wikiContext` read the wiki
 * directory read-only without creating cache files.
 */
export class PatentKnowledge extends Service {
  /** Schema validates field types and bounds; {@link resolveKnowledgePaths} materializes every default once. */
  static Config: z<Config> = z.object({
    knowledgeDir: z.string(),
    sourceDbPath: z.string(),
    nodeCacheMaxEntries: z.natural().min(1),
  })

  /** Resolved on-disk paths (query db, wiki dir, install source). */
  readonly paths: KnowledgePaths

  /** Resolved node-cache bound (Config `nodeCacheMaxEntries`). */
  private readonly nodeCacheMaxEntries: number

  private caseLawEngine?: CaseLawSearchEngine | undefined
  private caseAnchors?: CaseAnchorIndex | undefined
  private lawEngine?: KnowledgeLawSearch | undefined
  private guidelineEngine?: KnowledgeLawSearch | undefined
  private kg?: KgStore | undefined
  private readonly wiki: WikiCardLoader
  /** Adapter that forwards engine warnings to the Cordis logger with a literal format string. */
  private readonly engineLogger: { warn: (message: string) => void }
  /** File-identity token of the database the cached engines were opened against. */
  private dbToken: string | undefined

  constructor(ctx: Context, config: Config = {}) {
    super(ctx, 'patentKnowledge')
    this.paths = resolveKnowledgePaths(config)
    this.nodeCacheMaxEntries = resolveNodeCacheMaxEntries(config.nodeCacheMaxEntries)
    this.engineLogger = { warn: (message) => { this.ctx.logger.warn('%s', message) } }
    this.wiki = new WikiCardLoader(this.paths.wikiDir, { logger: this.engineLogger })
    this.ctx.effect(() => () => { this.close() }, 'patent-knowledge: engines')
  }

  /**
   * Case-law full-text search over documents/chunks/docs_fts (FTS5 BM25 first,
   * LIKE fallback for short queries or a missing FTS index).
   * @param query - the search text.
   * @param options - result cap and doc_type/court/excludeSource filters.
   * @returns the de-duplicated hits in rank order.
   */
  caseLawSearch(query: string, options?: CaseLawSearchOptions): CaseLawHit[] {
    this.syncDbGeneration()
    return this.caseLaw().search(query, options)
  }

  /**
   * Search the shipped case-anchor index: representative decision summaries
   * grouped by topic and subtopic, generated from the cnlaw corpus. Anchors
   * are persuasive material, not sources of law; a produced document cites the
   * statute or Guidelines and uses an anchor only as a lead.
   * @param query - topic/subtopic and statute filters plus a result cap.
   * @returns matching anchors, newest decision number first within each topic.
   */
  caseAnchorSearch(query?: CaseAnchorQuery): CaseAnchor[] {
    return this.caseAnchorIndex().search(query)
  }

  /**
   * Legal full-text search over the law_article documents of knowledge.db.
   * @param query - the search text.
   * @param options - result cap, level filter, and point-in-time validity (`asOf`, `includeUnverified`).
   * @returns the de-duplicated hits in rank order.
   */
  legalSearch(query: string, options?: KnowledgeLawSearchOptions): LawSearchResult[] {
    this.syncDbGeneration()
    return this.law().search(query, options)
  }

  /**
   * Guideline full-text search over the guideline_rule documents of knowledge.db
   * (the 《专利审查指南》 chapters). Same engine and options as the law search,
   * scoped to that document type.
   * @param query - the search text.
   * @param options - result cap, level filter, and point-in-time validity (`asOf`, `includeUnverified`).
   * @returns the de-duplicated hits in rank order, each with its `filename` (file_path) for citation.
   */
  guidelineSearch(query: string, options?: KnowledgeLawSearchOptions): LawSearchResult[] {
    this.syncDbGeneration()
    return this.guideline().search(query, options)
  }

  /**
   * Read the resolved corpus's freshness and size (upstream index build time,
   * schema version, document/chunk counts, local copy time).
   * @returns the corpus facts; fields the database does not record are omitted.
   */
  corpusInfo(): CorpusInfo {
    this.syncDbGeneration()
    return readCorpusInfo(this.paths.queryDbPath)
  }

  /**
   * Wiki-card lookup under one directory prefix. An empty keyword lists the
   * prefix, which serves directory browsing.
   * @param prefix - directory prefix relative to the wiki root; empty searches all.
   * @param keyword - the keyword; empty lists the prefix.
   * @param limit - result cap.
   * @returns matching card metadata.
   */
  wikiCardsIn(prefix: string, keyword: string, limit: number = 10): WikiCardMeta[] {
    return this.wiki.searchIn(prefix, keyword, limit)
  }

  /**
   * Render one wiki card's body fragment for model context.
   * @param id - card id (relative path without `.md`).
   * @param maxChars - body cap before truncation.
   * @returns the rendered fragment, or an empty string when the card is absent.
   */
  wikiContext(id: string, maxChars: number = 1200): string {
    return this.wiki.formatAsContext(id, maxChars)
  }

  /**
   * Knowledge-graph keyword search with relation expansion.
   * @param query - the keyword.
   * @param options - keyword/expand limits and phrase-or-OR match mode.
   * @returns keyword hits plus expanded neighbors.
   */
  kgSearch(query: string, options?: PatentKgSearchOptions): RelevantHit[] {
    this.syncDbGeneration()
    return this.kgAdapter().searchRelevant(query, options)
  }

  /**
   * Knowledge-graph node lookup by id.
   * @param id - the node id.
   * @returns the node, or undefined when absent.
   */
  kgGetNode(id: string): KgNode | undefined {
    this.syncDbGeneration()
    return this.kgStore().getNode(id)
  }

  /**
   * Knowledge-graph nodes by type.
   * @param nodeType - the node type to list.
   * @param limit - result cap.
   * @returns the matching nodes.
   */
  kgListByType(nodeType: string, limit: number = 50): KgNode[] {
    this.syncDbGeneration()
    return this.kgStore().listByType(nodeType, limit)
  }

  /**
   * Knowledge-graph similar nodes of one node (similarity relations).
   * @param id - the node id.
   * @param limit - result cap.
   * @returns the neighbor nodes with their relation.
   */
  kgSimilarNodes(id: string, limit: number = 10): Array<{ node: KgNode; relation: string }> {
    this.syncDbGeneration()
    return this.kgAdapter().getSimilarNodes(id, limit)
  }

  /**
   * Knowledge-graph outgoing neighbors of one node.
   * @param id - the node id.
   * @param relation - optional relation filter.
   * @param limit - result cap.
   * @returns the outgoing neighbors.
   */
  kgNeighbors(id: string, relation?: string, limit: number = 20): Array<{ targetId: string; relation: string }> {
    this.syncDbGeneration()
    return this.kgAdapter().getNeighbors(id, relation, limit)
  }

  /** Lazy case-law engine (opens the resolved db read-only, fail-loud). */
  private caseLaw(): CaseLawSearchEngine {
    return (this.caseLawEngine ??= new CaseLawSearchEngine(this.paths.queryDbPath, { logger: this.engineLogger }))
  }

  /** Lazy case-anchor index over the shipped asset (a missing asset fails loud). */
  private caseAnchorIndex(): CaseAnchorIndex {
    if (this.caseAnchors === undefined) {
      const path = resolveCaseAnchorAssetPath()
      if (path === undefined) {
        throw new Error('patent-knowledge：随包资产 assets/case-anchors.json 缺失，安装不完整')
      }
      this.caseAnchors = CaseAnchorIndex.fromFile(path)
    }
    return this.caseAnchors
  }

  /** Lazy legal engine over knowledge.db law_article documents. */
  private law(): KnowledgeLawSearch {
    return (this.lawEngine ??= new KnowledgeLawSearch(this.paths.queryDbPath, { logger: this.engineLogger }))
  }

  /** Lazy guideline engine over knowledge.db guideline_rule documents (审查指南全文). */
  private guideline(): KnowledgeLawSearch {
    return (this.guidelineEngine ??= new KnowledgeLawSearch(this.paths.queryDbPath, {
      docTypes: ['guideline_rule'],
      logger: this.engineLogger,
    }))
  }

  /** Lazy knowledge-graph store. */
  private kgStore(): KgStore {
    return (this.kg ??= new KgStore(this.paths.queryDbPath, { nodeCacheMaxEntries: this.nodeCacheMaxEntries }))
  }

  /** Lazy knowledge-graph adapter over the store. */
  private kgAdapter(): PatentKgAdapter {
    return new PatentKgAdapter(this.kgStore())
  }

  /**
   * File-identity token of the database currently on disk (device, inode, mtime, size).
   * @returns a token that changes when the file is replaced or rewritten.
   */
  private dbFileToken(): string {
    try {
      const info = statSync(this.paths.queryDbPath, { bigint: true })
      return `${info.dev}:${info.ino}:${info.mtimeNs}:${info.size}`
    } catch (error) {
      // 库缺失或不可读时仍返回稳定标记，打开路径会由 openKnowledgeDb 抛出 KnowledgeDbVersionError。
      return `missing:${errorMessage(error)}`
    }
  }

  /** Close cached DB engines when the database file changed since they were opened. */
  private syncDbGeneration(): void {
    const token = this.dbFileToken()
    if (token === this.dbToken) return
    this.close()
    this.dbToken = token
  }

  /** Close every opened engine handle. */
  private close(): void {
    this.caseLawEngine?.close()
    this.caseLawEngine = undefined
    this.lawEngine?.close()
    this.lawEngine = undefined
    this.guidelineEngine?.close()
    this.guidelineEngine = undefined
    this.kg?.close()
    this.kg = undefined
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    patentKnowledge: PatentKnowledge
  }
}

export default PatentKnowledge
