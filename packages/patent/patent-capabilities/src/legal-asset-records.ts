/** Legal-asset source manifests, named-review records, and proof resolution. */

import { hasExactKeys, isRecord } from '@deepseek-ai/dsh-value'
import {
  checkLegalAssetFile,
  isCalendarDate,
  isIsoDateTime,
  nonEmptyString,
  resolveLegalAssetManifest,
} from './validation.ts'
import {
  PROOF_PRESENTATION_SCHEMA,
  projectProofPresentation,
  type ProofLevel,
  type TrustMode,
} from './proof.ts'
import {
  buildLegalAssetMaintenanceOverlay,
  LEGAL_ASSET_MAINTENANCE_SOURCES_SCHEMA,
  LEGAL_ASSET_MAINTENANCE_STATUS_VALUES,
  type LegalAssetMaintenanceAssessment,
  type LoadedLegalAssetMaintenance,
} from './legal-asset-maintenance.ts'

/** Version of the legal-asset source records manifest accepted by this module. */
export const LEGAL_ASSET_SOURCE_RECORDS_SCHEMA_VERSION = 1 as const

/** How a shipped legal fact reached this repository. */
export type LegalAssetAcquisition =
  | 'mechanical-transcription'
  | 'official-notice'
  | 'maintained-yaml'
  | 'code-declaration'

/** Review outcome recorded for one legal fact. */
export type LegalAssetReviewDecision = 'reviewed' | 'withdrawn'

/** Aggregate source-review state shown with a legal-authority result. */
export type LegalAssetSourceStatus =
  | 'unverified'
  | 'mechanical'
  | 'declared'
  | 'reviewed'
  | 'mixed'
  | 'withdrawn'

/** Aggregate maintenance state shown with a legal-authority result. */
export type LegalAssetMaintenanceStatus =
  | 'unverified'
  | 'unreviewed'
  | 'current'
  | 'pending-publication'
  | 'source-unconfirmed'
  | 'review-due'
  | 'overdue'
  | 'outdated'
  | 'withdrawn'

/** Why a legal-authority result did not reach `release-reviewed`. */
export type LegalAssetProofReason =
  | 'manifest-missing'
  | 'manifest-invalid'
  | 'source-unverified'
  | 'fact-unknown'
  | 'fact-not-effective'
  | 'fact-outdated'
  | 'review-missing'
  | 'review-invalid'
  | 'review-withdrawn'
  | 'review-expired'
  | 'review-trigger-unset'
  | 'maintenance-pending-publication'
  | 'maintenance-source-unconfirmed'
  | 'maintenance-review-overdue'
  | 'no-assets'
  | 'host-unavailable'
  | 'host-ineligible'
  | 'host-stale'

/** One legal fact's shipped-source identity and content digest. */
export interface LegalAssetFactSource {
  readonly id: string
  readonly title: string
  readonly sourceFile: string
  readonly sourceVersion: string
  readonly effectiveFrom: string | null
  readonly effectiveTo: string | null
  readonly contentDigest: string
  readonly acquisition: LegalAssetAcquisition
  readonly transcribedAt: string | null
  readonly nextReviewOn: string | null
}

/** One named review or withdrawal covering a legal fact. */
export interface LegalAssetReviewRecord {
  readonly factId: string
  readonly decision: LegalAssetReviewDecision
  readonly reviewer: string
  readonly reviewedAt: string
  readonly reviewScope: string
  readonly sourceDigest: string
  readonly sourceVersion: string
}

/** Packaged manifest binding sources, maintenance triggers, and review records. */
export interface LegalAssetSourceManifest {
  readonly schemaVersion: 1
  readonly packageId: string
  readonly assetVersion: string
  readonly maintenanceOwner: string
  readonly facts: readonly LegalAssetFactSource[]
  readonly reviews: readonly LegalAssetReviewRecord[]
}

/** Source records code identifying one rejected manifest fact or source file. */
export type LegalAssetSourceIssueCode =
  | 'manifest-missing'
  | 'manifest-invalid'
  | 'source-path-invalid'
  | 'source-missing'
  | 'source-digest-mismatch'
  | 'review-invalid'

/** Detailed validation issue retained for checks and diagnostics. */
export interface LegalAssetSourceIssue {
  readonly code: LegalAssetSourceIssueCode
  readonly factId?: string
  readonly detail: string
}

/** Parsed manifest paired with source/review validation issues. */
export interface LoadedLegalAssetRecords {
  readonly manifest: LegalAssetSourceManifest | undefined
  readonly issues: readonly LegalAssetSourceIssue[]
}

