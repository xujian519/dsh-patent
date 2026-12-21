import { randomBytes } from 'node:crypto'
import { lstat, mkdir, rename, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { brandString } from '@deepseek-ai/dsh-brand'
import { isENOENT } from '@deepseek-ai/dsh-value'
import { canonicalDigest, canonicalizeJson, parseCaseJson } from './canonical-json.ts'
import {
  assertCaseWorkspaceSubdirectory,
  exportCaseBackup,
  validateCasePackageCompleteness,
  verifyCaseBackup,
  writeCaseBackupTree,
  type CaseBackupExportResult,
  type CaseBackupManifest,
  type VerifiedCaseBackup,
} from './case-backup.ts'
import {
  activateVerifiedCasePackageUnderLock,
  type CaseActivationDependencies,
} from './case-activation.ts'
import { CaseInitializationLock } from './case-lock.ts'
import { PatentCaseProtocolError } from './error.ts'
import { recordDigest } from './identifiers.ts'
import {
  type CasePackageReadOptions,
  type CasePackageFile,
  type CasePackageSnapshot,
  LocalCasePackageStore,
} from './local-case-store.ts'
import { projectPatentCase } from './projection.ts'
import type {
  BootstrapBody,
  CaseRecord,
  Digest,
  MatterId,
  OperationId,
  PatentCaseProjection,
  RecordEnvelope,
  RecordProducer,
} from './types.ts'
import { validateRecord } from './validate.ts'

const MATTER_ID = /^matter_[0-9a-f]{32}$/
const encoder = new TextEncoder()

/** Read-only identity and projection of one complete exchange package. */
export interface CaseExchangeInspection {
  readonly manifest: CaseBackupManifest
  readonly sourceDigest: Digest
  readonly projection: PatentCaseProjection
}

/** Receiving an exchange as the same case, including an already-identical active package. */
export interface CaseExchangeReceivedResult {
  readonly status: 'received' | 'existing'
  readonly matterId: MatterId
  readonly workspaceRoot: string
  readonly sourceDigest: Digest
  readonly bootstrapIds: readonly Digest[]
}

/** An untouched complete package placed in the workspace's isolated pending-review area. */
export interface CaseExchangeQuarantinedResult {
  readonly status: 'quarantined'
  readonly matterId: MatterId
  readonly sourceDigest: Digest
  readonly reviewRoot: string
}

/** Result of importing a complete exchange package under its original matter identity. */
export type ReceiveCaseExchangeResult = CaseExchangeReceivedResult | CaseExchangeQuarantinedResult

/** Local identity used to initialize an explicitly requested independent case. */
export interface CaseExchangeIndependentOrigin {
  readonly matterId: MatterId
  readonly operationId: OperationId
  readonly producer: RecordProducer
}

/** Result of copying an exchange into a distinct writable case identity. */
export interface CreateIndependentCaseFromExchangeResult {
  readonly status: 'created' | 'existing'
  readonly matterId: MatterId
  readonly sourceMatterId: MatterId
  readonly sourceDigest: Digest
  readonly workspaceRoot: string
  readonly bootstrapId: Digest
}

function unavailable(message: string, cause: unknown): PatentCaseProtocolError {
  return new PatentCaseProtocolError('SERVICE_UNAVAILABLE', message, { cause })
}

function restoreConflict(message: string): PatentCaseProtocolError {
  return new PatentCaseProtocolError('RESTORE_CONFLICT', message)
}

function projectExchange(snapshot: CasePackageSnapshot, options: CasePackageReadOptions): PatentCaseProjection {
  return projectPatentCase({
    records: snapshot.records,
    contents: snapshot.contents,
    capabilities: [...(options.capabilities ?? [])],
  })
}

function assertExchangeSupported(snapshot: CasePackageSnapshot, options: CasePackageReadOptions): {
  readonly projection: PatentCaseProjection
  readonly bootstrapIds: readonly Digest[]
} {
  const projection = projectExchange(snapshot, options)
  const unsupported = projection.records.find(item => item.status === 'unsupported')
  if (unsupported !== undefined) {
    throw new PatentCaseProtocolError('FORMAT_UNSUPPORTED', unsupported.message)
  }
  const security = projection.securityIssues[0]
  if (security !== undefined) {
    throw new PatentCaseProtocolError(security.code, security.message)
  }
  const bootstrapIds = projection.records.flatMap((item) => {
    if (item.status !== 'valid' || item.record.kind !== 'case.bootstrap') return []
    return [recordDigest(item.record)]
  })
  if (bootstrapIds.length === 0) {
    throw new PatentCaseProtocolError('BACKUP_INCOMPLETE', '完整交换包缺少有效初始化记录')
  }
  return { projection, bootstrapIds }
}

/**
 * Verify one complete exchange package and report its source records without modifying any case.
 * @param exchangeRoot - Exchange directory containing `manifest.json` and `package/`.
 * @param options - Read capabilities used to project the observed records.
 * @returns Verified manifest, semantic source digest, and deterministic projection.
 */
export async function inspectCaseExchange(
  exchangeRoot: string,
  options: CasePackageReadOptions = {},
): Promise<CaseExchangeInspection> {
  const verified = await verifyCaseBackup(exchangeRoot)
  return {
    manifest: verified.manifest,
    sourceDigest: verified.sourceDigest,
    projection: projectExchange(verified.snapshot, options),
  }
}

/**
 * Export a verified exchange or pending-review copy into a new directory without activating it.
 * @param exchangeRoot - Exchange or pending-review directory to verify before copying.
 * @param destinationDirectory - New directory receiving the complete package; it must not exist.
 * @param protectedPackageRoots - Case-package directory trees the destination must stay outside.
 * @returns New export root and manifest written last.
 */
export async function exportCaseExchange(
  exchangeRoot: string,
  destinationDirectory: string,
  protectedPackageRoots: readonly string[] = [],
): Promise<CaseBackupExportResult> {
  const source = resolve(exchangeRoot)
  const verified = await verifyCaseBackup(source)
  return exportCaseBackup(
    verified.snapshot,
    source,
    destinationDirectory,
    protectedPackageRoots,
  )
}

async function reviewDirectoryState(path: string, sourceDigest: Digest): Promise<'missing' | 'same' | 'conflict'> {
  let stat: Awaited<ReturnType<typeof lstat>>
  try {
    stat = await lstat(path)
  } catch (error) {
    if (isENOENT(error)) return 'missing'
    throw unavailable('无法检查交换待核对目录', error)
  }
  if (!stat.isDirectory()) return 'conflict'
  try {
    const existing = await verifyCaseBackup(path)
    return existing.sourceDigest === sourceDigest ? 'same' : 'conflict'
  } catch (_invalidReviewCopy) {
    // An occupied review path is never overwritten or treated as a verified exchange.
    return 'conflict'
  }
}

async function cleanupReviewTemporary(path: string): Promise<void> {
  try {
    await rm(path, { recursive: true, force: true })
  } catch (error) {
    // The final review directory is published independently; only a hidden temporary remains.
    /* v8 ignore next -- Cleanup failure does not affect the verified review copy. */
    void error
  }
}

async function quarantineVerifiedExchange(verified: VerifiedCaseBackup, workspaceRoot: string): Promise<string> {
  const root = await assertCaseWorkspaceSubdirectory(workspaceRoot, ['_patent-case', 'exchanges'])
  const exchangesRoot = join(root, '_patent-case', 'exchanges')
  try {
    await mkdir(exchangesRoot, { recursive: true, mode: 0o700 })
  } catch (error) {
    throw unavailable('无法准备交换待核对目录', error)
  }
  const token = verified.sourceDigest.slice('sha256:'.length)
  const reviewRoot = join(exchangesRoot, `${verified.manifest.matterId}-${token}`)
  const current = await reviewDirectoryState(reviewRoot, verified.sourceDigest)
  if (current === 'same') return reviewRoot
  if (current === 'conflict') {
    throw restoreConflict(`交换待核对位置已被另一内容占用：${reviewRoot}`)
  }
  const temporaryRoot = join(
    exchangesRoot,
    `.staging-${verified.manifest.matterId}-${randomBytes(8).toString('hex')}`,
  )
  try {
    await mkdir(temporaryRoot, { mode: 0o700 })
  } catch (error) {
    throw unavailable('无法创建交换待核对暂存目录', error)
  }
  try {
    await writeCaseBackupTree(temporaryRoot, verified.snapshot.files, verified.manifest)
    await verifyCaseBackup(temporaryRoot)
    try {
      await rename(temporaryRoot, reviewRoot)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null)?.code
      if (code === 'EEXIST' || code === 'ENOTEMPTY') {
        const raced = await reviewDirectoryState(reviewRoot, verified.sourceDigest)
        if (raced === 'same') {
          return reviewRoot
        }
        throw restoreConflict(`交换待核对位置在写入期间被占用：${reviewRoot}`)
      }
      throw unavailable('无法发布交换待核对目录', error)
    }
    return reviewRoot
  } finally {
    await cleanupReviewTemporary(temporaryRoot)
  }
}

