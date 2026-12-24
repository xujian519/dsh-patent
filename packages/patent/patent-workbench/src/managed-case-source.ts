import { z } from 'zod'
import { brandString } from '@deepseek-ai/dsh-brand'
import {
  artifactRef,
  parseCadReviewThreadJson,
  parseDrawingArtifactJson,
  sha256Hex,
} from '@deepseek-ai/dsh-patent-core'
import type {
  ApplicationType,
  ApprovalReceiptVerifier,
  ApprovalVerificationRequest,
  ApprovalVerificationResult,
  CaseId,
  CaseSummary,
  DrawingArtifact,
  CadReviewThread,
  FigureId,
  SignedApprovalReceipt,
} from '@deepseek-ai/dsh-patent-core'
import type { ProjectId } from '@deepseek-ai/dsh-patent-core/workbench-types'
import type PatentCase from '@deepseek-ai/dsh-patent-case'
import { ARTIFACT_RECORD_KIND, parseArtifactBody } from '@deepseek-ai/dsh-patent-case-tools'
import { PatentCaseProtocolError, parseCaseJson } from '@deepseek-ai/dsh-patent-case/protocol'
import type {
  Digest,
  JsonObject,
  MatterId,
  PatentCaseProjection,
  ResourceId,
  RevisionId,
} from '@deepseek-ai/dsh-patent-case'
import type {
  FigureSourceCurrentPointer,
  FigureSourcePointerRef,
} from '@deepseek-ai/dsh-patent-tools/figure/engine'
import {
  ArtifactError,
  artifactRef as workflowArtifactRef,
  parseArtifactRef,
  verifyApprovalReceipt,
} from '@deepseek-ai/dsh-patent-workflow/artifacts'
import type { CaseManifest, VerifiedSource, WorkbenchRevisionContext } from './case-reader.ts'
import { WorkbenchCaseReader as LegacyCaseReader } from './case-reader.ts'
import { WorkbenchReadError } from './errors.ts'
import { MANAGED_CASE_READ_OPTIONS } from './managed-case-options.ts'
import { selectManagedProjectionResource } from './managed-projection.ts'
import { committedCaseRecords } from './managed-commit-index.ts'
import {
  assertArtifactRef,
  assertFigureId,
  assertSha256,
  errorMessage,
  type WorkbenchCapabilityOptions,
} from './validation.ts'

/** Resource domain type whose revision snapshot carries one managed workbench compatibility projection. */
export const WORKBENCH_PROJECTION_DOMAIN_TYPE = 'patent.figure.workbench' as const

const MATTER_ID_PATTERN = /^matter_[0-9a-f]{32}$/
const RESOURCE_ID_PATTERN = /^resource_[0-9a-f]{32}$/
const REVISION_ID_PATTERN = /^revision_[0-9a-f]{32}$/
const DIGEST_HEX_PATTERN = /^[0-9a-f]{64}$/
const ARTIFACT_REF_PATTERN = /^drawing_artifact@[0-9a-f]{64}$/
const PANEL_SUFFIX_PATTERN = /^[A-Za-z][A-Za-z0-9_-]*$/

/** One immutable source or artifact file stored as a managed case revision. */
export interface ManagedWorkbenchFileRef {
  readonly resourceId: ResourceId
  readonly revisionId: RevisionId
}

/** One source file reference bound by a managed workbench figure pointer. */
export interface ManagedWorkbenchSourceFileRef extends ManagedWorkbenchFileRef {
  readonly ref: string
  readonly sha256: string
}

/** One drawing artifact reference bound to a managed case revision. */
export interface ManagedWorkbenchArtifactFileRef extends ManagedWorkbenchFileRef {
  readonly ref: string
}

/** One figure pointer in the managed workbench compatibility projection. */
export interface ManagedWorkbenchFigure {
  readonly figureId: FigureId
  readonly figureNumber: number
  readonly panelSuffix?: string
  readonly artifactRef: string
  readonly artifactDigest: string
  readonly deliveryEligible?: boolean
  readonly sources: {
    readonly input: FigureSourcePointerRef
    readonly geometry: FigureSourcePointerRef
    readonly svg: FigureSourcePointerRef
    readonly specification?: FigureSourcePointerRef
  }
}

/**
 * Compatibility projection stored as a committed resource revision inside a managed case package.
 * The case package identity remains the external `MatterId`; `legacyCaseId` is retained only
 * to validate workbench artifacts and pointers created by the old case layout.
 */
