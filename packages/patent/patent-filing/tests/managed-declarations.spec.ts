import { describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { ManagedToolDeclaration } from '@deepseek-ai/dsh-patent-case-policy'
import { MANAGED_FILING_DRAFT_DOMAIN_TYPE } from '../src/filing/managed-draft.ts'
import {
  parseBuildPatentFilingRequest,
  parseSavePatentFilingDraftRequest,
  registerPatentFilingManagedDeclarations,
} from '../src/managed-declarations.ts'

describe('build_patent_filing managed declaration', () => {
  it('parses current-head filing review operations with optional case and draft bases', () => {
    expect(parseBuildPatentFilingRequest(null)).toBeUndefined()
    expect(parseBuildPatentFilingRequest([])).toBeUndefined()
    expect(parseBuildPatentFilingRequest({})).toEqual({
      kind: 'managed-operation',
      action: 'filing.review',
      targetDomainType: MANAGED_FILING_DRAFT_DOMAIN_TYPE,
    })
    expect(parseBuildPatentFilingRequest({
      caseId: 'matter_0123456789abcdef0123456789abcdef',
      draft_resource_id: 'resource_1',
      draft_revision_id: 'revision_1',
    })).toEqual({
      kind: 'managed-operation',
      action: 'filing.review',
      caseId: 'matter_0123456789abcdef0123456789abcdef',
      targetDomainType: MANAGED_FILING_DRAFT_DOMAIN_TYPE,
      baseRevisions: [{ resourceId: 'resource_1', revisionId: 'revision_1' }],
    })
  })
})

describe('patent-filing managed declaration registration', () => {
  it('installs all owner declarations and withdraws them with the plugin lifetime', async () => {
    const registered: ManagedToolDeclaration[] = []
    const disposed: string[] = []
    const ctx = new Context()
    ctx.provide('patentCasePolicy', {
      registerManagedToolDeclaration(declaration: ManagedToolDeclaration) {
        registered.push(declaration)
        return () => { disposed.push(declaration.name) }
      },
    } as never)

    const fiber = await ctx.plugin({
      name: 'patent-filing-managed-declarations-test',
      apply(scope: Context) {
        registerPatentFilingManagedDeclarations(scope)
      },
    })
    await vi.waitFor(() => { expect(registered).toHaveLength(4) })
    expect(registered.map(declaration => ({
      name: declaration.name,
      owner: declaration.owner,
      category: declaration.category,
      caseAccess: declaration.caseAccess,
      baseRevisionMode: declaration.baseRevisionMode,
      ...(declaration.resourceDomain === undefined ? {} : { resourceDomain: declaration.resourceDomain }),
      ...(declaration.denyReason === undefined ? {} : { denyReason: declaration.denyReason }),
    }))).toEqual([
      {
        name: 'build_patent_filing',
        owner: 'patent-filing',
        category: 'managed-write',
        caseAccess: 'write',
        baseRevisionMode: 'current-head',
        resourceDomain: MANAGED_FILING_DRAFT_DOMAIN_TYPE,
      },
      {
        name: 'save_patent_filing_draft',
        owner: 'patent-filing',
        category: 'managed-write',
        caseAccess: 'write',
        baseRevisionMode: 'explicit',
        resourceDomain: MANAGED_FILING_DRAFT_DOMAIN_TYPE,
      },
      {
        name: 'verify_patent_filing',
        owner: 'patent-filing',
        category: 'explicit-deny',
        caseAccess: 'read',
        baseRevisionMode: 'none',
        denyReason: '旧路径直接读取案卷 artifacts 与 DOCX，未接入受管案件作用域',
      },
      {
        name: 'verify_patent_electronic_delivery',
        owner: 'patent-filing',
        category: 'explicit-deny',
        caseAccess: 'read',
        baseRevisionMode: 'none',
        denyReason: '读取本地转换包与成文文件，未接入受管案件作用域',
      },
    ])
    expect(registered[0]?.parseRequest).toBe(parseBuildPatentFilingRequest)
    expect(registered[1]?.parseRequest).toBe(parseSavePatentFilingDraftRequest)

    await fiber.dispose()
    expect(disposed.sort()).toEqual([
      'build_patent_filing',
      'save_patent_filing_draft',
      'verify_patent_electronic_delivery',
      'verify_patent_filing',
    ])
  })
})
