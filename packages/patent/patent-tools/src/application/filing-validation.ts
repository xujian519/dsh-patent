/**
 * Pure joint-validation inputs for managed patent filing.
 *
 * The managed filing adapter owns case reads, materialization, validation-record
 * commits, and final-output commits. The pure `patent-filing` engine receives
 * materialized inputs through {@link PatentFilingEnginePort} and does not depend
 * on the case store. Ordinary `case.commit` publishing never evaluates these
 * records; the adapter must call {@link assertFilingJointValidationCurrent}
 * before starting a managed build.
 * @module @deepseek-ai/dsh-patent-tools/application/filing-validation
 */

import type { BuildEngineOptions, BuildFilingInput, FilingBuildResult } from '@deepseek-ai/dsh-patent-filing'
import type {
  Digest,
  MatterId,
  ProjectId,
  ValidationBody,
} from '@deepseek-ai/dsh-patent-case/protocol'
import {
  PatentCaseProtocolError,
  canonicalDigest,
} from '@deepseek-ai/dsh-patent-case/protocol'
import {
  createJointValidationBody,
  jointValidationStaleReasons,
  type JointValidationBinding,
  type JointValidationStaleReason,
} from '@deepseek-ai/dsh-patent-case-tools'
import {
  FigureHandoffError,
  validateCaseResourceRevisionRef,
  validateFigureWorkbenchReturn,
  type CaseResourceRevisionRef,
  type FigureDraftSnapshot,
  type FigureHandoffArtifact,
  type FigureHandoffSources,
  type FigureId,
  type FigureWorkbenchReturn,
} from '@deepseek-ai/dsh-patent-core'
import { asRecordInvalidError } from './managed-records.ts'

/** Capability name recorded on managed filing joint-validation entries. */
export const FILING_JOINT_VALIDATION_CAPABILITY = 'patent.filing.joint' as const

/** Delivery profile whose receipt requirements are bound by the validation. */
export type FilingJointValidationProfile = 'review' | 'formal'

/** Required claims, specification, and abstract revisions for filing. */
export interface FilingJointValidationDrafts {
  readonly claimsDraft: CaseResourceRevisionRef
  readonly specificationDraft: CaseResourceRevisionRef
  readonly abstractDraft: CaseResourceRevisionRef
}

/** One deliverable figure with its exact artifact, sources, and formal receipts. */
export interface FilingJointValidationFigure {
  readonly figureId: FigureId
  readonly figureNumber: number
  readonly panelSuffix?: string
  readonly artifact: FigureHandoffArtifact
  readonly sources: FigureHandoffSources
  readonly acceptanceRef: string | null
  readonly deliveryReceiptRef: string | null
}

/** Exact latest workbench return record bound into the filing validation. */
export interface FilingJointValidationReturn {
  readonly recordId: Digest
  readonly returnRecord: FigureWorkbenchReturn
}

/** Complete immutable subject bound by one managed filing joint validation. */
export interface FilingJointValidationInput {
  readonly schemaVersion: 1
  readonly matterId: MatterId
  readonly projectId: ProjectId
  readonly deliveryProfile: FilingJointValidationProfile
  readonly drafts: FilingJointValidationDrafts
  readonly projection: CaseResourceRevisionRef | null
  readonly figures: readonly FilingJointValidationFigure[]
  readonly latestReturn: FilingJointValidationReturn | null
  readonly ruleVersion: string
  readonly implementationVersion: string
  readonly restrictionGeneration: number
  readonly outputDigests: readonly Digest[]
}

/** Result supplied by the filing engine before the adapter writes `case.validation`. */
export interface FilingJointValidationDecision {
  readonly outcome: ValidationBody['outcome']
  readonly conditions?: readonly string[]
}

/** Pure result that prevents writing a passed validation for an unmet gate. */
export interface FilingJointValidationBlocker {
  readonly code: FigureHandoffError['code']
  readonly reason: string
  readonly message: string
}

/**
 * Narrow port implemented by the pure `patent-filing` package.
 *
 * The managed adapter supplies already-authorized inputs and owns every case
 * read, validation record, candidate, commit, and materialized output.
 */
