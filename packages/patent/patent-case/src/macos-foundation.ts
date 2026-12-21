/** Native macOS Foundation access for coordinated case-file reads and immutable publication. */
import { PatentCaseProtocolError } from './error.ts'

/** Resource facts read from a macOS URL for one path. */
export interface DarwinResourceFacts {
  readonly isUbiquitous: boolean | null
  readonly downloadStatus: string | null
  readonly isDownloading: boolean | null
  readonly isUploaded: boolean | null
  readonly isUploading: boolean | null
  readonly hasUnresolvedConflicts: boolean | null
}

/** Synchronous native operations invoked by the macOS file-system adapter. */
export interface DarwinFileCoordinator {
  /** Run one local action while Foundation grants coordinated read access to the path. */
  coordinateRead<T>(path: string, action: (coordinatedPath: string) => T): T
  /** Run one local action while Foundation grants coordinated creation access to the path. */
  coordinateCreate<T>(path: string, action: (coordinatedPath: string) => T): T
  /** Read local provider facts for one path. */
  inspectResource(path: string): DarwinResourceFacts
  /** List system-managed unresolved conflict version URLs for one existing file. */
  listConflictVersions(path: string): readonly string[] | null
  /** Ask macOS to start downloading the current version of one iCloud item. */
  requestDownload(path: string): void
}

const NS_FILE_COCOA_DOMAIN = 'NSCocoaErrorDomain'
const NS_FILE_NO_SUCH_FILE = 4
const WRITING_FOR_REPLACING = 8n
const RESOURCE_KEYS = {
  downloadStatus: 'NSURLUbiquitousItemDownloadingStatusKey',
  downloading: 'NSURLUbiquitousItemIsDownloadingKey',
  uploaded: 'NSURLUbiquitousItemIsUploadedKey',
  uploading: 'NSURLUbiquitousItemIsUploadingKey',
  conflicts: 'NSURLUbiquitousItemHasUnresolvedConflictsKey',
} as const

let shared: Promise<DarwinFileCoordinator> | undefined

/**
 * Load the macOS Foundation bindings lazily so non-macOS hosts and local-only callers do not load them.
 * @returns A coordinator that uses NSFileCoordinator and NSFileManager.
 */
export function createMacOsFoundationCoordinator(): Promise<DarwinFileCoordinator> {
  if (shared === undefined) {
    shared = loadCoordinator().catch((error: unknown) => {
      shared = undefined
      throw new PatentCaseProtocolError('SERVICE_UNAVAILABLE', '无法加载 macOS 文件协调接口', { cause: error })
    })
  }
  return shared
}

