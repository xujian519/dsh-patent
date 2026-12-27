/**
 * Managed review and formal filing composition over an operation-scoped patent case.
 * The draft is read from the exact base revision, figure sources come from
 * managed artifacts and case objects, and generated outputs are stored as
 * immutable objects before a validated candidate is registered. Formal calls
 * force strict evidence and preflight gates, verify filing-review and signing
 * receipts through scoped providers, record figure deliveries, and bind every
 * input, version, and restriction generation into a joint validation.
 * @module @deepseek-ai/dsh-patent-filing/filing/managed-review
 */

import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Branded } from '@deepseek-ai/dsh-brand'
import {
  FigureCapabilityError,
  isJsonRecord,
  parseDrawingArtifactJson,
  parseLegacyArtifactJson,
  readDrawingArtifactVersion,
} from '@deepseek-ai/dsh-patent-core'
import type {
  FilingReviewReport,
  FigureCapabilityProviders,
  SpecDraft,
  VersionedDrawingArtifact,
} from '@deepseek-ai/dsh-patent-core'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { errorMessage } from '@deepseek-ai/dsh-value'
import { PatentFilingError } from '../types.ts'
import type {
  DeliveryProfile,
  FilingBuildResult,
  FilingContent,
  FilingVerifyResult,
  FigureEvidenceGate,
  FilingPreflightGate,
} from '../types.ts'
import { resolveContentHygienePolicy } from './content-hygiene.ts'
import { composeFiling, filingOutputStem } from './engine.ts'
import {
  assertFormalFilingReview,
  filingDraftDigestForReview,
  filingPreflightEvidenceInput,
  pendingBibliographicFields,
  resolveFilingPreflightForDraft,
  verifyFilingReviewWithProvider,
  verifyFormalSigningReceiptWithProvider,
} from './engine-support.ts'
import type { FilingPreflightRunResult } from './engine-support.ts'
import type { ComposeFilingOptions, ComposedFiling } from './engine.ts'
import { resolveFigureEvidenceWithProviders } from './figure-evidence.ts'
import type { FigureEvidenceBinding, FigureEvidenceOutcome } from './figure-evidence.ts'
import {
  isManagedFilingFigureRef,
  parseManagedFilingDraft,
} from './managed-draft.ts'
import { contentFromDraft } from './fromDraft.ts'

export { MANAGED_FILING_DRAFT_DOMAIN_TYPE } from './managed-draft.ts'

type ManagedFilingDigest = Branded<'PatentCaseDigest'>
type ManagedFilingMatterId = Branded<'PatentCaseMatterId'>
type ManagedFilingResourceId = Branded<'PatentCaseResourceId'>
type ManagedFilingRevisionId = Branded<'PatentCaseRevisionId'>
type ManagedFilingCandidateId = Branded<'PatentCaseCandidateId'>

/** Structural validation requirement accepted by the managed filing scope port. */
export interface CandidateValidationRequirement {
  readonly capability: string
  readonly implementationVersion: string
  readonly ruleVersion: string
}

/** Immutable professional validation recorded through the managed filing scope port. */
export interface ManagedFilingValidationRecord {
  readonly recordId: ManagedFilingDigest
  readonly validationId: string
  readonly restrictionGeneration: number
}

/** Validation input written through the managed filing scope port. */
export interface ManagedFilingValidationWrite {
  readonly validationId?: string
  readonly capability: string
  readonly implementationVersion: string
  readonly ruleVersion: string
  readonly inputRefs: readonly string[]
  readonly outputDigests: readonly ManagedFilingDigest[]
  readonly outcome: 'passed' | 'failed' | 'not_assessed'
  readonly conditions: readonly string[]
  readonly integration?: {
    readonly mode: 'independent' | 'joint'
    readonly revisionRefs: readonly {
      readonly resourceId: ManagedFilingResourceId
      readonly revisionId: ManagedFilingRevisionId
      readonly snapshotDigest: ManagedFilingDigest
    }[]
  }
}

