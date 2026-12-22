/**
 * Pure application-project and figure-workbench handoff contracts.
 *
 * This module owns only immutable vocabulary and JSON-boundary validation. Case storage,
 * project services, workbench revisions, and filing adapters depend on these contracts;
 * the module itself performs no file-system, model, or session operations.
 * @module @deepseek-ai/dsh-patent-core/application/handoff
 */

import { brandString, type Branded } from '@deepseek-ai/dsh-brand'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { AnnotationGroupId, ApplicationType, ComponentId, FigureId, ViewId } from '../figure/pdir.ts'
import { isJsonRecord, isNonNegativeInteger } from '../llm-json.ts'

/** Branded matter identity matching `patent-case`'s public brand. */
export type MatterId = Branded<'PatentCaseMatterId'>
/** Branded project identity matching `patent-case`'s public brand. */
export type ProjectId = Branded<'PatentCaseProjectId'>
/** Explicit matter and project identity for project-scoped workbench operations. */
export interface ProjectRef {
  readonly matterId: MatterId
  readonly projectId: ProjectId
}
/** Branded resource identity matching `patent-case`'s public brand. */
export type ResourceId = Branded<'PatentCaseResourceId'>
/** Branded revision identity matching `patent-case`'s public brand. */
export type RevisionId = Branded<'PatentCaseRevisionId'>
/** Branded operation identity matching `patent-case`'s public brand. */
export type OperationId = Branded<'PatentCaseOperationId'>
/** Branded actor identity matching `patent-case`'s public brand. */
export type ActorId = Branded<'PatentCaseActorId'>
/** Branded SHA-256 digest matching `patent-case`'s public brand. */
export type CaseDigest = Branded<'PatentCaseDigest'>
/** Stable identity of one figure-workbench handoff. */
export type FigureHandoffId = Branded<'PatentFigureHandoffId'>
/** Stable identity of one figure-workbench return. */
export type FigureReturnId = Branded<'PatentFigureReturnId'>

/** Domain record type for one application project. */
export const APPLICATION_PROJECT_RECORD_TYPE = 'patent.application.project' as const
/** Capability required to read and write application-project records. */
export const APPLICATION_PROJECT_CAPABILITY = 'patent.application.project.v1' as const
/** Domain record type for a case's PDIR compatibility identity. */
export const FIGURE_COMPATIBILITY_RECORD_TYPE = 'patent.figure.compatibility' as const
/** Capability required to read and write compatibility records. */
export const FIGURE_COMPATIBILITY_CAPABILITY = 'patent.figure.compatibility.v1' as const
/** Domain type of the workbench compatibility projection resource. */
export const FIGURE_WORKBENCH_PROJECTION_DOMAIN_TYPE = 'patent.figure.workbench' as const
/** Domain record type for a figure-workbench handoff. */
export const FIGURE_HANDOFF_RECORD_TYPE = 'patent.figure.handoff' as const
/** Capability required to read and write handoff records. */
export const FIGURE_HANDOFF_CAPABILITY = 'patent.figure.handoff.v1' as const
/** Case-record capabilities understood together by managed application hosts. */
export const APPLICATION_CASE_CAPABILITIES = [
  APPLICATION_PROJECT_CAPABILITY,
  FIGURE_COMPATIBILITY_CAPABILITY,
  FIGURE_HANDOFF_CAPABILITY,
] as const
/** Domain record type for a figure-workbench return. */
export const FIGURE_RETURN_RECORD_TYPE = 'patent.figure.return' as const
/** Capability required to read and write return records. */
export const FIGURE_RETURN_CAPABILITY = 'patent.figure.return.v1' as const

/** Project-scoped draft resource domain types, keyed by application-draft role. */
export const APPLICATION_DRAFT_DOMAIN_TYPES = {
  claims: 'patent.application.claims',
  specification: 'patent.application.specification',
  abstract: 'patent.application.abstract',
} as const

/** One controlled application-draft role. */
export type ApplicationDraftRole = keyof typeof APPLICATION_DRAFT_DOMAIN_TYPES

/** Immutable application-project metadata stored in the case package. */
export interface ApplicationProject {
  readonly schemaVersion: 1
  readonly projectId: ProjectId
  readonly title: string
  readonly applicationType: ApplicationType
  readonly operationId: OperationId
  readonly requestDigest: CaseDigest
}

/** Matter-wide PDIR compatibility identity used to validate drawing artifacts. */
export interface FigureCaseCompatibility {
  readonly schemaVersion: 1
  readonly legacyCaseId: string
  readonly origin: 'matter-identity' | 'legacy-projection' | 'legacy-artifact'
}

/** Exact project-scoped resource revision and canonical content digest. */
export interface CaseResourceRevisionRef {
  readonly resourceId: ResourceId
  readonly revisionId: RevisionId
  readonly snapshotDigest: CaseDigest
}

/** Exact claims, specification, and optional abstract draft revisions. */
export interface FigureDraftSnapshot {
  readonly claimsDraft: CaseResourceRevisionRef
  readonly specificationDraft: CaseResourceRevisionRef
  readonly abstractDraft?: CaseResourceRevisionRef
}

