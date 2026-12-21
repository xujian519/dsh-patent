/** Shared immutable case projection helpers for application adapters. */

import type {
  CasePackageReadOptions,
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

/** One committed case header with its published record and revision references. */
export interface PublishedCaseCommit {
  readonly id: Digest
  readonly recordRefs: readonly Digest[]
  readonly revisions: readonly { readonly resourceId: ResourceId; readonly revisionId: RevisionId }[]
}

/**
 * Collect every domain record referenced by a structurally valid commit record.
 * @param projection - Case projection read with all capabilities the caller understands.
 * @returns Record ids referenced by at least one published commit header.
 */
export function publishedCommitRecordRefs(projection: PatentCaseProjection): ReadonlySet<string> {
  const refs = new Set<string>()
  for (const state of projection.records) {
    if (state.status !== 'valid' || state.record.kind !== 'case.commit') continue
    for (const ref of state.record.body.recordRefs) refs.add(String(ref))
  }
  return refs
}

/**
 * Find the sole structurally valid commit published for one operation id.
 * @param projection - Case projection read with all capabilities the caller understands.
 * @param operationId - Stable operation identity supplied by the caller.
 * @returns Published commit references, or undefined when the id has no commit.
 */
export function publishedCommitForOperation(
  projection: PatentCaseProjection,
  operationId: OperationId,
): PublishedCaseCommit | undefined {
  const matches: PublishedCaseCommit[] = []
  for (const state of projection.records) {
    if (state.status !== 'valid' || state.record.kind !== 'case.commit') continue
    if (state.record.body.operationId !== operationId) continue
    matches.push({
      id: state.id as Digest,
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
