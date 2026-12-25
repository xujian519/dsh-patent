import { describe, expect, it } from 'vitest'
import { join, resolve, sep } from 'node:path'
import { brandString } from '@deepseek-ai/dsh-brand'
import {
  canonicalDigest,
  canonicalizeJson,
  parseCaseJson,
  PatentCaseProtocolError,
  validateRecord,
  type MatterId,
} from '../src/protocol.ts'
import { LocalCasePackageStore } from '../src/local-case-store.ts'
import { validateCasePackageCompleteness } from '../src/case-backup.ts'

const encoder = new TextEncoder()

function directoryPrefix(path: string): string {
  return path.endsWith(sep) ? path : `${path}${sep}`
}

class MemoryCaseFiles {
  private readonly files = new Map<string, Uint8Array>()

  private key(path: string): string {
    return resolve(path)
  }

  writtenText(path: string): string | undefined {
    const bytes = this.files.get(this.key(path))
    return bytes === undefined ? undefined : new TextDecoder().decode(bytes)
  }

  async readFile(path: string): Promise<Uint8Array> {
    const bytes = this.files.get(this.key(path))
    if (bytes === undefined) throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' })
    return Uint8Array.from(bytes)
  }

  async readDirectory(path: string): Promise<{ name: string; kind: 'file' | 'directory' }[]> {
    const prefix = directoryPrefix(this.key(path))
    const entries = new Map<string, 'file' | 'directory'>()
    for (const filePath of this.files.keys()) {
      if (!filePath.startsWith(prefix)) continue
      const remainder = filePath.slice(prefix.length)
      const separator = remainder.indexOf(sep)
      if (separator === -1) entries.set(remainder, 'file')
      else entries.set(remainder.slice(0, separator), 'directory')
    }
    if (entries.size === 0) throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' })
    return [...entries.entries()].map(([name, kind]) => ({ name, kind }))
  }

  async inspectPath(path: string): Promise<'file' | 'directory' | 'missing' | 'other'> {
    const normalized = this.key(path)
    if (this.files.has(normalized)) return 'file'
    const prefix = directoryPrefix(normalized)
    for (const filePath of this.files.keys()) {
      if (filePath.startsWith(prefix)) return 'directory'
    }
    return 'missing'
  }

  async publishImmutableFile(path: string, content: string | Uint8Array): Promise<boolean> {
    const normalized = this.key(path)
    if (this.files.has(normalized)) return false
    const bytes = typeof content === 'string' ? encoder.encode(content) : Uint8Array.from(content)
    this.files.set(normalized, bytes)
    return true
  }
}

const producer = {
  kind: 'service',
  id: 'patent-case',
  version: '0.3.0',
  actorName: '测试用户',
  actorId: 'actor_11111111111111111111111111111111',
  deviceId: 'device_22222222222222222222222222222222',
} as const

function defineOwn(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    configurable: true,
    writable: true,
  })
}

function withProtos(entries: [string, unknown][]): Record<string, unknown> {
  const result: Record<string, unknown> = {}
  for (const [key, value] of entries) defineOwn(result, key, value)
  return result
}

const domainKind = 'patent.writing.analysis'

function domainBodyWithProtos() {
  return withProtos([
    ['__proto__', withProtos([['polluted', true]])],
    ['text', '保留'],
    ['constructor', 'body-constructor'],
    ['toString', 'body-toString'],
    ['nested', withProtos([
      ['__proto__', 'string-value'],
      ['constructor', 'constructor-value'],
      ['toString', 'toString-value'],
    ])],
    ['numberKey', withProtos([['__proto__', 42]])],
    ['nullKey', withProtos([['__proto__', null]])],
    ['arrayValue', withProtos([['__proto__', ['a', withProtos([['__proto__', { deep: true }]])]]])],
    ['list', [
      withProtos([['__proto__', { item: 1 }]]),
      withProtos([['__proto__', 'element-string']]),
      withProtos([['__proto__', 7]]),
    ]],
  ])
}