/** Immutable reference to one PDIR drawing artifact and its managed revision. */
export interface FigureHandoffArtifact {
  readonly ref: string
  readonly artifactDigest: string
  readonly resource: CaseResourceRevisionRef
}

/** Immutable figure source pointer and its managed revision. */
export interface FigureHandoffSource {
  readonly ref: string
  readonly sha256: string
  readonly resource: CaseResourceRevisionRef
}

/** Managed sources belonging to one handoff figure. */
export interface FigureHandoffSources {
  readonly input: FigureHandoffSource
  readonly geometry: FigureHandoffSource
  readonly svg: FigureHandoffSource
  readonly specification?: FigureHandoffSource
}

/** One figure frozen into a handoff baseline. */
export interface FigureHandoffFigure {
  readonly figureId: FigureId
  readonly figureNumber: number
  readonly panelSuffix?: string
  readonly artifact: FigureHandoffArtifact
  readonly sources: FigureHandoffSources
}

/** One immutable handoff baseline for a project's drafts and figure projection. */
export interface FigureWorkbenchHandoff extends FigureDraftSnapshot {
  readonly schemaVersion: 1
  readonly handoffId: FigureHandoffId
  readonly matterId: MatterId
  readonly projectId: ProjectId
  readonly baseProjection: CaseResourceRevisionRef
  readonly figures: readonly FigureHandoffFigure[]
  readonly abstractFigureNumber?: number
  readonly supersedesHandoffId?: FigureHandoffId
  readonly operationId: OperationId
  readonly createdAt: string
  readonly createdBy: ActorId
  readonly requestDigest: CaseDigest
}

/** Classification of one visible change between handoff and return versions. */
export type FigureChangeKind = 'layout' | 'semantic'

/** Artifact and optional approval-receipt binding for one side of a change. */
export interface FigureArtifactVersionRef {
  readonly artifactRef: string
  readonly artifactDigest: string
  readonly receiptRef: string | null
}

/** Net difference for one figure between the handoff baseline and return version. */
export interface FigureWorkbenchChange {
  readonly figureId: FigureId
  readonly figureNumber: number
  readonly panelSuffix?: string
  readonly kinds: readonly FigureChangeKind[]
  readonly components?: readonly ComponentId[]
  readonly numerals?: readonly string[]
  readonly views?: readonly ViewId[]
  readonly anchors?: readonly string[]
  readonly numeralGroups?: readonly AnnotationGroupId[]
  readonly before: FigureArtifactVersionRef
  readonly after: FigureArtifactVersionRef
  readonly requiredDraftReviews: readonly ApplicationDraftRole[]
  readonly unclassifiedFields: readonly string[]
}

/** One immutable return record closing a project's handoff cycle. */
export interface FigureWorkbenchReturn {
  readonly schemaVersion: 1
  readonly returnId: FigureReturnId
  readonly handoffId: FigureHandoffId
  readonly matterId: MatterId
  readonly projectId: ProjectId
  readonly baseProjection: CaseResourceRevisionRef
  readonly returnProjection: CaseResourceRevisionRef
  readonly baseDrafts: FigureDraftSnapshot
  readonly returnedDrafts: FigureDraftSnapshot
  readonly changes: readonly FigureWorkbenchChange[]
  readonly requiresDraftReview: boolean
  readonly draftStale: boolean
  readonly operationId: OperationId
  readonly returnedAt: string
  readonly returnedBy: ActorId
  readonly requestDigest: CaseDigest
}

/** Main state derived from an immutable handoff and its current projection. */
export type FigureHandoffStatus = 'prepared' | 'awaitingApproval' | 'readyToReturn' | 'returned'

/** Independent condition reported alongside a handoff state. */
export type FigureHandoffBlocker =
  | 'draftStale'
  | 'deliveryNotEligible'
  | 'projectionBranch'
  | 'restrictionChanged'
  | 'contentUnavailable'
  | 'superseded'

/** Stable error categories used by project and handoff operations. */
export type FigureHandoffErrorCode =
  | 'PROJECT_REQUIRED'
  | 'PROJECT_AMBIGUOUS'
  | 'PROJECT_NOT_FOUND'
  | 'HANDOFF_NOT_FOUND'
  | 'HANDOFF_ACTIVE'
  | 'HANDOFF_SUPERSEDED'
  | 'DRAFT_STALE'
  | 'PROJECTION_BRANCH'
  | 'APPROVAL_REQUIRED'
  | 'DELIVERY_NOT_ELIGIBLE'
  | 'LEGACY_CASE_ID_CONFLICT'
  | 'FIGURE_CASE_ID_CONFLICT'
  | 'REVISION_STALE'
  | 'RESTRICTION_CHANGED'
  | 'DEPENDENCY_STALE'
  | 'OPERATION_ID_CONFLICT'

