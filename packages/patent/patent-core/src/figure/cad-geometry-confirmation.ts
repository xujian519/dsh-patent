/**
 * 权项几何事实的专业确认负载。
 *
 * 负载由专业人员给出“支持 / 不支持 / 待确认”结论，并由宿主签发的
 * `evidence-confirmation` receipt 绑定其 canonical `evidenceDigest`；普通 JSON
 * 字段、几何观察结果本身都不能产生确认结论。
 * @module @deepseek-ai/dsh-patent-core/figure/cad-geometry-confirmation
 */

import { HarnessError } from '@deepseek-ai/dsh-error'
import { canonicalJson, contentDigest } from './digest.ts'
import type { CaseId } from './pdir.ts'

/** 专业人员对一条几何事实支持关系的结论。 */
export type CadClaimDecision = 'supported' | 'unsupported' | 'pending'

/** 一条特征到事实的专业结论。 */
export type CadClaimConclusion = {
  readonly featureRef: string
  readonly factSha256: string
  readonly decision: CadClaimDecision
  readonly rationale: string
}

/** 一条专业确认负载；`evidenceDigest` 只由本对象计算。 */
export type CadClaimConfirmation = {
  readonly version: 1
  readonly caseId: CaseId
  readonly conclusions: readonly CadClaimConclusion[]
  readonly bundleSha256: string
  readonly mappingSha256?: string
  readonly stateSha256?: string
}

/** 确认负载错误分类。 */
export type CadClaimConfirmationErrorCode =
  | 'CAD_CLAIM_CONFIRMATION_INVALID_JSON'
  | 'CAD_CLAIM_CONFIRMATION_UNSUPPORTED_VERSION'
  | 'CAD_CLAIM_CONFIRMATION_INVALID_FIELD'

/** 确认负载无法解析或违反字段约束。 */
export class CadClaimConfirmationError extends HarnessError {
  declare readonly code: CadClaimConfirmationErrorCode

  /**
   * @param code - 稳定错误分类。
   * @param message - 面向调用方的具体原因。
   */
  constructor(code: CadClaimConfirmationErrorCode, message: string) {
    super(message, code)
    this.name = 'CadClaimConfirmationError'
  }
}

const SHA256 = /^[0-9a-f]{64}$/u
const CONTROL = /[\u0000-\u001f\u007f]/u
const DECISIONS: readonly CadClaimDecision[] = ['supported', 'unsupported', 'pending']

function fail(code: CadClaimConfirmationErrorCode, message: string): never {
  throw new CadClaimConfirmationError(code, message)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function record(value: unknown, path: string): Record<string, unknown> {
  if (!isRecord(value)) fail('CAD_CLAIM_CONFIRMATION_INVALID_FIELD', `${path} 必须是对象`)
  return value
}

function requireKeys(value: Record<string, unknown>, path: string, required: readonly string[], optional: readonly string[] = []): void {
  for (const key of required) {
    if (!Object.hasOwn(value, key)) fail('CAD_CLAIM_CONFIRMATION_INVALID_FIELD', `${path}.${key} 缺失`)
  }
  const allowed = new Set([...required, ...optional])
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) fail('CAD_CLAIM_CONFIRMATION_INVALID_FIELD', `${path}.${key} 不是已支持字段`)
  }
}

function text(value: unknown, path: string): string {
  if (typeof value !== 'string' || value.trim() === '' || CONTROL.test(value)) {
    fail('CAD_CLAIM_CONFIRMATION_INVALID_FIELD', `${path} 必须是非空安全字符串`)
  }
  return value
}

function digest(value: unknown, path: string): string {
  const result = text(value, path)
  if (!SHA256.test(result)) fail('CAD_CLAIM_CONFIRMATION_INVALID_FIELD', `${path} 必须是完整 64 位摘要`)
  return result
}

