import { resolveApprovalSignerSettings } from '@deepseek-ai/dsh-patent-core'
import { WorkbenchReadError } from './errors.ts'

/** Resolved workbench approval signing settings. */
export type WorkbenchApprovalSettings = {
  /** Normalized issuer identity recorded on receipts. */
  readonly issuer: string
  /** Signing key preserved verbatim for HMAC verification. */
  readonly signingKey: string
}

/**
 * Resolve workbench approval signer settings consistently across readers and writers.
 * @param approvalIssuer - Configured issuer text.
 * @param approvalKey - Configured signing key text.
 * @param label - Caller label used in the invalid-configuration diagnostic.
 * @returns Signing settings, or undefined when both fields are explicitly empty or absent.
 * @throws WorkbenchReadError when only one side or a blank value is configured.
 */
export function resolveWorkbenchApprovalSettings(
  approvalIssuer: string | undefined,
  approvalKey: string | undefined,
  label: string,
): WorkbenchApprovalSettings | undefined {
  const resolved = resolveApprovalSignerSettings(
    { issuer: approvalIssuer, signingKey: approvalKey },
    { allowEmptyStringPair: true },
  )
  if (resolved.kind === 'invalid') {
    throw new WorkbenchReadError(
      'APPROVAL_REQUIRED',
      `${label}审批签发配置无效（approvalIssuer / approvalKey）：${resolved.reason}`,
    )
  }
  return resolved.kind === 'configured'
    ? { issuer: resolved.signer.issuer, signingKey: resolved.signer.signingKey }
    : undefined
}