export interface PatentFilingEnginePort {
  build(
    input: BuildFilingInput,
    options: BuildEngineOptions,
    cwd: string,
    signal: AbortSignal,
  ): Promise<FilingBuildResult>
}

const DIGEST_PATTERN = /^sha256:[0-9a-f]{64}$/u
const ARTIFACT_REF_PATTERN = /^drawing_artifact@[0-9a-f]{64}$/u
const ACCEPTANCE_REF_PATTERN = /^figure_acceptance@[0-9a-f]{64}$/u
const RECEIPT_REF_PATTERN = /^figure_review@[0-9a-f]{64}$/u
const PANEL_SUFFIX_PATTERN = /^[A-Za-z][A-Za-z0-9_-]*$/u

interface NormalizedReturn {
  readonly recordId: Digest
  readonly returnRecord: FigureWorkbenchReturn
}

interface NormalizedFilingJointValidationInput extends Omit<FilingJointValidationInput, 'figures' | 'latestReturn' | 'outputDigests'> {
  readonly figures: readonly FilingJointValidationFigure[]
  readonly latestReturn: NormalizedReturn | null
  readonly outputDigests: readonly Digest[]
}

function invalid(message: string): never {
  throw new PatentCaseProtocolError('RECORD_INVALID', message)
}

function normalizeRef(value: unknown): CaseResourceRevisionRef {
  try {
    return validateCaseResourceRevisionRef(value)
  } catch (error: unknown) {
    return asRecordInvalidError(error)
  }
}

function assertText(value: string, label: string): string {
  if (value.trim().length === 0) invalid(`${label} 不能为空`)
  return value
}

function assertPattern(value: string, pattern: RegExp, label: string): string {
  if (!pattern.test(value)) invalid(`${label} 格式不合法`)
  return value
}

function normalizeSource(
  value: FigureHandoffSources['input'],
  label: string,
): FigureHandoffSources['input'] {
  assertText(value.ref, `${label}.ref`)
  if (!/^[0-9a-f]{64}$/u.test(value.sha256)) invalid(`${label}.sha256 必须为 64 位小写 SHA-256`)
  const resource = normalizeRef(value.resource)
  return { ...value, resource }
}

function normalizeFigure(figure: FilingJointValidationFigure): FilingJointValidationFigure {
  assertText(String(figure.figureId), 'figure.figureId')
  if (!Number.isInteger(figure.figureNumber) || figure.figureNumber <= 0) invalid('figure.figureNumber 必须为正整数')
  if (figure.panelSuffix !== undefined) assertPattern(figure.panelSuffix, PANEL_SUFFIX_PATTERN, 'figure.panelSuffix')
  assertPattern(figure.artifact.ref, ARTIFACT_REF_PATTERN, 'figure.artifact.ref')
  if (!/^[0-9a-f]{64}$/u.test(figure.artifact.artifactDigest)) {
    invalid('figure.artifact.artifactDigest 必须为 64 位小写 SHA-256')
  }
  const artifactResource = normalizeRef(figure.artifact.resource)
  const input = normalizeSource(figure.sources.input, 'figure.sources.input')
  const geometry = normalizeSource(figure.sources.geometry, 'figure.sources.geometry')
  const svg = normalizeSource(figure.sources.svg, 'figure.sources.svg')
  const specification = figure.sources.specification === undefined
    ? undefined
    : normalizeSource(figure.sources.specification, 'figure.sources.specification')
  if (figure.acceptanceRef !== null) assertPattern(figure.acceptanceRef, ACCEPTANCE_REF_PATTERN, 'figure.acceptanceRef')
  if (figure.deliveryReceiptRef !== null) {
    assertPattern(figure.deliveryReceiptRef, RECEIPT_REF_PATTERN, 'figure.deliveryReceiptRef')
  }
  return {
    figureId: figure.figureId,
    figureNumber: figure.figureNumber,
    ...(figure.panelSuffix === undefined ? {} : { panelSuffix: figure.panelSuffix }),
    artifact: { ...figure.artifact, resource: artifactResource },
    sources: {
      input,
      geometry,
      svg,
      ...(specification === undefined ? {} : { specification }),
    },
    acceptanceRef: figure.acceptanceRef,
    deliveryReceiptRef: figure.deliveryReceiptRef,
  }
}