/**
 * Receive a complete exchange under its original MatterId and establish local workspace authority.
 * @param exchangeRoot - Complete exchange directory to verify and receive.
 * @param workspaceRoot - Authorized local workspace receiving the active case or pending review.
 * @param dependencies - Device-local root and workspace anchor store owned by the host runtime.
 * @param options - Record capabilities supported by the receiving host.
 * @returns Activated, identical-existing, or isolated pending-review outcome.
 * @remarks A same-Matter package already present on this device is never overwritten or merged.
 */
export async function receiveCaseExchange(
  exchangeRoot: string,
  workspaceRoot: string,
  dependencies: CaseActivationDependencies,
  options: CasePackageReadOptions = {},
): Promise<ReceiveCaseExchangeResult> {
  const initial = await verifyCaseBackup(exchangeRoot)
  const matterId = initial.manifest.matterId
  const lock = await CaseInitializationLock.acquire(dependencies.deviceRoot, matterId)
  try {
    const verified = await verifyCaseBackup(exchangeRoot)
    /* v8 ignore next 3 -- External replacement of the same source path can switch its matter. */
    if (verified.manifest.matterId !== matterId) {
      throw new PatentCaseProtocolError('BACKUP_INCOMPLETE', '交换包在核对期间更换了 Matter，拒绝接收')
    }
    const supported = assertExchangeSupported(verified.snapshot, options)
    const placement = await activateVerifiedCasePackageUnderLock(
      verified,
      workspaceRoot,
      dependencies,
      'report',
    )
    if (placement.status !== 'conflict') {
      return {
        status: placement.status === 'activated' ? 'received' : 'existing',
        matterId,
        workspaceRoot: placement.workspaceRoot,
        sourceDigest: placement.sourceDigest,
        bootstrapIds: supported.bootstrapIds,
      }
    }
    return {
      status: 'quarantined',
      matterId,
      sourceDigest: verified.sourceDigest,
      reviewRoot: await quarantineVerifiedExchange(verified, workspaceRoot),
    }
  } finally {
    await lock.release()
  }
}

