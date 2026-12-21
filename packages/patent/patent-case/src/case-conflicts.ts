/** Explicit provider-reported file conflicts and immutable package anomaly handling. */
import { contentDigest } from './canonical-json.ts'
import type { CaseQuarantineWriteResult, LocalCaseQuarantineStore } from './case-maintenance.ts'
import type { CaseTransferFileSystem } from './case-transfer.ts'
import { PatentCaseProtocolError } from './error.ts'
import type { CasePackageSnapshot } from './local-case-store.ts'
import type { MaterializationBinding } from './materialization.ts'
import type { CandidateId, Digest, MatterId, ResourceId, RevisionId } from './types.ts'

/** Views generated from immutable case state; their conflict copies never become case input. */
export const DEFAULT_REBUILDABLE_CASE_VIEWS = ['_matter-log.md'] as const

/** Provider-confirmed source for one observed conflict copy or system-managed version. */
export type CaseFileConflictSource =
  | {
    readonly kind: 'workspace-relative'
    readonly relativePath: string
  }
  | {
    readonly kind: 'provider-version'
    readonly versionId: string
  }

/** One original workspace file and the distinct source reported by the transfer provider. */
export interface CaseFileConflictObservation {
  readonly originalRelativePath: string
  readonly observed: CaseFileConflictSource
}

/** Classification of one provider-reported conflict without changing any package or binding. */
export type CaseFileConflictDisposition =
  | {
    readonly kind: 'external-candidate'
    readonly originalRelativePath: string
    readonly observed: CaseFileConflictSource
    readonly resourceId: ResourceId
    readonly revisionId: RevisionId
    readonly snapshotDigest: Digest
  }
  | {
    readonly kind: 'derived-view'
    readonly originalRelativePath: string
    readonly observed: CaseFileConflictSource
    readonly action: 'ignore-and-rebuild'
  }
  | {
    readonly kind: 'package-anomaly'
    readonly originalRelativePath: string
    readonly observed: CaseFileConflictSource
    readonly action: 'quarantine'
  }
  | {
    readonly kind: 'unconfirmed'
    readonly originalRelativePath: string
    readonly observed: CaseFileConflictSource
    readonly reason: 'unbound' | 'ambiguous-binding'
  }

/** Input to classify provider-reported conflicts against exact local materialization bindings. */
export interface ClassifyCaseFileConflictsInput {
  readonly matterId: MatterId
  readonly bindings: readonly MaterializationBinding[]
  readonly conflicts: readonly CaseFileConflictObservation[]
  readonly derivedViewPaths?: readonly string[]
}

/** One noncanonical or unexpected case-package entry observed without following links. */
export interface CasePackageAnomaly {
  readonly relativePath: string
  readonly kind: 'file' | 'other'
}

/** Device-local copy of one selected package anomaly; the shared package file is left unchanged. */
export interface CasePackageAnomalyQuarantineResult {
  readonly relativePath: string
  readonly digest: Digest
  readonly status: CaseQuarantineWriteResult['status']
}

/** Result of copying selected package anomalies into device-local immutable quarantine. */
export interface QuarantineCasePackageAnomaliesResult {
  readonly matterId: MatterId
  readonly quarantined: readonly CasePackageAnomalyQuarantineResult[]
}

/** Device-local copy of one selected conflict-origin package anomaly. */
export interface CaseFileConflictQuarantineResult {
  readonly originalRelativePath: string
  readonly observed: CaseFileConflictSource
  readonly digest: Digest
  readonly status: CaseQuarantineWriteResult['status']
}

/** Result of copying explicitly selected conflict-origin package anomalies into local quarantine. */
export interface QuarantineCaseFileConflictAnomaliesResult {
  readonly matterId: MatterId
  readonly quarantined: readonly CaseFileConflictQuarantineResult[]
}