/**
 * 校验专业确认负载。
 * @param value - 待校验值。
 * @returns 校验通过时不返回值。
 * @throws CadClaimConfirmationError 字段、结论、理由或摘要非法时。
 */
export function assertCadClaimConfirmation(value: unknown): asserts value is CadClaimConfirmation {
  const confirmation = record(value, 'confirmation')
  if (!Object.hasOwn(confirmation, 'version')) {
    fail('CAD_CLAIM_CONFIRMATION_UNSUPPORTED_VERSION', 'confirmation.version 缺失')
  }
  if (confirmation['version'] !== 1) {
    fail('CAD_CLAIM_CONFIRMATION_UNSUPPORTED_VERSION', `confirmation.version 只支持 1，收到 ${String(confirmation['version'])}`)
  }
  requireKeys(confirmation, 'confirmation', [
    'version', 'caseId', 'conclusions', 'bundleSha256',
  ], ['mappingSha256', 'stateSha256'])
  text(confirmation['caseId'], 'confirmation.caseId')
  digest(confirmation['bundleSha256'], 'confirmation.bundleSha256')
  if (confirmation['mappingSha256'] !== undefined) digest(confirmation['mappingSha256'], 'confirmation.mappingSha256')
  if (confirmation['stateSha256'] !== undefined) digest(confirmation['stateSha256'], 'confirmation.stateSha256')
  if (!Array.isArray(confirmation['conclusions']) || confirmation['conclusions'].length === 0) {
    fail('CAD_CLAIM_CONFIRMATION_INVALID_FIELD', 'confirmation.conclusions 必须是非空数组')
  }
  const seen = new Set<string>()
  for (const [index, raw] of confirmation['conclusions'].entries()) {
    const path = `confirmation.conclusions[${String(index)}]`
    const conclusion = record(raw, path)
    requireKeys(conclusion, path, ['featureRef', 'factSha256', 'decision', 'rationale'])
    const featureRef = text(conclusion['featureRef'], `${path}.featureRef`)
    const factSha256 = digest(conclusion['factSha256'], `${path}.factSha256`)
    if (typeof conclusion['decision'] !== 'string'
      || !DECISIONS.includes(conclusion['decision'] as CadClaimDecision)) {
      fail('CAD_CLAIM_CONFIRMATION_INVALID_FIELD', `${path}.decision 必须是 ${DECISIONS.join('、')}`)
    }
    text(conclusion['rationale'], `${path}.rationale`)
    const key = `${featureRef}\u0000${factSha256}`
    if (seen.has(key)) fail('CAD_CLAIM_CONFIRMATION_INVALID_FIELD', `${path} 重复确认同一特征与事实`)
    seen.add(key)
  }
}

/**
 * 解析并校验专业确认负载 JSON。
 * @param source - JSON 正文。
 * @returns 已校验负载。
 */
export function parseCadClaimConfirmationJson(source: string): CadClaimConfirmation {
  let parsed: unknown
  try {
    parsed = JSON.parse(source)
  } catch {
    fail('CAD_CLAIM_CONFIRMATION_INVALID_JSON', '专业确认负载不是合法 JSON')
  }
  assertCadClaimConfirmation(parsed)
  return parsed
}

/**
 * 以 canonical JSON 序列化专业确认负载。
 * @param confirmation - 已校验负载。
 * @returns 稳定 UTF-8 文本。
 */
export function serializeCadClaimConfirmation(confirmation: CadClaimConfirmation): string {
  assertCadClaimConfirmation(confirmation)
  return canonicalJson(confirmation)
}

/**
 * 计算绑定到 `evidence-confirmation` receipt 的摘要。
 * @param confirmation - 已校验专业确认负载。
 * @returns canonical JSON 的完整内容摘要。
 */
export function cadClaimConfirmationDigest(confirmation: CadClaimConfirmation): string {
  assertCadClaimConfirmation(confirmation)
  return contentDigest(confirmation)
}
