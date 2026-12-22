/**
 * Shared operation-result replay validation for managed writing writes.
 * @module @deepseek-ai/dsh-patent-writing/operation-replay
 */

import type PatentCase from '@deepseek-ai/dsh-patent-case'
import type { OperationContext, OperationResultRef } from '@deepseek-ai/dsh-patent-case'
import { writingError } from './errors.ts'

/**
 * Read and validate the recorded result of an operation against an existing commit.
 * @param patentCase - Public case service carrying the host invocation.
 * @param context - Host-minted operation context.
 * @param existingCommit - Commit record found for the operation id, when present.
 * @returns The recorded operation result, or `undefined` before any result exists.
 * @throws `writing/document-conflict` for a non-commit result and
 *   `writing/operation-outcome-unknown` when the result disagrees with the commit.
 */
export async function readValidatedOperationResult(
  patentCase: Pick<PatentCase, 'readOperationResult'>,
  context: OperationContext,
  existingCommit: { readonly id: string } | undefined,
): Promise<OperationResultRef | undefined> {
  const existingResult = await patentCase.readOperationResult(context)
  if (existingResult !== undefined && existingResult.kind !== 'commit') {
    throw writingError('writing/document-conflict', `操作 ${context.operationId} 已登记非提交结果`)
  }
  if (existingCommit !== undefined && existingResult !== undefined && existingResult.recordId !== existingCommit.id) {
    throw writingError('writing/operation-outcome-unknown', `操作 ${context.operationId} 的提交结果与案件包不一致`)
  }
  return existingResult
}
