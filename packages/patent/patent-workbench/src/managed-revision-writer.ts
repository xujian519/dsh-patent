/** Managed-case revision staging, semantic approval, public commit, and materialization. */

import { brandString } from '@deepseek-ai/dsh-brand'
import { errorMessage } from '@deepseek-ai/dsh-value'
import {
  artifactRef,
  APPLICATION_CASE_CAPABILITIES,
  canonicalJson,
  parseDrawingArtifactJson,
  receiptRef,
  sha256Hex,
  signApprovalReceipt,
} from '@deepseek-ai/dsh-patent-core'
import type {
  AnnotationPatchRequest,
  AnnotationPatchResult,
  ApprovalReceipt,
  ApprovalReceiptVerifier,
  ApprovalVerificationRequest,
  ApprovalVerificationResult,
  CaseId,
  DrawingArtifact,
  FigureId,
} from '@deepseek-ai/dsh-patent-core'
import type { ProjectId } from '@deepseek-ai/dsh-patent-core/workbench-types'
import type PatentCase from '@deepseek-ai/dsh-patent-case'
import type {
  CaseHostWriter,
  Digest,
  MatterId,
  OperationContext,
  OperationId,
  OperationStartRequest,
  ResourceId,
  RevisionId,
} from '@deepseek-ai/dsh-patent-case'
import { createCaseHostWriter } from '@deepseek-ai/dsh-patent-case/host'
import {
  createCaseToolScope,
  type CaseToolProducer,
  type StoredArtifactBody,
} from '@deepseek-ai/dsh-patent-case-tools'
import {
  createScopedApprovalReceiptVerifier,
  putApprovalReceiptInStore,
} from '@deepseek-ai/dsh-patent-workflow/artifacts'
import {
  buildApprovedPatchedArtifact,
  caseSemanticDigest,
} from '@deepseek-ai/dsh-patent-tools/figure/engine'
import { WorkbenchReadError } from './errors.ts'
import { MANAGED_CASE_READ_OPTIONS } from './managed-case-options.ts'
import type { ManagedWorkbenchCaseReader, ManagedWorkbenchRevisionState } from './managed-case-source.ts'
import {
  aborted,
  enqueueRevision,
  isAbortFailure,
  isAborted,
  rejectedResult,
  validateApprovalRequest,
  validatePatchRequest,
} from './revision-writer.ts'
import { buildShadowFigureArtifact, planFigureAnnotationPatch } from './revision-plan.ts'
import type { RevisionApprovalRequest } from './types.ts'
import {
  appliedResult,
  assertRevisionCommitCurrent,
  awaitingResult,
  baseRevisionsOf,
  commitRequestDigest,
  derivedResourceId,
  derivedRevisionId,
  findCandidate,
  findCommit,
  findOperationArtifact,
  managedWorkbenchError,
  operationDigest,
  operationIdFor,
  requireCurrentBinding,
  revisionQueueKey,
  targetsRevision,
  updateProjection,
  writeManagedFigureResource,
  type ManagedFigureResourceWrite,
  type ManagedRevisionScope,
  type ExistingCommit,
  type OperationArtifact,
  type OperationCandidate,
  type PreparedCommit,
} from './managed-revision-support.ts'

const decoder = new TextDecoder()
const encoder = new TextEncoder()

/** Options for one managed revision writer bound to a configured workspace and signer. */
export interface ManagedWorkbenchRevisionWriterOptions {
  readonly patentCase: PatentCase
  readonly workspaceRoot: string
  readonly reader: ManagedWorkbenchCaseReader
  readonly producer: CaseToolProducer
  readonly restrictedEdit?: boolean
  readonly approvalIssuer?: string
  readonly approvalKey?: string
  readonly now?: () => Date
}

/**
 * Host-side revision adapter for managed cases. Professional planning is pure;
 * artifacts are staged through one CaseToolScope, and each accepted revision is
 * published as immutable resource revisions with new readable files.
 */
export class ManagedWorkbenchRevisionWriter {
  private readonly patentCase: PatentCase
  private readonly workspaceRoot: string
  private readonly reader: ManagedWorkbenchCaseReader
  private readonly projectId: ProjectId | undefined
  private readonly producer: CaseToolProducer
  private readonly restrictedEdit: boolean
  private readonly approvalIssuer: string
  private readonly approvalKey: string
  private readonly now: (() => Date) | undefined

