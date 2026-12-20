import type { Dirent } from 'node:fs'
import { lstat, readdir, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { brandString } from '@deepseek-ai/dsh-brand'
import { isENOENT } from '@deepseek-ai/dsh-value'
import { canonicalDigest, canonicalizeJson, contentDigest, parseCaseJson } from './canonical-json.ts'
import { PatentCaseProtocolError } from './error.ts'
import { publishImmutableFile } from './immutable-file.ts'
import { projectPatentCase, strongestCommitIssue } from './projection.ts'
import type {
  CasePackageFileSystem,
  CaseTransferDirectoryEntry,
  CaseTransferEntryKind,
  CaseTransferPathKind,
} from './case-transfer.ts'
import type {
  Digest,
  MatterId,
  PatentCaseProjection,
  ProjectionRecordInput,
} from './types.ts'
import { validateRecord } from './validate.ts'

const MATTER_ID = /^matter_[0-9a-f]{32}$/
const DIGEST_HEX = /^[0-9a-f]{64}$/
const OBJECT_SHARD = /^[0-9a-f]{2}$/
const OBJECT_NAME = /^[0-9a-f]{62}$/

/** Result of writing or reusing one immutable package object or record. */
export interface CasePackageWriteResult {
  readonly status: 'written' | 'existing'
  readonly digest: Digest
}

/** One digest-shaped object file read from a case package. */
export interface CasePackageContent {
  readonly digest: Digest
  readonly bytes: Uint8Array
}

/** Complete immutable files observed in one case package. */
export interface CasePackageSnapshot {
  readonly matterId: MatterId
  readonly records: readonly ProjectionRecordInput[]
  readonly contents: readonly CasePackageContent[]
  readonly files: readonly CasePackageFile[]
  readonly unexpectedEntries: readonly string[]
}

/** Raw immutable file bytes keyed by their package-relative path. */
export interface CasePackageFile {
  readonly relativePath: string
  readonly bytes: Uint8Array
}

/** Options controlling which required record capabilities the caller can understand. */
export interface CasePackageReadOptions {
  readonly capabilities?: readonly string[]
}

function assertMatterId(value: string): asserts value is MatterId {
  if (!MATTER_ID.test(value)) {
    throw new PatentCaseProtocolError('RECORD_INVALID', '案件目录名不是有效的 MatterId')
  }
}

function hexDigest(digest: Digest): string {
  return digest.slice('sha256:'.length)
}

const utf8 = new TextDecoder()

function decodeUtf8(bytes: Uint8Array): string {
  return utf8.decode(bytes)
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false
  }
  return true
}

function direntKind(entry: Dirent): CaseTransferEntryKind {
  if (entry.isFile()) return 'file'
  if (entry.isDirectory()) return 'directory'
  return 'other'
}

function isMissingPath(error: unknown): boolean {
  return isENOENT(error) || (error instanceof PatentCaseProtocolError && error.code === 'REFERENCE_MISSING')
}

function isContentWaiting(error: unknown): boolean {
  return error instanceof PatentCaseProtocolError && error.code === 'CONTENT_WAITING'
}

const NODE_CASE_FILE_SYSTEM: CasePackageFileSystem = {
  async readFile(path) {
    return readFile(path)
  },
  async readDirectory(path) {
    return (await readdir(path, { withFileTypes: true })).map(entry => ({
      name: entry.name,
      kind: direntKind(entry),
    }))
  },
  async inspectPath(path): Promise<CaseTransferPathKind> {
    try {
      const stat = await lstat(path)
      if (stat.isFile()) return 'file'
      if (stat.isDirectory()) return 'directory'
      return 'other'
    } catch (error) {
      if (isENOENT(error)) return 'missing'
      throw error
    }
  },
  publishImmutableFile(path, content, stagingDir) {
    return publishImmutableFile(path, content, stagingDir)
  },
}

/**
 * One matter directory inside a workspace. Immutable writes never replace existing files.
 */
export class LocalCasePackage {
  /** Absolute package root inside `_patent-case/packages`. */
  readonly root: string

  /**
   * @param matterId - Stable matter identity matching the package directory name.
   * @param root - Absolute package root.
   * @param stagingDir - Application-private staging outside the package tree.
   */
  constructor(
    readonly matterId: MatterId,
    root: string,
    private readonly stagingDir: string,
    private readonly files: CasePackageFileSystem = NODE_CASE_FILE_SYSTEM,
  ) {
    this.root = root
  }

