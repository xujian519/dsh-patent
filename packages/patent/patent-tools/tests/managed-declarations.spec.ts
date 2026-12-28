import { describe, expect, it } from 'vitest'
import { FILING_REVIEW_MANIFEST_ID } from '@deepseek-ai/dsh-patent-core'
import { MANAGED_FILING_DRAFT_DOMAIN_TYPE } from '@deepseek-ai/dsh-patent-filing'
import { Config } from '../src/config.ts'
import {
  parseMatterLogRequest,
  parsePatentWorkflowRequest,
  parseRecordFigureRequest,
  parseVerifyFigureRequest,
  patentToolDeclarations,
} from '../src/managed-declarations.ts'
import { MANAGED_FIGURE_PROJECTION_DOMAIN_TYPE } from '../src/managed-scope.ts'

const matterId = 'matter_0123456789abcdef0123456789abcdef'

function declarationNamed(name: string) {
  const declaration = patentToolDeclarations(Config({})).find(entry => entry.name === name)
  if (declaration === undefined) throw new Error(`missing declaration: ${name}`)
  return declaration
}

describe('patent-tools managed request parsers', () => {
  it('parses figure verification and review operations and rejects non-object arguments', () => {
    expect(parseVerifyFigureRequest(null)).toBeUndefined()
    expect(parseVerifyFigureRequest({})).toEqual({
      kind: 'managed-operation',
      action: 'figure.verify',
      targetDomainType: MANAGED_FIGURE_PROJECTION_DOMAIN_TYPE,
    })
    expect(parseVerifyFigureRequest({ case_id: matterId })).toEqual({
      kind: 'managed-operation',
      action: 'figure.verify',
      caseId: matterId,
      targetDomainType: MANAGED_FIGURE_PROJECTION_DOMAIN_TYPE,
    })
    expect(parseRecordFigureRequest([])).toBeUndefined()
    expect(parseRecordFigureRequest({})).toEqual({
      kind: 'managed-operation',
      action: 'figure.review',
      targetDomainType: MANAGED_FIGURE_PROJECTION_DOMAIN_TYPE,
    })
    expect(parseRecordFigureRequest({ case_id: matterId })).toEqual({
      kind: 'managed-operation',
      action: 'figure.review',
      caseId: matterId,
      targetDomainType: MANAGED_FIGURE_PROJECTION_DOMAIN_TYPE,
    })
  })

  it('routes filing-review workflows to draft heads and other workflows to generic runs', () => {
    expect(parsePatentWorkflowRequest(null)).toBeUndefined()
    expect(parsePatentWorkflowRequest({})).toEqual({
      kind: 'managed-operation',
      action: 'workflow.run',
    })
    expect(parsePatentWorkflowRequest({ caseId: matterId, graph: 'custom_graph' })).toEqual({
      kind: 'managed-operation',
      action: 'workflow.run',
      caseId: matterId,
    })
    expect(parsePatentWorkflowRequest({ manifestId: FILING_REVIEW_MANIFEST_ID })).toEqual({
      kind: 'managed-operation',
      action: 'filing.review',
      targetDomainType: MANAGED_FILING_DRAFT_DOMAIN_TYPE,
    })
    expect(parsePatentWorkflowRequest({
      caseId: matterId,
      manifestId: FILING_REVIEW_MANIFEST_ID,
      draft_resource_id: 'resource_1',
      draft_revision_id: 'revision_1',
    })).toEqual({
      kind: 'managed-operation',
      action: 'filing.review',
      caseId: matterId,
      targetDomainType: MANAGED_FILING_DRAFT_DOMAIN_TYPE,
      baseRevisions: [{ resourceId: 'resource_1', revisionId: 'revision_1' }],
    })
    expect(parsePatentWorkflowRequest({
      manifestId: FILING_REVIEW_MANIFEST_ID,
      draft_resource_id: 'resource_1',
    })).toEqual({
      kind: 'managed-operation',
      action: 'filing.review',
      targetDomainType: MANAGED_FILING_DRAFT_DOMAIN_TYPE,
    })
  })

  it('accepts only managed matter ids as case identities for matter-log appends', () => {
    expect(parseMatterLogRequest('matter_invalid')).toBeUndefined()
    expect(parseMatterLogRequest({ case_dir: 'legacy-case' })).toEqual({
      kind: 'managed-operation',
      action: 'matter.log.append',
      caseLevel: true,
    })
    expect(parseMatterLogRequest({ case_dir: matterId })).toEqual({
      kind: 'managed-operation',
      action: 'matter.log.append',
      caseId: matterId,
      caseLevel: true,
    })
  })
})

describe('patent-tools managed declaration request parsers', () => {
  it('classifies network reads, local reads, and case-derived figure search independently', () => {
    const search = declarationNamed('patent_search')
    expect(search).toMatchObject({
      category: 'read-only',
      caseAccess: 'none',
      baseRevisionMode: 'none',
    })
    expect(search.parseRequest?.({ query: '壳体' })).toEqual({
      kind: 'case-restriction',
      action: 'network.fetch',
      purposes: ['search', 'patent_search'],
      recipients: ['remote', 'patent_search'],
    })
    expect(search.parseRequest?.('invalid')).toBeUndefined()

    expect(declarationNamed('patent_case_search').parseRequest).toBeUndefined()

    const figureSearch = declarationNamed('search_patent_figure')
    expect(figureSearch).toMatchObject({
      category: 'read-only',
      caseAccess: 'read',
      baseRevisionMode: 'none',
    })
    expect(figureSearch.parseRequest?.({ query: '壳体' })).toEqual({
      kind: 'case-restriction',
      action: 'figure.search',
      purposes: ['search', 'search_patent_figure'],
    })
    expect(figureSearch.parseRequest?.('invalid')).toBeUndefined()
  })
})
