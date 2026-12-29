/**
 * Maintenance manifests for legal assets whose official sources change on a
 * calendar. A manifest records the expected publication window, generated
 * inputs and outputs, official checks, receipts, and validity periods.
 * @module @deepseek-ai/dsh-patent-capabilities/legal-asset-maintenance
 */

import { hasExactKeys, isRecord } from '@deepseek-ai/dsh-value'
import {
  checkLegalAssetFile,
  isCalendarDate,
  isIsoDateTime,
  nonEmptyString,
  resolveLegalAssetManifest,
} from './validation.ts'
import type {
  LegalAssetFactSource,
  LegalAssetMaintenanceStatus,
  LegalAssetProofReason,
  LegalAssetReviewRecord,
} from './legal-asset-records.ts'

/** Maintenance manifest schema accepted by this package. */
export const LEGAL_ASSET_MAINTENANCE_SCHEMA_VERSION = 1 as const

/** Closed maintenance-status values shared by proof output and schemas. */
export const LEGAL_ASSET_MAINTENANCE_STATUS_VALUES = [
  'unverified', 'unreviewed', 'current', 'pending-publication', 'source-unconfirmed',
  'review-due', 'overdue', 'outdated', 'withdrawn',
] as const

/** Outcome recorded by one official-source check. */
export type OfficialSourceCheckOutcome = 'published-and-acquired' | 'official-no-announcement'

/** One digested file bound to a maintenance source. */
export interface LegalAssetMaintenanceFile {
  readonly path: string
  readonly digest: string
}

/** Expected official publication window and check deadlines. */
export interface LegalAssetPublicationWindow {
  readonly opensOn: string
  readonly closesOn: string
  readonly checkDueOn: string
}

/** One maintained legal source and the package facts generated from it. */
export interface LegalAssetMaintenanceSource {
  readonly id: string
  readonly title: string
  readonly owner: string
  readonly officialSource: string
  readonly officialUrl: string | null
  readonly factIds: readonly string[]
  readonly inputFiles: readonly LegalAssetMaintenanceFile[]
  readonly outputFile: LegalAssetMaintenanceFile | null
  readonly publicationWindow: LegalAssetPublicationWindow
  readonly reviewDueOn: string | null
  readonly currentNoticeId: string | null
}

/** One recorded check of an official source. */
export interface LegalAssetOfficialCheck {
  readonly id: string
  readonly sourceId: string
  readonly checkedAt: string
  readonly checkedBy: string
  readonly officialSource: string
  readonly officialUrl: string | null
  readonly outcome: OfficialSourceCheckOutcome
  readonly noticeId: string | null
  readonly receiptDigest: string | null
  readonly validUntil: string
}

/** Packaged maintenance lifecycle over one or more official sources. */
export interface LegalAssetMaintenanceManifest {
  readonly schemaVersion: 1
  readonly packageId: string
  readonly maintenanceOwner: string
  readonly sources: readonly LegalAssetMaintenanceSource[]
  readonly checks: readonly LegalAssetOfficialCheck[]
}

/** Validation issue found while loading a maintenance manifest. */
export interface LegalAssetMaintenanceIssue {
  readonly code: 'manifest-missing' | 'manifest-invalid' | 'source-missing' | 'source-digest-mismatch' | 'check-invalid'
  readonly sourceId?: string
  readonly detail: string
}

/** Parsed maintenance manifest paired with file and schema issues. */
export interface LoadedLegalAssetMaintenance {
  readonly manifest: LegalAssetMaintenanceManifest | undefined
  readonly issues: readonly LegalAssetMaintenanceIssue[]
}

/** Model-facing result for one maintained source. */
export type LegalAssetMaintenanceAssessment = {
  readonly sourceId: string
  readonly title: string
  readonly owner: string
  readonly officialSource: string
  readonly officialUrl: string | null
  readonly status: LegalAssetMaintenanceStatus
  readonly reason: string
  readonly checkDueOn: string
  readonly validUntil: string | null
  readonly checkedAt: string | null
  readonly checkedBy: string | null
  readonly noticeId: string | null
  readonly reviewDueOn: string | null
}

