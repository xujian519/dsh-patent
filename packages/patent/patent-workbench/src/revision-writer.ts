/**
 * Restricted annotation revision writer for one configured workbench case root.
 *
 * A patch is bound to the current immutable artifact digest and SVG hash. The
 * writer re-renders through the existing annotation bridge and Solver, writes new
 * immutable sources and a shadow artifact, and advances the current pointer only
 * after every validation succeeds. A later approval command signs a new
 * `figure-semantic` receipt and publishes an approved artifact; old approval
 * receipts stay bound to their old digests and cannot authorize the new version.
 * @module @deepseek-ai/dsh-patent-workbench/revision-writer
 */

import { resolve } from 'node:path'
import {
  artifactRef,
  canonicalJson,
  sha256Hex,
  signApprovalReceipt,
  receiptRef,
  WORKBENCH_DTO_V1,
} from '@deepseek-ai/dsh-patent-core'
import type {
  AnnotationPatchRequest,
  AnnotationPatchResult,
  ApprovalReceipt,
  ApprovalReceiptEnvelope,
  ApprovalReceiptVerifier,
  ApprovalVerificationRequest,
  ApprovalVerificationResult,
  DrawingArtifact,
  SourceContentRef,
  WorkbenchError,
  WorkbenchErrorCode,
} from '@deepseek-ai/dsh-patent-core'
import { checkFigureRendering } from '@deepseek-ai/dsh-patent-tools/figure/checks'
import {
  AnnotationBridgeError,
  AnnotationRenderError,
  AnnotationSolveError,
  buildApprovedPatchedArtifact,
  buildPatchedDrawingArtifact,
  caseSemanticDigest,
  currentPointerPath,
  publishCurrentPointer,
  renderAnnotatedFigure,
  resolveDrawingStyle,
  writeImmutableSource,
} from '@deepseek-ai/dsh-patent-tools/figure/engine'
import type { FigureSourceCurrentPointer } from '@deepseek-ai/dsh-patent-tools/figure/engine'
import {
  createArtifactStore,
  createApprovalReceiptVerifier,
  putApprovalReceipt,
  verifyApprovalReceipt,
  type ArtifactStore,
} from '@deepseek-ai/dsh-patent-workflow/artifacts'
import type { WorkbenchCaseReader } from './case-reader.ts'
import { WorkbenchReadError, workbenchErrorOf } from './errors.ts'
import type { RevisionApprovalRequest } from './types.ts'
import {
  assertArtifactRef,
  assertCaseId,
  assertFigureId,
  assertSha256,
  confinedPath,
  errorMessage,
} from './validation.ts'

/** Writer deployment options; defaults expose no write command. */
export type WorkbenchRevisionWriterOptions = {
  /** Whether restricted editing and revision approval are enabled. */
  readonly restrictedEdit?: boolean
  /** Deployment issuer recorded in signed semantic receipts. */
  readonly approvalIssuer?: string
  /** Deployment signing key; never sent to clients. */
  readonly approvalKey?: string
  /** Injectable clock for deterministic tests. */
  readonly now?: () => Date
}

const REQUEST_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/

const revisionChains = new Map<string, Promise<void>>()

/** Serialize write commands for one case figure within this Host process. */
function enqueueRevision<T>(key: string, run: () => Promise<T>): Promise<T> {
  const previous = revisionChains.get(key) ?? Promise.resolve()
  const current = previous.then(run, run)
  const settled = current.then(() => undefined, () => undefined)
  revisionChains.set(key, settled)
  void settled.then(() => {
    if (revisionChains.get(key) === settled) revisionChains.delete(key)
  })
  return current
}

/** Create an abort error that the Remote layer maps onto `gateway/cancelled`. */
function aborted(): Error {
  const error = /* plain-error: cancellation sentinel must mimic DOMException AbortError for the Remote layer */ new Error('工作台修订命令已取消')
  error.name = 'AbortError'
  return error
}

/** Read the abort flag through a helper so awaits do not freeze flow narrowing. */
function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true
}