export interface ManagedWorkbenchProjection {
  readonly schemaVersion: 1
  readonly legacyCaseId: string
  readonly title?: string
  readonly applicationType: ApplicationType
  readonly abstractFigureNumber?: number
  readonly figures: readonly ManagedWorkbenchFigure[]
  readonly artifacts: readonly ManagedWorkbenchArtifactFileRef[]
  readonly sources: readonly ManagedWorkbenchSourceFileRef[]
}

/** Options for constructing one managed read source bound to the current host call. */
export type ManagedWorkbenchCaseReaderOptions = {
  /** Public case service proxy for the current call, carrying its trusted invocation context. */
  readonly patentCase: PatentCase
  /** Configured workspace containing the managed case packages. */
  readonly workspaceRoot: string
  /** D4/formal mechanical capability flags for read-only projections. */
  readonly capabilities?: WorkbenchCapabilityOptions
  /** Whether restricted annotation editing is enabled for this deployment. */
  readonly restrictedEdit?: boolean
  /** Deployment issuer trusted for signed semantic receipts. */
  readonly approvalIssuer?: string
  /** Deployment signing key used to verify semantic receipts. */
  readonly approvalKey?: string
  /** Explicit project selected for reads; omitted selects only the shared compatibility projection. */
  readonly projectId?: ProjectId
}

const sourceRefSchema = z.object({
  ref: z.string().min(1).max(500).refine(value => !/[\0\r\n]/.test(value), '来源引用不能包含控制字符'),
  sha256: z.string().regex(DIGEST_HEX_PATTERN),
}).strict()

const artifactFileSchema = z.object({
  ref: z.string().regex(ARTIFACT_REF_PATTERN),
  resourceId: z.string().regex(RESOURCE_ID_PATTERN),
  revisionId: z.string().regex(REVISION_ID_PATTERN),
}).strict()

const sourceFileSchema = z.object({
  ref: z.string().min(1).max(500).refine(value => !/[\0\r\n]/.test(value), '来源引用不能包含控制字符'),
  sha256: z.string().regex(DIGEST_HEX_PATTERN),
  resourceId: z.string().regex(RESOURCE_ID_PATTERN),
  revisionId: z.string().regex(REVISION_ID_PATTERN),
}).strict()

const figureSchema = z.object({
  figureId: z.string().min(1).max(200),
  figureNumber: z.number().int().positive(),
  panelSuffix: z.string().regex(PANEL_SUFFIX_PATTERN).optional(),
  artifactRef: z.string().regex(ARTIFACT_REF_PATTERN),
  artifactDigest: z.string().regex(DIGEST_HEX_PATTERN),
  deliveryEligible: z.boolean().optional(),
  sources: z.object({
    input: sourceRefSchema,
    geometry: sourceRefSchema,
    svg: sourceRefSchema,
    specification: sourceRefSchema.optional(),
  }).strict(),
}).strict()

const projectionBodySchema = z.object({
  schemaVersion: z.literal(1),
  legacyCaseId: z.string().min(1).max(200).refine(value => value.trim() === value && !/[\0\r\n]/.test(value), 'legacyCaseId 不合法'),
  title: z.string().min(1).refine(value => value.trim().length > 0, 'title 不能为空白').optional(),
  applicationType: z.enum(['invention', 'utility_model']),
  abstractFigureNumber: z.number().int().positive().optional(),
  figures: z.array(figureSchema),
  artifacts: z.array(artifactFileSchema),
  sources: z.array(sourceFileSchema),
}).strict()

type ParsedProjectionBody = z.infer<typeof projectionBodySchema>

function figurePointerFields(
  figure: ParsedProjectionBody['figures'][number],
  sources: FigureSourceCurrentPointer['sources'],
): Omit<FigureSourceCurrentPointer, 'version' | 'caseId'> {
  return {
    figureId: brandString<FigureId>(figure.figureId),
    figureNumber: figure.figureNumber,
    ...(figure.panelSuffix === undefined ? {} : { panelSuffix: figure.panelSuffix }),
    artifactRef: figure.artifactRef,
    artifactDigest: figure.artifactDigest,
    ...(figure.deliveryEligible === undefined ? {} : { deliveryEligible: figure.deliveryEligible }),
    sources: {
      input: sources.input,
      geometry: sources.geometry,
      svg: sources.svg,
      ...(sources.specification === undefined ? {} : { specification: sources.specification }),
    },
  }
}

type ResolvedSourceEntry = ManagedWorkbenchFileRef & { readonly sha256: string }