function rawDomainRecord() {
  return {
    schemaVersion: 1,
    kind: domainKind,
    createdAt: '2026-12-20T00:00:00.000Z',
    producer,
    body: domainBodyWithProtos(),
  }
}

function parsedDomainRecord() {
  return parseCaseJson(JSON.stringify(rawDomainRecord()))
}

function domainRecordWithBody(body: unknown) {
  return {
    schemaVersion: 1,
    kind: domainKind,
    createdAt: '2026-12-20T00:00:00.000Z',
    producer,
    body,
  }
}

function nestedObject(containers: number): Record<string, unknown> {
  let value: unknown = 'leaf'
  for (let index = 0; index < containers; index += 1) value = { nested: value }
  return value as Record<string, unknown>
}

function ownValue(target: Record<string, unknown>, key: string): unknown {
  expect(Object.prototype.hasOwnProperty.call(target, key)).toBe(true)
  return Object.getOwnPropertyDescriptor(target, key)?.value
}

function expectProtosPreserved(body: unknown): void {
  expect(body).toBeTypeOf('object')
  const record = body as Record<string, unknown>
  expect(ownValue(record, '__proto__')).toEqual({ polluted: true })
  expect(record.text).toBe('保留')
  expect(ownValue(record, 'constructor')).toBe('body-constructor')
  expect(ownValue(record, 'toString')).toBe('body-toString')
  const nested = record.nested as Record<string, unknown>
  expect(ownValue(nested, '__proto__')).toBe('string-value')
  expect(ownValue(nested, 'constructor')).toBe('constructor-value')
  expect(ownValue(nested, 'toString')).toBe('toString-value')
  const numberKey = record.numberKey as Record<string, unknown>
  expect(ownValue(numberKey, '__proto__')).toBe(42)
  const nullKey = record.nullKey as Record<string, unknown>
  expect(ownValue(nullKey, '__proto__')).toBeNull()
  const arrayValue = record.arrayValue as Record<string, unknown>
  expect(ownValue(arrayValue, '__proto__')).toEqual(['a', withProtos([['__proto__', { deep: true }]])])
  const list = record.list as Record<string, unknown>[]
  expect(ownValue(list[0]!, '__proto__')).toEqual({ item: 1 })
  expect(ownValue(list[1]!, '__proto__')).toBe('element-string')
  expect(ownValue(list[2]!, '__proto__')).toBe(7)
  expect(Object.prototype.hasOwnProperty.call(Object.prototype, 'polluted')).toBe(false)
}

function expectInvalidRecord(run: () => unknown): void {
  expect(run).toThrow(expect.objectContaining({ code: 'RECORD_INVALID' }))
}

function expectNestingRejection(record: unknown): void {
  let caught: unknown
  try {
    validateRecord(record)
  } catch (error) {
    caught = error
  }
  expect(caught).toBeInstanceOf(PatentCaseProtocolError)
  expect(caught).toMatchObject({ code: 'RECORD_INVALID' })
  expect((caught as Error).message).toContain('JSON 嵌套层数超过 256')
}

