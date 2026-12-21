/** Lazy Win32 named-semaphore operations for device-local patent-case locks. */
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'

interface Win32SemaphoreApi {
  createSemaphoreW(security: null, initial: number, maximum: number, name: string): number
  waitForSingleObject(handle: number, timeout: number): number
  releaseSemaphore(handle: number, count: number, previous: null): number
  closeHandle(handle: number): number
  getLastError(): number
}

const WAIT_OBJECT_0 = 0
const WAIT_TIMEOUT = 0x00000102
const ERROR_ACCESS_DENIED = 5
const ERROR_SHARING_VIOLATION = 32
const ERROR_CODES: Readonly<Record<number, string>> = {
  [ERROR_ACCESS_DENIED]: 'EACCES',
  [ERROR_SHARING_VIOLATION]: 'EBUSY',
}

let bindings: Win32SemaphoreApi | undefined

async function win32(): Promise<Win32SemaphoreApi> {
  if (bindings !== undefined) return bindings
  const koffi = (await import('koffi')).default
  const kernel32 = koffi.load('kernel32.dll')
  const bind = (name: string, result: string, parameters: string[]) =>
    kernel32.func('__stdcall', name, result, parameters)
  bindings = {
    createSemaphoreW: bind('CreateSemaphoreW', 'intptr', ['void*', 'int', 'int', 'str16']) as Win32SemaphoreApi['createSemaphoreW'],
    waitForSingleObject: bind('WaitForSingleObject', 'uint', ['intptr', 'uint']) as Win32SemaphoreApi['waitForSingleObject'],
    releaseSemaphore: bind('ReleaseSemaphore', 'int', ['intptr', 'int', 'void*']) as Win32SemaphoreApi['releaseSemaphore'],
    closeHandle: bind('CloseHandle', 'int', ['intptr']) as Win32SemaphoreApi['closeHandle'],
    getLastError: bind('GetLastError', 'uint', []) as Win32SemaphoreApi['getLastError'],
  }
  return bindings
}

function win32Error(syscall: string, win32Code: number, lockPath: string): NodeJS.ErrnoException {
  const code = ERROR_CODES[win32Code] ?? 'EIO'
  const error = /* plain-error: Win32 lock failures preserve the Node errno contract. */ new Error(`${syscall} ${code} (Win32 ${win32Code}): ${lockPath}`) as NodeJS.ErrnoException & { win32Code: number }
  error.code = code
  error.errno = win32Code
  error.syscall = syscall
  error.win32Code = win32Code
  return error
}

/**
 * Acquire a count-one named semaphore for a canonical device-local lock path. The path is case-folded
 * because Windows resolves it case-insensitively; the kernel closes the semaphore when its last handle closes.
 * @param lockPath - Lock path whose normalized spelling identifies the device and matter.
 * @returns The held semaphore handle, released by {@link releaseWin32Semaphore}.
 */
export async function acquireWin32Semaphore(lockPath: string): Promise<number> {
  const api = await win32()
  const name = `Local\\dsh-patent-case-lock-${createHash('sha256').update(resolve(lockPath).toLowerCase()).digest('hex')}`
  const handle = api.createSemaphoreW(null, 1, 1, name)
  if (handle === 0) throw win32Error('CreateSemaphoreW', api.getLastError(), lockPath)
  const wait = api.waitForSingleObject(handle, 0)
  if (wait === WAIT_OBJECT_0) return handle
  if (wait === WAIT_TIMEOUT) {
    api.closeHandle(handle)
    throw win32Error('WaitForSingleObject', ERROR_SHARING_VIOLATION, lockPath)
  }
  const lastError = api.getLastError()
  api.closeHandle(handle)
  throw win32Error('WaitForSingleObject', lastError, lockPath)
}

/**
 * Release a semaphore returned by {@link acquireWin32Semaphore} and close its handle.
 * Both operations run even when releasing fails so a process does not retain an owned handle after the attempt.
 * @param handle - Semaphore handle owned by the caller.
 */
export async function releaseWin32Semaphore(handle: number): Promise<void> {
  const api = await win32()
  const released = api.releaseSemaphore(handle, 1, null)
  const releaseError = released === 0 ? api.getLastError() : 0
  const closed = api.closeHandle(handle)
  if (released === 0) throw win32Error('ReleaseSemaphore', releaseError, `handle:${handle}`)
  if (closed === 0) throw win32Error('CloseHandle', api.getLastError(), `handle:${handle}`)
}