function normalizeInput(input: FilingJointValidationInput): NormalizedFilingJointValidationInput {
  const claimsDraft = normalizeRef(input.drafts.claimsDraft)
  const specificationDraft = normalizeRef(input.drafts.specificationDraft)
  const abstractDraft = normalizeRef(input.drafts.abstractDraft)
  const projection = input.projection === null ? null : normalizeRef(input.projection)
  const figures = input.figures.map(normalizeFigure).sort((left, right) =>
    left.figureNumber - right.figureNumber
    || String(left.figureId).localeCompare(String(right.figureId))
    || (left.panelSuffix ?? '').localeCompare(right.panelSuffix ?? ''))
  const figureIds = new Set<string>()
  const figureNumbers = new Set<string>()
  for (const figure of figures) {
    const figureId = String(figure.figureId)
    if (figureIds.has(figureId)) invalid(`duplicate figureId ${figureId}`)
    figureIds.add(figureId)
    const numberKey = `${String(figure.figureNumber)}:${figure.panelSuffix ?? ''}`
    if (figureNumbers.has(numberKey)) invalid(`duplicate figure number ${numberKey}`)
    figureNumbers.add(numberKey)
  }
  if (figures.length > 0 && projection === null) invalid('交付图必须绑定当前项目投影')

  let latestReturn: NormalizedReturn | null = null
  if (input.latestReturn !== null) {
    assertPattern(String(input.latestReturn.recordId), DIGEST_PATTERN, 'latestReturn.recordId')
    let returnRecord: FigureWorkbenchReturn
    try {
      returnRecord = validateFigureWorkbenchReturn(input.latestReturn.returnRecord)
    } catch (error: unknown) {
      return asRecordInvalidError(error)
    }
    if (String(returnRecord.matterId) !== String(input.matterId)
      || String(returnRecord.projectId) !== String(input.projectId)) {
      invalid('最新返回记录必须属于当前案件和项目')
    }
    latestReturn = { recordId: input.latestReturn.recordId, returnRecord }
  }

  const resourceIds = new Set<string>()
  const claimResource = (ref: CaseResourceRevisionRef, label: string): void => {
    const id = String(ref.resourceId)
    if (resourceIds.has(id)) invalid(`${label} 与其他输入复用了资源 ${id}`)
    resourceIds.add(id)
  }
  claimResource(claimsDraft, 'drafts.claimsDraft')
  claimResource(specificationDraft, 'drafts.specificationDraft')
  claimResource(abstractDraft, 'drafts.abstractDraft')
  if (projection !== null) claimResource(projection, 'projection')
  for (const [index, figure] of figures.entries()) {
    const label = `figures[${String(index)}]`
    claimResource(figure.artifact.resource, `${label}.artifact.resource`)
    claimResource(figure.sources.input.resource, `${label}.sources.input.resource`)
    claimResource(figure.sources.geometry.resource, `${label}.sources.geometry.resource`)
    claimResource(figure.sources.svg.resource, `${label}.sources.svg.resource`)
    if (figure.sources.specification !== undefined) {
      claimResource(figure.sources.specification.resource, `${label}.sources.specification.resource`)
    }
  }

  const outputDigests = input.outputDigests.map((digest) => {
    const text = String(digest)
    if (!DIGEST_PATTERN.test(text)) invalid('outputDigests 包含非法摘要')
    return digest
  })
  if (new Set(outputDigests.map(String)).size !== outputDigests.length) invalid('outputDigests 不得重复')
  if (!Number.isInteger(input.restrictionGeneration) || input.restrictionGeneration < 0) {
    invalid('restrictionGeneration 必须是非负整数')
  }
  return {
    schemaVersion: 1,
    matterId: input.matterId,
    projectId: input.projectId,
    deliveryProfile: input.deliveryProfile,
    drafts: { claimsDraft, specificationDraft, abstractDraft },
    projection,
    figures,
    latestReturn,
    ruleVersion: assertText(input.ruleVersion, 'ruleVersion'),
    implementationVersion: assertText(input.implementationVersion, 'implementationVersion'),
    restrictionGeneration: input.restrictionGeneration,
    outputDigests: [...outputDigests].sort(),
  }
}

