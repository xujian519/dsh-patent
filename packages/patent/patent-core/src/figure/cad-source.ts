/**
 * CAD 来源清单的纯数据类型、严格读取与规范化序列化。
 *
 * 清单只描述不可变文件、证据水平和提供方报告；文件可读性、摘要重算、作用域解析和
 * 几何准入由宿主服务负责。本模块不读写文件，也不调用 CAD。
 * @module @deepseek-ai/dsh-patent-core/figure/cad-source
 */

import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { canonicalJson } from './digest.ts'
import { SOURCE_MEDIA_TYPES } from './pdir.ts'
import type { SourceContentRef, SourceMediaType } from './pdir.ts'

/** 来源证据水平。 */
export type CadSourceEvidenceLevel = 'authored' | 'export-only' | 'reference-only'

/** 清单所属案件或受管项目。 */
export type CadSourceScope =
  | { readonly scopeType: 'case'; readonly caseId: string }
  | { readonly scopeType: 'project'; readonly matterId: string; readonly projectId: string }

/** 可保存的建模源文件类别。 */
export type CadSourceFileRole = 'feature_document' | 'parameter_set' | 'script' | 'sketch'

/** 建模源文件格式；原始字节仍由内容引用定位，不能从落盘扩展名猜测。 */
export type CadSourceFileFormat = 'FCStd' | 'JSON' | 'Python'

/** 可投影导出模型格式。 */
export type CadExportFormat = 'STEP' | 'IGES' | 'BREP'

/** 提供方与 CAD 内核身份。 */
export type CadSourceProvider = {
  readonly providerId: string
  readonly adapterVersion: string
  readonly kernel?: { readonly name: string; readonly version: string }
}

/** 一个可重读建模源文件及其用途。 */
export type CadSourceFile = {
  readonly role: CadSourceFileRole
  readonly format: CadSourceFileFormat
  readonly encoding: 'binary' | 'utf-8'
  /** 仅供界面展示的安全文件名，永不用于定位或执行文件。 */
  readonly nameHint: string
  readonly content: SourceContentRef
}

/** 一个可投影模型导出文件。 */
export type CadExportFile = {
  readonly format: CadExportFormat
  readonly unit: 'mm'
  readonly options: Readonly<Record<string, JsonValue>>
  readonly content: SourceContentRef
}

/** 提供方可比较的几何身份；不能代替精确文件摘要或审批。 */
export type CadGeometryIdentity = {
  readonly algorithm: string
  readonly value: string
}

/** 不可变 CAD 来源清单。 */
export type CadSourceBundle = {
  readonly schemaVersion: 1
  readonly evidenceLevel: CadSourceEvidenceLevel
  readonly scope?: CadSourceScope
  readonly provider: CadSourceProvider
  readonly sourceFiles: readonly CadSourceFile[]
  readonly exportFiles: readonly CadExportFile[]
  readonly geometryIdentity?: CadGeometryIdentity
  readonly limitations: readonly string[]
}

/** CAD 来源清单的稳定错误分类。 */
export type CadSourceErrorCode =
  | 'CAD_SOURCE_INVALID_JSON'
  | 'CAD_SOURCE_UNSUPPORTED_VERSION'
  | 'CAD_SOURCE_INVALID_FIELD'
  | 'CAD_SOURCE_INVALID_EVIDENCE_LEVEL'
  | 'CAD_SOURCE_INVALID_REFERENCE'

/** CAD 来源清单无法解析或违反字段约束。 */
export class CadSourceError extends HarnessError {
  /** 稳定错误分类。 */
  declare readonly code: CadSourceErrorCode

  /**
   * @param code - 稳定错误分类。
   * @param message - 面向调用方的具体原因。
   */
  constructor(code: CadSourceErrorCode, message: string) {
    super(message, code)
    this.name = 'CadSourceError'
  }
}

