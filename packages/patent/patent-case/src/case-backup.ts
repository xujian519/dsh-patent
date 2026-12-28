import { randomBytes } from 'node:crypto'
import { lstat, mkdir, readdir, readFile, realpath } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { z } from 'zod'
import { isEEXIST, isENOENT } from '@deepseek-ai/dsh-value'
import { canonicalDigest, canonicalizeJson, contentDigest, parseCaseJson } from './canonical-json.ts'
import { PatentCaseProtocolError } from './error.ts'
import { DEFAULT_CASE_PACKAGE_LIMITS, type CasePackageLimits } from './config.ts'
import { casePackageSourceDigest } from './local-case-catalog.ts'
import { LocalCasePackage, type CasePackageSnapshot } from './local-case-store.ts'
import { publishImmutableFile } from './immutable-file.ts'
import { projectPatentCase } from './projection.ts'
import { brandedId, digestSchema } from './schema-helpers.ts'
import type { CaseRecord, Digest, MatterId } from './types.ts'
import { validateRecord } from './validate.ts'

const BOOTSTRAP_PATH = /^bootstrap\/([0-9a-f]{64})\.json$/
const COMMIT_PATH = /^commits\/([0-9a-f]{64})\.json$/
const RECORD_PATH = /^records\/([A-Za-z0-9._-]+)\/([0-9a-f]{64})\.json$/
const OBJECT_PATH = /^objects\/sha256\/([0-9a-f]{2})\/([0-9a-f]{62})$/
const RESTORE_TOKEN = /^[0-9a-f]{16,64}$/

/** One verified file entry in a complete case backup. */
export interface CaseBackupFile {
  readonly relativePath: string
  readonly digest: Digest
  readonly byteLength: number
}

/** Portable manifest written last in a complete case backup. */
export interface CaseBackupManifest {
  readonly schemaVersion: 1
  readonly kind: 'patent-case.backup'
  readonly matterId: MatterId
  readonly createdAt: string
  readonly sourceDigest: Digest
  readonly files: readonly CaseBackupFile[]
}

/** Result of exporting one complete case package. */
export interface CaseBackupExportResult {
  readonly backupRoot: string
  readonly manifest: CaseBackupManifest
}

/** Result of restoring a verified backup into an isolated workspace directory. */
export interface CaseBackupRestoreResult {
  readonly matterId: MatterId
  readonly sourceDigest: Digest
  readonly restoreRoot: string
}

/** Result of activating a verified backup as the local active case package. */
export interface CaseBackupActivationResult {
  readonly matterId: MatterId
  readonly workspaceRoot: string
  readonly sourceDigest: Digest
  readonly status: 'activated' | 'existing'
}

/** Verified backup manifest, package snapshot, and source digest. */
export interface VerifiedCaseBackup {
  readonly manifest: CaseBackupManifest
  readonly snapshot: CasePackageSnapshot
  readonly sourceDigest: Digest
}

/** Verified isolated copy prepared for atomic activation into the active package tree. */
export interface StagedCaseBackupActivation {
  readonly manifest: CaseBackupManifest
  readonly sourceDigest: Digest
  readonly activationRoot: string
  readonly packageRoot: string
}

const backupFileSchema: z.ZodType<CaseBackupFile> = z.object({
  relativePath: z.string().min(1),
  digest: digestSchema,
  byteLength: z.number().int().min(0),
}).strict()

const backupManifestSchema: z.ZodType<CaseBackupManifest> = z.object({
  schemaVersion: z.literal(1),
  kind: z.literal('patent-case.backup'),
  matterId: brandedId<MatterId>('matter'),
  createdAt: z.iso.datetime({ precision: 3 }),
  sourceDigest: digestSchema,
  files: z.array(backupFileSchema).min(1),
}).strict()

function incomplete(message: string, cause?: unknown): PatentCaseProtocolError {
  return new PatentCaseProtocolError('BACKUP_INCOMPLETE', message, cause === undefined ? undefined : { cause })
}