/** Immutable candidate returned by the managed filing scope port. */
export interface ManagedFilingCandidateRegistration {
  readonly status: 'recorded' | 'replayed'
  readonly candidateId: ManagedFilingCandidateId
  readonly candidateRecordId: ManagedFilingDigest
  readonly artifactRefs: readonly string[]
}

/** Managed scope port consumed by the pure filing package without importing the case store. */
export interface ManagedFilingScope {
  readonly matterId: ManagedFilingMatterId
  readonly action: string
  readonly baseRevisions: readonly {
    readonly resourceId: ManagedFilingResourceId
    readonly revisionId: ManagedFilingRevisionId | null
  }[]
  readonly artifacts: {
    getArtifact(ref: string): Promise<{ readonly text: string }>
  }
  readObject(digest: ManagedFilingDigest): Promise<{ readonly bytes: Uint8Array }>
  readRevision(
    resourceId: ManagedFilingResourceId,
    revisionId: ManagedFilingRevisionId,
  ): Promise<{ readonly bytes: Uint8Array; readonly snapshotDigest: ManagedFilingDigest }>
  putObject(content: string | Uint8Array): Promise<{
    readonly digest: ManagedFilingDigest
    readonly byteLength: number
  }>
  putValidation(write: ManagedFilingValidationWrite): Promise<ManagedFilingValidationRecord>
  registerCandidate(options?: {
    readonly artifactDigests?: readonly ManagedFilingDigest[]
    readonly inputRefs?: readonly string[]
    readonly requiredValidations?: readonly CandidateValidationRequirement[]
  }): Promise<ManagedFilingCandidateRegistration>
}

/** Professional validation requirement recorded by the managed review composer. */
export const MANAGED_FILING_REVIEW_VALIDATION_REQUIREMENT: CandidateValidationRequirement = Object.freeze({
  capability: 'patent.filing.review',
  implementationVersion: '1.0.0',
  ruleVersion: 'rules-1',
})

/** Professional joint-validation requirement recorded by the managed formal composer. */
export const MANAGED_FILING_FORMAL_VALIDATION_REQUIREMENT: CandidateValidationRequirement = Object.freeze({
  capability: 'patent.filing.formal.joint',
  implementationVersion: '1.0.0',
  ruleVersion: 'rules-1',
})

/** Request to compose one managed filing from the operation's exact draft revision. */
export interface ManagedFilingReviewRequest {
  /** Output filename stem without the delivery-profile marker. */
  readonly outputName: string
  /** Delivery profile; defaults to `review`. */
  readonly deliveryProfile?: DeliveryProfile
  /** Case-level acceptance reference used for figure evidence checks. */
  readonly acceptanceRef?: string
  /** Per-figure caption declarations aligned with draft figures. */
  readonly captionInImage?: readonly boolean[]
  /** Filing review receipt reference bound to the calculated draft digest. */
  readonly filingReviewRef?: string
  /** Formal signing receipt reference bound to the calculated draft digest. */
  readonly signingReceiptRef?: string
}

/** Host checks run before composing one managed filing draft. */
export interface ManagedFilingInputCheckResult {
  /** Non-blocking review warnings to carry on the composed result. */
  readonly warnings?: readonly string[]
  /** Extra input references bound into the written validation record. */
  readonly inputRefs?: readonly string[]
}

/** Engine options plus the scoped figure capabilities supplied by the host. */
export interface ManagedFilingReviewOptions extends ComposeFilingOptions {
  /** Figure capability providers bound to the same managed operation scope. */
  readonly figureCapabilities: FigureCapabilityProviders
  /** Check current input-bound professional validations before composing from the draft. */
  readonly inputChecks?: (input: {
    readonly draft: SpecDraft
    readonly profile: DeliveryProfile
  }) => Promise<ManagedFilingInputCheckResult | void>
  /** Figure evidence gate for review; formal always uses `error`. */
  readonly figureEvidenceGate?: FigureEvidenceGate
  /** Filing preflight gate for review; formal always uses `error`. */
  readonly filingPreflightGate?: FilingPreflightGate
}