/** Whether an error is the cancellation sentinel. */
function isAbortFailure(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError'
}

/** Whether a tool/storage error reports an immutable source conflict. */
function isFileConflict(error: unknown): boolean {
  return typeof error === 'object'
    && error !== null
    && (error as { code?: unknown }).code === 'file_conflict'
}

/** Map a workbench error code to the structured command result status. */
function statusForError(code: WorkbenchErrorCode): AnnotationPatchResult['status'] {
  if (code === 'STALE_VERSION') return 'stale'
  if (code === 'CONFLICT') return 'conflict'
  return 'rejected'
}

/** Map one patch/render failure onto a stable workbench error. */
function mapPatchError(error: unknown): WorkbenchReadError {
  if (error instanceof WorkbenchReadError) return error
  const message = errorMessage(error)
  if (error instanceof AnnotationBridgeError) {
    if (error.code === 'stale-artifact') return new WorkbenchReadError('STALE_VERSION', message)
    if (message.includes('不能为空')) return new WorkbenchReadError('EMPTY_NAME', message)
    if (message.includes('不可见')) return new WorkbenchReadError('ANCHOR_NOT_VISIBLE', message)
    if (message.includes('锚点')) return new WorkbenchReadError('INVALID_ANCHOR', message)
    if (error.code === 'invalid-patch') return new WorkbenchReadError('INVALID_INPUT', message)
    return new WorkbenchReadError('OPERATION_NOT_ALLOWED', message)
  }
  if (error instanceof AnnotationSolveError) {
    if (message.includes('不可见')) return new WorkbenchReadError('ANCHOR_NOT_VISIBLE', message)
    if (message.includes('锚点')) return new WorkbenchReadError('INVALID_ANCHOR', message)
    return new WorkbenchReadError('OPERATION_NOT_ALLOWED', message)
  }
  if (error instanceof AnnotationRenderError) {
    return new WorkbenchReadError(error.code === 'stale-style' ? 'STALE_VERSION' : 'INVALID_INPUT', message)
  }
  return new WorkbenchReadError('INVALID_INPUT', message)
}

/** Validate the request id syntax shared by patch and approval commands. */
function assertRequestId(requestId: string): void {
  if (typeof requestId !== 'string' || !REQUEST_ID_PATTERN.test(requestId)) {
    throw new WorkbenchReadError('INVALID_INPUT', 'requestId 不合法；只接受 1–200 位字母数字与 ._:-')
  }
}

/** Validate a patch request before reading any case file. */
function validatePatchRequest(request: AnnotationPatchRequest): void {
  assertRequestId(request.requestId)
  assertCaseId(request.caseId)
  assertFigureId(request.figureId)
  assertArtifactRef(request.artifactRef)
  assertSha256(request.artifactDigest, 'artifactDigest')
  assertSha256(request.svgSha256, 'svgSha256')
  const patch = request.patch
  if (patch.artifactRef !== request.artifactRef || patch.artifactDigest !== request.artifactDigest) {
    throw new WorkbenchReadError('STALE_VERSION', '补丁绑定的 artifactRef/artifactDigest 与请求不一致；请基于当前版本重新提交')
  }
  if (patch.ops.length === 0) {
    throw new WorkbenchReadError('INVALID_INPUT', '补丁没有操作')
  }
  for (const op of patch.ops) {
    if ((op.op === 'relabel' || op.op === 'set-view-name') && op.name.trim() === '') {
      throw new WorkbenchReadError('EMPTY_NAME', `${op.op}.name 不能为空`)
    }
  }
  if (patch.unresolved.length > 0) {
    throw new WorkbenchReadError('INVALID_INPUT', '补丁仍有未解析项；请先补齐目标')
  }
}

/** Validate an approval request before reading any case file. */
function validateApprovalRequest(request: RevisionApprovalRequest): void {
  assertRequestId(request.requestId)
  assertCaseId(request.caseId)
  assertFigureId(request.figureId)
  assertArtifactRef(request.artifactRef)
  assertSha256(request.artifactDigest, 'artifactDigest')
  assertSha256(request.semanticDigest, 'semanticDigest')
  if (request.reviewer !== undefined
    && (request.reviewer.trim() === '' || request.reviewer.trim().length > 200)) {
    throw new WorkbenchReadError('INVALID_INPUT', 'reviewer 必须是非空文本且不超过 200 字')
  }
}