function sameRevision(left: CaseResourceRevisionRef | null, right: CaseResourceRevisionRef): boolean {
  return left !== null
    && String(left.resourceId) === String(right.resourceId)
    && String(left.revisionId) === String(right.revisionId)
    && String(left.snapshotDigest) === String(right.snapshotDigest)
}

type DraftRole = 'claims' | 'specification' | 'abstract'
const DRAFT_ROLES: readonly DraftRole[] = ['claims', 'specification', 'abstract']

function draftRefForRole(
  drafts: FilingJointValidationDrafts,
  role: DraftRole,
): CaseResourceRevisionRef {
  switch (role) {
    case 'claims': return drafts.claimsDraft
    case 'specification': return drafts.specificationDraft
    case 'abstract': return drafts.abstractDraft
  }
}

function snapshotRefForRole(
  snapshot: FigureDraftSnapshot,
  role: DraftRole,
): CaseResourceRevisionRef | undefined {
  switch (role) {
    case 'claims': return snapshot.claimsDraft
    case 'specification': return snapshot.specificationDraft
    case 'abstract': return snapshot.abstractDraft
  }
}

/**
 * Decide whether one draft role was explicitly revised after the returned version.
 * A new revision must stay on the same draft resource, change both revision and
 * snapshot digest, and must not revert to the handoff baseline revision.
 */
function draftRoleUpdated(
  input: NormalizedFilingJointValidationInput,
  record: FigureWorkbenchReturn,
  role: DraftRole,
): boolean {
  const current = draftRefForRole(input.drafts, role)
  const returned = snapshotRefForRole(record.returnedDrafts, role)
  const baseline = snapshotRefForRole(record.baseDrafts, role) ?? returned
  if (returned === undefined || baseline === undefined) return false
  if (String(current.resourceId) !== String(returned.resourceId)) return false
  if (String(current.revisionId) === String(returned.revisionId)) return false
  if (String(current.snapshotDigest) === String(returned.snapshotDigest)) return false
  if (String(current.revisionId) === String(baseline.revisionId)
    && String(current.snapshotDigest) === String(baseline.snapshotDigest)) return false
  return true
}

function draftReturnBlockers(
  input: NormalizedFilingJointValidationInput,
  record: FigureWorkbenchReturn,
): readonly FilingJointValidationBlocker[] {
  const blockers: FilingJointValidationBlocker[] = []
  if (record.draftStale) {
    const requiredRoles = DRAFT_ROLES.filter(role =>
      snapshotRefForRole(record.returnedDrafts, role) !== undefined
      || snapshotRefForRole(record.baseDrafts, role) !== undefined)
    const missing = requiredRoles.filter(role => !draftRoleUpdated(input, record, role))
    if (requiredRoles.length === 0 || missing.length > 0) {
      blockers.push({
        code: 'DRAFT_STALE',
        reason: 'draft-stale',
        message: missing.length === 0
          ? '返回记录基于旧申请稿但未列出可更新的申请稿角色，无法重新执行联合校验'
          : `返回记录基于旧申请稿，必须更新全部受影响申请稿（${missing.join('、')}）后重新执行联合校验`,
      })
    }
  }
  if (record.requiresDraftReview) {
    const requiredRoles = [...new Set(record.changes.flatMap(change => change.requiredDraftReviews))]
    if (requiredRoles.length === 0) {
      blockers.push({
        code: 'DRAFT_STALE',
        reason: 'draft-review-required',
        message: '返回记录要求复核申请稿但未指明需要复核的文稿角色，无法确认复核已完成',
      })
    } else {
      const missing = requiredRoles.filter(role => !draftRoleUpdated(input, record, role))
      if (missing.length > 0) {
        blockers.push({
          code: 'DRAFT_STALE',
          reason: 'draft-review-required',
          message: `图面语义变化要求先复核或修改申请稿（${missing.join('、')}），再重新执行联合校验`,
        })
      }
    }
  }
  return blockers
}

