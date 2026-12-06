/**
 * 图型载荷与工作流阶段 JSON 的 schema 校验器。
 *
 * Schema 是图型插件与工作流 JSON 边界登记的唯一契约；本模块只实现这些 schema
 * 实际使用的关键字，遇到未支持的关键字直接失败，避免「schema 写了但没人执行」。
 * 数值与数组顺序按 JSON 语义比较，`const`/`enum` 用深比较。
 * @module @deepseek-ai/dsh-patent-tools/figure/pdir/schema
 */

import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type { FigureTypePayloadSchema } from '../pdir.ts'

/** payload 不符合 schema，或 schema 本身使用了未支持的关键字。 */
export class PdirPayloadSchemaError extends Error {
  /** 出错字段的 JSON 路径（根为空串）。 */
  readonly path: string

  /**
   * @param path - 出错字段的 JSON 路径。
   * @param message - 具体原因。
   */
  constructor(path: string, message: string) {
    super(path === '' ? message : `${path}: ${message}`)
    this.name = 'PdirPayloadSchemaError'
    this.path = path
  }
}

/** 本校验器实现的 JSON Schema 关键字；新增关键字必须同时补测试。 */
const SUPPORTED_KEYWORDS: ReadonlySet<string> = new Set([
  'type',
  'const',
  'enum',
  'required',
  'properties',
  'additionalProperties',
  'oneOf',
  'items',
  'minItems',
  'maxItems',
  'minLength',
  'maxLength',
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'description',
  'title',
])

/** 判断值是否为非数组对象。 */
function isRecord(value: unknown): value is Readonly<Record<string, JsonValue>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** JSON 深比较；对象键顺序不影响结果。 */
function sameJson(left: JsonValue, right: unknown): boolean {
  if (left === right) return true
  if (Array.isArray(left)) {
    return Array.isArray(right)
      && left.length === right.length
      && left.every((entry, index) => sameJson(entry, right[index]))
  }
  if (!isRecord(left) || !isRecord(right)) return false
  const leftKeys = Object.keys(left)
  const rightKeys = Object.keys(right)
  return leftKeys.length === rightKeys.length
    && leftKeys.every(key => key in right && sameJson(left[key] as JsonValue, right[key]))
}

/** 拼接 JSON 路径。 */
function join(path: string, key: string): string {
  return path === '' ? key : `${path}.${key}`
}

/** 读取 schema 的数组型关键字。 */
function schemaArray(path: string, value: JsonValue, keyword: string): readonly JsonValue[] {
  if (!Array.isArray(value)) throw new PdirPayloadSchemaError(path, `${keyword} 必须是数组`)
  return value
}

/** 读取 schema 的数值型关键字。 */
function schemaNumber(path: string, value: JsonValue, keyword: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new PdirPayloadSchemaError(path, `${keyword} 必须是有限数字`)
  }
  return value
}

/** 按 schema 校验对象的必填、已声明与额外字段。 */
function checkObject(schema: Readonly<Record<string, JsonValue>>, value: Readonly<Record<string, unknown>>, path: string): void {
  const required = schema.required
  if (required !== undefined) {
    for (const key of schemaArray(path, required, 'required')) {
      if (typeof key !== 'string') throw new PdirPayloadSchemaError(path, 'required 的条目必须是字符串')
      if (!(key in value)) throw new PdirPayloadSchemaError(join(path, key), '缺少必填字段')
    }
  }
  const properties = schema.properties
  const known = properties === undefined ? undefined : properties
  if (known !== undefined) {
    if (!isRecord(known)) throw new PdirPayloadSchemaError(path, 'properties 必须是对象')
    for (const [key, child] of Object.entries(known)) {
      if (key in value) check(child, value[key], join(path, key))
    }
  }
  const additional = schema.additionalProperties
  if (additional === false) {
    for (const key of Object.keys(value)) {
      if (known === undefined || !(key in known)) {
        throw new PdirPayloadSchemaError(join(path, key), '不允许的额外字段')
      }
    }
  } else if (additional !== undefined) {
    for (const key of Object.keys(value)) {
      if (known === undefined || !(key in known)) check(additional, value[key], join(path, key))
    }
  }
}

/** 按 schema 校验数组的条目数量与每个条目。 */
function checkArray(schema: Readonly<Record<string, JsonValue>>, value: readonly unknown[], path: string): void {
  const minItems = schema.minItems === undefined ? undefined : schemaNumber(path, schema.minItems, 'minItems')
  if (minItems !== undefined && value.length < minItems) {
    throw new PdirPayloadSchemaError(path, `至少需要 ${String(minItems)} 项`)
  }
  const maxItems = schema.maxItems === undefined ? undefined : schemaNumber(path, schema.maxItems, 'maxItems')
  if (maxItems !== undefined && value.length > maxItems) {
    throw new PdirPayloadSchemaError(path, `最多允许 ${String(maxItems)} 项`)
  }
  const items = schema.items
  if (items !== undefined) {
    value.forEach((entry, index) => {
      check(items, entry, `${path}[${String(index)}]`)
    })
  }
}