interface ResolvedProjection {
  readonly raw: ManagedWorkbenchProjection
  readonly caseProjection: PatentCaseProjection
  readonly projectionResourceId: ResourceId
  readonly projectionRevisionId: RevisionId
  readonly commitHeads: readonly Digest[]
  readonly restrictionGeneration: number
  readonly projectId?: ProjectId
  readonly legacyCaseId: string
  readonly title?: string
  readonly applicationType: ApplicationType
  readonly abstractFigureNumber?: number
  readonly figures: readonly ManagedWorkbenchFigure[]
  readonly artifacts: ReadonlyMap<string, ManagedWorkbenchFileRef>
  readonly sources: ReadonlyMap<string, ResolvedSourceEntry>
  readonly approvalReceipts: ReadonlyMap<string, Digest>
}

/** Committed managed state plus exact current figure sources used by a revision writer. */
export interface ManagedWorkbenchRevisionState {
  readonly current: WorkbenchRevisionContext
  readonly projection: ManagedWorkbenchProjection
  readonly projectionResourceId: ResourceId
  readonly projectionRevisionId: RevisionId
  readonly commitHeads: readonly Digest[]
  readonly restrictionGeneration: number
}

/**
 * Convert one case-service failure into a structured workbench read error.
 * @param error - Failure raised by the authorized case service.
 * @param missingCode - Workbench code used when the requested case or content is absent.
 * @returns The mapped workbench failure.
 */
export function managedCaseError(
  error: unknown,
  missingCode: 'CASE_NOT_FOUND' | 'ARTIFACT_UNREADABLE',
): WorkbenchReadError {
  if (!(error instanceof PatentCaseProtocolError)) {
    return new WorkbenchReadError('ARTIFACT_UNREADABLE', errorMessage(error))
  }
  if (error.code === 'AUTHORIZATION_DENIED' || error.code === 'AUTHENTICATION_REQUIRED' || error.code === 'CASE_NOT_ADOPTED') {
    return new WorkbenchReadError('OPERATION_NOT_ALLOWED', `${error.code}: ${error.message}`, { patentCaseCode: error.code })
  }
  if (error.code === 'REFERENCE_MISSING') {
    return new WorkbenchReadError(missingCode, `${error.code}: ${error.message}`, { patentCaseCode: error.code })
  }
  return new WorkbenchReadError('ARTIFACT_UNREADABLE', `${error.code}: ${error.message}`, { patentCaseCode: error.code })
}

/**
 * Read-only managed workbench source backed by the public patent-case service.
 * The reader verifies a committed compatibility projection, reads only exact
 * revision bytes from ready commits, and reuses the same PDIR, SVG, evidence,
 * coverage, and version-review logic as the legacy reader.
 */
export class ManagedWorkbenchCaseReader extends LegacyCaseReader {
  private readonly patentCase: PatentCase
  private readonly workspaceRoot: string
  /** Project selected for this call, or `undefined` for the shared compatibility projection. */
  readonly projectId: ProjectId | undefined
  private readonly approvalOptions: { readonly trustedIssuers: readonly string[]; readonly signatureKey?: string } | undefined
  private readonly projections = new Map<string, Promise<ResolvedProjection>>()
  private readonly revisionTexts = new Map<string, Promise<string>>()
  private readonly reviewThreadCache = new Map<string, Promise<ReadonlyMap<string, CadReviewThread>>>()

  /**
   * @param options - Call-scoped case service proxy, workspace root, and read-only capabilities.
   */
  constructor(options: ManagedWorkbenchCaseReaderOptions) {
    const approvalIssuer = options.approvalIssuer?.trim() ?? ''
    const approvalKey = options.approvalKey ?? ''
    const signature = approvalKey === '' ? undefined : { signatureKey: approvalKey }
    const approvalOptions = approvalIssuer === ''
      ? undefined
      : { trustedIssuers: [approvalIssuer], ...signature }
    super(undefined, {
      restrictedEdit: options.restrictedEdit === true,
      capabilities: options.capabilities ?? {},
    })
    this.patentCase = options.patentCase
    this.workspaceRoot = options.workspaceRoot
    this.projectId = options.projectId
    this.approvalOptions = approvalOptions
  }

  /** Drop cached projections and revision bytes before another write or a post-commit refresh. */
  invalidate(): void {
    this.projections.clear()
    this.revisionTexts.clear()
    this.reviewThreadCache.clear()
  }