/**
 * Restricted revision writer over one configured workbench case root.
 */
export class WorkbenchRevisionWriter {
  private readonly reader: WorkbenchCaseReader
  private readonly root: string | undefined
  private readonly restrictedEdit: boolean
  private readonly approvalIssuer: string
  private readonly approvalKey: string
  private readonly now: (() => Date) | undefined
  private readonly store: ArtifactStore | undefined
  private readonly commandResults = new Map<string, RevisionCommandReplayEntry>()

  /**
   * @param caseRoot - Configured case root directory; blank disables every command.
   * @param reader - Reader used for confined context and snapshot reuse.
   * @param options - Restricted-edit flag, approval issuer/key, and optional clock.
   */
  constructor(caseRoot: string | undefined, reader: WorkbenchCaseReader, options: WorkbenchRevisionWriterOptions = {}) {
    this.reader = reader
    const trimmed = caseRoot?.trim()
    this.root = trimmed === undefined || trimmed === '' ? undefined : resolve(trimmed)
    this.restrictedEdit = options.restrictedEdit === true
    this.approvalIssuer = options.approvalIssuer?.trim() ?? ''
    this.approvalKey = options.approvalKey ?? ''
    this.now = options.now
    this.store = this.root === undefined ? undefined : createArtifactStore(this.root)
  }

  /**
   * Apply one restricted annotation patch and publish a shadow revision awaiting approval.
   * @param request - Patch bound to the current artifact ref, digest, and SVG hash.
   * @param signal - Optional cancellation signal checked before any write.
   * @returns structured applied/awaiting/rejected/stale/conflict result.
   */
  async applyAnnotationPatch(
    request: AnnotationPatchRequest,
    signal?: AbortSignal,
  ): Promise<AnnotationPatchResult> {
    const requestId = request.requestId
    try {
      if (!this.restrictedEdit) {
        throw new WorkbenchReadError('OPERATION_NOT_ALLOWED', '受限标注编辑未启用')
      }
      validatePatchRequest(request)
      if (isAborted(signal)) throw aborted()
      const fingerprint = sha256Hex(canonicalJson(request))
      return await enqueueRevision(this.lockKey(request.caseId, request.figureId), () =>
        this.executeIdempotent(request, fingerprint, signal, () => this.runApply(request, signal)))
    } catch (error) {
      if (isAbortFailure(error) || isAborted(signal)) throw error
      const workbenchError = workbenchErrorOf(error)
      return rejectedResult(requestId, workbenchError)
    }
  }

  /**
   * Re-approve one current shadow revision with a newly signed `figure-semantic` receipt.
   * @param request - Approval request bound to the pending artifact and semantic digest.
   * @param signal - Optional cancellation signal checked before any write.
   * @returns structured applied/rejected/stale/conflict result.
   */
  async approveRevision(
    request: RevisionApprovalRequest,
    signal?: AbortSignal,
  ): Promise<AnnotationPatchResult> {
    const requestId = request.requestId
    try {
      if (!this.restrictedEdit) {
        throw new WorkbenchReadError('OPERATION_NOT_ALLOWED', '受限标注编辑未启用')
      }
      validateApprovalRequest(request)
      if (isAborted(signal)) throw aborted()
      const fingerprint = sha256Hex(canonicalJson(request))
      return await enqueueRevision(this.lockKey(request.caseId, request.figureId), () =>
        this.executeIdempotent(request, fingerprint, signal, () => this.runApprove(request, signal)))
    } catch (error) {
      if (isAbortFailure(error) || isAborted(signal)) throw error
      const workbenchError = workbenchErrorOf(error)
      return rejectedResult(requestId, workbenchError)
    }
  }