function unavailable(message: string, cause: unknown): PatentCaseProtocolError {
  return new PatentCaseProtocolError('SERVICE_UNAVAILABLE', message, { cause })
}

async function createFreshDirectory(
  path: string,
  conflictCode: 'WORKSPACE_CONFLICT' | 'RESTORE_CONFLICT',
  conflictMessage: string,
): Promise<void> {
  try {
    await mkdir(dirname(path), { recursive: true, mode: 0o700 })
    await mkdir(path, { mode: 0o700 })
  } catch (error) {
    if (isEEXIST(error)) throw new PatentCaseProtocolError(conflictCode, conflictMessage, { cause: error })
    throw unavailable('无法创建备份或恢复目录', error)
  }
}

function isWithin(root: string, candidate: string): boolean {
  const value = relative(root, candidate)
  return value === '' || (value !== '..' && !value.startsWith(`..${sep}`) && !isAbsolute(value))
}

async function nearestExistingRealPath(path: string): Promise<string> {
  let probe = resolve(path)
  for (;;) {
    try {
      return await realpath(probe)
    } catch (error) {
      if (!isENOENT(error)) throw unavailable('无法核对备份或恢复目录的真实路径', error)
      const parent = dirname(probe)
      /* v8 ignore next 3 -- 未挂载的 Windows 盘符与离线 UNC 共享根字符，POSIX 上溯必到存在的根目录。 */
      if (parent === probe) {
        throw unavailable(`上溯到文件系统根（${probe}）后仍未找到备份或恢复目录的真实路径`, error)
      }
      probe = parent
    }
  }
}

async function assertOutsidePackageTrees(destination: string, protectedRoots: readonly string[]): Promise<void> {
  const target = resolve(destination)
  const realTarget = await nearestExistingRealPath(target)
  for (const root of new Set(protectedRoots.map(path => resolve(path)))) {
    if (isWithin(root, target)) {
      throw new PatentCaseProtocolError('WORKSPACE_CONFLICT', `备份目标不能位于案件包目录内：${root}`)
    }
    let realRoot: string
    try {
      realRoot = await realpath(root)
    } catch (error) {
      if (isENOENT(error)) continue
      throw unavailable('无法核对受保护案件包目录', error)
    }
    if (isWithin(realRoot, realTarget)) {
      throw new PatentCaseProtocolError('WORKSPACE_CONFLICT', `备份目标经符号链接指向案件包目录内：${root}`)
    }
  }
}

/**
 * Verify that fixed child directories below an authorized workspace are real directories.
 * @param workspaceRoot - Authorized workspace root.
 * @param segments - Relative directory names from the workspace root.
 * @returns Absolute workspace root after every existing segment passes the check.
 */
export async function assertCaseWorkspaceSubdirectory(
  workspaceRoot: string,
  segments: readonly string[],
): Promise<string> {
  const root = resolve(workspaceRoot)
  let current = root
  for (const segment of segments) {
    current = join(current, segment)
    try {
      const stat = await lstat(current)
      if (stat.isSymbolicLink()) {
        throw new PatentCaseProtocolError('AUTHORIZATION_DENIED', `隔离路径不能经过符号链接：${current}`)
      }
      if (!stat.isDirectory()) {
        throw new PatentCaseProtocolError('WORKSPACE_CONFLICT', `隔离父路径不是目录：${current}`)
      }
    } catch (error) {
      if (error instanceof PatentCaseProtocolError) throw error
      if (isENOENT(error)) break
      throw unavailable('无法核对隔离目录', error)
    }
  }
  return root
}

function decodeRecord(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch (error) {
    throw incomplete('备份中的记录文件不是有效 UTF-8', error)
  }
}