  /** Create a writer for one host call; patentCase carries that call's invocation identity. */
  constructor(options: ManagedWorkbenchRevisionWriterOptions) {
    this.patentCase = options.patentCase
    this.workspaceRoot = options.workspaceRoot
    this.reader = options.reader
    this.projectId = options.reader.projectId
    this.producer = options.producer
    this.restrictedEdit = options.restrictedEdit === true
    this.approvalIssuer = options.approvalIssuer?.trim() ?? ''
    this.approvalKey = options.approvalKey ?? ''
    this.now = options.now
  }

  /**
   * Apply one annotation patch as a committed shadow revision awaiting semantic approval.
   * @param request - Patch bound to the current artifact and SVG.
   * @param signal - Cancellation checked before each durable write.
   * @returns awaiting-approval result with the committed shadow snapshot, or a typed rejection.
   */
  async applyAnnotationPatch(
    request: AnnotationPatchRequest,
    signal?: AbortSignal,
  ): Promise<AnnotationPatchResult> {
    try {
      if (!this.restrictedEdit) throw new WorkbenchReadError('OPERATION_NOT_ALLOWED', '受限标注编辑未启用')
      validatePatchRequest(request)
      if (isAborted(signal)) throw aborted()
      return await enqueueRevision(revisionQueueKey(request.caseId, request.figureId, this.projectId), () =>
        this.runApply(request, signal))
    } catch (error: unknown) {
      if (isAbortFailure(error) || isAborted(signal)) throw error
      return rejectedResult(request.requestId, managedWorkbenchError(error))
    }
  }

  /**
   * Sign semantic approval, publish the approved revision, and materialize new readable files.
   * @param request - Approval bound to the current shadow artifact and semantic digest.
   * @param signal - Cancellation checked before each durable write.
   * @returns applied result with the committed artifact and refreshed figure snapshot.
   */
  async approveRevision(
    request: RevisionApprovalRequest,
    signal?: AbortSignal,
  ): Promise<AnnotationPatchResult> {
    try {
      if (!this.restrictedEdit) throw new WorkbenchReadError('OPERATION_NOT_ALLOWED', '受限标注编辑未启用')
      validateApprovalRequest(request)
      if (isAborted(signal)) throw aborted()
      return await enqueueRevision(revisionQueueKey(request.caseId, request.figureId, this.projectId), () =>
        this.runApprove(request, signal))
    } catch (error: unknown) {
      if (isAbortFailure(error) || isAborted(signal)) throw error
      return rejectedResult(request.requestId, managedWorkbenchError(error))
    }
  }

