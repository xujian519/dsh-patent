import { describe, expect, it } from 'vitest'
import * as Pkg from '@deepseek-ai/dsh-patent-knowledge'

describe('@deepseek-ai/dsh-patent-knowledge surface', () => {
  it('default-exports its service class', () => {
    expect(typeof Pkg.default).toBe('function')
    expect(Pkg.PatentKnowledge).toBe(Pkg.default)
  })

  it('exports only the service and documented runtime helpers', () => {
    expect(typeof Pkg.installKnowledgeDb).toBe('function')
    expect(typeof Pkg.KnowledgeDbVersionError).toBe('function')
    expect(typeof Pkg.resolveAsOf).toBe('function')
    expect(typeof Pkg.resolveNodeTypes).toBe('function')
  })

  it('does not re-export internal engines and helpers', () => {
    for (const name of [
      'openKnowledgeDb',
      'CaseLawSearchEngine',
      'KnowledgeLawSearch',
      'WikiCardLoader',
      'KgStore',
      'PatentKgAdapter',
      'classifyIpc',
      'classifyIpcTop',
      'extractLawKeywords',
      'loadIpcStandards',
      'compressChunk',
      'decompressChunk',
      'KnowledgeRuntimeStats',
      'LAWS_DB',
      'VECTORS_DB',
    ]) {
      expect(Reflect.get(Pkg, name), name).toBeUndefined()
    }
  })

  it('does not expose removed service methods', () => {
    for (const name of [
      'wikiCards',
      'ipcClassify',
      'ipcStandards',
      'ipcStandardsByArticle',
      'ipcStandardsSearch',
    ]) {
      expect(Reflect.get(Pkg.PatentKnowledge.prototype, name), name).toBeUndefined()
    }
  })
})