/** Read-only host package-origin surface consumed by legal authority tools. */
export interface LegalAssetHostPort {
  readonly currentGeneration: number
  reviewEligibility(packageId: string): {
    readonly eligible: boolean
    readonly reason?: string
    readonly record?: {
      readonly generation: number
      readonly version?: string | undefined
      readonly installDigest: string
      readonly releaseEvidenceRef?: string
      readonly releaseEvidencePackageIntegrity?: string
      readonly releaseEvidenceChannel?: string
    }
  }
  isCurrent(generation: number): boolean
}

/** One source fact as rendered beside a legal-authority result. */
export type LegalAssetProofSource = {
  readonly factId: string
  readonly sourceFile: string
  readonly sourceVersion: string
  readonly acquisition: LegalAssetAcquisition
  readonly reviewStatus: 'unreviewed' | 'reviewed' | 'withdrawn' | 'invalid'
  readonly maintenanceStatus: LegalAssetMaintenanceStatus
  readonly nextReviewOn: string | null
}

/** Mutable JSON-shaped P-05 projection included in a serializable tool output. */
export type LegalAssetProofPresentation = {
  readonly allowed: boolean
  readonly trustModeKey: string
  readonly proofLevelKey: string
  readonly scenarioKey: string
  readonly limitationKeys: string[]
  readonly rejectionKey?: string
}

/** Proof and source records carried by a legal-authority tool result. */
export type LegalAssetProof = {
  readonly trustMode: TrustMode
  readonly proofLevel: ProofLevel
  readonly scenario: 'legal-authority'
  readonly packageId: string
  readonly assetVersion: string
  readonly ruleVersion: string | null
  readonly sourceStatus: LegalAssetSourceStatus
  readonly maintenanceStatus: LegalAssetMaintenanceStatus
  readonly formalUseAllowed: boolean
  readonly reviewedFactIds: string[]
  readonly staleFactIds: string[]
  readonly reasons: string[]
  readonly sources: LegalAssetProofSource[]
  readonly hostGeneration?: number
  readonly presentation: LegalAssetProofPresentation
  readonly maintenanceSources?: LegalAssetMaintenanceAssessment[]
}

/** Inputs for resolving proof over one query's used legal facts. */
export interface LegalAssetProofInput {
  readonly packageId: string
  readonly sourceRecords: LoadedLegalAssetRecords
  readonly usedFactIds: readonly string[]
  readonly host?: LegalAssetHostPort | undefined
  readonly now?: Date | string | undefined
  readonly trustMode?: TrustMode | undefined
  readonly maintenance?: LoadedLegalAssetMaintenance | undefined
}

/** Options for a query-time proof resolver with cached static fact analysis. */
export interface LegalAssetProofResolverOptions {
  readonly packageId: string
  readonly sourceRecords: LoadedLegalAssetRecords
  readonly host?: (() => LegalAssetHostPort | undefined) | undefined
  readonly now?: (() => Date | string) | undefined
  readonly trustMode?: TrustMode | undefined
  readonly maintenance?: LoadedLegalAssetMaintenance | undefined
}

/** Function resolving proof for the facts actually used by one tool call, optionally at an explicit calendar date. */
export type LegalAssetProofResolver = (usedFactIds: readonly string[], now?: Date | string) => LegalAssetProof

/** Missing-manifest source records used by direct tool factories without the packaged plugin. */
export const UNAVAILABLE_LEGAL_ASSET_RECORDS: LoadedLegalAssetRecords = {
  manifest: undefined,
  issues: [{ code: 'manifest-missing', detail: 'no packaged source records manifest was supplied' }],
}

const DIGEST = /^sha256-[A-Za-z0-9+/]{43}=$/u
const MANIFEST_KEYS = ['schemaVersion', 'packageId', 'assetVersion', 'maintenanceOwner', 'facts', 'reviews'] as const
const FACT_KEYS = [
  'id', 'title', 'sourceFile', 'sourceVersion', 'effectiveFrom', 'effectiveTo', 'contentDigest',
  'acquisition', 'transcribedAt', 'nextReviewOn',
] as const
const REVIEW_KEYS = ['factId', 'decision', 'reviewer', 'reviewedAt', 'reviewScope', 'sourceDigest', 'sourceVersion'] as const

function nullableDate(value: unknown): value is string | null {
  return value === null || isCalendarDate(value)
}