/** Managed object identity produced by one managed composition. */
export interface ManagedFilingReviewObject {
  /** Content digest stored in the case object layer. */
  readonly digest: ManagedFilingDigest
  /** Exact stored byte length. */
  readonly byteLength: number
}

/** Output summary returned by {@link composeManagedFilingReview} for review or formal composition. */
export interface ManagedFilingReviewResult {
  /** Recorded or replayed immutable candidate identity. */
  readonly candidate: ManagedFilingCandidateRegistration
  /** Validation record bound to the exact draft revision and output digests. */
  readonly validation: ManagedFilingValidationRecord
  /** Stored DOCX object and its exact digest. */
  readonly docx: ManagedFilingReviewObject & { readonly sha256: string }
  /** Stored serialized delivery manifest object and its digest. */
  readonly manifest: ManagedFilingReviewObject & { readonly sha256: string }
  /** Build result fields with staged paths replaced by managed references. */
  readonly result: Omit<
    FilingBuildResult,
    'docxPath' | 'deliveryManifestPath' | 'figures' | 'verification'
  > & {
    readonly figures: readonly string[]
    readonly verification: Omit<FilingVerifyResult, 'docxPath'>
  }
}

const encoder = new TextEncoder()

async function readManagedFigureArtifact(
  scope: ManagedFilingScope,
  ref: string,
): Promise<VersionedDrawingArtifact> {
  let loaded
  try {
    loaded = await scope.artifacts.getArtifact(ref)
  } catch (error) {
    throw new PatentFilingError(
      `受管成文附图 ${ref} 无法从案件制品中读取：${errorMessage(error)}`,
      'filing_figure_binding_failed',
      { cause: error },
    )
  }
  try {
    const raw: unknown = JSON.parse(loaded.text)
    if (!isJsonRecord(raw)) {
      throw /* plain-error: 由本函数 catch 转为 PatentFilingError。 */ new Error('附图制品正文不是 JSON 对象')
    }
    return readDrawingArtifactVersion(raw) === 1
      ? parseLegacyArtifactJson(loaded.text)
      : parseDrawingArtifactJson(loaded.text)
  } catch (error) {
    throw new PatentFilingError(
      `受管成文附图 ${ref} 的制品内容无效：${errorMessage(error)}`,
      'filing_figure_binding_failed',
      { cause: error },
    )
  }
}

async function materializeManagedFigures(
  scope: ManagedFilingScope,
  draft: SpecDraft,
  figureDir: string,
  signal: AbortSignal,
): Promise<{ readonly paths: readonly string[]; readonly refs: readonly string[] }> {
  const paths: string[] = []
  const refs: string[] = []
  for (const [index, ref] of draft.figureFiles.entries()) {
    signal.throwIfAborted()
    if (!isManagedFilingFigureRef(ref)) {
      throw new PatentFilingError(
        `受管成文草案的 figureFiles[${String(index)}] 必须引用 drawing_artifact@<64 位摘要>，不能引用本地路径：${ref}`,
        'invalid_tool_input',
      )
    }
    const artifact = await readManagedFigureArtifact(scope, ref)
    if (artifact.figureNumber !== index + 1) {
      throw new PatentFilingError(
        `受管成文附图 ${ref} 的图号 ${String(artifact.figureNumber)} 与草案图序 ${String(index + 1)} 不一致`,
        'filing_figure_binding_failed',
      )
    }
    const svgSha256 = artifact.chain.deliveredSvgSha256
    let object
    try {
      object = await scope.readObject(`sha256:${svgSha256}` as ManagedFilingDigest)
    } catch (error) {
      throw new PatentFilingError(
        `受管成文附图 ${ref} 的交付 SVG 对象 sha256:${svgSha256} 无法读取：${errorMessage(error)}`,
        'filing_figure_binding_failed',
        { cause: error },
      )
    }
    const digest = createHash('sha256').update(object.bytes).digest('hex')
    if (digest !== svgSha256) {
      throw new PatentFilingError(
        `受管成文附图 ${ref} 的交付 SVG 摘要 ${digest} 与制品记录 ${svgSha256} 不一致`,
        'filing_figure_binding_failed',
      )
    }
    const path = join(figureDir, `figure-${String(index + 1)}.svg`)
    await writeFile(path, object.bytes)
    paths.push(path)
    refs.push(`figure-artifact:${ref}`)
  }
  return { paths, refs }
}