const SHA256_PATTERN = /^[0-9a-f]{64}$/
const CONTROL_PATTERN = /[\u0000-\u001f\u007f]/
const WINDOWS_ABSOLUTE_PATTERN = /^[a-z]:[\\/]/i
const SOURCE_ROLES: readonly CadSourceFileRole[] = ['feature_document', 'parameter_set', 'script', 'sketch']
const SOURCE_FORMATS: readonly CadSourceFileFormat[] = ['FCStd', 'JSON', 'Python']
const EXPORT_FORMATS: readonly CadExportFormat[] = ['STEP', 'IGES', 'BREP']
const EXPORT_MEDIA_TYPES: Readonly<Record<CadExportFormat, SourceMediaType>> = {
  STEP: 'model/step',
  IGES: 'model/iges',
  BREP: 'application/octet-stream',
}

function fail(code: CadSourceErrorCode, message: string): never {
  throw new CadSourceError(code, message)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function requireRecord(value: unknown, path: string, code: CadSourceErrorCode = 'CAD_SOURCE_INVALID_FIELD'): Record<string, unknown> {
  if (!isRecord(value)) fail(code, `${path} 必须是对象`)
  return value
}

function requireKeys(
  value: Record<string, unknown>,
  path: string,
  required: readonly string[],
  optional: readonly string[] = [],
): void {
  for (const key of required) {
    if (!Object.hasOwn(value, key)) fail('CAD_SOURCE_INVALID_FIELD', `${path}.${key} 缺失`)
  }
  const allowed = new Set([...required, ...optional])
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) fail('CAD_SOURCE_INVALID_FIELD', `${path}.${key} 不是已支持字段`)
  }
}

function requireString(value: unknown, path: string, code: CadSourceErrorCode = 'CAD_SOURCE_INVALID_FIELD'): string {
  if (typeof value !== 'string' || value.trim().length === 0) fail(code, `${path} 必须是非空字符串`)
  if (CONTROL_PATTERN.test(value)) fail(code, `${path} 不能包含控制字符`)
  return value
}

function requireArray(value: unknown, path: string): readonly unknown[] {
  if (!Array.isArray(value)) fail('CAD_SOURCE_INVALID_FIELD', `${path} 必须是数组`)
  return value
}

function requireOneOf<T extends string>(value: unknown, path: string, values: readonly T[], code: CadSourceErrorCode = 'CAD_SOURCE_INVALID_FIELD'): T {
  if (typeof value !== 'string') fail(code, `${path} 必须是字符串`)
  const match = values.find(candidate => candidate === value)
  if (match === undefined) fail(code, `${path} 不是已支持取值：${value}`)
  return match
}

function isSafeReference(value: string): boolean {
  if (value.startsWith('/') || value.startsWith('\\') || WINDOWS_ABSOLUTE_PATTERN.test(value)) return false
  if (CONTROL_PATTERN.test(value)) return false
  return !value.split(/[\\/]/u).includes('..')
}

function isSafeNameHint(value: string): boolean {
  return !CONTROL_PATTERN.test(value) && !/[\\/]/u.test(value) && value !== '.' && value !== '..'
}

function isSourceMediaType(value: string): value is SourceMediaType {
  return SOURCE_MEDIA_TYPES.some(candidate => candidate === value)
}

function assertJsonValue(value: unknown, path: string): asserts value is JsonValue {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) fail('CAD_SOURCE_INVALID_FIELD', `${path} 必须是有限数`)
    return
  }
  if (Array.isArray(value)) {
    for (const [index, entry] of value.entries()) assertJsonValue(entry, `${path}[${String(index)}]`)
    return
  }
  if (isRecord(value)) {
    for (const [key, entry] of Object.entries(value)) {
      if (CONTROL_PATTERN.test(key)) fail('CAD_SOURCE_INVALID_FIELD', `${path} 的键包含控制字符`)
      assertJsonValue(entry, `${path}.${key}`)
    }
    return
  }
  fail('CAD_SOURCE_INVALID_FIELD', `${path} 必须是 JSON 值`)
}

