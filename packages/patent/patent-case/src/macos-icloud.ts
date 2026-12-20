/** macOS iCloud Drive storage that coordinates ordinary case files without making a sync claim. */
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  linkSync,
  statSync,
  type Dirent,
} from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { isENOENT } from '@deepseek-ai/dsh-value'
import {
  observeCaseTransfer,
  type CaseDownloadRequestResult,
  type CasePackageFileSystem,
  type CaseTransferDirectoryEntry,
  type CaseTransferEntryKind,
  type CaseTransferFacts,
  type CaseTransferFileSystem,
  type CaseTransferObservation,
  type CaseTransferPathKind,
} from './case-transfer.ts'
import { PatentCaseProtocolError } from './error.ts'
import { checkImmutableLinkFailure, publishImmutableFile } from './immutable-file.ts'
import {
  createMacOsFoundationCoordinator,
  type DarwinFileCoordinator,
} from './macos-foundation.ts'

const MATTER_ID = /^matter_[0-9a-f]{32}$/
const DOWNLOAD_STATUSES = new Map<string, CaseTransferFacts['downloadStatus']>([
  ['NSURLUbiquitousItemDownloadingStatusCurrent', 'current'],
  ['NSURLUbiquitousItemDownloadingStatusDownloaded', 'downloaded'],
  ['NSURLUbiquitousItemDownloadingStatusNotDownloaded', 'not-downloaded'],
])

function direntKind(entry: Dirent): CaseTransferEntryKind {
  if (entry.isFile()) return 'file'
  if (entry.isDirectory()) return 'directory'
  return 'other'
}

function canonicalTarget(path: string): string {
  const missing: string[] = []
  const absolute = resolve(path)
  let cursor = dirname(absolute)
  while (true) {
    try {
      const existing = realpathSync(cursor)
      const parent = missing.length === 0 ? existing : join(existing, ...missing.reverse())
      return join(parent, basename(absolute))
    } catch (error) {
      if (!isENOENT(error)) throw error
      missing.push(basename(cursor))
      cursor = dirname(cursor)
    }
  }
}

function downloadStatus(value: string | null): CaseTransferFacts['downloadStatus'] {
  if (value === null) return 'unknown'
  return DOWNLOAD_STATUSES.get(value) ?? 'unknown'
}

function isInside(root: string, candidate: string): boolean {
  const rel = relative(root, candidate)
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel))
}

/**
 * Case-package and workspace file operations for one macOS iCloud Drive case root.
 * The adapter coordinates immutable package access, rejects device-local state paths, and reports only
 * locally observable provider facts. It never reports that another device has received a file.
 */
export class MacOsIcloudFileSystem implements CaseTransferFileSystem, CasePackageFileSystem {
  private readonly root: string
  private coordinator: Promise<DarwinFileCoordinator> | undefined

  /**
   * Validate the selected iCloud case root and require the macOS provider capability.
   * @param syncRoot - Existing workspace directory inside the user's iCloud Drive.
   * @param platform - Current operating system; unsupported platforms fail before any case write.
   */
  constructor(syncRoot: string, platform: NodeJS.Platform = process.platform) {
    if (platform !== 'darwin') {
      throw new PatentCaseProtocolError('SERVICE_UNAVAILABLE', 'macOS iCloud 存储适配只能在 macOS 上启用')
    }
    let canonical: string
    try {
      canonical = realpathSync(resolve(syncRoot))
      if (!statSync(canonical).isDirectory()) throw new PatentCaseProtocolError('SERVICE_UNAVAILABLE', 'iCloud 案件根必须是目录')
    } catch (error) {
      if (error instanceof PatentCaseProtocolError) throw error
      if (isENOENT(error)) throw new PatentCaseProtocolError('REFERENCE_MISSING', `iCloud 案件根不存在：${syncRoot}`, { cause: error })
      throw new PatentCaseProtocolError('SERVICE_UNAVAILABLE', `无法访问 iCloud 案件根：${syncRoot}`, { cause: error })
    }
    this.root = canonical
  }

  /** @param path - Path whose complete bytes are needed locally. @returns Coordinated exact bytes. */
  async readFile(path: string): Promise<Uint8Array> {
    const target = this.sharedPath(path)
    const native = await this.native()
    if (native.inspectResource(target).hasUnresolvedConflicts === true) {
      throw new PatentCaseProtocolError('WORKSPACE_CONFLICT', `同步提供程序报告文件仍有未解决冲突：${target}`)
    }
    return native.coordinateRead(target, (coordinatedPath) => {
      const actual = this.sharedPath(coordinatedPath)
      try {
        this.rejectLink(actual)
        return Uint8Array.from(readFileSync(actual))
      } catch (error) {
        if (isENOENT(error)) throw new PatentCaseProtocolError('REFERENCE_MISSING', `文件不存在：${actual}`, { cause: error })
        throw error
      }
    })
  }

  /** @param path - Directory to enumerate. @returns Entry names and kinds without following links. */
  async readDirectory(path: string): Promise<readonly CaseTransferDirectoryEntry[]> {
    const target = this.sharedPath(path)
    const native = await this.native()
    return native.coordinateRead(target, (coordinatedPath) => {
      const actual = this.sharedPath(coordinatedPath)
      try {
        this.rejectLink(actual)
        return readdirSync(actual, { withFileTypes: true }).map(entry => ({
          name: entry.name,
          kind: direntKind(entry),
        }))
      } catch (error) {
        if (isENOENT(error)) throw new PatentCaseProtocolError('REFERENCE_MISSING', `目录不存在：${actual}`, { cause: error })
        throw error
      }
    })
  }

