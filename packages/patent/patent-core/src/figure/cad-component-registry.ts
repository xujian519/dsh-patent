/**
 * 独立 CAD 部件登记：不可变 `componentId`、当前名称、别名、状态与显式旧身份迁移。
 *
 * 登记表不保存标号；标号由附图标记表另行分配。只有宿主创建的 `cmp_*` 身份有效，
 * 纯数字标号、名称或 CAD 内部拓扑编号不能冒充登记身份。
 * @module @deepseek-ai/dsh-patent-core/figure/cad-component-registry
 */

import { HarnessError } from '@deepseek-ai/dsh-error'
import { canonicalJson } from './digest.ts'
import type { CadSourceScope } from './cad-source.ts'

/** 部件登记中的生命状态。 */
export type CadComponentStatus = 'active' | 'disabled'

/** 一个稳定部件身份；后续名称、别名或状态变化产生新的登记版本。 */
export type CadComponentRecord = {
  readonly componentId: string
  readonly name: string
  readonly aliases: readonly string[]
  readonly status: CadComponentStatus
}

/** 调用方逐项确认的旧身份迁移记录。 */
export type CadComponentMigration = {
  readonly legacyComponentId: string
  readonly legacyNumeral: string
  readonly componentId: string
  readonly confirmed: true
}

/** 不可变部件登记正文。 */
export type CadComponentRegistry = {
  readonly schemaVersion: 1
  readonly scope: CadSourceScope
  readonly components: readonly CadComponentRecord[]
  readonly legacyMigrations?: readonly CadComponentMigration[]
}

/** 部件登记解析错误分类。 */
export type CadComponentRegistryErrorCode =
  | 'CAD_COMPONENT_REGISTRY_INVALID_JSON'
  | 'CAD_COMPONENT_REGISTRY_UNSUPPORTED_VERSION'
  | 'CAD_COMPONENT_REGISTRY_INVALID_FIELD'
  | 'CAD_COMPONENT_REGISTRY_INVALID_SCOPE'
  | 'CAD_COMPONENT_REGISTRY_INVALID_COMPONENT_ID'
  | 'CAD_COMPONENT_REGISTRY_DUPLICATE_COMPONENT'
  | 'CAD_COMPONENT_REGISTRY_INVALID_MIGRATION'

/** 部件登记无法解析或违反字段约束。 */
export class CadComponentRegistryError extends HarnessError {
  declare readonly code: CadComponentRegistryErrorCode

  /**
   * @param code - 稳定错误分类。
   * @param message - 面向调用方的具体原因。
   */
  constructor(code: CadComponentRegistryErrorCode, message: string) {
    super(message, code)
    this.name = 'CadComponentRegistryError'
  }
}

const COMPONENT_ID = /^cmp_[A-Za-z0-9][A-Za-z0-9_-]{2,63}$/u
const CONTROL = /[\u0000-\u001f\u007f]/u

function fail(code: CadComponentRegistryErrorCode, message: string): never {
  throw new CadComponentRegistryError(code, message)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function requireKeys(value: Record<string, unknown>, path: string, required: readonly string[], optional: readonly string[] = []): void {
  for (const key of required) if (!Object.hasOwn(value, key)) fail('CAD_COMPONENT_REGISTRY_INVALID_FIELD', `${path}.${key} 缺失`)
  const allowed = new Set([...required, ...optional])
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) fail('CAD_COMPONENT_REGISTRY_INVALID_FIELD', `${path}.${key} 不是已支持字段`)
  }
}

function requireText(value: unknown, path: string, max = 256): string {
  if (typeof value !== 'string' || value.trim() === '' || value.length > max || CONTROL.test(value)) {
    fail('CAD_COMPONENT_REGISTRY_INVALID_FIELD', `${path} 必须是不超过 ${String(max)} 字符且不含控制符的非空字符串`)
  }
  return value
}

/** 校验作用域判别联合；案件与项目字段不能混用。 */
function assertScope(value: unknown, path: string): asserts value is CadSourceScope {
  if (!isRecord(value)) fail('CAD_COMPONENT_REGISTRY_INVALID_SCOPE', `${path} 必须是对象`)
  if (value['scopeType'] === 'case') {
    if (Object.keys(value).length !== 2 || typeof value['caseId'] !== 'string' || value['caseId'].trim() === '' || CONTROL.test(value['caseId'])) {
      fail('CAD_COMPONENT_REGISTRY_INVALID_SCOPE', `${path} 的 case 作用域必须且只能含非空 caseId`)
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
    ) fail('CAD_COMPONENT_REGISTRY_INVALID_SCOPE', `${path} 的 project 作用域必须且只能含非空 matterId 与 projectId`)
    return
  }
  fail('CAD_COMPONENT_REGISTRY_INVALID_SCOPE', `${path}.scopeType 必须是 case 或 project`)
}

/**
 * 校验任意值是否为合法部件登记。
 * @param value - 待校验值。
 * @returns 断言通过时不返回值；失败时抛 CadComponentRegistryError。
 */