/** Aggregate maintenance result over every source in one manifest. */
export interface LegalAssetMaintenanceEvaluation {
  readonly status: LegalAssetMaintenanceStatus
  readonly sources: readonly LegalAssetMaintenanceAssessment[]
}

/** One maintained fact's proof override. */
export type LegalAssetMaintenanceProofEffect = {
  readonly status: LegalAssetMaintenanceStatus
  readonly reason: LegalAssetProofReason
}

/** Maintenance evaluation projected onto proof facts and output metadata. */
export interface LegalAssetMaintenanceOverlay extends LegalAssetMaintenanceEvaluation {
  readonly packageWide?: LegalAssetMaintenanceProofEffect
  readonly byFact: ReadonlyMap<string, LegalAssetMaintenanceProofEffect>
}

const DIGEST = /^sha256-[A-Za-z0-9+/]{43}=$/u
const ROOT_KEYS = ['schemaVersion', 'packageId', 'maintenanceOwner', 'sources', 'checks'] as const
const SOURCE_KEYS = [
  'id', 'title', 'owner', 'officialSource', 'officialUrl', 'factIds', 'inputFiles', 'outputFile',
  'publicationWindow', 'reviewDueOn', 'currentNoticeId',
] as const
const WINDOW_KEYS = ['opensOn', 'closesOn', 'checkDueOn'] as const
const CHECK_KEYS = [
  'id', 'sourceId', 'checkedAt', 'checkedBy', 'officialSource', 'officialUrl', 'outcome', 'noticeId',
  'receiptDigest', 'validUntil',
] as const

/**
 * Load and validate one maintenance manifest, including every bound input/output
 * digest. Invalid records are retained as issues so ordinary queries can degrade
 * to `source-unconfirmed` instead of treating the asset as current.
 * @param manifestPath - absolute path to the package maintenance manifest.
 * @param options - optional expected package identity and package root.
 * @returns the parsed manifest, when structurally usable, and all detected issues.
 */
export function loadLegalAssetMaintenance(manifestPath: string, options: {
  readonly expectedPackageId?: string | undefined
  readonly sourceRoot?: string | undefined
} = {}): LoadedLegalAssetMaintenance {
  const { path, sourceRoot, read } = resolveLegalAssetManifest(manifestPath, options.sourceRoot)
  if (!read.ok) {
    return { manifest: undefined, issues: [{ code: read.code, detail: read.detail }] }
  }
  const raw = read.value
  if (!isRecord(raw) || !hasExactKeys(raw, ROOT_KEYS) || raw.schemaVersion !== LEGAL_ASSET_MAINTENANCE_SCHEMA_VERSION
    || !nonEmptyString(raw.packageId) || !nonEmptyString(raw.maintenanceOwner)
    || !Array.isArray(raw.sources) || !Array.isArray(raw.checks)) {
    return {
      manifest: undefined,
      issues: [{ code: 'manifest-invalid', detail: `${path} does not match maintenance schema version 1` }],
    }
  }
  const issues: LegalAssetMaintenanceIssue[] = []
  if (options.expectedPackageId !== undefined && raw.packageId !== options.expectedPackageId) {
    issues.push({ code: 'manifest-invalid', detail: `manifest package ${raw.packageId} is not ${options.expectedPackageId}` })
  }
  const sources: LegalAssetMaintenanceSource[] = []
  const sourceIds = new Set<string>()
  for (const [index, value] of raw.sources.entries()) {
    const source = parseSource(value)
    if (source === undefined) {
      issues.push({ code: 'manifest-invalid', detail: `source ${String(index)} is malformed` })
      continue
    }
    if (sourceIds.has(source.id)) {
      issues.push({ code: 'manifest-invalid', sourceId: source.id, detail: `duplicate source ${source.id}` })
      continue
    }
    sourceIds.add(source.id)
    issues.push(...verifyFiles(sourceRoot, source))
    sources.push(source)
  }
  const checks: LegalAssetOfficialCheck[] = []
  const checkIds = new Set<string>()
  for (const [index, value] of raw.checks.entries()) {
    const check = parseCheck(value)
    if (check === undefined) {
      issues.push({ code: 'check-invalid', detail: `check ${String(index)} is malformed` })
      continue
    }
    if (checkIds.has(check.id)) {
      issues.push({ code: 'check-invalid', sourceId: check.sourceId, detail: `duplicate check ${check.id}` })
      continue
    }
    checkIds.add(check.id)
    const source = sources.find(entry => entry.id === check.sourceId)
    if (source === undefined) {
      issues.push({ code: 'check-invalid', sourceId: check.sourceId, detail: `check ${check.id} names an unknown source` })
      continue
    }
    const receipt = check.outcome === 'published-and-acquired'
      ? check.receiptDigest !== null && source.inputFiles.some(file => file.digest === check.receiptDigest)
      : check.noticeId === null && check.receiptDigest === null
    if (!receipt) {
      issues.push({ code: 'check-invalid', sourceId: check.sourceId, detail: `check ${check.id} does not match its source inputs` })
      continue
    }
    checks.push(check)
  }
  return {
    manifest: {
      schemaVersion: 1,
      packageId: raw.packageId,
      maintenanceOwner: raw.maintenanceOwner,
      sources,
      checks,
    },
    issues,
  }
}