function missingAcceptanceMessage(): string {
  return '有附图时正式成文必须给出案件级 acceptance_ref：请先 verify_patent_figure 写验收、record_figure_review 签发审批，再成文'
}

interface ManagedRevisionBase {
  readonly resourceId: ManagedFilingResourceId
  readonly revisionId: ManagedFilingRevisionId
  readonly snapshotDigest: ManagedFilingDigest
}

interface ManagedValidationParts {
  readonly write: ManagedFilingValidationWrite
  readonly inputRefs: readonly string[]
  readonly requirement: CandidateValidationRequirement
}

function requireFormalRefs(request: ManagedFilingReviewRequest): {
  readonly filingReviewRef: string
  readonly signingReceiptRef: string
} {
  if (request.filingReviewRef === undefined) {
    throw new PatentFilingError(
      'formal 受管成文必须提供 filing_review_ref（patent_filing_review_v1 生成的审核 receipt）',
      'invalid_tool_input',
    )
  }
  if (request.signingReceiptRef === undefined) {
    throw new PatentFilingError(
      'formal 受管成文必须提供 signing_receipt_ref（record_figure_review scope=filing-formal 签发）',
      'invalid_tool_input',
    )
  }
  return {
    filingReviewRef: request.filingReviewRef,
    signingReceiptRef: request.signingReceiptRef,
  }
}

async function resolveManagedEvidence(
  content: FilingContent,
  request: ManagedFilingReviewRequest,
  profile: DeliveryProfile,
  options: ManagedFilingReviewOptions,
  signal: AbortSignal,
): Promise<FigureEvidenceOutcome> {
  const figureGate: FigureEvidenceGate = profile === 'formal' ? 'error' : options.figureEvidenceGate ?? 'error'
  if (figureGate === 'off' || content.figures.length === 0) return { warnings: [] }
  if (request.acceptanceRef === undefined) {
    if (figureGate === 'error') {
      throw new PatentFilingError(missingAcceptanceMessage(), 'figure_evidence_rejected')
    }
    return { warnings: [missingAcceptanceMessage()] }
  }
  return resolveFigureEvidenceWithProviders({
    figures: content.figures,
    acceptanceRef: request.acceptanceRef,
    gate: figureGate,
    caseDir: '',
    providers: options.figureCapabilities,
    signal,
  })
}

async function resolveManagedPreflight(
  draft: SpecDraft,
  content: FilingContent,
  evidence: FigureEvidenceOutcome,
  options: ManagedFilingReviewOptions,
  profile: DeliveryProfile,
): Promise<FilingPreflightRunResult> {
  const preflightGate: FilingPreflightGate = profile === 'formal' ? 'error' : options.filingPreflightGate ?? 'warning'
  return resolveFilingPreflightForDraft({
    draft,
    figureCount: content.figures.length,
    ...filingPreflightEvidenceInput(evidence),
    gate: preflightGate,
    provider: options.figureCapabilities.filingPreflight,
  })
}