  /** @inheritdoc */
  override async listCaseSummaries(signal?: AbortSignal): Promise<readonly CaseSummary[]> {
    const matterIds = await this.caseCall(() => this.patentCase.listAuthorizedCases(this.workspaceRoot), 'CASE_NOT_FOUND')
    const summaries: CaseSummary[] = []
    for (const matterId of [...matterIds].sort()) {
      signal?.throwIfAborted()
      try {
        summaries.push(await this.readCaseSummary(matterId, signal))
      } catch (error) {
        if (error instanceof WorkbenchReadError
          && (error.workbenchError.code === 'CASE_NOT_FOUND' || error.workbenchError.code === 'PROJECT_REQUIRED')) continue
        throw error
      }
    }
    return summaries
  }

  protected override approvalVerifier(): ApprovalReceiptVerifier | undefined {
    const options = this.approvalOptions
    if (options === undefined) return undefined
    return {
      verify: request => this.verifyApprovalReceipt(request, options),
    }
  }

  /**
   * Read current verified sources and the committed projection identity needed to stage a revision.
   * @param caseId - Stable MatterId.
   * @param figureId - Current figure id.
   * @param signal - Optional cancellation signal.
   * @returns current artifact/source bytes plus projection, commit-head, and restriction state.
   */
  async readManagedRevisionState(
    caseId: string,
    figureId: string,
    signal?: AbortSignal,
  ): Promise<ManagedWorkbenchRevisionState> {
    const current = await super.readCurrentRevisionContext(caseId, figureId, signal)
    const projection = await this.projectionFor(current.caseDir)
    return {
      current,
      projection: projection.raw,
      projectionResourceId: projection.projectionResourceId,
      projectionRevisionId: projection.projectionRevisionId,
      commitHeads: projection.commitHeads,
      restrictionGeneration: projection.restrictionGeneration,
    }
  }

  /** Resolve a stable MatterId into the synthetic case key used by inherited readers. */
  protected override resolveCaseDir(caseId: string): Promise<string> {
    if (!MATTER_ID_PATTERN.test(caseId)) {
      return Promise.reject(new WorkbenchReadError('CASE_NOT_FOUND', `受管模式只接受稳定的 MatterId，收到 ${caseId}`))
    }
    return Promise.resolve(caseId)
  }

  /** Build the case manifest from the committed managed compatibility projection. */
  protected override async readManifest(caseDir: string, _caseId: string): Promise<CaseManifest> {
    const projection = await this.projectionFor(caseDir)
    return {
      caseId: projection.legacyCaseId,
      applicationType: projection.applicationType,
      ...(projection.title === undefined ? {} : { title: projection.title }),
      ...(projection.abstractFigureNumber === undefined ? {} : { abstractFigureNumber: projection.abstractFigureNumber }),
    }
  }

  /** Rebuild current figure pointers from the committed compatibility projection. */
  protected override async readPointers(caseDir: string, _caseId: string): Promise<readonly FigureSourceCurrentPointer[]> {
    const projection = await this.projectionFor(caseDir)
    const legacyCaseId = brandString<CaseId>(projection.legacyCaseId)
    return projection.figures.map(figure => ({
      version: 1,
      caseId: legacyCaseId,
      ...figurePointerFields(figure, figure.sources),
    }))
  }

  /** List immutable artifact refs present in the managed projection. */
  protected override async listFigureArtifactRefs(caseDir: string): Promise<readonly string[] | undefined> {
    const projection = await this.projectionFor(caseDir)
    return [...projection.artifacts.keys()].sort()
  }

  /** List committed project-scoped or shared review-thread artifact refs. */
  protected override async listReviewThreadRefs(caseDir: string): Promise<readonly string[]> {
    return [...(await this.reviewThreads(caseDir)).keys()].sort()
  }

  /** Return a previously loaded committed review-thread artifact. */
  protected override async readReviewThread(caseDir: string, ref: string): Promise<CadReviewThread> {
    const thread = (await this.reviewThreads(caseDir)).get(ref)
    if (thread === undefined) {
      throw new WorkbenchReadError('ARTIFACT_UNREADABLE', `受管案件缺少复核线程 ${ref}`)
    }
    return thread
  }