/**
 * Assess publication, check, receipt, and review deadlines for every source.
 * @param loaded - validated manifest and file issues.
 * @param options - assessment date and facts that already have a current named review.
 * @returns aggregate status and one detailed assessment per source.
 */
export function evaluateLegalAssetMaintenance(
  loaded: LoadedLegalAssetMaintenance,
  options: { readonly today: Date | string; readonly reviewedFactIds?: readonly string[] },
): LegalAssetMaintenanceEvaluation {
  const today = isoDay(options.today)
  const manifest = loaded.manifest
  if (manifest === undefined) {
    return {
      status: 'source-unconfirmed',
      sources: [{
        sourceId: 'maintenance-manifest', title: 'Legal asset maintenance manifest', owner: 'unavailable',
        officialSource: 'unavailable', officialUrl: null, status: 'source-unconfirmed',
        reason: loaded.issues.map(issue => issue.detail).join('; '), checkDueOn: today, validUntil: null,
        checkedAt: null, checkedBy: null, noticeId: null, reviewDueOn: null,
      }],
    }
  }
  const reviewed = new Set(options.reviewedFactIds ?? [])
  const sources = manifest.sources.map(source => assessSource(source, manifest, loaded.issues, today, reviewed))
  return { status: aggregateMaintenance(sources.map(source => source.status)), sources }
}

/**
 * Project maintenance assessments onto proof facts while retaining every source
 * assessment for the tool output.
 * @param loaded - validated maintenance manifest.
 * @param options - assessment date and facts with current named reviews.
 * @returns source assessments, per-fact statuses, and package-wide failure when no manifest exists.
 */
export function buildLegalAssetMaintenanceOverlay(
  loaded: LoadedLegalAssetMaintenance,
  options: {
    readonly today: string
    readonly reviewedFactIds?: readonly string[]
    readonly facts?: readonly LegalAssetFactSource[]
    readonly reviews?: readonly LegalAssetReviewRecord[]
  },
): LegalAssetMaintenanceOverlay {
  const reviewedFactIds = options.reviewedFactIds ?? reviewedFactIdsFrom(options.facts ?? [], options.reviews ?? [], options.today)
  const evaluation = evaluateLegalAssetMaintenance(loaded, { today: options.today, reviewedFactIds })
  const byFact = new Map<string, LegalAssetMaintenanceProofEffect>()
  for (const assessment of evaluation.sources) {
    const source = loaded.manifest?.sources.find(candidate => candidate.id === assessment.sourceId)
    for (const factId of source?.factIds ?? []) byFact.set(factId, effectOf(assessment.status))
  }
  return {
    ...evaluation,
    byFact,
    ...(loaded.manifest === undefined && evaluation.sources[0] !== undefined
      ? { packageWide: effectOf(evaluation.sources[0].status) }
      : {}),
  }
}

