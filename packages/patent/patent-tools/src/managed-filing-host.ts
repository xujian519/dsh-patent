/**
 * Managed filing host bridge: resolves per-call case scopes and binds scoped figure providers.
 * @module @deepseek-ai/dsh-patent-tools/managed-filing-host
 */

import type { Context } from '@deepseek-ai/cordis'
import { resolveApprovalSignerSettings } from '@deepseek-ai/dsh-patent-core'
import type { CaseToolProducer } from '@deepseek-ai/dsh-patent-case-tools'
import type { ManagedFilingInputCheckResult, PatentFilingManagedHost } from '@deepseek-ai/dsh-patent-capabilities'
import type { Config } from './config.ts'
import { PatentToolError } from './error.ts'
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
  const normal = resolveApprovalSignerSettings({
    issuer: config.figureApprovalIssuer,
    signingKey: config.figureApprovalKey,
  })
  if (normal.kind === 'invalid') {
    throw new PatentToolError(
      'setup_required',
      `附图审批签发配置无效（Config.figureApprovalIssuer / Config.figureApprovalKey）：${normal.reason}`,
    )
  }
  const waiver = resolveApprovalSignerSettings({
    issuer: config.figureWaiverApprovalIssuer,
    signingKey: config.figureWaiverApprovalKey,
  })
  if (waiver.kind === 'invalid') {
    throw new PatentToolError(
      'setup_required',
      `CAD 准入豁免签发配置无效（Config.figureWaiverApprovalIssuer / Config.figureWaiverApprovalKey）：${waiver.reason}`,
    )
  }
  const normalSigner = normal.kind === 'configured' ? normal.signer : undefined
  const waiverSigner = waiver.kind === 'configured' ? waiver.signer : undefined
  const signedIssuer = normalSigner === undefined ? [] : [normalSigner.issuer]
  const waiverIssuer = waiverSigner === undefined || waiverSigner.issuer === normalSigner?.issuer
    ? []
    : [waiverSigner.issuer]
  return {
    trustedIssuers: signedIssuer,
    trustedIssuersByScope: { 'cad-admission-waiver': waiverIssuer },
    ...(normalSigner === undefined ? {} : { signatureKey: normalSigner.signingKey }),
    ...(waiverSigner === undefined
      ? {}
      : { signatureKeysByScope: { 'cad-admission-waiver': waiverSigner.signingKey } }),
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