async function loadNativeBindings() {
  const koffi = (await import('koffi')).default
  const libc = koffi.load(null)
  const dlsym = libc.func('dlsym', 'void *', ['void *', 'const char *']) as (handle: bigint, name: string) => unknown
  koffi.load('/System/Library/Frameworks/Foundation.framework/Foundation')
  const objc = koffi.load('/usr/lib/libobjc.A.dylib')
  const getClass = objc.func('objc_getClass', 'void *', ['const char *']) as (name: string) => unknown
  const selector = objc.func('sel_registerName', 'void *', ['const char *']) as (name: string) => unknown
  const poolPush = objc.func('objc_autoreleasePoolPush', 'void *', []) as () => unknown
  const poolPop = objc.func('objc_autoreleasePoolPop', 'void', ['void *']) as (pool: unknown) => void
  const msgObject = objc.func('objc_msgSend', 'void *', ['void *', 'void *']) as (
    self: unknown,
    selector: unknown,
  ) => unknown
  const msgString = objc.func('objc_msgSend', 'void *', ['void *', 'void *', 'char *']) as (
    self: unknown,
    selector: unknown,
    value: string,
  ) => unknown
  const msgObjectArgument = objc.func('objc_msgSend', 'void *', ['void *', 'void *', 'void *']) as (
    self: unknown,
    selector: unknown,
    value: unknown,
  ) => unknown
  const msgObjectIndex = objc.func('objc_msgSend', 'void *', ['void *', 'void *', 'uintptr_t']) as (
    self: unknown,
    selector: unknown,
    index: number,
  ) => unknown
  const msgBoolean = objc.func('objc_msgSend', 'bool', ['void *', 'void *']) as (
    self: unknown,
    selector: unknown,
  ) => boolean
  const msgInteger = objc.func('objc_msgSend', 'int64', ['void *', 'void *']) as (
    self: unknown,
    selector: unknown,
  ) => number | bigint
  const msgCString = objc.func('objc_msgSend', 'char *', ['void *', 'void *']) as (
    self: unknown,
    selector: unknown,
  ) => string | null
  const msgRelease = objc.func('objc_msgSend', 'void', ['void *', 'void *']) as (
    self: unknown,
    selector: unknown,
  ) => void
  const coordinate = objc.func('objc_msgSend', 'void', ['void *', 'void *', 'void *', 'uintptr_t', 'void *', 'void *']) as (
    self: unknown,
    selector: unknown,
    url: unknown,
    options: bigint,
    error: unknown,
    block: unknown,
  ) => void
  const getResourceValue = objc.func('objc_msgSend', 'bool', ['void *', 'void *', 'void *', 'void *', 'void *']) as (
    self: unknown,
    selector: unknown,
    output: unknown,
    key: unknown,
    error: unknown,
  ) => boolean
  const startDownload = objc.func('objc_msgSend', 'bool', ['void *', 'void *', 'void *', 'void *']) as (
    self: unknown,
    selector: unknown,
    url: unknown,
    error: unknown,
  ) => boolean
  const isUbiquitousItem = objc.func('objc_msgSend', 'bool', ['void *', 'void *', 'void *']) as (
    self: unknown,
    selector: unknown,
    url: unknown,
  ) => boolean
  const allocate = koffi.alloc as (type: unknown, length: number) => unknown
  const encode = koffi.encode as (...args: unknown[]) => void
  const decode = koffi.decode as (value: unknown, offset: number, type: unknown) => unknown

  const nsString = getClass('NSString')
  const nsUrl = getClass('NSURL')
  const nsFileCoordinator = getClass('NSFileCoordinator')
  const nsFileManager = getClass('NSFileManager')
  const nsFileVersion = getClass('NSFileVersion')
  const callbackType = koffi.proto('void', ['void *', 'void *'])
  const blockType = koffi.struct('DshDarwinFileBlock', {
    isa: 'void *',
    flags: 'int32_t',
    reserved: 'int32_t',
    invoke: 'void *',
    descriptor: 'void *',
  })
  const descriptorType = koffi.struct('DshDarwinFileBlockDescriptor', {
    reserved: 'uintptr_t',
    size: 'uintptr_t',
  })
  const globalBlock = dlsym(-2n, '_NSConcreteGlobalBlock')

  const selAlloc = selector('alloc')
  const selInit = selector('init')
  const selRelease = selector('release')
  const selStringWithUtf8 = selector('stringWithUTF8String:')
  const selFileUrlWithPath = selector('fileURLWithPath:')
  const selBoolValue = selector('boolValue')
  const selCode = selector('code')
  const selDomain = selector('domain')
  const selLocalizedDescription = selector('localizedDescription')
  const selPath = selector('path')
  const selUtf8String = selector('UTF8String')
  const selCoordinateRead = selector('coordinateReadingItemAtURL:options:error:byAccessor:')
  const selCoordinateWrite = selector('coordinateWritingItemAtURL:options:error:byAccessor:')
  const selGetResource = selector('getResourceValue:forKey:error:')
  const selDefaultManager = selector('defaultManager')
  const selStartDownload = selector('startDownloadingUbiquitousItemAtURL:error:')
  const selIsUbiquitous = selector('isUbiquitousItemAtURL:')
  const selUnresolvedConflicts = selector('unresolvedConflictVersionsOfItemAtURL:')
  const selCount = selector('count')
  const selObjectAtIndex = selector('objectAtIndex:')
  const selUrl = selector('URL')

  return {
    koffi, allocate, encode, decode, poolPush, poolPop, msgObject, msgString, msgObjectArgument, msgBoolean,
    msgObjectIndex, msgInteger, msgCString, msgRelease, coordinate, getResourceValue, startDownload,
    isUbiquitousItem, nsString, nsUrl, nsFileCoordinator, nsFileManager, nsFileVersion, callbackType,
    blockType, descriptorType, globalBlock, selAlloc, selInit, selRelease, selStringWithUtf8,
    selFileUrlWithPath, selBoolValue, selCode, selDomain, selLocalizedDescription, selPath,
    selUtf8String, selCoordinateRead, selCoordinateWrite, selGetResource, selDefaultManager,
    selStartDownload, selIsUbiquitous, selUnresolvedConflicts, selCount, selObjectAtIndex, selUrl,
  }
}