async function verifyManagedReferences(input: {
  readonly scope: ManagedFilingScope
  readonly request: ManagedFilingReviewRequest
  readonly options: ManagedFilingReviewOptions
  readonly draftDigest: string
  readonly formalRefs: ReturnType<typeof requireFormalRefs> | undefined
}): Promise<{
  readonly filingReview?: FilingReviewReport
  readonly signingReceiptRef?: string
}> {
  const { scope, request, options, draftDigest, formalRefs } = input
  if (formalRefs !== undefined) {
    const filingReview = await verifyFilingReviewWithProvider({
      provider: options.figureCapabilities.filingReview,
      caseDir: '',
      caseId: String(scope.matterId),
      receiptRef: formalRefs.filingReviewRef,
      draftDigest,
    })
    assertFormalFilingReview(filingReview)
    const signingReceiptRef = await verifyFormalSigningReceiptWithProvider({
      provider: options.figureCapabilities.approvals,
      caseDir: '',
      caseId: String(scope.matterId),
      receiptRef: formalRefs.signingReceiptRef,
      draftDigest,
    })
    return { filingReview, signingReceiptRef }
  }
  if (request.filingReviewRef === undefined) return {}
  return {
    filingReview: await verifyFilingReviewWithProvider({
      provider: options.figureCapabilities.filingReview,
      caseDir: '',
      caseId: String(scope.matterId),
      receiptRef: request.filingReviewRef,
      draftDigest,
    }),
  }
}

async function recordManagedDeliveries(
  options: ManagedFilingReviewOptions,
  bindings: readonly FigureEvidenceBinding[],
  docxSha256: string,
  manifestText: string,
): Promise<readonly string[]> {
  if (bindings.length === 0) return []
  const deliveries = options.figureCapabilities.deliveries
  if (deliveries === undefined) {
    throw new PatentFilingError(
      'formal 受管成文需要交付记录器来输出内容寻址交付引用；部署未接线 patentFigureCapabilities.deliveries。',
      'setup_required',
    )
  }
  const refs: string[] = []
  try {
    for (const binding of bindings) {
      const recorded = await deliveries.record({
        caseDir: '',
        artifact: binding.artifact,
        docxSha256,
        manifestText,
      })
      refs.push(recorded.artifactRef)
    }
  } catch (error) {
    if (error instanceof HarnessError) throw error
    throw new PatentFilingError(
      `受管交付引用写入失败：${errorMessage(error)}`,
      error instanceof FigureCapabilityError ? error.code : 'filing_delivery_manifest_write_failed',
      { cause: error },
    )
  }
  return refs
}

function buildReviewValidation(input: {
  readonly baseRef: ManagedRevisionBase
  readonly stagedRefs: readonly string[]
  readonly request: ManagedFilingReviewRequest
  readonly acceptanceRef: string | undefined
  readonly outputDigests: readonly ManagedFilingDigest[]
  readonly extraInputRefs: readonly string[]
}): ManagedValidationParts {
  const { baseRef, stagedRefs, request, acceptanceRef, outputDigests, extraInputRefs } = input
  const inputRefs = [
    `filing-draft:${baseRef.resourceId}@${baseRef.revisionId}:${baseRef.snapshotDigest}`,
    ...stagedRefs,
    ...(acceptanceRef === undefined ? [] : [`figure-acceptance:${acceptanceRef}`]),
    ...(request.filingReviewRef === undefined ? [] : [`filing-review:${request.filingReviewRef}`]),
    ...extraInputRefs,
  ]
  return {
    inputRefs,
    requirement: MANAGED_FILING_REVIEW_VALIDATION_REQUIREMENT,
    write: {
      capability: MANAGED_FILING_REVIEW_VALIDATION_REQUIREMENT.capability,
      implementationVersion: MANAGED_FILING_REVIEW_VALIDATION_REQUIREMENT.implementationVersion,
      ruleVersion: MANAGED_FILING_REVIEW_VALIDATION_REQUIREMENT.ruleVersion,
      inputRefs,
      outputDigests,
      outcome: 'passed',
      conditions: [],
      integration: {
        mode: 'independent',
        revisionRefs: [{ ...baseRef }],
      },
    },
  }
}