function isAcquisition(value: unknown): value is LegalAssetAcquisition {
  return value === 'mechanical-transcription' || value === 'official-notice'
    || value === 'maintained-yaml' || value === 'code-declaration'
}

function isReviewDecision(value: unknown): value is LegalAssetReviewDecision {
  return value === 'reviewed' || value === 'withdrawn'
}

function parseFact(value: unknown): LegalAssetFactSource | undefined {
  if (!isRecord(value) || !hasExactKeys(value, FACT_KEYS) || !nonEmptyString(value.id)
    || !nonEmptyString(value.title) || !nonEmptyString(value.sourceFile) || !nonEmptyString(value.sourceVersion)
    || !nullableDate(value.effectiveFrom) || !nullableDate(value.effectiveTo)
    || typeof value.contentDigest !== 'string' || !DIGEST.test(value.contentDigest)
    || !isAcquisition(value.acquisition) || !nullableDate(value.transcribedAt) || !nullableDate(value.nextReviewOn)) {
    return undefined
  }
  if (value.effectiveFrom !== null && value.effectiveTo !== null && value.effectiveFrom > value.effectiveTo) return undefined
  return Object.freeze({
    id: value.id, title: value.title, sourceFile: value.sourceFile, sourceVersion: value.sourceVersion,
    effectiveFrom: value.effectiveFrom, effectiveTo: value.effectiveTo, contentDigest: value.contentDigest,
    acquisition: value.acquisition, transcribedAt: value.transcribedAt, nextReviewOn: value.nextReviewOn,
  })
}

function parseReview(value: unknown): LegalAssetReviewRecord | undefined {
  if (!isRecord(value) || !hasExactKeys(value, REVIEW_KEYS) || !nonEmptyString(value.factId)
    || !isReviewDecision(value.decision) || !nonEmptyString(value.reviewer)
    || !isIsoDateTime(value.reviewedAt)
    || !nonEmptyString(value.reviewScope) || typeof value.sourceDigest !== 'string' || !DIGEST.test(value.sourceDigest)
    || !nonEmptyString(value.sourceVersion)) return undefined
  return Object.freeze({
    factId: value.factId, decision: value.decision, reviewer: value.reviewer, reviewedAt: value.reviewedAt,
    reviewScope: value.reviewScope, sourceDigest: value.sourceDigest, sourceVersion: value.sourceVersion,
  })
}

type SourceFileDigestResult =
  | { readonly digest: string }
  | { readonly issue: LegalAssetSourceIssue }

function sourceFileDigest(root: string, sourceFile: string): SourceFileDigestResult {
  const result = checkLegalAssetFile(root, sourceFile)
  if (result.status === 'regular') return { digest: result.digest }
  if (result.status === 'missing') {
    return { issue: { code: 'source-missing', detail: `source file is missing: ${sourceFile}` } }
  }
  const detail = {
    absolute: `source file must be package-relative: ${sourceFile}`,
    escape: `source file escapes the package root: ${sourceFile}`,
    'not-regular': `source file must be a regular file: ${sourceFile}`,
  }[result.status]
  return { issue: { code: 'source-path-invalid', detail } }
}

/**
 * Load and validate one packaged legal-asset source records manifest.
 * Missing source files, digest drift, invalid intervals, and mismatched review bindings are reported as issues so
 * ordinary legal queries can still report a lower proof level. Malformed top-level JSON yields no manifest.
 * @param manifestPath - Absolute path to the packaged `assets/source-records.json` manifest.
 * @param options - Optional expected package identity and package source root.
 * @returns The validated manifest, when structurally usable, plus all detected issues.
 */
