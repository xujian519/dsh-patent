/** Shared immutable case projection helpers for application adapters. */

import type {
  CasePackageReadOptions,
  CommitProjection,
  Digest,
  OperationContext,
  OperationId,
  RecordProducer,
  ResourceId,
  RevisionId,
} from '@deepseek-ai/dsh-patent-case'
import { PatentCaseProtocolError, type PatentCaseProjection } from '@deepseek-ai/dsh-patent-case/protocol'
import type { CaseToolProducer } from '@deepseek-ai/dsh-patent-case-tools'
import {
  APPLICATION_CASE_CAPABILITIES,
  FigureHandoffContractError,
} from '@deepseek-ai/dsh-patent-core'

/** Case capabilities understood by the managed application adapters. */
export const APPLICATION_CASE_READ_OPTIONS: CasePackageReadOptions = {
  capabilities: [...APPLICATION_CASE_CAPABILITIES],
}

/** One structurally valid case commit claiming an operation id. */
export interface OperationCommitClaim {
  readonly id: Digest
  readonly status: CommitProjection['status']
  readonly issues: CommitProjection['issues']
  readonly recordRefs: readonly Digest[]
  readonly revisions: readonly { readonly resourceId: ResourceId; readonly revisionId: RevisionId }[]
}

/**
 * Partition commit record references by whether their commit is ready.
 * @param projection - Case projection read with all capabilities the caller understands.
 * @returns Record ids claimed by commit records and record ids published by ready commits.
 */
export function commitRecordRefs(projection: PatentCaseProjection): {
  readonly claimed: ReadonlySet<string>
  readonly ready: ReadonlySet<string>
} {
  const readyCommits = new Set<string>(projection.commits
    .filter(commit => commit.status === 'ready')
    .map(commit => String(commit.recordId)))
  const claimed = new Set<string>()
  const ready = new Set<string>()
  for (const state of projection.records) {
    if ((state.status !== 'valid' && state.status !== 'unsupported') || state.record.kind !== 'case.commit') continue
    for (const ref of state.record.body.recordRefs) {
      const id = String(ref)
      claimed.add(id)
      if (state.status === 'valid' && readyCommits.has(state.id)) ready.add(id)
    }
  }
  return { claimed, ready }
}

/**
 * Find the sole structurally valid commit claiming one operation id.
 * @param projection - Case projection read with all capabilities the caller understands.
 * @param operationId - Stable operation identity supplied by the caller.
 * @returns Commit references and readiness, or undefined when the id has no commit.
 */
export function findOperationCommit(
  projection: PatentCaseProjection,
  operationId: OperationId,
): OperationCommitClaim | undefined {
  const commitsById = new Map(projection.commits.map(commit => [commit.recordId, commit]))
  const matches: OperationCommitClaim[] = []
  for (const state of projection.records) {
    if (state.status !== 'valid' || state.record.kind !== 'case.commit') continue
    if (state.record.body.operationId !== operationId) continue
    const commit = commitsById.get(state.id as Digest) as CommitProjection
    matches.push({
      id: state.id as Digest,
      status: commit.status,
      issues: commit.issues,
      recordRefs: state.record.body.recordRefs,
      revisions: state.record.body.revisions,
    })
  }
  if (matches.length > 1) {
    throw new PatentCaseProtocolError('OPERATION_ID_CONFLICT', `操作 ${String(operationId)} 存在多个已发布提交`)
  }
  return matches[0]
}

/**
 * Reject reuse of an operation commit that cannot yet be read as complete case state.
 * @param commit - Sole commit claiming the operation id.
 * @param operationId - Operation identity supplied by the caller.
 */
export function assertCommitReady(commit: OperationCommitClaim, operationId: OperationId): void {
  if (commit.status === 'ready') return
  const failure = commit.issues[0] as CommitProjection['issues'][number]
  throw new PatentCaseProtocolError(
    failure.code,
    `操作 ${String(operationId)} 的提交尚未可用：${failure.message}`,
  )
}

/**
 * Require a complete producer identity before recording a managed domain object.
 * @param producer - Host service identity to record.
 * @param subject - Domain operation named in the rejection.
 */
export function assertCaseToolProducer(producer: CaseToolProducer, subject: string): void {
  if (producer.id.trim().length === 0
    || producer.version.trim().length === 0
    || producer.actorName.trim().length === 0) {
    throw new PatentCaseProtocolError('RECORD_INVALID', `${subject}的生产者 id、version 和 actorName 不能为空`)
  }
}

/**
 * Convert a pure handoff-contract rejection into the case protocol's record error.
 * @param error - Exception raised by a handoff contract validator.
 * @returns Never returns; always throws.
 */
export function asRecordInvalidError(error: unknown): never {
  /* v8 ignore else -- durable handoff validators only throw FigureHandoffContractError. */
  if (error instanceof FigureHandoffContractError) {
    throw new PatentCaseProtocolError('RECORD_INVALID', error.message, { cause: error })
  }
  /* v8 ignore next -- the validators have no other rejection type. */
  throw error
}

/**
 * Build a case-record producer from one verified host operation context.
 * @param context - Verified operation context supplying actor and device identities.
 * @param producer - Host service identity recorded on the case record.
 * @returns Immutable service producer envelope.
 */
export function serviceProducer(context: OperationContext, producer: CaseToolProducer): RecordProducer {
  return {
    kind: 'service',
    id: producer.id,
    version: producer.version,
    actorName: producer.actorName,
    actorId: context.principal.actorId,
    deviceId: context.principal.deviceId,
  }
}

/**
 * Derive the current commit heads of a case projection.
 * @param projection - Projection read with the adapter's required capabilities.
 * @returns Sorted commit record digests with no ready child commit.
 */
export function caseCommitHeads(projection: PatentCaseProjection): readonly Digest[] {
  const commits = projection.records.flatMap((state) => {
    if (state.status !== 'valid' || state.record.kind !== 'case.commit') return []
    return [{ id: state.id as Digest, parents: state.record.body.parentCommitIds }]
  })
  const parents = new Set(commits.flatMap(commit => [...commit.parents]))
  return commits.filter(commit => !parents.has(commit.id)).map(commit => commit.id).sort()
}

/**
 * Require one linear commit head before publishing a new case-level commit.
 * @param projection - Projection read with the adapter's required capabilities.
 * @returns Current commit heads, at most one.
 */
export function linearCaseCommitHeads(projection: PatentCaseProjection): readonly Digest[] {
  const heads = caseCommitHeads(projection)
  if (heads.length > 1) {
    throw new PatentCaseProtocolError('WORKSPACE_CONFLICT', '案件存在多个提交分支，不能发布线性案件记录')
  }
  return heads
}