  private reviewThreads(caseDir: string): Promise<ReadonlyMap<string, CadReviewThread>> {
    const cached = this.reviewThreadCache.get(caseDir)
    if (cached !== undefined) return cached
    const pending = (async () => {
      const projection = await this.projectionFor(caseDir)
      const committed = committedCaseRecords(projection.caseProjection)
      const matterId = brandString<MatterId>(caseDir)
      const threads = new Map<string, CadReviewThread>()
      for (const state of projection.caseProjection.records) {
        if (state.status !== 'valid' || !committed.recordIds.has(state.id)
          || state.record.kind !== ARTIFACT_RECORD_KIND) continue
        let body: ReturnType<typeof parseArtifactBody>
        try {
          body = parseArtifactBody(state.record.body)
        } catch (error) {
          throw new WorkbenchReadError('ARTIFACT_UNREADABLE', `受管制品记录 ${state.id} 无效：${errorMessage(error)}`)
        }
        if (body.artifactName !== 'cad_review_thread' || body.registration !== 'evidence') continue
        const object = await this.caseCall(
          () => this.patentCase.readCaseObject(this.workspaceRoot, matterId, body.contentDigest, MANAGED_CASE_READ_OPTIONS),
          'ARTIFACT_UNREADABLE',
        )
        const text = new TextDecoder().decode(object.bytes)
        const refDigest = /^cad_review_thread@([0-9a-f]{64})$/u.exec(body.ref)?.[1]
        if (refDigest === undefined || sha256Hex(text) !== refDigest || refDigest !== body.digest) {
          throw new WorkbenchReadError('ARTIFACT_UNREADABLE', `受管复核线程 ${body.ref} 摘要不符`)
        }
        let thread: CadReviewThread
        try {
          thread = parseCadReviewThreadJson(text)
        } catch (error) {
          throw new WorkbenchReadError('ARTIFACT_UNREADABLE', `受管复核线程 ${body.ref} 无效：${errorMessage(error)}`)
        }
        const inScope = this.projectId === undefined
          ? thread.scope.scopeType === 'case'
          : thread.scope.scopeType === 'project'
            && thread.scope.matterId === caseDir
            && thread.scope.projectId === String(this.projectId)
        if (inScope) threads.set(body.ref, thread)
      }
      return threads
    })()
    this.reviewThreadCache.set(caseDir, pending)
    return pending
  }

  /** Read and verify one immutable artifact from its managed revision bytes. */
  protected override async readArtifact(caseDir: string, _caseId: string, figureId: string, ref: string): Promise<DrawingArtifact> {
    assertArtifactRef(ref)
    const projection = await this.projectionFor(caseDir)
    const entry = projection.artifacts.get(ref)
    if (entry === undefined) {
      throw new WorkbenchReadError('ARTIFACT_UNREADABLE', `受管案件缺少制品 ${ref}`)
    }
    const text = await this.revisionText(caseDir, entry, 'ARTIFACT_UNREADABLE')
    const expectedDigest = ref.slice('drawing_artifact@'.length)
    if (sha256Hex(text) !== expectedDigest) {
      throw new WorkbenchReadError('ARTIFACT_UNREADABLE', `制品 ${ref} 的正文摘要与引用不符`)
    }
    let artifact: DrawingArtifact
    try {
      artifact = parseDrawingArtifactJson(text)
    } catch (error) {
      throw new WorkbenchReadError('ARTIFACT_UNREADABLE', `制品 ${ref} 校验失败：${errorMessage(error)}`)
    }
    if (artifact.caseId !== projection.legacyCaseId) {
      throw new WorkbenchReadError('CROSS_CASE_REFERENCE', `制品属于旧案件 ${artifact.caseId}，与案件 ${projection.legacyCaseId} 不符`)
    }
    if (artifact.figureId !== figureId) {
      throw new WorkbenchReadError('CROSS_CASE_REFERENCE', `制品属于图 ${String(artifact.figureId)}，与请求图 ${figureId} 不符`)
    }
    if (artifactRef(artifact) !== ref) {
      throw new WorkbenchReadError('ARTIFACT_UNREADABLE', `制品内容摘要与引用 ${ref} 不一致`)
    }
    return artifact
  }

  /** Read one source map entry and verify its declared digest. */
  protected override async readVerified(
    caseDir: string,
    ref: string,
    expectedSha: string,
    label: string,
    mismatch: 'missing' | 'svg' | 'error',
  ): Promise<VerifiedSource> {
    const projection = await this.projectionFor(caseDir)
    const entry = projection.sources.get(ref)
    if (entry === undefined) return { present: false }
    const text = await this.revisionText(caseDir, entry, 'ARTIFACT_UNREADABLE')
    return this.verifiedSource(text, ref, expectedSha, label, mismatch)
  }

