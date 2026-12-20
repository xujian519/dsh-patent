import type PatentCase from '@deepseek-ai/dsh-patent-case'
import {
  type CandidateId,
  type CaseHostWriter,
  type CasePackageReadOptions,
  type Digest,
  type OperationContext,
  type OperationResultRef,
  type PatentCaseProjection,
} from '@deepseek-ai/dsh-patent-case'
import { PatentCaseProtocolError } from '@deepseek-ai/dsh-patent-case/protocol'
import {
  ARTIFACT_NAMES,
  ArtifactError,
  artifactRef,
  parseArtifactRef,
  type ArtifactMeta,
  type ArtifactName,
  type ArtifactWrite,
  type LoadedArtifact,
  type ScopedArtifactStore,
} from '@deepseek-ai/dsh-patent-workflow/artifacts'
import {
  ARTIFACT_RECORD_KIND,
  artifactBodyToJson,
  artifactMediaType,
  parseArtifactBody,
  toArtifactMeta,
  type WorkflowArtifactBody,
  type StoredArtifactBody,
} from './artifact-records.ts'
import type { CandidateRegistration, CaseToolProducer, RegisterCandidateOptions } from './types.ts'

const encoder = new TextEncoder()
const decoder = new TextDecoder()

interface PreparedArtifact {
  readonly name: ArtifactName
  readonly ref: string
  readonly digest: string
  readonly contentDigest: Digest
  readonly bytes: Uint8Array
}

interface StoredRegistration {
  readonly recordId: Digest
  readonly body: StoredArtifactBody
}

function isWorkflowRegistration(
  entry: StoredRegistration,
): entry is StoredRegistration & { readonly body: WorkflowArtifactBody } {
  return entry.body.registration === 'artifact'
}

function isArtifactName(value: string): value is ArtifactName {
  return (ARTIFACT_NAMES as readonly string[]).includes(value)
}

function compareRegistration(left: StoredRegistration, right: StoredRegistration): number {
  const byTime = left.body.createdAt.localeCompare(right.body.createdAt)
  return byTime === 0 ? left.recordId.localeCompare(right.recordId) : byTime
}

function uniqueDigests(primary: readonly Digest[], extra: readonly Digest[] = []): Digest[] {
  return [...new Set([...primary, ...extra])]
}

function prepareArtifact(service: PatentCase, name: ArtifactName, text: string): PreparedArtifact {
  if (!isArtifactName(name)) {
    throw new ArtifactError('invalid-name', `制品名 "${String(name)}" 不在白名单：${ARTIFACT_NAMES.join('、')}`)
  }
  if (text.trim().length === 0) {
    throw new ArtifactError('empty-artifact', `制品 "${name}" 正文为空，未写入`)
  }
  const ref = artifactRef(name, text)
  const { digest } = parseArtifactRef(ref)
  const bytes = encoder.encode(text)
  return { name, ref, digest, contentDigest: service.digestContent(bytes), bytes }
}

/**
 * Translate a case object read failure into the artifact error vocabulary.
 * @param error - Failure raised by `readCaseObject` or the case service.
 * @param digest - Object digest being read.
 * @returns Never returns; always throws.
 * @throws ArtifactError for missing, cleared, waiting, or corrupt content; rethrows other failures.
 */
export function mapObjectReadError(error: unknown, digest: Digest): never {
  if (error instanceof PatentCaseProtocolError) {
    if (error.code === 'CONTENT_CORRUPT') {
      throw new ArtifactError('digest-mismatch', `受管制品内容 ${digest} 摘要不匹配：${error.message}`)
    }
    if (error.code === 'CONTENT_WAITING' || error.code === 'CONTENT_CLEARED' || error.code === 'REFERENCE_MISSING') {
      throw new ArtifactError('missing-artifact', `受管制品内容 ${digest} 不可用：${error.message}`)
    }
  }
  throw error
}

/**
 * Managed artifact store for one case operation. Artifacts are written as immutable
 * case objects plus domain metadata records, never to the legacy artifacts directory.
 * @remarks One instance belongs to one call and one OperationContext; do not share it
 * across concurrent cases or expose it as a process-global current-case service.
 */
export class ManagedScopedArtifactStore implements ScopedArtifactStore {
  private readonly pending = new Map<Digest, StoredRegistration>()
  private readonly generatedCandidateId: CandidateId
  private queue: Promise<void> = Promise.resolve()
  private closed = false

  constructor(
    private readonly service: PatentCase,
    private readonly writer: CaseHostWriter,
    private readonly context: OperationContext,
    private readonly workspaceRoot: string,
    private readonly producerIdentity: CaseToolProducer,
    private readonly readOptions: CasePackageReadOptions,
  ) {
    this.generatedCandidateId = service.createId('candidate')
  }

