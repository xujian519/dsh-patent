/**
 * CAD 持久化对象共用的字段校验。
 *
 * 各资源保留自己的错误分类与文案前缀，只共享字段集合、作用域判别和原始对象判断。
 * @module @deepseek-ai/dsh-patent-core/figure/cad-field-validation
 */

import { isRecord } from '@deepseek-ai/dsh-value'
import type { CadSourceScope } from './cad-source.ts'

/** 以调用方领域错误报告一条字段错误。 */
export type CadFieldFailure = (message: string) => never

const CONTROL = /[\u0000-\u001f\u007f]/u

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