export function loadLegalAssetRecords(manifestPath: string, options: {
  readonly expectedPackageId?: string | undefined
  readonly sourceRoot?: string | undefined
} = {}): LoadedLegalAssetRecords {
  const { path, sourceRoot, read } = resolveLegalAssetManifest(manifestPath, options.sourceRoot)
  if (!read.ok) {
    return Object.freeze({
      manifest: undefined,
      issues: Object.freeze([{ code: read.code, detail: read.detail }]),
    })
  }
  const raw = read.value
  if (!isRecord(raw) || !hasExactKeys(raw, MANIFEST_KEYS) || raw.schemaVersion !== LEGAL_ASSET_SOURCE_RECORDS_SCHEMA_VERSION
    || !nonEmptyString(raw.packageId) || !nonEmptyString(raw.assetVersion) || !nonEmptyString(raw.maintenanceOwner)
    || !Array.isArray(raw.facts) || !Array.isArray(raw.reviews)) {
    return {
      manifest: undefined,
      issues: [{ code: 'manifest-invalid', detail: `${path} does not match source records schema version 1` }],
    }
  }
  const issues: LegalAssetSourceIssue[] = []
  if (options.expectedPackageId !== undefined && raw.packageId !== options.expectedPackageId) {
    issues.push({ code: 'manifest-invalid', detail: `manifest package ${raw.packageId} is not ${options.expectedPackageId}` })
  }
  const facts: LegalAssetFactSource[] = []
  const factIds = new Set<string>()
  for (const [index, value] of raw.facts.entries()) {
    const fact = parseFact(value)
    if (fact === undefined) {
      issues.push({ code: 'manifest-invalid', detail: `fact ${String(index)} is malformed` })
      continue
    }
    if (factIds.has(fact.id)) {
      issues.push({ code: 'manifest-invalid', factId: fact.id, detail: `duplicate fact ${fact.id}` })
      continue
    }
    factIds.add(fact.id)
    const digest = sourceFileDigest(sourceRoot, fact.sourceFile)
    if ('issue' in digest) {
      issues.push({ ...digest.issue, factId: fact.id })
    } else if (digest.digest !== fact.contentDigest) {
      issues.push({
        code: 'source-digest-mismatch', factId: fact.id,
        detail: `${fact.sourceFile} has ${digest.digest}, manifest records ${fact.contentDigest}`,
      })
    }
    facts.push(fact)
  }
  const acceptedFacts = new Map(facts.map(fact => [fact.id, fact]))
  const reviews: LegalAssetReviewRecord[] = []
  for (const [index, value] of raw.reviews.entries()) {
    const review = parseReview(value)
    if (review === undefined) {
      issues.push({ code: 'review-invalid', detail: `review ${String(index)} is malformed` })
      continue
    }
    const fact = acceptedFacts.get(review.factId)
    if (fact === undefined || review.sourceDigest !== fact.contentDigest || review.sourceVersion !== fact.sourceVersion) {
      issues.push({ code: 'review-invalid', factId: review.factId, detail: 'review source digest or version differs from the fact' })
      continue
    }
    reviews.push(review)
  }
  return Object.freeze({
    manifest: Object.freeze({
      schemaVersion: 1, packageId: raw.packageId, assetVersion: raw.assetVersion,
      maintenanceOwner: raw.maintenanceOwner, facts: Object.freeze(facts), reviews: Object.freeze(reviews),
    }),
    issues: Object.freeze(issues),
  })
}

interface FactStatic {
  readonly source: LegalAssetProofSource
  readonly reviewStatus: 'unreviewed' | 'reviewed' | 'withdrawn' | 'invalid'
  readonly maintenanceStatus: LegalAssetMaintenanceStatus
  readonly reviewedCurrent: boolean
  readonly reasons: readonly LegalAssetProofReason[]
}

interface StaticAnalysis {
  readonly sources: readonly LegalAssetProofSource[]
  readonly reviewedFactIds: readonly string[]
  readonly staleFactIds: readonly string[]
  readonly sourceStatus: LegalAssetSourceStatus
  readonly maintenanceStatus: LegalAssetMaintenanceStatus
  readonly reasons: readonly LegalAssetProofReason[]
  readonly formalCandidate: boolean
  readonly maintenanceSources?: readonly LegalAssetMaintenanceAssessment[]
}

function isoDay(now: Date | string): string {
  const date = typeof now === 'string' ? new Date(now) : now
  return date.toISOString().slice(0, 10)
}

function latestReview(factId: string, reviews: readonly LegalAssetReviewRecord[]): LegalAssetReviewRecord | undefined {
  let latest: LegalAssetReviewRecord | undefined
  let latestTime = Number.NaN
  for (const review of reviews) {
    if (review.factId !== factId) continue
    const time = Date.parse(review.reviewedAt)
    if (latest === undefined || time >= latestTime) {
      latest = review
      latestTime = time
    }
  }
  return latest
}

function baseSourceStatus(acquisition: LegalAssetAcquisition): 'mechanical' | 'declared' {
  if (acquisition === 'mechanical-transcription' || acquisition === 'official-notice') return 'mechanical'
  return 'declared'
}