/** Provider-reported conflicts classified against current local bindings. */
export interface CaseFileConflictReconciliation {
  readonly matterId: MatterId
  readonly workspaceRoot: string
  readonly dispositions: readonly CaseFileConflictDisposition[]
}

/** Request to capture one provider-confirmed conflict source as an external candidate. */
export interface CaptureCaseFileConflictRequest {
  readonly candidateId: CandidateId
  readonly observation: CaseFileConflictObservation
}

/** Transfer adapter that can enumerate and read provider-confirmed conflict sources. */
export interface CaseFileConflictFileSystem extends CaseTransferFileSystem {
  /**
   * Enumerate unresolved provider conflicts for exact original workspace-relative paths.
   * @param originalRelativePaths - Existing or bound workspace-relative paths to inspect.
   * @returns Explicit conflict observations without inferring identity from filenames.
   */
  listFileConflicts(originalRelativePaths: readonly string[]): Promise<readonly CaseFileConflictObservation[]>
  /**
   * Read complete bytes from one source returned by this adapter's conflict listing.
   * @param observed - Workspace-relative copy or opaque live provider-version reference.
   * @returns Exact complete bytes; missing, stale, unreadable, or ambiguous sources fail closed.
   */
  readFileConflict(observed: CaseFileConflictSource): Promise<Uint8Array>
}

const RECORD_DIGEST = /^[0-9a-f]{64}$/
const PROVIDER_VERSION_ID = /^[A-Za-z0-9._:-]{1,256}$/
const CANDIDATE_ID = /^candidate_[0-9a-f]{32}$/

function invalidPath(message: string): PatentCaseProtocolError {
  return new PatentCaseProtocolError('RECORD_INVALID', message)
}

function normalizeRelativePath(value: string): string {
  if (value.length === 0 || value.includes('\0') || value.startsWith('/') || value.startsWith('\\')
    || /^[A-Za-z]:/u.test(value)) {
    throw invalidPath('冲突路径必须是工作目录内的相对路径')
  }
  const segments = value.split(/[\\/]/u)
  if (segments.some(segment => segment.length === 0 || segment === '.' || segment === '..'
    || segment.includes(':'))) {
    throw invalidPath('冲突路径不能越界或包含非规范路径段')
  }
  return segments.join('/')
}

/**
 * Validate one workspace-relative path before querying a conflict provider.
 * @param value - Untrusted relative path without a leading volume or slash.
 * @returns Canonical slash-separated workspace-relative path.
 */
export function normalizeCaseFileConflictPath(value: unknown): string {
  if (typeof value !== 'string') throw invalidPath('冲突路径必须是字符串')
  return normalizeRelativePath(value)
}

function insideCaseTree(path: string): boolean {
  return path === '_patent-case' || path.startsWith('_patent-case/')
}

function normalizeConflictSource(source: unknown): CaseFileConflictSource {
  if (typeof source !== 'object' || source === null || !('kind' in source)) {
    throw invalidPath('冲突副本必须由提供程序明确标识来源')
  }
  if (source.kind === 'workspace-relative' && 'relativePath' in source && typeof source.relativePath === 'string') {
    return { kind: 'workspace-relative', relativePath: normalizeRelativePath(source.relativePath) }
  }
  if (source.kind === 'provider-version' && 'versionId' in source && typeof source.versionId === 'string'
    && PROVIDER_VERSION_ID.test(source.versionId)) {
    return { kind: 'provider-version', versionId: source.versionId }
  }
  throw invalidPath('冲突副本来源格式无效')
}

/**
 * Validate one provider-confirmed original path and observed conflict source.
 * @param input - Untrusted conflict observation supplied by a transfer adapter.
 * @returns Canonical paths and an opaque provider version identity.
 */