  /** Supply verified in-memory sources to the shared PDIR check recomputation. */
  protected override checkSourceReader(caseDir: string): (ref: string) => Promise<string | undefined> {
    return async (ref) => {
      try {
        const projection = await this.projectionFor(caseDir)
        const source = projection.sources.get(ref)
        if (source !== undefined) {
          const text = await this.revisionText(caseDir, source, 'ARTIFACT_UNREADABLE')
          return sha256Hex(text) === source.sha256 ? text : undefined
        }
        const artifact = projection.artifacts.get(ref)
        if (artifact !== undefined) {
          const text = await this.revisionText(caseDir, artifact, 'ARTIFACT_UNREADABLE')
          if (sha256Hex(text) !== ref.slice('drawing_artifact@'.length)) return undefined
          parseDrawingArtifactJson(text)
          return text
        }
        return undefined
      } catch {
        return undefined
      }
    }
  }

  private async projectionFor(caseDir: string): Promise<ResolvedProjection> {
    let pending = this.projections.get(caseDir)
    if (pending === undefined) {
      pending = this.loadProjection(caseDir)
      this.projections.set(caseDir, pending)
    }
    return pending
  }

  private async loadProjection(caseDir: string): Promise<ResolvedProjection> {
    const matterId = brandString<MatterId>(caseDir)
    const projection = await this.caseCall(
      () => this.patentCase.readCaseProjection(this.workspaceRoot, matterId, MANAGED_CASE_READ_OPTIONS),
      'CASE_NOT_FOUND',
    )
    const resource = selectManagedProjectionResource(projection, this.projectId, caseDir)
    const approvalReceipts = this.approvalReceiptsOf(projection)
    const head = resource.heads[0] as (typeof resource.heads)[number]
    const revision = await this.caseCall(
      () => this.patentCase.readCaseRevision(
        this.workspaceRoot,
        matterId,
        resource.resourceId,
        head.revisionId,
        MANAGED_CASE_READ_OPTIONS,
      ),
      'ARTIFACT_UNREADABLE',
    )
    let body: unknown
    try {
      body = parseCaseJson(new TextDecoder().decode(revision.bytes))
    } catch (error) {
      throw new WorkbenchReadError('ARTIFACT_UNREADABLE', `受管图面投影正文不是有效 JSON：${errorMessage(error)}`)
    }
    const readyCommitIds = new Set(projection.commits
      .filter(commit => commit.status === 'ready')
      .map(commit => String(commit.recordId)))
    const commits = projection.records.flatMap(state => state.status === 'valid' && state.record.kind === 'case.commit'
      && readyCommitIds.has(state.id)
      ? [{ id: state.id as Digest, parents: state.record.body.parentCommitIds }]
      : [])
    const parents = new Set(commits.flatMap(commit => [...commit.parents]))
    return {
      caseProjection: projection,
      ...resolveProjectionBody(body, {
        projectionResourceId: resource.resourceId,
        projectionRevisionId: head.revisionId,
        commitHeads: commits.filter(commit => !parents.has(commit.id)).map(commit => commit.id),
        restrictionGeneration: projection.restrictionGeneration,
        ...(this.projectId === undefined ? {} : { projectId: this.projectId }),
      }),
      approvalReceipts,
    }
  }

  private approvalReceiptsOf(projection: PatentCaseProjection): ReadonlyMap<string, Digest> {
    const receipts = new Map<string, Digest>()
    for (const state of projection.records) {
      if (state.kind !== ARTIFACT_RECORD_KIND) continue
      if (state.status === 'invalid') {
        throw new WorkbenchReadError('ARTIFACT_UNREADABLE', `受管制品记录 ${state.id} 无效：${state.message}`)
      }
      if (state.status === 'unsupported') {
        throw new WorkbenchReadError('ARTIFACT_UNREADABLE', `受管制品记录 ${state.id} 需要当前宿主不支持的能力`)
      }
      let body: ReturnType<typeof parseArtifactBody>
      try {
        body = parseArtifactBody(state.record.body as JsonObject)
      } catch (error) {
        throw new WorkbenchReadError('ARTIFACT_UNREADABLE', `受管制品记录 ${state.id} 无效：${errorMessage(error)}`)
      }
      if (body.artifactName !== 'figure_review') continue
      const existing = receipts.get(body.ref)
      if (existing !== undefined && existing !== body.contentDigest) {
        throw new WorkbenchReadError('ARTIFACT_UNREADABLE', `受管审批记录 ${body.ref} 声明了多个内容摘要`)
      }
      receipts.set(body.ref, body.contentDigest)
    }
    return receipts
  }

