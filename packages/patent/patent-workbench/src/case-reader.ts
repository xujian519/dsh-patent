/**
 * Read-only filesystem reader for patent figure workbench cases.
 *
 * The reader resolves case ids inside one configured root, reads only the
 * immutable pointers, artifacts, and content-addressed sources under that
 * case, recomputes checks without any approval shortcut, and never writes to
 * the case directory. Every path crossing the filesystem is confined to the
 * resolved case root and rejects escape attempts with PATH_NOT_ALLOWED.
 * @module @deepseek-ai/dsh-patent-workbench/case-reader
 */

import { readdir, readFile, stat } from 'node:fs/promises'
import { basename, resolve } from 'node:path'
import {
  artifactRef,
  cadGeometryFactDigest,
  cadReviewThreadDigest,
  parseCadGeometryFactJson,
  parseDrawingArtifactJson,
  parseCadReviewThreadJson,
  serializeCadReviewThread,
  sha256Hex,
  WORKBENCH_DTO_V2,
} from '@deepseek-ai/dsh-patent-core'
import type {
  ApplicationType,
  ApprovalExpectation,
  ApprovalReceiptVerifier,
  CaseId,
  CaseSummary,
  DrawingArtifact,
  CadReviewThread,
  FigureCaseSnapshot,
  FigureId,
  PdirGeometry,
  SourceContentRef,
  WorkbenchCurrentVersion,
  WorkbenchFigureChecks,
  WorkbenchSourceDigest,
} from '@deepseek-ai/dsh-patent-core'
import { getArtifact } from '@deepseek-ai/dsh-patent-workflow/artifacts'
import { projectCadReviewThreads, readCurrentFigurePointerFile } from '@deepseek-ai/dsh-patent-tools/figure/engine'
import type { FigureSourceCurrentPointer } from '@deepseek-ai/dsh-patent-tools/figure/engine'
import {
  assertGeometryMatchesPdir, buildFeatureCoverageMatrix, buildPdirFigureChecks, parsePdirGeometryJson,
  resolveSpecificationParagraph, reviewFigureVersion,
} from '@deepseek-ai/dsh-patent-tools/figure/checks'
import type {
  FeatureCoverageFeature,
  FeatureCoverageGeometryFact,
  PreviousReceipt,
  PreviousReceiptVerification,
} from '@deepseek-ai/dsh-patent-tools/figure/checks'
import { WorkbenchReadError } from './errors.ts'
import { buildFigureIssues } from './figure-issues.ts'
import type { WorkbenchCaseSource } from './case-source.ts'
import {
  assertArtifactRef,
  assertCaseId,
  assertFigureId,
  assertSha256,
  capabilitiesFor,
  confinedPath,
  errorMessage,
  isMissing,
  limitationsFor,
  type WorkbenchCapabilityOptions,
} from './validation.ts'
import type {
  CadSourceReviewThreadView,
  CadSourceReviewThreadsRequest,
  CadSourceReviewThreadsResult,
  FigureCoverageMatrixRequest,
  FigureCoverageMatrixResult,
  FigureVersionReviewResult,
  VersionReviewClaimedOriginalInput,
  VersionReviewPreviousReceiptInput,
  WorkbenchFigureMediaPayload,
  WorkbenchFigureVersion,
  WorkbenchSpecificationParagraph,
} from './types.ts'

/** Current pointer file name for a figure identity. */
function pointerStem(figureNumber: number, panelSuffix?: string): string {
  return `fig${String(figureNumber)}${panelSuffix ?? ''}`
}

/** Minimal validated case manifest persisted beside its immutable figure sources. */
export type CaseManifest = {
  readonly caseId: string
  readonly title?: string
  readonly applicationType: ApplicationType
  readonly abstractFigureNumber?: number
}

/** Verified optional source text. */
export type VerifiedSource =
  | { readonly present: false }
  | { readonly present: true; readonly text: string; readonly bytes: number }

/** Verified PDIR-G source with either parsed geometry or the missing result. */
type ReadGeometryResult =
  | {
    readonly geometry: PdirGeometry
    readonly source: { readonly present: true; readonly text: string; readonly bytes: number }
    readonly sha256: string
  }
  | { readonly geometry?: undefined; readonly source: VerifiedSource; readonly sha256: string }

/** Detached snapshot data read from one artifact and its sources. */
type SnapshotSources = {
  readonly geometry?: PdirGeometry
  readonly svgText?: string
  readonly svgBytes?: number
  readonly specification?: { readonly text: string; readonly sourceRef: string }
  readonly sourceDigests: readonly WorkbenchSourceDigest[]
}

/** Reader deployment options exposed through capabilities and check recomputation. */
export type WorkbenchCaseReaderOptions = {
  /** Whether restricted annotation editing and revision approval are enabled. */
  readonly restrictedEdit?: boolean
  /** Optional approval verifier used when recomputing evidence checks. */
  readonly approvals?: ApprovalReceiptVerifier
  /** D4/formal mechanical feature flags exposed in capability rows. */
  readonly capabilities?: WorkbenchCapabilityOptions
}

/** Verified mutation context for one current figure, consumed only by the Host writer. */
export type WorkbenchRevisionContext = {
  readonly caseDir: string
  readonly pointer: FigureSourceCurrentPointer
  readonly artifact: DrawingArtifact
  readonly geometry: PdirGeometry
  readonly geometryText: string
  readonly geometrySha256: string
  readonly svgText: string
  readonly svgSha256: string
}

/**
 * Reader over one configured case root.
 */
export class WorkbenchCaseReader implements WorkbenchCaseSource {
  private readonly root: string | undefined
  private readonly restrictedEdit: boolean
  private readonly approvals: ApprovalReceiptVerifier | undefined
  private readonly capabilityOptions: WorkbenchCapabilityOptions

  /**
   * @param caseRoot - Directory containing `<caseId>/` case directories; blank/absent enables an empty workbench.
   * @param options - Restricted-edit capability, optional approval verifier, and feature flags.
   */
  constructor(caseRoot?: string, options: WorkbenchCaseReaderOptions = {}) {
    const trimmed = caseRoot?.trim()
    this.root = trimmed === undefined || trimmed === '' ? undefined : resolve(trimmed)
    this.restrictedEdit = options.restrictedEdit === true
    this.approvals = options.approvals
    this.capabilityOptions = options.capabilities ?? {}
  }