  /** Artifact refs written in this scope, in write order. */
  get artifactRefs(): readonly string[] {
    return [...this.pending.values()].map(item => item.body.ref)
  }

  /**
   * Write one workflow artifact as an immutable object and metadata record.
   * @param write - Artifact name, body, and stage, manifest, run, or recovery metadata.
   * @returns First metadata registered for that exact ref.
   */
  putArtifact(write: ArtifactWrite): Promise<ArtifactMeta> {
    return this.enqueue(async () => {
      this.assertOpen()
      const prepared = prepareArtifact(this.service, write.name, write.text)
      const existing = await this.findRegistrations(prepared.ref)
      const registered = existing.find(isWorkflowRegistration)
      if (registered !== undefined) {
        this.pending.set(registered.recordId, registered)
        return toArtifactMeta(registered.body)
      }
      this.assertContentMatches(existing, prepared)
      await this.assertCurrentRestriction()
      await this.writer.putCaseObject(this.context, this.workspaceRoot, prepared.bytes)
      const createdAt = write.createdAt ?? new Date().toISOString()
      const body: StoredArtifactBody = {
        registration: 'artifact',
        artifactName: prepared.name,
        ref: prepared.ref,
        digest: prepared.digest,
        contentDigest: prepared.contentDigest,
        bytes: prepared.bytes.byteLength,
        mediaType: artifactMediaType(prepared.name),
        operationId: this.context.operationId,
        createdAt,
        stageId: write.stageId,
        manifestId: write.manifestId,
        runId: write.runId,
        ...(write.recoveredFromRun === undefined ? {} : { recoveredFromRun: write.recoveredFromRun }),
      }
      await this.publishMetadata(body)
      return {
        name: prepared.name,
        ref: prepared.ref,
        digest: prepared.digest,
        bytes: prepared.bytes.byteLength,
        stageId: write.stageId,
        manifestId: write.manifestId,
        runId: write.runId,
        createdAt,
        ...(write.recoveredFromRun === undefined ? {} : { recoveredFromRun: write.recoveredFromRun }),
      }
    })
  }

  /**
   * Write one content-addressed evidence artifact without run/stage metadata.
   * @param name - Whitelisted artifact name.
   * @param text - Artifact body.
   * @returns Content ref and artifact digest.
   */
  putContentAddressed(name: ArtifactName, text: string): Promise<{ ref: string; digest: string }> {
    return this.enqueue(async () => {
      this.assertOpen()
      const prepared = prepareArtifact(this.service, name, text)
      const existing = await this.findRegistrations(prepared.ref)
      this.assertContentMatches(existing, prepared)
      if (existing.length === 0) {
        await this.assertCurrentRestriction()
        await this.writer.putCaseObject(this.context, this.workspaceRoot, prepared.bytes)
        await this.publishMetadata({
          registration: 'evidence',
          artifactName: prepared.name,
          ref: prepared.ref,
          digest: prepared.digest,
          contentDigest: prepared.contentDigest,
          bytes: prepared.bytes.byteLength,
          mediaType: artifactMediaType(prepared.name),
          operationId: this.context.operationId,
          createdAt: new Date().toISOString(),
        })
      } else {
        const evidence = (existing.find(item => item.body.registration === 'evidence') ?? existing[0]) as StoredRegistration
        this.pending.set(evidence.recordId, evidence)
      }
      return { ref: prepared.ref, digest: prepared.digest }
    })
  }

  /**
   * Read an exact artifact ref and verify its content digest.
   * @param ref - `<name>@<digest>` artifact ref.
   * @returns Exact text and metadata when it is a workflow artifact.
   */
  async getArtifact(ref: string): Promise<LoadedArtifact> {
    const parsed = parseArtifactRef(ref)
    const entries = await this.findRegistrations(ref)
    const first = entries[0]
    if (first === undefined) throw new ArtifactError('missing-artifact', `受管制品 ${ref} 不存在`)
    const bytes = await this.readObjectBytes(first.body.contentDigest)
    const text = decoder.decode(bytes)
    if (artifactRef(parsed.name, text) !== ref) {
      throw new ArtifactError('digest-mismatch', `受管制品 ${ref} 的正文 digest 与引用不符`)
    }
    const metaEntry = entries.find(isWorkflowRegistration)
    const meta = metaEntry === undefined ? undefined : toArtifactMeta(metaEntry.body)
    return { text, ...(meta === undefined ? {} : { meta }) }
  }

