import { Context, symbols } from '@deepseek-ai/cordis'
import type { RemoteInvocation } from '@deepseek-ai/dsh-typert-protocol'
import type {
  CaseFileConflictFileSystem,
  CaseFileConflictReconciliation,
  QuarantineCaseFileConflictAnomaliesResult,
} from './case-conflicts.ts'
import { PatentCaseProtocolError } from './error.ts'
import type PatentCase from './index.ts'
import type { CasePackageReadOptions, CasePackageWriteResult } from './local-case-store.ts'
import type { CaptureCaseExternalChangeResult } from './materialization.ts'
import { caseRuntimeOf, type PatentCaseRuntime } from './runtime.ts'
import type {
  CandidateId,
  CandidateTarget,
  Digest,
  MatterId,
  RecordProducer,
  RecordedOperationResult,
} from './types.ts'

/** Candidate fields supplied by a host adapter; operation identity comes from the minted context. */
export interface CaseCandidateDraft {
  /** Explicit stable id; omission lets the runtime choose or recover the existing candidate id. */
  readonly candidateId?: CandidateId
  /** Creation timestamp used only when this call publishes the first candidate record. */
  readonly createdAt: string
  /** Producer identity recorded on the immutable candidate. */
  readonly producer: RecordProducer
  /** Explicit resource bases; omission uses the operation context's declared bases. */
  readonly targets?: readonly CandidateTarget[] | undefined
  /** Content digests referenced by the candidate. */
  readonly artifactDigests: readonly Digest[]
  /** Domain record digests referenced by the candidate. */
  readonly domainRecordIds: readonly Digest[]
  /** Free-form input references recorded on the candidate. */
  readonly inputRefs: readonly string[]
}

/** Result of publishing or recovering the single candidate bound to an operation. */
export interface CaseCandidateResult {
  readonly status: 'recorded' | 'replayed'
  readonly candidateId: CandidateId
  readonly candidateRecordId: Digest
}

/**
 * Host-only package mutation capability for trusted professional adapters.
 * @remarks Create one writer per host call so captured caller identity matches that call.
 * Remote clients and Agent tools must not receive this capability directly.
 */
export interface CaseHostWriter {
  initializeCasePackage(
    context: unknown,
    workspaceRoot: string,
    input: unknown,
    options?: CasePackageReadOptions,
  ): Promise<CasePackageWriteResult>
  putCaseObject(context: unknown, workspaceRoot: string, bytes: unknown): Promise<CasePackageWriteResult>
  putCaseRecord(
    context: unknown,
    workspaceRoot: string,
    input: unknown,
    options?: CasePackageReadOptions,
  ): Promise<CasePackageWriteResult>
  /**
   * Publish or recover the sole immutable candidate bound to one operation.
   * @param context - Host-minted operation context.
   * @param workspaceRoot - Authorized workspace containing the case package.
   * @param draft - Candidate content fields; operation identity comes from the context.
   * @param options - Required record capabilities understood by the host.
   * @returns Recorded or recovered candidate identity.
   */
  registerCaseCandidate(
    context: unknown,
    workspaceRoot: string,
    draft: CaseCandidateDraft,
    options?: CasePackageReadOptions,
  ): Promise<CaseCandidateResult>
  /**
   * Hold the workspace mode barrier while one legacy mutation runs.
   * @param workspaceRoot - Authorized workspace whose mode must still be `legacy`.
   * @param operation - Legacy mutation executed under the barrier.
   * @returns The mutation result.
   */
  withLegacyWorkspaceWrite<T>(workspaceRoot: string, operation: () => Promise<T>): Promise<T>
  /**
   * Hold the matter write lock across one trusted host transaction.
   * @param context - Host-minted operation context authorizing the matter write.
   * @param workspaceRoot - Authorized workspace containing the case package.
   * @param operation - Transaction body; host writes on this writer for the same matter reuse the held lock.
   * @returns The transaction result after the lock has been released.
   */
  withCaseWriteTransaction<T>(
    context: unknown,
    workspaceRoot: string,
    operation: () => Promise<T>,
  ): Promise<T>
  publishCaseCommit(
    context: unknown,
    workspaceRoot: string,
    input: unknown,
    options?: CasePackageReadOptions,
  ): Promise<CasePackageWriteResult>
  recordOperationResult(context: unknown, result: unknown): Promise<RecordedOperationResult>
  recordCaseOperationResult(
    context: unknown,
    workspaceRoot: string,
    result: unknown,
    options?: CasePackageReadOptions,
  ): Promise<RecordedOperationResult>
  readCaseFileConflicts(
    workspaceRoot: string,
    matterId: MatterId,
    fileSystem: CaseFileConflictFileSystem,
    extraOriginalRelativePaths?: readonly string[],
  ): Promise<CaseFileConflictReconciliation>
  captureCaseFileConflict(
    context: unknown,
    workspaceRoot: string,
    fileSystem: CaseFileConflictFileSystem,
    input: unknown,
    options?: CasePackageReadOptions,
  ): Promise<CaptureCaseExternalChangeResult>
  quarantineCaseFileConflictAnomalies(
    workspaceRoot: string,
    matterId: MatterId,
    fileSystem: CaseFileConflictFileSystem,
    input: unknown,
  ): Promise<QuarantineCaseFileConflictAnomaliesResult>
}