function independentSnapshot(
  verified: VerifiedCaseBackup,
  origin: CaseExchangeIndependentOrigin,
): { readonly snapshot: CasePackageSnapshot; readonly bootstrapId: Digest } {
  const bootstrapIds = new Set<Digest>()
  const commits: Array<Extract<CaseRecord, { readonly kind: 'case.commit' }>> = []
  for (const entry of verified.snapshot.records) {
    const record = validateRecord(parseCaseJson(entry.text))
    if (record.kind === 'case.bootstrap') bootstrapIds.add(entry.id as Digest)
    if (record.kind === 'case.commit') commits.push(record)
  }
  for (const commit of commits) {
    if (commit.body.recordRefs.some(id => bootstrapIds.has(id))) {
      throw new PatentCaseProtocolError(
        'RECORD_INVALID',
        '现有提交直接引用原案件初始化记录，不能安全转换为新 MatterId',
      )
    }
  }
  const bootstrap: RecordEnvelope<'case.bootstrap', BootstrapBody> = {
    schemaVersion: 1,
    kind: 'case.bootstrap',
    createdAt: new Date().toISOString(),
    producer: origin.producer,
    body: {
      matterId: origin.matterId,
      source: {
        kind: 'imported',
        sourceMatterId: verified.manifest.matterId,
        evidenceDigests: [verified.sourceDigest],
      },
      operationId: origin.operationId,
    },
  }
  const bootstrapId = canonicalDigest(bootstrap)
  const bootstrapText = canonicalizeJson(bootstrap)
  const files: CasePackageFile[] = []
  const records = verified.snapshot.records
    .filter(entry => !bootstrapIds.has(entry.id as Digest))
    .map(entry => ({ ...entry }))
  for (const file of verified.snapshot.files) {
    if (file.relativePath.startsWith('bootstrap/')) continue
    files.push({ relativePath: file.relativePath, bytes: file.bytes })
  }
  files.push({
    relativePath: `bootstrap/${bootstrapId.slice('sha256:'.length)}.json`,
    bytes: encoder.encode(bootstrapText),
  })
  records.push({ id: bootstrapId, text: bootstrapText })
  files.sort((left, right) => left.relativePath.localeCompare(right.relativePath))
  records.sort((left, right) => left.id.localeCompare(right.id))
  const snapshot: CasePackageSnapshot = {
    matterId: origin.matterId,
    records,
    contents: verified.snapshot.contents,
    files,
    unexpectedEntries: [],
  }
  return { snapshot, bootstrapId }
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  return left.byteLength === right.byteLength && left.every((value, index) => value === right[index])
}

