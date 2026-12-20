import type { CasePackageReadOptions } from './local-case-store.ts'
import { PatentCaseProtocolError } from './error.ts'
import type { CaseRecord, CoreCaseRecord, OperationId, OperationIntent } from './types.ts'

function isCoreCaseRecord(record: CaseRecord): record is CoreCaseRecord {
  return record.kind.startsWith('case.')
}

/**
 * Extract the operation correlation id carried by a record, when its kind defines one.
 * @param record - Validated format-version-1 record.
 * @returns Record operation id, or `undefined` for revisions, validations, and domain records.
 */
export function operationIdOfRecord(record: CaseRecord): OperationId | undefined {
  if (!isCoreCaseRecord(record)) return undefined
  if (record.kind === 'case.revision' || record.kind === 'case.validation') return undefined
  return record.body.operationId
}

/**
 * Reject a record whose required capabilities the calling host did not declare.
 * @param record - Validated record about to be written.
 * @param options - Capabilities understood by this host.
 */
export function assertRequiredCapabilities(record: CaseRecord, options: CasePackageReadOptions): void {
  const supported = new Set(options.capabilities ?? [])
  const missing = (record.requires ?? []).filter(capability => !supported.has(capability))
  if (missing.length > 0) {
    throw new PatentCaseProtocolError('FORMAT_UNSUPPORTED', `记录需要宿主不支持的能力：${missing.join(', ')}`)
  }
}

/**
 * Bind a candidate record to the operation id, request digest, restriction generation, and bases.
 * @param record - Candidate record to validate.
 * @param intent - Durable intent behind the current host operation context.
 */
export function assertCandidateMatchesIntent(
  record: Extract<CoreCaseRecord, { kind: 'case.candidate' }>,
  intent: OperationIntent,
): void {
  const body = record.body
  if (body.operationId !== intent.operationId
    || body.requestDigest !== intent.requestDigest
    || body.restrictionGeneration !== intent.restrictionGeneration) {
    throw new PatentCaseProtocolError('RECORD_INVALID', '候选必须匹配 OperationContext 的操作、请求摘要和限制代次')
  }
  const declared = new Set(intent.baseRevisions.map(ref => `${ref.resourceId}\u0000${ref.revisionId ?? ''}`))
  if (body.targets.some(target => !declared.has(`${target.resourceId}\u0000${target.baseRevisionId ?? ''}`))) {
    throw new PatentCaseProtocolError('RECORD_INVALID', '候选目标基准必须属于 OperationContext 声明的基准版本')
  }
}