class CaseHostWriterImpl implements CaseHostWriter {
  constructor(
    private readonly runtime: PatentCaseRuntime,
    private readonly invocation: RemoteInvocation | undefined,
  ) {}

  initializeCasePackage(
    context: unknown,
    workspaceRoot: string,
    input: unknown,
    options: CasePackageReadOptions = {},
  ): Promise<CasePackageWriteResult> {
    return this.runtime.initializeCasePackage(this.invocation, context, workspaceRoot, input, options)
  }

  putCaseObject(context: unknown, workspaceRoot: string, bytes: unknown): Promise<CasePackageWriteResult> {
    return this.runtime.putCaseObject(this.invocation, context, workspaceRoot, bytes)
  }

  putCaseRecord(
    context: unknown,
    workspaceRoot: string,
    input: unknown,
    options: CasePackageReadOptions = {},
  ): Promise<CasePackageWriteResult> {
    return this.runtime.putCaseRecord(this.invocation, context, workspaceRoot, input, options)
  }

  registerCaseCandidate(
    context: unknown,
    workspaceRoot: string,
    draft: CaseCandidateDraft,
    options: CasePackageReadOptions = {},
  ): Promise<CaseCandidateResult> {
    return this.runtime.registerCaseCandidate(this.invocation, context, workspaceRoot, draft, options)
  }

  withLegacyWorkspaceWrite<T>(workspaceRoot: string, operation: () => Promise<T>): Promise<T> {
    return this.runtime.withLegacyWorkspaceWrite(workspaceRoot, operation)
  }

  withCaseWriteTransaction<T>(
    context: unknown,
    workspaceRoot: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    return this.runtime.withCaseWriteTransaction(this.invocation, context, workspaceRoot, operation)
  }

  publishCaseCommit(
    context: unknown,
    workspaceRoot: string,
    input: unknown,
    options: CasePackageReadOptions = {},
  ): Promise<CasePackageWriteResult> {
    return this.runtime.publishCaseCommit(this.invocation, context, workspaceRoot, input, options)
  }

  recordOperationResult(context: unknown, result: unknown): Promise<RecordedOperationResult> {
    return this.runtime.recordOperationResult(this.invocation, context, result)
  }

  recordCaseOperationResult(
    context: unknown,
    workspaceRoot: string,
    result: unknown,
    options: CasePackageReadOptions = {},
  ): Promise<RecordedOperationResult> {
    return this.runtime.recordCaseOperationResult(this.invocation, context, workspaceRoot, result, options)
  }

  readCaseFileConflicts(
    workspaceRoot: string,
    matterId: MatterId,
    fileSystem: CaseFileConflictFileSystem,
    extraOriginalRelativePaths: readonly string[] = [],
  ): Promise<CaseFileConflictReconciliation> {
    return this.runtime.readCaseFileConflicts(
      this.invocation,
      workspaceRoot,
      matterId,
      fileSystem,
      extraOriginalRelativePaths,
    )
  }

  captureCaseFileConflict(
    context: unknown,
    workspaceRoot: string,
    fileSystem: CaseFileConflictFileSystem,
    input: unknown,
    options: CasePackageReadOptions = {},
  ): Promise<CaptureCaseExternalChangeResult> {
    return this.runtime.captureCaseFileConflict(
      this.invocation,
      context,
      workspaceRoot,
      fileSystem,
      input,
      options,
    )
  }

  quarantineCaseFileConflictAnomalies(
    workspaceRoot: string,
    matterId: MatterId,
    fileSystem: CaseFileConflictFileSystem,
    input: unknown,
  ): Promise<QuarantineCaseFileConflictAnomaliesResult> {
    return this.runtime.quarantineCaseFileConflictAnomalies(
      this.invocation,
      workspaceRoot,
      matterId,
      fileSystem,
      input,
    )
  }
}

/**
 * Create a host-only writer for the case package runtime behind one mounted service.
 * @param service - `ctx.patentCase` accessed at the host call site whose caller identity applies.
 * @returns Controlled writer bound to that service runtime and caller identity.
 */
export function createCaseHostWriter(service: PatentCase): CaseHostWriter {
  let original: object = service
  for (let depth = 0; depth < 8; depth++) {
    const next: unknown = Reflect.get(original, symbols.original)
    if (typeof next !== 'object' || next === null || next === original) break
    original = next
  }
  const runtime = caseRuntimeOf(original)
  if (runtime === undefined) {
    throw new PatentCaseProtocolError('AUTHORIZATION_DENIED', '受控写入能力必须由已挂载的 patentCase 服务创建')
  }
  const context: unknown = Reflect.get(service, 'ctx')
  if (!Context.is(context)) {
    throw new PatentCaseProtocolError('AUTHORIZATION_DENIED', '受控写入能力必须绑定有效的宿主上下文')
  }
  return new CaseHostWriterImpl(runtime, context.invocation)
}
