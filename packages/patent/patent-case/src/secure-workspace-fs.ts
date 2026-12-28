/**
 * Secure workspace file publication and reads through no-follow directory descriptors.
 *
 * Paths are resolved one component at a time from the canonical workspace root with
 * `openat(O_DIRECTORY | O_NOFOLLOW)`, so a parent directory swapped for a symlink cannot
 * redirect publication or reads outside the workspace. POSIX only; unsupported platforms
 * fail closed instead of falling back to path-based checks.
 * @module @deepseek-ai/dsh-patent-case/secure-workspace-fs
 */

import { randomBytes } from 'node:crypto'
import {
  closeSync,
  constants as fsConstants,
  fchmodSync,
  fstatSync,
  fsyncSync,
  openSync,
  readSync,
  writeSync,
  type BigIntStats,
} from 'node:fs'
import { constants as osConstants } from 'node:os'
import type { LibraryHandle } from 'koffi'
import { PatentCaseProtocolError } from './error.ts'

/** OS-local identity of one opened workspace file. */
export type SecureFileIdentity = {
  /** Device number from the opened descriptor. */
  readonly device: string
  /** Inode number from the opened descriptor. */
  readonly inode: string
  /** Birth time from the opened descriptor. */
  readonly birthtimeNs: string
}

/** Bytes and identity read from a single file descriptor. */
export type SecureFileSnapshot = {
  /** Complete bytes bounded by the descriptor's fstat size. */
  readonly bytes: Uint8Array
  /** Identity observed on the same descriptor. */
  readonly fileIdentity: SecureFileIdentity
}

/** Outcome of creating or observing one workspace path. */
export type SecurePublishOutcome =
  | { readonly written: true; readonly fileIdentity: SecureFileIdentity }
  | { readonly written: false; readonly snapshot?: SecureFileSnapshot }

type Libc = {
  readonly openat: (dirfd: number, path: string, flags: number, mode: number) => number
  readonly mkdirat: (dirfd: number, path: string, mode: number) => number
  readonly linkat: (olddirfd: number, oldpath: string, newdirfd: number, newpath: string, flags: number) => number
  readonly unlinkat: (dirfd: number, path: string, flags: number) => number
}

type KoffiApi = {
  load(path: string): LibraryHandle
  errno(): number
}

const ERRNO_CODES = new Map<number, string>(
  Object.entries(osConstants.errno).map(([name, value]) => [value, name]),
)
const DIR_FLAGS = fsConstants.O_RDONLY | fsConstants.O_DIRECTORY | fsConstants.O_NOFOLLOW
const READ_FLAGS = fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK
const CREATE_FLAGS = fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_NOFOLLOW

let libcPromise: Promise<{ readonly libc: Libc; readonly koffi: KoffiApi }> | undefined

async function loadLibc(): Promise<{ readonly libc: Libc; readonly koffi: KoffiApi }> {
  libcPromise ??= (async () => {
    /* v8 ignore next 3 -- Windows lacks this POSIX directory-descriptor API; fail closed there. */
    if (process.platform !== 'darwin' && process.platform !== 'linux') {
      throw new PatentCaseProtocolError('SERVICE_UNAVAILABLE', `当前平台 ${process.platform} 不支持目录句柄 no-follow 路径操作`)
    }
    const koffi = (await import('koffi')).default as KoffiApi
    /* v8 ignore next -- libc location is a platform constant. */
    const library = koffi.load(process.platform === 'darwin' ? '/usr/lib/libSystem.B.dylib' : 'libc.so.6')
    const openat = library.func('int openat(int dirfd, const char *path, int flags, int mode)') as
      (dirfd: number, path: string, flags: number, mode: number) => number
    const mkdirat = library.func('int mkdirat(int dirfd, const char *path, int mode)') as
      (dirfd: number, path: string, mode: number) => number
    const linkat = library.func('int linkat(int olddirfd, const char *oldpath, int newdirfd, const char *newpath, int flags)') as
      (olddirfd: number, oldpath: string, newdirfd: number, newpath: string, flags: number) => number
    const unlinkat = library.func('int unlinkat(int dirfd, const char *path, int flags)') as
      (dirfd: number, path: string, flags: number) => number
    return { libc: { openat, mkdirat, linkat, unlinkat }, koffi }
  })()
  return libcPromise
}

