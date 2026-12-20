import { beforeEach, describe, expect, it, vi } from 'vitest'

type FakeValue = null | string | number | bigint | boolean | FakeObject

interface FakeObject {
  readonly kind: string
  readonly name?: string | undefined
  readonly value?: boolean | undefined
  readonly path?: string | undefined
  readonly code?: number | undefined
  readonly domain?: string | undefined
  readonly description?: string | null
  readonly ptr?: number | undefined
  readonly class?: string | undefined
  readonly invoke?: bigint | undefined
  readonly items?: readonly FakeObject[] | undefined
  readonly urlNull?: boolean | undefined
}

interface FakeMemory {
  fields: Map<number, FakeValue>
  struct: FakeObject | null
}

const fake = vi.hoisted(() => {
  const memory = new Map<number, FakeMemory>()
  const callbacks = new Map<bigint, (block: FakeValue, url: FakeValue) => void>()
  let nextPointer = 1
  let nextCallback = 1000n
  const state = {
    ubiquitous: true,
    downloadStatus: 'NSURLUbiquitousItemDownloadingStatusCurrent' as string | null,
    isDownloading: false as boolean | null,
    isUploaded: true as boolean | null,
    isUploading: false as boolean | null,
    conflicts: false as boolean | null,
    conflictVersions: null as (string | null | undefined)[] | null,
    conflictCount: null as number | null,
    resourceFailures: new Set<string>(),
    utf8Null: false,
    loadThrows: false,
    coordinateError: null as FakeObject | null,
    coordinateThrows: false,
    omitCallback: false,
    accessorUrl: undefined as FakeObject | null | undefined,
    coordinatePath: undefined as string | undefined,
    coordinateOptions: undefined as bigint | undefined,
    downloadSucceeds: true,
    downloadError: null as FakeObject | null,
    reset() {
      this.ubiquitous = true
      this.downloadStatus = 'NSURLUbiquitousItemDownloadingStatusCurrent'
      this.isDownloading = false
      this.isUploaded = true
      this.isUploading = false
      this.conflicts = false
      this.conflictVersions = null
      this.conflictCount = null
      this.resourceFailures = new Set<string>()
      this.utf8Null = false
      this.loadThrows = false
      this.coordinateError = null
      this.coordinateThrows = false
      this.omitCallback = false
      this.accessorUrl = undefined
      this.coordinatePath = undefined
      this.coordinateOptions = undefined
      this.downloadSucceeds = true
      this.downloadError = null
    },
  }

  function pointer(value: FakeValue | undefined): number {
    if (typeof value === 'object' && value !== null && value.ptr !== undefined) return value.ptr
    throw new TypeError('expected a fake pointer')
  }

  function object(value: FakeValue | undefined): FakeObject {
    if (typeof value === 'object' && value !== null && 'kind' in value) return value
    throw new TypeError('expected a fake Objective-C object')
  }

  function stringValue(value: FakeValue | undefined): string {
    if (typeof value === 'string') return value
    const objectValue = object(value)
    if (objectValue.kind === 'string' && objectValue.name !== undefined) return objectValue.name
    throw new TypeError('expected a fake string')
  }

  function inputString(value: FakeValue | undefined): string {
    if (typeof value === 'string') return value
    return object(value).name ?? ''
  }

  function writeField(target: FakeObject, value: FakeValue | null): void {
    const found = memory.get(pointer(target))
    if (found === undefined) throw new TypeError('unknown fake memory')
    found.fields.set(0, value)
  }

  function nativeCall(name: string, args: FakeValue[]): FakeValue {
    if (name === 'dlsym') return object(
      name === 'dlsym' && args[1] === '_NSConcreteGlobalBlock'
        ? { kind: 'address', name: 'global-block' }
        : { kind: 'address', name: inputString(args[1]) },
    )
    if (name === 'objc_getClass') return { kind: 'class', name: inputString(args[0]) }
    if (name === 'sel_registerName') return { kind: 'selector', name: inputString(args[0]) }
    if (name === 'objc_autoreleasePoolPush') return { kind: 'pool' }
    if (name === 'objc_autoreleasePoolPop') return null
    if (name !== 'objc_msgSend') throw new TypeError(`unexpected native call ${name}`)

    const selector = object(args[1]).name
    const self = args[0]
    if (selector === 'alloc') return { kind: 'object', class: object(self).name }
    if (selector === 'init' || selector === 'defaultManager') return selector === 'defaultManager'
      ? { kind: 'file-manager' }
      : self ?? null
    if (selector === 'release') return null
    if (selector === 'stringWithUTF8String:') return { kind: 'string', name: inputString(args[2]) }
    if (selector === 'fileURLWithPath:') {
      const path = stringValue(args[2])
      return state.ubiquitous && path === '/resource' ? { kind: 'url', path: '/resource' } : { kind: 'url', path }
    }
    if (selector === 'boolValue') return object(self).value === true
    if (selector === 'code') return object(self).code ?? 0
    if (selector === 'domain') return { kind: 'string', name: object(self).domain }
    if (selector === 'localizedDescription') {
      const description = object(self).description
      return description == null ? null : { kind: 'string', name: description }
    }
    if (selector === 'path') return { kind: 'string', name: object(self).path ?? '' }
    if (selector === 'UTF8String') return state.utf8Null ? null : stringValue(self)
    if (selector === 'isUbiquitousItemAtURL:') return state.ubiquitous
    if (selector === 'unresolvedConflictVersionsOfItemAtURL:') {
      if (state.conflictVersions === null) return null
      return {
        kind: 'array',
        items: state.conflictVersions.map(path => path === null
          ? { kind: 'nil' }
          : { kind: 'version', path: path ?? '', urlNull: path === undefined }),
      }
    }
    if (selector === 'count') {
      if (state.conflictCount !== null) return state.conflictCount
      return object(self).items?.length ?? 0
    }
    if (selector === 'objectAtIndex:') {
      const item = object(self).items?.[Number(args[2])]
      return item?.kind === 'nil' || item === undefined ? null : item
    }
    if (selector === 'URL') {
      const version = object(self)
      return version.urlNull === true ? null : { kind: 'url', path: version.path ?? '' }
    }
    if (selector === 'coordinateReadingItemAtURL:options:error:byAccessor:'
      || selector === 'coordinateWritingItemAtURL:options:error:byAccessor:') {
      state.coordinateOptions = args[3] as bigint
      if (state.coordinateThrows) throw new TypeError('native coordination failed')
      if (state.coordinateError !== null) {
        writeField(object(args[4]), state.coordinateError)
        return null
      }
      if (state.omitCallback) return null
      const block = memory.get(pointer(args[5]))?.struct
      const invoke = block?.invoke
      if (typeof invoke !== 'bigint') throw new TypeError('coordination block has no callback')
      const callback = callbacks.get(invoke)
      if (callback === undefined) throw new TypeError('coordination callback was not registered')
      let accessorUrl: FakeObject | null = object(args[2])
      if (state.coordinatePath !== undefined) accessorUrl = { kind: 'url', path: state.coordinatePath }
      if (state.accessorUrl !== undefined) accessorUrl = state.accessorUrl
      callback(null, accessorUrl)
      return null
    }
    if (selector === 'getResourceValue:forKey:error:') {
      const key = stringValue(args[3])
      const output = object(args[2])
      const error = object(args[4])
      if (state.resourceFailures.has(key)) {
        writeField(error, { kind: 'error', code: 260, domain: 'NSCocoaErrorDomain', description: 'resource unavailable' })
        return false
      }
      let value: FakeValue = null
      if (key.endsWith('DownloadingStatusKey') && state.downloadStatus !== null) value = { kind: 'string', name: state.downloadStatus }
      if (key.endsWith('IsDownloadingKey') && state.isDownloading !== null) value = { kind: 'number', value: state.isDownloading }
      if (key.endsWith('IsUploadedKey') && state.isUploaded !== null) value = { kind: 'number', value: state.isUploaded }
      if (key.endsWith('IsUploadingKey') && state.isUploading !== null) value = { kind: 'number', value: state.isUploading }
      if (key.endsWith('HasUnresolvedConflictsKey') && state.conflicts !== null) value = { kind: 'number', value: state.conflicts }
      writeField(output, value)
      return true
    }
    if (selector === 'startDownloadingUbiquitousItemAtURL:error:') {
      if (!state.downloadSucceeds) {
        writeField(object(args[3]), state.downloadError)
        return false
      }
      return true
    }
    throw new TypeError(`unexpected selector ${String(selector)}`)
  }

  const koffi = {
    load: () => {
      if (state.loadThrows) throw new TypeError('native library unavailable')
      return { func: (name: string) => (...args: FakeValue[]) => nativeCall(name, args) }
    },
    proto: () => ({ type: 'prototype' }),
    struct: (name: string) => ({ type: 'struct', name }),
    pointer: () => ({ type: 'pointer' }),
    alloc: () => {
      const ptr = nextPointer
      nextPointer += 1
      memory.set(ptr, { fields: new Map(), struct: null })
      return { kind: 'pointer', ptr }
    },
    encode: (target: FakeValue, offsetOrType: number | string, valueOrType: FakeValue | string, possibleValue?: FakeValue) => {
      const found = memory.get(pointer(target))
      if (found === undefined) throw new TypeError('unknown fake memory')
      if (typeof offsetOrType === 'number') found.fields.set(offsetOrType, possibleValue ?? null)
      else if (typeof valueOrType === 'object' && valueOrType !== null) found.struct = { kind: 'block', invoke: valueOrType.invoke }
    },
    decode: (target: FakeValue) => {
      const found = memory.get(pointer(target))
      if (found === undefined) throw new TypeError('unknown fake memory')
      const value = found.fields.get(0)
      return value === undefined || value === 0n ? null : value
    },
    register: (callback: (block: FakeValue, url: FakeValue) => void) => {
      const id = nextCallback
      nextCallback += 1n
      callbacks.set(id, callback)
      return id
    },
    unregister: (id: bigint) => {
      callbacks.delete(id)
    },
  }

  return { state, koffi }
})