  /**
   * List workflow artifacts registered for this case.
   * @returns Metadata sorted by creation time and ref.
   */
  async listArtifacts(): Promise<ArtifactMeta[]> {
    const entries = (await this.loadRegistrations())
      .filter(isWorkflowRegistration)
      .sort(compareRegistration)
    const byRef = new Map<string, StoredRegistration & { readonly body: WorkflowArtifactBody }>()
    for (const entry of entries) {
      if (!byRef.has(entry.body.ref)) byRef.set(entry.body.ref, entry)
    }
    return [...byRef.values()].map(entry => toArtifactMeta(entry.body))
  }

  /**
   * Register all artifacts written through this scope as one immutable candidate.
   * @param options - Optional candidate id, targets, and additional references.
   * @returns Recorded or replayed candidate identity.
   */
  registerCandidate(options: RegisterCandidateOptions = {}): Promise<CandidateRegistration> {
    return this.enqueue(async () => {
      await this.assertCurrentRestriction()
      const existing = await this.service.readOperationResult(this.context)
      if (existing !== undefined) return this.replayExisting(existing, options, [...this.pending.values()])
      const targets = options.targets
        ?? this.context.baseRevisions.map(ref => ({ resourceId: ref.resourceId, baseRevisionId: ref.revisionId }))
      if (targets.length === 0) {
        throw new PatentCaseProtocolError('RECORD_INVALID', '候选必须声明至少一个基准目标')
      }
      const candidateId = options.candidateId ?? this.generatedCandidateId
      const pending = [...this.pending.values()]
      const candidate = {
        schemaVersion: 1,
        kind: 'case.candidate',
        createdAt: new Date().toISOString(),
        producer: this.producer(),
        body: {
          candidateId,
          operationId: this.context.operationId,
          targets,
          artifactDigests: uniqueDigests(pending.map(item => item.body.contentDigest), options.artifactDigests ?? []),
          domainRecordIds: uniqueDigests(pending.map(item => item.recordId), options.domainRecordIds ?? []),
          inputRefs: [...new Set(options.inputRefs ?? [])],
          restrictionGeneration: this.context.restrictionGeneration,
          requestDigest: this.context.requestDigest,
        },
      }
      await this.assertCurrentRestriction()
      const written = await this.writer.putCaseRecord(this.context, this.workspaceRoot, candidate, this.readOptions)
      const recorded = await this.writer.recordCaseOperationResult(
        this.context,
        this.workspaceRoot,
        { kind: 'candidate', recordId: written.digest },
        this.readOptions,
      )
      this.closed = true
      return {
        status: recorded.status,
        candidateId,
        candidateRecordId: written.digest,
        artifactRefs: [...this.artifactRefs],
      }
    })
  }

  private async replayExisting(
    existing: OperationResultRef,
    options: RegisterCandidateOptions,
    pending: readonly StoredRegistration[],
  ): Promise<CandidateRegistration> {
    if (existing.kind !== 'candidate') {
      throw new PatentCaseProtocolError('OPERATION_ID_CONFLICT', '该操作已绑定非候选结果')
    }
    const projection = await this.readCurrentProjection()
    const state = projection.records.find(item => item.id === existing.recordId)
    if (state?.status !== 'valid' || state.record.kind !== 'case.candidate'
      || state.record.body.operationId !== this.context.operationId
      || state.record.body.requestDigest !== this.context.requestDigest
      || state.record.body.restrictionGeneration !== this.context.restrictionGeneration) {
      throw new PatentCaseProtocolError('OPERATION_OUTCOME_UNKNOWN', '无法从案件包核验已登记的候选结果')
    }
    if (options.candidateId !== undefined && options.candidateId !== state.record.body.candidateId) {
      throw new PatentCaseProtocolError('OPERATION_ID_CONFLICT', '该操作已绑定另一候选编号')
    }
    if (options.targets !== undefined) {
      const expected = new Set(options.targets.map(target => `${target.resourceId}\u0000${target.baseRevisionId ?? ''}`))
      if (expected.size !== state.record.body.targets.length
        || state.record.body.targets.some(target => !expected.has(`${target.resourceId}\u0000${target.baseRevisionId ?? ''}`))) {
        throw new PatentCaseProtocolError('OPERATION_ID_CONFLICT', '该操作已绑定另一候选目标')
      }
    }
    const artifactDigests = new Set(state.record.body.artifactDigests)
    const domainRecordIds = new Set(state.record.body.domainRecordIds)
    for (const item of pending) {
      if (!artifactDigests.has(item.body.contentDigest) || !domainRecordIds.has(item.recordId)) {
        throw new PatentCaseProtocolError('OPERATION_ID_CONFLICT', '该操作已登记候选不包含本次写入的制品')
      }
    }
    for (const digest of options.artifactDigests ?? []) {
      if (!artifactDigests.has(digest)) {
        throw new PatentCaseProtocolError('OPERATION_ID_CONFLICT', '该操作已登记候选不包含本次补充的内容摘要')
      }
    }
    for (const recordId of options.domainRecordIds ?? []) {
      if (!domainRecordIds.has(recordId)) {
        throw new PatentCaseProtocolError('OPERATION_ID_CONFLICT', '该操作已登记候选不包含本次补充的记录引用')
      }
    }
    const inputRefs = new Set(state.record.body.inputRefs)
    for (const ref of options.inputRefs ?? []) {
      if (!inputRefs.has(ref)) {
        throw new PatentCaseProtocolError('OPERATION_ID_CONFLICT', '该操作已登记候选不包含本次输入引用')
      }
    }
    this.closed = true
    return {
      status: 'replayed',
      candidateId: state.record.body.candidateId,
      candidateRecordId: existing.recordId,
      artifactRefs: [...this.artifactRefs],
    }
  }