  private async runApply(
    request: AnnotationPatchRequest,
    signal: AbortSignal | undefined,
  ): Promise<AnnotationPatchResult> {
    this.reader.invalidate()
    const matterId = this.matterIdOf(request.caseId)
    const scope = this.revisionScope(request.caseId)
    const operationId = operationIdFor('figure.patch', request.requestId, scope)
    const commitOperationId = operationIdFor('figure.patch.commit', request.requestId, scope)
    let projection = await this.projection(matterId)
    let candidate = findCandidate(projection, operationId)
    if (candidate !== undefined) {
      const requestDigest = operationDigest({
        kind: 'figure.patch',
        request,
        baseRevisions: baseRevisionsOf(candidate),
        ...this.scopeFields(request.caseId),
      })
      if (requestDigest !== candidate.requestDigest) {
        throw new WorkbenchReadError('CONFLICT', '同一 requestId 已用于不同修订请求')
      }
    }
    const existingCommit = findCommit(projection, commitOperationId)
    if (existingCommit !== undefined) {
      if (candidate === undefined) {
        throw new WorkbenchReadError('ARTIFACT_UNREADABLE', '已提交修订缺少对应候选记录')
      }
      const artifact = findOperationArtifact(projection, operationId, 'drawing_artifact')
      if (artifact === undefined) {
        throw new WorkbenchReadError('ARTIFACT_UNREADABLE', '已提交修订缺少图面制品记录')
      }
      const state = await this.reader.readManagedRevisionState(request.caseId, request.figureId, signal)
      const prepared = this.replayCommit(state, commitOperationId, existingCommit)
      const { snapshot, artifactDigest } = await this.finishPreparedRevision(
        prepared, request, artifact, matterId, signal, 'version',
      )
      return awaitingResult(request.requestId, artifact.body.ref, artifactDigest, snapshot)
    }

    const state = await this.reader.readManagedRevisionState(request.caseId, request.figureId, signal)
    requireCurrentBinding(state.current, request)
    if (state.current.svgSha256 !== request.svgSha256) {
      throw new WorkbenchReadError('STALE_VERSION', '请求绑定的 SVG 哈希与当前交付 SVG 不符')
    }
    let artifact = findOperationArtifact(projection, operationId, 'drawing_artifact')
    if (candidate === undefined) {
      const plan = planFigureAnnotationPatch(state.current, request)
      if (isAborted(signal)) throw aborted()
      const baseRevisions = [{ resourceId: state.projectionResourceId, revisionId: state.projectionRevisionId }]
      const requestDigest = operationDigest({ kind: 'figure.patch', request, baseRevisions, ...this.scopeFields(request.caseId) })
      const scope = await createCaseToolScope(this.patentCase, {
        operation: {
          operationId,
          requestDigest,
          matterId,
          projectId: this.projectId ?? null,
          baseRevisions,
          restrictionGeneration: state.restrictionGeneration,
          action: 'figure.patch',
        },
        workspaceRoot: this.workspaceRoot,
        producer: this.producer,
        capabilities: APPLICATION_CASE_CAPABILITIES,
      })
      const geometry = await scope.putObject(plan.geometryText)
      const svg = await scope.putObject(plan.svgText)
      /* v8 ignore next 3 -- digest hashes the exact bytes stored by putObject. */
      if (geometry.digest !== `sha256:${plan.geometrySha256}` || svg.digest !== `sha256:${plan.svgSha256}`) {
        throw new WorkbenchReadError('ARTIFACT_UNREADABLE', '修订来源对象摘要与渲染结果不一致')
      }
      const geometryRef = `figure-sources/${plan.geometrySha256}.geometry.json`
      const svgRef = `figure-sources/${plan.svgSha256}.svg`
      const shadow = buildShadowFigureArtifact(state.current.artifact, plan, { geometryRef, svgRef })
      const stored = await scope.putOperationEvidence('drawing_artifact', canonicalJson(shadow))
      /* v8 ignore next 3 -- the scoped store computes refs with the same artifactRef function. */
      if (stored.ref !== artifactRef(shadow)) {
        throw new WorkbenchReadError('ARTIFACT_UNREADABLE', '修订制品引用与内容摘要不一致')
      }
      await scope.registerCandidate({
        artifactDigests: [geometry.digest, svg.digest],
        inputRefs: [
          request.artifactRef,
          request.svgSha256,
          plan.deliveryEligible ? 'delivery-eligible' : 'delivery-blocked',
        ],
      })
      projection = await this.projection(matterId)
      candidate = findCandidate(projection, operationId)
      artifact = findOperationArtifact(projection, operationId, 'drawing_artifact')
      /* v8 ignore next 3 -- registerCandidate records both entries or throws before returning. */
      if (candidate === undefined || artifact === undefined) {
        throw new WorkbenchReadError('ARTIFACT_UNREADABLE', '修订候选或制品未登记')
      }
    }
    if (!targetsRevision(candidate, state.projectionResourceId, state.projectionRevisionId)) {
      throw new WorkbenchReadError('STALE_VERSION', '修订候选已落后于当前案件版本；请重新应用补丁')
    }
    if (artifact === undefined) {
      throw new WorkbenchReadError('ARTIFACT_UNREADABLE', '修订候选缺少图面制品记录')
    }
    const deliveryEligible = !candidate.inputRefs.includes('delivery-blocked')
    const prepared = await this.publishFigureRevision({
      request,
      state,
      candidate,
      artifact,
      deliveryEligible,
      commitOperationId,
      action: 'figure.patch.commit',
      signal,
    })
    const { snapshot, artifactDigest } = await this.finishPreparedRevision(
      prepared, request, artifact, matterId, signal, 'current',
    )
    return awaitingResult(request.requestId, artifact.body.ref, artifactDigest, snapshot)
  }