vi.mock('koffi', () => ({ default: fake.koffi }))

beforeEach(() => {
  fake.state.reset()
  vi.resetModules()
})

async function coordinator() {
  const module = await import('../src/macos-foundation.ts')
  return module.createMacOsFoundationCoordinator()
}

function resource(): void {
  fake.state.ubiquitous = true
  fake.state.resourceFailures.clear()
  fake.state.utf8Null = false
  fake.state.downloadStatus = 'NSURLUbiquitousItemDownloadingStatusCurrent'
  fake.state.isDownloading = false
  fake.state.isUploaded = false
  fake.state.isUploading = false
  fake.state.conflicts = false
}

describe('native macOS Foundation bindings', () => {
  it('maps native loading failures and permits a later load attempt', async () => {
    fake.state.loadThrows = true
    await expect(coordinator()).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' })
    fake.state.loadThrows = false
    await expect(coordinator()).resolves.toBeDefined()
  })

  it('runs coordinated reads and immutable creation, including action failures', async () => {
    const native = await coordinator()
    expect(await coordinator()).toBe(native)
    expect(native.coordinateRead('/source', path => path)).toBe('/source')
    expect(native.coordinateCreate('/target', path => path)).toBe('/target')
    expect(fake.state.coordinateOptions).toBe(8n)

    const expected = new TypeError('action failed')
    expect(() => native.coordinateRead('/source', () => { throw expected })).toThrow(expected)
    fake.state.coordinatePath = '/redirected'
    expect(native.coordinateRead('/source', path => path)).toBe('/redirected')
  })

  it('maps missing and generic Foundation coordination failures', async () => {
    const native = await coordinator()
    fake.state.coordinateError = { kind: 'error', code: 4, domain: 'NSCocoaErrorDomain', description: 'missing item' }
    expect(() => native.coordinateRead('/missing', () => 'unused')).toThrow(/missing item/)
    try { native.coordinateRead('/missing', () => 'unused') } catch (error) {
      expect(error).toMatchObject({ code: 'REFERENCE_MISSING' })
    }
    fake.state.coordinateError = { kind: 'error', code: 5, domain: 'NSPOSIXErrorDomain', description: null }
    try { native.coordinateRead('/failed', () => 'unused') } catch (error) {
      expect(error).toMatchObject({ code: 'SERVICE_UNAVAILABLE', message: '文件协调失败：/failed' })
    }
    fake.state.coordinateError = null
    fake.state.coordinateThrows = true
    expect(() => native.coordinateRead('/failed', () => 'unused')).toThrow(/协调调用失败/)
    fake.state.coordinateThrows = false
    fake.state.omitCallback = true
    expect(() => native.coordinateRead('/absent-callback', () => 'unused')).toThrow(/未执行/)
    fake.state.omitCallback = false
    fake.state.accessorUrl = null
    expect(() => native.coordinateRead('/nil-accessor', () => 'unused')).toThrow(/未提供有效路径/)
  })

  it('reads complete iCloud facts and both supported fallbacks for missing optional values', async () => {
    const native = await coordinator()
    resource()
    expect(native.inspectResource('/resource')).toEqual({
      isUbiquitous: true,
      downloadStatus: 'NSURLUbiquitousItemDownloadingStatusCurrent',
      isDownloading: false,
      isUploaded: false,
      isUploading: false,
      hasUnresolvedConflicts: false,
    })

    fake.state.ubiquitous = false
    expect(native.inspectResource('/resource')).toEqual({
      isUbiquitous: false,
      downloadStatus: null,
      isDownloading: null,
      isUploaded: null,
      isUploading: null,
      hasUnresolvedConflicts: null,
    })

    resource()
    fake.state.resourceFailures.add('NSURLUbiquitousItemDownloadingStatusKey')
    fake.state.resourceFailures.add('NSURLUbiquitousItemIsDownloadingKey')
    expect(native.inspectResource('/resource')).toMatchObject({
      downloadStatus: null,
      isDownloading: null,
    })

    resource()
    fake.state.isUploaded = null
    fake.state.utf8Null = true
    expect(native.inspectResource('/resource')).toMatchObject({
      downloadStatus: null,
      isUploaded: null,
    })
  })

  it('requests downloads and reports native refusal without treating it as completion', async () => {
    const native = await coordinator()
    expect(() => { native.requestDownload('/resource') }).not.toThrow()

    fake.state.downloadSucceeds = false
    fake.state.downloadError = null
    expect(() => { native.requestDownload('/resource') }).toThrow(/请求 iCloud 下载失败/)

    fake.state.downloadError = { kind: 'error', code: 4, domain: 'NSCocoaErrorDomain', description: 'missing' }
    try { native.requestDownload('/resource') } catch (error) {
      expect(error).toMatchObject({ code: 'REFERENCE_MISSING' })
    }
  })

  it('enumerates system-managed conflict versions and rejects incomplete native results', async () => {
    const native = await coordinator()
    fake.state.conflictVersions = ['/system/versions/a', '/system/versions/b']
    expect(native.listConflictVersions('/resource')).toEqual(['/system/versions/a', '/system/versions/b'])
    fake.state.conflictVersions = []
    expect(native.listConflictVersions('/resource')).toEqual([])
    fake.state.conflictVersions = null
    expect(native.listConflictVersions('/resource')).toBeNull()

    fake.state.conflictVersions = ['/system/versions/a']
    fake.state.conflictCount = -1
    expect(() => native.listConflictVersions('/resource')).toThrow(/冲突版本数量/)
    fake.state.conflictCount = 2
    expect(() => native.listConflictVersions('/resource')).toThrow(/冲突版本 1/)
    fake.state.conflictCount = null
    fake.state.conflictVersions = [undefined]
    expect(() => native.listConflictVersions('/resource')).toThrow(/没有可读取的 URL/)
  })
})
