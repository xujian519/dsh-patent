/** Explicit provider-reported file conflicts and immutable package anomaly handling. */
import { contentDigest } from './canonical-json.ts'
import type { CaseQuarantineWriteResult, LocalCaseQuarantineStore } from './case-maintenance.ts'
import { PatentCaseProtocolError } from './error.ts'
import type { CasePackageSnapshot } from './local-case-store.ts'
import type { MaterializationBinding } from './materialization.ts'
import type { Digest, MatterId, ResourceId, RevisionId } from './types.ts'

/** Views generated from immutable case state; their conflict copies never become case input. */
export const DEFAULT_REBUILDABLE_CASE_VIEWS = ['_matter-log.md'] as const

/** One original workspace file and the distinct copy or version path reported by the transfer provider. */
export interface CaseFileConflictObservation {
  readonly originalRelativePath: string
  readonly observedRelativePath: string
}

/** Classification of one provider-reported conflict without changing any package or binding. */
export type CaseFileConflictDisposition =
  | {
    readonly kind: 'external-candidate'
    readonly originalRelativePath: string
    readonly observedRelativePath: string
    readonly resourceId: ResourceId
    readonly revisionId: RevisionId
    readonly snapshotDigest: Digest
  }
  | {
    readonly kind: 'derived-view'
    readonly originalRelativePath: string
    readonly observedRelativePath: string
    readonly action: 'ignore-and-rebuild'
  }
  | {
    readonly kind: 'package-anomaly'
    readonly originalRelativePath: string
    readonly observedRelativePath: string
    readonly action: 'quarantine'
  }
  | {
    readonly kind: 'unconfirmed'
    readonly originalRelativePath: string
    readonly observedRelativePath: string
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

const RECORD_DIGEST = /^[0-9a-f]{64}$/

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

function insideCaseTree(path: string): boolean {
  return path === '_patent-case' || path.startsWith('_patent-case/')
}

function bindingIdentity(binding: MaterializationBinding): string {
  return `${binding.resourceId}\0${binding.revisionId}\0${binding.snapshotDigest}`
}

/**
 * Classify explicit transfer-provider conflict pairs without inferring identity from names.
 * @param input - Proven matter, exact local bindings, reported path pairs, and optional derived views.
 * @returns One deterministic disposition per reported conflict.
 */
export function classifyCaseFileConflicts(
  input: ClassifyCaseFileConflictsInput,
): readonly CaseFileConflictDisposition[] {
  const derivedViews = new Set((input.derivedViewPaths ?? DEFAULT_REBUILDABLE_CASE_VIEWS)
    .map(normalizeRelativePath))
  return input.conflicts.map((conflict) => {
    const originalRelativePath = normalizeRelativePath(conflict.originalRelativePath)
    const observedRelativePath = normalizeRelativePath(conflict.observedRelativePath)
    if (derivedViews.has(originalRelativePath) || derivedViews.has(observedRelativePath)) {
      return {
        kind: 'derived-view',
        originalRelativePath,
        observedRelativePath,
        action: 'ignore-and-rebuild',
      }
    }
    if (insideCaseTree(originalRelativePath) || insideCaseTree(observedRelativePath)) {
      return {
        kind: 'package-anomaly',
        originalRelativePath,
        observedRelativePath,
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
        observedRelativePath,
        reason: distinct.size === 0 ? 'unbound' : 'ambiguous-binding',
      }
    }
    const binding = distinct.values().next().value as MaterializationBinding
    return {
      kind: 'external-candidate',
      originalRelativePath,
      observedRelativePath,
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