function reviewedFactIdsFrom(
  facts: readonly LegalAssetFactSource[],
  reviews: readonly LegalAssetReviewRecord[],
  today: string,
): string[] {
  const latest = new Map<string, LegalAssetReviewRecord>()
  for (const review of reviews) {
    const fact = facts.find(candidate => candidate.id === review.factId)
    if (fact === undefined || review.decision !== 'reviewed' || Date.parse(review.reviewedAt) > Date.parse(`${today}T23:59:59.999Z`)
      || review.sourceDigest !== fact.contentDigest || review.sourceVersion !== fact.sourceVersion) continue
    const previous = latest.get(review.factId)
    if (previous === undefined || Date.parse(review.reviewedAt) >= Date.parse(previous.reviewedAt)) latest.set(review.factId, review)
  }
  return [...latest.keys()]
}

function effectOf(status: LegalAssetMaintenanceStatus): LegalAssetMaintenanceProofEffect {
  if (status === 'pending-publication') return { status, reason: 'maintenance-pending-publication' }
  if (status === 'overdue') return { status, reason: 'maintenance-review-overdue' }
  return { status, reason: 'maintenance-source-unconfirmed' }
}

/** Shared proof schema for per-source maintenance assessments. */
export const LEGAL_ASSET_MAINTENANCE_SOURCES_SCHEMA = {
  type: 'array',
  items: {
    type: 'object', additionalProperties: false,
    properties: {
      sourceId: { type: 'string', required: true },
      title: { type: 'string', required: true },
      owner: { type: 'string', required: true },
      officialSource: { type: 'string', required: true },
      officialUrl: { required: true, oneOf: [{ type: 'string' }, { type: 'null' }] },
      status: { type: 'string', required: true, enum: LEGAL_ASSET_MAINTENANCE_STATUS_VALUES },
      reason: { type: 'string', required: true },
      checkDueOn: { type: 'string', required: true },
      validUntil: { required: true, oneOf: [{ type: 'string' }, { type: 'null' }] },
      checkedAt: { required: true, oneOf: [{ type: 'string' }, { type: 'null' }] },
      checkedBy: { required: true, oneOf: [{ type: 'string' }, { type: 'null' }] },
      noticeId: { required: true, oneOf: [{ type: 'string' }, { type: 'null' }] },
      reviewDueOn: { required: true, oneOf: [{ type: 'string' }, { type: 'null' }] },
    },
  },
} as const

