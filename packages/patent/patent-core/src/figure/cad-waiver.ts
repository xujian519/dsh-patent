/**
 * CAD 几何准入豁免记录的纯类型、严格读取与内容摘要。
 *
 * 豁免是作者或代理师对明确阻断项的有限授权，必须绑定作用域、检查 id、规则版本
 * 与模型身份。记录本身不是审批凭证；只有专用 `cad-admission-waiver` receipt 才能
 * 证明部署授权主体放行。
 * @module @deepseek-ai/dsh-patent-core/figure/cad-waiver
 */

import { HarnessError } from '@deepseek-ai/dsh-error'
import { canonicalJson, sha256Hex } from './digest.ts'
import type { CadSourceScope } from './cad-source.ts'

/** 一条精确的检查豁免。 */
export type CadAdmissionWaiverEntry = {
  readonly checkId: string
  readonly ruleVersion: number
}

/** 豁免绑定的不可变 CAD 身份。 */
export type CadAdmissionWaiverTarget = {
  readonly bundleSha256: string
  readonly mappingSha256?: string
  readonly modelSha256: string
}

/** 不可变 CAD 准入豁免记录。 */
export type CadAdmissionWaiver = {
  readonly schemaVersion: 1
  readonly scope: CadSourceScope
  readonly target: CadAdmissionWaiverTarget
  readonly waives: readonly CadAdmissionWaiverEntry[]
  readonly reason: string
  /** 可选 ISO 8601 失效时刻；省略时只受作用域与身份版本约束。 */
  readonly validUntil?: string
}

/** 豁免记录的稳定错误分类。 */
export type CadWaiverErrorCode =
  | 'CAD_WAIVER_INVALID_JSON'
  | 'CAD_WAIVER_UNSUPPORTED_VERSION'
  | 'CAD_WAIVER_INVALID_FIELD'

/** 豁免记录无法解析或违反字段约束。 */
export class CadWaiverError extends HarnessError {
  /** 稳定错误分类。 */
  declare readonly code: CadWaiverErrorCode

  /**
   * @param code - 稳定错误分类。
   * @param message - 面向调用方的具体原因。
   */
  constructor(code: CadWaiverErrorCode, message: string) {
    super(message, code)
    this.name = 'CadWaiverError'
  }
}

const SHA256 = /^[0-9a-f]{64}$/u
const CONTROL = /[\u0000-\u001f\u007f]/u
const CHECK_ID = /^cad-[a-z0-9]+(?:-[a-z0-9]+)*$/u

function fail(code: CadWaiverErrorCode, message: string): never {
  throw new CadWaiverError(code, message)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function record(value: unknown, path: string): Record<string, unknown> {
  if (!isRecord(value)) fail('CAD_WAIVER_INVALID_FIELD', `${path} 必须是对象`)
  return value
}

function requireKeys(value: Record<string, unknown>, path: string, required: readonly string[], optional: readonly string[] = []): void {
  for (const key of required) {
    if (!Object.hasOwn(value, key)) fail('CAD_WAIVER_INVALID_FIELD', `${path}.${key} 缺失`)
  }
  const allowed = new Set([...required, ...optional])
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) fail('CAD_WAIVER_INVALID_FIELD', `${path}.${key} 不是已支持字段`)
  }
}

function text(value: unknown, path: string): string {
  if (typeof value !== 'string' || value.trim() === '' || CONTROL.test(value)) {
    fail('CAD_WAIVER_INVALID_FIELD', `${path} 必须是非空安全字符串`)
  }
  return value
}

function digest(value: unknown, path: string): string {
  const result = text(value, path)
  if (!SHA256.test(result)) fail('CAD_WAIVER_INVALID_FIELD', `${path} 必须是完整 64 位摘要`)
  return result
}

function assertScope(value: unknown): asserts value is CadSourceScope {
  const scope = record(value, 'waiver.scope')
  if (scope['scopeType'] === 'case') {
    requireKeys(scope, 'waiver.scope', ['scopeType', 'caseId'])
    text(scope['caseId'], 'waiver.scope.caseId')
    return
  }
  if (scope['scopeType'] === 'project') {
    requireKeys(scope, 'waiver.scope', ['scopeType', 'matterId', 'projectId'])
    text(scope['matterId'], 'waiver.scope.matterId')
    text(scope['projectId'], 'waiver.scope.projectId')
    return
  }
  fail('CAD_WAIVER_INVALID_FIELD', 'waiver.scope.scopeType 必须是 case 或 project')
}

