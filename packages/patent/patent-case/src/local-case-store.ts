import type { Dirent } from 'node:fs'
import { mkdir, readdir, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { canonicalDigest, canonicalizeJson, contentDigest } from './canonical-json.ts'
import { PatentCaseProtocolError } from './error.ts'
import { publishImmutableFile } from './immutable-file.ts'
import { projectPatentCase } from './projection.ts'
import type {
  CaseRecord,
  Digest,
  MatterId,
  PatentCaseProjection,
  ProjectionIssue,
  ProjectionContentInput,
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

/** Complete immutable files observed in one case package. */
export interface CasePackageSnapshot {
  readonly matterId: MatterId
  readonly records: readonly ProjectionRecordInput[]
  readonly contents: readonly ProjectionContentInput[]
  readonly unexpectedEntries: readonly string[]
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

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false
  }
  return true
}

async function optionalEntries(path: string): Promise<Dirent[]> {
  try {
    return await readdir(path, { withFileTypes: true })
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') return []
    throw error
  }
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
  ) {
    this.root = root
  }

  /**
   * Write exact content bytes under the case-local SHA-256 object path.
   * @param bytes - Complete object bytes.
   * @returns New or already existing exact object digest.
   */
  async putObject(bytes: Uint8Array): Promise<CasePackageWriteResult> {
    const digest = contentDigest(bytes)
    const hex = hexDigest(digest)
    const path = join(this.root, 'objects', 'sha256', hex.slice(0, 2), hex.slice(2))
    if (await publishImmutableFile(path, bytes, this.stagingDir)) return { status: 'written', digest }
    const existing = await readFile(path)
    if (!sameBytes(existing, bytes)) {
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
    if (await publishImmutableFile(path, text, this.stagingDir)) return { status: 'written', digest }
    const existing = await readFile(path, 'utf8')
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
      const failure = commit.issues[0] as ProjectionIssue
      throw new PatentCaseProtocolError(
        failure.code,
        `提交未通过完整性预检：${failure.message}`,
      )
    }
    const path = join(this.root, 'commits', `${hexDigest(digest)}.json`)
    if (await publishImmutableFile(path, text, this.stagingDir)) return { status: 'written', digest }
    const existing = await readFile(path, 'utf8')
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
    let rootEntries: Dirent[]
    try {
      rootEntries = await readdir(this.root, { withFileTypes: true })
    } catch (error) {
      if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') {
        throw new PatentCaseProtocolError('REFERENCE_MISSING', `案件包 ${this.matterId} 不存在`)
      }
      throw error
    }
    const unexpectedEntries: string[] = []
    const records: ProjectionRecordInput[] = []
    const contents: ProjectionContentInput[] = []
    const expectedRoot = new Set(['bootstrap', 'records', 'commits', 'objects'])
    for (const entry of rootEntries) {
      if (!expectedRoot.has(entry.name) || !entry.isDirectory()) unexpectedEntries.push(entry.name)
    }

    await this.collectRecordDirectory(join(this.root, 'bootstrap'), records, unexpectedEntries)
    await this.collectRecordDirectory(join(this.root, 'commits'), records, unexpectedEntries)
    for (const kind of await optionalEntries(join(this.root, 'records'))) {
      const relative = `records/${kind.name}`
      if (!kind.isDirectory()) {
        unexpectedEntries.push(relative)
        continue
      }
      await this.collectRecordDirectory(join(this.root, 'records', kind.name), records, unexpectedEntries)
    }
    await this.collectObjects(contents, unexpectedEntries)
    records.sort((left, right) => left.id.localeCompare(right.id))
    contents.sort((left, right) => left.digest.localeCompare(right.digest))
    unexpectedEntries.sort()
    return { matterId: this.matterId, records, contents, unexpectedEntries }
  }

  /**
   * Rebuild protocol state directly from case files.
   * @param options - Record capabilities supported by this reader.
   * @returns Deterministic projection independent of any SQLite catalog.
   */
  async readProjection(options: CasePackageReadOptions = {}): Promise<PatentCaseProjection> {
    const snapshot = await this.read()
    return projectPatentCase({
      records: snapshot.records,
      contents: snapshot.contents,
      capabilities: options.capabilities ?? [],
    })
  }

  private async collectRecordDirectory(
    directory: string,
    records: ProjectionRecordInput[],
    unexpectedEntries: string[],
  ): Promise<void> {
    const relativeDirectory = directory.slice(this.root.length + 1).replaceAll('\\', '/')
    for (const entry of await optionalEntries(directory)) {
      const relative = `${relativeDirectory}/${entry.name}`
      if (!entry.isFile() || !entry.name.endsWith('.json')) {
        unexpectedEntries.push(relative)
        continue
      }
      const stem = entry.name.slice(0, -'.json'.length)
      const id = DIGEST_HEX.test(stem) ? `sha256:${stem}` : stem
      records.push({ id, text: await readFile(join(directory, entry.name), 'utf8') })
    }
  }

  private async collectObjects(contents: ProjectionContentInput[], unexpectedEntries: string[]): Promise<void> {
    for (const objectsEntry of await optionalEntries(join(this.root, 'objects'))) {
      if (!objectsEntry.isDirectory() || objectsEntry.name !== 'sha256') {
        unexpectedEntries.push(`objects/${objectsEntry.name}`)
        continue
      }
      for (const shard of await optionalEntries(join(this.root, 'objects', 'sha256'))) {
        if (!shard.isDirectory() || !OBJECT_SHARD.test(shard.name)) {
          unexpectedEntries.push(`objects/sha256/${shard.name}`)
          continue
        }
        for (const object of await optionalEntries(join(this.root, 'objects', 'sha256', shard.name))) {
          if (!object.isFile() || !OBJECT_NAME.test(object.name)) {
            unexpectedEntries.push(`objects/sha256/${shard.name}/${object.name}`)
            continue
          }
          contents.push({
            digest: `sha256:${shard.name}${object.name}`,
            bytes: await readFile(join(this.root, 'objects', 'sha256', shard.name, object.name)),
          })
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
   */
  constructor(workspaceRoot: string, deviceRoot: string) {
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
    return new LocalCasePackage(matterId, join(this.packagesRoot, matterId), this.stagingDir)
  }

  /**
   * Create a package directory and publish its first immutable bootstrap record.
   * @param input - Untrusted bootstrap record candidate.
   * @returns Opened package handle after durable bootstrap publication.
   */
  async initialize(input: unknown): Promise<LocalCasePackage> {
    const record: CaseRecord = validateRecord(input)
    if (record.kind !== 'case.bootstrap') {
      throw new PatentCaseProtocolError('RECORD_INVALID', 'initialize 只接受 case.bootstrap 记录')
    }
    const pkg = this.open(record.body.matterId)
    await mkdir(pkg.root, { recursive: true, mode: 0o700 })
    await pkg.putRecord(record)
    return pkg
  }
}