function assertSourceContentRef(value: unknown, path: string): asserts value is SourceContentRef {
  const record = requireRecord(value, path, 'CAD_SOURCE_INVALID_REFERENCE')
  requireKeys(record, path, ['ref', 'sha256', 'mediaType'])
  const ref = requireString(record['ref'], `${path}.ref`, 'CAD_SOURCE_INVALID_REFERENCE')
  if (!isSafeReference(ref)) fail('CAD_SOURCE_INVALID_REFERENCE', `${path}.ref 必须是受限相对引用，不能是绝对路径或包含 ..`)
  const digest = requireString(record['sha256'], `${path}.sha256`, 'CAD_SOURCE_INVALID_REFERENCE')
  if (!SHA256_PATTERN.test(digest)) fail('CAD_SOURCE_INVALID_REFERENCE', `${path}.sha256 必须是 64 位小写十六进制`)
  const mediaType = requireString(record['mediaType'], `${path}.mediaType`, 'CAD_SOURCE_INVALID_REFERENCE')
  if (!isSourceMediaType(mediaType)) fail('CAD_SOURCE_INVALID_REFERENCE', `${path}.mediaType 未发布：${mediaType}`)
}

function assertScope(value: unknown): asserts value is CadSourceScope {
  const record = requireRecord(value, 'source.scope')
  const kind = requireOneOf(record['scopeType'], 'source.scope.scopeType', ['case', 'project'] as const)
  if (kind === 'case') {
    requireKeys(record, 'source.scope', ['scopeType', 'caseId'])
    requireString(record['caseId'], 'source.scope.caseId')
    return
  }
  requireKeys(record, 'source.scope', ['scopeType', 'matterId', 'projectId'])
  requireString(record['matterId'], 'source.scope.matterId')
  requireString(record['projectId'], 'source.scope.projectId')
}

function assertProvider(value: unknown): asserts value is CadSourceProvider {
  const record = requireRecord(value, 'source.provider')
  requireKeys(record, 'source.provider', ['providerId', 'adapterVersion'], ['kernel'])
  requireString(record['providerId'], 'source.provider.providerId')
  requireString(record['adapterVersion'], 'source.provider.adapterVersion')
  if (record['kernel'] === undefined) return
  const kernel = requireRecord(record['kernel'], 'source.provider.kernel')
  requireKeys(kernel, 'source.provider.kernel', ['name', 'version'])
  requireString(kernel['name'], 'source.provider.kernel.name')
  requireString(kernel['version'], 'source.provider.kernel.version')
}

function assertSourceFile(value: unknown, path: string): asserts value is CadSourceFile {
  const record = requireRecord(value, path)
  requireKeys(record, path, ['role', 'format', 'encoding', 'nameHint', 'content'])
  const role = requireOneOf(record['role'], `${path}.role`, SOURCE_ROLES)
  const format = requireOneOf(record['format'], `${path}.format`, SOURCE_FORMATS)
  const encoding = requireOneOf(record['encoding'], `${path}.encoding`, ['binary', 'utf-8'] as const)
  if (format === 'FCStd' && encoding !== 'binary') fail('CAD_SOURCE_INVALID_FIELD', `${path}.encoding：FCStd 必须是 binary`)
  if (format !== 'FCStd' && encoding !== 'utf-8') fail('CAD_SOURCE_INVALID_FIELD', `${path}.encoding：${format} 必须是 utf-8`)
  if (role === 'script' && format !== 'Python') fail('CAD_SOURCE_INVALID_FIELD', `${path}.role=script 只能使用 Python 格式`)
  const nameHint = requireString(record['nameHint'], `${path}.nameHint`)
  if (!isSafeNameHint(nameHint)) fail('CAD_SOURCE_INVALID_FIELD', `${path}.nameHint 必须是单个安全文件名，不能包含路径`)
  assertSourceContentRef(record['content'], `${path}.content`)
}

function assertExportFile(value: unknown, path: string): asserts value is CadExportFile {
  const record = requireRecord(value, path)
  requireKeys(record, path, ['format', 'unit', 'options', 'content'])
  const format = requireOneOf(record['format'], `${path}.format`, EXPORT_FORMATS)
  requireOneOf(record['unit'], `${path}.unit`, ['mm'] as const)
  const options = requireRecord(record['options'], `${path}.options`)
  assertJsonValue(options, `${path}.options`)
  assertSourceContentRef(record['content'], `${path}.content`)
  const expected = EXPORT_MEDIA_TYPES[format]
  if (record['content'].mediaType !== expected) {
    fail('CAD_SOURCE_INVALID_REFERENCE', `${path}.content.mediaType：${format} 必须是 ${expected}`)
  }
}