function aggregateSourceStatus(facts: readonly FactStatic[]): LegalAssetSourceStatus {
  const statuses = facts.map((fact) => {
    if (fact.reviewStatus === 'invalid') return 'unverified' as const
    if (fact.reviewStatus === 'withdrawn') return 'withdrawn' as const
    if (fact.reviewStatus === 'reviewed') return 'reviewed' as const
    return baseSourceStatus(fact.source.acquisition)
  })
  const unique = new Set(statuses)
  return unique.size === 1 ? statuses[0] as LegalAssetSourceStatus : 'mixed'
}

function aggregateMaintenance(facts: readonly FactStatic[]): LegalAssetMaintenanceStatus {
  const statuses = facts.map(fact => fact.maintenanceStatus)
  if (statuses.includes('unverified')) return 'unverified'
  if (statuses.includes('withdrawn')) return 'withdrawn'
  if (statuses.includes('source-unconfirmed')) return 'source-unconfirmed'
  if (statuses.includes('outdated')) return 'outdated'
  if (statuses.includes('overdue')) return 'overdue'
  if (statuses.includes('pending-publication')) return 'pending-publication'
  if (statuses.includes('review-due')) return 'review-due'
  if (statuses.includes('unreviewed')) return 'unreviewed'
  return 'current'
}

function maintenanceForPackage(
  maintenance: LoadedLegalAssetMaintenance,
  packageId: string,
): LoadedLegalAssetMaintenance {
  const manifest = maintenance.manifest
  if (manifest === undefined || manifest.packageId === packageId
    || maintenance.issues.some(issue => issue.code === 'manifest-invalid' && issue.sourceId === undefined)) {
    return maintenance
  }
  return {
    manifest,
    issues: [
      ...maintenance.issues,
      {
        code: 'manifest-invalid',
        detail: `maintenance manifest package ${manifest.packageId} is not ${packageId}`,
      },
    ],
  }
}

function analyzeFact(input: {
  readonly id: string
  readonly fact: LegalAssetFactSource | undefined
  readonly sourceRecords: LoadedLegalAssetRecords
  readonly today: string
}): FactStatic {
  const { id, fact, sourceRecords, today } = input
  if (fact === undefined || sourceRecords.manifest === undefined) {
    return { source: {
      factId: id, sourceFile: '', sourceVersion: '', acquisition: 'code-declaration',
      reviewStatus: 'invalid', maintenanceStatus: 'unverified', nextReviewOn: null,
    }, reviewStatus: 'invalid', maintenanceStatus: 'unverified', reviewedCurrent: false,
    reasons: [sourceRecords.manifest === undefined ? 'manifest-missing' : 'fact-unknown'] }
  }
  const factIssues = sourceRecords.issues.filter(issue => issue.factId === id)
  const manifestInvalid = sourceRecords.issues.some(issue =>
    issue.code === 'manifest-invalid' && (issue.factId === undefined || issue.factId === id))
  const reasons: LegalAssetProofReason[] = []
  if (manifestInvalid) reasons.push('manifest-invalid')
  const sourceUnverified = factIssues.some(issue => issue.code === 'source-path-invalid' || issue.code === 'source-missing'
    || issue.code === 'source-digest-mismatch')
  if (sourceUnverified) reasons.push('source-unverified')
  if (factIssues.some(issue => issue.code === 'review-invalid')) reasons.push('review-invalid')
  let maintenance: LegalAssetMaintenanceStatus = 'unreviewed'
  let reviewStatus: LegalAssetProofSource['reviewStatus'] = 'unreviewed'
  if (sourceUnverified) {
    reviewStatus = 'invalid'
    maintenance = 'unverified'
  } else {
    const review = latestReview(id, sourceRecords.manifest.reviews)
    if (review === undefined) {
      reasons.push('review-missing')
    } else if (Date.parse(review.reviewedAt) > Date.parse(`${today}T23:59:59.999Z`)
      || review.sourceDigest !== fact.contentDigest || review.sourceVersion !== fact.sourceVersion
      || review.reviewer.trim() === '' || review.reviewScope.trim() === '') {
      reviewStatus = 'invalid'
      maintenance = 'unverified'
      reasons.push('review-invalid')
    } else if (review.decision === 'withdrawn') {
      reviewStatus = 'withdrawn'
      maintenance = 'withdrawn'
      reasons.push('review-withdrawn')
    } else {
      reviewStatus = 'reviewed'
      if (fact.nextReviewOn === null) {
        maintenance = 'unreviewed'
        reasons.push('review-trigger-unset')
      } else if (today > fact.nextReviewOn) {
        maintenance = 'overdue'
        reasons.push('review-expired')
      } else if (today === fact.nextReviewOn) {
        maintenance = 'review-due'
        reasons.push('review-expired')
      } else {
        maintenance = 'current'
      }
    }
  }
  if (fact.effectiveFrom !== null && today < fact.effectiveFrom) {
    reasons.push('fact-not-effective')
    if (maintenance === 'unreviewed') maintenance = 'unverified'
  }
  if (fact.effectiveTo !== null && today > fact.effectiveTo) {
    reasons.push('fact-outdated')
    maintenance = 'outdated'
  }
  const reviewedCurrent = reviewStatus === 'reviewed' && maintenance === 'current' && reasons.length === 0
  return {
    source: {
      factId: id, sourceFile: fact.sourceFile, sourceVersion: fact.sourceVersion,
      acquisition: fact.acquisition, reviewStatus, maintenanceStatus: maintenance,
      nextReviewOn: fact.nextReviewOn,
    },
    reviewStatus, maintenanceStatus: maintenance, reviewedCurrent, reasons,
  }
}

