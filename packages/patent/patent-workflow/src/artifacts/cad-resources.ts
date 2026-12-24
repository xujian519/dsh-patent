/**
 * 按案件或项目隔离的 CAD JSON 资源目录。
 *
 * 这里的资源没有 workflow run/stage 元数据，因此写入独立于旧 `artifacts/` 的
 * 版本化目录；旧制品索引、白名单和读取行为保持不变。对象正文不可变并按完整
 * UTF-8 字节摘要寻址，目录只登记已写入对象的引用关系。
 * @module @deepseek-ai/dsh-patent-workflow/artifacts/cad-resources
 */

import { chmod, mkdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { FileLockError, withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { HarnessError } from '@deepseek-ai/dsh-error'
import {
  canonicalJson,
  resolveConfinedPath,
  sha256Hex,
} from '@deepseek-ai/dsh-patent-core'
import type { CadSourceScope } from '@deepseek-ai/dsh-patent-core'

/** 可以写入独立目录的 CAD JSON 资源名。 */
export type CadResourceName =
  | 'cad_source_bundle'
  | 'cad_component_registry'
  | 'cad_binding_table'
  | 'cad_mapping_resolution'
  | 'cad_state_manifest'
  | 'cad_admission_waiver'
  | 'cad_source_impact'

/** CAD 资源目录可登记的全部名称。 */
export const CAD_RESOURCE_NAMES: readonly CadResourceName[] = [
  'cad_source_bundle',
  'cad_component_registry',
  'cad_binding_table',
  'cad_mapping_resolution',
  'cad_state_manifest',
  'cad_admission_waiver',
  'cad_source_impact',
]

/** 资源采用统一媒体类型，具体 JSON 结构由所属消费者校验。 */
export const CAD_RESOURCE_MEDIA_TYPE = 'application/json' as const

/** 目录内的不可变 CAD 资源元数据；不含 workflow run/stage 身份。 */
export type CadResourceMeta = {
  readonly name: CadResourceName
  /** `<name>@<64 位 sha256>`。 */
  readonly ref: string
  readonly digest: string
  readonly bytes: number
  readonly mediaType: typeof CAD_RESOURCE_MEDIA_TYPE
  readonly createdAt: string
}

/** 读取到的 CAD 资源正文与可选目录元数据。 */
export type LoadedCadResource = {
  readonly name: CadResourceName
  readonly text: string
  readonly meta?: CadResourceMeta
}

/** CAD 资源目录错误的稳定分类。 */
export type CadResourceErrorCode =
  | 'CAD_RESOURCE_INVALID_NAME'
  | 'CAD_RESOURCE_INVALID_REF'
  | 'CAD_RESOURCE_INVALID_SCOPE'
  | 'CAD_RESOURCE_INVALID_JSON'
  | 'CAD_RESOURCE_EMPTY'
  | 'CAD_RESOURCE_MISSING'
  | 'CAD_RESOURCE_DIGEST_MISMATCH'
  | 'CAD_RESOURCE_INVALID_TEXT'
  | 'CAD_RESOURCE_DIRECTORY_UNREADABLE'
  | 'CAD_RESOURCE_UNKNOWN_VERSION'
  | 'CAD_RESOURCE_SCOPE_MISMATCH'
  | 'CAD_RESOURCE_CONFLICT'
  | 'CAD_RESOURCE_OUTSIDE_ROOT'

/** CAD 资源无法写入、读取或验证。 */
export class CadResourceError extends HarnessError {
  /** 稳定错误分类。 */
  declare readonly code: CadResourceErrorCode

  /**
   * @param code - 稳定错误分类。
   * @param message - 面向调用方的具体原因。
   */
  constructor(code: CadResourceErrorCode, message: string) {
    super(message, code)
    this.name = 'CadResourceError'
  }
}

type CadResourceIndex = {
  readonly version: 1
  readonly scope: CadSourceScope
  readonly resources: readonly CadResourceMeta[]
}

type IndexState =
  | { readonly state: 'missing' }
  | { readonly state: 'valid'; readonly index: CadResourceIndex }

const RESOURCE_NAME_SET: ReadonlySet<string> = new Set(CAD_RESOURCE_NAMES)
const REF_PATTERN = /^([a-z][a-z0-9_]*)@([0-9a-f]{64})$/u
const encoder = new TextEncoder()

function fail(code: CadResourceErrorCode, message: string): never {
  throw new CadResourceError(code, message)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isMissingFile(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'
}

function isCadResourceName(value: string): value is CadResourceName {
  return RESOURCE_NAME_SET.has(value)
}

function assertResourceName(value: unknown): asserts value is CadResourceName {
  if (typeof value !== 'string' || !isCadResourceName(value)) {
    fail('CAD_RESOURCE_INVALID_NAME', `CAD 资源名 ${JSON.stringify(value)} 不在白名单：${CAD_RESOURCE_NAMES.join('、')}`)
  }
}

function assertScope(value: unknown): asserts value is CadSourceScope {
  if (!isRecord(value)) fail('CAD_RESOURCE_INVALID_SCOPE', 'CAD 资源作用域必须是对象')
  if (value['scopeType'] === 'case') {
    if (Object.keys(value).length !== 2 || typeof value['caseId'] !== 'string' || value['caseId'].trim() === '') {
      fail('CAD_RESOURCE_INVALID_SCOPE', 'case 作用域必须且只能包含非空 caseId')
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
    ) fail('CAD_RESOURCE_INVALID_SCOPE', 'project 作用域必须且只能包含非空 matterId 和 projectId')
    return
  }
  fail('CAD_RESOURCE_INVALID_SCOPE', 'scopeType 必须是 case 或 project')
}

function scopeKey(scope: CadSourceScope): string {
  return sha256Hex(canonicalJson(scope))
}

function cadRoot(caseDir: string): string {
  return resolveConfinedPath('cad-resources', caseDir, 'CAD 资源目录', message =>
    new CadResourceError('CAD_RESOURCE_OUTSIDE_ROOT', message))
}

function scopeDir(caseDir: string, scope: CadSourceScope): string {
  return join(cadRoot(caseDir), 'scopes', scopeKey(scope))
}

function indexPath(caseDir: string, scope: CadSourceScope): string {
  return join(scopeDir(caseDir, scope), 'index.json')
}

function resourcePath(caseDir: string, scope: CadSourceScope, name: CadResourceName, digest: string): string {
  return join(scopeDir(caseDir, scope), 'objects', `${name}@${digest}.json`)
}

/**
 * 校验资源正文是 JSON 对象，不在这里重复各资源的字段 schema。
 * @param text - 待校验的 UTF-8 文本。
 * @throws CadResourceError 语法非法或顶层不是对象时。
 */
function assertJsonObjectText(text: string): void {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    fail('CAD_RESOURCE_INVALID_JSON', 'CAD 资源正文不是合法 JSON')
  }
  if (!isRecord(value)) fail('CAD_RESOURCE_INVALID_JSON', 'CAD 资源正文顶层必须是 JSON 对象')
}

/**
 * 构造 CAD JSON 资源引用。
 * @param name - 白名单资源名。
 * @param text - UTF-8 JSON 正文。
 * @returns 资源名与完整摘要组成的引用。
 * @throws CadResourceError 名称非法或正文为空时。
 */
export function cadResourceRef(name: CadResourceName, text: string): string {
  assertResourceName(name)
  if (text.trim().length === 0) fail('CAD_RESOURCE_EMPTY', `CAD 资源 ${name} 正文为空，未写入`)
  assertJsonObjectText(text)
  return `${name}@${sha256Hex(text)}`
}

/**
 * 解析 CAD 资源引用。
 * @param ref - `<name>@<64 位小写 sha256>`。
 * @returns 已登记资源名与完整摘要。
 * @throws CadResourceError 引用格式或资源名非法时。
 */
export function parseCadResourceRef(ref: string): { readonly name: CadResourceName; readonly digest: string } {
  const match = REF_PATTERN.exec(ref)
  if (match === null) fail('CAD_RESOURCE_INVALID_REF', `CAD 资源引用 ${JSON.stringify(ref)} 格式无效`)
  const name = match[1] as string
  if (!isCadResourceName(name)) fail('CAD_RESOURCE_INVALID_NAME', `CAD 资源名 ${JSON.stringify(name)} 不在白名单`)
  return { name, digest: match[2] as string }
}

function isResourceMeta(value: unknown): value is CadResourceMeta {
  if (!isRecord(value)) return false
  if (typeof value['name'] !== 'string' || !isCadResourceName(value['name'])) return false
  if (typeof value['ref'] !== 'string' || typeof value['digest'] !== 'string') return false
  let parsed: { readonly name: CadResourceName; readonly digest: string }
  try {
    parsed = parseCadResourceRef(value['ref'])
  } catch (error) {
    if (error instanceof CadResourceError) return false
    throw error
  }
  return parsed.name === value['name']
    && parsed.digest === value['digest']
    && typeof value['bytes'] === 'number'
    && Number.isSafeInteger(value['bytes'])
    && value['bytes'] >= 0
    && value['mediaType'] === CAD_RESOURCE_MEDIA_TYPE
    && typeof value['createdAt'] === 'string'
    && value['createdAt'].length > 0
}

async function readIndex(caseDir: string, scope: CadSourceScope): Promise<IndexState> {
  let text: string
  try {
    text = await readFile(indexPath(caseDir, scope), 'utf8')
  } catch (error) {
    if (isMissingFile(error)) return { state: 'missing' }
    throw error
  }
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    fail('CAD_RESOURCE_DIRECTORY_UNREADABLE', 'CAD 资源目录不是合法 JSON')
  }
  if (!isRecord(value)) fail('CAD_RESOURCE_DIRECTORY_UNREADABLE', 'CAD 资源目录必须是对象')
  if (value['version'] !== 1) fail('CAD_RESOURCE_UNKNOWN_VERSION', `CAD 资源目录只支持版本 1，收到 ${String(value['version'])}`)
  if (!Array.isArray(value['resources']) || !value['resources'].every(isResourceMeta)) {
    fail('CAD_RESOURCE_DIRECTORY_UNREADABLE', 'CAD 资源目录的 resources 损坏')
  }
  const recordedScope: unknown = value['scope']
  try {
    assertScope(recordedScope)
  } catch (error) {
    if (error instanceof CadResourceError) fail('CAD_RESOURCE_DIRECTORY_UNREADABLE', `CAD 资源目录作用域损坏：${error.message}`)
    throw error
  }
  if (scopeKey(recordedScope) !== scopeKey(scope)) {
    fail('CAD_RESOURCE_SCOPE_MISMATCH', 'CAD 资源目录记录的作用域与请求不符')
  }
  return {
    state: 'valid',
    index: {
      version: 1,
      scope: recordedScope,
      resources: value['resources'],
    },
  }
}

async function writeObject(path: string, text: string, ref: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  let existing: string | undefined
  try {
    existing = await readFile(path, 'utf8')
  } catch (error) {
    if (!isMissingFile(error)) throw error
  }
  if (existing !== undefined) {
    if (existing !== text) fail('CAD_RESOURCE_DIGEST_MISMATCH', `CAD 资源 ${ref} 的已存正文与引用摘要冲突，拒绝覆盖`)
    // A failed prior chmod must not become permanently skipped by an idempotent retry.
    await chmod(path, 0o444)
    return
  }
  await writeFileAtomic(path, text, { mode: 0o644 })
  await chmod(path, 0o444)
}

/**
 * 写入一个不可变 CAD JSON 资源并登记到指定作用域目录。
 * @param caseDir - 案卷目录或封装它的受限根。
 * @param scope - case 或 project 作用域。
 * @param name - 白名单资源名。
 * @param text - UTF-8 JSON 正文。
 * @returns 资源元数据；同内容重试返回首次登记的元数据。
 * @throws CadResourceError 名称、作用域、正文或目录损坏时。
 */
export async function putCadResource(
  caseDir: string,
  scope: CadSourceScope,
  name: CadResourceName,
  text: string,
): Promise<CadResourceMeta> {
  assertScope(scope)
  const ref = cadResourceRef(name, text)
  const { digest } = parseCadResourceRef(ref)
  const path = resourcePath(caseDir, scope, name, digest)
  await writeObject(path, text, ref)
  await mkdir(scopeDir(caseDir, scope), { recursive: true })
  const indexFile = indexPath(caseDir, scope)
  try {
    return await withFileLock(indexFile, async () => {
      const state = await readIndex(caseDir, scope)
      const resources = state.state === 'valid' ? state.index.resources : []
      const existing = resources.find(resource => resource.ref === ref)
      if (existing !== undefined) return existing
      const meta: CadResourceMeta = {
        name,
        ref,
        digest,
        bytes: encoder.encode(text).byteLength,
        mediaType: CAD_RESOURCE_MEDIA_TYPE,
        createdAt: new Date().toISOString(),
      }
      const index: CadResourceIndex = { version: 1, scope, resources: [...resources, meta] }
      await writeFileAtomic(indexFile, `${JSON.stringify(index, null, 2)}\n`, { mode: 0o644 })
      return meta
    })
  } catch (error) {
    if (error instanceof FileLockError) fail('CAD_RESOURCE_CONFLICT', `CAD 资源目录 ${scopeKey(scope)} 正在被其他写入方更新`)
    throw error
  }
}

/**
 * 按不可变引用读取 CAD JSON 资源并核对完整摘要。
 * @param caseDir - 案卷目录或封装它的受限根。
 * @param scope - 请求的 case 或 project 作用域。
 * @param ref - CAD 资源引用。
 * @returns 资源正文与目录中可选的元数据。
 * @throws CadResourceError 作用域、引用或正文摘要不匹配时。
 */
export async function readCadResource(
  caseDir: string,
  scope: CadSourceScope,
  ref: string,
): Promise<LoadedCadResource> {
  assertScope(scope)
  const { name, digest } = parseCadResourceRef(ref)
  let text: string
  try {
    text = await readFile(resourcePath(caseDir, scope, name, digest), 'utf8')
  } catch (error) {
    if (isMissingFile(error)) fail('CAD_RESOURCE_MISSING', `CAD 资源 ${ref} 不在请求的作用域目录中`)
    throw error
  }
  if (sha256Hex(text) !== digest) fail('CAD_RESOURCE_DIGEST_MISMATCH', `CAD 资源 ${ref} 的正文摘要与引用不符`)
  const state = await readIndex(caseDir, scope)
  const meta = state.state === 'valid'
    ? state.index.resources.find(resource => resource.ref === ref)
    : undefined
  return { name, text, ...(meta === undefined ? {} : { meta }) }
}

/**
 * 列出指定作用域已登记的 CAD JSON 资源。
 * @param caseDir - 案卷目录或封装它的受限根。
 * @param scope - case 或 project 作用域。
 * @returns 按首次登记顺序排列的元数据；尚无资源时为空数组。
 * @throws CadResourceError 目录损坏、版本未知或作用域不符时。
 */
export async function listCadResources(
  caseDir: string,
  scope: CadSourceScope,
): Promise<readonly CadResourceMeta[]> {
  assertScope(scope)
  const state = await readIndex(caseDir, scope)
  return state.state === 'missing' ? [] : [...state.index.resources]
}