function recordFile(relativePath: string): {
  readonly expectedKind: string
  readonly digest: Digest
} | undefined {
  const bootstrap = BOOTSTRAP_PATH.exec(relativePath)
  if (bootstrap !== null) return { expectedKind: 'case.bootstrap', digest: `sha256:${bootstrap[1]}` as Digest }
  const commit = COMMIT_PATH.exec(relativePath)
  if (commit !== null) return { expectedKind: 'case.commit', digest: `sha256:${commit[1]}` as Digest }
  const record = RECORD_PATH.exec(relativePath)
  if (record !== null) return { expectedKind: record[1] as string, digest: `sha256:${record[2]}` as Digest }
  return undefined
}

function objectFile(relativePath: string): Digest | undefined {
  const match = OBJECT_PATH.exec(relativePath)
  return match === null ? undefined : `sha256:${match[1]}${match[2]}` as Digest
}

interface ParsedBackupRecord {
  readonly id: Digest
  readonly record: CaseRecord
}

interface ReferenceCheck {
  readonly source: Digest
  readonly label: string
  readonly id: string
  readonly known: ReadonlySet<string>
}

function assertCompleteReferences(matterId: MatterId, entries: readonly ParsedBackupRecord[]): void {
  const recordIds = new Set<string>(entries.map(entry => entry.id))
  const resourceIds = new Set<string>()
  const revisionIds = new Set<string>()
  const candidateIds = new Set<string>()
  const decisionIds = new Set<string>()
  const restrictionIds = new Set<string>()
  const commitIds = new Set<string>()
  for (const { id, record } of entries) {
    switch (record.kind) {
      case 'case.bootstrap':
        if (record.body.matterId !== matterId) {
          throw incomplete(`备份记录 ${id} 属于另一 Matter ${record.body.matterId}`)
        }
        break
      case 'case.resource': resourceIds.add(record.body.resourceId); break
      case 'case.revision': revisionIds.add(record.body.revisionId); break
      case 'case.candidate': candidateIds.add(record.body.candidateId); break
      case 'case.decision': decisionIds.add(record.body.decisionId); break
      case 'case.restriction': restrictionIds.add(id); break
      case 'case.commit': commitIds.add(id); break
      default: break
    }
  }
  const checks: ReferenceCheck[] = []
  const require = (source: Digest, label: string, ids: readonly string[], known: ReadonlySet<string>): void => {
    for (const id of ids) checks.push({ source, label, id, known })
  }
  for (const { id, record } of entries) {
    switch (record.kind) {
      case 'case.revision':
        require(id, '父版本', record.body.parentRevisionIds, revisionIds)
        require(id, '配套记录', record.body.domainRecordIds, recordIds)
        break
      case 'case.candidate':
        for (const target of record.body.targets) {
          checks.push({ source: id, label: '目标资源', id: target.resourceId, known: resourceIds })
          if (target.baseRevisionId !== null) {
            checks.push({ source: id, label: '目标基准版本', id: target.baseRevisionId, known: revisionIds })
          }
        }
        require(id, '配套记录', record.body.domainRecordIds, recordIds)
        break
      case 'case.decision':
        require(id, '候选', record.body.candidateIds, candidateIds)
        require(id, '基准决定', record.body.baseDecisionIds, decisionIds)
        require(id, '选择版本', record.body.selectedRevisionIds, revisionIds)
        require(id, '拒绝版本', record.body.rejectedRevisionIds ?? [], revisionIds)
        break
      case 'case.validation':
        for (const ref of record.body.integration?.revisionRefs ?? []) {
          checks.push({ source: id, label: '整合资源', id: ref.resourceId, known: resourceIds })
          checks.push({ source: id, label: '整合版本', id: ref.revisionId, known: revisionIds })
        }
        break
      case 'case.restriction':
        require(id, '父限制', record.body.parentRestrictionIds, restrictionIds)
        break
      case 'case.commit':
        require(id, '父提交', record.body.parentCommitIds, commitIds)
        for (const ref of record.body.revisions) {
          checks.push({ source: id, label: '提交资源', id: ref.resourceId, known: resourceIds })
          checks.push({ source: id, label: '提交版本', id: ref.revisionId, known: revisionIds })
        }
        require(id, '引用记录', record.body.recordRefs, recordIds)
        break
      default: break
    }
  }
  for (const check of checks) {
    if (!check.known.has(check.id)) {
      throw incomplete(`备份记录 ${check.source} 引用的${check.label} ${check.id} 不存在`)
    }
  }
}