  /**
   * Write exact content bytes under the case-local SHA-256 object path.
   * @param bytes - Complete object bytes.
   * @returns New or already existing exact object digest.
   */
  async putObject(bytes: Uint8Array): Promise<CasePackageWriteResult> {
    const owned = Uint8Array.from(bytes)
    const digest = contentDigest(owned)
    const hex = hexDigest(digest)
    const path = join(this.root, 'objects', 'sha256', hex.slice(0, 2), hex.slice(2))
    if (await this.files.publishImmutableFile(path, owned, this.stagingDir)) return { status: 'written', digest }
    const existing = await this.files.readFile(path)
    if (!sameBytes(existing, owned)) {
      throw new PatentCaseProtocolError('CONTENT_CORRUPT', `案件对象 ${digest} 已存在但字节摘要不匹配`)
    }
    return { status: 'existing', digest }
  }

  /**
   * Validate and publish one immutable non-commit record.
   * @param input - Untrusted record candidate.
   * @returns Canonical record digest and whether this call created the path.
   */
  async putRecord(input: unknown): Promise<CasePackageWriteResult> {
    const record = validateRecord(input)
    if (record.kind === 'case.commit') {
      throw new PatentCaseProtocolError('RECORD_INVALID', '提交记录必须通过 publishCommit 在完整性预检后发布')
    }
    if (record.kind === 'case.bootstrap' && record.body.matterId !== this.matterId) {
      throw new PatentCaseProtocolError('RECORD_INVALID', 'bootstrap 的 matterId 与案件包目录不一致')
    }
    const digest = canonicalDigest(record)
    const hex = hexDigest(digest)
    const directory = record.kind === 'case.bootstrap'
      ? join(this.root, 'bootstrap')
      : join(this.root, 'records', record.kind)
    const path = join(directory, `${hex}.json`)
    const text = canonicalizeJson(record)
    if (await this.files.publishImmutableFile(path, text, this.stagingDir)) return { status: 'written', digest }
    const existing = decodeUtf8(await this.files.readFile(path))
    if (existing !== text) {
      throw new PatentCaseProtocolError('DIGEST_MISMATCH', `记录 ${digest} 已存在但内容不匹配`)
    }
    return { status: 'existing', digest }
  }

  /**
   * Publish a commit as the final immutable file only after it projects as ready.
   * @param input - Untrusted commit record candidate.
   * @param options - Required capabilities understood by the publishing host.
   * @returns Commit digest and whether this call created the path.
   */
  async publishCommit(input: unknown, options: CasePackageReadOptions = {}): Promise<CasePackageWriteResult> {
    const record = validateRecord(input)
    if (record.kind !== 'case.commit') {
      throw new PatentCaseProtocolError('RECORD_INVALID', 'publishCommit 只接受 case.commit 记录')
    }
    const snapshot = await this.read()
    if (snapshot.unexpectedEntries.length > 0) {
      throw new PatentCaseProtocolError(
        'RECORD_INVALID',
        `案件包包含非预期条目：${snapshot.unexpectedEntries.join(', ')}`,
      )
    }
    const digest = canonicalDigest(record)
    const text = canonicalizeJson(record)
    const projection = projectPatentCase({
      records: [...snapshot.records, { id: digest, text }],
      contents: snapshot.contents,
      capabilities: options.capabilities ?? [],
    })
    const bootstrapped = projection.records.some(item => item.status === 'valid'
      && item.record.kind === 'case.bootstrap'
      && item.record.body.matterId === this.matterId)
    if (!bootstrapped) {
      throw new PatentCaseProtocolError('REFERENCE_MISSING', '案件包缺少匹配本 Matter 的有效 bootstrap 记录')
    }
    const commit = projection.commits.find(item => item.recordId === digest)
    if (commit === undefined) {
      throw new PatentCaseProtocolError('RECORD_INVALID', '提交记录与现有不可变文件冲突，完整性预检失败')
    }
    if (commit.status !== 'ready') {
      const failure = strongestCommitIssue(commit)
      throw new PatentCaseProtocolError(
        failure.code,
        `提交未通过完整性预检：${failure.message}`,
      )
    }
    const path = join(this.root, 'commits', `${hexDigest(digest)}.json`)
    if (await this.files.publishImmutableFile(path, text, this.stagingDir)) return { status: 'written', digest }
    const existing = decodeUtf8(await this.files.readFile(path))
    /* v8 ignore next 3 -- the commit file is content-addressed; only external mutation after preflight can replace it. */
    if (existing !== text) {
      throw new PatentCaseProtocolError('DIGEST_MISMATCH', `提交 ${digest} 已存在但内容不匹配`)
    }
    return { status: 'existing', digest }
  }

