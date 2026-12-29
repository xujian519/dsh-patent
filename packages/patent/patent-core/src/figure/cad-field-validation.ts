/**
 * CAD 持久化对象共用的字段校验。
 *
 * 各资源保留自己的错误分类与文案前缀，只共享字段集合、作用域判别和原始对象判断。
 * @module @deepseek-ai/dsh-patent-core/figure/cad-field-validation
 */

import { isRecord } from '@deepseek-ai/dsh-value'
import type { CadSourceScope } from './cad-source.ts'
import type { SourceContentRef } from './pdir.ts'

/** 以调用方领域错误报告一条字段错误。 */
export type CadFieldFailure = (message: string) => never

const CONTROL = /[\u0000-\u001f\u007f]/u
const SHA256 = /^[0-9a-f]{64}$/u

/** CAD 字段校验器集合，按调用方领域错误报告失败。 */
export interface CadFieldValidators<Code extends string> {
  /** 校验值是普通对象。 */
  readonly record: (value: unknown, path: string, code?: Code) => Record<string, unknown>
  /** 校验对象包含全部必填字段且没有未声明字段。 */
  readonly requireKeys: (
    value: Record<string, unknown>,
    path: string,
    required: readonly string[],
    optional?: readonly string[],
  ) => void
  /** 读取非空、无控制符的字符串。 */
  readonly text: (value: unknown, path: string, code?: Code) => string
  /** 读取完整 64 位小写十六进制摘要。 */
  readonly digest: (value: unknown, path: string, code?: Code) => string
  /** 读取有限数。 */
  readonly finite: (value: unknown, path: string, code?: Code) => number
  /** 读取数组。 */
  readonly array: (value: unknown, path: string, code?: Code) => readonly unknown[]
  /** 读取字符串枚举值。 */
  readonly oneOf: <T extends string>(value: unknown, path: string, values: readonly T[], code?: Code) => T
  /** 校验有限 JSON 值，递归拒绝对象键中的控制字符。 */
  readonly json: (value: unknown, path: string, code?: Code) => void
}

/**
 * 为一种 CAD 负载建立共享字段校验器，字段非法时默认报告调用方给定的 invalidCode。
 * @param fail - 所属领域的抛错函数。
 * @param invalidCode - 字段非法且调用未指定错误码时使用的错误码。
 * @returns 共享字段校验器。
 */
export function createCadFieldValidators<Code extends string>(
  fail: (code: Code, message: string) => never,
  invalidCode: Code,
): CadFieldValidators<Code> {
  const resolveCode = (code: Code | undefined): Code => code ?? invalidCode
  const record = (value: unknown, path: string, code?: Code): Record<string, unknown> => {
    if (!isRecord(value)) fail(resolveCode(code), `${path} 必须是对象`)
    return value
  }
  const text = (value: unknown, path: string, code?: Code): string => {
    if (typeof value !== 'string' || value.trim() === '' || CONTROL.test(value)) {
      fail(resolveCode(code), `${path} 必须是非空安全字符串`)
    }
    return value
  }
  const checkJson = (value: unknown, path: string, code: Code): void => {
    if (value === null || typeof value === 'string' || typeof value === 'boolean') return
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) fail(code, `${path} 必须是有限数`)
      return
    }
    if (Array.isArray(value)) {
      value.forEach((entry, index) => { checkJson(entry, `${path}[${String(index)}]`, code) })
      return
    }
    if (isRecord(value)) {
      for (const [key, entry] of Object.entries(value)) {
        if (CONTROL.test(key)) fail(code, `${path} 的键包含控制字符`)
        checkJson(entry, `${path}.${key}`, code)
      }
      return
    }
    fail(code, `${path} 必须是 JSON 值`)
  }
  const requireKeys = (
    value: Record<string, unknown>,
    path: string,
    required: readonly string[],
    optional: readonly string[] = [],
  ): void => {
    requireCadObjectFields(value, path, required, optional, message => fail(invalidCode, message))
  }
  const digest = (value: unknown, path: string, code?: Code): string => {
    const result = text(value, path, code)
    if (!SHA256.test(result)) fail(resolveCode(code), `${path} 必须是完整 64 位摘要`)
    return result
  }
  const finite = (value: unknown, path: string, code?: Code): number => {
    if (typeof value !== 'number' || !Number.isFinite(value)) fail(resolveCode(code), `${path} 必须是有限数`)
    return value
  }
  const array = (value: unknown, path: string, code?: Code): readonly unknown[] => {
    if (!Array.isArray(value)) fail(resolveCode(code), `${path} 必须是数组`)
    return value
  }
  const oneOf = <T extends string>(value: unknown, path: string, values: readonly T[], code?: Code): T => {
    if (typeof value !== 'string') fail(resolveCode(code), `${path} 必须是字符串`)
    const match = values.find(candidate => candidate === value)
    if (match === undefined) fail(resolveCode(code), `${path} 不是已支持取值：${value}`)
    return match
  }
  const json = (value: unknown, path: string, code?: Code): void => {
    checkJson(value, path, resolveCode(code))
  }
  return { record, requireKeys, text, digest, finite, array, oneOf, json }
}