  /**
   * List every loadable case in deterministic name order.
   * @param signal - Optional cancellation signal checked before each case.
   * @returns case summaries; directories without a case manifest are ignored.
   */
  async listCaseSummaries(signal?: AbortSignal): Promise<readonly CaseSummary[]> {
    if (this.root === undefined) return []
    let entries
    try {
      entries = await readdir(this.root, { withFileTypes: true })
    } catch (error) {
      if (isMissing(error)) return []
      throw new WorkbenchReadError('ARTIFACT_UNREADABLE', `案件根目录不可读：${errorMessage(error)}`)
    }
    const summaries: CaseSummary[] = []
    for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
      signal?.throwIfAborted()
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue
      try {
        summaries.push(await this.readCaseSummary(entry.name, signal))
      } catch (error) {
        if (error instanceof WorkbenchReadError && error.workbenchError.code === 'CASE_NOT_FOUND') continue
        throw error
      }
    }
    return summaries
  }

  /**
   * Read one case summary.
   * @param caseId - Case directory name.
   * @param signal - Optional cancellation signal.
   * @returns versioned case summary with current figure pointers.
   */
  async readCaseSummary(caseId: string, signal?: AbortSignal): Promise<CaseSummary> {
    assertCaseId(caseId)
    const caseDir = await this.resolveCaseDir(caseId)
    signal?.throwIfAborted()
    const manifest = await this.readManifest(caseDir, caseId)
    const pointers = await this.readPointers(caseDir, caseId)
    const figureNumbers = [...new Set(pointers.map(pointer => pointer.figureNumber))].sort((a, b) => a - b)
    const currentVersions: WorkbenchCurrentVersion[] = pointers.map(pointer => ({
      figureNumber: pointer.figureNumber,
      figureId: pointer.figureId,
      artifactRef: pointer.artifactRef,
      artifactDigest: pointer.artifactDigest,
    }))
    const capabilities = capabilitiesFor(this.restrictedEdit, this.capabilityOptions)
    return {
      version: WORKBENCH_DTO_V2,
      caseId: caseId as CaseId,
      ...(manifest.title === undefined ? {} : { title: manifest.title }),
      applicationType: manifest.applicationType,
      figureNumbers,
      ...(manifest.abstractFigureNumber === undefined ? {} : { abstractFigureNumber: manifest.abstractFigureNumber }),
      currentVersions,
      capabilities,
      limitations: limitationsFor(capabilities),
    }
  }

  /**
   * Read the current immutable snapshot of one figure.
   * @param caseId - Case directory name.
   * @param figureId - Current figure id.
   * @param signal - Optional cancellation signal.
   * @returns versioned figure snapshot with checks and located issues.
   */
  async readFigureSnapshot(caseId: string, figureId: string, signal?: AbortSignal): Promise<FigureCaseSnapshot> {
    assertCaseId(caseId)
    assertFigureId(figureId)
    const { caseDir, manifest, pointers, pointer, artifact } = await this.readCurrentFigure(caseId, figureId, signal)
    return this.buildSnapshot({
      caseId,
      caseDir,
      manifest,
      artifact,
      pointer,
      figureNumbers: pointers.map(candidate => candidate.figureNumber),
    })
  }

  /**
   * Read one historical immutable snapshot by artifact ref.
   * @param caseId - Case directory name.
   * @param figureId - Figure id bound by the artifact.
   * @param ref - Immutable `drawing_artifact@<sha256>` reference.
   * @param signal - Optional cancellation signal.
   * @returns versioned figure snapshot for that artifact.
   */
  async readFigureVersionSnapshot(
    caseId: string,
    figureId: string,
    ref: string,
    signal?: AbortSignal,
  ): Promise<FigureCaseSnapshot> {
    assertCaseId(caseId)
    assertFigureId(figureId)
    assertArtifactRef(ref)
    const caseDir = await this.resolveCaseDir(caseId)
    signal?.throwIfAborted()
    const manifest = await this.readManifest(caseDir, caseId)
    const pointers = await this.readPointers(caseDir, caseId)
    const artifact = await this.readArtifact(caseDir, caseId, figureId, ref)
    const figures = pointers.filter(pointer => pointer.figureId === figureId)
    const figureNumbers = figures.length > 0
      ? pointers.map(pointer => pointer.figureNumber)
      : [artifact.figureNumber]
    return this.buildSnapshot({
      caseId,
      caseDir,
      manifest,
      artifact,
      figureNumbers,
    })
  }

  /**
   * List the immutable artifact versions present for one figure.
   * @param caseId - Case directory name.
   * @param figureId - Figure id.
   * @returns current version first, then historical versions in digest order.
   */
  async listFigureVersions(caseId: string, figureId: string): Promise<readonly WorkbenchFigureVersion[]> {
    assertCaseId(caseId)
    assertFigureId(figureId)
    const caseDir = await this.resolveCaseDir(caseId)
    const pointers = await this.readPointers(caseDir, caseId)
    const current = pointers.find(pointer => pointer.figureId === figureId)
    if (current === undefined) {
      throw new WorkbenchReadError('FIGURE_NOT_FOUND', `案件 ${caseId} 找不到当前图 ${figureId}`)
    }
    const refs = await this.listFigureArtifactRefs(caseDir)
    if (refs === undefined) {
      return [{ artifactRef: current.artifactRef, artifactDigest: current.artifactDigest, evidenceGrade: 'pdir', current: true }]
    }
    const versions: WorkbenchFigureVersion[] = []
    for (const ref of refs) {
      try {
        const artifact = await this.readArtifact(caseDir, caseId, figureId, ref)
        versions.push({
          artifactRef: ref,
          artifactDigest: artifact.digests.artifactDigest,
          evidenceGrade: 'pdir',
          current: ref === current.artifactRef,
        })
      } catch (error) {
        /* v8 ignore next 4 -- readArtifact 只抛出可跳过的 CROSS_CASE_REFERENCE / ARTIFACT_UNREADABLE */
        if (!(error instanceof WorkbenchReadError
          && (error.workbenchError.code === 'CROSS_CASE_REFERENCE' || error.workbenchError.code === 'ARTIFACT_UNREADABLE'))) {
          throw error
        }
      }
    }
    versions.sort((left, right) => Number(right.current) - Number(left.current)
      || left.artifactRef.localeCompare(right.artifactRef))
    if (!versions.some(version => version.current)) {
      versions.unshift({
        artifactRef: current.artifactRef,
        artifactDigest: current.artifactDigest,
        evidenceGrade: 'pdir',
        current: true,
      })
    }
    return versions
  }

  /**
   * List immutable drawing artifact refs available to one case.
   * @param caseDir - Confined case directory.
   * @returns Matching refs sorted by name, or `undefined` when no artifact directory exists.
   */
  protected async listFigureArtifactRefs(caseDir: string): Promise<readonly string[] | undefined> {
    const dir = confinedPath('artifacts', caseDir, '制品目录')
    let names: string[]
    try {
      names = await readdir(dir)
    } catch (error) {
      if (isMissing(error)) return undefined
      throw new WorkbenchReadError('ARTIFACT_UNREADABLE', `制品目录不可读：${errorMessage(error)}`)
    }
    const refs: string[] = []
    for (const name of names.sort()) {
      const match = /^(drawing_artifact@[0-9a-f]{64})\.json$/.exec(name)
      if (match !== null) refs.push(match[1] as string)
    }
    return refs
  }

  /**
   * Read the current version's SVG media payload.
   * @param caseId - Case directory name.
   * @param figureId - Current figure id.
   * @param signal - Optional cancellation signal.
   * @returns SVG text bound to the artifact delivery hash.
   */
  async readFigureMedia(caseId: string, figureId: string, signal?: AbortSignal): Promise<WorkbenchFigureMediaPayload> {
    assertCaseId(caseId)
    assertFigureId(figureId)
    const { caseDir, pointer, artifact } = await this.readCurrentFigure(caseId, figureId, signal)
    return this.mediaPayload(caseId, caseDir, artifact, pointer)
  }

  /**
   * Build the D4 technical-feature coverage matrix from the current immutable
   * figure artifact, its re-readable specification source and caller features.
   * Missing plan/specification stays explicitly degraded instead of claiming a
   * complete matrix.
   * @param request - Case/figure ids, features, and optional customer-drawing regions.
   * @param signal - Optional cancellation signal.
   * @returns coverage rows, status counts, degraded reasons and summary.
   */
  async readCoverageMatrix(
    request: FigureCoverageMatrixRequest,
    signal?: AbortSignal,
  ): Promise<FigureCoverageMatrixResult> {
    if (this.capabilityOptions.coverageMatrix !== true) {
      throw new WorkbenchReadError('OPERATION_NOT_ALLOWED', '技术特征覆盖矩阵未启用（Config.coverageMatrix=false）')
    }
    assertCaseId(request.caseId)
    assertFigureId(request.figureId)
    const { caseDir, pointer, artifact } = await this.readCurrentFigure(request.caseId, request.figureId, signal)
    const { sources } = await this.readSnapshotSources(caseDir, artifact, pointer)
    const geometryFacts = await this.resolveGeometryFacts(caseDir, artifact, request.features)
    return buildFeatureCoverageMatrix({
      caseId: request.caseId,
      pdir: artifact.pdir,
      features: request.features,
      ...(sources.specification === undefined ? {} : { specification: sources.specification }),
      ...(request.customerFigureNumbers === undefined ? {} : { customerFigureNumbers: request.customerFigureNumbers }),
      ...(request.originalRegions === undefined ? {} : { originalRegions: request.originalRegions }),
      ...(geometryFacts.length === 0 ? {} : { geometryFacts }),
    })
  }

  /** Load geometry facts only from the artifact's verified immutable document sources. */
  private async resolveGeometryFacts(
    caseDir: string,
    artifact: DrawingArtifact,
    features: readonly FeatureCoverageFeature[],
  ): Promise<readonly FeatureCoverageGeometryFact[]> {
    const refs = new Map<string, SourceContentRef>()
    for (const feature of features) {
      for (const candidate of feature.geometryFactRefs ?? []) {
        const raw: unknown = candidate
        if (typeof raw !== 'object' || raw === null
          || typeof candidate.ref !== 'string' || candidate.ref === ''
          || typeof candidate.sha256 !== 'string' || !/^[0-9a-f]{64}$/u.test(candidate.sha256)
          || typeof candidate.mediaType !== 'string') continue
        refs.set(JSON.stringify([candidate.ref, candidate.sha256, candidate.mediaType]), candidate)
      }
    }
    const resolved: FeatureCoverageGeometryFact[] = []
    for (const ref of refs.values()) {
      const source = artifact.pdir.document.sources.find(item => item.ref === ref.ref
        && item.sha256 === ref.sha256
        && item.mediaType === ref.mediaType)
      if (source === undefined) continue
      const loaded = await this.readVerified(caseDir, source.ref, source.sha256, '几何事实来源', 'missing')
      if (!loaded.present) continue
      let fact: ReturnType<typeof parseCadGeometryFactJson>
      try {
        fact = parseCadGeometryFactJson(loaded.text)
      } catch (_error) {
        // Malformed optional evidence is reported as not_assessed by the matrix.
        continue
      }
      if (cadGeometryFactDigest(fact) !== ref.sha256) continue
      resolved.push({ ref, fact })
    }
    return resolved
  }

  /**
   * List legacy review-thread refs. Managed readers override this with committed projection records.
   * @param caseDir - Resolved case root or managed identity.
   * @returns Immutable `cad_review_thread@` refs.
   */
  protected async listReviewThreadRefs(caseDir: string): Promise<readonly string[]> {
    const directory = confinedPath('artifacts', caseDir, '复核线程制品目录')
    let entries
    try {
      entries = await readdir(directory, { withFileTypes: true })
    } catch (error) {
      if (isMissing(error)) return []
      throw new WorkbenchReadError('ARTIFACT_UNREADABLE', `复核线程制品目录不可读：${errorMessage(error)}`)
    }
    return entries.filter(entry => entry.isFile() && /^cad_review_thread@[0-9a-f]{64}\.json$/u.test(entry.name))
      .map(entry => entry.name.slice(0, -'.json'.length))
      .sort()
  }

  /**
   * Read and verify one legacy review-thread artifact.
   * @param caseDir - Resolved case root.
   * @param ref - Immutable thread ref.
   * @returns Parsed thread.
   */
  protected async readReviewThread(caseDir: string, ref: string): Promise<CadReviewThread> {
    const loaded = await getArtifact(caseDir, ref)
    const match = /^cad_review_thread@([0-9a-f]{64})$/u.exec(ref)
    if (match === null || sha256Hex(loaded.text) !== match[1]) {
      throw new WorkbenchReadError('ARTIFACT_UNREADABLE', `复核线程 ${ref} 的摘要与正文不符`)
    }
    try {
      return parseCadReviewThreadJson(loaded.text)
    } catch (error) {
      throw new WorkbenchReadError('ARTIFACT_UNREADABLE', `复核线程 ${ref} 无效：${errorMessage(error)}`)
    }
  }

  /**
   * List immutable CAD review threads with current source/mapping status and figure projection.
   * @param request - Case, current figure and DTO version.
   * @param signal - Optional cancellation signal.
   * @returns Current head per thread with projection into the requested figure.
   */
  async listCadSourceReviewThreads(
    request: CadSourceReviewThreadsRequest,
    signal?: AbortSignal,
  ): Promise<CadSourceReviewThreadsResult> {
    assertCaseId(request.caseId)
    assertFigureId(request.figureId)
    const { caseDir, pointer, artifact } = await this.readCurrentFigure(request.caseId, request.figureId, signal)
    const { sources } = await this.readSnapshotSources(caseDir, artifact, pointer)
    const refs = await this.listReviewThreadRefs(caseDir)
    const loaded: { readonly ref: string; readonly thread: CadReviewThread }[] = []
    for (const ref of refs) {
      signal?.throwIfAborted()
      loaded.push({ ref, thread: await this.readReviewThread(caseDir, ref) })
    }
    const versions = selectLatestCadReviewThreads(loaded)
    const byDigest = new Map(loaded.map(({ thread }) => [cadReviewThreadDigest(thread), thread]))
    const availableRefs = new Set(artifact.pdir.document.sources.map(source => source.ref))
    const geometry = sources.geometry
    const threads = await Promise.all([...versions]
      .sort((left, right) => left.thread.threadId.localeCompare(right.thread.threadId, 'en'))
      .map(async ({ ref, thread }): Promise<CadSourceReviewThreadView> => {
        const sourceStatus = availableRefs.has(thread.sourceBundleRef.ref) ? 'current' : 'stale'
        let mappingStatus: 'current' | 'stale' | 'not_applicable' = 'not_applicable'
        if (thread.mappingRef !== undefined) {
          mappingStatus = availableRefs.has(thread.mappingRef.ref) ? 'current' : 'stale'
        }
        let stateStatus: 'current' | 'stale' | 'not_applicable' = 'not_applicable'
        if (thread.stateRef !== undefined) {
          stateStatus = availableRefs.has(thread.stateRef.ref) ? 'current' : 'stale'
        }
        const resolutionStatus = thread.status === 'closed'
          ? await this.verifyClosedThreadResolution(thread, byDigest, caseDir, request.caseId)
          : 'not_applicable'
        const invalidatedScopes = [
          ...(sourceStatus === 'stale' ? ['cad-source'] : []),
          ...(mappingStatus === 'stale' ? ['cad-mapping'] : []),
          ...(stateStatus === 'stale' ? ['cad-state'] : []),
          ...(resolutionStatus === 'unverified' ? ['resolution-receipt'] : []),
        ]
        let projections: ReturnType<typeof projectCadReviewThreads>
        if (geometry === undefined) {
          projections = []
        } else {
          projections = projectCadReviewThreads({
            pdir: geometry,
            opinions: [{
              threadId: thread.threadId,
              componentId: thread.componentId,
              ruleId: thread.ruleId,
              ...(thread.locationHint === undefined ? {} : { locationHint: thread.locationHint }),
            }],
          })
        }
        return {
          ref,
          thread,
          sourceStatus,
          mappingStatus,
          stateStatus,
          resolutionStatus,
          invalidatedScopes,
          projections,
        }
      }))
    return { version: WORKBENCH_DTO_V2, caseId: request.caseId, threads }
  }

  /** Verify that a closed thread is unchanged from its receipt-bound parent and has a trusted receipt. */
  private async verifyClosedThreadResolution(
    thread: CadReviewThread,
    byDigest: ReadonlyMap<string, CadReviewThread>,
    caseDir: string,
    caseId: CaseId,
  ): Promise<'verified' | 'unverified'> {
    if (thread.resolutionReceiptRef === undefined || thread.parentRevisionSha256 === undefined) return 'unverified'
    const parent = byDigest.get(thread.parentRevisionSha256)
    if (parent === undefined) return 'unverified'
    const { resolutionReceiptRef: _parentReceipt, ...parentBase } = parent
    const expected: CadReviewThread = {
      ...parentBase,
      status: 'closed',
      resolutionReceiptRef: thread.resolutionReceiptRef,
      parentRevisionSha256: thread.parentRevisionSha256,
    }
    if (serializeCadReviewThread(expected) !== serializeCadReviewThread(thread)) return 'unverified'
    const approvals = this.approvalVerifier()
    if (approvals === undefined) return 'unverified'
    try {
      const verified = await approvals.verify({
        caseDir,
        receiptRef: thread.resolutionReceiptRef,
        caseId,
        expected: { scope: 'evidence-confirmation', evidenceDigest: thread.parentRevisionSha256 },
      })
      return verified.decision === 'approved' ? 'verified' : 'unverified'
    } catch {
      return 'unverified'
    }
  }

  /**
   * Compare an original filing-date artifact against the current (or another
   * immutable) artifact of the same figure without writing to the case.
   * @param caseId - Case directory name.
   * @param figureId - Figure id.
   * @param originalRef - Earlier immutable artifact ref (`drawing_artifact@<sha256>`).
   * @param currentRef - Comparison artifact ref; omitted uses the current version.
   * @param signal - Optional cancellation signal.
   * @param options - Optional claimed original regions and previous receipt context.
   * @returns side-by-side version review with disclosed original locations and receipt validity.
   */
  async compareFigureVersions(
    caseId: string,
    figureId: string,
    originalRef: string,
    currentRef?: string,
    signal?: AbortSignal,
    options?: {
      readonly claimedOriginal?: readonly VersionReviewClaimedOriginalInput[]
      readonly previousReceipt?: VersionReviewPreviousReceiptInput
    },
  ): Promise<FigureVersionReviewResult> {
    assertCaseId(caseId)
    assertFigureId(figureId)
    assertArtifactRef(originalRef)
    if (currentRef !== undefined) assertArtifactRef(currentRef)
    if (options?.claimedOriginal !== undefined) {
      const subjects: readonly string[] = ['component', 'relation']
      for (const claim of options.claimedOriginal) {
        if (!subjects.includes(claim.subject)
          || typeof claim.id !== 'string' || claim.id.trim() === ''
          || typeof claim.quote !== 'string' || claim.quote.trim() === '') {
          throw new WorkbenchReadError('INVALID_INPUT', 'claimedOriginal 条目必须包含有效的 subject/id/quote')
        }
      }
    }
    if (options?.previousReceipt !== undefined) {
      const receipt = options.previousReceipt
      if (typeof receipt.receiptRef !== 'string' || receipt.receiptRef.trim() === '') {
        throw new WorkbenchReadError('INVALID_INPUT', 'previousReceipt.receiptRef 不能为空')
      }
      if (receipt.semanticDigest !== undefined) assertSha256(receipt.semanticDigest, 'previousReceipt.semanticDigest')
      if (receipt.artifactDigest !== undefined) assertSha256(receipt.artifactDigest, 'previousReceipt.artifactDigest')
    }
    const caseDir = await this.resolveCaseDir(caseId)
    signal?.throwIfAborted()
    await this.readManifest(caseDir, caseId)
    const pointers = await this.readPointers(caseDir, caseId)
    const load = async (ref: string | undefined): Promise<{
      readonly snapshot: Parameters<typeof reviewFigureVersion>[0]['original']
      readonly specification?: { readonly text: string; readonly sourceRef: string }
      readonly semanticConfirmation?: DrawingArtifact['pdir']['document']['semanticConfirmation']
    }> => {
      const pointer = ref === undefined
        ? pointers.find(candidate => candidate.figureId === figureId)
        : pointers.find(candidate => candidate.figureId === figureId && candidate.artifactRef === ref)
      if (ref === undefined && pointer === undefined) {
        throw new WorkbenchReadError('FIGURE_NOT_FOUND', `案件 ${caseId} 找不到当前图 ${figureId}`)
      }
      const artifact = ref === undefined && pointer !== undefined
        ? await this.readArtifact(caseDir, caseId, figureId, pointer.artifactRef)
        : await this.readArtifact(caseDir, caseId, figureId, ref as string)
      this.assertPointerMatchesArtifact(pointer, artifact)
      const { sources } = await this.readSnapshotSources(caseDir, artifact, pointer)
      return {
        snapshot: {
          artifactRef: artifactRef(artifact),
          artifactDigest: artifact.digests.artifactDigest,
          semanticDigest: artifact.digests.caseSemanticDigest,
          pdir: artifact.pdir,
          ...(sources.geometry === undefined ? {} : { geometry: sources.geometry }),
          svgSha256: artifact.chain.deliveredSvgSha256,
        },
        ...(sources.specification === undefined ? {} : { specification: sources.specification }),
        ...(artifact.pdir.document.semanticConfirmation === undefined
          ? {}
          : { semanticConfirmation: artifact.pdir.document.semanticConfirmation }),
      }
    }
    const original = await load(originalRef)
    signal?.throwIfAborted()
    const current = await load(currentRef)
    const confirmation = original.semanticConfirmation
    let previousReceipt: PreviousReceipt | undefined
    if (options?.previousReceipt !== undefined) {
      const receipt = options.previousReceipt
      const verification = await this.verifyStoredPreviousReceipt(caseDir, caseId, receipt.receiptRef, [
        { scope: 'figure-semantic', semanticDigest: current.snapshot.semanticDigest },
        ...(current.snapshot.svgSha256 === undefined
          ? []
          : [{
            scope: 'figure-delivery' as const,
            artifactDigest: current.snapshot.artifactDigest,
            semanticDigest: current.snapshot.semanticDigest,
            deliveredSvgSha256: current.snapshot.svgSha256,
          }]),
      ])
      previousReceipt = {
        receiptRef: receipt.receiptRef,
        ...(verification === undefined ? {} : { verification }),
      }
    } else if (confirmation !== undefined) {
      const verification = await this.verifyStoredPreviousReceipt(caseDir, caseId, confirmation.approvalReceiptRef, [
        { scope: 'figure-semantic', semanticDigest: confirmation.semanticDigest },
      ])
      previousReceipt = {
        receiptRef: confirmation.approvalReceiptRef,
        ...(verification === undefined ? {} : { verification }),
      }
    }
    return reviewFigureVersion({
      caseId: caseId as CaseId,
      figureId: figureId as FigureId,
      original: original.snapshot,
      current: current.snapshot,
      ...(original.specification === undefined ? {} : { originalDisclosure: original.specification }),
      ...(options?.claimedOriginal === undefined ? {} : { claimedOriginal: options.claimedOriginal }),
      ...(previousReceipt === undefined ? {} : { previousReceipt }),
    })
  }

  /** Resolve the current pointer and immutable artifact for one figure. */
  protected async readCurrentFigure(caseId: string, figureId: string, signal?: AbortSignal): Promise<{
    readonly caseDir: string
    readonly manifest: CaseManifest
    readonly pointers: readonly FigureSourceCurrentPointer[]
    readonly pointer: FigureSourceCurrentPointer
    readonly artifact: DrawingArtifact
  }> {
    const caseDir = await this.resolveCaseDir(caseId)
    signal?.throwIfAborted()
    const manifest = await this.readManifest(caseDir, caseId)
    const pointers = await this.readPointers(caseDir, caseId)
    const pointer = pointers.find(candidate => candidate.figureId === figureId)
    if (pointer === undefined) {
      throw new WorkbenchReadError('FIGURE_NOT_FOUND', `案件 ${caseId} 找不到当前图 ${figureId}`)
    }
    const artifact = await this.readArtifact(caseDir, caseId, figureId, pointer.artifactRef)
    this.assertPointerMatchesArtifact(pointer, artifact)
    return { caseDir, manifest, pointers, pointer, artifact }
  }

  /** 当前指针与它指向的不可变 artifact 必须在摘要与图号上一致。 */
  private assertPointerMatchesArtifact(pointer: FigureSourceCurrentPointer | undefined, artifact: DrawingArtifact): void {
    if (pointer === undefined) return
    if (artifact.digests.artifactDigest !== pointer.artifactDigest || artifact.figureNumber !== pointer.figureNumber) {
      throw new WorkbenchReadError('ARTIFACT_UNREADABLE', `图 ${String(artifact.figureId)} 的当前指针与 artifact 身份不一致`)
    }
  }

  /**
   * Read one historical version's SVG media payload.
   * @param caseId - Case directory name.
   * @param figureId - Figure id bound by the artifact.
   * @param ref - Immutable artifact reference.
   * @param signal - Optional cancellation signal.
   * @returns SVG text bound to that artifact's delivery hash.
   */
  async readFigureVersionMedia(
    caseId: string,
    figureId: string,
    ref: string,
    signal?: AbortSignal,
  ): Promise<WorkbenchFigureMediaPayload> {
    assertCaseId(caseId)
    assertFigureId(figureId)
    assertArtifactRef(ref)
    const caseDir = await this.resolveCaseDir(caseId)
    signal?.throwIfAborted()
    const artifact = await this.readArtifact(caseDir, caseId, figureId, ref)
    return this.mediaPayload(caseId, caseDir, artifact)
  }

  /**
   * Read the current immutable artifact with its verified PDIR-G and SVG text.
   * Used only by the Host writer before applying a restricted patch.
   * @param caseId - Case directory name.
   * @param figureId - Current figure id.
   * @param signal - Optional cancellation signal.
   * @returns Case directory, pointer, artifact, and verified geometry and SVG sources.
   */
  async readCurrentRevisionContext(
    caseId: string,
    figureId: string,
    signal?: AbortSignal,
  ): Promise<WorkbenchRevisionContext> {
    assertCaseId(caseId)
    assertFigureId(figureId)
    const { caseDir, pointer, artifact } = await this.readCurrentFigure(caseId, figureId, signal)
    const geometry = await this.readGeometry(caseDir, artifact, pointer)
    if (geometry.geometry === undefined) {
      throw new WorkbenchReadError('ARTIFACT_UNREADABLE', `图 ${figureId} 缺少可读的 PDIR-G`)
    }
    const geometryValue = geometry.geometry
    const geometryText = geometry.source.text
    const svg = await this.readSvgText(caseDir, artifact, pointer)
    if (!svg.present) {
      throw new WorkbenchReadError('ARTIFACT_UNREADABLE', `图 ${figureId} 缺少可读的交付 SVG`)
    }
    if (sha256Hex(svg.text) !== artifact.chain.deliveredSvgSha256) {
      throw new WorkbenchReadError('SVG_HASH_MISMATCH', `图 ${figureId} 的 SVG 与交付链摘要不符`)
    }
    return {
      caseDir,
      pointer,
      artifact,
      geometry: geometryValue,
      geometryText,
      geometrySha256: geometry.sha256,
      svgText: svg.text,
      svgSha256: artifact.chain.deliveredSvgSha256,
    }
  }

  /**
   * Resolve one specification paragraph for an issue's citation.
   * @param caseId - Case directory name.
   * @param paragraphRef - `章节#序号` or `[0012]` locator.
   * @returns found flag and paragraph text when resolvable.
   */
  async readSpecificationParagraph(caseId: string, paragraphRef: string): Promise<WorkbenchSpecificationParagraph> {
    assertCaseId(caseId)
    if (typeof paragraphRef !== 'string' || paragraphRef.length === 0 || paragraphRef.length > 200 || /[\0\r\n]/.test(paragraphRef)) {
      throw new WorkbenchReadError('INVALID_INPUT', `说明书段落定位不合法：${JSON.stringify(paragraphRef)}`)
    }
    const caseDir = await this.resolveCaseDir(caseId)
    const pointers = await this.readPointers(caseDir, caseId)
    for (const pointer of pointers) {
      const specRef = pointer.sources.specification
      if (specRef === undefined) continue
      const source = await this.readVerified(caseDir, specRef.ref, specRef.sha256, '说明书来源', 'missing')
      if (!source.present) continue
      const text = resolveSpecificationParagraph(source.text, paragraphRef)
      if (text !== undefined) {
        return { version: WORKBENCH_DTO_V2, caseId: caseId as CaseId, paragraphRef, found: true, text }
      }
    }
    return { version: WORKBENCH_DTO_V2, caseId: caseId as CaseId, paragraphRef, found: false }
  }

  /** Resolve the case directory inside the confined root. */
  protected async resolveCaseDir(caseId: string): Promise<string> {
    if (this.root === undefined) {
      throw new WorkbenchReadError('CASE_NOT_FOUND', `未配置案件根目录，找不到案件 ${caseId}`)
    }
    const candidate = confinedPath(caseId, this.root, '案号')
    try {
      const info = await stat(candidate)
      if (!info.isDirectory()) throw new WorkbenchReadError('CASE_NOT_FOUND', `案件 ${caseId} 不是目录`)
    } catch (error) {
      if (error instanceof WorkbenchReadError) throw error
      if (isMissing(error)) throw new WorkbenchReadError('CASE_NOT_FOUND', `案件 ${caseId} 不存在`)
      throw new WorkbenchReadError('ARTIFACT_UNREADABLE', '案件目录不可读')
    }
    return candidate
  }

  /** Read and validate the case manifest. */
  protected async readManifest(caseDir: string, caseId: string): Promise<CaseManifest> {
    const path = confinedPath('workbench-case.json', caseDir, '案件清单')
    let text: string
    try {
      text = await readFile(path, 'utf8')
    } catch (error) {
      if (isMissing(error)) throw new WorkbenchReadError('CASE_NOT_FOUND', `案件 ${caseId} 缺少 workbench-case.json`)
      throw new WorkbenchReadError('ARTIFACT_UNREADABLE', `案件清单不可读：${errorMessage(error)}`)
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      throw new WorkbenchReadError('ARTIFACT_UNREADABLE', '案件清单不是合法 JSON')
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new WorkbenchReadError('ARTIFACT_UNREADABLE', '案件清单必须是 JSON 对象')
    }
    const record = parsed as Record<string, unknown>
    if (record['schemaVersion'] !== 1) {
      throw new WorkbenchReadError('ARTIFACT_UNREADABLE', `案件清单版本不受支持：${String(record['schemaVersion'])}`)
    }
    if (typeof record['caseId'] !== 'string' || record['caseId'].trim() === '') {
      throw new WorkbenchReadError('ARTIFACT_UNREADABLE', '案件清单缺少 caseId')
    }
    if (record['caseId'] !== caseId) {
      throw new WorkbenchReadError('CROSS_CASE_REFERENCE', `案件清单属于 ${record['caseId']}，与请求案件 ${caseId} 不符`)
    }
    const applicationType = record['applicationType']
    if (applicationType !== 'invention' && applicationType !== 'utility_model') {
      throw new WorkbenchReadError('ARTIFACT_UNREADABLE', `案件清单 applicationType 不合法：${String(applicationType)}`)
    }
    const title = typeof record['title'] === 'string' && record['title'].trim() !== '' ? record['title'] : undefined
    const abstractFigureNumber = record['abstractFigureNumber']
    if (abstractFigureNumber !== undefined
      && (typeof abstractFigureNumber !== 'number' || !Number.isInteger(abstractFigureNumber) || abstractFigureNumber <= 0)) {
      throw new WorkbenchReadError('ARTIFACT_UNREADABLE', '案件清单 abstractFigureNumber 必须是正整数')
    }
    return {
      caseId,
      applicationType,
      ...(title === undefined ? {} : { title }),
      ...(abstractFigureNumber === undefined ? {} : { abstractFigureNumber }),
    }
  }

  /** Discover and validate every current figure pointer in the case. */
  protected async readPointers(caseDir: string, caseId: string): Promise<readonly FigureSourceCurrentPointer[]> {
    const dir = confinedPath('figure-sources/current', caseDir, '当前版本目录')
    let names: string[]
    try {
      names = await readdir(dir)
    } catch (error) {
      if (isMissing(error)) return []
      throw new WorkbenchReadError('ARTIFACT_UNREADABLE', `当前版本目录不可读：${errorMessage(error)}`)
    }
    const pointers: FigureSourceCurrentPointer[] = []
    const seen = new Set<string>()
    for (const name of names.filter(candidate => candidate.endsWith('.json')).sort()) {
      const path = confinedPath(`figure-sources/current/${name}`, caseDir, '当前版本指针')
      let pointer: FigureSourceCurrentPointer | undefined
      try {
        pointer = await readCurrentFigurePointerFile(path)
      } catch (error) {
        throw new WorkbenchReadError('ARTIFACT_UNREADABLE', `当前版本指针不可读：${errorMessage(error)}`)
      }
      if (pointer === undefined) continue
      if (pointer.caseId !== caseId) {
        throw new WorkbenchReadError('CROSS_CASE_REFERENCE', `当前版本指针 ${name} 属于案件 ${pointer.caseId}，与请求案件 ${caseId} 不符`)
      }
      assertFigureId(pointer.figureId)
      if (!Number.isInteger(pointer.figureNumber) || pointer.figureNumber <= 0) {
        throw new WorkbenchReadError('ARTIFACT_UNREADABLE', `当前版本指针 ${name} 的图号不合法`)
      }
      if (basename(path) !== `${pointerStem(pointer.figureNumber, pointer.panelSuffix)}.json`) {
        throw new WorkbenchReadError('ARTIFACT_UNREADABLE', `当前版本指针 ${name} 与图身份不一致`)
      }
      if (seen.has(pointer.figureId)) {
        throw new WorkbenchReadError('ARTIFACT_UNREADABLE', `当前版本目录存在重复图 id：${pointer.figureId}`)
      }
      seen.add(pointer.figureId)
      pointers.push(pointer)
    }
    return pointers.sort((left, right) => {
      if (left.figureNumber !== right.figureNumber) return left.figureNumber - right.figureNumber
      return String(left.figureId).localeCompare(String(right.figureId))
    })
  }

  /** Read, parse, and verify one immutable artifact from the case store. */
  protected async readArtifact(caseDir: string, caseId: string, figureId: string, ref: string): Promise<DrawingArtifact> {
    assertArtifactRef(ref)
    confinedPath(`artifacts/${ref}.json`, caseDir, '制品')
    let text: string
    try {
      text = (await getArtifact(caseDir, ref)).text
    } catch {
      throw new WorkbenchReadError('ARTIFACT_UNREADABLE', `制品 ${ref} 不可读`)
    }
    return this.parseVerifiedArtifact(text, ref, caseId, figureId)
  }

  /**
   * Parse artifact bytes and verify the artifact's case, figure, and content identity.
   * @param text - Artifact JSON bytes.
   * @param ref - Immutable `drawing_artifact@<sha256>` reference the bytes must match.
   * @param caseId - Case the artifact must belong to.
   * @param figureId - Figure the artifact must belong to.
   * @returns the parsed artifact.
   */
  protected parseVerifiedArtifact(text: string, ref: string, caseId: string, figureId: string): DrawingArtifact {
    let artifact: DrawingArtifact
    try {
      artifact = parseDrawingArtifactJson(text)
    } catch (error) {
      throw new WorkbenchReadError('ARTIFACT_UNREADABLE', `制品 ${ref} 校验失败：${errorMessage(error)}`)
    }
    if (artifact.caseId !== caseId) {
      throw new WorkbenchReadError('CROSS_CASE_REFERENCE', `制品属于案件 ${artifact.caseId}，与请求案件 ${caseId} 不符`)
    }
    if (artifact.figureId !== figureId) {
      throw new WorkbenchReadError('CROSS_CASE_REFERENCE', `制品属于图 ${String(artifact.figureId)}，与请求图 ${figureId} 不符`)
    }
    if (artifactRef(artifact) !== ref) {
      throw new WorkbenchReadError('ARTIFACT_UNREADABLE', `制品内容摘要与引用 ${ref} 不一致`)
    }
    return artifact
  }

  /** Read optional source text and verify its digest. */
  protected async readVerified(
    caseDir: string,
    ref: string,
    expectedSha: string,
    label: string,
    mismatch: 'missing' | 'svg' | 'error',
  ): Promise<VerifiedSource> {
    const path = confinedPath(ref, caseDir, label)
    let text: string
    try {
      text = await readFile(path, 'utf8')
    } catch (error) {
      if (isMissing(error)) return { present: false }
      throw new WorkbenchReadError('ARTIFACT_UNREADABLE', `${label}不可读`)
    }
    return this.verifiedSource(text, ref, expectedSha, label, mismatch)
  }

  /** Validate verified source bytes against their expected digest and mismatch policy. */
  protected verifiedSource(
    text: string,
    ref: string,
    expectedSha: string,
    label: string,
    mismatch: 'missing' | 'svg' | 'error',
  ): VerifiedSource {
    if (sha256Hex(text) !== expectedSha) {
      if (mismatch === 'svg') throw new WorkbenchReadError('SVG_HASH_MISMATCH', `${label}摘要与声明不符：${ref}`)
      if (mismatch === 'error') throw new WorkbenchReadError('ARTIFACT_UNREADABLE', `${label}摘要与声明不符：${ref}`)
      return { present: false }
    }
    return { present: true, text, bytes: new TextEncoder().encode(text).length }
  }

  /** Read the artifact's SVG text from its pointer or supporting evidence. */
  private async readSvgText(
    caseDir: string,
    artifact: DrawingArtifact,
    pointer?: FigureSourceCurrentPointer,
  ): Promise<VerifiedSource> {
    const candidates = pointer === undefined
      ? artifact.supportingEvidence
        .filter(source => source.mediaType === 'image/svg+xml')
        .map(source => ({ ref: source.ref, sha256: source.sha256 }))
      : [pointer.sources.svg]
    let firstPresent: VerifiedSource | undefined
    for (const candidate of candidates) {
      const source = await this.readVerified(caseDir, candidate.ref, candidate.sha256, 'SVG 来源', 'svg')
      if (!source.present) continue
      if (candidate.sha256 !== artifact.chain.deliveredSvgSha256 && candidate.sha256 !== artifact.chain.checkedSvgSha256) {
        throw new WorkbenchReadError('SVG_HASH_MISMATCH', `SVG 来源摘要不属于制品 ${artifact.figureId} 的交付链`)
      }
      if (candidate.sha256 === artifact.chain.deliveredSvgSha256) return source
      firstPresent ??= source
    }
    return firstPresent ?? { present: false }
  }

  /** Read the geometry source and validate it against the artifact PDIR. */
  private async readGeometry(
    caseDir: string,
    artifact: DrawingArtifact,
    pointer?: FigureSourceCurrentPointer,
  ): Promise<ReadGeometryResult> {
    const descriptor = pointer?.sources.geometry ?? artifact.geometryContent
    if (descriptor === undefined) return { source: { present: false }, sha256: '' }
    const source = await this.readVerified(caseDir, descriptor.ref, descriptor.sha256, '几何来源', 'error')
    if (!source.present) return { source, sha256: descriptor.sha256 }
    if (pointer !== undefined
      && artifact.geometryContent !== undefined
      && pointer.sources.geometry.sha256 !== artifact.geometryContent.sha256) {
      throw new WorkbenchReadError('ARTIFACT_UNREADABLE', '当前指针的几何来源与 artifact 的 geometryContent 不一致')
    }
    try {
      const geometry = parsePdirGeometryJson(source.text)
      assertGeometryMatchesPdir(geometry, artifact.pdir, artifact.figureId)
      return { geometry, source, sha256: descriptor.sha256 }
    } catch {
      throw new WorkbenchReadError('ARTIFACT_UNREADABLE', 'PDIR-G 校验失败')
    }
  }

  /**
   * Optional in-memory source reader for check recomputation.
   * @param caseDir - Confined case directory.
   * @returns A source reader, or `undefined` to read the legacy directory layout.
   */
  protected checkSourceReader(caseDir: string): ((ref: string) => Promise<string | undefined>) | undefined {
    void caseDir
    return undefined
  }

  /** Resolve the verifier used when recomputing semantic evidence checks. */
  protected approvalVerifier(): ApprovalReceiptVerifier | undefined {
    return this.approvals
  }

  /**
   * Read and verify one stored previous receipt against candidate current expectations.
   * Unconfigured verification, missing envelope, bad signature or digest mismatch all
   * leave the receipt unverified; only a verified approved receipt yields digests.
   * @param caseDir - Case root directory holding the trusted artifact store.
   * @param caseId - Case identity bound to the receipt.
   * @param receiptRef - `figure_review@<64 hex>` to read from the trusted store.
   * @param expectations - Candidate scope and digest expectations in try order.
   * @returns Verified receipt facts, or undefined when verification does not succeed.
   */
  private async verifyStoredPreviousReceipt(
    caseDir: string,
    caseId: string,
    receiptRef: string,
    expectations: readonly ApprovalExpectation[],
  ): Promise<PreviousReceiptVerification | undefined> {
    const approvals = this.approvalVerifier()
    if (approvals === undefined) return undefined
    for (const expected of expectations) {
      let result
      try {
        result = await approvals.verify({
          caseDir,
          receiptRef,
          caseId: caseId as CaseId,
          expected,
        })
      } catch (error: unknown) {
        void error
        // 未验签、非可信签发者、引用不可读或该 scope 摘要不符：继续尝试其他合法 scope，最终仍按未验证处理。
        continue
      }
      if (result.receiptRef !== receiptRef || result.decision !== 'approved' || result.issuer.trim() === '') continue
      return {
        receiptRef,
        scope: expected.scope,
        issuer: result.issuer,
        decision: result.decision,
        ...(expected.scope === 'figure-semantic' ? { semanticDigest: expected.semanticDigest } : {}),
        ...(expected.scope === 'figure-delivery'
          ? { semanticDigest: expected.semanticDigest, artifactDigest: expected.artifactDigest }
          : {}),
      }
    }
    return undefined
  }

  /** Read all snapshot sources and recomputed checks with no approval shortcut. */
  private async readSnapshotSources(
    caseDir: string,
    artifact: DrawingArtifact,
    pointer?: FigureSourceCurrentPointer,
  ): Promise<{ readonly sources: SnapshotSources; readonly checks: WorkbenchFigureChecks }> {
    const inputDescriptor = pointer?.sources.input
      ?? artifact.supportingEvidence.find(source => source.mediaType === 'application/json' && source.ref !== artifact.geometryContent?.ref)
    const input: VerifiedSource = inputDescriptor === undefined
      ? { present: false }
      : await this.readVerified(caseDir, inputDescriptor.ref, inputDescriptor.sha256, '输入来源', 'missing')
    const inputSha = inputDescriptor?.sha256 ?? ''
    const geometry = await this.readGeometry(caseDir, artifact, pointer)
    const svg = await this.readSvgText(caseDir, artifact, pointer)
    const specDescriptor = pointer?.sources.specification
      ?? artifact.pdir.document.sources.find(source => source.ref.startsWith('figure-sources/specification.'))
    const specification: VerifiedSource = specDescriptor === undefined
      ? { present: false }
      : await this.readVerified(caseDir, specDescriptor.ref, specDescriptor.sha256, '说明书来源', 'missing')
    const specSha = specDescriptor?.sha256 ?? ''
    const specificationSource = specDescriptor !== undefined && specification.present
      ? { text: specification.text, sourceRef: specDescriptor.ref }
      : undefined
    let checks: WorkbenchFigureChecks
    try {
      const readSource = this.checkSourceReader(caseDir)
      const approvals = this.approvalVerifier()
      const computed = await buildPdirFigureChecks({
        caseDir,
        artifact,
        ...(readSource === undefined ? {} : { readSource }),
        ...(svg.present ? { svgText: svg.text } : {}),
        ...(approvals === undefined ? {} : { approvals }),
      })
      checks = {
        renderCheck: computed.renderCheck,
        annotationCheck: computed.annotationCheck,
        analysisComparison: computed.analysisComparison,
        reproducibilityCheck: computed.reproducibilityCheck,
        evidenceCheck: computed.evidenceCheck,
      }
    } catch {
      throw new WorkbenchReadError('ARTIFACT_UNREADABLE', '附图检查无法重算')
    }
    const sourceDigests: WorkbenchSourceDigest[] = [
      { role: 'input', mediaType: 'application/json', sha256: inputSha, present: input.present },
      { role: 'geometry', mediaType: 'application/json', sha256: geometry.sha256, present: geometry.source.present },
      { role: 'svg', mediaType: 'image/svg+xml', sha256: artifact.chain.deliveredSvgSha256, present: svg.present },
      { role: 'specification', mediaType: 'text/plain', sha256: specSha, present: specification.present },
    ]
    return {
      sources: {
        ...(geometry.geometry === undefined ? {} : { geometry: geometry.geometry }),
        ...(svg.present ? { svgText: svg.text, svgBytes: svg.bytes } : {}),
        ...(specificationSource === undefined ? {} : { specification: specificationSource }),
        sourceDigests,
      },
      checks,
    }
  }

  /** Build one complete snapshot from an artifact and its sources. */
  private async buildSnapshot(input: {
    readonly caseId: string
    readonly caseDir: string
    readonly manifest: CaseManifest
    readonly artifact: DrawingArtifact
    readonly pointer?: FigureSourceCurrentPointer
    readonly figureNumbers: readonly number[]
  }): Promise<FigureCaseSnapshot> {
    const { caseId, caseDir, manifest, artifact, pointer } = input
    const { sources, checks } = await this.readSnapshotSources(caseDir, artifact, pointer)
    const panelSuffix = pointer?.panelSuffix ?? derivePanelSuffix(artifact.figureId, artifact.figureNumber)
    const issues = buildFigureIssues({
      caseId: caseId as CaseId,
      figureId: artifact.figureId,
      figureNumber: artifact.figureNumber,
      figureNumbers: input.figureNumbers,
      semantic: artifact.pdir,
      ...(sources.geometry === undefined ? {} : { geometry: sources.geometry }),
      checks: {
        renderCheck: checks.renderCheck,
        annotationCheck: checks.annotationCheck,
        analysisComparison: checks.analysisComparison,
        reproducibilityCheck: checks.reproducibilityCheck,
        evidenceCheck: checks.evidenceCheck,
      },
      ruleVersion: artifact.digests.ruleVersion,
      ...(sources.specification === undefined ? {} : { specificationText: sources.specification.text }),
    })
    return {
      version: WORKBENCH_DTO_V2,
      caseId: caseId as CaseId,
      figureId: artifact.figureId,
      figureNumber: artifact.figureNumber,
      ...(panelSuffix === undefined ? {} : { panelSuffix }),
      artifactRef: pointer?.artifactRef ?? artifactRef(artifact),
      artifactDigest: artifact.digests.artifactDigest,
      evidenceGrade: 'pdir',
      abstractFigure: manifest.abstractFigureNumber === artifact.figureNumber && panelSuffix === undefined,
      pdir: {
        semantic: artifact.pdir,
        ...(sources.geometry === undefined ? {} : { geometry: sources.geometry }),
        semanticDigest: artifact.digests.caseSemanticDigest,
        sourceDigest: artifact.digests.caseSourceDigest,
        figureSourceDigest: artifact.digests.figureSourceDigest,
      },
      svgSha256: artifact.chain.deliveredSvgSha256,
      checkedSvgSha256: artifact.chain.checkedSvgSha256,
      media: {
        kind: 'svg',
        mediaType: 'image/svg+xml',
        sha256: artifact.chain.deliveredSvgSha256,
        ...(sources.svgBytes === undefined ? {} : { bytes: sources.svgBytes }),
      },
      checks,
      issues,
      sourceDigests: sources.sourceDigests,
      capabilities: capabilitiesFor(this.restrictedEdit, this.capabilityOptions),
    }
  }

  /** Build one SVG media payload for an artifact. */
  private async mediaPayload(
    caseId: string,
    caseDir: string,
    artifact: DrawingArtifact,
    pointer?: FigureSourceCurrentPointer,
  ): Promise<WorkbenchFigureMediaPayload> {
    const svg = await this.readSvgText(caseDir, artifact, pointer)
    if (!svg.present) {
      throw new WorkbenchReadError('ARTIFACT_UNREADABLE', `图 ${artifact.figureId} 缺少可读的交付 SVG`)
    }
    if (sha256Hex(svg.text) !== artifact.chain.deliveredSvgSha256) {
      throw new WorkbenchReadError('SVG_HASH_MISMATCH', `图 ${artifact.figureId} 的 SVG 与交付链摘要不符`)
    }
    return {
      version: WORKBENCH_DTO_V2,
      caseId: caseId as CaseId,
      figureId: artifact.figureId,
      figureNumber: artifact.figureNumber,
      artifactRef: pointer?.artifactRef ?? artifactRef(artifact),
      artifactDigest: artifact.digests.artifactDigest,
      svgSha256: artifact.chain.deliveredSvgSha256,
      mediaType: 'image/svg+xml',
      svgText: svg.text,
      bytes: svg.bytes,
    }
  }
}