function errnoError(koffi: KoffiApi, syscall: string): NodeJS.ErrnoException {
  const errno = koffi.errno()
  /* v8 ignore next -- unknown kernel errno falls back to a non-ENOENT code and fails closed. */
  const code = ERRNO_CODES.get(errno) ?? `ERRNO_${String(errno)}`
  const error = /* plain-error: POSIX syscall failures preserve the Node errno contract for callers. */ new Error(`${code}: ${syscall} failed`) as NodeJS.ErrnoException
  error.code = code
  error.errno = errno
  error.syscall = syscall
  return error
}

function accessDenied(): PatentCaseProtocolError {
  return new PatentCaseProtocolError('AUTHORIZATION_DENIED', '物化路径经符号链接指向授权工作目录之外')
}

function notADirectory(): NodeJS.ErrnoException {
  const error = /* plain-error: non-directory components preserve the Node ENOTDIR errno contract. */ new Error('ENOTDIR: workspace path component is not a directory') as NodeJS.ErrnoException
  error.code = 'ENOTDIR'
  return error
}

/**
 * Convert bigint stats from an opened descriptor into the local identity triple.
 * @param stats - bigint stats read from the descriptor.
 * @returns device, inode, and birth time as decimal strings.
 */
export function fileIdentityFromStats(stats: BigIntStats): SecureFileIdentity {
  return {
    device: stats.dev.toString(),
    inode: stats.ino.toString(),
    birthtimeNs: stats.birthtimeNs.toString(),
  }
}

async function openDirectory(
  root: string,
  segments: readonly string[],
  create: boolean,
): Promise<{ readonly fd: number; readonly libc: Libc; readonly koffi: KoffiApi }> {
  const { libc, koffi } = await loadLibc()
  let current = openSync(root, DIR_FLAGS)
  try {
    for (const segment of segments) {
      let next = libc.openat(current, segment, READ_FLAGS, 0)
      if (next < 0) {
        let error = errnoError(koffi, 'openat')
        if (error.code === 'ENOENT' && create) {
          libc.mkdirat(current, segment, 0o700)
          next = libc.openat(current, segment, READ_FLAGS, 0)
          /* v8 ignore next 2 -- Only a directory creation race or permission failure leaves the retry openat failing. */
          if (next < 0) error = errnoError(koffi, 'openat')
        }
        if (next < 0) {
          if (error.code === 'ELOOP') throw accessDenied()
          throw error
        }
      }
      if (!fstatSync(next, { bigint: true }).isDirectory()) {
        closeSync(next)
        throw notADirectory()
      }
      closeSync(current)
      current = next
    }
    return { fd: current, libc, koffi }
  } catch (error) {
    closeSync(current)
    throw error
  }
}

function readOpenedFile(fd: number): SecureFileSnapshot | undefined {
  const stats = fstatSync(fd, { bigint: true })
  if (!stats.isFile()) return undefined
  const size = Number(stats.size)
  const bytes = Buffer.allocUnsafe(size)
  let offset = 0
  while (offset < bytes.length) {
    const read = readSync(fd, bytes, offset, bytes.length - offset, null)
    /* v8 ignore next 3 -- The descriptor was fstat'ed as a regular file of this size; only concurrent truncation reaches EOF early. */
    if (read === 0) {
      throw /* plain-error: concurrent truncation surfaces as a read failure mapped by the materialization boundary. */ new Error('物化文件读取提前到达 EOF')
    }
    offset += read
  }
  return { bytes, fileIdentity: fileIdentityFromStats(stats) }
}

/**
 * Open one workspace file relative to the canonical root and read it from its descriptor.
 * @param root - canonical workspace root.
 * @param relativePath - normalized workspace-relative path.
 * @returns bytes and file identity read from the same descriptor.
 */