/** 校验单个值。 */
function check(schema: JsonValue, value: unknown, path: string): void {
  if (!isRecord(schema)) throw new PdirPayloadSchemaError(path, 'schema 必须是对象')
  for (const keyword of Object.keys(schema)) {
    if (!SUPPORTED_KEYWORDS.has(keyword)) {
      throw new PdirPayloadSchemaError(path, `未支持的 schema 关键字：${keyword}`)
    }
  }
  const oneOf = schema.oneOf
  if (oneOf !== undefined) {
    const alternatives = schemaArray(path, oneOf, 'oneOf')
    const failures: string[] = []
    let matches = 0
    for (const alternative of alternatives) {
      try {
        check(alternative, value, path)
        matches += 1
      } catch (error) {
        if (!(error instanceof PdirPayloadSchemaError)) throw error
        failures.push(error.message)
      }
    }
    if (matches === 0) {
      throw new PdirPayloadSchemaError(path, `不匹配 oneOf 的任何子 schema：${failures.join('；')}`)
    }
    if (matches > 1) throw new PdirPayloadSchemaError(path, '同时匹配 oneOf 的多个子 schema')
  }
  const constValue = schema.const
  if (constValue !== undefined && !sameJson(constValue, value)) {
    throw new PdirPayloadSchemaError(path, `必须等于 ${JSON.stringify(constValue)}`)
  }
  const enumValues = schema.enum
  if (enumValues !== undefined) {
    const values = schemaArray(path, enumValues, 'enum')
    if (!values.some(candidate => sameJson(candidate, value))) {
      throw new PdirPayloadSchemaError(path, `必须是 ${values.map(candidate => JSON.stringify(candidate)).join(' / ')} 之一`)
    }
  }
  const type = schema.type
  if (type !== undefined) {
    if (typeof type !== 'string') throw new PdirPayloadSchemaError(path, 'type 必须是字符串')
    switch (type) {
      case 'object':
        if (!isRecord(value)) throw new PdirPayloadSchemaError(path, '必须是对象')
        break
      case 'array':
        if (!Array.isArray(value)) throw new PdirPayloadSchemaError(path, '必须是数组')
        break
      case 'string':
        if (typeof value !== 'string') throw new PdirPayloadSchemaError(path, '必须是字符串')
        break
      case 'number':
        if (typeof value !== 'number' || !Number.isFinite(value)) throw new PdirPayloadSchemaError(path, '必须是有限数字')
        break
      case 'integer':
        if (typeof value !== 'number' || !Number.isInteger(value)) throw new PdirPayloadSchemaError(path, '必须是整数')
        break
      case 'boolean':
        if (typeof value !== 'boolean') throw new PdirPayloadSchemaError(path, '必须是布尔值')
        break
      default:
        throw new PdirPayloadSchemaError(path, `未支持的 type：${type}`)
    }
  }
  if (isRecord(value)) checkObject(schema, value, path)
  if (Array.isArray(value)) checkArray(schema, value, path)
  if (typeof value === 'string') {
    const minLength = schema.minLength === undefined ? undefined : schemaNumber(path, schema.minLength, 'minLength')
    if (minLength !== undefined && value.length < minLength) {
      throw new PdirPayloadSchemaError(path, `至少需要 ${String(minLength)} 个字符`)
    }
    const maxLength = schema.maxLength === undefined ? undefined : schemaNumber(path, schema.maxLength, 'maxLength')
    if (maxLength !== undefined && value.length > maxLength) {
      throw new PdirPayloadSchemaError(path, `最多允许 ${String(maxLength)} 个字符`)
    }
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    const minimum = schema.minimum === undefined ? undefined : schemaNumber(path, schema.minimum, 'minimum')
    if (minimum !== undefined && value < minimum) {
      throw new PdirPayloadSchemaError(path, `不得小于 ${String(minimum)}`)
    }
    const exclusiveMinimum = schema.exclusiveMinimum === undefined
      ? undefined
      : schemaNumber(path, schema.exclusiveMinimum, 'exclusiveMinimum')
    if (exclusiveMinimum !== undefined && value <= exclusiveMinimum) {
      throw new PdirPayloadSchemaError(path, `必须大于 ${String(exclusiveMinimum)}`)
    }
    const maximum = schema.maximum === undefined ? undefined : schemaNumber(path, schema.maximum, 'maximum')
    if (maximum !== undefined && value > maximum) {
      throw new PdirPayloadSchemaError(path, `不得大于 ${String(maximum)}`)
    }
  }
}

/**
 * 按 JSON Schema 校验一个 JSON 文档。
 * @param schema - 待执行的 JSON Schema。
 * @param value - 待校验的值。
 * @param label - 文档名，用于错误定位。
 * @throws PdirPayloadSchemaError 文档不符合 schema 或 schema 使用未支持关键字时。
 */
export function assertJsonMatchesSchema(
  schema: FigureTypePayloadSchema,
  value: unknown,
  label: string,
): void {
  try {
    check(schema, value, '')
  } catch (error) {
    if (!(error instanceof PdirPayloadSchemaError)) throw error
    error.message = `${label} 不符合 schema：${error.message}`
    throw error
  }
}

/**
 * 断言 payload 符合图型 schema。
 * @param schema - 图型插件登记的 payload schema。
 * @param payload - 待校验的 payload。
 * @param typeId - 图型 id，用于错误定位。
 * @throws PdirPayloadSchemaError payload 不符或 schema 使用未支持关键字时。
 */
export function assertPayloadMatchesSchema(
  schema: FigureTypePayloadSchema,
  payload: unknown,
  typeId: string,
): void {
  assertJsonMatchesSchema(schema, payload, `${typeId} payload`)
}
