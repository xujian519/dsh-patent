/**
 * 权项特征可引用的 CAD 几何事实。
 *
 * 事实只记录提供方在明确来源版本上的观察结果，不包含法律结论或专业确认；
 * `not_assessed` 不能携带已测得数值，法律上的支持/不支持结论由 T25 的
 * `evidence-confirmation` 单独表达。
 * @module @deepseek-ai/dsh-patent-core/figure/cad-geometry-fact
 */

import { HarnessError } from '@deepseek-ai/dsh-error'
import { canonicalJson, sha256Hex } from './digest.ts'
import type { SourceContentRef } from './pdir.ts'

/** 几何观察的三态。 */
export type CadGeometryObservation = 'observed' | 'absent' | 'not_assessed'

type CadGeometryFactBase = {
  readonly schemaVersion: 1
  readonly providerId: string
  readonly algorithm: { readonly name: string; readonly version: string }
  readonly bundleRef: SourceContentRef
  readonly mappingRef?: SourceContentRef
  readonly stateRef?: SourceContentRef
  readonly unit: 'mm'
  readonly evidenceContent: SourceContentRef
  readonly observation: CadGeometryObservation
}

/** 一条结构化的 CAD 几何事实。 */
export type CadGeometryFact =
  | (CadGeometryFactBase & { readonly kind: 'component_present'; readonly componentId: string })
  | (CadGeometryFactBase & {
    readonly kind: 'through_opening'
    readonly componentId: string
    readonly opening?: {
      readonly axis: readonly [number, number, number]
      readonly centerMm: readonly [number, number, number]
      readonly diameterMm: number
    }
  })
  | (CadGeometryFactBase & { readonly kind: 'adjacent'; readonly components: readonly [string, string] })
  | (CadGeometryFactBase & {
    readonly kind: 'spacing_range'
    readonly components: readonly [string, string]
    readonly range?: { readonly minMm: number; readonly maxMm: number }
  })
  | (CadGeometryFactBase & {
    readonly kind: 'visible_in_state'
    readonly componentId: string
    readonly stateRef: SourceContentRef
  })

/** 几何事实错误分类。 */
export type CadGeometryFactErrorCode =
  | 'CAD_GEOMETRY_FACT_INVALID_JSON'
  | 'CAD_GEOMETRY_FACT_UNSUPPORTED_VERSION'
  | 'CAD_GEOMETRY_FACT_INVALID_FIELD'
  | 'CAD_GEOMETRY_FACT_INVALID_REFERENCE'
  | 'CAD_GEOMETRY_FACT_INVALID_OBSERVATION'

/** 几何事实无法解析或违反字段约束。 */
export class CadGeometryFactError extends HarnessError {
  declare readonly code: CadGeometryFactErrorCode

  /**
   * @param code - 稳定错误分类。
   * @param message - 面向调用方的具体原因。
   */
  constructor(code: CadGeometryFactErrorCode, message: string) {
    super(message, code)
    this.name = 'CadGeometryFactError'
  }
}

const SHA256 = /^[0-9a-f]{64}$/u
const CONTROL = /[\u0000-\u001f\u007f]/u
const SAFE_ID = /^[A-Za-z0-9_.:-]{1,128}$/u
const OBSERVATIONS: readonly CadGeometryObservation[] = ['observed', 'absent', 'not_assessed']

function fail(code: CadGeometryFactErrorCode, message: string): never {
  throw new CadGeometryFactError(code, message)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function record(value: unknown, path: string): Record<string, unknown> {
  if (!isRecord(value)) fail('CAD_GEOMETRY_FACT_INVALID_FIELD', `${path} 必须是对象`)
  return value
}

function requireKeys(value: Record<string, unknown>, path: string, required: readonly string[], optional: readonly string[] = []): void {
  for (const key of required) {
    if (!Object.hasOwn(value, key)) fail('CAD_GEOMETRY_FACT_INVALID_FIELD', `${path}.${key} 缺失`)
  }
  const allowed = new Set([...required, ...optional])
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) fail('CAD_GEOMETRY_FACT_INVALID_FIELD', `${path}.${key} 不是已支持字段`)
  }
}

function text(value: unknown, path: string): string {
  if (typeof value !== 'string' || value.trim() === '' || CONTROL.test(value)) {
    fail('CAD_GEOMETRY_FACT_INVALID_FIELD', `${path} 必须是非空安全字符串`)
  }
  return value
}

function safeId(value: unknown, path: string): string {
  const result = text(value, path)
  if (!SAFE_ID.test(result)) fail('CAD_GEOMETRY_FACT_INVALID_FIELD', `${path} 必须是安全的对象标识`)
  return result
}

function finite(value: unknown, path: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    fail('CAD_GEOMETRY_FACT_INVALID_FIELD', `${path} 必须是有限数`)
  }
  return value
}

function tuple3(value: unknown, path: string): readonly [number, number, number] {
  if (!Array.isArray(value) || value.length !== 3) {
    fail('CAD_GEOMETRY_FACT_INVALID_FIELD', `${path} 必须是三个有限数`)
  }
  return [finite(value[0], `${path}[0]`), finite(value[1], `${path}[1]`), finite(value[2], `${path}[2]`)]
}

