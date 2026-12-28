/**
 * Declarative managed-case admission records owned by patent-filing.
 * @module @deepseek-ai/dsh-patent-filing/managed-declarations
 */

import type { Context } from '@deepseek-ai/cordis'
import { brandString, type Branded } from '@deepseek-ai/dsh-brand'
import { isJsonRecord, readNonEmptyString } from '@deepseek-ai/dsh-patent-core'
import {
  type ManagedToolDeclarationInput,
  type ManagedToolOperationRequest,
  type ManagedToolParsedRequest,
} from '@deepseek-ai/dsh-patent-case-policy'
import { MANAGED_FILING_DRAFT_DOMAIN_TYPE } from './filing/managed-draft.ts'

type ManagedFilingResourceId = Branded<'PatentCaseResourceId'>
type ManagedFilingRevisionId = Branded<'PatentCaseRevisionId'>

function explicitDraftRevisions(record: Record<string, unknown>): ManagedToolOperationRequest['baseRevisions'] {
  const resourceId = readNonEmptyString(record, 'draft_resource_id')
  const revisionId = readNonEmptyString(record, 'draft_revision_id')
  if (resourceId === undefined || revisionId === undefined) return undefined
  return [{
    resourceId: brandString<ManagedFilingResourceId>(resourceId),
    revisionId: brandString<ManagedFilingRevisionId>(revisionId),
  }]
}

/**
 * Parse the filing-review operation fields shared by filing and workflow tools.
 * @param args - Parsed model arguments for the tool call.
 * @returns Managed operation draft, or undefined for a non-object argument value.
 */
export function parseFilingReviewRequest(args: unknown): Extract<ManagedToolParsedRequest, { readonly kind: 'managed-operation' }> | undefined {
  if (!isJsonRecord(args)) return undefined
  const caseId = readNonEmptyString(args, 'caseId')
  const baseRevisions = explicitDraftRevisions(args)
  return {
    kind: 'managed-operation',
    action: 'filing.review',
    ...(caseId === undefined ? {} : { caseId }),
    targetDomainType: MANAGED_FILING_DRAFT_DOMAIN_TYPE,
    ...(baseRevisions === undefined ? {} : { baseRevisions }),
  }
}

/**
 * Parse one build_patent_filing call for managed admission.
 * @param args - Parsed model arguments for the tool call.
 * @returns Managed operation draft, or undefined for a non-object argument value.
 */
export function parseBuildPatentFilingRequest(args: unknown): Extract<ManagedToolParsedRequest, { readonly kind: 'managed-operation' }> | undefined {
  return parseFilingReviewRequest(args)
}

/**
 * Parse one save_patent_filing_draft call for managed admission.
 * @param args - Parsed model arguments for the tool call.
 * @returns Managed operation draft, or undefined for a non-object argument value.
 */
export function parseSavePatentFilingDraftRequest(args: unknown): Extract<ManagedToolParsedRequest, { readonly kind: 'managed-operation' }> | undefined {
  if (!isJsonRecord(args)) return undefined
  const caseId = readNonEmptyString(args, 'caseId')
  const hasResourceId = args.draft_resource_id !== undefined
  const hasRevisionId = args.draft_revision_id !== undefined
  if (!hasResourceId && !hasRevisionId) {
    return {
      kind: 'managed-operation',
      action: 'filing.draft.save',
      ...(caseId === undefined ? {} : { caseId }),
      newResources: [{ domainType: MANAGED_FILING_DRAFT_DOMAIN_TYPE }],
    }
  }
  if (!hasResourceId || !hasRevisionId) return undefined
  const baseRevisions = explicitDraftRevisions(args)
  if (baseRevisions === undefined) return undefined
  return {
    kind: 'managed-operation',
    action: 'filing.draft.save',
    ...(caseId === undefined ? {} : { caseId }),
    targetDomainType: MANAGED_FILING_DRAFT_DOMAIN_TYPE,
    baseRevisions,
  }
}

const PATENT_FILING_DECLARATIONS: readonly ManagedToolDeclarationInput[] = [
  {
    name: 'build_patent_filing',
    category: 'managed-write',
    caseAccess: 'write',
    resourceDomain: MANAGED_FILING_DRAFT_DOMAIN_TYPE,
    baseRevisionMode: 'current-head',
    parseRequest: parseBuildPatentFilingRequest,
  },
  {
    name: 'save_patent_filing_draft',
    category: 'managed-write',
    caseAccess: 'write',
    resourceDomain: MANAGED_FILING_DRAFT_DOMAIN_TYPE,
    baseRevisionMode: 'explicit',
    parseRequest: parseSavePatentFilingDraftRequest,
  },
  {
    name: 'verify_patent_filing',
    category: 'explicit-deny',
    caseAccess: 'read',
    baseRevisionMode: 'none',
    denyReason: '旧路径直接读取案卷 artifacts 与 DOCX，未接入受管案件作用域',
  },
  {
    name: 'verify_patent_electronic_delivery',
    category: 'explicit-deny',
    caseAccess: 'read',
    baseRevisionMode: 'none',
    denyReason: '读取本地转换包与成文文件，未接入受管案件作用域',
  },
]

/**
 * Install patent-filing managed admission declarations for the plugin lifetime.
 * @param ctx - Owning patent-filing plugin context.
 */
export function registerPatentFilingManagedDeclarations(ctx: Context): void {
  ctx.inject(['patentCasePolicy'], (scope) => {
    for (const declaration of PATENT_FILING_DECLARATIONS) {
      scope.effect(() => scope.patentCasePolicy.registerManagedToolDeclaration({ ...declaration, owner: 'patent-filing' }), `patent-filing: ${declaration.name}`)
    }
  })
}