  /** Lock key scoped by case root and figure identity. */
  private lockKey(caseId: string, figureId: string): string {
    return `${this.root ?? ''}\u0000${caseId}\u0000${figureId}`
  }

  /** Execute a command once per requestId; identical retries return the first result. */
  private async executeIdempotent(
    request: { readonly caseId: string; readonly figureId: string; readonly requestId: string },
    fingerprint: string,
    signal: AbortSignal | undefined,
    run: () => Promise<AnnotationPatchResult>,
  ): Promise<AnnotationPatchResult> {
    const key = `${request.caseId}\u0000${request.figureId}\u0000${request.requestId}`
    const cached = this.commandResults.get(key)
    if (cached !== undefined) {
      if (cached.fingerprint !== fingerprint) {
        throw new WorkbenchReadError('CONFLICT', '同一 requestId 已用于不同请求；请使用新的 requestId')
      }
      return cached.result
    }
    try {
      if (isAborted(signal)) throw aborted()
      const result = await run()
      rememberRevisionCommandResult(this.commandResults, key, fingerprint, result)
      return result
    } catch (error) {
      if (isAbortFailure(error) || isAborted(signal)) throw error
      return rejectedResult(request.requestId, workbenchErrorOf(error))
    }
  }

  /** Read the snapshot after publication; a read failure must not report a committed write as rejected. */
  private async snapshotAfterPublish(
    caseId: string,
    figureId: string,
  ): Promise<AnnotationPatchResult['snapshot']> {
    try {
      return await this.reader.readFigureSnapshot(caseId, figureId)
    } catch {
      return undefined
    }
  }

  /** Read the current version and verify every request binding against it. */
  private async requireCurrentBinding(
    request: Pick<AnnotationPatchRequest, 'caseId' | 'figureId' | 'artifactRef' | 'artifactDigest'>,
    signal?: AbortSignal,
  ) {
    const current = await this.reader.readCurrentRevisionContext(request.caseId, request.figureId, signal)
    if (current.pointer.artifactRef !== request.artifactRef
      || current.pointer.artifactDigest !== request.artifactDigest
      || current.artifact.digests.artifactDigest !== request.artifactDigest) {
      throw new WorkbenchReadError('STALE_VERSION', '请求绑定的版本已过期；请刷新当前版本后重试')
    }
    return current
  }