/** Error code raised when durable JSON fails the pure handoff contract. */
export type FigureHandoffContractErrorCode =
  | 'invalid-project'
  | 'invalid-compatibility'
  | 'invalid-reference'
  | 'invalid-handoff'
  | 'invalid-change'
  | 'invalid-return'

/** Structured business failure for application-project and handoff operations. */
export class FigureHandoffError extends HarnessError {
  declare readonly code: FigureHandoffErrorCode

  /**
   * @param code - Stable business failure category.
   * @param message - Actionable explanation of the rejected operation.
   * @param options - Optional chained cause.
   */
  constructor(code: FigureHandoffErrorCode, message: string, options?: ErrorOptions) {
    super(message, code, options)
    this.name = 'FigureHandoffError'
  }
}

/** Contract-validation error with the failing field path. */
export class FigureHandoffContractError extends HarnessError {
  declare readonly code: FigureHandoffContractErrorCode
  /** JSON path of the rejected field. */
  readonly path: string

  /**
   * @param code - Stable contract error category.
   * @param path - JSON path of the rejected field.
   * @param message - Actionable validation failure.
   */
  constructor(code: FigureHandoffContractErrorCode, path: string, message: string) {
    super(`${path}: ${message}`, code)
    this.name = 'FigureHandoffContractError'
    this.code = code
    this.path = path
  }
}

const MATTER_ID_PATTERN = /^matter_[0-9a-f]{32}$/u
const PROJECT_ID_PATTERN = /^project_[0-9a-f]{32}$/u
const RESOURCE_ID_PATTERN = /^resource_[0-9a-f]{32}$/u
const REVISION_ID_PATTERN = /^revision_[0-9a-f]{32}$/u
const OPERATION_ID_PATTERN = /^operation_[0-9a-f]{32}$/u
const ACTOR_ID_PATTERN = /^actor_[0-9a-f]{32}$/u
const HANDOFF_ID_PATTERN = /^handoff_[0-9a-f]{32}$/u
const RETURN_ID_PATTERN = /^return_[0-9a-f]{32}$/u
const DIGEST_PATTERN = /^sha256:[0-9a-f]{64}$/u
const SHA256_PATTERN = /^[0-9a-f]{64}$/u
const ARTIFACT_REF_PATTERN = /^drawing_artifact@[0-9a-f]{64}$/u
const RECEIPT_REF_PATTERN = /^figure_review@[0-9a-f]{64}$/u
const PANEL_SUFFIX_PATTERN = /^[A-Za-z][A-Za-z0-9_-]*$/u
const LEGACY_CASE_ID_PATTERN = /^[\p{L}\p{N}][\p{L}\p{N}._-]*$/u

const DRAFT_ROLES: readonly ApplicationDraftRole[] = ['claims', 'specification', 'abstract']
const CHANGE_KINDS: readonly FigureChangeKind[] = ['layout', 'semantic']
const COMPATIBILITY_ORIGINS: readonly FigureCaseCompatibility['origin'][] = [
  'matter-identity',
  'legacy-projection',
  'legacy-artifact',
]

type ContractCode = FigureHandoffContractErrorCode

function reject(code: ContractCode, path: string, message: string): never {
  throw new FigureHandoffContractError(code, path, message)
}

function expectRecord(value: unknown, path: string, code: ContractCode): Record<string, unknown> {
  if (!isJsonRecord(value)) reject(code, path, '必须是 JSON 对象')
  return value
}

function expectOnlyKeys(
  record: Record<string, unknown>,
  allowed: readonly string[],
  path: string,
  code: ContractCode,
): void {
  const accepted = new Set(allowed)
  for (const key of Object.keys(record)) {
    if (!accepted.has(key)) reject(code, path, `包含不支持的字段 ${key}`)
  }
}

function expectLiteral<T extends string | number>(
  value: unknown,
  expected: T,
  path: string,
  code: ContractCode,
): T {
  if (value !== expected) reject(code, path, `必须是 ${String(expected)}`)
  return expected
}

function expectPattern(
  value: unknown,
  pattern: RegExp,
  path: string,
  code: ContractCode,
  description: string,
): string {
  if (typeof value !== 'string' || !pattern.test(value)) reject(code, path, `必须是${description}`)
  return value
}

function expectText(value: unknown, path: string, code: ContractCode): string {
  if (typeof value !== 'string' || value.trim().length === 0) reject(code, path, '必须是非空字符串')
  return value
}

function expectBoolean(value: unknown, path: string, code: ContractCode): boolean {
  if (typeof value !== 'boolean') reject(code, path, '必须是布尔值')
  return value
}

function expectPositiveInteger(value: unknown, path: string, code: ContractCode): number {
  if (!isNonNegativeInteger(value) || value === 0) reject(code, path, '必须是正整数')
  return value
}

function expectArray(value: unknown, path: string, code: ContractCode): readonly unknown[] {
  if (!Array.isArray(value)) reject(code, path, '必须是数组')
  return value
}