function assessSource(
  source: LegalAssetMaintenanceSource,
  manifest: LegalAssetMaintenanceManifest,
  issues: readonly LegalAssetMaintenanceIssue[],
  today: string,
  reviewed: ReadonlySet<string>,
): LegalAssetMaintenanceAssessment {
  const sourceIssues = issues.filter(issue => issue.sourceId === source.id)
  const manifestIssues = issues.filter(issue => issue.sourceId === undefined)
  const base = {
    sourceId: source.id, title: source.title, owner: source.owner,
    officialSource: source.officialSource, officialUrl: source.officialUrl,
    checkDueOn: source.publicationWindow.checkDueOn, reviewDueOn: source.reviewDueOn,
  }
  if (sourceIssues.length > 0 || manifestIssues.length > 0) {
    return {
      ...base, status: 'source-unconfirmed', validUntil: null, checkedAt: null, checkedBy: null, noticeId: null,
      reason: [...sourceIssues, ...manifestIssues].map(issue => issue.detail).join('; '),
    }
  }
  const window = source.publicationWindow
  if (today < window.opensOn) {
    return {
      ...base, status: 'pending-publication', validUntil: null, checkedAt: null, checkedBy: null, noticeId: null,
      reason: `官方发布窗口 ${window.opensOn} 至 ${window.closesOn} 尚未开启；请等待 ${source.officialSource} 发布`,
    }
  }
  const latest = [...manifest.checks]
    .filter(check => check.sourceId === source.id && isoDay(check.checkedAt) <= today)
    .sort((left, right) => right.checkedAt.localeCompare(left.checkedAt))[0]
  if (latest === undefined) {
    if (today <= window.closesOn) {
      return {
        ...base, status: 'pending-publication', validUntil: null, checkedAt: null, checkedBy: null, noticeId: null,
        reason: `官方发布窗口持续至 ${window.closesOn}，尚无检查记录；请检查 ${source.officialSource}`,
      }
    }
    return {
      ...base, status: 'source-unconfirmed', validUntil: null, checkedAt: null, checkedBy: null, noticeId: null,
      reason: `预计发布窗口已于 ${window.closesOn} 结束，缺少当期检查记录；请检查 ${source.officialSource} 并在 ${window.checkDueOn} 前记录 receipt`,
    }
  }
  const inspected = {
    checkedAt: latest.checkedAt, checkedBy: latest.checkedBy, validUntil: latest.validUntil, noticeId: latest.noticeId,
  }
  if (today > latest.validUntil) {
    return {
      ...base, ...inspected, status: 'source-unconfirmed',
      reason: `官方检查记录已于 ${latest.validUntil} 过期；请重新检查 ${latest.officialUrl ?? source.officialSource}`,
    }
  }
  if (latest.outcome === 'official-no-announcement') {
    if (today > window.checkDueOn) {
      return {
        ...base, ...inspected, status: 'source-unconfirmed',
        reason: `检查期限 ${window.checkDueOn} 已过，“官方尚未公告”记录不能继续放行；请重新检查 ${source.officialSource}`,
      }
    }
    return {
      ...base, ...inspected, status: 'pending-publication',
      reason: `${latest.checkedBy} 于 ${latest.checkedAt} 检查 ${source.officialSource}，官方尚无公告；请等待发布并在 ${latest.validUntil} 前重新检查`,
    }
  }
  if (source.outputFile === null || source.currentNoticeId === null || latest.noticeId !== source.currentNoticeId) {
    return {
      ...base, ...inspected, status: 'source-unconfirmed',
      reason: `官方检查取得 ${latest.noticeId as string}，但随包资产当前为 ${source.currentNoticeId ?? '未生成'}；请先导入并生成资产`,
    }
  }
  if (source.reviewDueOn !== null && today > source.reviewDueOn
    && !source.factIds.every(factId => reviewed.has(factId))) {
    return {
      ...base, ...inspected, status: 'overdue',
      reason: `${source.currentNoticeId} 的复核期限 ${source.reviewDueOn} 已届满，但仍缺少全部事实的当前具名复核`,
    }
  }
  return {
    ...base, ...inspected, status: 'current',
    reason: `${latest.checkedBy} 于 ${latest.checkedAt} 核对 ${source.officialSource}；检查记录有效至 ${latest.validUntil}`,
  }
}

function parseSource(value: unknown): LegalAssetMaintenanceSource | undefined {
  if (!isRecord(value) || !hasExactKeys(value, SOURCE_KEYS) || !nonEmptyString(value.id)
    || !nonEmptyString(value.title) || !nonEmptyString(value.owner) || !nonEmptyString(value.officialSource)
    || !nullableString(value.officialUrl) || !Array.isArray(value.factIds) || value.factIds.length === 0
    || !value.factIds.every(nonEmptyString) || new Set(value.factIds).size !== value.factIds.length
    || !Array.isArray(value.inputFiles) || !value.inputFiles.every(isFile)
    || !(value.outputFile === null || isFile(value.outputFile))
    || !isPublicationWindow(value.publicationWindow)
    || !(value.reviewDueOn === null || isCalendarDate(value.reviewDueOn))
    || !nullableString(value.currentNoticeId)) return undefined
  const window = value.publicationWindow
  if (value.reviewDueOn !== null && value.reviewDueOn < window.closesOn) return undefined
  return {
    id: value.id, title: value.title, owner: value.owner, officialSource: value.officialSource,
    officialUrl: value.officialUrl, factIds: [...value.factIds], inputFiles: [...value.inputFiles],
    outputFile: value.outputFile, publicationWindow: window, reviewDueOn: value.reviewDueOn,
    currentNoticeId: value.currentNoticeId,
  }
}