  private async verifyApprovalReceipt(
    request: ApprovalVerificationRequest,
    options: { readonly trustedIssuers: readonly string[]; readonly signatureKey?: string },
  ): Promise<ApprovalVerificationResult> {
    if (!MATTER_ID_PATTERN.test(request.caseDir)) {
      throw new ArtifactError('invalid-ref', '受管审批校验缺少稳定的 MatterId')
    }
    const parsedRef = parseArtifactRef(request.receiptRef)
    if (parsedRef.name !== 'figure_review') {
      throw new ArtifactError('invalid-name', `审批信封引用必须以 figure_review 开头：${request.receiptRef}`)
    }
    const projection = await this.projectionFor(request.caseDir)
    const contentDigest = projection.approvalReceipts.get(request.receiptRef)
    if (contentDigest === undefined) {
      throw new ArtifactError('missing-artifact', `受管审批信封 ${request.receiptRef} 不存在`)
    }
    const object = await this.caseCall(
      () => this.patentCase.readCaseObject(
        this.workspaceRoot,
        brandString<MatterId>(request.caseDir),
        contentDigest,
        MANAGED_CASE_READ_OPTIONS,
      ),
      'ARTIFACT_UNREADABLE',
    )
    const text = new TextDecoder().decode(object.bytes)
    if (workflowArtifactRef('figure_review', text) !== request.receiptRef) {
      throw new ArtifactError('digest-mismatch', `受管审批信封 ${request.receiptRef} 的正文摘要不匹配`)
    }
    let receipt: unknown
    try {
      receipt = JSON.parse(text)
    } catch (error) {
      throw new ArtifactError('index-unreadable', `受管审批信封 ${request.receiptRef} 不是合法 JSON：${errorMessage(error)}`)
    }
    if (typeof receipt !== 'object' || receipt === null || Array.isArray(receipt)) {
      throw new ArtifactError('index-unreadable', `受管审批信封 ${request.receiptRef} 必须是 JSON 对象`)
    }
    return verifyApprovalReceipt(options, {
      caseId: request.caseId,
      envelope: {
        version: 1,
        receiptRef: request.receiptRef,
        receipt: receipt as SignedApprovalReceipt,
      },
      expected: request.expected,
    })
  }

  private async revisionText(
    caseDir: string,
    entry: ManagedWorkbenchFileRef,
    missingCode: 'CASE_NOT_FOUND' | 'ARTIFACT_UNREADABLE',
  ): Promise<string> {
    const key = `${caseDir}\u0000${entry.resourceId}\u0000${entry.revisionId}`
    let pending = this.revisionTexts.get(key)
    if (pending === undefined) {
      pending = (async () => {
        const matterId = brandString<MatterId>(caseDir)
        const revision = await this.caseCall(
          () => this.patentCase.readCaseRevision(
            this.workspaceRoot,
            matterId,
            entry.resourceId,
            entry.revisionId,
            MANAGED_CASE_READ_OPTIONS,
          ),
          missingCode,
        )
        return new TextDecoder().decode(revision.bytes)
      })()
      this.revisionTexts.set(key, pending)
    }
    return pending
  }

  private async caseCall<T>(
    operation: () => Promise<T>,
    missingCode: 'CASE_NOT_FOUND' | 'ARTIFACT_UNREADABLE',
  ): Promise<T> {
    try {
      return await operation()
    } catch (error) {
      throw managedCaseError(error, missingCode)
    }
  }
}

type ResolvedProjectionBody = Omit<ResolvedProjection, 'caseProjection'>

function resolveProjectionBody(
  body: unknown,
  identity: {
    readonly projectionResourceId: ResourceId
    readonly projectionRevisionId: RevisionId
    readonly commitHeads: readonly Digest[]
    readonly restrictionGeneration: number
    readonly projectId?: ProjectId
  },
): ResolvedProjectionBody {
  const parsed = projectionBodySchema.safeParse(body)
  if (!parsed.success) {
    throw new WorkbenchReadError('ARTIFACT_UNREADABLE', `受管图面投影记录不合法：${parsed.error.message}`)
  }
  return resolveParsedProjection(parsed.data, identity)
}