  /** Apply a validated patch under the figure revision lock. */
  private async runApply(
    request: AnnotationPatchRequest,
    signal: AbortSignal | undefined,
  ): Promise<AnnotationPatchResult> {
    const current = await this.requireCurrentBinding(request, signal)
    const { artifact, pointer, caseDir } = current
    if (current.svgSha256 !== request.svgSha256) {
      throw new WorkbenchReadError('STALE_VERSION', '请求绑定的 SVG 哈希与当前交付 SVG 不符')
    }
    const figure = artifact.pdir.figures.find(candidate => candidate.id === artifact.figureId)
    if (figure === undefined) {
      throw new WorkbenchReadError('ARTIFACT_UNREADABLE', `PDIR 中没有图 ${artifact.figureId}`)
    }
    const style = resolveDrawingStyle({ office: officeForStyle(artifact.styleRef), typeId: figure.typeId })
    if (style.digest !== artifact.styleRef.digest) {
      throw new WorkbenchReadError('INVALID_INPUT', '体例摘要与制品不一致；无法按原体例重算')
    }
    let rendered: ReturnType<typeof renderAnnotatedFigure>
    try {
      rendered = renderAnnotatedFigure({
        artifact,
        base: current.geometry,
        patch: request.patch,
        style,
        ...(request.mode === undefined ? {} : { mode: request.mode }),
      })
      checkFigureRendering(rendered.svgText)
    } catch (error) {
      throw mapPatchError(error)
    }
    if (isAborted(signal)) throw aborted()
    const geometrySha = sha256Hex(rendered.geometryText)
    const geometryRef = `figure-sources/${geometrySha}.geometry.json`
    const svgRef = `figure-sources/${rendered.svgSha256}.svg`
    const supportingEvidence: SourceContentRef[] = [
      ...artifact.supportingEvidence.filter(source => source.mediaType !== 'image/svg+xml'),
      { ref: svgRef, sha256: rendered.svgSha256, mediaType: 'image/svg+xml' },
    ]
    let shadow: ReturnType<typeof buildPatchedDrawingArtifact>
    try {
      shadow = buildPatchedDrawingArtifact({
        source: artifact,
        pdir: rendered.pdir,
        geometryText: rendered.geometryText,
        geometryContent: { ref: geometryRef, sha256: geometrySha, mediaType: 'application/json' },
        supportingEvidence,
        checkedSvgSha256: rendered.svgSha256,
        deliveredSvgSha256: rendered.svgSha256,
      })
    } catch (error) {
      throw new WorkbenchReadError('INVALID_INPUT', `构造修订制品失败：${errorMessage(error)}`)
    }
    const store = this.requireStore()
    const geometryPath = confinedPath(geometryRef, caseDir, '几何来源')
    const svgPath = confinedPath(svgRef, caseDir, 'SVG 来源')
    try {
      await Promise.all([
        writeImmutableSource(geometryPath, rendered.geometryText, geometrySha, '几何来源'),
        writeImmutableSource(svgPath, rendered.svgText, rendered.svgSha256, 'SVG 来源'),
      ])
    } catch (error) {
      throw isFileConflict(error)
        ? new WorkbenchReadError('CONFLICT', '修订来源已存在不同内容')
        : new WorkbenchReadError('ARTIFACT_UNREADABLE', '写入修订来源失败')
    }
    const shadowRef = artifactRef(shadow)
    let storedShadow: { readonly ref: string }
    try {
      storedShadow = await store.putContentAddressed(caseDir, 'drawing_artifact', canonicalJson(shadow))
    } catch {
      throw new WorkbenchReadError('ARTIFACT_UNREADABLE', '写入修订制品失败')
    }
    if (storedShadow.ref !== shadowRef) {
      throw new WorkbenchReadError('ARTIFACT_UNREADABLE', `制品引用不一致：${shadowRef} / ${storedShadow.ref}`)
    }
    const nextPointer: FigureSourceCurrentPointer = {
      version: 1,
      caseId: artifact.caseId,
      figureId: artifact.figureId,
      figureNumber: artifact.figureNumber,
      ...(pointer.panelSuffix === undefined ? {} : { panelSuffix: pointer.panelSuffix }),
      artifactRef: shadowRef,
      artifactDigest: shadow.digests.artifactDigest,
      deliveryEligible: rendered.deliveryReceiptEligible,
      sources: {
        input: pointer.sources.input,
        geometry: { ref: geometryRef, sha256: geometrySha },
        svg: { ref: svgRef, sha256: rendered.svgSha256 },
        ...(pointer.sources.specification === undefined ? {} : { specification: pointer.sources.specification }),
      },
    }
    if (isAborted(signal)) throw aborted()
    const pointerPath = currentPointerPath(caseDir, pointer.figureNumber, pointer.panelSuffix)
    try {
      await publishCurrentPointer(pointerPath, nextPointer, pointer.artifactRef)
    } catch (error) {
      if (isFileConflict(error)) {
        throw new WorkbenchReadError('STALE_VERSION', '当前版本已被其他修订推进；请刷新后重试')
      }
      throw new WorkbenchReadError('ARTIFACT_UNREADABLE', '发布当前版本失败')
    }
    const snapshot = await this.snapshotAfterPublish(request.caseId, request.figureId)
    return {
      version: WORKBENCH_DTO_V1,
      requestId: request.requestId,
      status: 'awaiting-approval',
      artifactRef: shadowRef,
      artifactDigest: shadow.digests.artifactDigest,
      ...(snapshot === undefined ? {} : { snapshot }),
      approvalRequired: true,
      invalidatesApproval: true,
    }
  }

