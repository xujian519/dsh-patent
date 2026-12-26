/**
 * Durable journal for potentially external workflow stage operations.
 * Operations are written before execution and completed with replayable state
 * changes afterward; a started attempt without a completion receipt becomes
 * `outcome_unknown` on recovery until the caller explicitly allows a retry.
 * @module @deepseek-ai/dsh-patent-workflow/workflow-operation
 */

import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { DomainFacility, KvTable } from '@deepseek-ai/dsh-storage-domain'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import type {
  WorkflowOperationJournal,
  WorkflowOperationRecord,
} from '@deepseek-ai/dsh-patent-core'

/** Storage-domain name for durable workflow operation receipts. */
export const WORKFLOW_OPERATION_DOMAIN = 'patent_workflow_operations' as const

const stateChangesSchema = z.object({
  set: z.record(z.string(), z.unknown()),
  delete: z.array(z.string()),
}).strict()

const retrySignalSchema = z.object({
  gapId: z.string().min(1),
  rationale: z.string().min(1),
  evidence: z.string().optional(),
}).strict()

/** Durable storage record for the latest attempt of one workflow operation. */
export const workflowOperationRecordSchema = z.object({
  operationId: z.string().min(1),
  baseOperationId: z.string().min(1),
  runId: z.string().min(1),
  manifestId: z.string().min(1),
  stageId: z.string().min(1),
  attempt: z.number().int().nonnegative(),
  inputDigest: z.string().min(1),
  plannedAction: z.string().min(1),
  status: z.enum(['started', 'completed', 'failed']),
  stateChanges: stateChangesSchema.optional(),
  output: z.string().optional(),
  degraded: z.boolean().optional(),
  revisionSignals: z.array(retrySignalSchema).optional(),
  retries: z.number().int().nonnegative().optional(),
  errorDigest: z.string().regex(/^[0-9a-f]{16}$/).optional(),
}).strict()

/** Storage domain used as the authoritative receipt table for workflow operations. */
export const workflowOperationDomainSpec = defineDomain({
  name: WORKFLOW_OPERATION_DOMAIN,
  version: 1,
  layout: 'per-record',
  tables: {
    operations: domainTable<string, WorkflowOperationRecord>(workflowOperationRecordSchema),
  },
})

/**
 * Storage-domain-backed journal opened once per workflow run. The domain
 * write chain serializes parallel stage receipts; closing the journal releases
 * the shared domain handle for the next run.
 */
export class DomainWorkflowOperationJournal implements WorkflowOperationJournal {
  private opened: Promise<{ domain: Awaited<ReturnType<DomainFacility['open']>>; table: KvTable<string, WorkflowOperationRecord> }> | undefined

  /**
   * @param facility - host storage-domain facility.
   */
  constructor(private readonly facility: DomainFacility) {}

  /** Open the operation domain lazily; this handle is reused for all stages of one run. */
  private open(): Promise<{ domain: Awaited<ReturnType<DomainFacility['open']>>; table: KvTable<string, WorkflowOperationRecord> }> {
    this.opened ??= this.facility.open(workflowOperationDomainSpec).then(domain => ({
      domain,
      table: domain.table('operations'),
    }))
    return this.opened
  }

  /** Write one receipt under its stable base operation id. */
  private async persist(record: WorkflowOperationRecord): Promise<void> {
    await (await this.open()).table.put(workflowOperationStorageKey(record.baseOperationId), record)
  }

  /** Read the latest receipt for one stable operation base id. */
  async lookup(baseOperationId: string): Promise<WorkflowOperationRecord | undefined> {
    return (await this.open()).table.get(workflowOperationStorageKey(baseOperationId))
  }

  /** Persist a started operation before its external action runs. */
  async begin(record: WorkflowOperationRecord): Promise<void> {
    await this.persist(record)
  }

  /** Persist the known result of one operation attempt. */
  async complete(record: WorkflowOperationRecord): Promise<void> {
    await this.persist(record)
  }

  /** Close the domain handle after the run; idempotent. */
  async close(): Promise<void> {
    const opened = this.opened
    this.opened = undefined
    if (opened !== undefined) await (await opened).domain.close()
  }
}

/**
 * Build the stable base id for one stage invocation epoch.
 * @param runId - stable workflow run identity.
 * @param manifestId - manifest identity.
 * @param stageId - stage identity.
 * @param epoch - sum of rewind counts identifying the current execution epoch.
 * @returns the base operation id shared by retries of this stage invocation.
 */
export function workflowOperationBaseId(runId: string, manifestId: string, stageId: string, epoch: number): string {
  return `workflow:${runId}:${manifestId}:${stageId}:e${String(epoch)}`
}

/**
 * Convert a human-readable operation base id to a backend-safe table key.
 * @param baseOperationId - stable operation base identity.
 * @returns a lower-case SHA-256 key accepted by per-record backends.
 */
export function workflowOperationStorageKey(baseOperationId: string): string {
  return createHash('sha256').update(baseOperationId).digest('hex')
}