function buildFormalValidation(input: {
  readonly baseRef: ManagedRevisionBase
  readonly draftDigest: string
  readonly stagedRefs: readonly string[]
  readonly request: ManagedFilingReviewRequest
  readonly acceptanceRef: string | undefined
  readonly formalRefs: NonNullable<ReturnType<typeof requireFormalRefs>>
  readonly deliveryRefs: readonly string[]
  readonly outputDigests: readonly ManagedFilingDigest[]
  readonly extraInputRefs: readonly string[]
}): ManagedValidationParts {
  const { baseRef, draftDigest, stagedRefs, acceptanceRef, formalRefs, deliveryRefs, outputDigests, extraInputRefs } = input
  const inputRefs = [
    'filing-profile:formal',
    `filing-draft:${baseRef.resourceId}@${baseRef.revisionId}:${baseRef.snapshotDigest}`,
    `filing-draft-projection:${draftDigest}`,
    `filing-preflight-inputs:${draftDigest}`,
    ...stagedRefs,
    ...(acceptanceRef === undefined ? [] : [`figure-acceptance:${acceptanceRef}`]),
    `filing-review:${formalRefs.filingReviewRef}`,
    `signing-receipt:${formalRefs.signingReceiptRef}`,
    ...deliveryRefs.map(ref => `figure-delivery:${ref}`),
    ...extraInputRefs,
  ]
  return {
    inputRefs,
    requirement: MANAGED_FILING_FORMAL_VALIDATION_REQUIREMENT,
    write: {
      capability: MANAGED_FILING_FORMAL_VALIDATION_REQUIREMENT.capability,
      implementationVersion: MANAGED_FILING_FORMAL_VALIDATION_REQUIREMENT.implementationVersion,
      ruleVersion: MANAGED_FILING_FORMAL_VALIDATION_REQUIREMENT.ruleVersion,
      inputRefs,
      outputDigests,
      outcome: 'passed',
      conditions: [],
      integration: {
        mode: 'joint',
        revisionRefs: [{ ...baseRef }],
      },
    },
  }
}

/**
 * Compose one managed review or formal filing candidate from an exact draft revision.
 * The draft bytes are read only through `scope.readRevision`; figure sources
 * are materialized from managed artifacts and case objects, and every output
 * object is stored before the candidate and its validation record are registered.
 * Formal composition requires review and signing receipt references, forces the
 * error evidence and preflight gates, records figure deliveries through the
 * scoped recorder, and writes joint validation evidence; any bound input, rule,
 * implementation, or restriction change makes that validation stale.
 * @param scope - Per-call managed case operation scope.
 * @param request - Output name, delivery profile, acceptance reference, captions, and receipt references.
 * @param options - Engine configuration and scoped figure capability providers.
 * @param cwd - Working directory for engine subprocesses.
 * @param signal - Caller cancellation checked before durable writes.
 * @returns Candidate identity, validation record, and managed output objects.
 */