function analyzeStatic(
  packageId: string,
  sourceRecords: LoadedLegalAssetRecords,
  usedFactIds: readonly string[],
  today: string,
  maintenance?: LoadedLegalAssetMaintenance,
): StaticAnalysis {
  const ids = [...new Set(usedFactIds)].sort()
  if (ids.length === 0) {
    return {
      sources: Object.freeze([]), reviewedFactIds: Object.freeze([]), staleFactIds: Object.freeze([]),
      sourceStatus: 'unverified', maintenanceStatus: 'unverified', reasons: Object.freeze(['no-assets' as const]),
      formalCandidate: false,
    }
  }
  const manifest = sourceRecords.manifest
  const reasons: LegalAssetProofReason[] = []
  if (manifest === undefined) reasons.push(sourceRecords.issues.some(issue => issue.code === 'manifest-missing')
    ? 'manifest-missing' : 'manifest-invalid')
  else if (manifest.packageId !== packageId) reasons.push('manifest-invalid')
  const factMap = new Map(manifest?.facts.map(fact => [fact.id, fact]) ?? [])
  let evaluated = ids.map(id => analyzeFact({ id, fact: factMap.get(id), sourceRecords, today }))
  let maintenanceSources: readonly LegalAssetMaintenanceAssessment[] | undefined
  if (maintenance !== undefined) {
    const overlay = buildLegalAssetMaintenanceOverlay(maintenanceForPackage(maintenance, packageId), {
      today,
      facts: manifest?.facts ?? [],
      reviews: manifest?.reviews ?? [],
    })
    maintenanceSources = overlay.sources
    evaluated = evaluated.map((item) => {
      const effect = overlay.packageWide ?? overlay.byFact.get(item.source.factId) ?? {
        status: 'source-unconfirmed' as const,
        reason: 'maintenance-source-unconfirmed' as const,
      }
      if (effect.status === 'current') return item
      return {
        ...item,
        source: { ...item.source, maintenanceStatus: effect.status },
        maintenanceStatus: effect.status,
        reviewedCurrent: false,
        reasons: [...item.reasons, effect.reason],
      }
    })
  }
  for (const item of evaluated) reasons.push(...item.reasons)
  const reviewedFactIds = evaluated.filter(item => item.reviewStatus === 'reviewed').map(item => item.source.factId)
  const staleFactIds = evaluated.filter(item => !item.reviewedCurrent).map(item => item.source.factId)
  const uniqueReasons = [...new Set(reasons)].sort()
  return {
    sources: Object.freeze(evaluated.map(item => Object.freeze(item.source))),
    reviewedFactIds: Object.freeze(reviewedFactIds),
    staleFactIds: Object.freeze(staleFactIds),
    sourceStatus: aggregateSourceStatus(evaluated),
    maintenanceStatus: aggregateMaintenance(evaluated),
    reasons: Object.freeze(uniqueReasons),
    formalCandidate: manifest !== undefined && evaluated.length > 0
      && evaluated.every(item => item.reviewedCurrent) && reasons.length === 0,
    ...maintenanceSources === undefined ? {} : { maintenanceSources },
  }
}

type HostEvaluation =
  | {
    readonly eligible: true
    readonly generation: number
    readonly identity: string
    readonly reasons: readonly LegalAssetProofReason[]
  }
  | {
    readonly eligible: false
    readonly generation?: number | undefined
    readonly reasons: readonly LegalAssetProofReason[]
  }