async function replayExistingIndependentCase(
  verified: VerifiedCaseBackup,
  workspaceRoot: string,
  origin: CaseExchangeIndependentOrigin,
  dependencies: CaseActivationDependencies,
  options: CasePackageReadOptions,
): Promise<CreateIndependentCaseFromExchangeResult | undefined> {
  const store = new LocalCasePackageStore(workspaceRoot, dependencies.deviceRoot)
  const pkg = store.open(origin.matterId)
  let snapshot: CasePackageSnapshot
  try {
    snapshot = await pkg.read()
  } catch (error) {
    if (error instanceof PatentCaseProtocolError && error.code === 'REFERENCE_MISSING') return undefined
    // The activation path classifies an occupied but unreadable destination as a conflict.
    return undefined
  }
  const actual = projectExchange(snapshot, options)
  const source = projectExchange(verified.snapshot, options)
  if (snapshot.unexpectedEntries.length > 0
    || actual.records.some(item => item.status !== 'valid')
    || actual.securityIssues.length > 0) return undefined
  const bootstraps = actual.records.filter((item): item is Extract<typeof item, { status: 'valid' }> =>
    item.status === 'valid' && item.record.kind === 'case.bootstrap')
  const bootstrap = bootstraps[0]
  if (bootstraps.length !== 1 || bootstrap?.record.kind !== 'case.bootstrap') return undefined
  const body = bootstrap.record.body
  if (body.matterId !== origin.matterId
    || body.operationId !== origin.operationId
    || body.source.kind !== 'imported'
    || body.source.sourceMatterId !== verified.manifest.matterId
    || !body.source.evidenceDigests?.includes(verified.sourceDigest)
    || canonicalizeJson(bootstrap.record.producer) !== canonicalizeJson(origin.producer)) return undefined

  const sourceRecords = source.records
    .filter(item => item.status === 'valid' && item.record.kind !== 'case.bootstrap')
    .map(item => item.status === 'valid' ? `${item.id}\u0000${canonicalizeJson(item.record)}` : '')
    .sort()
  const actualRecords = actual.records
    .filter(item => item.status === 'valid' && item.record.kind !== 'case.bootstrap')
    .map(item => item.status === 'valid' ? `${item.id}\u0000${canonicalizeJson(item.record)}` : '')
    .sort()
  if (sourceRecords.length !== actualRecords.length
    || sourceRecords.some((value, index) => value !== actualRecords[index])
    || verified.snapshot.contents.length !== snapshot.contents.length
    || verified.snapshot.contents.some((item, index) => {
      const other = snapshot.contents[index]
      return other === undefined || other.digest !== item.digest || !sameBytes(other.bytes, item.bytes)
    })) return undefined

  const sourceFiles = verified.snapshot.files.filter(file => !file.relativePath.startsWith('bootstrap/'))
  const actualFiles = snapshot.files.filter(file => !file.relativePath.startsWith('bootstrap/'))
  if (sourceFiles.length !== actualFiles.length
    || sourceFiles.some((file, index) => {
      const other = actualFiles[index]
      return other === undefined || other.relativePath !== file.relativePath || !sameBytes(other.bytes, file.bytes)
    })) return undefined
  const bootstrapFile = snapshot.files.find(file => file.relativePath.startsWith('bootstrap/'))
  if (snapshot.files.filter(file => file.relativePath.startsWith('bootstrap/')).length !== 1
    || bootstrapFile?.relativePath !== `bootstrap/${bootstrap.id.slice('sha256:'.length)}.json`
    || new TextDecoder().decode(bootstrapFile.bytes) !== canonicalizeJson(bootstrap.record)) return undefined

  const anchored = await dependencies.anchors.bind(origin.matterId, workspaceRoot, 'write')
  return {
    status: 'existing',
    matterId: origin.matterId,
    sourceMatterId: verified.manifest.matterId,
    sourceDigest: verified.sourceDigest,
    workspaceRoot: anchored,
    bootstrapId: brandString<Digest>(bootstrap.id),
  }
}