function expectEnum<T extends string>(
  value: unknown,
  allowed: readonly T[],
  path: string,
  code: ContractCode,
): T {
  if (typeof value !== 'string') reject(code, path, `必须是 ${allowed.join('、')} 之一`)
  const match = allowed.find(entry => entry === value)
  if (match === undefined) reject(code, path, `必须是 ${allowed.join('、')} 之一`)
  return match
}

function expectTimestamp(value: unknown, path: string, code: ContractCode): string {
  const text = expectText(value, path, code)
  if (!Number.isFinite(Date.parse(text))) reject(code, path, '必须是可解析的时间戳')
  return text
}

function readOptional<T>(
  record: Record<string, unknown>,
  key: string,
  parse: (value: unknown, path: string) => T,
): T | undefined {
  const value = record[key]
  if (value === undefined) return undefined
  return parse(value, key)
}

function expectStringArray(
  value: unknown,
  path: string,
  code: ContractCode,
  unique: boolean,
): readonly string[] {
  const entries = expectArray(value, path, code).map((entry, index) => expectText(entry, `${path}[${String(index)}]`, code))
  if (unique && new Set(entries).size !== entries.length) reject(code, path, '不得包含重复值')
  return entries
}

function expectRoleArray(value: unknown, path: string, code: ContractCode): readonly ApplicationDraftRole[] {
  const roles = expectArray(value, path, code).map((entry, index) =>
    expectEnum(entry, DRAFT_ROLES, `${path}[${String(index)}]`, code))
  if (new Set(roles).size !== roles.length) reject(code, path, '不得包含重复角色')
  return roles
}

function assertDistinctResourceSlots(
  slots: readonly { readonly path: string; readonly ref: CaseResourceRevisionRef }[],
  code: ContractCode,
): void {
  const seen = new Set<string>()
  for (const slot of slots) {
    const resourceId = String(slot.ref.resourceId)
    if (seen.has(resourceId)) reject(code, slot.path, '不得与其他角色复用同一资源')
    seen.add(resourceId)
  }
}

function validateDraftSnapshot(
  value: unknown,
  path: string,
  code: ContractCode,
): FigureDraftSnapshot {
  const record = expectRecord(value, path, code)
  expectOnlyKeys(record, ['claimsDraft', 'specificationDraft', 'abstractDraft'], path, code)
  const claimsDraft = validateCaseResourceRevisionRef(record['claimsDraft'], `${path}.claimsDraft`)
  const specificationDraft = validateCaseResourceRevisionRef(record['specificationDraft'], `${path}.specificationDraft`)
  const abstractDraft = record['abstractDraft'] === undefined
    ? undefined
    : validateCaseResourceRevisionRef(record['abstractDraft'], `${path}.abstractDraft`)
  const snapshot: FigureDraftSnapshot = {
    claimsDraft,
    specificationDraft,
    ...(abstractDraft === undefined ? {} : { abstractDraft }),
  }
  assertDistinctResourceSlots([
    { path: `${path}.claimsDraft.resourceId`, ref: claimsDraft },
    { path: `${path}.specificationDraft.resourceId`, ref: specificationDraft },
    ...(abstractDraft === undefined ? [] : [{ path: `${path}.abstractDraft.resourceId`, ref: abstractDraft }]),
  ], code)
  return snapshot
}

function assertReturnResourceRoles(result: FigureWorkbenchReturn, code: ContractCode): void {
  const owners = new Map<string, string>()
  const claim = (role: string, resourceId: string, path: string): void => {
    const owner = owners.get(resourceId)
    if (owner !== undefined && owner !== role) reject(code, path, '不得与其他角色复用同一资源')
    owners.set(resourceId, role)
  }
  const baseProjection = String(result.baseProjection.resourceId)
  const returnProjection = String(result.returnProjection.resourceId)
  claim('projection', baseProjection, 'return.baseProjection.resourceId')
  claim('projection', returnProjection, 'return.returnProjection.resourceId')
  if (baseProjection !== returnProjection) {
    reject(code, 'return.returnProjection.resourceId', '必须与基准投影使用同一资源')
  }
  for (const [name, snapshot] of [['baseDrafts', result.baseDrafts], ['returnedDrafts', result.returnedDrafts]] as const) {
    claim('claims', String(snapshot.claimsDraft.resourceId), `return.${name}.claimsDraft.resourceId`)
    claim('specification', String(snapshot.specificationDraft.resourceId), `return.${name}.specificationDraft.resourceId`)
    if (snapshot.abstractDraft !== undefined) {
      claim('abstract', String(snapshot.abstractDraft.resourceId), `return.${name}.abstractDraft.resourceId`)
    }
  }
  for (const role of ['claimsDraft', 'specificationDraft', 'abstractDraft'] as const) {
    const base = result.baseDrafts[role]
    const returned = result.returnedDrafts[role]
    if (base !== undefined && returned !== undefined && String(base.resourceId) !== String(returned.resourceId)) {
      reject(code, `return.returnedDrafts.${role}.resourceId`, '必须与基准文稿使用同一资源')
    }
  }
}