function blockersOf(input: NormalizedFilingJointValidationInput): readonly FilingJointValidationBlocker[] {
  const blockers: FilingJointValidationBlocker[] = []
  if (input.latestReturn !== null) {
    const record = input.latestReturn.returnRecord
    if (!sameRevision(input.projection, record.returnProjection)) {
      blockers.push({
        code: 'REVISION_STALE',
        reason: 'return-projection-mismatch',
        message: '当前图面投影已不再是该返回记录的版本，不能沿用旧成文校验',
      })
    }
    blockers.push(...draftReturnBlockers(input, record))
  }
  if (input.deliveryProfile === 'formal') {
    for (const figure of input.figures) {
      if (figure.acceptanceRef === null) {
        blockers.push({
          code: 'APPROVAL_REQUIRED',
          reason: `acceptance-missing:${String(figure.figureId)}`,
          message: `正式成文前必须验收当前附图 ${String(figure.figureId)}`,
        })
      }
      if (figure.deliveryReceiptRef === null) {
        blockers.push({
          code: 'APPROVAL_REQUIRED',
          reason: `delivery-receipt-missing:${String(figure.figureId)}`,
          message: `正式成文前必须为当前附图 ${String(figure.figureId)} 签发交付审批 receipt`,
        })
      }
    }
  }
  return blockers
}

function revisionRefsOf(input: NormalizedFilingJointValidationInput): readonly CaseResourceRevisionRef[] {
  const refs = new Map<string, CaseResourceRevisionRef>()
  const add = (ref: CaseResourceRevisionRef): void => {
    refs.set(`${String(ref.resourceId)}\u0000${String(ref.revisionId)}\u0000${String(ref.snapshotDigest)}`, ref)
  }
  add(input.drafts.claimsDraft)
  add(input.drafts.specificationDraft)
  add(input.drafts.abstractDraft)
  if (input.projection !== null) add(input.projection)
  if (input.latestReturn !== null) add(input.latestReturn.returnRecord.returnProjection)
  for (const figure of input.figures) {
    add(figure.artifact.resource)
    add(figure.sources.input.resource)
    add(figure.sources.geometry.resource)
    add(figure.sources.svg.resource)
    if (figure.sources.specification !== undefined) add(figure.sources.specification.resource)
  }
  return [...refs.values()].sort((left, right) => String(left.resourceId).localeCompare(String(right.resourceId)))
}

function subjectOf(input: NormalizedFilingJointValidationInput): object {
  return {
    schemaVersion: 1,
    matterId: input.matterId,
    projectId: input.projectId,
    deliveryProfile: input.deliveryProfile,
    drafts: input.drafts,
    projection: input.projection,
    figures: input.figures,
    latestReturn: input.latestReturn === null
      ? null
      : {
        recordId: input.latestReturn.recordId,
        returnId: input.latestReturn.returnRecord.returnId,
        contentDigest: canonicalDigest(input.latestReturn.returnRecord),
      },
  }
}

function inputRefsOf(input: NormalizedFilingJointValidationInput): readonly string[] {
  const refs = [
    `patent.application.project:${String(input.matterId)}:${String(input.projectId)}`,
    `patent.filing.profile:${input.deliveryProfile}`,
    `patent.filing.subject:${canonicalDigest(subjectOf(input))}`,
    ...(input.latestReturn === null
      ? []
      : [`patent.figure.return:${String(input.latestReturn.returnRecord.returnId)}:${String(input.latestReturn.recordId)}`]),
    ...input.figures.flatMap(figure => [
      ...(figure.acceptanceRef === null
        ? []
        : [`patent.figure.acceptance:${String(figure.figureId)}:${figure.acceptanceRef}`]),
      ...(figure.deliveryReceiptRef === null
        ? []
        : [`patent.figure.delivery-receipt:${String(figure.figureId)}:${figure.deliveryReceiptRef}`]),
    ]),
  ]
  return [...new Set(refs)].sort()
}

