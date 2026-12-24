/**
 * `cad_binding_table` v1：把稳定部件身份绑定到提供方 CAD 对象与固定锚点规则。
 *
 * 世界坐标、面编号或标号只可作为规则参数或诊断提示；长期身份只来自指定登记的
 * `componentId`。本模块只做纯字段与跨登记校验，不读文件也不调用 CAD。
 * @module @deepseek-ai/dsh-patent-core/figure/cad-binding
 */

import { HarnessError } from '@deepseek-ai/dsh-error'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type { CadComponentRegistry } from './cad-component-registry.ts'
import { assertCadComponentRegistry } from './cad-component-registry.ts'
import type { CadSourceScope } from './cad-source.ts'
import type { SourceContentRef } from './pdir.ts'
import { canonicalJson } from './digest.ts'

/** 锚点解析状态。 */
export type CadBindingResolutionStatus = 'resolved' | 'ambiguous' | 'missing' | 'not_assessed'

/** 映射行在装配关系中的角色。 */
export type CadBindingRole = 'part' | 'subassembly' | 'feature'

/** 一条可重复解析的锚点规则。 */
export type CadAnchorRule = {
  readonly ruleId: string
  readonly kind: string
  readonly params?: Readonly<Record<string, JsonValue>>
}

/** 映射行可选的上一次解析结果。 */
export type CadBindingResolution = {
  readonly bundle: SourceContentRef
  readonly status: CadBindingResolutionStatus
}

/** 一行稳定部件到 CAD 对象的绑定。 */
export type CadBindingRow = {
  readonly componentId: string
  readonly providerId: string
  readonly cadObject: string
  readonly role: CadBindingRole
  readonly anchorRules: readonly CadAnchorRule[]
  readonly resolution?: CadBindingResolution
}

/** 不可变映射表正文。 */
export type CadBindingTable = {
  readonly schemaVersion: 1
  readonly scope: CadSourceScope
  readonly componentRegistry: SourceContentRef
  readonly rows: readonly CadBindingRow[]
}

/** 映射表解析错误分类。 */
export type CadBindingErrorCode =
  | 'CAD_BINDING_INVALID_JSON'
  | 'CAD_BINDING_UNSUPPORTED_VERSION'
  | 'CAD_BINDING_INVALID_FIELD'
  | 'CAD_BINDING_INVALID_SCOPE'
  | 'CAD_BINDING_COMPONENT_UNREGISTERED'
  | 'CAD_BINDING_DUPLICATE_COMPONENT'
  | 'CAD_BINDING_DUPLICATE_RULE'
  | 'CAD_BINDING_INVALID_CAD_OBJECT'

/** 映射表无法解析或违反字段约束。 */
export class CadBindingError extends HarnessError {
  declare readonly code: CadBindingErrorCode

  /**
   * @param code - 稳定错误分类。
   * @param message - 面向调用方的具体原因。
   */
  constructor(code: CadBindingErrorCode, message: string) {
    super(message, code)
    this.name = 'CadBindingError'
  }
}

const CONTROL = /[\u0000-\u001f\u007f]/u
const SAFE_TOKEN = /^[A-Za-z][A-Za-z0-9_.:-]{0,127}$/u
const SHA256 = /^[0-9a-f]{64}$/u
const STATUSES: readonly CadBindingResolutionStatus[] = ['resolved', 'ambiguous', 'missing', 'not_assessed']
const ROLES: readonly CadBindingRole[] = ['part', 'subassembly', 'feature']

function fail(code: CadBindingErrorCode, message: string): never {
  throw new CadBindingError(code, message)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function requireKeys(value: Record<string, unknown>, path: string, required: readonly string[], optional: readonly string[] = []): void {
  for (const key of required) if (!Object.hasOwn(value, key)) fail('CAD_BINDING_INVALID_FIELD', `${path}.${key} 缺失`)
  const allowed = new Set([...required, ...optional])
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) fail('CAD_BINDING_INVALID_FIELD', `${path}.${key} 不是已支持字段`)
  }
}