function validateFigureArtifactVersionRef(
  value: unknown,
  path: string,
  code: ContractCode,
): FigureArtifactVersionRef {
  const record = expectRecord(value, path, code)
  expectOnlyKeys(record, ['artifactRef', 'artifactDigest', 'receiptRef'], path, code)
  const artifactRef = expectPattern(record['artifactRef'], ARTIFACT_REF_PATTERN, `${path}.artifactRef`, code, ' drawing_artifact@<64 位摘要>')
  const artifactDigest = expectPattern(record['artifactDigest'], SHA256_PATTERN, `${path}.artifactDigest`, code, ' 64 位小写 SHA-256')
  const receiptValue = record['receiptRef']
  let receiptRef: string | null
  if (receiptValue === null) receiptRef = null
  else receiptRef = expectPattern(receiptValue, RECEIPT_REF_PATTERN, `${path}.receiptRef`, code, ' null 或 figure_review@<64 位摘要>')
  return { artifactRef, artifactDigest, receiptRef }
}

function validateFigureHandoffArtifact(
  value: unknown,
  path: string,
  code: ContractCode,
): FigureHandoffArtifact {
  const record = expectRecord(value, path, code)
  expectOnlyKeys(record, ['ref', 'artifactDigest', 'resource'], path, code)
  return {
    ref: expectPattern(record['ref'], ARTIFACT_REF_PATTERN, `${path}.ref`, code, ' drawing_artifact@<64 位摘要>'),
    artifactDigest: expectPattern(record['artifactDigest'], SHA256_PATTERN, `${path}.artifactDigest`, code, ' 64 位小写 SHA-256'),
    resource: validateCaseResourceRevisionRef(record['resource'], `${path}.resource`),
  }
}

function validateFigureHandoffSource(
  value: unknown,
  path: string,
  code: ContractCode,
): FigureHandoffSource {
  const record = expectRecord(value, path, code)
  expectOnlyKeys(record, ['ref', 'sha256', 'resource'], path, code)
  return {
    ref: expectText(record['ref'], `${path}.ref`, code),
    sha256: expectPattern(record['sha256'], SHA256_PATTERN, `${path}.sha256`, code, ' 64 位小写 SHA-256'),
    resource: validateCaseResourceRevisionRef(record['resource'], `${path}.resource`),
  }
}

function validateFigureHandoffSources(
  value: unknown,
  path: string,
  code: ContractCode,
): FigureHandoffSources {
  const record = expectRecord(value, path, code)
  expectOnlyKeys(record, ['input', 'geometry', 'svg', 'specification'], path, code)
  const specification = record['specification'] === undefined
    ? undefined
    : validateFigureHandoffSource(record['specification'], `${path}.specification`, code)
  return {
    input: validateFigureHandoffSource(record['input'], `${path}.input`, code),
    geometry: validateFigureHandoffSource(record['geometry'], `${path}.geometry`, code),
    svg: validateFigureHandoffSource(record['svg'], `${path}.svg`, code),
    ...(specification === undefined ? {} : { specification }),
  }
}

function validateFigureHandoffFigure(
  value: unknown,
  path: string,
  code: ContractCode,
): FigureHandoffFigure {
  const record = expectRecord(value, path, code)
  expectOnlyKeys(record, ['figureId', 'figureNumber', 'panelSuffix', 'artifact', 'sources'], path, code)
  const panelSuffix = readOptional(record, 'panelSuffix', (entry, field) =>
    expectPattern(entry, PANEL_SUFFIX_PATTERN, `${path}.${field}`, code, '合法面板后缀'))
  return {
    figureId: brandString<FigureId>(expectText(record['figureId'], `${path}.figureId`, code)),
    figureNumber: expectPositiveInteger(record['figureNumber'], `${path}.figureNumber`, code),
    ...(panelSuffix === undefined ? {} : { panelSuffix }),
    artifact: validateFigureHandoffArtifact(record['artifact'], `${path}.artifact`, code),
    sources: validateFigureHandoffSources(record['sources'], `${path}.sources`, code),
  }
}

/**
 * Validate one exact project-scoped resource revision reference at a JSON boundary.
 * @param value - Parsed JSON value.
 * @param path - Path used in contract errors.
 * @returns The normalized immutable reference.
 */
export function validateCaseResourceRevisionRef(
  value: unknown,
  path = 'caseResourceRevision',
): CaseResourceRevisionRef {
  const code: ContractCode = 'invalid-reference'
  const record = expectRecord(value, path, code)
  expectOnlyKeys(record, ['resourceId', 'revisionId', 'snapshotDigest'], path, code)
  return {
    resourceId: brandString<ResourceId>(expectPattern(record['resourceId'], RESOURCE_ID_PATTERN, `${path}.resourceId`, code, ' resource_<32 位摘要>')),
    revisionId: brandString<RevisionId>(expectPattern(record['revisionId'], REVISION_ID_PATTERN, `${path}.revisionId`, code, ' revision_<32 位摘要>')),
    snapshotDigest: brandString<CaseDigest>(expectPattern(record['snapshotDigest'], DIGEST_PATTERN, `${path}.snapshotDigest`, code, ' sha256:<64 位摘要>')),
  }
}

