import type PatentCase from '@deepseek-ai/dsh-patent-case'
import {
  PatentCaseProtocolError,
  type CasePackageReadOptions,
  type Digest,
  type OperationContext,
} from '@deepseek-ai/dsh-patent-case/protocol'
import { createCaseHostWriter } from '@deepseek-ai/dsh-patent-case/host'
import { ManagedScopedArtifactStore } from './managed-artifacts.ts'
import { readBoundCaseRevision } from './revision-binding.ts'
import type { CaseToolScope, CaseToolScopeOptions } from './types.ts'

const encoder = new TextEncoder()

function validateScopeOptions(options: CaseToolScopeOptions): void {
  if (options.workspaceRoot.trim().length === 0) {
    throw new PatentCaseProtocolError('RECORD_INVALID', '受管调用需要非空的已授权工作目录')
  }
  if (options.producer.id.trim().length === 0
    || options.producer.version.trim().length === 0
    || options.producer.actorName.trim().length === 0) {
    throw new PatentCaseProtocolError('RECORD_INVALID', '受管调用的生产者 id、version 和 actorName 不能为空')
  }
}

function isOperationContextShape(value: unknown): value is OperationContext {
  return typeof value === 'object' && value !== null && 'kind' in value && value.kind === 'patent-case.operation'
}

async function resolveContext(
  service: PatentCase,
  options: CaseToolScopeOptions,
): Promise<OperationContext> {
  if ('operation' in options) {
    const started = await service.beginOperation(options.operation)
    return started.context
  }
  const rawContext: unknown = options.context
  if (!isOperationContextShape(rawContext)) {
    throw new PatentCaseProtocolError('AUTHORIZATION_DENIED', '受管调用需要宿主签发的 OperationContext')
  }
  await service.readOperationResult(options.context)
  return options.context
}

/**
 * Create one per-call managed case scope for a professional tool invocation.
 * @param service - `ctx.patentCase` accessed at the host call site so caller identity applies.
 * @param options - Operation source, authorized workspace, and producer identity.
 * @returns Per-call scope with a scoped artifact port and candidate registration.
 * @remarks Never store the returned scope in process-global "current case" state;
 * create a new scope for each tool call and for each concurrent matter.
 */
export async function createCaseToolScope(
  service: PatentCase,
  options: CaseToolScopeOptions,
): Promise<CaseToolScope> {
  validateScopeOptions(options)
  const context = await resolveContext(service, options)
  const writer = createCaseHostWriter(service)
  const readOptions: CasePackageReadOptions = options.capabilities === undefined
    ? {}
    : { capabilities: [...options.capabilities] }
  const readCurrentProjection = async () => {
    const projection = await service.readCaseProjection(options.workspaceRoot, context.matterId, readOptions)
    if (projection.restrictionGeneration !== context.restrictionGeneration) {
      throw new PatentCaseProtocolError('RESTRICTION_CHANGED', '案件限制已变化，当前受管调用不能继续写入或读取旧代次内容')
    }
    return projection
  }
  const assertCurrent = async (): Promise<void> => {
    await readCurrentProjection()
  }
  const store = new ManagedScopedArtifactStore(
    service,
    writer,
    context,
    options.workspaceRoot,
    options.producer,
    readOptions,
  )
  return {
    context,
    matterId: context.matterId,
    projectId: context.projectId,
    workspaceRoot: options.workspaceRoot,
    baseRevisions: context.baseRevisions,
    restrictionGeneration: context.restrictionGeneration,
    action: context.action,
    artifacts: store,
    get artifactRefs() {
      return store.artifactRefs
    },
    readObject: async (digest) => {
      await assertCurrent()
      return service.readCaseObject(
        options.workspaceRoot,
        context.matterId,
        digest,
        readOptions,
      )
    },
    readRevision: async (resourceId, revisionId) => {
      await assertCurrent()
      return readBoundCaseRevision(
        service,
        options.workspaceRoot,
        context,
        resourceId,
        revisionId,
        readOptions,
      )
    },
    putObject: async (content) => {
      await assertCurrent()
      const bytes = typeof content === 'string' ? encoder.encode(content) : content
      const written = await writer.putCaseObject(context, options.workspaceRoot, bytes)
      return { digest: written.digest, byteLength: bytes.byteLength }
    },
    readValidations: async () => {
      const projection = await readCurrentProjection()
      const readyCandidates = new Set(projection.candidates
        .filter(candidate => candidate.availability === 'ready')
        .map(candidate => String(candidate.recordId)))
      const ownedValidationIds = new Set<string>()
      for (const state of projection.records) {
        if (state.status !== 'valid'
          || state.record.kind !== 'case.candidate'
          || !readyCandidates.has(state.id)) continue
        for (const recordId of state.record.body.domainRecordIds) {
          ownedValidationIds.add(String(recordId))
        }
      }
      return projection.records.flatMap(state =>
        state.status === 'valid'
        && state.record.kind === 'case.validation'
        && ownedValidationIds.has(state.id)
          ? [{ recordId: state.id as Digest, createdAt: state.record.createdAt, body: state.record.body }]
          : [])
    },
    readGateValidations: async () => {
      const projection = await readCurrentProjection()
      return projection.records.flatMap(state =>
        state.status === 'valid' && state.record.kind === 'case.validation'
          ? [{ recordId: state.id as Digest, createdAt: state.record.createdAt, body: state.record.body }]
          : [])
    },
    putValidation: write => store.putValidation(write),
    putOperationEvidence: (name, text) => store.putContentAddressedForOperation(name, text),
    registerCandidate: candidateOptions => store.registerCandidate(candidateOptions),
  }
}