  /**
   * Read all immutable files into a projection input without consulting an index.
   * @returns Records, exact object bytes, and unexpected non-regular paths.
   */
  async read(): Promise<CasePackageSnapshot> {
    let rootEntries: readonly CaseTransferDirectoryEntry[]
    try {
      rootEntries = await this.files.readDirectory(this.root)
    } catch (error) {
      if (isMissingPath(error)) {
        throw new PatentCaseProtocolError('REFERENCE_MISSING', `案件包 ${this.matterId} 不存在`)
      }
      throw error
    }
    const unexpectedEntries: string[] = []
    const records: ProjectionRecordInput[] = []
    const contents: CasePackageContent[] = []
    const files: CasePackageFile[] = []
    const expectedRoot = new Set(['bootstrap', 'records', 'commits', 'objects'])
    const directories = new Set<string>()
    for (const entry of rootEntries) {
      if (!expectedRoot.has(entry.name) || entry.kind !== 'directory') {
        unexpectedEntries.push(entry.name)
        continue
      }
      directories.add(entry.name)
    }

    if (directories.has('bootstrap')) {
      await this.collectRecordDirectory(join(this.root, 'bootstrap'), records, files, unexpectedEntries)
    }
    if (directories.has('commits')) {
      await this.collectRecordDirectory(join(this.root, 'commits'), records, files, unexpectedEntries)
    }
    if (directories.has('records')) {
      for (const kind of await this.files.readDirectory(join(this.root, 'records'))) {
        const relative = `records/${kind.name}`
        if (kind.kind !== 'directory') {
          unexpectedEntries.push(relative)
          continue
        }
        await this.collectRecordDirectory(join(this.root, 'records', kind.name), records, files, unexpectedEntries)
      }
    }
    if (directories.has('objects')) await this.collectObjects(contents, files, unexpectedEntries)
    records.sort((left, right) => left.id.localeCompare(right.id))
    contents.sort((left, right) => left.digest.localeCompare(right.digest))
    files.sort((left, right) => left.relativePath.localeCompare(right.relativePath))
    unexpectedEntries.sort()
    return { matterId: this.matterId, records, contents, files, unexpectedEntries }
  }

  /**
   * Read immutable package files and derive their exact protocol projection.
   * @param options - Record capabilities supported by this reader.
   * @returns Both the observed files and their deterministic projection.
   */
  async readObservation(options: CasePackageReadOptions = {}): Promise<{
    readonly snapshot: CasePackageSnapshot
    readonly projection: PatentCaseProjection
  }> {
    const snapshot = await this.read()
    return {
      snapshot,
      projection: projectPatentCase({
        records: snapshot.records,
        contents: snapshot.contents,
        capabilities: options.capabilities ?? [],
      }),
    }
  }

  /**
   * Rebuild protocol state directly from case files.
   * @param options - Record capabilities supported by this reader.
   * @returns Deterministic projection independent of any SQLite catalog.
   */
  async readProjection(options: CasePackageReadOptions = {}): Promise<PatentCaseProjection> {
    return (await this.readObservation(options)).projection
  }

  /**
   * List valid initialization record digests without scanning records, commits, or objects.
   * @returns Sorted digests of bootstrap files that validate for this matter.
   * @remarks Malformed bootstrap files are reported by package projection and are not selectable
   *   as the primary initialization. Filesystem read failures still propagate.
   */
  async readValidBootstrapIds(): Promise<readonly Digest[]> {
    const directory = join(this.root, 'bootstrap')
    const kind = await this.files.inspectPath(directory)
    if (kind !== 'directory') return []
    const entries = await this.files.readDirectory(directory)
    const ids: Digest[] = []
    for (const entry of entries) {
      if (entry.kind !== 'file') continue
      const match = /^([0-9a-f]{64})\.json$/.exec(entry.name)
      if (match === null) continue
      const bytes = await this.files.readFile(join(this.root, 'bootstrap', entry.name))
      const id = `sha256:${match[1] as string}` as Digest
      let record: ReturnType<typeof validateRecord>
      try {
        const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
        record = validateRecord(parseCaseJson(text))
      } catch {
        // Malformed bootstrap files are reported by package projection; they are not selectable initializations.
        continue
      }
      if (record.kind !== 'case.bootstrap' || record.body.matterId !== this.matterId) continue
      if (canonicalDigest(record) !== id) continue
      ids.push(id)
    }
    return ids.sort((left, right) => left.localeCompare(right))
  }

