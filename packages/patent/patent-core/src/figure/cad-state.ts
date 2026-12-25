/**
 * CAD 派生状态清单的纯类型、严格读取与规范化序列化。
 *
 * 清单记录作者明确选择的装配、工作或爆炸状态、作者参数、父来源与派生模型
 * 引用；它不判断状态是否符合法律或技术要求。本模块不读写文件，也不调用 CAD。
 * @module @deepseek-ai/dsh-patent-core/figure/cad-state
 */

import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { canonicalJson } from './digest.ts'
import type { CadSourceProvider, CadSourceScope } from './cad-source.ts'
import type { SourceContentRef, SourceMediaType } from './pdir.ts'

/** 作者可选择的派生状态类别。 */
export type CadStateType = 'assembled' | 'working' | 'exploded'

/** 不可变 CAD 派生状态清单。 */
export type CadStateManifest = {
  readonly schemaVersion: 1
  readonly scope: CadSourceScope
  readonly stateType: CadStateType
  /** 作者提供的关节值或其他派生参数；只接受有限 JSON 值。 */
  readonly authorParameters: Readonly<Record<string, JsonValue>>
  readonly parentBundle: SourceContentRef
  readonly provider: CadSourceProvider
  readonly derivedExport: SourceContentRef
}

/** 派生状态清单的稳定错误分类。 */
export type CadStateErrorCode =
  | 'CAD_STATE_INVALID_JSON'
  | 'CAD_STATE_UNSUPPORTED_VERSION'
  | 'CAD_STATE_INVALID_FIELD'
  | 'CAD_STATE_INVALID_REFERENCE'

/** 派生状态清单无法解析或违反字段约束。 */
export class CadStateError extends HarnessError {
  /** 稳定错误分类。 */
  declare readonly code: CadStateErrorCode

  /**
   * @param code - 稳定错误分类。
   * @param message - 面向调用方的具体原因。
   */
  constructor(code: CadStateErrorCode, message: string) {
    super(message, code)
    this.name = 'CadStateError'
  }
}

const SHA256 = /^[0-9a-f]{64}$/u
const CONTROL = /[\u0000-\u001f\u007f]/u
const STATES: readonly CadStateType[] = ['assembled', 'working', 'exploded']
const DERIVED_MEDIA: readonly SourceMediaType[] = ['model/step', 'model/iges', 'application/octet-stream']

function fail(code: CadStateErrorCode, message: string): never {
  throw new CadStateError(code, message)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function requireRecord(value: unknown, path: string): Record<string, unknown> {
  if (!isRecord(value)) fail('CAD_STATE_INVALID_FIELD', `${path} 必须是对象`)
  return value
}

function requireKeys(
  value: Record<string, unknown>,
  path: string,
  required: readonly string[],
  optional: readonly string[] = [],
): void {
  for (const key of required) {
    if (!Object.hasOwn(value, key)) fail('CAD_STATE_INVALID_FIELD', `${path}.${key} 缺失`)
  }
  const allowed = new Set([...required, ...optional])
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) fail('CAD_STATE_INVALID_FIELD', `${path}.${key} 不是已支持字段`)
  }
}

function requireString(value: unknown, path: string): string {
  if (typeof value !== 'string' || value.trim() === '') fail('CAD_STATE_INVALID_FIELD', `${path} 必须是非空字符串`)
  if (CONTROL.test(value)) fail('CAD_STATE_INVALID_FIELD', `${path} 不能包含控制字符`)
  return value
}

function assertJsonValue(value: unknown, path: string): asserts value is JsonValue {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) fail('CAD_STATE_INVALID_FIELD', `${path} 必须是有限数`)
    return
  }
  if (Array.isArray(value)) {
    value.forEach((entry, index) => { assertJsonValue(entry, `${path}[${String(index)}]`) })
    return
  }
  if (isRecord(value)) {
    for (const [key, entry] of Object.entries(value)) {
      if (CONTROL.test(key)) fail('CAD_STATE_INVALID_FIELD', `${path} 的键包含控制字符`)
      assertJsonValue(entry, `${path}.${key}`)
    }
    return
  }
  fail('CAD_STATE_INVALID_FIELD', `${path} 必须是 JSON 值`)
}

function assertScope(value: unknown): asserts value is CadSourceScope {
  const scope = requireRecord(value, 'state.scope')
  if (scope['scopeType'] === 'case') {
    requireKeys(scope, 'state.scope', ['scopeType', 'caseId'])
    requireString(scope['caseId'], 'state.scope.caseId')
    return
  }
  if (scope['scopeType'] === 'project') {
    requireKeys(scope, 'state.scope', ['scopeType', 'matterId', 'projectId'])
    requireString(scope['matterId'], 'state.scope.matterId')
    requireString(scope['projectId'], 'state.scope.projectId')
    return
  }
  fail('CAD_STATE_INVALID_FIELD', 'state.scope.scopeType 必须是 case 或 project')
}

function assertProvider(value: unknown): asserts value is CadSourceProvider {
  const provider = requireRecord(value, 'state.provider')
  requireKeys(provider, 'state.provider', ['providerId', 'adapterVersion'], ['kernel'])
  requireString(provider['providerId'], 'state.provider.providerId')
  requireString(provider['adapterVersion'], 'state.provider.adapterVersion')
  if (provider['kernel'] === undefined) return
  const kernel = requireRecord(provider['kernel'], 'state.provider.kernel')
  requireKeys(kernel, 'state.provider.kernel', ['name', 'version'])
  requireString(kernel['name'], 'state.provider.kernel.name')
  requireString(kernel['version'], 'state.provider.kernel.version')
}

