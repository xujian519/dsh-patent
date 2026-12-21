/** Shared immutable case projection helpers for application adapters. */

import type {
  CasePackageReadOptions,
  Digest,
  OperationContext,
  RecordProducer,
} from '@deepseek-ai/dsh-patent-case'
import { PatentCaseProtocolError, type PatentCaseProjection } from '@deepseek-ai/dsh-patent-case/protocol'
import type { CaseToolProducer } from '@deepseek-ai/dsh-patent-case-tools'
import {
  APPLICATION_PROJECT_CAPABILITY,
  FIGURE_COMPATIBILITY_CAPABILITY,
  FigureHandoffContractError,
} from '@deepseek-ai/dsh-patent-core'

/** Case capabilities understood by the managed application adapters. */
export const APPLICATION_CASE_READ_OPTIONS: CasePackageReadOptions = {
  capabilities: [APPLICATION_PROJECT_CAPABILITY, FIGURE_COMPATIBILITY_CAPABILITY],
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