/**
 * 校验豁免记录的字段、精确范围和目标摘要。
 * @param value - 待校验值。
 * @returns 校验通过时不返回值。
 * @throws CadWaiverError 空范围、通配 checkId、版本或目标摘要非法时。
 */
export function assertCadAdmissionWaiver(value: unknown): asserts value is CadAdmissionWaiver {
  const waiver = record(value, 'waiver')
  if (!Object.hasOwn(waiver, 'schemaVersion')) fail('CAD_WAIVER_UNSUPPORTED_VERSION', 'waiver.schemaVersion 缺失')
  if (waiver['schemaVersion'] !== 1) {
    fail('CAD_WAIVER_UNSUPPORTED_VERSION', `waiver.schemaVersion 只支持 1，收到 ${String(waiver['schemaVersion'])}`)
  }
  requireKeys(waiver, 'waiver', ['schemaVersion', 'scope', 'target', 'waives', 'reason'], ['validUntil'])
  assertScope(waiver['scope'])
  const target = record(waiver['target'], 'waiver.target')
  requireKeys(target, 'waiver.target', ['bundleSha256', 'modelSha256'], ['mappingSha256'])
  digest(target['bundleSha256'], 'waiver.target.bundleSha256')
  digest(target['modelSha256'], 'waiver.target.modelSha256')
  if (target['mappingSha256'] !== undefined) digest(target['mappingSha256'], 'waiver.target.mappingSha256')
  if (!Array.isArray(waiver['waives']) || waiver['waives'].length === 0) {
    fail('CAD_WAIVER_INVALID_FIELD', 'waiver.waives 必须是非空数组')
  }
  const seen = new Set<string>()
  for (const [index, entry] of waiver['waives'].entries()) {
    const path = `waiver.waives[${String(index)}]`
    const item = record(entry, path)
    requireKeys(item, path, ['checkId', 'ruleVersion'])
    const checkId = text(item['checkId'], `${path}.checkId`)
    if (checkId === '*' || !CHECK_ID.test(checkId)) {
      fail('CAD_WAIVER_INVALID_FIELD', `${path}.checkId 必须是精确的 cad-* 检查标识，不能使用通配符`)
    }
    if (typeof item['ruleVersion'] !== 'number' || !Number.isInteger(item['ruleVersion']) || item['ruleVersion'] < 1) {
      fail('CAD_WAIVER_INVALID_FIELD', `${path}.ruleVersion 必须是正整数`)
    }
    const key = `${checkId}@${String(item['ruleVersion'])}`
    if (seen.has(key)) fail('CAD_WAIVER_INVALID_FIELD', `${path} 与前面的豁免项重复`)
    seen.add(key)
  }
  text(waiver['reason'], 'waiver.reason')
  if (waiver['validUntil'] !== undefined) {
    const until = text(waiver['validUntil'], 'waiver.validUntil')
    if (!until.includes('T') || !Number.isFinite(Date.parse(until))) {
      fail('CAD_WAIVER_INVALID_FIELD', 'waiver.validUntil 必须是带时间的 ISO 8601 字符串')
    }
  }
}

/**
 * 解析并校验豁免记录 JSON。
 * @param source - JSON 正文。
 * @returns 已校验的豁免记录。
 */
export function parseCadAdmissionWaiverJson(source: string): CadAdmissionWaiver {
  let parsed: unknown
  try {
    parsed = JSON.parse(source)
  } catch {
    fail('CAD_WAIVER_INVALID_JSON', 'CAD 准入豁免记录不是合法 JSON')
  }
  assertCadAdmissionWaiver(parsed)
  return parsed
}

/**
 * 以 canonical JSON 序列化豁免记录。
 * @param waiver - 已校验记录。
 * @returns 稳定字节文本。
 */
export function serializeCadAdmissionWaiver(waiver: CadAdmissionWaiver): string {
  assertCadAdmissionWaiver(waiver)
  return canonicalJson(waiver)
}

/**
 * 计算绑定到审批 receipt 的豁免记录摘要。
 * @param waiver - 已校验豁免记录。
 * @returns canonical UTF-8 正文的 64 位小写 SHA-256。
 */
export function cadAdmissionWaiverDigest(waiver: CadAdmissionWaiver): string {
  return sha256Hex(serializeCadAdmissionWaiver(waiver))
}

/**
 * 构造独立 CAD 资源目录使用的豁免记录引用。
 * @param waiver - 已校验豁免记录。
 * @returns `cad_admission_waiver@<摘要>`。
 */
export function cadAdmissionWaiverRef(waiver: CadAdmissionWaiver): string {
  return `cad_admission_waiver@${cadAdmissionWaiverDigest(waiver)}`
}