function parseCheck(value: unknown): LegalAssetOfficialCheck | undefined {
  if (!isRecord(value) || !hasExactKeys(value, CHECK_KEYS) || !nonEmptyString(value.id)
    || !nonEmptyString(value.sourceId) || !nonEmptyString(value.checkedAt) || !isIsoDateTime(value.checkedAt)
    || !nonEmptyString(value.checkedBy) || !nonEmptyString(value.officialSource)
    || !nullableString(value.officialUrl) || (value.outcome !== 'published-and-acquired' && value.outcome !== 'official-no-announcement')
    || !nullableString(value.noticeId)
    || !(value.receiptDigest === null || (typeof value.receiptDigest === 'string' && DIGEST.test(value.receiptDigest)))
    || !isCalendarDate(value.validUntil) || isoDay(value.checkedAt) > value.validUntil) return undefined
  if (value.outcome === 'published-and-acquired' && (value.noticeId === null || value.receiptDigest === null)) return undefined
  if (value.outcome === 'official-no-announcement' && (value.noticeId !== null || value.receiptDigest !== null)) return undefined
  return {
    id: value.id, sourceId: value.sourceId, checkedAt: value.checkedAt, checkedBy: value.checkedBy,
    officialSource: value.officialSource, officialUrl: value.officialUrl, outcome: value.outcome,
    noticeId: value.noticeId, receiptDigest: value.receiptDigest, validUntil: value.validUntil,
  }
}

function verifyFiles(root: string, source: LegalAssetMaintenanceSource): LegalAssetMaintenanceIssue[] {
  const issues: LegalAssetMaintenanceIssue[] = []
  for (const file of [...source.inputFiles, ...(source.outputFile === null ? [] : [source.outputFile])]) {
    const result = checkLegalAssetFile(root, file.path)
    if (result.status === 'missing') {
      issues.push({ code: 'source-missing', sourceId: source.id, detail: `missing maintenance file ${file.path}` })
    } else if (result.status !== 'regular' || result.digest !== file.digest) {
      issues.push({
        code: 'source-digest-mismatch', sourceId: source.id,
        detail: `${file.path} has digest ${result.status === 'regular' ? result.digest : 'unavailable'}, manifest records ${file.digest}`,
      })
    }
  }
  return issues
}

function aggregateMaintenance(statuses: readonly LegalAssetMaintenanceStatus[]): LegalAssetMaintenanceStatus {
  if (statuses.includes('source-unconfirmed')) return 'source-unconfirmed'
  if (statuses.includes('overdue')) return 'overdue'
  if (statuses.includes('pending-publication')) return 'pending-publication'
  if (statuses.length === 0) return 'unverified'
  return 'current'
}

function isPublicationWindow(value: unknown): value is LegalAssetPublicationWindow {
  return isRecord(value) && hasExactKeys(value, WINDOW_KEYS)
    && isCalendarDate(value.opensOn) && isCalendarDate(value.closesOn) && isCalendarDate(value.checkDueOn)
    && value.opensOn <= value.closesOn && value.closesOn <= value.checkDueOn
}

function isFile(value: unknown): value is LegalAssetMaintenanceFile {
  return isRecord(value) && hasExactKeys(value, ['path', 'digest'])
    && nonEmptyString(value.path) && typeof value.digest === 'string' && DIGEST.test(value.digest)
}

function nullableString(value: unknown): value is string | null {
  return value === null || nonEmptyString(value)
}

function isoDay(value: Date | string): string {
  const date = typeof value === 'string' ? new Date(value) : value
  return date.toISOString().slice(0, 10)
}