function assertJsonValue(value: unknown, path: string, depth: number): asserts value is JsonValue {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) fail('CAD_BINDING_INVALID_FIELD', `${path} 必须是有限数`)
    return
  }
  if (depth > 4) fail('CAD_BINDING_INVALID_FIELD', `${path} 嵌套过深`)
  if (Array.isArray(value)) {
    for (const [index, entry] of value.entries()) {
      assertJsonValue(entry, `${path}[${String(index)}]`, depth + 1)
    }
    return
  }
  if (!isRecord(value)) fail('CAD_BINDING_INVALID_FIELD', `${path} 必须是 JSON 值`)
  for (const [key, entry] of Object.entries(value)) {
    if (key.trim() === '' || CONTROL.test(key)) fail('CAD_BINDING_INVALID_FIELD', `${path} 含非法参数名`)
    assertJsonValue(entry, `${path}.${key}`, depth + 1)
  }
}

function assertScope(value: unknown): asserts value is CadSourceScope {
  if (!isRecord(value)) fail('CAD_BINDING_INVALID_SCOPE', 'binding.scope 必须是对象')
  if (value['scopeType'] === 'case') {
    if (Object.keys(value).length !== 2 || typeof value['caseId'] !== 'string' || value['caseId'].trim() === '' || CONTROL.test(value['caseId'])) {
      fail('CAD_BINDING_INVALID_SCOPE', 'binding.scope 的 case 作用域必须且只能含非空 caseId')
    }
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
    ) fail('CAD_BINDING_INVALID_SCOPE', 'binding.scope 的 project 作用域必须且只能含非空 matterId 与 projectId')
    return
  }
  fail('CAD_BINDING_INVALID_SCOPE', 'binding.scope.scopeType 必须是 case 或 project')
}

function assertReference(value: unknown, prefix: string, path: string): asserts value is SourceContentRef {
  if (!isRecord(value)) fail('CAD_BINDING_INVALID_FIELD', `${path} 必须是不可变引用对象`)
  requireKeys(value, path, ['ref', 'sha256', 'mediaType'])
  const sha256 = value['sha256']
  if (
    typeof sha256 !== 'string'
    || !SHA256.test(sha256)
    || value['ref'] !== `${prefix}@${sha256}`
    || value['mediaType'] !== 'application/json'
  ) fail('CAD_BINDING_INVALID_FIELD', `${path} 必须是 ${prefix}@<64 位摘要> 与 application/json`)
}

/**
 * 校验映射表与其引用登记版本的跨对象约束。
 * @param value - 待校验值。
 * @param registry - 指定版本的部件登记。
 * @returns 断言通过时不返回值；失败时抛 CadBindingError。
 * @throws CadBindingError 字段、作用域、身份或规则非法时。
 */
