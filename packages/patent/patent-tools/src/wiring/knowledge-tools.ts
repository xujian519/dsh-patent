/**
 * 知识检索、案卷锚点与知识库写入工具的注册。
 * @module @deepseek-ai/dsh-patent-tools/wiring/knowledge-tools
 */

import { existsSync } from 'node:fs'
import type { PatentKnowledge } from '@deepseek-ai/dsh-patent-knowledge'
import { registerPatentCaseAnchorsDeclaration } from '../managed-declarations.ts'
import { createPatentSearchTool } from '../tool/patent-search.ts'
import { createPatentMetadataTool } from '../tool/patent-metadata.ts'
import { createPatentLegalStatusTool } from '../tool/patent-legal-status.ts'
import { createPatentCaseSearchTool } from '../tool/patent-case-search.ts'
import { createPatentCaseAnchorsTool } from '../tool/patent-case-anchors.ts'
import { createLawSearchTool } from '../tool/law-search.ts'
import { createPatentCorpusStatusTool } from '../tool/patent-corpus-status.ts'
import { createPatentWikiSearchTool, type PatentWikiSearchDeps } from '../tool/patent-wiki-search.ts'
import { createPatentKgQueryTool, type KgAdapter } from '../tool/patent-kg-query.ts'
import { PatentToolWiring } from './types.ts'

/**
 * Register search, metadata, legal-status, and knowledge tools.
 * @param wiring - services and paths resolved by {@link registerPatentTools}.
 */
export function registerKnowledgeTools(wiring: PatentToolWiring): void {
  // Search / metadata / legal status: default to the nuo engine (no service needed).
  // All three add the CNIPR channel as a second channel for what the nuo engine could
  // not answer (a failed or zero-hit search, a failed or not-found China publication
  // number, an unanswered legal status); the lookup is late-bound because patent-data
  // declares inject:['subprocess'] and therefore activates one dependency hop after this
  // tools-only consumer. The channel is undefined while the deployment leaves
  // patent-data's cniprEnabled off.
  wiring.ctx.tools.register(createPatentSearchTool({
    cnipr: () => wiring.ctx.get('patentData')?.createCniprChannel(),
  }))
  wiring.ctx.tools.register(createPatentMetadataTool({
    cnipr: () => wiring.ctx.get('patentData')?.createCniprChannel(),
  }))
  wiring.ctx.tools.register(createPatentLegalStatusTool({
    cnipr: () => wiring.ctx.get('patentData')?.createCniprChannel(),
  }))

  // Knowledge tools: resolve ctx.patentKnowledge at call time so a service that
  // activates after this plugin is still picked up; otherwise fail loud at execute.
  const knowledgeOf = () => wiring.ctx.get('patentKnowledge')
  const dbPathOf = () => knowledgeOf()?.paths.queryDbPath
  const corpusInfoOf = () => {
    const knowledge = knowledgeOf()
    return knowledge === undefined ? undefined : knowledge.corpusInfo.bind(knowledge)
  }
  wiring.ctx.tools.register(createPatentCaseSearchTool({
    get dbPath() { return dbPathOf() },
    get corpusInfo() { return corpusInfoOf() },
    get search() {
      const knowledge = knowledgeOf()
      return knowledge === undefined ? undefined : knowledge.caseLawSearch.bind(knowledge)
    },
  }))
  // patent_case_anchors only exists while patentKnowledge is mounted.
  wiring.ctx.inject(['patentKnowledge'], (scope) => {
    const knowledge = scope.get('patentKnowledge') as PatentKnowledge
    scope.tools.register(createPatentCaseAnchorsTool({
      search: query => knowledge.caseAnchorSearch(query),
    }))
    registerPatentCaseAnchorsDeclaration(scope)
  })
  // 规范原文检索：法规条文与《专利审查指南》全文同出一库（知识库 documents 的两类文档）。
  wiring.ctx.tools.register(createLawSearchTool({
    get dbPath() { return dbPathOf() },
    get corpusInfo() { return corpusInfoOf() },
    get searchLaw() {
      const knowledge = knowledgeOf()
      return knowledge === undefined ? undefined : knowledge.legalSearch.bind(knowledge)
    },
    get searchGuideline() {
      const knowledge = knowledgeOf()
      return knowledge === undefined ? undefined : knowledge.guidelineSearch.bind(knowledge)
    },
  }))
  wiring.ctx.tools.register(createPatentCorpusStatusTool({
    get dbPath() { return dbPathOf() },
    get corpusInfo() { return corpusInfoOf() },
  }))
  // The wiki corpus is a separate directory from knowledge.db: without it the
  // loader degrades to empty results, so wire the searcher only when the data
  // exists and let the tool report setup_required otherwise (same split as KG).
  const wikiDeps: PatentWikiSearchDeps = {
    get searchIn() {
      const knowledge = knowledgeOf()
      return knowledge !== undefined && existsSync(knowledge.paths.wikiDir)
        ? knowledge.wikiCardsIn.bind(knowledge)
        : undefined
    },
    get formatAsContext() {
      const knowledge = knowledgeOf()
      return knowledge !== undefined && existsSync(knowledge.paths.wikiDir)
        ? knowledge.wikiContext.bind(knowledge)
        : undefined
    },
    get wikiDir() { return knowledgeOf()?.paths.wikiDir },
  }
  wiring.ctx.tools.register(createPatentWikiSearchTool(wikiDeps))
  wiring.ctx.tools.register(createPatentKgQueryTool({
    get adapter() {
      const knowledge = knowledgeOf()
      if (knowledge === undefined || !existsSync(knowledge.paths.queryDbPath)) return undefined
      // The service owns the one read-only knowledge-graph handle and closes it when
      // its fiber unloads; the tool queries that handle, so no second store with
      // its own cache opens over the same database.
      return {
        getNode: id => knowledge.kgGetNode(id),
        searchRelevant: (query, options) => knowledge.kgSearch(query, options),
        getSimilarNodes: (id, limit) => knowledge.kgSimilarNodes(id, limit),
        getNeighbors: (id, relation, limit) => knowledge.kgNeighbors(id, relation, limit),
        listByType: (type, limit) => knowledge.kgListByType(type, limit),
      } satisfies KgAdapter
    },
    get dbPath() { return dbPathOf() },
  }))
}