async function loadCoordinator(): Promise<DarwinFileCoordinator> {
  const bindings = await loadNativeBindings()
  return createFoundationCoordinator(bindings, createFoundationHelpers(bindings))
}

type NativeBindings = Awaited<ReturnType<typeof loadNativeBindings>>

function createFoundationHelpers(bindings: NativeBindings) {
  const {
    msgString, nsString, selStringWithUtf8, msgCString, selUtf8String, msgObjectArgument,
    nsUrl, selFileUrlWithPath, msgObject, selPath, poolPush, poolPop, msgInteger, selCode,
    selDomain, selLocalizedDescription, allocate, encode, decode, getResourceValue,
    selGetResource, msgBoolean, selBoolValue,
  } = bindings

  function stringObject(value: string): unknown {
    return msgString(nsString, selStringWithUtf8, value)
  }

  function objectString(value: unknown): string | null {
    if (value === null) return null
    const text = msgCString(value, selUtf8String)
    return typeof text === 'string' ? text : null
  }

  function urlFor(path: string): unknown {
    return msgObjectArgument(nsUrl, selFileUrlWithPath, stringObject(path))
  }

  function readString(value: unknown): string | null {
    if (value === null) return null
    return objectString(msgObject(value, selPath))
  }

  function withUrl<T>(path: string, action: (url: unknown) => T): T {
    const pool = poolPush()
    try {
      return action(urlFor(path))
    } finally {
      poolPop(pool)
    }
  }

  function errorDetails(error: unknown): { code: number | null; domain: string | null; description: string | null } {
    if (error === null) return { code: null, domain: null, description: null }
    return {
      code: Number(msgInteger(error, selCode)),
      domain: objectString(msgObject(error, selDomain)),
      description: objectString(msgObject(error, selLocalizedDescription)),
    }
  }

  function throwFoundationError(operation: string, path: string, error: unknown): never {
    const details = errorDetails(error)
    const code = details.domain === NS_FILE_COCOA_DOMAIN && details.code === NS_FILE_NO_SUCH_FILE
      ? 'REFERENCE_MISSING'
      : 'SERVICE_UNAVAILABLE'
    throw new PatentCaseProtocolError(
      code,
      `${operation}失败：${details.description ?? path}`,
      { cause: details },
    )
  }

  function readResource(url: unknown, key: string): { ok: true; value: unknown } | { ok: false; error: unknown } {
    const output = allocate('void *', 1)
    const error = allocate('void *', 1)
    encode(output, 0, 'void *', 0n)
    encode(error, 0, 'void *', 0n)
    const ok = getResourceValue(url, selGetResource, output, stringObject(key), error)
    if (!ok) return { ok: false, error: decode(error, 0, 'void *') }
    return { ok: true, value: decode(output, 0, 'void *') }
  }

  function optionalBoolean(url: unknown, key: string): boolean | null {
    const value = readResource(url, key)
    if (!value.ok || value.value === null) return null
    return msgBoolean(value.value, selBoolValue)
  }

  function optionalString(url: unknown, key: string): string | null {
    const value = readResource(url, key)
    if (!value.ok) return null
    return objectString(value.value)
  }

  return { withUrl, throwFoundationError, optionalBoolean, optionalString, readString }
}