/**
 * Verify that one observed package snapshot has no gaps, unexpected entries, or unready commits.
 * @param snapshot - Package files observed from immutable storage.
 * @returns Exact file manifest entries and semantic source digest.
 */
export function validateCasePackageCompleteness(snapshot: CasePackageSnapshot): {
  readonly sourceDigest: Digest
  readonly files: readonly CaseBackupFile[]
} {
  if (snapshot.unexpectedEntries.length > 0) {
    throw incomplete('案件包包含非预期条目，不能形成完整备份')
  }
  const records = []
  const parsedRecords: ParsedBackupRecord[] = []
  const capabilities = new Set<string>()
  const clearedContents = new Set<Digest>()
  const storedObjects = new Map<Digest, Digest>()
  for (const file of snapshot.files) {
    const recordPath = recordFile(file.relativePath)
    if (recordPath !== undefined) {
      const text = decodeRecord(file.bytes)
      let record: CaseRecord
      try {
        record = validateRecord(parseCaseJson(text))
      } catch (error) {
        throw incomplete(`备份记录 ${file.relativePath} 无效`, error)
      }
      if (record.kind !== recordPath.expectedKind || canonicalDigest(record) !== recordPath.digest) {
        throw incomplete(`备份记录 ${file.relativePath} 的路径、类型或摘要不匹配`)
      }
      parsedRecords.push({ id: recordPath.digest, record })
      for (const capability of record.requires ?? []) capabilities.add(capability)
      if (record.kind === 'case.clearing') {
        for (const digest of record.body.objectDigests) clearedContents.add(digest)
      }
      records.push({ id: recordPath.digest, text })
      continue
    }
    const objectDigest = objectFile(file.relativePath)
    if (objectDigest === undefined) throw incomplete(`备份包含无法识别的文件：${file.relativePath}`)
    storedObjects.set(objectDigest, contentDigest(file.bytes))
  }
  assertCompleteReferences(snapshot.matterId, parsedRecords)
  const contents = snapshot.files.flatMap((file) => {
    const digest = objectFile(file.relativePath)
    return digest === undefined ? [] : [{ digest, bytes: file.bytes }]
  })
  for (const [claimed, actual] of storedObjects) {
    if (claimed !== actual && !clearedContents.has(claimed)) {
      throw incomplete(`备份对象 ${claimed} 与内容摘要不一致`)
    }
  }
  const projection = projectPatentCase({ records, contents, capabilities: [...capabilities] })
  if (projection.contents.some(content => content.status === 'waiting' || content.status === 'corrupt')) {
    throw incomplete('备份缺少必需对象或对象损坏')
  }
  if (projection.commits.some(commit => commit.status !== 'ready')) {
    throw incomplete('备份中存在未就绪或依赖缺失的提交')
  }
  return {
    sourceDigest: casePackageSourceDigest(snapshot),
    files: snapshot.files.map(file => ({
      relativePath: file.relativePath,
      digest: contentDigest(file.bytes),
      byteLength: file.bytes.byteLength,
    })),
  }
}

function sameBackupFiles(manifestFiles: readonly CaseBackupFile[], actualFiles: readonly CaseBackupFile[]): boolean {
  if (manifestFiles.length !== actualFiles.length) return false
  const actualByPath = new Map(actualFiles.map(file => [file.relativePath, file]))
  const seen = new Set<string>()
  for (const entry of manifestFiles) {
    if (seen.has(entry.relativePath)) return false
    seen.add(entry.relativePath)
    const actual = actualByPath.get(entry.relativePath)
    if (actual === undefined || actual.digest !== entry.digest || actual.byteLength !== entry.byteLength) return false
  }
  return true
}