  /** Approve a validated current revision under the figure revision lock. */
  private async runApprove(
    request: RevisionApprovalRequest,
    signal: AbortSignal | undefined,
  ): Promise<AnnotationPatchResult> {
    const issuer = this.approvalIssuer
    const key = this.approvalKey
    if (issuer === '' || key === '') {
      throw new WorkbenchReadError('APPROVAL_REQUIRED', '未配置审批签发方或签名密钥；无法重新审批修订版本')
    }
    const current = await this.requireCurrentBinding(request, signal)
    const { artifact, pointer, caseDir } = current
    if (pointer.deliveryEligible === false) {
      throw new WorkbenchReadError('OPERATION_NOT_ALLOWED', '窄模式修订不得取得交付资格；请改用完整模式重新提交')
    }
    const semanticDigest = caseSemanticDigest(artifact.pdir)
    if (request.semanticDigest !== semanticDigest || artifact.digests.caseSemanticDigest !== semanticDigest) {
      throw new WorkbenchReadError('STALE_VERSION', '请求绑定的语义摘要与当前制品不符；请刷新后重试')
    }
    const verifier = createApprovalReceiptVerifier({ trustedIssuers: [issuer], signatureKey: key })
    const existing = artifact.pdir.document.semanticConfirmation
    if (existing !== undefined) {
      try {
        await verifier.verify({
          caseDir,
          receiptRef: existing.approvalReceiptRef,
          caseId: artifact.caseId,
          expected: { scope: 'figure-semantic', semanticDigest },
        })
      } catch (error) {
        throw new WorkbenchReadError('APPROVAL_REQUIRED', `当前语义审批不可用：${errorMessage(error)}`)
      }
      const snapshot = await this.snapshotAfterPublish(request.caseId, request.figureId)
      return {
        version: WORKBENCH_DTO_V1,
        requestId: request.requestId,
        status: 'applied',
        artifactRef: pointer.artifactRef,
        artifactDigest: artifact.digests.artifactDigest,
        ...(snapshot === undefined ? {} : { snapshot }),
        approvalRequired: false,
        invalidatesApproval: false,
      }
    }
    const reviewer = request.reviewer === undefined ? 'workbench' : request.reviewer.trim()
    const receipt: ApprovalReceipt = {
      version: 1,
      caseId: artifact.caseId,
      scope: 'figure-semantic',
      decision: 'approved',
      reviewer,
      reviewedAt: (this.now?.() ?? new Date()).toISOString(),
      issuer,
      semanticDigest,
    }
    const signed = signApprovalReceipt(receipt, key)
    const newReceiptRef = receiptRef(signed)
    const envelope: ApprovalReceiptEnvelope = { version: 1, receiptRef: newReceiptRef, receipt: signed }
    const memoryVerifier: ApprovalReceiptVerifier = {
      verify: (verification: ApprovalVerificationRequest): Promise<ApprovalVerificationResult> =>
        Promise.resolve(verifyApprovalReceipt(
          { trustedIssuers: [issuer], signatureKey: key },
          { caseId: verification.caseId, envelope, expected: verification.expected },
        )),
    }
    let approved: DrawingArtifact
    try {
      approved = await buildApprovedPatchedArtifact({
        source: artifact,
        pdir: artifact.pdir,
        geometryText: current.geometryText,
        geometryContent: {
          ref: pointer.sources.geometry.ref,
          sha256: pointer.sources.geometry.sha256,
          mediaType: 'application/json',
        },
        supportingEvidence: artifact.supportingEvidence,
        checkedSvgSha256: artifact.chain.checkedSvgSha256,
        deliveredSvgSha256: artifact.chain.deliveredSvgSha256,
      }, {
        caseDir,
        receiptRef: newReceiptRef,
        approvals: memoryVerifier,
      })
    } catch (error) {
      throw new WorkbenchReadError('APPROVAL_REQUIRED', `重新审批失败：${errorMessage(error)}`)
    }
    if (isAborted(signal)) throw aborted()
    const store = this.requireStore()
    let storedReceipt: { readonly receiptRef: string }
    try {
      storedReceipt = await putApprovalReceipt(caseDir, receipt, key, store)
    } catch {
      throw new WorkbenchReadError('APPROVAL_REQUIRED', '写入审批信封失败')
    }
    if (storedReceipt.receiptRef !== newReceiptRef) {
      throw new WorkbenchReadError('APPROVAL_REQUIRED', `审批引用不一致：${newReceiptRef} / ${storedReceipt.receiptRef}`)
    }
    const approvedRef = artifactRef(approved)
    let storedApproved: { readonly ref: string }
    try {
      storedApproved = await store.putContentAddressed(caseDir, 'drawing_artifact', canonicalJson(approved))
    } catch {
      throw new WorkbenchReadError('ARTIFACT_UNREADABLE', '写入已审批制品失败')
    }
    if (storedApproved.ref !== approvedRef) {
      throw new WorkbenchReadError('ARTIFACT_UNREADABLE', `制品引用不一致：${approvedRef} / ${storedApproved.ref}`)
    }
    const approvedPointer: FigureSourceCurrentPointer = {
      ...pointer,
      artifactRef: approvedRef,
      artifactDigest: approved.digests.artifactDigest,
      deliveryEligible: pointer.deliveryEligible ?? true,
    }
    const pointerPath = currentPointerPath(caseDir, pointer.figureNumber, pointer.panelSuffix)
    try {
      await publishCurrentPointer(pointerPath, approvedPointer, pointer.artifactRef)
    } catch (error) {
      if (isFileConflict(error)) {
        throw new WorkbenchReadError('STALE_VERSION', '当前版本已被其他修订推进；请刷新后重试')
      }
      throw new WorkbenchReadError('ARTIFACT_UNREADABLE', '发布已审批版本失败')
    }
    const snapshot = await this.snapshotAfterPublish(request.caseId, request.figureId)
    return {
      version: WORKBENCH_DTO_V1,
      requestId: request.requestId,
      status: 'applied',
      artifactRef: approvedRef,
      artifactDigest: approved.digests.artifactDigest,
      ...(snapshot === undefined ? {} : { snapshot }),
      approvalRequired: false,
      invalidatesApproval: false,
    }
  }