function createFoundationCoordinator(
  bindings: NativeBindings,
  helpers: ReturnType<typeof createFoundationHelpers>,
): DarwinFileCoordinator {
  const {
    koffi, allocate, encode, decode, msgObject, msgRelease, coordinate, startDownload,
    isUbiquitousItem, nsFileCoordinator, nsFileManager, nsFileVersion, msgObjectArgument, msgObjectIndex,
    msgInteger, callbackType, blockType,
    descriptorType, globalBlock, selAlloc, selInit, selRelease, selCoordinateRead,
    selCoordinateWrite, selDefaultManager, selStartDownload, selIsUbiquitous, selUnresolvedConflicts,
    selCount, selObjectAtIndex, selUrl,
  } = bindings
  const { withUrl, throwFoundationError, optionalBoolean, optionalString, readString } = helpers

  function coordinateWith(
    path: string,
    selectorForOperation: unknown,
    options: bigint,
    action: (coordinatedPath: string) => unknown,
  ): unknown {
    return withUrl(path, (url) => {
      const coordinator = msgObject(msgObject(nsFileCoordinator, selAlloc), selInit)
      const error = allocate('void *', 1)
      encode(error, 0, 'void *', 0n)
      const block = allocate(blockType, 1)
      const descriptor = allocate(descriptorType, 1)
      encode(descriptor, 'DshDarwinFileBlockDescriptor', { reserved: 0n, size: 32n })
      let outcome: { value: unknown } | undefined
      let callbackError: { value: unknown } | undefined
      const invoke = koffi.register((_block: unknown, accessorUrl: unknown) => {
        try {
          const actualPath = readString(accessorUrl)
          if (actualPath === null) {
            callbackError = { value: new PatentCaseProtocolError('SERVICE_UNAVAILABLE', 'macOS 文件协调器未提供有效路径') }
            return
          }
          outcome = { value: action(actualPath) }
        } catch (error) {
          callbackError = { value: error }
        }
      }, koffi.pointer(callbackType))
      encode(block, 'DshDarwinFileBlock', {
        isa: globalBlock,
        flags: 1 << 28,
        reserved: 0,
        invoke,
        descriptor,
      })
      try {
        try {
          coordinate(coordinator, selectorForOperation, url, options, error, block)
        } catch (error) {
          throw new PatentCaseProtocolError('SERVICE_UNAVAILABLE', 'macOS 文件协调调用失败', { cause: error })
        }
        if (callbackError !== undefined) throw callbackError.value
        const nativeError = decode(error, 0, 'void *')
        if (nativeError !== null) throwFoundationError('文件协调', path, nativeError)
        if (outcome === undefined) throw new PatentCaseProtocolError('SERVICE_UNAVAILABLE', `macOS 文件协调器未执行 ${path} 的访问`)
        return outcome.value
      } finally {
        koffi.unregister(invoke)
        msgRelease(coordinator, selRelease)
      }
    })
  }

  return {
    coordinateRead<T>(path: string, action: (coordinatedPath: string) => T): T {
      return coordinateWith(path, selCoordinateRead, 0n, action) as T
    },
    coordinateCreate<T>(path: string, action: (coordinatedPath: string) => T): T {
      return coordinateWith(path, selCoordinateWrite, WRITING_FOR_REPLACING, action) as T
    },
    inspectResource(path: string): DarwinResourceFacts {
      return withUrl(path, (url) => {
        const manager = msgObject(nsFileManager, selDefaultManager)
        const ubiquitous = isUbiquitousItem(manager, selIsUbiquitous, url)
        if (!ubiquitous) {
          return {
            isUbiquitous: false,
            downloadStatus: null,
            isDownloading: null,
            isUploaded: null,
            isUploading: null,
            hasUnresolvedConflicts: null,
          }
        }
        return {
          isUbiquitous: true,
          downloadStatus: optionalString(url, RESOURCE_KEYS.downloadStatus),
          isDownloading: optionalBoolean(url, RESOURCE_KEYS.downloading),
          isUploaded: optionalBoolean(url, RESOURCE_KEYS.uploaded),
          isUploading: optionalBoolean(url, RESOURCE_KEYS.uploading),
          hasUnresolvedConflicts: optionalBoolean(url, RESOURCE_KEYS.conflicts),
        }
      })
    },
    listConflictVersions(path: string): readonly string[] | null {
      return withUrl(path, (url) => {
        const versions = msgObjectArgument(nsFileVersion, selUnresolvedConflicts, url)
        if (versions === null) return null
        const count = Number(msgInteger(versions, selCount))
        if (!Number.isSafeInteger(count) || count < 0) {
          throw new PatentCaseProtocolError('SERVICE_UNAVAILABLE', `macOS 未返回有效的冲突版本数量：${path}`)
        }
        const paths: string[] = []
        for (let index = 0; index < count; index += 1) {
          const version = msgObjectIndex(versions, selObjectAtIndex, index)
          if (version === null) {
            throw new PatentCaseProtocolError('SERVICE_UNAVAILABLE', `macOS 未返回冲突版本 ${index}：${path}`)
          }
          const versionPath = readString(msgObject(version, selUrl))
          if (versionPath === null) {
            throw new PatentCaseProtocolError('SERVICE_UNAVAILABLE', `macOS 冲突版本 ${index} 没有可读取的 URL：${path}`)
          }
          paths.push(versionPath)
        }
        return paths
      })
    },
    requestDownload(path: string): void {
      withUrl(path, (url) => {
        const manager = msgObject(nsFileManager, selDefaultManager)
        const error = allocate('void *', 1)
        encode(error, 0, 'void *', 0n)
        if (!startDownload(manager, selStartDownload, url, error)) {
          throwFoundationError('请求 iCloud 下载', path, decode(error, 0, 'void *'))
        }
      })
    },
  }
}