  private async runApprove(
    request: RevisionApprovalRequest,
    signal: AbortSignal | undefined,
  ): Promise<AnnotationPatchResult> {
    const issuer = this.approvalIssuer
    const key = this.approvalKey
    if (issuer === '' || key === '') {
      throw new WorkbenchReadError('APPROVAL_REQUIRED', '未配置审批签发方或签名密钥；无法重新审批修订版本')
    }
    this.reader.invalidate()
    const matterId = this.matterIdOf(request.caseId)
    const scope = this.revisionScope(request.caseId)
    const operationId = operationIdFor('figure.approve', request.requestId, scope)
    const commitOperationId = operationIdFor('figure.approve.commit', request.requestId, scope)
    const projection = await this.projection(matterId)
    let candidate = findCandidate(projection, operationId)
    let artifact = findOperationArtifact(projection, operationId, 'drawing_artifact')
    const existingCommit = findCommit(projection, commitOperationId)
    if (candidate !== undefined) {
      const requestDigest = operationDigest({
        kind: 'figure.approve',
        request,
        baseRevisions: baseRevisionsOf(candidate),
        ...this.scopeFields(request.caseId),
      })
      if (requestDigest !== candidate.requestDigest) {
        throw new WorkbenchReadError('CONFLICT', '同一 requestId 已用于不同审批请求')
      }
    }
    if (existingCommit !== undefined) {
      if (candidate === undefined || artifact === undefined) {
        throw new WorkbenchReadError('ARTIFACT_UNREADABLE', '已提交审批缺少对应候选或制品记录')
      }
      const state = await this.reader.readManagedRevisionState(request.caseId, request.figureId, signal)
      const prepared = this.replayCommit(state, commitOperationId, existingCommit)
      const { snapshot, artifactDigest } = await this.finishPreparedRevision(
        prepared, request, artifact, matterId, signal, 'current',
      )
      return appliedResult(request.requestId, artifact.body.ref, artifactDigest, snapshot)
    }

    const state = await this.reader.readManagedRevisionState(request.caseId, request.figureId, signal)
    requireCurrentBinding(state.current, request)
    const semanticDigest = caseSemanticDigest(state.current.artifact.pdir)
    if (request.semanticDigest !== semanticDigest
      || state.current.artifact.digests.caseSemanticDigest !== semanticDigest) {
      throw new WorkbenchReadError('STALE_VERSION', '请求绑定的语义摘要与当前制品不符；请刷新后重试')
    }
    if (state.current.pointer.deliveryEligible === false) {
      throw new WorkbenchReadError('OPERATION_NOT_ALLOWED', '窄模式修订不得取得交付资格；请改用完整模式重新提交')
    }
    const baseRevisions = [{ resourceId: state.projectionResourceId, revisionId: state.projectionRevisionId }]
    const requestDigest = operationDigest({ kind: 'figure.approve', request, baseRevisions, ...this.scopeFields(request.caseId) })
    if (candidate === undefined) {
      const staged = await this.stageApproval({
        request,
        state,
        matterId,
        operationId,
        baseRevisions,
        requestDigest,
        semanticDigest,
        issuer,
        key,
      })
      candidate = staged.candidate
      artifact = staged.artifact
    }
    if (artifact === undefined) {
      throw new WorkbenchReadError('ARTIFACT_UNREADABLE', '审批候选缺少已审批制品记录')
    }
    if (!targetsRevision(candidate, state.projectionResourceId, state.projectionRevisionId)) {
      throw new WorkbenchReadError('STALE_VERSION', '审批候选已落后于当前案件版本')
    }
    const prepared = await this.publishFigureRevision({
      request,
      state,
      candidate,
      artifact,
      deliveryEligible: state.current.pointer.deliveryEligible ?? true,
      commitOperationId,
      action: 'figure.approve.commit',
      signal,
    })
    const { snapshot, artifactDigest } = await this.finishPreparedRevision(
      prepared, request, artifact, matterId, signal, 'current',
    )
    return appliedResult(request.requestId, artifact.body.ref, artifactDigest, snapshot)
  }

