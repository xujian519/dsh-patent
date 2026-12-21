import { z } from 'zod'
import { canonicalizeJson } from './canonical-json.ts'
import { PatentCaseProtocolError } from './error.ts'
import { brandedId, digestSchema, issuesOf } from './schema-helpers.ts'
import type {
  ActorId,
  DeviceId,
  MatterId,
  OperationId,
  OperationIntent,
  OperationResolution,
  OperationResultRef,
  OperationStartRequest,
  ProjectId,
  ResourceId,
  RevisionId,
} from './types.ts'

const baseRevisionSchema = z.object({
  resourceId: brandedId<ResourceId>('resource'),
  revisionId: brandedId<RevisionId>('revision').nullable(),
}).strict()

const baseRevisionsSchema = z.array(baseRevisionSchema).refine((items) => {
  const keys = items.map(item => canonicalizeJson(item))
  return new Set(keys).size === keys.length
}, 'baseRevisions 不能包含重复目标')

const operationRequestFields = {
  matterId: brandedId<MatterId>('matter'),
  projectId: brandedId<ProjectId>('project').nullable(),
  baseRevisions: baseRevisionsSchema,
  restrictionGeneration: z.number().int().min(0),
  action: z.string().min(1),
}

const operationIntentSchema: z.ZodType<OperationIntent> = z.object({
  schemaVersion: z.literal(1),
  operationId: brandedId<OperationId>('operation'),
  requestDigest: digestSchema,
  principal: z.object({
    actorId: brandedId<ActorId>('actor'),
    deviceId: brandedId<DeviceId>('device'),
  }).strict(),
  ...operationRequestFields,
}).strict()

const operationStartRequestSchema: z.ZodType<OperationStartRequest> = z.object({
  operationId: brandedId<OperationId>('operation'),
  requestDigest: digestSchema,
  ...operationRequestFields,
}).strict()

const operationResultRefSchema: z.ZodType<OperationResultRef> = z.object({
  kind: z.enum(['candidate', 'commit']),
  recordId: digestSchema,
}).strict()

/**
 * Validate one device-local operation intent before any governed work begins.
 * @param input - Untrusted parsed JSON or in-memory intent candidate.
 * @returns Validated intent bound to one operation id and exact request digest.
 */
export function validateOperationIntent(input: unknown): OperationIntent {
  if (typeof input === 'object' && input !== null && 'schemaVersion' in input) {
    const version: unknown = input.schemaVersion
    if (version !== 1) {
      throw new PatentCaseProtocolError('FORMAT_UNSUPPORTED', `不支持操作意图格式版本 ${String(version)}`)
    }
  }
  const parsed = operationIntentSchema.safeParse(input)
  if (!parsed.success) {
    throw new PatentCaseProtocolError('RECORD_INVALID', issuesOf(parsed.error), { cause: parsed.error })
  }
  canonicalizeJson(parsed.data)
  return parsed.data
}

/**
 * Validate caller-supplied operation fields before adding the device principal.
 * @param input - Untrusted request without a trusted principal.
 * @returns Validated request fields that exclude any caller-supplied identity.
 */
export function validateOperationStartRequest(input: unknown): OperationStartRequest {
  const parsed = operationStartRequestSchema.safeParse(input)
  if (!parsed.success) {
    throw new PatentCaseProtocolError('RECORD_INVALID', issuesOf(parsed.error), { cause: parsed.error })
  }
  canonicalizeJson(parsed.data)
  return parsed.data
}

/**
 * Validate one candidate or commit reference before publishing it as an operation result.
 * @param input - Untrusted result reference.
 * @returns Validated immutable result reference.
 */
export function validateOperationResultRef(input: unknown): OperationResultRef {
  const parsed = operationResultRefSchema.safeParse(input)
  if (!parsed.success) {
    throw new PatentCaseProtocolError('RECORD_INVALID', issuesOf(parsed.error), { cause: parsed.error })
  }
  return parsed.data
}

/**
 * Decide whether a durable intent starts new work or replays the same operation.
 * @param incoming - Current operation request.
 * @param existing - Previously persisted intent for the same device-local operation id, when present.
 * @returns `start` for a new id or `replay` only when every immutable intent field matches.
 */
export function resolveOperationIntent(incoming: unknown, existing?: unknown): OperationResolution {
  const current = validateOperationIntent(incoming)
  if (existing === undefined) {
    return { status: 'start', operationId: current.operationId, requestDigest: current.requestDigest }
  }
  const stored = validateOperationIntent(existing)
  if (stored.operationId !== current.operationId || canonicalizeJson(stored) !== canonicalizeJson(current)) {
    throw new PatentCaseProtocolError(
      'OPERATION_ID_CONFLICT',
      `操作 ${current.operationId} 已绑定另一请求，拒绝复用`,
    )
  }
  return {
    status: 'replay',
    operationId: stored.operationId,
    requestDigest: stored.requestDigest,
    intent: stored,
  }
}