/**
 * Validate one application-project domain record body.
 * @param value - Parsed JSON value.
 * @returns The normalized project metadata.
 */
export function validateApplicationProject(value: unknown): ApplicationProject {
  const code: ContractCode = 'invalid-project'
  const record = expectRecord(value, 'project', code)
  expectOnlyKeys(record, ['schemaVersion', 'projectId', 'title', 'applicationType', 'operationId', 'requestDigest'], 'project', code)
  expectLiteral(record['schemaVersion'], 1, 'project.schemaVersion', code)
  const applicationType = expectEnum(record['applicationType'], ['invention', 'utility_model'] as const, 'project.applicationType', code)
  return {
    schemaVersion: 1,
    projectId: brandString<ProjectId>(expectPattern(record['projectId'], PROJECT_ID_PATTERN, 'project.projectId', code, ' project_<32 位摘要>')),
    title: expectText(record['title'], 'project.title', code),
    applicationType,
    operationId: brandString<OperationId>(expectPattern(record['operationId'], OPERATION_ID_PATTERN, 'project.operationId', code, ' operation_<32 位摘要>')),
    requestDigest: brandString<CaseDigest>(expectPattern(record['requestDigest'], DIGEST_PATTERN, 'project.requestDigest', code, ' sha256:<64 位摘要>')),
  }
}

/**
 * Validate one matter-wide PDIR compatibility identity.
 * @param value - Parsed JSON value.
 * @returns The normalized compatibility identity.
 */
export function validateFigureCompatibility(value: unknown): FigureCaseCompatibility {
  const code: ContractCode = 'invalid-compatibility'
  const record = expectRecord(value, 'compatibility', code)
  expectOnlyKeys(record, ['schemaVersion', 'legacyCaseId', 'origin'], 'compatibility', code)
  expectLiteral(record['schemaVersion'], 1, 'compatibility.schemaVersion', code)
  const legacyCaseId = expectPattern(record['legacyCaseId'], LEGACY_CASE_ID_PATTERN, 'compatibility.legacyCaseId', code, '合法单段案卷标识')
  if (legacyCaseId.includes('..') || legacyCaseId.length > 200) {
    reject(code, 'compatibility.legacyCaseId', '必须是长度不超过 200 且不含 .. 的单段案卷标识')
  }
  return {
    schemaVersion: 1,
    legacyCaseId,
    origin: expectEnum(record['origin'], COMPATIBILITY_ORIGINS, 'compatibility.origin', code),
  }
}

/**
 * Validate one figure-workbench handoff record.
 * @param value - Parsed JSON value.
 * @returns The normalized immutable handoff contract.
 */
