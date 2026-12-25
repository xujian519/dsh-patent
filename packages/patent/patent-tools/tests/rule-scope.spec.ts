import { describe, expect, it } from 'vitest'
import { PATENT_CASE_DOMAINS, type PatentCaseScope } from '@deepseek-ai/dsh-patent-rule'
import {
  patentRuleScopeCovers,
  patentRuleScopeDomains,
  patentRuleScopeSpec,
  patentRulesApplyToDomains,
} from '../src/rule-scope.ts'

const CASE_SCOPES: readonly PatentCaseScope[] = [
  'patent-drafting',
  'patent-analysis',
  'patent-oa-response',
  'patent-invalidation',
  'patent-invalidation-defense',
  'patent-reexamination',
  'patent-infringement',
]

describe('rule scope coverage metadata', () => {
  it('resolves each scope to its rule source', () => {
    expect(patentRuleScopeSpec('patent')).toEqual({ kind: 'compliance' })
    expect(patentRuleScopeSpec('patent-full')).toEqual({ kind: 'full', pack: null })
    expect(patentRuleScopeSpec('patent-electrical')).toEqual({ kind: 'full', pack: { kind: 'electrical' } })
    expect(patentRuleScopeSpec('patent-mechanical')).toEqual({
      kind: 'full',
      pack: { kind: 'directory', directory: 'mechanical' },
    })
    expect(patentRuleScopeSpec('patent-legal')).toEqual({ kind: 'full', pack: { kind: 'directory', directory: 'legal' } })
    for (const scope of CASE_SCOPES) {
      expect(patentRuleScopeSpec(scope), scope).toEqual({ kind: 'case', domains: PATENT_CASE_DOMAINS[scope] })
    }
    for (const other of ['pack', 'bogus', '', 'toString', 'constructor']) {
      expect(patentRuleScopeSpec(other), other).toBeUndefined()
    }
  })

  it('reports static rule domains only for scopes with a known domain set', () => {
    expect(patentRuleScopeDomains('patent-full')).toBe('all')
    expect(patentRuleScopeDomains('patent-electrical')).toBe('all')
    expect(patentRuleScopeDomains('patent-mechanical')).toBe('all')
    expect(patentRuleScopeDomains('patent-drafting')).toEqual(PATENT_CASE_DOMAINS['patent-drafting'])
    expect(patentRuleScopeDomains('patent-invalidation')).toEqual(PATENT_CASE_DOMAINS['patent-invalidation'])
    for (const other of ['patent', 'pack', 'bogus']) expect(patentRuleScopeDomains(other), other).toBeUndefined()
  })

  it('decides scope coverage from domain sets', () => {
    expect(patentRuleScopeCovers('patent-drafting', 'patent-drafting')).toBe(true)
    expect(patentRuleScopeCovers('patent-full', 'patent-drafting')).toBe(true)
    expect(patentRuleScopeCovers('patent-electrical', 'patent-drafting')).toBe(true)
    expect(patentRuleScopeCovers('patent-mechanical', 'patent-drafting')).toBe(true)
    expect(patentRuleScopeCovers('patent-invalidation', 'patent-drafting')).toBe(true)
    expect(patentRuleScopeCovers('patent-oa-response', 'patent-drafting')).toBe(true)
    expect(patentRuleScopeCovers('patent-analysis', 'patent-drafting')).toBe(false)
    expect(patentRuleScopeCovers('patent', 'patent-drafting')).toBe(false)
    expect(patentRuleScopeCovers('pack', 'patent-drafting')).toBe(false)
    expect(patentRuleScopeCovers('bogus', 'patent-drafting')).toBe(false)
    expect(patentRuleScopeCovers('patent', 'patent')).toBe(true)
    expect(patentRuleScopeCovers('patent-full', 'patent')).toBe(false)
    expect(patentRuleScopeCovers('bogus', 'bogus')).toBe(true)
  })

  it('classifies rule ids by whether their declared domain applies to the target domains', () => {
    const drafting = PATENT_CASE_DOMAINS['patent-drafting']
    expect(patentRulesApplyToDomains(['PR-OA-008', 'PR-OA-009'], drafting)).toBe(false)
    expect(patentRulesApplyToDomains(['PR-CLM-001'], drafting)).toBe(true)
    expect(patentRulesApplyToDomains(['CON-102'], drafting)).toBe(true)
    expect(patentRulesApplyToDomains(['NO-SUCH-RULE'], drafting)).toBe(true)
    expect(patentRulesApplyToDomains([], drafting)).toBe(false)
    expect(patentRulesApplyToDomains(['PR-OA-008'], PATENT_CASE_DOMAINS['patent-oa-response'])).toBe(true)
    expect(patentRulesApplyToDomains(['PR-OA-008'], undefined)).toBe(true)
    expect(patentRulesApplyToDomains([], undefined)).toBe(false)
  })
})
