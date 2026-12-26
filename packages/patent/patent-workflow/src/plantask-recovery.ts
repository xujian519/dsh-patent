/**
 * Versioned plantask recovery records and their rebuildable storage-domain
 * index. Session events are authoritative; the domain only locates the latest
 * owner record and can be rebuilt from the owning Session log.
 * @module @deepseek-ai/dsh-patent-workflow/plantask-recovery
 */

import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { SessionId, type Session } from '@deepseek-ai/dsh-session'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import { z } from 'zod'
import type { PlanTask } from './plantask.ts'

/** Current persisted plantask recovery schema version. */
export const PLANTASK_RECOVERY_SCHEMA_VERSION = 2 as const

const planTaskSchema = z.object({
  id: z.string().min(1),
  description: z.string(),
  hash: z.string().min(1),
  status: z.enum(['pending', 'in_progress', 'completed']),
  blockedBy: z.array(z.string().min(1)).optional(),
}).strict()

const approvalOutcomeSchema = z.enum(['allowed-once', 'rejected', 'cancelled', 'unavailable'])

const operationSchema = z.object({
  operationId: z.string().min(1),
  kind: z.enum(['approval-request', 'manual-decision']),
  inputDigest: z.string().regex(/^sha256:[0-9a-f]{64}$/),
  status: z.enum(['started', 'completed', 'failed', 'outcome-unknown']),
  outcome: approvalOutcomeSchema.optional(),
}).strict()

const recordFields = {
  schemaVersion: z.literal(PLANTASK_RECOVERY_SCHEMA_VERSION),
  matterKey: z.string().regex(/^[0-9a-f]{64}$/),
  workspaceId: z.string().min(1),
  matterId: z.string().min(1),
  sessionId: z.string().min(1).transform(SessionId),
  plantaskRunId: z.string().min(1),
  state: z.enum(['planning', 'awaiting_approval', 'executing', 'awaiting_feedback', 'replanning', 'finished']),
  tasks: z.array(planTaskSchema),
  toRun: z.array(z.string().min(1)),
  rounds: z.number().int().nonnegative(),
  maxRounds: z.number().int().nonnegative(),
  checkpointId: z.string().min(1),
  generation: z.number().int().positive(),
  operation: operationSchema.optional(),
  approvalOutcome: approvalOutcomeSchema.optional(),
  feedback: z.string().optional(),
}

/** Strict durable plantask recovery record shared by the Session event and index. */
export const plantaskRecoveryRecordSchema = z.object(recordFields).strict()

/** Parse and validate one recovery record from a Session event or storage index. */
export type PlantaskRecoveryRecord = z.infer<typeof plantaskRecoveryRecordSchema>

/** Rebuildable index of the latest plantask recovery record for each matter. */
export const plantaskRecoveryDomainSpec = defineDomain({
  name: 'patent_workflow_recovery',
  version: PLANTASK_RECOVERY_SCHEMA_VERSION,
  layout: 'per-record',
  invalidRecords: 'backup-and-skip',
  tables: {
    records: domainTable<string, PlantaskRecoveryRecord>(plantaskRecoveryRecordSchema),
  },
})

/** Stable failures from plantask recovery, ownership checks, and index reconciliation. */
export type PlantaskRecoveryErrorCode =
  | 'PLANTASK_RECOVERY_UNAVAILABLE'
  | 'PLANTASK_RECOVERY_NOT_FOUND'
  | 'PLANTASK_RECOVERY_PENDING'
  | 'PLANTASK_RECOVERY_OWNER_MISMATCH'
  | 'PLANTASK_RECOVERY_CONFLICT'
  | 'PLANTASK_RECOVERY_CORRUPT'
  | 'PLANTASK_RECOVERY_INVALID'

/** Structured failure for persisted plantask recovery and owner checks. */
export class PlantaskRecoveryError extends HarnessError {
  override readonly code: PlantaskRecoveryErrorCode

  constructor(code: PlantaskRecoveryErrorCode, message: string, options?: ErrorOptions) {
    super(message, code, options)
    this.code = code
  }
}

/**
 * Normalize the workspace identity from canonical Session header data.
 * @param session - owner Session whose header supplies the canonical working directory.
 * @returns the normalized workspace path, or a Session-local fallback when no directory is recorded.
 */