  private async stageApproval(input: {
    readonly request: RevisionApprovalRequest
    readonly state: ManagedWorkbenchRevisionState
    readonly matterId: MatterId
    readonly operationId: OperationId
    readonly baseRevisions: readonly { readonly resourceId: ResourceId; readonly revisionId: RevisionId | null }[]
    readonly requestDigest: Digest
    readonly semanticDigest: string
    readonly issuer: string
    readonly key: string
  }): Promise<{ readonly candidate: OperationCandidate; readonly artifact: OperationArtifact }> {
    const { request, state, matterId, operationId, baseRevisions, requestDigest, semanticDigest, issuer, key } = input
    const shadow = state.current.artifact
    const geometryContent = shadow.geometryContent
    /* v8 ignore next 3 -- readCurrentRevisionContext rejects a current artifact without PDIR-G. */
    if (geometryContent === undefined) {
      throw new WorkbenchReadError('ARTIFACT_UNREADABLE', '待审批修订缺少 PDIR-G 来源')
    }
    const geometryDigest = brandString<Digest>(`sha256:${geometryContent.sha256}`)
    const svgDigest = brandString<Digest>(`sha256:${shadow.chain.deliveredSvgSha256}`)
    const scope = await createCaseToolScope(this.patentCase, {
      operation: {
        operationId,
        requestDigest,
        matterId,
        projectId: this.projectId ?? null,
        baseRevisions,
        restrictionGeneration: state.restrictionGeneration,
        action: 'figure.approve',
      },
      workspaceRoot: this.workspaceRoot,
      producer: this.producer,
      capabilities: APPLICATION_CASE_CAPABILITIES,
    })
    const geometryText = decoder.decode((await scope.readObject(geometryDigest)).bytes)
    /* v8 ignore next 3 -- readObject verifies the digest supplied by geometryContent. */
    if (sha256Hex(geometryText) !== geometryContent.sha256) {
      throw new WorkbenchReadError('ARTIFACT_UNREADABLE', '待审批修订的 PDIR-G 正文摘要不符')
    }
    const reviewer = request.reviewer === undefined ? 'workbench' : request.reviewer.trim()
    const receipt: ApprovalReceipt = {
      version: 1,
      caseId: shadow.caseId,
      scope: 'figure-semantic',
      decision: 'approved',
      reviewer,
      reviewedAt: (this.now?.() ?? new Date()).toISOString(),
      issuer,
      semanticDigest,
    }
    const signed = signApprovalReceipt(receipt, key)
    const newReceiptRef = receiptRef(signed)
    await putApprovalReceiptInStore(scope.artifacts, receipt, key)
    const verifier = createScopedApprovalReceiptVerifier(scope.artifacts, {
      trustedIssuers: [issuer],
      signatureKey: key,
    })
    const memoryVerifier: ApprovalReceiptVerifier = {
      verify: (verification: ApprovalVerificationRequest): Promise<ApprovalVerificationResult> =>
        verifier.verify(verification),
    }
    let approved: DrawingArtifact
    try {
      approved = await buildApprovedPatchedArtifact({
        source: shadow,
        pdir: shadow.pdir,
        geometryText,
        geometryContent,
        supportingEvidence: shadow.supportingEvidence,
        checkedSvgSha256: shadow.chain.checkedSvgSha256,
        deliveredSvgSha256: shadow.chain.deliveredSvgSha256,
      }, {
        caseDir: this.workspaceRoot,
        receiptRef: newReceiptRef,
        approvals: memoryVerifier,
      })
    } catch (error: unknown) {
      throw new WorkbenchReadError('APPROVAL_REQUIRED', `重新审批失败：${errorMessage(error)}`)
    }
    const stored = await scope.putOperationEvidence('drawing_artifact', canonicalJson(approved))
    /* v8 ignore next 3 -- the scoped store computes refs with the same artifactRef function. */
    if (stored.ref !== artifactRef(approved)) {
      throw new WorkbenchReadError('ARTIFACT_UNREADABLE', '已审批制品引用与内容摘要不一致')
    }
    await scope.registerCandidate({
      artifactDigests: [geometryDigest, svgDigest],
      inputRefs: [request.artifactRef, newReceiptRef, 'delivery-eligible'],
    })
    const projection = await this.projection(matterId)
    const candidate = findCandidate(projection, operationId)
    const artifact = findOperationArtifact(projection, operationId, 'drawing_artifact')
    /* v8 ignore next 3 -- registerCandidate records both entries or throws before returning. */
    if (candidate === undefined || artifact === undefined) {
      throw new WorkbenchReadError('ARTIFACT_UNREADABLE', '审批候选或已审批制品未登记')
    }
    return { candidate, artifact }
  }

