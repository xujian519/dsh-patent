/**
 * Managed filing host bridge: resolves per-call case scopes and binds scoped figure providers.
 * @module @deepseek-ai/dsh-patent-tools/managed-filing-host
 */

import type { Context } from '@deepseek-ai/cordis'
import type { CaseToolProducer } from '@deepseek-ai/dsh-patent-case-tools'
import type { ManagedFilingInputCheckResult, PatentFilingManagedHost } from '@deepseek-ai/dsh-patent-capabilities'
import type { Config } from './config.ts'
import { createScopedFigureCapabilityProviders } from './figure/capabilities.ts'
import type { FigureCapabilityProviderOptions } from './figure/capabilities.ts'
import { assertManagedFilingInputChecks, checkManagedFilingReturnGate } from './managed-gate.ts'
import { resolveManagedFilingReviewScope } from './managed-scope.ts'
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
  const waiverIssuer = config.figureWaiverApprovalKey !== undefined
    && config.figureWaiverApprovalIssuer !== undefined
    && config.figureWaiverApprovalIssuer !== config.figureApprovalIssuer
    ? [config.figureWaiverApprovalIssuer]
    : []
  return {
    trustedIssuers: signedIssuer,
    trustedIssuersByScope: { 'cad-admission-waiver': waiverIssuer },
    ...(config.figureApprovalKey === undefined ? {} : { signatureKey: config.figureApprovalKey }),
    ...(config.figureWaiverApprovalKey === undefined
      ? {}
      : { signatureKeysByScope: { 'cad-admission-waiver': config.figureWaiverApprovalKey } }),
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
      const scope = await resolveManagedFilingReviewScope(ctx, exec, {
        caseId: request.caseId,
        ...(request.projectId === undefined ? {} : { projectId: request.projectId }),
        draftResourceId: request.draftRevision?.resourceId,
        draftRevisionId: request.draftRevision?.revisionId,
        request: request.request,
      }, producer)
      if (scope === undefined) return undefined
      return {
        scope,
        figureCapabilities: createScopedFigureCapabilityProviders(scope, providerOptions),
        inputChecks: async (input): Promise<ManagedFilingInputCheckResult> => {
          await assertManagedFilingInputChecks(scope, input.draft)
          return checkManagedFilingReturnGate(ctx, scope, input.profile, input.draft)
        },
      }
    },
    saveManagedFilingDraft(exec, request) {
      return saveManagedFilingDraft(ctx, exec, producer, request)
    },
  }
}