/** Pick one current version per thread from parent-revision links before falling back to timestamps. */
function selectLatestCadReviewThreads(
  loaded: readonly { readonly ref: string; readonly thread: CadReviewThread }[],
): readonly { readonly ref: string; readonly thread: CadReviewThread }[] {
  const byThread = new Map<string, {
    readonly ref: string
    readonly thread: CadReviewThread
    readonly digest: string
    readonly at: number
  }[]>()
  for (const entry of loaded) {
    const digest = cadReviewThreadDigest(entry.thread)
    const at = Math.max(...entry.thread.messages.map(message => Date.parse(message.at)))
    const group = byThread.get(entry.thread.threadId) ?? []
    group.push({ ref: entry.ref, thread: entry.thread, digest, at })
    byThread.set(entry.thread.threadId, group)
  }
  const selected: { readonly ref: string; readonly thread: CadReviewThread }[] = []
  for (const group of byThread.values()) {
    const referencedParents = new Set(group.flatMap(entry => entry.thread.parentRevisionSha256 === undefined
      ? []
      : [entry.thread.parentRevisionSha256]))
    const latest = group.filter(entry => !referencedParents.has(entry.digest)).reduce((left, right) => {
      if (right.at !== left.at) return right.at > left.at ? right : left
      return right.ref > left.ref ? right : left
    })
    selected.push({ ref: latest.ref, thread: latest.thread })
  }
  return selected
}

/** Derive a panel suffix from the stable figure id when no pointer is present. */
function derivePanelSuffix(figureId: FigureId, figureNumber: number): string | undefined {
  const prefix = `fig-${String(figureNumber)}`
  const raw = String(figureId)
  if (raw === prefix) return undefined
  if (!raw.startsWith(prefix)) return undefined
  const suffix = raw.slice(prefix.length)
  return /^[A-Za-z][A-Za-z0-9_-]*$/.test(suffix) ? suffix : undefined
}