  /** @param path - Path to inspect without following its final link. @returns File, directory, other, or missing. */
  async inspectPath(path: string): Promise<CaseTransferPathKind> {
    const target = this.sharedPath(path)
    const native = await this.native()
    try {
      return native.coordinateRead(target, (coordinatedPath) => {
        const actual = this.sharedPath(coordinatedPath)
        try {
          const stat = lstatSync(actual)
          if (stat.isFile()) return 'file'
          if (stat.isDirectory()) return 'directory'
          return 'other'
        } catch (error) {
          if (isENOENT(error)) return 'missing'
          throw error
        }
      })
    } catch (error) {
      if (error instanceof PatentCaseProtocolError && error.code === 'REFERENCE_MISSING') return 'missing'
      throw error
    }
  }

  /**
   * Prepare a complete temporary file outside iCloud, then coordinate a non-replacing hard link into the package.
   * @param path - Immutable package target under `_patent-case/packages/<matterId>`.
   * @param content - Complete bytes or UTF-8 text.
   * @param stagingDir - Device-local staging outside the synchronized root.
   * @returns `true` when this call created the destination and `false` when it already existed.
   */
  async publishImmutableFile(path: string, content: string | Uint8Array, stagingDir: string): Promise<boolean> {
    const target = this.packagePath(path)
    this.requireOutsideSyncRoot(stagingDir)
    const native = await this.native()
    native.coordinateCreate(dirname(target), (coordinatedPath) => {
      mkdirSync(this.packagePath(coordinatedPath), { recursive: true, mode: 0o700 })
    })
    return publishImmutableFile(target, content, stagingDir, (temporaryPath, destinationPath) => {
      const checkedDestination = this.packagePath(destinationPath)
      return native.coordinateCreate(checkedDestination, (coordinatedPath) => {
        const actual = this.packagePath(coordinatedPath)
        try {
          linkSync(temporaryPath, actual)
          return true
        } catch (error) {
          return checkImmutableLinkFailure(error, stagingDir, actual)
        }
      })
    })
  }

  /** @param path - Shared file or directory inside the synchronized case root. @returns Provider facts without a remote-delivery claim. */
  async inspectTransfer(path: string): Promise<CaseTransferObservation> {
    const target = this.existingSharedPath(path)
    const native = await this.native()
    const observed = native.inspectResource(target)
    return observeCaseTransfer({
      isUbiquitous: observed.isUbiquitous,
      downloadStatus: downloadStatus(observed.downloadStatus),
      isDownloading: observed.isDownloading,
      isUploaded: observed.isUploaded,
      isUploading: observed.isUploading,
      hasUnresolvedConflicts: observed.hasUnresolvedConflicts,
    })
  }

  /**
   * @param path - Shared file or directory whose current content is needed locally.
   * @returns Accepted request disposition and a fresh observation.
   */
  async requestDownload(path: string): Promise<CaseDownloadRequestResult> {
    const before = await this.inspectTransfer(path)
    if (before.facts.isUbiquitous === false) return { outcome: 'local-only', observation: before }
    if (before.facts.isUbiquitous === null) return { outcome: 'unknown', observation: before }
    if (before.facts.isDownloading === true) return { outcome: 'already-downloading', observation: before }
    if (before.facts.downloadStatus === 'current') return { outcome: 'already-current', observation: before }
    const target = this.existingSharedPath(path)
    const native = await this.native()
    native.requestDownload(target)
    return { outcome: 'requested', observation: await this.inspectTransfer(path) }
  }

  private async native(): Promise<DarwinFileCoordinator> {
    this.coordinator ??= createMacOsFoundationCoordinator()
    return this.coordinator
  }

  private sharedPath(path: string): string {
    const candidate = canonicalTarget(path)
    if (!isInside(this.root, candidate)) this.deny(path, 'iCloud 案件根之外')
    const rel = relative(this.root, candidate)
    if (rel === '') return candidate
    const segments = rel.split(sep)
    const first = segments[0]
    if (first?.toLowerCase() === '_patent-case') {
      const packages = first === '_patent-case' && segments[1] === 'packages'
      if (!packages) this.deny(path, '设备本机状态不能进入 iCloud')
    }
    return candidate
  }

  private packagePath(path: string): string {
    const candidate = this.sharedPath(path)
    const segments = relative(this.root, candidate).split(sep)
    const matterId = segments[2]
    const valid = segments[0] === '_patent-case'
      && segments[1] === 'packages'
      && matterId !== undefined
      && MATTER_ID.test(matterId)
    if (!valid) this.deny(path, '不可变案件文件必须位于 _patent-case/packages/<matterId>')
    return candidate
  }

  private requireOutsideSyncRoot(stagingDir: string): void {
    if (isInside(this.root, canonicalTarget(stagingDir))) {
      this.deny(stagingDir, '暂存目录不能位于 iCloud 案件根内')
    }
  }

  private existingSharedPath(path: string): string {
    const target = this.sharedPath(path)
    try {
      this.rejectLink(target)
    } catch (error) {
      if (isENOENT(error)) throw new PatentCaseProtocolError('REFERENCE_MISSING', `文件不存在：${target}`, { cause: error })
      throw error
    }
    return target
  }

  private rejectLink(path: string): void {
    if (lstatSync(path).isSymbolicLink()) this.deny(path, '不跟随符号链接')
  }

  private deny(path: string, reason: string): never {
    throw new PatentCaseProtocolError('AUTHORIZATION_DENIED', `${reason}：${path}`)
  }
}
