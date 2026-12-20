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
import type { MatterId, RecordedOperationResult } from './types.ts'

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
