import type PatentCase from '@deepseek-ai/dsh-patent-case'
import {
  type CandidateBody,
  type CandidateTarget,
  type CaseHostWriter,
  type CasePackageReadOptions,
  type Digest,
  type OperationContext,
  type PatentCaseProjection,
  type ResourceId,
  type RevisionId,
  type ValidationBody,
} from '@deepseek-ai/dsh-patent-case'
import { PatentCaseProtocolError } from '@deepseek-ai/dsh-patent-case/protocol'
import { sha256Hex } from '@deepseek-ai/dsh-patent-core'
import {
  ARTIFACT_NAMES,
  ArtifactError,
  artifactRef,
  CadResourceError,
  cadResourceRef,
  parseArtifactRef,
  parseCadResourceRef,
  type ArtifactMeta,
  type ArtifactName,
  type ArtifactWrite,
  type CadResourceName,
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
import type {
  CandidateRegistration,
  CandidateValidationRequirement,
  CaseToolScope,
  CaseToolProducer,
  CaseValidationRecord,
  CaseValidationWrite,
  RegisterCandidateOptions,
} from './types.ts'
import { readBoundCaseRevision } from './revision-binding.ts'

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const fatalDecoder = new TextDecoder('utf-8', { fatal: true })

/** 受管 CAD JSON 资源的不可变对象引用。 */
export type ManagedCadResourceWrite = {
  readonly name: CadResourceName
  readonly ref: string
  readonly digest: string
  /** 需要由候选提交显式引用的受管对象摘要。 */
  readonly objectDigest: Digest
  readonly byteLength: number
}

/**
 * 把 CAD JSON 资源写入当前受管操作的对象存储。
 *
 * 此函数不写旧 run 制品索引；调用方须把返回的 `objectDigest` 交给
 * {@link registerManagedCadResources} 或等价候选提交，否则对象不会成为可见修订。
 * @param scope - 当前受管操作提供的对象写入端口。
 * @param name - 白名单 CAD 资源名。
 * @param text - UTF-8 JSON 正文。
 * @returns 资源引用、完整摘要和受管对象摘要。
 * @throws CadResourceError 名称非法、正文为空或对象存储返回的摘要不符时。
 */
export async function putManagedCadResource(
  scope: Pick<CaseToolScope, 'putObject'>,
  name: CadResourceName,
  text: string,
): Promise<ManagedCadResourceWrite> {
  const ref = cadResourceRef(name, text)
  const { digest } = parseCadResourceRef(ref)
  const bytes = encoder.encode(text)
  const written = await scope.putObject(bytes)
  const expected = `sha256:${digest}` as Digest
  if (written.digest !== expected || written.byteLength !== bytes.byteLength) {
    throw new CadResourceError('CAD_RESOURCE_DIGEST_MISMATCH', `受管 CAD 资源 ${ref} 的写入回执与正文摘要不符`)
  }
  return { name, ref, digest, objectDigest: written.digest, byteLength: written.byteLength }
}

/**
 * 按显式引用读取受管 CAD JSON 资源并验证 UTF-8 与完整摘要。
 * @param scope - 当前受管操作提供的对象读取端口。
 * @param ref - 先前写入的 CAD 资源引用。
 * @returns 资源名、正文与对象摘要。
 * @throws CadResourceError 引用非法、对象缺失、UTF-8 或摘要不符时。
 */
export async function readManagedCadResource(
  scope: Pick<CaseToolScope, 'readObject'>,
  ref: string,
): Promise<{ readonly name: CadResourceName; readonly text: string; readonly objectDigest: Digest }> {
  const { name, digest } = parseCadResourceRef(ref)
  const objectDigest = `sha256:${digest}` as Digest
  const object = await scope.readObject(objectDigest)
  if (object.digest !== objectDigest) {
    throw new CadResourceError('CAD_RESOURCE_DIGEST_MISMATCH', `受管 CAD 资源 ${ref} 返回了错误的对象摘要`)
  }
  let text: string
  try {
    text = fatalDecoder.decode(object.bytes)
  } catch {
    throw new CadResourceError('CAD_RESOURCE_INVALID_TEXT', `受管 CAD 资源 ${ref} 不是合法 UTF-8 JSON 文本`)
  }
  if (text.trim().length === 0) throw new CadResourceError('CAD_RESOURCE_EMPTY', `受管 CAD 资源 ${ref} 正文为空`)
  if (sha256Hex(text) !== digest) {
    throw new CadResourceError('CAD_RESOURCE_DIGEST_MISMATCH', `受管 CAD 资源 ${ref} 的正文摘要与引用不符`)
  }
  return { name, text, objectDigest }
}

/**
 * 把一次操作写入的 CAD 资源对象纳入同一个不可变候选。
 * @param scope - 当前受管操作的候选注册端口。
 * @param writes - 已通过受管对象写入返回的资源记录。
 * @returns 候选注册结果。
 * @throws CadResourceError 没有给出任何资源对象时。
 */
export function registerManagedCadResources(
  scope: Pick<CaseToolScope, 'registerCandidate'>,
  writes: readonly ManagedCadResourceWrite[],
): Promise<CandidateRegistration> {
  const artifactDigests = [...new Set(writes.map(write => write.objectDigest))]
  if (artifactDigests.length === 0) {
    return Promise.reject(new CadResourceError('CAD_RESOURCE_EMPTY', '至少需要一个 CAD 资源对象才能注册候选'))
  }
  return scope.registerCandidate({ artifactDigests })
}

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

interface StoredValidation {
  readonly recordId: Digest
  readonly body: ValidationBody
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

type TargetRevisionSnapshots = ReadonlyMap<string, Digest>

interface RequiredValidationBinding {
  readonly restrictionGeneration: number
  readonly artifactDigests: readonly Digest[]
  readonly targetRevisions: TargetRevisionSnapshots
}

function revisionKey(resourceId: ResourceId, revisionId: RevisionId): string {
  return `${resourceId}\u0000${revisionId}`
}

function validationRevisionsMatch(
  validation: ValidationBody,
  targetRevisions: TargetRevisionSnapshots,
): boolean {
  if (validation.integration === undefined) return targetRevisions.size <= 1
  if (targetRevisions.size === 0) return false
  const refs = validation.integration.revisionRefs
  if (refs.length !== targetRevisions.size) return false
  for (const ref of refs) {
    if (targetRevisions.get(revisionKey(ref.resourceId, ref.revisionId)) !== ref.snapshotDigest) {
      return false
    }
  }
  return true
}

function isBoundValidation(
  validation: ValidationBody,
  binding: RequiredValidationBinding,
): boolean {
  return validation.restrictionGeneration === binding.restrictionGeneration
    && validation.outputDigests.every(digest => binding.artifactDigests.includes(digest))
    && validationRevisionsMatch(validation, binding.targetRevisions)
}

function assertRequiredValidations(
  requirements: readonly CandidateValidationRequirement[],
  validations: readonly ValidationBody[],
  binding: RequiredValidationBinding,
): void {
  const bound = validations.filter(validation => isBoundValidation(validation, binding))
  for (const requirement of requirements) {
    const matched = bound.some(validation =>
      validation.capability === requirement.capability
      && validation.implementationVersion === requirement.implementationVersion
      && validation.ruleVersion === requirement.ruleVersion
      && validation.outcome === 'passed'
      && validation.conditions.length === 0)
    if (!matched) {
      throw new PatentCaseProtocolError(
        'POLICY_DENIED',
        `候选缺少可通过的专业校验：${requirement.capability}（实现 ${requirement.implementationVersion}，规则 ${requirement.ruleVersion}）`,
      )
    }
  }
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
  private readonly pendingValidations = new Map<Digest, StoredValidation>()
  private queue: Promise<void> = Promise.resolve()
  private closed = false

  constructor(
    private readonly service: PatentCase,
    private readonly writer: CaseHostWriter,
    private readonly context: OperationContext,
    private readonly workspaceRoot: string,
    private readonly producerIdentity: CaseToolProducer,
    private readonly readOptions: CasePackageReadOptions,
  ) {}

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
    return this.enqueue(() => this.writeContentAddressed(name, text, false))
  }

  /**
   * Write evidence metadata owned by this call's operation even when another operation stored the same bytes.
   * @param name - Whitelisted artifact name.
   * @param text - Artifact body.
   * @returns Content reference and full digest.
   */
  putContentAddressedForOperation(name: ArtifactName, text: string): Promise<{ ref: string; digest: string }> {
    return this.enqueue(() => this.writeContentAddressed(name, text, true))
  }

  private async writeContentAddressed(
    name: ArtifactName,
    text: string,
    operationOwned: boolean,
  ): Promise<{ ref: string; digest: string }> {
    this.assertOpen()
    const prepared = prepareArtifact(this.service, name, text)
    const existing = await this.findRegistrations(prepared.ref)
    this.assertContentMatches(existing, prepared)
    const reusable = operationOwned
      ? existing.find(item => item.body.operationId === this.context.operationId)
      : existing.find(item => item.body.registration === 'evidence') ?? existing[0]
    if (reusable === undefined) {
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
      this.pending.set(reusable.recordId, reusable)
    }
    return { ref: prepared.ref, digest: prepared.digest }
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
   * Record one immutable professional validation bound to this scope's inputs and restriction generation.
   * @param write - Validation capability, versions, inputs, outputs, and conclusion.
   * @returns Immutable record identity and bound restriction generation.
   */
  putValidation(write: CaseValidationWrite): Promise<CaseValidationRecord> {
    return this.enqueue(async () => {
      this.assertOpen()
      const validationId = write.validationId ?? this.deriveValidationId(write)
      if (write.integration !== undefined) {
        await this.assertValidationRevisions(write.integration)
      }
      await this.assertCurrentRestriction()
      const body: ValidationBody = {
        validationId,
        capability: write.capability,
        implementationVersion: write.implementationVersion,
        ruleVersion: write.ruleVersion,
        inputRefs: [...write.inputRefs],
        outputDigests: [...write.outputDigests],
        outcome: write.outcome,
        conditions: [...write.conditions],
        restrictionGeneration: this.context.restrictionGeneration,
        ...(write.integration === undefined ? {} : {
          integration: {
            mode: write.integration.mode,
            revisionRefs: write.integration.revisionRefs.map(ref => ({ ...ref })),
          },
        }),
      }
      const written = await this.writer.putCaseRecord(this.context, this.workspaceRoot, {
        schemaVersion: 1,
        kind: 'case.validation',
        createdAt: new Date().toISOString(),
        producer: this.producer(),
        body,
      }, this.readOptions)
      this.pendingValidations.set(written.digest, { recordId: written.digest, body })
      return {
        recordId: written.digest,
        validationId,
        restrictionGeneration: body.restrictionGeneration,
      }
    })
  }

  /**
   * Register all artifacts written through this scope as one immutable candidate.
   * @param options - Optional candidate id, targets, and additional references.
   * @returns Recorded or replayed candidate identity.
   */
  registerCandidate(options: RegisterCandidateOptions = {}): Promise<CandidateRegistration> {
    return this.enqueue(async () => {
      const pending = [...this.pending.values()]
      const validations = [...this.pendingValidations.values()]
      const artifactDigests = uniqueDigests(pending.map(item => item.body.contentDigest), options.artifactDigests ?? [])
      const requirements = options.requiredValidations ?? []
      const existing = validations.length > 0 || requirements.length > 0
        ? await this.existingCandidateForOperation()
        : undefined
      const ownedDigests = existing === undefined
        ? artifactDigests
        : uniqueDigests(artifactDigests, existing.body.artifactDigests)
      for (const validation of validations) {
        const missing = validation.body.outputDigests.find(digest => !ownedDigests.includes(digest))
        if (missing !== undefined) {
          throw new PatentCaseProtocolError(
            'RECORD_INVALID',
            `专业校验 ${validation.body.validationId} 的输出 ${missing} 未包含在候选中`,
          )
        }
      }
      if (requirements.length > 0) {
        const targets = existing === undefined
          ? options.targets ?? this.context.baseRevisions.map(ref => ({
            resourceId: ref.resourceId,
            baseRevisionId: ref.revisionId,
          }))
          : existing.body.targets
        const targetRevisions = await this.readTargetRevisionSnapshots(targets)
        assertRequiredValidations(
          requirements,
          existing === undefined ? validations.map(item => item.body) : existing.validations,
          {
            restrictionGeneration: this.context.restrictionGeneration,
            artifactDigests: existing === undefined ? artifactDigests : existing.body.artifactDigests,
            targetRevisions,
          },
        )
      }
      const registered = await this.writer.registerCaseCandidate(this.context, this.workspaceRoot, {
        ...(options.candidateId === undefined ? {} : { candidateId: options.candidateId }),
        createdAt: new Date().toISOString(),
        producer: this.producer(),
        ...(options.targets === undefined ? {} : { targets: options.targets }),
        artifactDigests,
        domainRecordIds: uniqueDigests(
          pending.map(item => item.recordId),
          [...this.pendingValidations.keys(), ...(options.domainRecordIds ?? [])],
        ),
        inputRefs: [...new Set(options.inputRefs ?? [])],
      }, this.readOptions)
      this.closed = true
      return {
        status: registered.status,
        candidateId: registered.candidateId,
        candidateRecordId: registered.candidateRecordId,
        artifactRefs: [...this.artifactRefs],
      }
    })
  }

  private deriveValidationId(write: CaseValidationWrite): string {
    const digest = this.service.digestContent(encoder.encode(this.service.canonicalize({
      kind: 'patent-case-tool.validation',
      operationId: this.context.operationId,
      capability: write.capability,
      implementationVersion: write.implementationVersion,
      ruleVersion: write.ruleVersion,
      inputRefs: [...write.inputRefs],
      outputDigests: [...write.outputDigests],
      outcome: write.outcome,
      conditions: [...write.conditions],
      ...(write.integration === undefined ? {} : { integration: write.integration }),
    })))
    return `validation_${digest.slice('sha256:'.length, 'sha256:'.length + 32)}`
  }

  private async assertValidationRevisions(integration: NonNullable<CaseValidationWrite['integration']>): Promise<void> {
    for (const ref of integration.revisionRefs) {
      await readBoundCaseRevision(
        this.service,
        this.workspaceRoot,
        this.context,
        ref.resourceId,
        ref.revisionId,
        this.readOptions,
        ref.snapshotDigest,
      )
    }
  }

  private async readTargetRevisionSnapshots(targets: readonly CandidateTarget[]): Promise<TargetRevisionSnapshots> {
    const snapshots = new Map<string, Digest>()
    for (const target of targets) {
      if (target.baseRevisionId === null) continue
      const revision = await readBoundCaseRevision(
        this.service,
        this.workspaceRoot,
        this.context,
        target.resourceId,
        target.baseRevisionId,
        this.readOptions,
      )
      snapshots.set(revisionKey(target.resourceId, target.baseRevisionId), revision.snapshotDigest)
    }
    return snapshots
  }

  private async existingCandidateForOperation(): Promise<{
    readonly body: CandidateBody
    readonly validations: ValidationBody[]
  } | undefined> {
    const projection = await this.readCurrentProjection()
    let body: CandidateBody | undefined
    for (const item of projection.records) {
      if (item.status !== 'valid' || item.record.kind !== 'case.candidate') continue
      if (item.record.body.operationId !== this.context.operationId) continue
      body = item.record.body
      break
    }
    if (body === undefined) return undefined
    const domainRecordIds = new Set<string>(body.domainRecordIds)
    const validations: ValidationBody[] = []
    for (const item of projection.records) {
      if (item.status !== 'valid' || item.record.kind !== 'case.validation') continue
      if (!domainRecordIds.has(item.id)) continue
      validations.push(item.record.body)
    }
    return { body, validations }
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