export async function readWorkspaceFile(root: string, relativePath: string): Promise<SecureFileSnapshot> {
  const segments = relativePath.split('/')
  const leaf = segments.pop() as string
  const opened = await openDirectory(root, segments, false)
  try {
    const fd = opened.libc.openat(opened.fd, leaf, READ_FLAGS, 0)
    if (fd < 0) {
      const error = errnoError(opened.koffi, 'openat')
      if (error.code === 'ELOOP') throw accessDenied()
      throw error
    }
    try {
      const snapshot = readOpenedFile(fd)
      /* v8 ignore next -- non-regular target paths return unreadable at the caller boundary. */
      if (snapshot === undefined) throw /* plain-error: non-regular targets are reported as unreadable by the materialization boundary. */ new Error('物化路径不是普通文件')
      return snapshot
    } finally {
      closeSync(fd)
    }
  } finally {
    closeSync(opened.fd)
  }
}

function createInDirectory(
  opened: { readonly fd: number; readonly libc: Libc; readonly koffi: KoffiApi },
  leaf: string,
  content: Uint8Array,
): SecurePublishOutcome | undefined {
  const temporary = `.dsh-materialize-${String(process.pid)}-${randomBytes(8).toString('hex')}.tmp`
  const tempFd = opened.libc.openat(opened.fd, temporary, CREATE_FLAGS, 0o600)
  if (tempFd < 0) throw errnoError(opened.koffi, 'openat')
  try {
    try {
      fchmodSync(tempFd, 0o600)
      let offset = 0
      while (offset < content.length) {
        const written = writeSync(tempFd, content, offset, content.length - offset)
        /* v8 ignore next -- write to a regular staging descriptor advances unless the filesystem fails. */
        if (written <= 0) throw /* plain-error: an OS write failure surfaces to the publish boundary. */ new Error('物化文件写入未推进')
        offset += written
      }
      fsyncSync(tempFd)
      const identity = fileIdentityFromStats(fstatSync(tempFd, { bigint: true }))
      closeSync(tempFd)
      const linked = opened.libc.linkat(opened.fd, temporary, opened.fd, leaf, 0)
      /* v8 ignore start -- linkat only fails on a concurrent cross-process winner (re-observed by the caller) or an OS failure. */
      if (linked < 0) {
        const error = errnoError(opened.koffi, 'linkat')
        if (error.code === 'EEXIST') return undefined
        throw error
      }
      /* v8 ignore stop */
      return { written: true, fileIdentity: identity }
    } catch (error) {
      /* v8 ignore start -- close after successful fsync already closed; only write/link failures reach this cleanup. */
      try { closeSync(tempFd) } catch (_error) { /* descriptor already closed */ }
      throw error
      /* v8 ignore stop */
    }
  } finally {
    opened.libc.unlinkat(opened.fd, temporary, 0)
  }
}

/**
 * Publish immutable bytes at a workspace path without replacing an existing entry.
 * @param root - canonical workspace root.
 * @param relativePath - normalized workspace-relative path.
 * @param content - complete bytes to publish.
 * @returns whether this call created the file, plus the observed identity or existing snapshot.
 */
export async function publishWorkspaceFile(
  root: string,
  relativePath: string,
  content: Uint8Array,
): Promise<SecurePublishOutcome> {
  const segments = relativePath.split('/')
  const leaf = segments.pop() as string
  const opened = await openDirectory(root, segments, true)
  try {
    for (;;) {
      const existing = opened.libc.openat(opened.fd, leaf, READ_FLAGS, 0)
      if (existing >= 0) {
        try {
          const snapshot = readOpenedFile(existing)
          return snapshot === undefined ? { written: false } : { written: false, snapshot }
        } finally {
          closeSync(existing)
        }
      }
      const error = errnoError(opened.koffi, 'openat')
      if (error.code === 'ELOOP') throw accessDenied()
      if (error.code !== 'ENOENT') throw error
      const created = createInDirectory(opened, leaf, content)
      if (created !== undefined) return created
    }
  } finally {
    closeSync(opened.fd)
  }
}