  private async publishFigureRevision(input: {
    readonly request: AnnotationPatchRequest | RevisionApprovalRequest
    readonly state: ManagedWorkbenchRevisionState
    readonly candidate: OperationCandidate
    readonly artifact: OperationArtifact
    readonly deliveryEligible: boolean
    readonly commitOperationId: OperationId
    readonly action: string
    readonly signal: AbortSignal | undefined
  }): Promise<PreparedCommit> {
    const { request, state, candidate, artifact, commitOperationId } = input
    const baseRevisions = baseRevisionsOf(candidate)
    /* v8 ignore next 3 -- callers check the same candidate against this state immediately before publishing. */
    if (!targetsRevision(candidate, state.projectionResourceId, state.projectionRevisionId)) {
      throw new WorkbenchReadError('STALE_VERSION', '候选已落后于当前案件版本')
    }
    if (state.commitHeads.length !== 1 || state.commitHeads[0] === undefined) {
      throw new WorkbenchReadError('CONFLICT', '当前案件存在多个提交头部，需先解决分支后再提交')
    }
    const requestDigest = commitRequestDigest({
      candidate,
      baseRevisions,
      artifactRef: artifact.body.ref,
      deliveryEligible: input.deliveryEligible,
      ...this.scopeFields(request.caseId),
    })
    const start = await this.beginCommitOperation({
      operationId: commitOperationId,
      requestDigest,
      matterId: this.matterIdOf(request.caseId),
      projectId: this.projectId ?? null,
      baseRevisions,
      restrictionGeneration: state.restrictionGeneration,
      action: input.action,
    })
    if (isAborted(input.signal)) throw aborted()
    const host = createCaseHostWriter(this.patentCase)
    const createdAt = candidate.createdAt
    const { artifactBytes, artifactValue, geometryContent, svgEvidence, geometryBytes, svgBytes } =
      await this.readCommitPayload(request, artifact)
    const geometryResource = derivedResourceId(commitOperationId, 'geometry')
    const geometryRevision = derivedRevisionId(commitOperationId, 'geometry')
    const svgResource = derivedResourceId(commitOperationId, 'svg')
    const svgRevision = derivedRevisionId(commitOperationId, 'svg')
    const artifactResource = derivedResourceId(commitOperationId, 'artifact')
    const artifactRevision = derivedRevisionId(commitOperationId, 'artifact')
    const projectionRevision = derivedRevisionId(commitOperationId, 'projection')
    return host.withCaseWriteTransaction(start.context, this.workspaceRoot, async () => {
      this.reader.invalidate()
      const current = await this.reader.readManagedRevisionState(request.caseId, request.figureId, input.signal)
      assertRevisionCommitCurrent(candidate, current, state.restrictionGeneration)
      await this.writeResourceRevision(host, start.context, {
        createdAt,
        resourceId: geometryResource,
        revisionId: geometryRevision,
        domainType: 'patent.figure.geometry',
        mediaType: geometryContent.mediaType,
        bytes: geometryBytes,
        parentRevisionIds: [],
      })
      await this.writeResourceRevision(host, start.context, {
        createdAt,
        resourceId: svgResource,
        revisionId: svgRevision,
        domainType: 'patent.figure.svg',
        mediaType: 'image/svg+xml',
        bytes: svgBytes,
        parentRevisionIds: [],
      })
      await this.writeResourceRevision(host, start.context, {
        createdAt,
        resourceId: artifactResource,
        revisionId: artifactRevision,
        domainType: 'patent.figure.artifact',
        mediaType: 'application/json',
        bytes: artifactBytes,
        parentRevisionIds: [],
      })
      const updatedProjection = updateProjection(current.projection, {
        figureId: request.figureId,
        artifactRef: artifact.body.ref,
        artifactDigest: artifactValue.digests.artifactDigest,
        geometry: {
          ref: geometryContent.ref,
          sha256: geometryContent.sha256,
          resourceId: geometryResource,
          revisionId: geometryRevision,
        },
        svg: {
          ref: svgEvidence.ref,
          sha256: artifactValue.chain.deliveredSvgSha256,
          resourceId: svgResource,
          revisionId: svgRevision,
        },
        artifact: { ref: artifact.body.ref, resourceId: artifactResource, revisionId: artifactRevision },
        deliveryEligible: input.deliveryEligible,
      })
      await this.writeResourceRevision(host, start.context, {
        createdAt,
        resourceId: current.projectionResourceId,
        revisionId: projectionRevision,
        domainType: undefined,
        mediaType: 'application/json',
        bytes: encoder.encode(JSON.stringify(updatedProjection)),
        parentRevisionIds: [current.projectionRevisionId],
      })
      await host.publishCaseCommit(start.context, this.workspaceRoot, {
        schemaVersion: 1,
        kind: 'case.commit',
        createdAt,
        producer: this.producerRecord(start.context),
        body: {
          operationId: start.context.operationId,
          parentCommitIds: [...current.commitHeads],
          revisions: [
            { resourceId: geometryResource, revisionId: geometryRevision },
            { resourceId: svgResource, revisionId: svgRevision },
            { resourceId: artifactResource, revisionId: artifactRevision },
            { resourceId: current.projectionResourceId, revisionId: projectionRevision },
          ],
          recordRefs: [candidate.recordId],
          restrictionGeneration: current.restrictionGeneration,
        },
      }, MANAGED_CASE_READ_OPTIONS)
      return {
        geometry: { resourceId: geometryResource, revisionId: geometryRevision },
        svg: { resourceId: svgResource, revisionId: svgRevision },
        artifact: { resourceId: artifactResource, revisionId: artifactRevision },
        projection: { resourceId: current.projectionResourceId, revisionId: projectionRevision },
        restrictionGeneration: current.restrictionGeneration,
      }
    })
  }