/**
 * 校验对象包含全部必填字段且没有未声明字段。
 * @param value - 已确认是对象的待校验值。
 * @param path - 面向调用方的字段路径。
 * @param required - 必填字段名。
 * @param optional - 可选字段名。
 * @param fail - 以所属领域的错误分类抛出校验失败。
 */
export function requireCadObjectFields(
  value: Record<string, unknown>,
  path: string,
  required: readonly string[],
  optional: readonly string[],
  fail: CadFieldFailure,
): void {
  for (const key of required) {
    if (!Object.hasOwn(value, key)) fail(`${path}.${key} 缺失`)
  }
  const allowed = new Set([...required, ...optional])
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) fail(`${path}.${key} 不是已支持字段`)
  }
}

/**
 * 校验 `<prefix>@<64 位小写十六进制>` 形式的不可变 JSON 引用。
 * @param value - 待校验值。
 * @param prefix - 引用前缀，例如 `cad_source_bundle`。
 * @param path - 面向调用方的字段路径。
 * @param fail - 以所属领域的错误分类抛出校验失败。
 * @returns 校验通过时不返回值，并把值收窄为 `SourceContentRef`。
 */
export function assertImmutableJsonRef(
  value: unknown,
  prefix: string,
  path: string,
  fail: CadFieldFailure,
): asserts value is SourceContentRef {
  if (!isRecord(value)) fail(`${path} 必须是不可变引用对象`)
  requireCadObjectFields(value, path, ['ref', 'sha256', 'mediaType'], [], fail)
  const sha256 = value['sha256']
  if (
    typeof sha256 !== 'string'
    || !SHA256.test(sha256)
    || value['ref'] !== `${prefix}@${sha256}`
    || value['mediaType'] !== 'application/json'
  ) fail(`${path} 必须是 ${prefix}@<64 位摘要> 与 application/json`)
}

/**
 * 校验案件或项目作用域，字段不能混用且文本不能含控制符。
 * @param value - 待校验值。
 * @param path - 面向调用方的作用域路径。
 * @param fail - 以所属领域的错误分类抛出校验失败。
 * @returns 校验通过时不返回值，并把值收窄为 `CadSourceScope`。
 */
export function assertCadSourceScope(value: unknown, path: string, fail: CadFieldFailure): asserts value is CadSourceScope {
  if (!isRecord(value)) fail(`${path} 必须是对象`)
  if (value['scopeType'] === 'case') {
    if (
      Object.keys(value).length !== 2
      || typeof value['caseId'] !== 'string'
      || value['caseId'].trim() === ''
      || CONTROL.test(value['caseId'])
    ) fail(`${path} 的 case 作用域必须且只能含非空 caseId`)
    return
  }
  if (value['scopeType'] === 'project') {
    if (
      Object.keys(value).length !== 3
      || typeof value['matterId'] !== 'string'
      || value['matterId'].trim() === ''
      || typeof value['projectId'] !== 'string'
      || value['projectId'].trim() === ''
      || CONTROL.test(value['matterId'])
      || CONTROL.test(value['projectId'])
    ) fail(`${path} 的 project 作用域必须且只能含非空 matterId 与 projectId`)
    return
  }
  fail(`${path}.scopeType 必须是 case 或 project`)
}