/**
 * Copy a complete exchange into a new independently writable MatterId with explicit source attribution.
 * @param exchangeRoot - Complete exchange or isolated pending-review directory to copy.
 * @param workspaceRoot - Authorized local workspace receiving the new active case.
 * @param origin - Fresh matter, operation, and locally attributed producer for the new bootstrap.
 * @param dependencies - Device-local root and workspace anchor store owned by the host runtime.
 * @param options - Record capabilities supported by the receiving host.
 * @returns New case identity, source identity and version digest, workspace, and new bootstrap.
 */
export async function createIndependentCaseFromExchange(
  exchangeRoot: string,
  workspaceRoot: string,
  origin: CaseExchangeIndependentOrigin,
  dependencies: CaseActivationDependencies,
  options: CasePackageReadOptions = {},
): Promise<CreateIndependentCaseFromExchangeResult> {
  if (!MATTER_ID.test(origin.matterId)) {
    throw new PatentCaseProtocolError('RECORD_INVALID', '独立案件编号不是有效的 MatterId')
  }
  const initial = await verifyCaseBackup(exchangeRoot)
  if (initial.manifest.matterId === origin.matterId) {
    throw new PatentCaseProtocolError('RECORD_INVALID', '另建独立案件必须使用不同于原案件的 MatterId')
  }
  const lock = await CaseInitializationLock.acquire(dependencies.deviceRoot, origin.matterId)
  try {
    const verified = await verifyCaseBackup(exchangeRoot)
    /* v8 ignore next 3 -- External replacement of the source path can switch its matter. */
    if (verified.manifest.matterId !== initial.manifest.matterId) {
      throw new PatentCaseProtocolError('BACKUP_INCOMPLETE', '交换包在核对期间更换了 Matter，拒绝另建案件')
    }
    assertExchangeSupported(verified.snapshot, options)
    const replayed = await replayExistingIndependentCase(verified, workspaceRoot, origin, dependencies, options)
    if (replayed !== undefined) return replayed
    const transformed = independentSnapshot(verified, origin)
    const completeness = validateCasePackageCompleteness(transformed.snapshot)
    const manifest: CaseBackupManifest = {
      schemaVersion: 1,
      kind: 'patent-case.backup',
      matterId: origin.matterId,
      createdAt: new Date().toISOString(),
      sourceDigest: completeness.sourceDigest,
      files: completeness.files,
    }
    const activation = await activateVerifiedCasePackageUnderLock({
      manifest,
      snapshot: transformed.snapshot,
      sourceDigest: completeness.sourceDigest,
    }, workspaceRoot, dependencies, 'throw')
    return {
      status: activation.status === 'activated' ? 'created' : 'existing',
      matterId: origin.matterId,
      sourceMatterId: verified.manifest.matterId,
      sourceDigest: verified.sourceDigest,
      workspaceRoot: activation.workspaceRoot,
      bootstrapId: transformed.bootstrapId,
    }
  } finally {
    await lock.release()
  }
}