export function assertCadBindingTable(
  value: unknown,
  registry: CadComponentRegistry,
): asserts value is CadBindingTable {
  assertCadComponentRegistry(registry)
  if (!isRecord(value)) fail('CAD_BINDING_INVALID_FIELD', 'CAD 映射表必须是对象')
  if (value['schemaVersion'] !== 1) fail('CAD_BINDING_UNSUPPORTED_VERSION', `不支持的 CAD 映射表版本：${JSON.stringify(value['schemaVersion'])}`)
  requireKeys(value, 'binding', ['schemaVersion', 'scope', 'componentRegistry', 'rows'])
  assertScope(value['scope'])
  if (canonicalJson(value['scope']) !== canonicalJson(registry.scope)) {
    fail('CAD_BINDING_INVALID_SCOPE', '映射表作用域与部件登记版本作用域不一致')
  }
  assertReference(value['componentRegistry'], 'cad_component_registry', 'binding.componentRegistry')
  if (!Array.isArray(value['rows'])) fail('CAD_BINDING_INVALID_FIELD', 'binding.rows 必须是数组')
  const registered = new Set(registry.components.map(component => component.componentId))
  const seenComponents = new Set<string>()
  for (const [index, raw] of value['rows'].entries()) {
    const path = `binding.rows[${String(index)}]`
    if (!isRecord(raw)) fail('CAD_BINDING_INVALID_FIELD', `${path} 必须是对象`)
    requireKeys(raw, path, ['componentId', 'providerId', 'cadObject', 'role', 'anchorRules'], ['resolution'])
    const componentId = raw['componentId']
    if (typeof componentId !== 'string' || !registered.has(componentId)) {
      fail('CAD_BINDING_COMPONENT_UNREGISTERED', `${path}.componentId 不在指定登记版本中：${JSON.stringify(componentId)}`)
    }
    if (seenComponents.has(componentId)) fail('CAD_BINDING_DUPLICATE_COMPONENT', `${path}.componentId 重复：${componentId}`)
    seenComponents.add(componentId)
    if (typeof raw['providerId'] !== 'string' || !SAFE_TOKEN.test(raw['providerId'])) {
      fail('CAD_BINDING_INVALID_FIELD', `${path}.providerId 必须是安全标识`)
    }
    const cadObject = raw['cadObject']
    if (
      typeof cadObject !== 'string'
      || cadObject.trim() === ''
      || cadObject.length > 512
      || CONTROL.test(cadObject)
      || /^Face\d+$/u.test(cadObject)
    ) fail('CAD_BINDING_INVALID_CAD_OBJECT', `${path}.cadObject 必须是不透明、非空且不含控制符的 CAD 对象引用；裸 Face 编号不能作为长期标识`)
    if (typeof raw['role'] !== 'string' || !(ROLES as readonly string[]).includes(raw['role'])) {
      fail('CAD_BINDING_INVALID_FIELD', `${path}.role 非法`)
    }
    if (!Array.isArray(raw['anchorRules']) || raw['anchorRules'].length === 0 || raw['anchorRules'].length > 32) {
      fail('CAD_BINDING_INVALID_FIELD', `${path}.anchorRules 必须是 1–32 条规则`)
    }
    const ruleIds = new Set<string>()
    for (const [ruleIndex, rule] of raw['anchorRules'].entries()) {
      const rulePath = `${path}.anchorRules[${String(ruleIndex)}]`
      if (!isRecord(rule)) fail('CAD_BINDING_INVALID_FIELD', `${rulePath} 必须是对象`)
      requireKeys(rule, rulePath, ['ruleId', 'kind'], ['params'])
      const ruleId = rule['ruleId']
      if (typeof ruleId !== 'string' || !SAFE_TOKEN.test(ruleId)) fail('CAD_BINDING_INVALID_FIELD', `${rulePath}.ruleId 必须是安全标识`)
      if (ruleIds.has(ruleId)) fail('CAD_BINDING_DUPLICATE_RULE', `${rulePath}.ruleId 在同一行重复：${ruleId}`)
      ruleIds.add(ruleId)
      if (typeof rule['kind'] !== 'string' || !SAFE_TOKEN.test(rule['kind'])) {
        fail('CAD_BINDING_INVALID_FIELD', `${rulePath}.kind 必须是安全标识`)
      }
      if (rule['params'] !== undefined) {
        if (!isRecord(rule['params'])) fail('CAD_BINDING_INVALID_FIELD', `${rulePath}.params 必须是对象`)
        assertJsonValue(rule['params'], `${rulePath}.params`, 0)
      }
    }
    if (raw['resolution'] !== undefined) {
      const resolution = raw['resolution']
      if (!isRecord(resolution)) fail('CAD_BINDING_INVALID_FIELD', `${path}.resolution 必须是对象`)
      requireKeys(resolution, `${path}.resolution`, ['bundle', 'status'])
      assertReference(resolution['bundle'], 'cad_source_bundle', `${path}.resolution.bundle`)
      if (typeof resolution['status'] !== 'string' || !(STATUSES as readonly string[]).includes(resolution['status'])) {
        fail('CAD_BINDING_INVALID_FIELD', `${path}.resolution.status 非法`)
      }
    }
  }
}

/**
 * 解析映射表并核对指定登记版本。
 * @param text - JSON 文本。
 * @param registry - 映射引用的指定版本部件登记。
 * @returns 校验后的映射表。
 * @throws CadBindingError JSON 或绑定非法时。
 */
export function parseCadBindingTableJson(text: string, registry: CadComponentRegistry): CadBindingTable {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    fail('CAD_BINDING_INVALID_JSON', 'CAD 映射表不是合法 JSON')
  }
  assertCadBindingTable(parsed, registry)
  return parsed
}

/**
 * 校验并规范化序列化映射表。
 * @param table - 待保存映射表。
 * @param registry - 指定版本部件登记。
 * @returns canonical JSON。
 */
export function serializeCadBindingTable(table: CadBindingTable, registry: CadComponentRegistry): string {
  assertCadBindingTable(table, registry)
  return canonicalJson(table)
}