function assertResourceRef(value: unknown, path: string, prefix: string): asserts value is SourceContentRef {
  const ref = record(value, path)
  requireKeys(ref, path, ['ref', 'sha256', 'mediaType'])
  const sha256 = text(ref['sha256'], `${path}.sha256`)
  if (!SHA256.test(sha256)) fail('CAD_GEOMETRY_FACT_INVALID_REFERENCE', `${path}.sha256 必须是完整 64 位摘要`)
  if (ref['ref'] !== `${prefix}@${sha256}` || ref['mediaType'] !== 'application/json') {
    fail('CAD_GEOMETRY_FACT_INVALID_REFERENCE', `${path} 必须绑定相同摘要的 ${prefix} 与 application/json`)
  }
}

function assertMappingRef(value: unknown): asserts value is SourceContentRef {
  const ref = record(value, 'fact.mappingRef')
  requireKeys(ref, 'fact.mappingRef', ['ref', 'sha256', 'mediaType'])
  const sha256 = text(ref['sha256'], 'fact.mappingRef.sha256')
  const reference = text(ref['ref'], 'fact.mappingRef.ref')
  const name = reference.slice(0, reference.indexOf('@'))
  if (!SHA256.test(sha256)
    || (name !== 'cad_mapping_resolution' && name !== 'cad_binding_table')
    || reference !== `${name}@${sha256}` || ref['mediaType'] !== 'application/json') {
    fail('CAD_GEOMETRY_FACT_INVALID_REFERENCE', 'fact.mappingRef 必须是映射表或解析快照的完整 JSON 引用')
  }
}

function assertEvidenceRef(value: unknown): asserts value is SourceContentRef {
  const ref = record(value, 'fact.evidenceContent')
  requireKeys(ref, 'fact.evidenceContent', ['ref', 'sha256', 'mediaType'])
  const reference = text(ref['ref'], 'fact.evidenceContent.ref')
  const sha256 = text(ref['sha256'], 'fact.evidenceContent.sha256')
  if (!SHA256.test(sha256)) {
    fail('CAD_GEOMETRY_FACT_INVALID_REFERENCE', 'fact.evidenceContent.sha256 必须是完整 64 位摘要')
  }
  if (ref['mediaType'] !== 'application/json') {
    fail('CAD_GEOMETRY_FACT_INVALID_REFERENCE', 'fact.evidenceContent.mediaType 必须是 application/json')
  }
  const legacy = reference === `figure-sources/${sha256}.json`
  const managed = reference === `sha256:${sha256}`
  if (!legacy && !managed) {
    fail('CAD_GEOMETRY_FACT_INVALID_REFERENCE', 'fact.evidenceContent 必须按 figure-sources/<摘要>.json 或 sha256:<摘要> 寻址')
  }
}

function assertAlgorithm(value: unknown): void {
  const algorithm = record(value, 'fact.algorithm')
  requireKeys(algorithm, 'fact.algorithm', ['name', 'version'])
  text(algorithm['name'], 'fact.algorithm.name')
  text(algorithm['version'], 'fact.algorithm.version')
}

function assertPair(value: unknown, path: string): void {
  if (!Array.isArray(value) || value.length !== 2) fail('CAD_GEOMETRY_FACT_INVALID_FIELD', `${path} 必须包含两个部件标识`)
  const first = safeId(value[0], `${path}[0]`)
  const second = safeId(value[1], `${path}[1]`)
  if (first === second) fail('CAD_GEOMETRY_FACT_INVALID_FIELD', `${path} 的两个部件不能相同`)
}

function assertOpening(value: unknown, observation: CadGeometryObservation): void {
  if (value === undefined) {
    if (observation === 'observed') fail('CAD_GEOMETRY_FACT_INVALID_OBSERVATION', 'observed through_opening 必须给出 opening 测量')
    return
  }
  if (observation !== 'observed') {
    fail('CAD_GEOMETRY_FACT_INVALID_OBSERVATION', `${observation} through_opening 不得携带 opening 测量`)
  }
  const opening = record(value, 'fact.opening')
  requireKeys(opening, 'fact.opening', ['axis', 'centerMm', 'diameterMm'])
  const axis = tuple3(opening['axis'], 'fact.opening.axis')
  if (axis.every(component => component === 0)) {
    fail('CAD_GEOMETRY_FACT_INVALID_FIELD', 'fact.opening.axis 不能是零向量')
  }
  tuple3(opening['centerMm'], 'fact.opening.centerMm')
  const diameter = finite(opening['diameterMm'], 'fact.opening.diameterMm')
  if (diameter <= 0) fail('CAD_GEOMETRY_FACT_INVALID_FIELD', 'fact.opening.diameterMm 必须为正数')
}