function assertParentBundle(value: unknown): asserts value is SourceContentRef {
  const ref = requireRecord(value, 'state.parentBundle')
  requireKeys(ref, 'state.parentBundle', ['ref', 'sha256', 'mediaType'])
  const sha256 = requireString(ref['sha256'], 'state.parentBundle.sha256')
  if (!SHA256.test(sha256)) fail('CAD_STATE_INVALID_REFERENCE', 'state.parentBundle.sha256 必须是完整 64 位摘要')
  if (ref['ref'] !== `cad_source_bundle@${sha256}`) {
    fail('CAD_STATE_INVALID_REFERENCE', 'state.parentBundle.ref 必须绑定相同摘要的 cad_source_bundle')
  }
  if (ref['mediaType'] !== 'application/json') {
    fail('CAD_STATE_INVALID_REFERENCE', 'state.parentBundle.mediaType 必须是 application/json')
  }
}

function assertDerivedExport(value: unknown): asserts value is SourceContentRef {
  const ref = requireRecord(value, 'state.derivedExport')
  requireKeys(ref, 'state.derivedExport', ['ref', 'sha256', 'mediaType'])
  const reference = requireString(ref['ref'], 'state.derivedExport.ref')
  if (reference.startsWith('/') || reference.startsWith('\\') || reference.split(/[\\/]/u).includes('..')) {
    fail('CAD_STATE_INVALID_REFERENCE', 'state.derivedExport.ref 必须是受限相对引用')
  }
  const sha256 = requireString(ref['sha256'], 'state.derivedExport.sha256')
  if (!SHA256.test(sha256)) fail('CAD_STATE_INVALID_REFERENCE', 'state.derivedExport.sha256 必须是完整 64 位摘要')
  const mediaType = ref['mediaType']
  if (typeof mediaType !== 'string' || !DERIVED_MEDIA.includes(mediaType as SourceMediaType)) {
    fail('CAD_STATE_INVALID_REFERENCE', `state.derivedExport.mediaType 不受支持：${String(mediaType)}`)
  }
  const legacy = /^figure-sources\/([0-9a-f]{64})\.(step|iges|brep)$/u.exec(reference)
  const managed = reference === `sha256:${sha256}`
  if (!managed) {
    if (legacy === null || legacy[1] !== sha256) {
      fail('CAD_STATE_INVALID_REFERENCE', 'state.derivedExport.ref 必须按 sha256: 摘要或 figure-sources/<摘要>.<格式> 寻址')
    }
    let expectedMedia: SourceMediaType
    if (legacy[2] === 'step') {
      expectedMedia = 'model/step'
    } else if (legacy[2] === 'iges') {
      expectedMedia = 'model/iges'
    } else {
      expectedMedia = 'application/octet-stream'
    }
    if (mediaType !== expectedMedia) {
      fail('CAD_STATE_INVALID_REFERENCE', `state.derivedExport.${String(legacy[2])} 的媒体类型必须是 ${expectedMedia}`)
    }
  }
}

/**
 * 校验一个值是否为完整的派生状态清单。
 * @param value - 待校验值。
 * @returns 校验通过时不返回值。
 * @throws CadStateError 字段、状态类别、参数或引用不符合 v1 约束时。
 */
export function assertCadStateManifest(value: unknown): asserts value is CadStateManifest {
  const manifest = requireRecord(value, 'state')
  if (!Object.hasOwn(manifest, 'schemaVersion')) fail('CAD_STATE_UNSUPPORTED_VERSION', 'state.schemaVersion 缺失')
  if (manifest['schemaVersion'] !== 1) {
    fail('CAD_STATE_UNSUPPORTED_VERSION', `state.schemaVersion 只支持 1，收到 ${String(manifest['schemaVersion'])}`)
  }
  requireKeys(manifest, 'state', [
    'schemaVersion',
    'scope',
    'stateType',
    'authorParameters',
    'parentBundle',
    'provider',
    'derivedExport',
  ])
  if (typeof manifest['stateType'] !== 'string' || !STATES.includes(manifest['stateType'] as CadStateType)) {
    fail('CAD_STATE_INVALID_FIELD', `state.stateType 必须是 ${STATES.join('、')}`)
  }
  assertScope(manifest['scope'])
  const parameters = requireRecord(manifest['authorParameters'], 'state.authorParameters')
  for (const [key, entry] of Object.entries(parameters)) {
    if (CONTROL.test(key)) fail('CAD_STATE_INVALID_FIELD', 'state.authorParameters 的键不能包含控制字符')
    assertJsonValue(entry, `state.authorParameters.${key}`)
  }
  assertParentBundle(manifest['parentBundle'])
  assertProvider(manifest['provider'])
  assertDerivedExport(manifest['derivedExport'])
}

/**
 * 解析并校验派生状态清单 JSON。
 * @param text - 清单正文。
 * @returns 已校验的清单。
 * @throws CadStateError JSON 非法、版本不支持或字段不符合约束时。
 */
export function parseCadStateManifestJson(text: string): CadStateManifest {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    fail('CAD_STATE_INVALID_JSON', 'CAD 派生状态清单不是合法 JSON')
  }
  assertCadStateManifest(parsed)
  return parsed
}

/**
 * 以 canonical JSON 序列化派生状态清单。
 * @param manifest - 已校验的清单。
 * @returns 稳定字节文本，可直接按 UTF-8 摘要寻址。
 */
export function serializeCadStateManifest(manifest: CadStateManifest): string {
  assertCadStateManifest(manifest)
  return canonicalJson(manifest)
}
