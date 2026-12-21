import { createHash } from 'node:crypto'
import { brandString } from '@deepseek-ai/dsh-brand'
import { hasPlainPrototype, type JsonValue } from '@deepseek-ai/dsh-util-values'
import { PatentCaseProtocolError } from './error.ts'
import type { Digest } from './types.ts'

const MAX_JSON_DEPTH = 256
const NUMBER_TOKEN = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/
const ARRAY_INDEX = /^(?:0|[1-9]\d*)$/

function invalid(message: string, options?: ErrorOptions): never {
  throw new PatentCaseProtocolError('RECORD_INVALID', message, options)
}

function assertScalarString(value: string, subject: string): void {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1)
      if (!(next >= 0xdc00 && next <= 0xdfff)) invalid(`${subject}包含未配对的 UTF-16 高代理项`)
      index += 1
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      invalid(`${subject}包含未配对的 UTF-16 低代理项`)
    }
  }
}

function dataEntries(value: object): { key: string; value: unknown }[] {
  const entries: { key: string; value: unknown }[] = []
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string' || !Object.prototype.propertyIsEnumerable.call(value, key)) {
      invalid('JSON 对象只允许可枚举数据属性')
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key)
    if (descriptor === undefined || !('value' in descriptor)) {
      invalid(`JSON 属性 ${key} 必须是数据属性`)
    }
    entries.push({ key, value: descriptor.value })
  }
  return entries
}

function encodeString(value: string): string {
  assertScalarString(value, 'JSON 字符串')
  return JSON.stringify(value)
}

function encodeNumber(value: number): string {
  if (!Number.isFinite(value)) invalid('JSON 数值必须是有限 IEEE 754 数')
  const normalized = Object.is(value, -0) ? 0 : value
  return JSON.stringify(normalized)
}

function encodeArray(value: unknown[], active: Set<object>): string {
  if (active.has(value)) invalid('JSON 值包含循环引用')
  const keys = Reflect.ownKeys(value)
  const elements = new Map<string, unknown>()
  for (const key of keys) {
    if (key === 'length') continue
    if (typeof key !== 'string' || !ARRAY_INDEX.test(key)) {
      invalid('JSON 数组只允许标准索引和 length')
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key)
    if (descriptor === undefined || !descriptor.enumerable || !('value' in descriptor)) {
      invalid('JSON 数组元素必须是可枚举数据属性')
    }
    elements.set(key, descriptor.value)
  }
  if (elements.size !== value.length) invalid('JSON 数组不允许稀疏槽位')
  active.add(value)
  try {
    const encoded: string[] = []
    for (let index = 0; index < value.length; index += 1) {
      const key = String(index)
      encoded.push(encodeValue(elements.get(key), active))
    }
    return `[${encoded.join(',')}]`
  } finally {
    active.delete(value)
  }
}

function encodeObject(value: object, active: Set<object>): string {
  if (active.has(value)) invalid('JSON 值包含循环引用')
  const values = new Map<string, unknown>()
  for (const entry of dataEntries(value)) {
    assertScalarString(entry.key, 'JSON 对象键')
    values.set(entry.key, entry.value)
  }
  const keys = [...values.keys()].sort()
  active.add(value)
  try {
    return `{${keys.map(key => `${encodeString(key)}:${encodeValue(values.get(key), active)}`).join(',')}}`
  } finally {
    active.delete(value)
  }
}

function encodeValue(value: unknown, active: Set<object>): string {
  if (value === null) return 'null'
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (typeof value === 'number') return encodeNumber(value)
  if (typeof value === 'string') return encodeString(value)
  if (typeof value !== 'object' || !hasPlainPrototype(value)) {
    invalid(`不支持的值类型：${typeof value}`)
  }
  return Array.isArray(value) ? encodeArray(value, active) : encodeObject(value, active)
}

/**
 * Serialize one I-JSON value with RFC 8785 canonical encoding.
 * @param value - Finite JSON data with plain objects, arrays, and scalar strings.
 * @returns UTF-8-ready canonical JSON without a BOM or trailing newline.
 */
export function canonicalizeJson(value: unknown): string {
  return encodeValue(value, new Set<object>())
}

/**
 * Hash exact bytes without canonicalizing or decoding them.
 * @param bytes - Object bytes as stored.
 * @returns Branded lowercase SHA-256 digest.
 */
export function contentDigest(bytes: Uint8Array): Digest {
  return brandString<Digest>(`sha256:${createHash('sha256').update(bytes).digest('hex')}`)
}

/**
 * Hash the canonical JSON encoding of one value.
 * @param value - Value accepted by {@link canonicalizeJson}.
 * @returns Branded digest of the canonical encoding.
 */
export function canonicalDigest(value: unknown): Digest {
  return contentDigest(new TextEncoder().encode(canonicalizeJson(value)))
}

class StrictJsonParser {
  private offset = 0