function evaluateHost(packageId: string, host: LegalAssetHostPort | undefined): HostEvaluation {
  if (host === undefined) return { eligible: false, reasons: ['host-unavailable'] }
  const before = host.currentGeneration
  const eligibility = host.reviewEligibility(packageId)
  const after = host.currentGeneration
  if (before !== after || !host.isCurrent(after)) {
    return { eligible: false, generation: after, reasons: ['host-stale'] }
  }
  if (eligibility.record !== undefined && eligibility.record.generation !== after) {
    return { eligible: false, generation: after, reasons: ['host-stale'] }
  }
  const record = eligibility.record
  if (!eligibility.eligible || record === undefined || record.releaseEvidenceRef === undefined
    || record.releaseEvidencePackageIntegrity === undefined || record.releaseEvidenceChannel === undefined
    || record.installDigest === '') {
    return { eligible: false, generation: after, reasons: ['host-ineligible'] }
  }
  return {
    eligible: true, generation: after, reasons: [],
    identity: [record.version ?? '', record.installDigest, record.releaseEvidenceRef,
      record.releaseEvidencePackageIntegrity, record.releaseEvidenceChannel].join('\0'),
  }
}

function buildProof(input: {
  readonly packageId: string
  readonly manifest: LegalAssetSourceManifest | undefined
  readonly trustMode: TrustMode
  readonly analysis: StaticAnalysis
  readonly host: ReturnType<typeof evaluateHost>
}): LegalAssetProof {
  const releaseReviewed = input.analysis.formalCandidate && input.host.eligible
  const proofLevel = releaseReviewed ? 'release-reviewed' as const : 'internal-recorded' as const
  const reasons = [...new Set([
    ...input.analysis.reasons,
    ...input.analysis.formalCandidate ? input.host.reasons : [],
  ])].sort()
  const presentation = projectProofPresentation({
    trustMode: input.trustMode, proofLevel, scenario: 'legal-authority',
    allowedLevels: input.manifest === undefined ? ['internal-recorded'] : ['internal-recorded', 'release-reviewed'],
  })
  const serializedPresentation: LegalAssetProofPresentation = {
    ...presentation,
    limitationKeys: [...presentation.limitationKeys],
  }
  return Object.freeze({
    trustMode: input.trustMode, proofLevel, scenario: 'legal-authority', packageId: input.packageId,
    assetVersion: input.manifest?.assetVersion ?? 'unavailable', ruleVersion: input.manifest?.assetVersion ?? null,
    sourceStatus: input.analysis.sourceStatus, maintenanceStatus: input.analysis.maintenanceStatus,
    formalUseAllowed: releaseReviewed && input.analysis.maintenanceStatus === 'current',
    reviewedFactIds: [...input.analysis.reviewedFactIds], staleFactIds: [...input.analysis.staleFactIds],
    reasons, sources: [...input.analysis.sources],
    ...input.host.generation === undefined ? {} : { hostGeneration: input.host.generation },
    ...input.analysis.maintenanceSources === undefined ? {} : { maintenanceSources: [...input.analysis.maintenanceSources] },
    presentation: serializedPresentation,
  })
}

/**
 * Resolve one legal-authority proof against current packaged facts and the current host generation.
 * The source analysis is deterministic; host eligibility is sampled before and after the lookup so a concurrent
 * package-origin generation change cannot grant `release-reviewed`.
 * @param input - Package identity, loaded sourceRecords, used facts, host port, date, and trust mode.
 * @returns Proof metadata, per-source review state, reasons, and the P-05 presentation projection.
 */
export function resolveLegalAssetProof(input: LegalAssetProofInput): LegalAssetProof {
  const trustMode = input.trustMode ?? 'minimal'
  const today = isoDay(input.now ?? new Date())
  const analysis = analyzeStatic(input.packageId, input.sourceRecords, input.usedFactIds, today, input.maintenance)
  const host = analysis.formalCandidate ? evaluateHost(input.packageId, input.host) : {
    eligible: false as const, reasons: [] as readonly LegalAssetProofReason[],
  }
  return buildProof({
    packageId: input.packageId, manifest: input.sourceRecords.manifest, trustMode, analysis, host,
  })
}

/**
 * Create a query-time resolver that caches the static analysis for repeated fact sets while re-reading host eligibility.
 * @param options - Package identity, loaded sourceRecords, and lazy host/clock sources.
 * @returns Resolver for the facts actually used by one tool call.
 */