function assertGeometryIdentity(value: unknown): asserts value is CadGeometryIdentity {
  const record = requireRecord(value, 'source.geometryIdentity')
  requireKeys(record, 'source.geometryIdentity', ['algorithm', 'value'])
  requireString(record['algorithm'], 'source.geometryIdentity.algorithm')
  requireString(record['value'], 'source.geometryIdentity.value')
}

/**
 * 校验一个值是否为完整的 CAD 来源清单。
 * @param value - 待校验值。
 * @returns 校验通过后不返回值。
 * @throws CadSourceError 字段、引用或证据水平不符合 v1 约束时。
 */
export function assertCadSourceBundle(value: unknown): asserts value is CadSourceBundle {
  const record = requireRecord(value, 'source')
  if (!Object.hasOwn(record, 'schemaVersion')) fail('CAD_SOURCE_UNSUPPORTED_VERSION', 'source.schemaVersion 缺失')
  if (record['schemaVersion'] !== 1) fail('CAD_SOURCE_UNSUPPORTED_VERSION', `source.schemaVersion 只支持 1，收到 ${String(record['schemaVersion'])}`)
  requireKeys(record, 'source', [
    'schemaVersion',
    'evidenceLevel',
    'provider',
    'sourceFiles',
    'exportFiles',
    'limitations',
  ], ['scope', 'geometryIdentity'])
  const level = requireOneOf(
    record['evidenceLevel'],
    'source.evidenceLevel',
    ['authored', 'export-only', 'reference-only'] as const,
    'CAD_SOURCE_INVALID_EVIDENCE_LEVEL',
  )
  if (record['scope'] !== undefined) assertScope(record['scope'])
  assertProvider(record['provider'])
  const sourceFiles = requireArray(record['sourceFiles'], 'source.sourceFiles')
  const exportFiles = requireArray(record['exportFiles'], 'source.exportFiles')
  for (const [index, entry] of sourceFiles.entries()) assertSourceFile(entry, `source.sourceFiles[${String(index)}]`)
  for (const [index, entry] of exportFiles.entries()) assertExportFile(entry, `source.exportFiles[${String(index)}]`)
  if (record['geometryIdentity'] !== undefined) assertGeometryIdentity(record['geometryIdentity'])
  const limitations = requireArray(record['limitations'], 'source.limitations')
  for (const [index, entry] of limitations.entries()) {
    requireString(entry, `source.limitations[${String(index)}]`)
  }
  if (level === 'authored' && (sourceFiles.length === 0 || exportFiles.length === 0)) {
    fail('CAD_SOURCE_INVALID_EVIDENCE_LEVEL', 'authored 来源必须同时包含建模源和导出模型')
  }
  if (level === 'export-only' && (sourceFiles.length !== 0 || exportFiles.length === 0 || limitations.length === 0)) {
    fail('CAD_SOURCE_INVALID_EVIDENCE_LEVEL', 'export-only 来源必须无建模源、有导出模型，并声明来源限制')
  }
  if (level === 'reference-only' && (sourceFiles.length !== 0 || exportFiles.length !== 0 || limitations.length === 0)) {
    fail('CAD_SOURCE_INVALID_EVIDENCE_LEVEL', 'reference-only 来源不能声称有可重建建模源或投影模型，并必须声明来源限制')
  }
}

/**
 * 解析并校验 CAD 来源清单 JSON。
 * @param text - 待解析 JSON 文本。
 * @returns 通过校验的来源清单。
 * @throws CadSourceError JSON 非法或字段不符合 v1 约束时。
 */
export function parseCadSourceBundleJson(text: string): CadSourceBundle {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    fail('CAD_SOURCE_INVALID_JSON', `CAD 来源清单不是合法 JSON：${reason}`)
  }
  assertCadSourceBundle(value)
  return value
}

/**
 * 按规范化 JSON 序列化 CAD 来源清单。
 * @param bundle - 已构造或读取的来源清单。
 * @returns 无格式空白的规范化 JSON。
 * @throws CadSourceError 清单字段违反 v1 约束时。
 */
export function serializeCadSourceBundle(bundle: CadSourceBundle): string {
  assertCadSourceBundle(bundle)
  return canonicalJson(bundle)
}