export function plantaskWorkspaceId(session: Pick<Session, 'header' | 'id'>): string {
  return session.header.cwd === undefined ? `session:${session.id}` : resolve(session.header.cwd)
}

/**
 * Derive the stable storage key for one workspace and matter pair.
 * @param workspaceId - normalized workspace identity.
 * @param matterId - matter identity within the workspace.
 * @returns the SHA-256 key used by the storage-domain index.
 */
export function plantaskMatterKey(workspaceId: string, matterId: string): string {
  return createHash('sha256').update(JSON.stringify([workspaceId, matterId])).digest('hex')
}

/**
 * Derive the stable checkpoint identity for one plantask state transition.
 * @param runId - plantask run identity.
 * @param generation - per-matter monotonic generation.
 * @returns the checkpoint identity recorded in the recovery event.
 */
export function plantaskCheckpointId(runId: string, generation: number): string {
  return `plantask:${runId}:g${String(generation)}`
}

/**
 * Derive the stable operation identifier within one plantask run and generation.
 * @param runId - plantask run identity.
 * @param kind - approval-request or manual-decision operation kind.
 * @param generation - generation that receives the operation result.
 * @returns the operation identity used for idempotency and receipts.
 */
export function plantaskOperationId(runId: string, kind: 'approval-request' | 'manual-decision', generation: number): string {
  return `${runId}:${kind}:g${String(generation)}`
}

/**
 * Digest the declared inputs of one plantask operation.
 * @param input - JSON-serializable operation request facts.
 * @returns a SHA-256 digest with the `sha256:` prefix.
 */
export function plantaskOperationDigest(input: unknown): string {
  return `sha256:${createHash('sha256').update(JSON.stringify(input)).digest('hex')}`
}

/**
 * Validate one stored or logged recovery record.
 * @param value - decoded event or index value at a durable boundary.
 * @returns the validated versioned recovery record.
 */
export function parsePlantaskRecoveryRecord(value: unknown): PlantaskRecoveryRecord {
  const parsed = plantaskRecoveryRecordSchema.safeParse(value)
  if (!parsed.success) {
    throw new PlantaskRecoveryError(
      'PLANTASK_RECOVERY_CORRUPT',
      `plantask recovery record is invalid: ${parsed.error.message}`,
      { cause: parsed.error },
    )
  }
  return parsed.data
}

/**
 * Return the last authoritative recovery record for one matter in Session-log order.
 * @param events - Session events in committed order.
 * @param matterKey - stable workspace-and-matter key.
 * @returns the last matching record, or undefined when none was logged.
 */
export function latestPlantaskRecoveryRecord(
  events: readonly { type: string; data: unknown }[],
  matterKey: string,
): PlantaskRecoveryRecord | undefined {
  let latest: PlantaskRecoveryRecord | undefined
  for (const event of events) {
    if (event.type !== 'patent/plantask-recovery') continue
    const record = parsePlantaskRecoveryRecord(event.data)
    if (record.matterKey === matterKey) latest = record
  }
  return latest
}

/**
 * Test whether a recovery record still has an approval decision to make.
 * @param record - latest recovery record, when one exists.
 * @returns true only when the state is awaiting_approval.
 */
export function isPendingPlantask(record: PlantaskRecoveryRecord | undefined): boolean {
  return record?.state === 'awaiting_approval'
}

/**
 * Test whether the last recorded operation started but has no durable outcome.
 * @param record - recovery record to inspect.
 * @returns true when an approval request may have executed without a recorded result.
 */
export function hasOutcomeUnknown(record: PlantaskRecoveryRecord): boolean {
  return record.operation?.status === 'started'
}

/**
 * Narrow a parsed task list to the domain task type without creating a second schema shape.
 * @param record - validated recovery record.
 * @returns detached task objects accepted by the state machine.
 */
export function recoveryTasks(record: PlantaskRecoveryRecord): PlanTask[] {
  return record.tasks.map(task => ({
    id: task.id,
    description: task.description,
    hash: task.hash,
    status: task.status,
    ...(task.blockedBy === undefined ? {} : { blockedBy: [...task.blockedBy] }),
  }))
}