function bindingOf(input: NormalizedFilingJointValidationInput): JointValidationBinding {
  return {
    capability: FILING_JOINT_VALIDATION_CAPABILITY,
    implementationVersion: input.implementationVersion,
    ruleVersion: input.ruleVersion,
    inputRefs: inputRefsOf(input),
    revisionRefs: revisionRefsOf(input),
    restrictionGeneration: input.restrictionGeneration,
  }
}

function buildBodyFromNormalized(
  input: NormalizedFilingJointValidationInput,
  validationId: string,
  decision: FilingJointValidationDecision,
): ValidationBody {
  if (!/^validation_[0-9a-f]{32}$/u.test(validationId)) invalid('validationId 必须是 validation_<32 位小写十六进制>')
  const blockers = blockersOf(input)
  if (decision.outcome === 'passed' && blockers.length > 0) {
    const blocker = blockers[0] as FilingJointValidationBlocker
    throw new FigureHandoffError(blocker.code, blocker.message)
  }
  const conditions = [
    ...(decision.conditions ?? []),
    ...(decision.outcome === 'passed' ? [] : blockers.map(blocker => blocker.reason)),
  ]
  return createJointValidationBody(validationId, bindingOf(input), {
    outcome: decision.outcome,
    conditions,
    outputDigests: input.outputDigests,
  })
}

const STALE_REASON_LABELS: Readonly<Record<JointValidationStaleReason, string>> = {
  'capability': 'capability',
  'implementation-version': 'implementationVersion',
  'rule-version': 'ruleVersion',
  'input-refs': 'inputRefs',
  'revision-refs': 'integration',
  'integration-mode': 'integration',
  'restriction-generation': 'restrictionGeneration',
  'output-digests': 'outputDigests',
  'outcome': 'outcome',
  'conditions': 'conditions',
}

/**
 * List all reasons preventing a passed joint validation for the current inputs.
 * @param input - Exact current project, draft, figure, return, and rule inputs.
 * @returns Deterministic blockers; an empty list means all structural gates pass.
 */
export function filingJointValidationBlockers(
  input: FilingJointValidationInput,
): readonly FilingJointValidationBlocker[] {
  return blockersOf(normalizeInput(input))
}

/**
 * Build the canonical `case.validation` body for one exact filing input set.
 * @param input - Exact current project, draft, figure, return, and rule inputs.
 * @param validationId - Host-generated validation identity.
 * @param decision - Filing engine outcome and optional unmet conditions.
 * @returns A joint validation body accepted by the case-record schema.
 */
export function createFilingJointValidationBody(
  input: FilingJointValidationInput,
  validationId: string,
  decision: FilingJointValidationDecision,
): ValidationBody {
  return buildBodyFromNormalized(normalizeInput(input), validationId, decision)
}

/**
 * Require a stored joint validation to match the current project head and rules.
 * @param validation - Stored `case.validation` body.
 * @param current - Current exact project, draft, figure, return, and rule inputs.
 */
export function assertFilingJointValidationCurrent(
  validation: ValidationBody,
  current: FilingJointValidationInput,
): void {
  const normalized = normalizeInput(current)
  const blockers = blockersOf(normalized)
  if (blockers.length > 0) {
    const blocker = blockers[0] as FilingJointValidationBlocker
    throw new FigureHandoffError(blocker.code, blocker.message)
  }
  const reasons = jointValidationStaleReasons(validation, bindingOf(normalized), {
    outputDigests: normalized.outputDigests,
  })
  if (reasons.length === 0) return
  const changed = [...new Set(reasons.map(reason => STALE_REASON_LABELS[reason]))]
  throw new FigureHandoffError(
    'DEPENDENCY_STALE',
    `成文联合校验已过期：${changed.join('、')} 与当前项目不一致`,
  )
}