export async function composeManagedFilingReview(
  scope: ManagedFilingScope,
  request: ManagedFilingReviewRequest,
  options: ManagedFilingReviewOptions,
  cwd: string,
  signal: AbortSignal,
): Promise<ManagedFilingReviewResult> {
  signal.throwIfAborted()
  const profile: DeliveryProfile = request.deliveryProfile ?? 'review'
  if (profile === 'review' && request.signingReceiptRef !== undefined) {
    throw new PatentFilingError('review 受管成文不接受 signing_receipt_ref；正式签认仅用于 formal', 'invalid_tool_input')
  }
  const formalRefs = profile === 'formal' ? requireFormalRefs(request) : undefined
  const [base] = scope.baseRevisions
  if (scope.baseRevisions.length !== 1 || base === undefined || base.revisionId === null) {
    throw new PatentFilingError(
      '受管成文操作必须声明唯一的草案资源已提交基准版本',
      'invalid_tool_input',
    )
  }
  const revision = await scope.readRevision(base.resourceId, base.revisionId)
  const baseRef: ManagedRevisionBase = {
    resourceId: base.resourceId,
    revisionId: base.revisionId,
    snapshotDigest: revision.snapshotDigest,
  }
  signal.throwIfAborted()
  const draft = parseManagedFilingDraft(revision.bytes)
  const inputCheck = await options.inputChecks?.({ draft, profile })
  const extraInputRefs = [...new Set(inputCheck?.inputRefs ?? [])]
  const jointWarnings = [...(inputCheck?.warnings ?? [])]
  const policy = options.contentHygienePolicy ?? resolveContentHygienePolicy()
  const work = await mkdtemp(join(tmpdir(), 'dsh-filing-managed-'))
  try {
    const figureDir = join(work, 'figures')
    await mkdir(figureDir, { recursive: true })
    const staged = await materializeManagedFigures(scope, draft, figureDir, signal)
    const stagedDraft: SpecDraft = { ...draft, figureFiles: [...staged.paths] }
    const content: FilingContent = contentFromDraft(stagedDraft)
    const evidence = await resolveManagedEvidence(content, request, profile, options, signal)
    const preflight = await resolveManagedPreflight(draft, content, evidence, options, profile)
    const acceptanceRef = content.figures.length > 0 ? request.acceptanceRef : undefined
    const draftDigest = filingDraftDigestForReview(draft, preflight.inputs, acceptanceRef)
    const references = await verifyManagedReferences({ scope, request, options, draftDigest, formalRefs })
    const pendingBibliographic = pendingBibliographicFields(draft, policy.policy)
    const outputStem = filingOutputStem(request.outputName, profile, draftDigest)
    const stageDir = join(work, 'stage')
    const composed: ComposedFiling = await composeFiling({
      content,
      deliveryProfile: profile,
      outputStem,
      stageDir,
      draft,
      ...(request.captionInImage === undefined ? {} : { captionInImage: request.captionInImage }),
      evidence,
      draftDigest,
      ...(references.filingReview === undefined ? {} : { filingReview: references.filingReview }),
      ...(request.filingReviewRef === undefined ? {} : { filingReviewRef: request.filingReviewRef }),
      ...(references.signingReceiptRef === undefined ? {} : { signingReceiptRef: references.signingReceiptRef }),
      pendingBibliographic,
      ...(preflight.summary === undefined ? {} : { preflight: preflight.summary }),
      preflightWarnings: preflight.warnings,
      manifestCaseId: String(scope.matterId),
    }, { ...options, figureRoots: [work] }, cwd, signal)
    const docxBytes = await readFile(composed.stagedDocxPath)
    const manifestBytes = encoder.encode(composed.manifestText)
    signal.throwIfAborted()
    const bindings = evidence.bindings ?? []
    const deliveryRefs = profile === 'formal'
      ? await recordManagedDeliveries(options, bindings, composed.stagedDelivery.docxSha256, composed.manifestText)
      : []
    const docxObject = await scope.putObject(docxBytes)
    const manifestObject = await scope.putObject(manifestBytes)
    const outputDigests: readonly ManagedFilingDigest[] = [docxObject.digest, manifestObject.digest]
    const validationParts = formalRefs === undefined
      ? buildReviewValidation({ baseRef, stagedRefs: staged.refs, request, acceptanceRef, outputDigests, extraInputRefs })
      : buildFormalValidation({
        baseRef,
        draftDigest,
        stagedRefs: staged.refs,
        request,
        acceptanceRef,
        formalRefs,
        deliveryRefs,
        outputDigests,
        extraInputRefs,
      })
    const validation = await scope.putValidation(validationParts.write)
    const candidate = await scope.registerCandidate({
      artifactDigests: outputDigests,
      inputRefs: validationParts.inputRefs,
      requiredValidations: [validationParts.requirement],
    })
    const { docxPath: _stagedDocxPath, ...verification } = composed.result.verification
    return {
      candidate,
      validation,
      docx: {
        digest: docxObject.digest,
        byteLength: docxObject.byteLength,
        sha256: composed.stagedDelivery.docxSha256,
      },
      manifest: {
        digest: manifestObject.digest,
        byteLength: manifestObject.byteLength,
        sha256: composed.manifestSha256,
      },
      result: {
        ...composed.result,
        figures: [...draft.figureFiles],
        warnings: [...composed.result.warnings, ...jointWarnings],
        verification,
        ...(deliveryRefs.length === 0
          ? {}
          : {
            figureDeliveryRef: deliveryRefs[0] as string,
            figureDeliveryRefs: [...deliveryRefs],
          }),
      },
    }
  } finally {
    await rm(work, { recursive: true, force: true })
  }
}