function resolveParsedProjection(
  data: ParsedProjectionBody,
  identity: {
    readonly projectionResourceId: ResourceId
    readonly projectionRevisionId: RevisionId
    readonly commitHeads: readonly Digest[]
    readonly restrictionGeneration: number
    readonly projectId?: ProjectId
  },
): ResolvedProjectionBody {
  const artifacts = new Map<string, ManagedWorkbenchFileRef>()
  for (const artifact of data.artifacts) {
    if (artifacts.has(artifact.ref)) {
      throw new WorkbenchReadError('ARTIFACT_UNREADABLE', `受管图面投影重复声明制品 ${artifact.ref}`)
    }
    artifacts.set(artifact.ref, {
      resourceId: brandString<ResourceId>(artifact.resourceId),
      revisionId: brandString<RevisionId>(artifact.revisionId),
    })
  }
  const sources = new Map<string, ResolvedSourceEntry>()
  for (const source of data.sources) {
    if (sources.has(source.ref)) {
      throw new WorkbenchReadError('ARTIFACT_UNREADABLE', `受管图面投影重复声明来源 ${source.ref}`)
    }
    sources.set(source.ref, {
      sha256: source.sha256,
      resourceId: brandString<ResourceId>(source.resourceId),
      revisionId: brandString<RevisionId>(source.revisionId),
    })
  }
  const figureIds = new Set<string>()
  const figureNumberKeys = new Set<string>()
  const figures = data.figures.map((figure): ManagedWorkbenchFigure => {
    assertFigureId(figure.figureId)
    assertArtifactRef(figure.artifactRef)
    assertSha256(figure.artifactDigest, 'artifactDigest')
    if (figureIds.has(figure.figureId)) {
      throw new WorkbenchReadError('ARTIFACT_UNREADABLE', `受管图面投影重复声明图 id ${figure.figureId}`)
    }
    figureIds.add(figure.figureId)
    const numberKey = `${String(figure.figureNumber)}:${figure.panelSuffix ?? ''}`
    if (figureNumberKeys.has(numberKey)) {
      throw new WorkbenchReadError('ARTIFACT_UNREADABLE', `受管图面投影重复声明图号 ${numberKey}`)
    }
    figureNumberKeys.add(numberKey)
    if (!artifacts.has(figure.artifactRef)) {
      throw new WorkbenchReadError('ARTIFACT_UNREADABLE', `受管图面投影缺少当前制品 ${figure.artifactRef}`)
    }
    const requireSource = (ref: FigureSourcePointerRef): FigureSourcePointerRef => {
      const source = sources.get(ref.ref)
      if (source === undefined || source.sha256 !== ref.sha256) {
        throw new WorkbenchReadError('ARTIFACT_UNREADABLE', `受管图面投影缺少匹配的来源 ${ref.ref}`)
      }
      return ref
    }
    const input = requireSource(figure.sources.input)
    const geometry = requireSource(figure.sources.geometry)
    const svg = requireSource(figure.sources.svg)
    const specification = figure.sources.specification === undefined
      ? undefined
      : requireSource(figure.sources.specification)
    return figurePointerFields(figure, {
      input,
      geometry,
      svg,
      ...(specification === undefined ? {} : { specification }),
    })
  }).sort((left, right) => {
    if (left.figureNumber !== right.figureNumber) return left.figureNumber - right.figureNumber
    return String(left.figureId).localeCompare(String(right.figureId))
  })
  const raw: ManagedWorkbenchProjection = {
    schemaVersion: 1,
    legacyCaseId: data.legacyCaseId,
    ...(data.title === undefined ? {} : { title: data.title }),
    applicationType: data.applicationType,
    ...(data.abstractFigureNumber === undefined ? {} : { abstractFigureNumber: data.abstractFigureNumber }),
    figures,
    artifacts: data.artifacts.map(artifact => ({
      ...artifact,
      resourceId: brandString<ResourceId>(artifact.resourceId),
      revisionId: brandString<RevisionId>(artifact.revisionId),
    })),
    sources: data.sources.map(source => ({
      ...source,
      resourceId: brandString<ResourceId>(source.resourceId),
      revisionId: brandString<RevisionId>(source.revisionId),
    })),
  }
  return {
    raw,
    ...identity,
    legacyCaseId: data.legacyCaseId,
    applicationType: data.applicationType,
    ...(data.title === undefined ? {} : { title: data.title }),
    ...(data.abstractFigureNumber === undefined ? {} : { abstractFigureNumber: data.abstractFigureNumber }),
    figures,
    artifacts,
    sources,
    approvalReceipts: new Map(),
  }
}
