/**
 * Managed filing host bridge: resolves per-call case scopes and binds scoped figure providers.
 * @module @deepseek-ai/dsh-patent-tools/managed-filing-host
 */

import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ResourceId, RevisionId } from '@deepseek-ai/dsh-patent-case'
import type { CaseToolProducer } from '@deepseek-ai/dsh-patent-case-tools'
import { MANAGED_FILING_DRAFT_DOMAIN_TYPE } from '@deepseek-ai/dsh-patent-filing'
import type { PatentFilingManagedHost } from '@deepseek-ai/dsh-patent-filing'
import type { Config } from './config.ts'
import { createScopedFigureCapabilityProviders } from './figure/capabilities.ts'
import type { FigureCapabilityProviderOptions } from './figure/capabilities.ts'
import { assertManagedFilingInputChecks } from './managed-gate.ts'
import { resolveManagedToolScope } from './managed-scope.ts'
import { saveManagedFilingDraft } from './managed-filing-draft.ts'

/**
 * Resolve the approval issuer, signing key, and font bound into figure providers.
 * An issuer is trusted only when a signing key is configured as well.
 * @param config - Validated patent-tools deployment configuration.
 * @returns Provider options shared by legacy and scoped figure capabilities.
 */
export function figureCapabilityProviderOptions(config: Config): FigureCapabilityProviderOptions {
  const signedIssuer = config.figureApprovalKey !== undefined && config.figureApprovalIssuer !== undefined
    ? [config.figureApprovalIssuer]
    : []
  return {
    trustedIssuers: signedIssuer,
    ...(config.figureApprovalKey === undefined ? {} : { signatureKey: config.figureApprovalKey }),
    ...(config.figureMinFontMm === undefined ? {} : { minFontMm: config.figureMinFontMm }),
  }
}

/**
 * Build the host bridge that lets `build_patent_filing` resolve managed operations.
 * @param ctx - Current patent-tools plugin context carrying live policy and case services.
 * @param producer - Host producer identity recorded on managed artifacts.
 * @param providerOptions - Approval and font settings bound into scoped figure providers.
 * @returns Managed filing host service value.
 */
export function createManagedFilingHost(
  ctx: Context,
  producer: CaseToolProducer,
  providerOptions: FigureCapabilityProviderOptions,
): PatentFilingManagedHost {
  return {
    async resolveManagedFilingScope(exec, request) {
      const baseRevisions = request.draftRevision === undefined
        ? undefined
        : [{
          resourceId: brandString<ResourceId>(request.draftRevision.resourceId),
          revisionId: brandString<RevisionId>(request.draftRevision.revisionId),
        }]
      const scope = await resolveManagedToolScope(ctx, exec, {
        action: 'filing.review',
        targetDomainType: MANAGED_FILING_DRAFT_DOMAIN_TYPE,
        ...(request.caseId === undefined ? {} : { caseId: request.caseId }),
        ...(baseRevisions === undefined ? {} : { baseRevisions }),
        request: request.request,
        producer,
      })
      if (scope === undefined) return undefined
      return {
        scope,
        figureCapabilities: createScopedFigureCapabilityProviders(scope, providerOptions),
        inputChecks: input => assertManagedFilingInputChecks(scope, input.draft),
      }
    },
    saveManagedFilingDraft(exec, request) {
      return saveManagedFilingDraft(ctx, exec, producer, request)
    },
  }
}