export function validateCaseFileConflictObservation(input: unknown): CaseFileConflictObservation {
  if (typeof input !== 'object' || input === null || !('originalRelativePath' in input)
    || typeof input.originalRelativePath !== 'string' || !('observed' in input)) {
    throw invalidPath('冲突观察必须包含原路径与提供程序确认的副本来源')
  }
  return {
    originalRelativePath: normalizeRelativePath(input.originalRelativePath),
    observed: normalizeConflictSource(input.observed),
  }
}

/**
 * Validate one host request to capture a conflict source without accepting caller-supplied paths.
 * @param input - Untrusted candidate and observation fields.
 * @returns Canonical candidate identity and provider-confirmed conflict observation.
 */
export function validateCaptureCaseFileConflictRequest(input: unknown): CaptureCaseFileConflictRequest {
  if (typeof input !== 'object' || input === null || !('candidateId' in input)
    || typeof input.candidateId !== 'string' || !CANDIDATE_ID.test(input.candidateId)
    || !('observation' in input)) {
    throw invalidPath('冲突候选请求必须包含有效的候选编号与冲突观察')
  }
  const keys = Object.keys(input).sort()
  if (keys.length !== 2 || keys[0] !== 'candidateId' || keys[1] !== 'observation') {
    throw invalidPath('冲突候选请求包含非预期字段')
  }
  return {
    candidateId: input.candidateId as CandidateId,
    observation: validateCaseFileConflictObservation(input.observation),
  }
}

/**
 * Compare two canonical conflict sources without merging distinct provider identities.
 * @param left - First conflict source.
 * @param right - Second conflict source.
 * @returns Whether both identify the same explicit source.
 */
export function sameCaseFileConflictSource(
  left: CaseFileConflictSource,
  right: CaseFileConflictSource,
): boolean {
  if (left.kind === 'workspace-relative') {
    return right.kind === 'workspace-relative' && left.relativePath === right.relativePath
  }
  return right.kind === 'provider-version' && left.versionId === right.versionId
}

function bindingIdentity(binding: MaterializationBinding): string {
  return `${binding.resourceId}\0${binding.revisionId}\0${binding.snapshotDigest}`
}

/**
 * Classify explicit transfer-provider conflict pairs without inferring identity from names.
 * @param input - Proven matter, exact local bindings, provider-confirmed sources, and optional derived views.
 * @returns One deterministic disposition per reported conflict.
 */
export function classifyCaseFileConflicts(
  input: ClassifyCaseFileConflictsInput,
): readonly CaseFileConflictDisposition[] {
  const derivedViews = new Set((input.derivedViewPaths ?? DEFAULT_REBUILDABLE_CASE_VIEWS)
    .map(normalizeRelativePath))
  return input.conflicts.map((conflict) => {
    const { originalRelativePath, observed } = validateCaseFileConflictObservation(conflict)
    const observedRelativePath = observed.kind === 'workspace-relative' ? observed.relativePath : undefined
    if (derivedViews.has(originalRelativePath)
      || (observedRelativePath !== undefined && derivedViews.has(observedRelativePath))) {
      return {
        kind: 'derived-view',
        originalRelativePath,
        observed,
        action: 'ignore-and-rebuild',
      }
    }
    if (insideCaseTree(originalRelativePath)
      || (observedRelativePath !== undefined && insideCaseTree(observedRelativePath))) {
      return {
        kind: 'package-anomaly',
        originalRelativePath,
        observed,
        action: 'quarantine',
      }
    }
    const matches = input.bindings.filter(binding => binding.matterId === input.matterId
      && binding.relativePath === originalRelativePath)
    const distinct = new Map(matches.map(binding => [bindingIdentity(binding), binding]))
    if (distinct.size !== 1) {
      return {
        kind: 'unconfirmed',
        originalRelativePath,
        observed,
        reason: distinct.size === 0 ? 'unbound' : 'ambiguous-binding',
      }
    }
    const binding = distinct.values().next().value as MaterializationBinding
    return {
      kind: 'external-candidate',
      originalRelativePath,
      observed,
      resourceId: binding.resourceId,
      revisionId: binding.revisionId,
      snapshotDigest: binding.snapshotDigest,
    }
  })
}