  private async readCommitPayload(
    request: AnnotationPatchRequest | RevisionApprovalRequest,
    artifact: OperationArtifact,
  ): Promise<{
    readonly artifactBytes: Uint8Array
    readonly artifactValue: DrawingArtifact
    readonly geometryContent: NonNullable<DrawingArtifact['geometryContent']>
    readonly svgEvidence: { readonly ref: string }
    readonly geometryBytes: Uint8Array
    readonly svgBytes: Uint8Array
  }> {
    const matterId = this.matterIdOf(request.caseId)
    const artifactBytes = await this.objectBytes(matterId, artifact.body.contentDigest)
    const artifactValue = parseDrawingArtifactJson(decoder.decode(artifactBytes))
    const geometryContent = artifactValue.geometryContent
    /* v8 ignore next 3 -- every staged candidate was built with PDIR-G content. */
    if (geometryContent === undefined) {
      throw new WorkbenchReadError('ARTIFACT_UNREADABLE', '待提交图面制品缺少 PDIR-G')
    }
    const svgEvidence = artifactValue.supportingEvidence.find(source => source.mediaType === 'image/svg+xml')
    /* v8 ignore next 3 -- every staged candidate carries one delivered SVG source. */
    if (svgEvidence === undefined) {
      throw new WorkbenchReadError('ARTIFACT_UNREADABLE', '待提交图面制品缺少 SVG 来源')
    }
    const geometryBytes = await this.objectBytes(matterId, brandString<Digest>(`sha256:${geometryContent.sha256}`))
    const svgBytes = await this.objectBytes(
      matterId,
      brandString<Digest>(`sha256:${artifactValue.chain.deliveredSvgSha256}`),
    )
    return { artifactBytes, artifactValue, geometryContent, svgEvidence, geometryBytes, svgBytes }
  }

  private replayCommit(
    state: ManagedWorkbenchRevisionState,
    commitOperationId: OperationId,
    commit: ExistingCommit,
  ): PreparedCommit {
    return {
      geometry: {
        resourceId: derivedResourceId(commitOperationId, 'geometry'),
        revisionId: derivedRevisionId(commitOperationId, 'geometry'),
      },
      svg: {
        resourceId: derivedResourceId(commitOperationId, 'svg'),
        revisionId: derivedRevisionId(commitOperationId, 'svg'),
      },
      artifact: {
        resourceId: derivedResourceId(commitOperationId, 'artifact'),
        revisionId: derivedRevisionId(commitOperationId, 'artifact'),
      },
      projection: {
        resourceId: state.projectionResourceId,
        revisionId: derivedRevisionId(commitOperationId, 'projection'),
      },
      restrictionGeneration: commit.restrictionGeneration,
    }
  }

  private async finishPreparedRevision(
    prepared: PreparedCommit,
    request: { readonly caseId: CaseId; readonly figureId: FigureId },
    artifact: OperationArtifact,
    matterId: MatterId,
    signal: AbortSignal | undefined,
    snapshotKind: 'current' | 'version',
  ): Promise<{ readonly snapshot: AnnotationPatchResult['snapshot']; readonly artifactDigest: string }> {
    await this.materializePrepared(prepared, request.caseId, request.figureId, signal)
    this.reader.invalidate()
    let snapshot: AnnotationPatchResult['snapshot']
    if (snapshotKind === 'version') {
      snapshot = await this.reader.readFigureVersionSnapshot(request.caseId, request.figureId, artifact.body.ref)
    } else {
      snapshot = await this.reader.readFigureSnapshot(request.caseId, request.figureId)
    }
    const artifactDigest = await this.artifactDigestOf(matterId, artifact.body)
    return { snapshot, artifactDigest }
  }