export function validateFigureWorkbenchHandoff(value: unknown): FigureWorkbenchHandoff {
  const code: ContractCode = 'invalid-handoff'
  const record = expectRecord(value, 'handoff', code)
  expectOnlyKeys(record, [
    'schemaVersion', 'handoffId', 'matterId', 'projectId', 'claimsDraft', 'specificationDraft',
    'abstractDraft', 'baseProjection', 'figures', 'abstractFigureNumber', 'supersedesHandoffId',
    'operationId', 'createdAt', 'createdBy', 'requestDigest',
  ], 'handoff', code)
  expectLiteral(record['schemaVersion'], 1, 'handoff.schemaVersion', code)
  const handoffId = brandString<FigureHandoffId>(expectPattern(record['handoffId'], HANDOFF_ID_PATTERN, 'handoff.handoffId', code, ' handoff_<32 位摘要>'))
  const matterId = brandString<MatterId>(expectPattern(record['matterId'], MATTER_ID_PATTERN, 'handoff.matterId', code, ' matter_<32 位摘要>'))
  const projectId = brandString<ProjectId>(expectPattern(record['projectId'], PROJECT_ID_PATTERN, 'handoff.projectId', code, ' project_<32 位摘要>'))
  const drafts = validateDraftSnapshot({
    claimsDraft: record['claimsDraft'],
    specificationDraft: record['specificationDraft'],
    ...(record['abstractDraft'] === undefined ? {} : { abstractDraft: record['abstractDraft'] }),
  }, 'handoff.drafts', code)
  const baseProjection = validateCaseResourceRevisionRef(record['baseProjection'], 'handoff.baseProjection')
  const figures = expectArray(record['figures'], 'handoff.figures', code)
    .map((entry, index) => validateFigureHandoffFigure(entry, `handoff.figures[${String(index)}]`, code))
  const figureIds = new Set<string>()
  const figureKeys = new Set<string>()
  for (const [index, figure] of figures.entries()) {
    if (figureIds.has(String(figure.figureId))) reject(code, `handoff.figures[${String(index)}].figureId`, '不得重复')
    figureIds.add(String(figure.figureId))
    const key = `${String(figure.figureNumber)}\u0000${figure.panelSuffix ?? ''}`
    if (figureKeys.has(key)) reject(code, `handoff.figures[${String(index)}]`, 'figureNumber 与 panelSuffix 不得重复')
    figureKeys.add(key)
  }
  assertDistinctResourceSlots([
    { path: 'handoff.drafts.claimsDraft.resourceId', ref: drafts.claimsDraft },
    { path: 'handoff.drafts.specificationDraft.resourceId', ref: drafts.specificationDraft },
    ...(drafts.abstractDraft === undefined
      ? []
      : [{ path: 'handoff.drafts.abstractDraft.resourceId', ref: drafts.abstractDraft }]),
    { path: 'handoff.baseProjection.resourceId', ref: baseProjection },
    ...figures.flatMap((figure, index) => [
      { path: `handoff.figures[${String(index)}].artifact.resource.resourceId`, ref: figure.artifact.resource },
      { path: `handoff.figures[${String(index)}].sources.input.resource.resourceId`, ref: figure.sources.input.resource },
      { path: `handoff.figures[${String(index)}].sources.geometry.resource.resourceId`, ref: figure.sources.geometry.resource },
      { path: `handoff.figures[${String(index)}].sources.svg.resource.resourceId`, ref: figure.sources.svg.resource },
      ...(figure.sources.specification === undefined
        ? []
        : [{
          path: `handoff.figures[${String(index)}].sources.specification.resource.resourceId`,
          ref: figure.sources.specification.resource,
        }]),
    ]),
  ], code)
  const abstractFigureNumber = record['abstractFigureNumber'] === undefined
    ? undefined
    : expectPositiveInteger(record['abstractFigureNumber'], 'handoff.abstractFigureNumber', code)
  if (abstractFigureNumber !== undefined && !figures.some(figure => figure.figureNumber === abstractFigureNumber)) {
    reject(code, 'handoff.abstractFigureNumber', '必须指向交接集合中的图号')
  }
  const supersedesHandoffId = record['supersedesHandoffId'] === undefined
    ? undefined
    : brandString<FigureHandoffId>(expectPattern(record['supersedesHandoffId'], HANDOFF_ID_PATTERN, 'handoff.supersedesHandoffId', code, ' handoff_<32 位摘要>'))
  if (supersedesHandoffId !== undefined && String(supersedesHandoffId) === String(handoffId)) {
    reject(code, 'handoff.supersedesHandoffId', '不能指向当前 handoff')
  }
  return {
    schemaVersion: 1,
    handoffId,
    matterId,
    projectId,
    ...drafts,
    baseProjection,
    figures,
    ...(abstractFigureNumber === undefined ? {} : { abstractFigureNumber }),
    ...(supersedesHandoffId === undefined ? {} : { supersedesHandoffId }),
    operationId: brandString<OperationId>(expectPattern(record['operationId'], OPERATION_ID_PATTERN, 'handoff.operationId', code, ' operation_<32 位摘要>')),
    createdAt: expectTimestamp(record['createdAt'], 'handoff.createdAt', code),
    createdBy: brandString<ActorId>(expectPattern(record['createdBy'], ACTOR_ID_PATTERN, 'handoff.createdBy', code, ' actor_<32 位摘要>')),
    requestDigest: brandString<CaseDigest>(expectPattern(record['requestDigest'], DIGEST_PATTERN, 'handoff.requestDigest', code, ' sha256:<64 位摘要>')),
  }
}

/**
 * Validate one net-difference record between two figure versions.
 * @param value - Parsed JSON value.
 * @returns The normalized immutable change.
 */