async function readManifest(backupRoot: string): Promise<CaseBackupManifest> {
  try {
    const entries = await readdir(backupRoot, { withFileTypes: true })
    const names = entries.map(entry => entry.name).sort()
    if (names.length !== 2 || names[0] !== 'manifest.json' || names[1] !== 'package'
      || !entries.find(entry => entry.name === 'manifest.json')?.isFile()
      || !entries.find(entry => entry.name === 'package')?.isDirectory()) {
      throw incomplete('备份目录必须只包含 manifest.json 和 package/')
    }
    const text = await readFile(join(backupRoot, 'manifest.json'), 'utf8')
    const parsed = backupManifestSchema.safeParse(parseCaseJson(text))
    if (!parsed.success) throw incomplete('备份清单格式无效', parsed.error)
    return parsed.data
  } catch (error) {
    throw incomplete('备份清单无法读取或格式无效', error)
  }
}

/**
 * Write a verified snapshot and manifest into a fresh backup or restore directory.
 * @param root - New directory receiving `package/` and `manifest.json`.
 * @param files - Verified package files to copy without replacement.
 * @param manifest - Manifest written last as the completion marker.
 * @returns Resolution after all files and the manifest are durable.
 */
export async function writeCaseBackupTree(
  root: string,
  files: CasePackageSnapshot['files'],
  manifest: CaseBackupManifest,
): Promise<void> {
  for (const file of files) {
    const target = join(root, 'package', ...file.relativePath.split('/'))
    await writeBackupFile(target, file.bytes, dirname(target), `备份文件路径冲突：${file.relativePath}`)
  }
  await writeBackupFile(join(root, 'manifest.json'), canonicalizeJson(manifest), root, '备份清单路径已存在')
}

async function writeBackupFile(path: string, bytes: string | Uint8Array, stagingDir: string, conflictMessage: string): Promise<void> {
  let written: boolean
  try {
    written = await publishImmutableFile(path, bytes, stagingDir)
  } catch (error) {
    throw unavailable('无法写入完整备份文件', error)
  }
  if (!written) throw incomplete(conflictMessage)
}

/**
 * Export one verified package into a new self-contained backup directory.
 * @param snapshot - Exact package snapshot read from the immutable source package.
 * @param sourcePackageRoot - Source package root, which the destination must not overlap.
 * @param destinationDirectory - New directory that receives the backup; it must not exist.
 * @param protectedPackageRoots - Additional package trees the destination must not enter.
 * @returns Backup location and complete manifest.
 */
export async function exportCaseBackup(
  snapshot: CasePackageSnapshot,
  sourcePackageRoot: string,
  destinationDirectory: string,
  protectedPackageRoots: readonly string[] = [],
): Promise<CaseBackupExportResult> {
  if (destinationDirectory.trim().length === 0) {
    throw new PatentCaseProtocolError('RECORD_INVALID', '备份目标目录不能为空')
  }
  const destination = resolve(destinationDirectory)
  await assertOutsidePackageTrees(destination, [sourcePackageRoot, ...protectedPackageRoots])
  const verified = validateCasePackageCompleteness(snapshot)
  const manifest: CaseBackupManifest = {
    schemaVersion: 1,
    kind: 'patent-case.backup',
    matterId: snapshot.matterId,
    createdAt: new Date().toISOString(),
    sourceDigest: verified.sourceDigest,
    files: verified.files,
  }
  await createFreshDirectory(destination, 'WORKSPACE_CONFLICT', `备份目标已存在：${destination}`)
  await writeCaseBackupTree(destination, snapshot.files, manifest)
  return { backupRoot: destination, manifest }
}

/**
 * Verify a backup directory and reconstruct its complete immutable package snapshot.
 * @param backupRoot - Directory containing `manifest.json` and `package/`.
 * @param limits - Package snapshot byte and entry budgets applied while reading.
 * @returns Verified backup data, manifest, and package snapshot.
 */