function canonicalRecordPath(relativePath: string): boolean {
  const segments = relativePath.split('/')
  const filename = relativePath.slice(relativePath.lastIndexOf('/') + 1)
  const stem = filename.slice(0, -'.json'.length)
  if (!filename.endsWith('.json') || !RECORD_DIGEST.test(stem)) return false
  if (segments.length === 2 && (segments[0] === 'bootstrap' || segments[0] === 'commits')) return true
  return segments.length === 3 && segments[0] === 'records' && segments[1]?.length !== 0
}

function recordFile(relativePath: string): boolean {
  return relativePath.startsWith('bootstrap/') || relativePath.startsWith('commits/')
    || relativePath.startsWith('records/')
}

/**
 * List package entries that cannot be treated as immutable case records or objects.
 * @param snapshot - One coordinated immutable package scan.
 * @returns Sorted anomalies, including noncanonical record filenames and explicit unexpected entries.
 */
export function listCasePackageAnomalies(snapshot: CasePackageSnapshot): readonly CasePackageAnomaly[] {
  const filePaths = new Set(snapshot.files.map(file => file.relativePath))
  const anomalies = new Map<string, CasePackageAnomaly>()
  for (const relativePath of snapshot.unexpectedEntries) {
    anomalies.set(relativePath, {
      relativePath,
      kind: filePaths.has(relativePath) ? 'file' : 'other',
    })
  }
  for (const relativePath of filePaths) {
    if (recordFile(relativePath) && !canonicalRecordPath(relativePath)) {
      anomalies.set(relativePath, { relativePath, kind: 'file' })
    }
  }
  return [...anomalies.values()].sort((left, right) => left.relativePath.localeCompare(right.relativePath))
}

/**
 * Copy explicit package anomalies into device-local quarantine without deleting their package entries.
 * @param snapshot - Coordinated scan from which exact anomaly bytes were read.
 * @param quarantine - Device-local exact-byte recovery store.
 * @param relativePaths - Explicit unique anomaly paths to preserve.
 * @returns Matter identity, anomaly paths, and immutable quarantine write outcomes.
 */
export async function quarantineCasePackageAnomalies(
  snapshot: CasePackageSnapshot,
  quarantine: LocalCaseQuarantineStore,
  relativePaths: readonly string[],
): Promise<QuarantineCasePackageAnomaliesResult> {
  const selected = relativePaths.map(normalizeRelativePath)
  if (selected.length === 0 || new Set(selected).size !== selected.length) {
    throw invalidPath('隔离异常条目必须提供不重复的显式路径')
  }
  const anomalies = new Map(listCasePackageAnomalies(snapshot).map(item => [item.relativePath, item]))
  const quarantined: CasePackageAnomalyQuarantineResult[] = []
  for (const relativePath of selected) {
    const anomaly = anomalies.get(relativePath)
    if (anomaly === undefined) {
      throw invalidPath(`路径 ${relativePath} 不是已观察到的案件包异常条目`)
    }
    if (anomaly.kind !== 'file') {
      throw new PatentCaseProtocolError('SERVICE_UNAVAILABLE', `异常条目 ${relativePath} 没有可安全复制的普通文件字节`)
    }
    const file = snapshot.files.find(item => item.relativePath === relativePath)
    /* v8 ignore next 3 -- listCasePackageAnomalies reports file entries only from snapshot.files. */
    if (file === undefined) {
      throw new PatentCaseProtocolError('SERVICE_UNAVAILABLE', `异常条目 ${relativePath} 的字节不在同一次案件包扫描中`)
    }
    const digest = contentDigest(file.bytes)
    const stored = await quarantine.put(snapshot.matterId, digest, file.bytes)
    quarantined.push({ relativePath, digest, status: stored.status })
  }
  return { matterId: snapshot.matterId, quarantined }
}