export function validateFigureWorkbenchChange(value: unknown): FigureWorkbenchChange {
  const code: ContractCode = 'invalid-change'
  const record = expectRecord(value, 'change', code)
  expectOnlyKeys(record, [
    'figureId', 'figureNumber', 'panelSuffix', 'kinds', 'components', 'numerals', 'views', 'anchors',
    'numeralGroups', 'before', 'after', 'requiredDraftReviews', 'unclassifiedFields',
  ], 'change', code)
  const figureId = brandString<FigureId>(expectText(record['figureId'], 'change.figureId', code))
  const figureNumber = expectPositiveInteger(record['figureNumber'], 'change.figureNumber', code)
  const panelSuffix = readOptional(record, 'panelSuffix', (entry, field) =>
    expectPattern(entry, PANEL_SUFFIX_PATTERN, `change.${field}`, code, '合法面板后缀'))
  const kinds = expectArray(record['kinds'], 'change.kinds', code).map((entry, index) =>
    expectEnum(entry, CHANGE_KINDS, `change.kinds[${String(index)}]`, code))
  if (kinds.length === 0) reject(code, 'change.kinds', '不得为空')
  if (new Set(kinds).size !== kinds.length) reject(code, 'change.kinds', '不得包含重复值')
  const components = record['components'] === undefined
    ? undefined
    : expectStringArray(record['components'], 'change.components', code, true).map(entry => brandString<ComponentId>(entry))
  const numerals = record['numerals'] === undefined
    ? undefined
    : expectStringArray(record['numerals'], 'change.numerals', code, true)
  const views = record['views'] === undefined
    ? undefined
    : expectStringArray(record['views'], 'change.views', code, true).map(entry => brandString<ViewId>(entry))
  const anchors = record['anchors'] === undefined
    ? undefined
    : expectStringArray(record['anchors'], 'change.anchors', code, true)
  const numeralGroups = record['numeralGroups'] === undefined
    ? undefined
    : expectStringArray(record['numeralGroups'], 'change.numeralGroups', code, true).map(entry => brandString<AnnotationGroupId>(entry))
  const before = validateFigureArtifactVersionRef(record['before'], 'change.before', code)
  const after = validateFigureArtifactVersionRef(record['after'], 'change.after', code)
  if (before.artifactRef === after.artifactRef && before.artifactDigest === after.artifactDigest
    && before.receiptRef === after.receiptRef) {
    reject(code, 'change', 'before 与 after 完全一致，不构成变更')
  }
  const requiredDraftReviews = expectRoleArray(record['requiredDraftReviews'], 'change.requiredDraftReviews', code)
  const unclassifiedFields = expectStringArray(record['unclassifiedFields'], 'change.unclassifiedFields', code, true)
  return {
    figureId,
    figureNumber,
    ...(panelSuffix === undefined ? {} : { panelSuffix }),
    kinds,
    ...(components === undefined ? {} : { components }),
    ...(numerals === undefined ? {} : { numerals }),
    ...(views === undefined ? {} : { views }),
    ...(anchors === undefined ? {} : { anchors }),
    ...(numeralGroups === undefined ? {} : { numeralGroups }),
    before,
    after,
    requiredDraftReviews,
    unclassifiedFields,
  }
}

/**
 * Validate one figure-workbench return record.
 * @param value - Parsed JSON value.
 * @returns The normalized immutable return contract.
 */
export function validateFigureWorkbenchReturn(value: unknown): FigureWorkbenchReturn {
  const code: ContractCode = 'invalid-return'
  const record = expectRecord(value, 'return', code)
  expectOnlyKeys(record, [
    'schemaVersion', 'returnId', 'handoffId', 'matterId', 'projectId', 'baseProjection',
    'returnProjection', 'baseDrafts', 'returnedDrafts', 'changes', 'requiresDraftReview',
    'draftStale', 'operationId', 'returnedAt', 'returnedBy', 'requestDigest',
  ], 'return', code)
  expectLiteral(record['schemaVersion'], 1, 'return.schemaVersion', code)
  const changes = expectArray(record['changes'], 'return.changes', code)
    .map(entry => validateFigureWorkbenchChange(entry))
  const figureIds = new Set<string>()
  for (const [index, change] of changes.entries()) {
    if (figureIds.has(String(change.figureId))) reject(code, `return.changes[${String(index)}].figureId`, '不得重复')
    figureIds.add(String(change.figureId))
  }
  const result: FigureWorkbenchReturn = {
    schemaVersion: 1,
    returnId: brandString<FigureReturnId>(expectPattern(record['returnId'], RETURN_ID_PATTERN, 'return.returnId', code, ' return_<32 位摘要>')),
    handoffId: brandString<FigureHandoffId>(expectPattern(record['handoffId'], HANDOFF_ID_PATTERN, 'return.handoffId', code, ' handoff_<32 位摘要>')),
    matterId: brandString<MatterId>(expectPattern(record['matterId'], MATTER_ID_PATTERN, 'return.matterId', code, ' matter_<32 位摘要>')),
    projectId: brandString<ProjectId>(expectPattern(record['projectId'], PROJECT_ID_PATTERN, 'return.projectId', code, ' project_<32 位摘要>')),
    baseProjection: validateCaseResourceRevisionRef(record['baseProjection'], 'return.baseProjection'),
    returnProjection: validateCaseResourceRevisionRef(record['returnProjection'], 'return.returnProjection'),
    baseDrafts: validateDraftSnapshot(record['baseDrafts'], 'return.baseDrafts', code),
    returnedDrafts: validateDraftSnapshot(record['returnedDrafts'], 'return.returnedDrafts', code),
    changes,
    requiresDraftReview: expectBoolean(record['requiresDraftReview'], 'return.requiresDraftReview', code),
    draftStale: expectBoolean(record['draftStale'], 'return.draftStale', code),
    operationId: brandString<OperationId>(expectPattern(record['operationId'], OPERATION_ID_PATTERN, 'return.operationId', code, ' operation_<32 位摘要>')),
    returnedAt: expectTimestamp(record['returnedAt'], 'return.returnedAt', code),
    returnedBy: brandString<ActorId>(expectPattern(record['returnedBy'], ACTOR_ID_PATTERN, 'return.returnedBy', code, ' actor_<32 位摘要>')),
    requestDigest: brandString<CaseDigest>(expectPattern(record['requestDigest'], DIGEST_PATTERN, 'return.requestDigest', code, ' sha256:<64 位摘要>')),
  }
  assertReturnResourceRoles(result, code)
  return result
}