export async function verifyCaseBackup(
  backupRoot: string,
  limits: CasePackageLimits = DEFAULT_CASE_PACKAGE_LIMITS,
): Promise<VerifiedCaseBackup> {
  const resolved = resolve(backupRoot)
  const manifest = await readManifest(resolved)
  let snapshot: CasePackageSnapshot
  try {
    snapshot = await new LocalCasePackage(
      manifest.matterId,
      join(resolved, 'package'),
      join(resolved, '.staging'),
      undefined,
      undefined,
      limits,
    ).read()
  } catch (error) {
    throw incomplete('备份案件包无法读取或格式无效', error)
  }
  const verified = validateCasePackageCompleteness(snapshot)
  if (verified.sourceDigest !== manifest.sourceDigest
    || !sameBackupFiles(manifest.files, verified.files)) {
    throw incomplete('备份清单与案件包内容不一致')
  }
  return { manifest, snapshot, sourceDigest: verified.sourceDigest }
}

/**
 * Restore a verified backup into a new isolated directory under the authorized workspace.
 * @param backupRoot - Backup directory to verify before copying.
 * @param workspaceRoot - Authorized workspace that receives the isolated restore.
 * @param restoreToken - Optional lowercase hex suffix for the isolated restore directory.
 * @param limits - Package snapshot byte and entry budgets applied while verifying.
 * @returns Matter identity, source digest, and isolated restore directory.
 */
export async function restoreCaseBackup(
  backupRoot: string,
  workspaceRoot: string,
  restoreToken = randomBytes(16).toString('hex'),
  limits: CasePackageLimits = DEFAULT_CASE_PACKAGE_LIMITS,
): Promise<CaseBackupRestoreResult> {
  if (!RESTORE_TOKEN.test(restoreToken)) {
    throw new PatentCaseProtocolError('RECORD_INVALID', '隔离恢复目录标识必须为 16 至 64 位小写十六进制')
  }
  const verified: VerifiedCaseBackup = await verifyCaseBackup(backupRoot, limits)
  const restoresRoot = join(resolve(workspaceRoot), '_patent-case', 'restores')
  await assertCaseWorkspaceSubdirectory(workspaceRoot, ['_patent-case', 'restores'])
  const restoreRoot = join(restoresRoot, `${verified.manifest.matterId}-${restoreToken}`)
  await createFreshDirectory(restoreRoot, 'RESTORE_CONFLICT', `恢复目录已存在：${restoreRoot}`)
  await writeCaseBackupTree(restoreRoot, verified.snapshot.files, verified.manifest)
  return { matterId: verified.manifest.matterId, sourceDigest: verified.sourceDigest, restoreRoot }
}

/**
 * Verify a backup and write a fresh isolated copy prepared for atomic activation.
 * @param verified - Backup manifest, snapshot, and digest already verified by the caller.
 * @param workspaceRoot - Authorized workspace receiving `_patent-case/restores/...`.
 * @returns Verified isolated paths and source digest ready to move into the active package tree.
 */
export async function stageVerifiedCaseBackupActivation(
  verified: VerifiedCaseBackup,
  workspaceRoot: string,
): Promise<StagedCaseBackupActivation> {
  const root = await assertCaseWorkspaceSubdirectory(workspaceRoot, ['_patent-case', 'restores'])
  const restoresRoot = join(root, '_patent-case', 'restores')
  const activationRoot = join(restoresRoot, `${verified.manifest.matterId}-${randomBytes(16).toString('hex')}`)
  await createFreshDirectory(activationRoot, 'RESTORE_CONFLICT', `恢复目录已存在：${activationRoot}`)
  await writeCaseBackupTree(activationRoot, verified.snapshot.files, verified.manifest)
  const staged = await verifyCaseBackup(activationRoot)
  return {
    manifest: staged.manifest,
    sourceDigest: staged.sourceDigest,
    activationRoot,
    packageRoot: join(activationRoot, 'package'),
  }
}