  /** Require the configured root-backed artifact store before any write. */
  private requireStore(): ArtifactStore {
    if (this.store === undefined) {
      throw new WorkbenchReadError('CASE_NOT_FOUND', '未配置案件根目录，无法写入修订')
    }
    return this.store
  }
}

/** One cached result of a completed revision command. */
export type RevisionCommandReplayEntry = {
  readonly fingerprint: string
  readonly result: AnnotationPatchResult
}

/** Replay-cache capacity per writer. */
const MAX_REVISION_REPLAY_ENTRIES = 200

/**
 * Store one completed command result, evicting the oldest entry at the cache bound.
 * @param cache - Per-writer replay cache.
 * @param key - Figure-scoped request key.
 * @param fingerprint - Full request fingerprint.
 * @param result - Successful command result.
 */
export function rememberRevisionCommandResult(
  cache: Map<string, RevisionCommandReplayEntry>,
  key: string,
  fingerprint: string,
  result: AnnotationPatchResult,
): void {
  if (cache.size >= MAX_REVISION_REPLAY_ENTRIES) {
    const oldest = cache.keys().next().value as string
    cache.delete(oldest)
  }
  cache.set(key, { fingerprint, result })
}

/**
 * Derive the target office from an artifact's style chain, keeping built-in baselines editable.
 * @param styleRef - Artifact style reference.
 * @returns Target office for style resolution.
 */
export function officeForStyle(styleRef: DrawingArtifact['styleRef']): 'cnipa' | 'pct' | 'uspto' {
  const baseId = styleRef.chain[0]?.id ?? styleRef.id
  if (baseId.startsWith('pct')) return 'pct'
  if (baseId.startsWith('uspto')) return 'uspto'
  return 'cnipa'
}

/** Build one structured rejected/stale/conflict result. */
function rejectedResult(requestId: string, error: WorkbenchError): AnnotationPatchResult {
  return {
    version: WORKBENCH_DTO_V1,
    requestId,
    status: statusForError(error.code),
    error,
  }
}