  private async materializePrepared(
    prepared: PreparedCommit,
    caseId: CaseId,
    figureId: FigureId,
    signal: AbortSignal | undefined,
  ): Promise<void> {
    const matterId = this.matterIdOf(caseId)
    const operationId = operationIdFor(
      'figure.materialize',
      `${String(prepared.artifact.revisionId)}:${String(prepared.svg.revisionId)}`,
      this.revisionScope(caseId),
    )
    const requestDigest = operationDigest({
      kind: 'figure.materialize',
      artifact: prepared.artifact,
      svg: prepared.svg,
      ...this.scopeFields(caseId),
    })
    const started = await this.patentCase.beginOperation({
      operationId,
      requestDigest,
      matterId,
      projectId: this.projectId ?? null,
      baseRevisions: [],
      restrictionGeneration: prepared.restrictionGeneration,
      action: 'case.materialize',
    })
    const base = this.projectId === undefined
      ? `04-撰写/figure-sources/${String(figureId)}`
      : `04-撰写/projects/${String(matterId)}/${String(this.projectId)}/figure-sources/${String(figureId)}`
    await this.patentCase.materializeCaseRevision(started.context, this.workspaceRoot, {
      resourceId: prepared.artifact.resourceId,
      revisionId: prepared.artifact.revisionId,
      relativePath: `${base}/${String(prepared.artifact.revisionId)}.drawing-artifact.json`,
    }, MANAGED_CASE_READ_OPTIONS)
    if (signal?.aborted === true) throw aborted()
    await this.patentCase.materializeCaseRevision(started.context, this.workspaceRoot, {
      resourceId: prepared.svg.resourceId,
      revisionId: prepared.svg.revisionId,
      relativePath: `${base}/${String(prepared.svg.revisionId)}.svg`,
    }, MANAGED_CASE_READ_OPTIONS)
  }

  private async beginCommitOperation(request: OperationStartRequest): Promise<{ readonly context: OperationContext }> {
    const started = await this.patentCase.beginOperation(request)
    return { context: started.context }
  }

  private async writeResourceRevision(
    host: CaseHostWriter,
    context: OperationContext,
    write: ManagedFigureResourceWrite,
  ): Promise<void> {
    await writeManagedFigureResource({
      host,
      context,
      workspaceRoot: this.workspaceRoot,
      producer: this.producerRecord(context),
      projectId: this.projectId,
      write,
    })
  }

  private revisionScope(caseId: CaseId | string): ManagedRevisionScope | undefined {
    return this.projectId === undefined
      ? undefined
      : { matterId: this.matterIdOf(caseId), projectId: this.projectId }
  }

  private scopeFields(caseId: CaseId | string): { readonly scope?: ManagedRevisionScope } {
    const scope = this.revisionScope(caseId)
    return scope === undefined ? {} : { scope }
  }

  private matterIdOf(caseId: CaseId | string): MatterId {
    return brandString<MatterId>(String(caseId))
  }

  private projection(matterId: MatterId) {
    return this.patentCase.readCaseProjection(this.workspaceRoot, matterId, MANAGED_CASE_READ_OPTIONS)
  }

  private async objectBytes(matterId: MatterId, digest: Digest): Promise<Uint8Array> {
    return (await this.patentCase.readCaseObject(this.workspaceRoot, matterId, digest, MANAGED_CASE_READ_OPTIONS)).bytes
  }

  private async artifactDigestOf(matterId: MatterId, artifact: StoredArtifactBody): Promise<string> {
    const bytes = await this.objectBytes(matterId, artifact.contentDigest)
    return parseDrawingArtifactJson(decoder.decode(bytes)).digests.artifactDigest
  }

  private producerRecord(context: OperationContext) {
    return {
      kind: 'service' as const,
      id: this.producer.id,
      version: this.producer.version,
      actorName: this.producer.actorName,
      actorId: context.principal.actorId,
      deviceId: context.principal.deviceId,
    }
  }
}
