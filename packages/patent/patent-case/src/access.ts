import { Context } from '@deepseek-ai/cordis'
import { principalOf, type Principal, type RemoteInvocation } from '@deepseek-ai/dsh-typert-protocol'
import { PatentCaseProtocolError } from './error.ts'
import type { MatterId } from './types.ts'

/** Capabilities checked before a host entry reads or changes patent-case data. */
export type CaseAccessCapability = 'read' | 'write'

/** One per-case authorization question for a non-owner remote caller. */
export interface CaseAccessRequest {
  readonly principal: Principal
  readonly capability: CaseAccessCapability
  readonly workspaceRoot: string | null
  readonly matterId: MatterId | null
}

/** Host callback deciding whether one non-owner remote caller may use a case. */
export type CaseAccessAuthorizer = (request: CaseAccessRequest) => boolean | Promise<boolean>

/**
 * Provide the `ctx.invocation` accessor when no Typert Remote service has initialized it yet.
 * @param ctx - Context whose root receives the accessor.
 */
export function ensureInvocationAccessor(ctx: Context): void {
  const root = ctx[Context.root]
  if (Object.hasOwn(root.reflect.props, 'invocation')) return
  root.accessor('invocation', { get: () => undefined })
}

function isAuthenticatedPrincipal(value: unknown): value is Principal {
  return typeof value === 'object' && value !== null && 'kind' in value
}

/**
 * Check one caller against the host-registered per-case authorizers.
 * @param invocation - Current Cordis invocation; `undefined` for local host code.
 * @param authorizers - Host-registered per-case authorizers.
 * @param request - Capability, workspace, and matter being accessed.
 * @returns Whether the caller may perform the requested case operation.
 */
export async function allowsCaseAccess(
  invocation: RemoteInvocation | undefined,
  authorizers: ReadonlySet<CaseAccessAuthorizer>,
  request: Omit<CaseAccessRequest, 'principal'>,
): Promise<boolean> {
  if (invocation === undefined) return true
  if (!isAuthenticatedPrincipal(invocation.peer.principal)) {
    throw new PatentCaseProtocolError('AUTHENTICATION_REQUIRED', '远端调用缺少已认证的调用者身份')
  }
  const principal = principalOf(invocation)
  if (principal === undefined) return true
  for (const authorizer of authorizers) {
    try {
      if (await authorizer({ ...request, principal })) return true
    } catch (_policyFailed) {
      // A failing policy grants nothing; another policy may still allow the case.
    }
  }
  return false
}

/**
 * Require one caller to pass the host-registered per-case authorization check.
 * @param invocation - Current Cordis invocation; `undefined` for local host code.
 * @param authorizers - Host-registered per-case authorizers.
 * @param request - Capability, workspace, and matter being accessed.
 */
export async function assertCaseAccess(
  invocation: RemoteInvocation | undefined,
  authorizers: ReadonlySet<CaseAccessAuthorizer>,
  request: Omit<CaseAccessRequest, 'principal'>,
): Promise<void> {
  if (await allowsCaseAccess(invocation, authorizers, request)) return
  const subject = request.matterId === null ? '该工作目录' : `案件 ${request.matterId}`
  throw new PatentCaseProtocolError('AUTHORIZATION_DENIED', `调用者不得对${subject}执行 ${request.capability} 操作`)
}