  private producer() {
    return {
      kind: 'service' as const,
      id: this.producerIdentity.id,
      version: this.producerIdentity.version,
      actorName: this.producerIdentity.actorName,
      actorId: this.context.principal.actorId,
      deviceId: this.context.principal.deviceId,
    }
  }

  private async publishMetadata(body: StoredArtifactBody): Promise<void> {
    const record = {
      schemaVersion: 1,
      kind: ARTIFACT_RECORD_KIND,
      createdAt: body.createdAt,
      producer: this.producer(),
      body: artifactBodyToJson(body),
    }
    const written = await this.writer.putCaseRecord(this.context, this.workspaceRoot, record, this.readOptions)
    this.pending.set(written.digest, { recordId: written.digest, body })
  }

  private async loadRegistrations(): Promise<StoredRegistration[]> {
    const projection = await this.readCurrentProjection()
    const entries = new Map<string, StoredRegistration>()
    for (const item of projection.records) {
      if (item.status === 'invalid') {
        if (item.kind === ARTIFACT_RECORD_KIND) {
          throw new ArtifactError('index-unreadable', `受管制品记录 ${item.id} 无效：${item.message}`)
        }
        continue
      }
      if (item.record.kind !== ARTIFACT_RECORD_KIND) continue
      if (item.status === 'unsupported') {
        throw new ArtifactError('index-unreadable', `受管制品记录 ${item.id} 需要宿主不支持的能力`)
      }
      entries.set(item.id, { recordId: item.id as Digest, body: parseArtifactBody(item.record.body) })
    }
    for (const [id, entry] of this.pending) entries.set(id, entry)
    return [...entries.values()]
  }

  private async findRegistrations(ref: string): Promise<StoredRegistration[]> {
    parseArtifactRef(ref)
    const entries = (await this.loadRegistrations())
      .filter(item => item.body.ref === ref)
      .sort(compareRegistration)
    const first = entries[0]
    if (first === undefined) return []
    for (const entry of entries) {
      if (entry.body.contentDigest !== first.body.contentDigest) {
        throw new ArtifactError('digest-mismatch', `受管制品 ${ref} 存在冲突的内容摘要`)
      }
    }
    return entries
  }

  private assertContentMatches(
    existing: readonly StoredRegistration[],
    prepared: PreparedArtifact,
  ): void {
    for (const entry of existing) {
      if (entry.body.contentDigest !== prepared.contentDigest) {
        throw new ArtifactError('digest-mismatch', `受管制品 ${prepared.ref} 的正文摘要与已登记记录不符`)
      }
    }
  }

  private async readObjectBytes(digest: Digest): Promise<Uint8Array> {
    try {
      return (await this.service.readCaseObject(
        this.workspaceRoot,
        this.context.matterId,
        digest,
        this.readOptions,
      )).bytes
    } catch (error) {
      mapObjectReadError(error, digest)
    }
  }

  private async assertCurrentRestriction(): Promise<void> {
    await this.readCurrentProjection()
  }

  private async readCurrentProjection(): Promise<PatentCaseProjection> {
    const projection = await this.service.readCaseProjection(
      this.workspaceRoot,
      this.context.matterId,
      this.readOptions,
    )
    if (projection.restrictionGeneration !== this.context.restrictionGeneration) {
      throw new PatentCaseProtocolError('RESTRICTION_CHANGED', '案件限制已变化，当前受管调用不能继续写入或读取旧代次内容')
    }
    return projection
  }

  private assertOpen(): void {
    if (this.closed) {
      throw new PatentCaseProtocolError('OPERATION_ID_CONFLICT', '当前调用已登记候选，不能继续追加制品')
    }
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const next = this.queue.then(task, task)
    this.queue = next.then(() => undefined, () => undefined)
    return next
  }
}