function assertRange(value: unknown, observation: CadGeometryObservation): void {
  if (value === undefined) {
    if (observation === 'observed') fail('CAD_GEOMETRY_FACT_INVALID_OBSERVATION', 'observed spacing_range 必须给出 range 测量')
    return
  }
  if (observation !== 'observed') {
    fail('CAD_GEOMETRY_FACT_INVALID_OBSERVATION', `${observation} spacing_range 不得携带 range 测量`)
  }
  const range = record(value, 'fact.range')
  requireKeys(range, 'fact.range', ['minMm', 'maxMm'])
  const min = finite(range['minMm'], 'fact.range.minMm')
  const max = finite(range['maxMm'], 'fact.range.maxMm')
  if (min < 0 || max < min) fail('CAD_GEOMETRY_FACT_INVALID_FIELD', 'fact.range 必须满足 0 <= minMm <= maxMm')
}

/**
 * 校验一个值是否为完整几何事实。
 * @param value - 待校验值。
 * @returns 校验通过时不返回值。
 * @throws CadGeometryFactError 字段、来源、观察或测量约束不合法时。
 */
export function assertCadGeometryFact(value: unknown): asserts value is CadGeometryFact {
  const fact = record(value, 'fact')
  if (!Object.hasOwn(fact, 'schemaVersion')) fail('CAD_GEOMETRY_FACT_UNSUPPORTED_VERSION', 'fact.schemaVersion 缺失')
  if (fact['schemaVersion'] !== 1) {
    fail('CAD_GEOMETRY_FACT_UNSUPPORTED_VERSION', `fact.schemaVersion 只支持 1，收到 ${String(fact['schemaVersion'])}`)
  }
  const baseRequired = ['schemaVersion', 'kind', 'providerId', 'algorithm', 'bundleRef', 'unit', 'evidenceContent', 'observation']
  const baseOptional = ['mappingRef', 'stateRef']
  const kind = fact['kind']
  if (kind === 'component_present') {
    requireKeys(fact, 'fact', [...baseRequired, 'componentId'], baseOptional)
    safeId(fact['componentId'], 'fact.componentId')
  } else if (kind === 'through_opening') {
    requireKeys(fact, 'fact', [...baseRequired, 'componentId'], [...baseOptional, 'opening'])
    safeId(fact['componentId'], 'fact.componentId')
  } else if (kind === 'adjacent') {
    requireKeys(fact, 'fact', [...baseRequired, 'components'], baseOptional)
    assertPair(fact['components'], 'fact.components')
  } else if (kind === 'spacing_range') {
    requireKeys(fact, 'fact', [...baseRequired, 'components'], [...baseOptional, 'range'])
    assertPair(fact['components'], 'fact.components')
  } else if (kind === 'visible_in_state') {
    requireKeys(fact, 'fact', [...baseRequired, 'componentId', 'stateRef'], ['mappingRef'])
    safeId(fact['componentId'], 'fact.componentId')
    assertResourceRef(fact['stateRef'], 'fact.stateRef', 'cad_state_manifest')
  } else {
    fail('CAD_GEOMETRY_FACT_INVALID_FIELD', `fact.kind 不受支持：${String(kind)}`)
  }
  text(fact['providerId'], 'fact.providerId')
  assertAlgorithm(fact['algorithm'])
  assertResourceRef(fact['bundleRef'], 'fact.bundleRef', 'cad_source_bundle')
  if (fact['mappingRef'] !== undefined) assertMappingRef(fact['mappingRef'])
  if (fact['stateRef'] !== undefined && kind !== 'visible_in_state') {
    assertResourceRef(fact['stateRef'], 'fact.stateRef', 'cad_state_manifest')
  }
  if (fact['unit'] !== 'mm') fail('CAD_GEOMETRY_FACT_INVALID_FIELD', 'fact.unit 只支持 mm')
  assertEvidenceRef(fact['evidenceContent'])
  const observation = fact['observation']
  if (typeof observation !== 'string' || !OBSERVATIONS.includes(observation as CadGeometryObservation)) {
    fail('CAD_GEOMETRY_FACT_INVALID_OBSERVATION', `fact.observation 必须是 ${OBSERVATIONS.join('、')}`)
  }
  if (kind === 'through_opening') assertOpening(fact['opening'], observation as CadGeometryObservation)
  if (kind === 'spacing_range') assertRange(fact['range'], observation as CadGeometryObservation)
}

/**
 * 解析并校验几何事实 JSON。
 * @param source - JSON 正文。
 * @returns 已校验的几何事实。
 */
export function parseCadGeometryFactJson(source: string): CadGeometryFact {
  let parsed: unknown
  try {
    parsed = JSON.parse(source)
  } catch {
    fail('CAD_GEOMETRY_FACT_INVALID_JSON', 'CAD 几何事实不是合法 JSON')
  }
  assertCadGeometryFact(parsed)
  return parsed
}

/**
 * 以 canonical JSON 序列化几何事实。
 * @param fact - 已校验事实。
 * @returns 稳定 UTF-8 文本。
 */
export function serializeCadGeometryFact(fact: CadGeometryFact): string {
  assertCadGeometryFact(fact)
  return canonicalJson(fact)
}

/**
 * 计算几何事实的内容摘要。
 * @param fact - 已校验事实。
 * @returns canonical JSON 的 64 位 SHA-256。
 */
export function cadGeometryFactDigest(fact: CadGeometryFact): string {
  return sha256Hex(serializeCadGeometryFact(fact))
}