describe('domain record body __proto__ preservation', () => {
  it('keeps top-level, nested object, and array-element __proto__ keys through validateRecord', () => {
    const input = parsedDomainRecord()
    const before = canonicalDigest(input)
    const validated = validateRecord(input)

    expect(validated.kind).toBe(domainKind)
    expectProtosPreserved(validated.body)
    expect(canonicalDigest(validated)).toBe(before)
    expect(canonicalizeJson(validated)).toBe(canonicalizeJson(input))
    expect(Object.prototype.hasOwnProperty.call(Object.prototype, 'polluted')).toBe(false)
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
  })

  it('keeps own __proto__ data on directly constructed in-memory records', () => {
    const body = withProtos([['__proto__', { inMemory: true }], ['value', 1]])
    const input = {
      schemaVersion: 1,
      kind: domainKind,
      createdAt: '2026-12-20T00:00:00.000Z',
      producer,
      body,
    }
    const before = canonicalDigest(input)
    const validated = validateRecord(input)
    const validatedBody = validated.body as Record<string, unknown>
    expect(Object.prototype.hasOwnProperty.call(validatedBody, '__proto__')).toBe(true)
    expect(validatedBody.__proto__).toEqual({ inMemory: true })
    expect(validatedBody.value).toBe(1)
    expect(canonicalDigest(validated)).toBe(before)
  })

  it('still rejects invalid JSON body values', () => {
    const make = (value: unknown) => ({
      schemaVersion: 1,
      kind: domainKind,
      createdAt: '2026-12-20T00:00:00.000Z',
      producer,
      body: { value },
    })
    expectInvalidRecord(() => validateRecord(make(undefined)))
    expectInvalidRecord(() => validateRecord(make(() => 1)))
    expectInvalidRecord(() => validateRecord(make(new Date('2026-12-20T00:00:00.000Z'))))
    expectInvalidRecord(() => validateRecord(make(Number.POSITIVE_INFINITY)))
    const withBadNested = parsedDomainRecord() as { body: Record<string, unknown> }
    const body = withBadNested.body
    Object.defineProperty(body, '__proto__', { value: undefined, enumerable: true, configurable: true, writable: true })
    expectInvalidRecord(() => validateRecord(withBadNested))
  })

  it('rejects non-JSON array and object shapes with RECORD_INVALID', () => {
    const extraProperty = [1] as unknown[] & { extra?: number }
    extraProperty.extra = 2
    expectInvalidRecord(() => validateRecord(domainRecordWithBody({ value: extraProperty })))
    const symbolKeyed = [1] as unknown[]
    Object.defineProperty(symbolKeyed, Symbol('extra'), { value: 2, enumerable: true })
    expectInvalidRecord(() => validateRecord(domainRecordWithBody({ value: symbolKeyed })))
    const accessorElement: unknown[] = []
    Object.defineProperty(accessorElement, '0', { get: () => 1, enumerable: true })
    expectInvalidRecord(() => validateRecord(domainRecordWithBody({ value: accessorElement })))
    const hiddenElement: unknown[] = []
    Object.defineProperty(hiddenElement, '0', { value: 1, enumerable: false, writable: true })
    expectInvalidRecord(() => validateRecord(domainRecordWithBody({ value: hiddenElement })))
    const sparse = new Array<unknown>(1)
    expectInvalidRecord(() => validateRecord(domainRecordWithBody({ value: sparse })))
    const hiddenKey = { visible: 1 } as Record<string, unknown>
    Object.defineProperty(hiddenKey, 'hidden', { value: 2, enumerable: false })
    expectInvalidRecord(() => validateRecord(domainRecordWithBody({ value: hiddenKey })))
    const symbolObject = { visible: 1 } as Record<string, unknown>
    Object.defineProperty(symbolObject, Symbol('hidden'), { value: 2, enumerable: true })
    expectInvalidRecord(() => validateRecord(domainRecordWithBody({ value: symbolObject })))
    const accessorObject: Record<string, unknown> = {}
    Object.defineProperty(accessorObject, 'value', { get: () => 1, enumerable: true })
    expectInvalidRecord(() => validateRecord(domainRecordWithBody({ value: accessorObject })))
    const cyclic: Record<string, unknown> = {}
    cyclic['self'] = cyclic
    expectInvalidRecord(() => validateRecord(domainRecordWithBody(cyclic)))
    expectInvalidRecord(() => validateRecord(domainRecordWithBody(new Date('2026-12-20T00:00:00.000Z'))))
    expectInvalidRecord(() => validateRecord(domainRecordWithBody(null)))
    expectInvalidRecord(() => validateRecord(domainRecordWithBody(['array-body'])))
    expectInvalidRecord(() => validateRecord(domainRecordWithBody('string-body')))
  })

  it('rejects a deeply nested domain body with RECORD_INVALID instead of overflowing the stack', () => {
    expectNestingRejection(domainRecordWithBody(nestedObject(300)))
  })

  it('rejects a wire record whose body is deep enough to overflow recursion', () => {
    const body = JSON.parse('{"nested":'.repeat(16000) + '0' + '}'.repeat(16000)) as Record<string, unknown>
    expectNestingRejection(domainRecordWithBody(body))
  })

  it('matches the parseCaseJson nesting limit for domain bodies', () => {
    const allowed = domainRecordWithBody(nestedObject(254))
    expect(() => parseCaseJson(JSON.stringify(allowed))).not.toThrow()
    expect(validateRecord(allowed).kind).toBe(domainKind)

    const rejected = domainRecordWithBody(nestedObject(255))
    expect(() => parseCaseJson(JSON.stringify(rejected))).toThrow(/JSON 嵌套层数超过 256/)
    expectNestingRejection(rejected)
  })

  it('persists and reads back a record whose body contains __proto__', async () => {
    const files = new MemoryCaseFiles()
    const store = new LocalCasePackageStore('/memory-workspace', '/memory-device', files)
    const matterId = brandString<MatterId>('matter_11111111111111111111111111111111')
    const pkg = store.open(matterId)
    await pkg.putRecord({
      schemaVersion: 1,
      kind: 'case.bootstrap',
      createdAt: '2026-12-20T00:00:00.000Z',
      producer,
      body: {
        matterId,
        source: { kind: 'new' },
        operationId: 'operation_11111111111111111111111111111111',
      },
    })

    const input = parsedDomainRecord()
    const expectedDigest = canonicalDigest(input)
    const written = await pkg.putRecord(input)
    expect(written).toEqual({ status: 'written', digest: expectedDigest })
    const hex = expectedDigest.slice(7)
    const recordPath = join(pkg.root, 'records', domainKind, `${hex}.json`)
    const persisted = files.writtenText(recordPath)
    expect(persisted).toContain('"__proto__"')
    expect(persisted).toBe(canonicalizeJson(input))

    const snapshot = await pkg.read()
    const stored = snapshot.records.find(item => item.id === expectedDigest)
    expect(stored).toBeDefined()
    const storedRecord = parseCaseJson(stored!.text) as { body: Record<string, unknown> }
    expect(Object.prototype.hasOwnProperty.call(storedRecord.body, '__proto__')).toBe(true)
    expect(Object.prototype.hasOwnProperty.call(Object.prototype, 'polluted')).toBe(false)
  })

  it('accepts a complete package snapshot whose record body contains __proto__', () => {
    const matterId = brandString<MatterId>('matter_11111111111111111111111111111111')
    const bootstrap = {
      schemaVersion: 1,
      kind: 'case.bootstrap',
      createdAt: '2026-12-20T00:00:00.000Z',
      producer,
      body: {
        matterId,
        source: { kind: 'new' },
        operationId: 'operation_11111111111111111111111111111111',
      },
    }
    const bootstrapText = canonicalizeJson(bootstrap)
    const bootstrapDigest = canonicalDigest(parseCaseJson(bootstrapText))
    const domainText = canonicalizeJson(parsedDomainRecord())
    const domainDigest = canonicalDigest(parseCaseJson(domainText))
    const files = [
      {
        relativePath: `bootstrap/${bootstrapDigest.slice(7)}.json`,
        bytes: encoder.encode(bootstrapText),
      },
      {
        relativePath: `records/${domainKind}/${domainDigest.slice(7)}.json`,
        bytes: encoder.encode(domainText),
      },
    ]
    const verified = validateCasePackageCompleteness({
      matterId,
      records: [],
      contents: [],
      files,
      unexpectedEntries: [],
    })
    expect(verified.files.map(file => file.relativePath)).toEqual(files.map(file => file.relativePath))
    expect(verified.files[1]!.digest).toBe(domainDigest)
  })
})