export function assertCadComponentRegistry(value: unknown): asserts value is CadComponentRegistry {
  if (!isRecord(value)) fail('CAD_COMPONENT_REGISTRY_INVALID_FIELD', 'CAD 部件登记必须是对象')
  if (value['schemaVersion'] !== 1) fail('CAD_COMPONENT_REGISTRY_UNSUPPORTED_VERSION', `不支持的 CAD 部件登记版本：${JSON.stringify(value['schemaVersion'])}`)
  requireKeys(value, 'registry', ['schemaVersion', 'scope', 'components'], ['legacyMigrations'])
  assertScope(value['scope'], 'registry.scope')
  if (!Array.isArray(value['components'])) fail('CAD_COMPONENT_REGISTRY_INVALID_FIELD', 'registry.components 必须是数组')
  const ids = new Set<string>()
  for (const [index, raw] of value['components'].entries()) {
    const path = `registry.components[${String(index)}]`
    if (!isRecord(raw)) fail('CAD_COMPONENT_REGISTRY_INVALID_FIELD', `${path} 必须是对象`)
    requireKeys(raw, path, ['componentId', 'name', 'aliases', 'status'])
    const componentId = raw['componentId']
    if (typeof componentId !== 'string' || !COMPONENT_ID.test(componentId)) {
      fail('CAD_COMPONENT_REGISTRY_INVALID_COMPONENT_ID', `${path}.componentId 必须是宿主创建的 cmp_* 身份`)
    }
    if (ids.has(componentId)) fail('CAD_COMPONENT_REGISTRY_DUPLICATE_COMPONENT', `${path}.componentId 重复：${componentId}`)
    ids.add(componentId)
    requireText(raw['name'], `${path}.name`)
    if (!Array.isArray(raw['aliases'])) fail('CAD_COMPONENT_REGISTRY_INVALID_FIELD', `${path}.aliases 必须是数组`)
    const aliases = new Set<string>()
    for (const [aliasIndex, alias] of raw['aliases'].entries()) {
      const text = requireText(alias, `${path}.aliases[${String(aliasIndex)}]`)
      if (alias === raw['name'] || aliases.has(text)) fail('CAD_COMPONENT_REGISTRY_INVALID_FIELD', `${path}.aliases 不能重复名称或含重复别名`)
      aliases.add(text)
    }
    if (raw['status'] !== 'active' && raw['status'] !== 'disabled') {
      fail('CAD_COMPONENT_REGISTRY_INVALID_FIELD', `${path}.status 必须是 active 或 disabled`)
    }
  }
  if (value['legacyMigrations'] !== undefined) {
    if (!Array.isArray(value['legacyMigrations'])) fail('CAD_COMPONENT_REGISTRY_INVALID_MIGRATION', 'registry.legacyMigrations 必须是数组')
    const legacyKeys = new Set<string>()
    for (const [index, raw] of value['legacyMigrations'].entries()) {
      const path = `registry.legacyMigrations[${String(index)}]`
      if (!isRecord(raw)) fail('CAD_COMPONENT_REGISTRY_INVALID_MIGRATION', `${path} 必须是对象`)
      requireKeys(raw, path, ['legacyComponentId', 'legacyNumeral', 'componentId', 'confirmed'])
      const legacyId = requireText(raw['legacyComponentId'], `${path}.legacyComponentId`, 128)
      requireText(raw['legacyNumeral'], `${path}.legacyNumeral`, 64)
      const componentId = requireText(raw['componentId'], `${path}.componentId`, 128)
      if (raw['confirmed'] !== true) fail('CAD_COMPONENT_REGISTRY_INVALID_MIGRATION', `${path}.confirmed 必须为 true；未逐项确认的旧记录不能迁移`)
      if (!ids.has(componentId)) fail('CAD_COMPONENT_REGISTRY_INVALID_MIGRATION', `${path}.componentId 不在登记表中：${componentId}`)
      const key = `${legacyId}\u0000${String(raw['legacyNumeral'])}`
      if (legacyKeys.has(key)) fail('CAD_COMPONENT_REGISTRY_INVALID_MIGRATION', `${path} 重复迁移同一条旧记录`)
      legacyKeys.add(key)
    }
  }
}

/**
 * 解析并校验部件登记 JSON。
 * @param text - 已落盘 JSON 文本。
 * @returns 校验后的登记对象。
 * @throws CadComponentRegistryError JSON 或字段非法时。
 */
export function parseCadComponentRegistryJson(text: string): CadComponentRegistry {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    fail('CAD_COMPONENT_REGISTRY_INVALID_JSON', 'CAD 部件登记不是合法 JSON')
  }
  assertCadComponentRegistry(parsed)
  return parsed
}

/**
 * 以稳定键序序列化并校验部件登记。
 * @param registry - 待保存登记。
 * @returns 无空白 canonical JSON。
 */
export function serializeCadComponentRegistry(registry: CadComponentRegistry): string {
  assertCadComponentRegistry(registry)
  return canonicalJson(registry)
}

/**
 * 创建空登记；宿主随后通过登记操作加入部件。
 * @param scope - 案件或项目作用域。
 * @returns 空登记对象。
 */
export function createEmptyCadComponentRegistry(scope: CadSourceScope): CadComponentRegistry {
  const registry: CadComponentRegistry = { schemaVersion: 1, scope, components: [] }
  assertCadComponentRegistry(registry)
  return registry
}