export function createLegalAssetProofResolver(options: LegalAssetProofResolverOptions): LegalAssetProofResolver {
  const cache = new Map<string, StaticAnalysis>()
  const proofCache = new Map<string, LegalAssetProof>()
  const trustMode = options.trustMode ?? 'minimal'
  let boundHostIdentity: string | undefined
  let cachedDayEpoch: number | undefined
  let cachedDay = ''
  return (usedFactIds, explicitNow) => {
    let today: string
    if (explicitNow !== undefined) today = isoDay(explicitNow)
    else if (options.now !== undefined) today = isoDay(options.now())
    else {
      const epochDay = Math.floor(Date.now() / 86_400_000)
      if (epochDay !== cachedDayEpoch) {
        cachedDayEpoch = epochDay
        cachedDay = new Date(epochDay * 86_400_000).toISOString().slice(0, 10)
      }
      today = cachedDay
    }
    const key = `${today}\n${JSON.stringify(usedFactIds)}`
    let analysis = cache.get(key)
    if (analysis === undefined) {
      analysis = analyzeStatic(options.packageId, options.sourceRecords, usedFactIds, today, options.maintenance)
      cache.set(key, analysis)
    }
    if (!analysis.formalCandidate) {
      const cached = proofCache.get(key)
      if (cached !== undefined) return cached
      const proof = buildProof({
        packageId: options.packageId, manifest: options.sourceRecords.manifest, trustMode, analysis,
        host: { eligible: false as const, reasons: [] },
      })
      proofCache.set(key, proof)
      return proof
    }
    let host = evaluateHost(options.packageId, options.host?.())
    if (host.eligible) {
      if (boundHostIdentity === undefined) boundHostIdentity = host.identity
      else if (boundHostIdentity !== host.identity) {
        host = {
          eligible: false, reasons: ['host-stale'],
          generation: host.generation,
        }
      }
    }
    return buildProof({
      packageId: options.packageId, manifest: options.sourceRecords.manifest, trustMode, analysis, host,
    })
  }
}

/** JSON schema shared by model-facing legal-authority tool outputs. */
export const LEGAL_ASSET_PROOF_SCHEMA = {
  type: 'object',
  required: true,
  additionalProperties: false,
  properties: {
    trustMode: { type: 'string', required: true, enum: ['minimal', 'strong'] },
    proofLevel: { type: 'string', required: true, enum: ['internal-recorded', 'release-reviewed', 'externally-verifiable'] },
    scenario: { type: 'string', required: true, enum: ['legal-authority'] },
    packageId: { type: 'string', required: true },
    assetVersion: { type: 'string', required: true },
    ruleVersion: { required: true, oneOf: [{ type: 'string' }, { type: 'null' }] },
    sourceStatus: {
      type: 'string', required: true,
      enum: ['unverified', 'mechanical', 'declared', 'reviewed', 'mixed', 'withdrawn'],
    },
    maintenanceStatus: {
      type: 'string', required: true,
      enum: LEGAL_ASSET_MAINTENANCE_STATUS_VALUES,
    },
    formalUseAllowed: { type: 'boolean', required: true },
    reviewedFactIds: { type: 'array', required: true, items: { type: 'string' } },
    staleFactIds: { type: 'array', required: true, items: { type: 'string' } },
    reasons: { type: 'array', required: true, items: { type: 'string' } },
    sources: {
      type: 'array', required: true,
      items: {
        type: 'object', additionalProperties: false,
        properties: {
          factId: { type: 'string', required: true },
          sourceFile: { type: 'string', required: true },
          sourceVersion: { type: 'string', required: true },
          acquisition: {
            type: 'string', required: true,
            enum: ['mechanical-transcription', 'official-notice', 'maintained-yaml', 'code-declaration'],
          },
          reviewStatus: { type: 'string', required: true, enum: ['unreviewed', 'reviewed', 'withdrawn', 'invalid'] },
          maintenanceStatus: {
            type: 'string', required: true,
            enum: LEGAL_ASSET_MAINTENANCE_STATUS_VALUES,
          },
          nextReviewOn: { required: true, oneOf: [{ type: 'string' }, { type: 'null' }] },
        },
      },
    },
    hostGeneration: { type: 'number' },
    maintenanceSources: LEGAL_ASSET_MAINTENANCE_SOURCES_SCHEMA,
    presentation: { ...PROOF_PRESENTATION_SCHEMA, required: true },
  },
} as const