  constructor(private readonly text: string) {}

  parse(): JsonValue {
    this.skipWhitespace()
    const value = this.parseValue(0)
    this.skipWhitespace()
    if (this.offset !== this.text.length) this.fail('JSON 末尾存在多余内容')
    return value
  }

  private fail(message: string): never {
    invalid(`${message}（第 ${this.offset + 1} 个字符）`)
  }

  private skipWhitespace(): void {
    while (this.offset < this.text.length) {
      const code = this.text.charCodeAt(this.offset)
      if (code !== 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) break
      this.offset += 1
    }
  }

  private parseValue(depth: number): JsonValue {
    if (depth >= MAX_JSON_DEPTH) this.fail('JSON 嵌套层数超过 256')
    this.skipWhitespace()
    const char = this.text[this.offset]
    if (char === '{') return this.parseObject(depth + 1)
    if (char === '[') return this.parseArray(depth + 1)
    if (char === '"') return this.parseString()
    if (char === '-' || (char !== undefined && char >= '0' && char <= '9')) return this.parseNumber()
    if (this.text.startsWith('true', this.offset)) {
      this.offset += 4
      return true
    }
    if (this.text.startsWith('false', this.offset)) {
      this.offset += 5
      return false
    }
    if (this.text.startsWith('null', this.offset)) {
      this.offset += 4
      return null
    }
    this.fail('JSON 值无效')
  }

  private parseObject(depth: number): JsonValue {
    this.offset += 1
    this.skipWhitespace()
    const result: { [key: string]: JsonValue } = {}
    const seen = new Set<string>()
    if (this.text[this.offset] === '}') {
      this.offset += 1
      return result
    }
    for (;;) {
      this.skipWhitespace()
      if (this.text[this.offset] !== '"') this.fail('JSON 对象键必须是字符串')
      const key = this.parseString()
      if (seen.has(key)) this.fail(`JSON 对象包含重复键 ${JSON.stringify(key)}`)
      seen.add(key)
      this.skipWhitespace()
      if (this.text[this.offset] !== ':') this.fail('JSON 对象缺少冒号')
      this.offset += 1
      const value = this.parseValue(depth)
      Object.defineProperty(result, key, { value, enumerable: true, configurable: true, writable: true })
      this.skipWhitespace()
      const separator = this.text[this.offset]
      if (separator === '}') {
        this.offset += 1
        return result
      }
      if (separator !== ',') this.fail('JSON 对象缺少逗号或右花括号')
      this.offset += 1
    }
  }

  private parseArray(depth: number): JsonValue {
    this.offset += 1
    this.skipWhitespace()
    const result: JsonValue[] = []
    if (this.text[this.offset] === ']') {
      this.offset += 1
      return result
    }
    for (;;) {
      result.push(this.parseValue(depth))
      this.skipWhitespace()
      const separator = this.text[this.offset]
      if (separator === ']') {
        this.offset += 1
        return result
      }
      if (separator !== ',') this.fail('JSON 数组缺少逗号或右方括号')
      this.offset += 1
    }
  }

  private parseString(): string {
    const start = this.offset
    this.offset += 1
    while (this.offset < this.text.length) {
      const code = this.text.charCodeAt(this.offset)
      if (code === 0x22) {
        this.offset += 1
        const raw = this.text.slice(start, this.offset)
        const decoded = JSON.parse(raw) as string
        assertScalarString(decoded, 'JSON 字符串')
        return decoded
      }
      if (code < 0x20) this.fail('JSON 字符串包含未转义控制字符')
      if (code === 0x5c) {
        this.offset += 1
        const escape = this.text[this.offset]
        if (escape === 'u') {
          if (!/^[0-9a-fA-F]{4}$/.test(this.text.slice(this.offset + 1, this.offset + 5))) {
            this.fail('JSON 字符串的 Unicode 转义无效')
          }
          this.offset += 5
        } else if (escape !== undefined && '"\\/bfnrt'.includes(escape)) {
          this.offset += 1
        } else {
          this.fail('JSON 字符串的转义无效')
        }
      } else {
        this.offset += 1
      }
    }
    this.fail('JSON 字符串未闭合')
  }

  private parseNumber(): JsonValue {
    const match = NUMBER_TOKEN.exec(this.text.slice(this.offset))
    if (match === null) this.fail('JSON 数值无效')
    const token = match[0]
    const value = JSON.parse(token) as number
    if (!Number.isFinite(value)) this.fail('JSON 数值超出有限范围')
    this.offset += token.length
    return value
  }
}

/**
 * Parse JSON text without allowing duplicate object keys or non-I-JSON strings.
 * @param text - UTF-16 string obtained from a UTF-8 decoded record or intent.
 * @returns Validated mutable JSON value.
 */
export function parseCaseJson(text: string): JsonValue {
  return new StrictJsonParser(text).parse()
}