  private async collectRecordDirectory(
    directory: string,
    records: ProjectionRecordInput[],
    files: CasePackageFile[],
    unexpectedEntries: string[],
  ): Promise<void> {
    const relativeDirectory = directory.slice(this.root.length + 1).replaceAll('\\', '/')
    for (const entry of await this.files.readDirectory(directory)) {
      const relative = `${relativeDirectory}/${entry.name}`
      if (entry.kind !== 'file' || !entry.name.endsWith('.json')) {
        unexpectedEntries.push(relative)
        continue
      }
      const stem = entry.name.slice(0, -'.json'.length)
      const id = DIGEST_HEX.test(stem) ? `sha256:${stem}` : stem
      let bytes: Uint8Array
      try {
        bytes = await this.files.readFile(join(directory, entry.name))
      } catch (error) {
        if (isContentWaiting(error)) continue
        throw error
      }
      records.push({ id, text: decodeUtf8(bytes) })
      files.push({ relativePath: relative, bytes })
    }
  }

  private async collectObjects(
    contents: CasePackageContent[],
    files: CasePackageFile[],
    unexpectedEntries: string[],
  ): Promise<void> {
    for (const objectsEntry of await this.files.readDirectory(join(this.root, 'objects'))) {
      if (objectsEntry.kind !== 'directory' || objectsEntry.name !== 'sha256') {
        unexpectedEntries.push(`objects/${objectsEntry.name}`)
        continue
      }
      for (const shard of await this.files.readDirectory(join(this.root, 'objects', 'sha256'))) {
        if (shard.kind !== 'directory' || !OBJECT_SHARD.test(shard.name)) {
          unexpectedEntries.push(`objects/sha256/${shard.name}`)
          continue
        }
        for (const object of await this.files.readDirectory(join(this.root, 'objects', 'sha256', shard.name))) {
          if (object.kind !== 'file' || !OBJECT_NAME.test(object.name)) {
            unexpectedEntries.push(`objects/sha256/${shard.name}/${object.name}`)
            continue
          }
          const relativePath = `objects/sha256/${shard.name}/${object.name}`
          let bytes: Uint8Array
          try {
            bytes = await this.files.readFile(join(this.root, 'objects', 'sha256', shard.name, object.name))
          } catch (error) {
            if (isContentWaiting(error)) continue
            throw error
          }
          const digest = brandString<Digest>(`sha256:${shard.name}${object.name}`)
          contents.push({
            digest,
            bytes,
          })
          files.push({ relativePath, bytes })
        }
      }
    }
  }
}

/**
 * Workspace-local factory for independent immutable case packages. It performs no indexing,
 * locking, cloud transfer, or readable-file materialization.
 */
export class LocalCasePackageStore {
  private readonly packagesRoot: string
  private readonly stagingDir: string

  /**
   * @param workspaceRoot - Authorized workspace containing `_patent-case/packages`.
   * @param deviceRoot - Application-private device root for external staging.
   * @param files - Optional coordinated file operations for the synchronized workspace.
   */
  constructor(
    workspaceRoot: string,
    deviceRoot: string,
    private readonly files: CasePackageFileSystem = NODE_CASE_FILE_SYSTEM,
  ) {
    this.packagesRoot = join(resolve(workspaceRoot), '_patent-case', 'packages')
    this.stagingDir = join(resolve(deviceRoot), 'staging', 'patent-case')
  }

  /**
   * Open a matter package handle without assuming that its directory exists.
   * @param matterId - Stable validated matter identity.
   * @returns Local handle bound to that matter directory.
   */
  open(matterId: MatterId): LocalCasePackage {
    assertMatterId(matterId)
    return new LocalCasePackage(matterId, join(this.packagesRoot, matterId), this.stagingDir, this.files)
  }

  /**
   * Discover real matter package directories without following symlinks.
   * @returns Stable matter identities sorted by id.
   */
  async listMatterIds(): Promise<readonly MatterId[]> {
    let entries: readonly CaseTransferDirectoryEntry[]
    try {
      entries = await this.files.readDirectory(this.packagesRoot)
    } catch (error) {
      if (isMissingPath(error)) return []
      throw error
    }
    return entries
      .filter(entry => entry.kind === 'directory' && MATTER_ID.test(entry.name))
      .map(entry => brandString<MatterId>(entry.name))
      .sort((left, right) => left.localeCompare(right))
  }
}
