/**
 * 工具输入中的不可变 CAD 引用校验与 legacy 来源重读。
 *
 * 工具边界只接收 `{ ref, sha256, mediaType }`；当前案卷、作用域和文件字节均由宿主
 * 解析，调用方不能以工作区路径或自报摘要代替不可变引用。
 * @module @deepseek-ai/dsh-patent-tools/figure/pdir/cad-source-binding
 */

import { resolve } from 'node:path'
import { resolveConfinedPath } from '@deepseek-ai/dsh-patent-core-host'
import type { CadSourceScope, SourceContentRef } from '@deepseek-ai/dsh-patent-core'
import { lookupCaseRoot } from '@deepseek-ai/dsh-patent-core-host'
import type { CadResourceName } from '@deepseek-ai/dsh-patent-workflow/artifacts'
import { PatentToolError } from '../../error.ts'
import {
  createLegacyCadSourceCasReader,
  loadVerifiedCadSource,
  type CadJsonSourceRef,
  type VerifiedCadSource,
} from './cad-source-store.ts'

const SHA256_PATTERN = /^[0-9a-f]{64}$/u

/**
 * 校验并规范化一个不可变 CAD JSON 资源引用。
 * @param value - 调用方给出的引用。
 * @param expectedName - 必须匹配的资源名。
 * @param tool - 发起调用的工具名，用于错误定位。
 * @returns 仅含 `ref`、`sha256`、`mediaType` 的规范引用。
 * @throws PatentToolError 字段、资源名、摘要或媒体类型不合法时。
 */
export function normalizeImmutableCadRef(
  value: SourceContentRef,
  expectedName: CadResourceName,
  tool: string,
): CadJsonSourceRef {
  const ref = typeof value.ref === 'string' ? value.ref : ''
  const sha256 = typeof value.sha256 === 'string' ? value.sha256 : ''
  const mediaType = value.mediaType
  const expectedRef = `${expectedName}@${sha256}`
  if (!SHA256_PATTERN.test(sha256) || ref !== expectedRef || mediaType !== 'application/json') {
    throw new PatentToolError(
      'invalid_tool_input',
      `不可变 CAD 引用必须是 ${expectedName}@<64 位摘要>，并携带相同 sha256 与 application/json 媒体类型`,
      { tool },
    )
  }
  return { ref, sha256, mediaType }
}

/**
 * 从工具字符串参数构造并校验不可变 CAD 引用。
 * @param ref - `<资源名>@<64 位摘要>`。
 * @param expectedSha256 - 可选的调用方期望摘要；与 ref 尾摘要不符时拒绝。
 * @param expectedName - 必须匹配的资源名。
 * @param tool - 发起调用的工具名。
 * @returns 规范化的 JSON 资源引用。
 * @throws PatentToolError 引用格式或期望摘要不一致时。
 */
export function immutableCadRefFromString(
  ref: string,
  expectedSha256: string | undefined,
  expectedName: CadResourceName,
  tool: string,
): CadJsonSourceRef {
  const match = new RegExp(`^${expectedName}@([0-9a-f]{64})$`, 'u').exec(ref)
  if (match === null) {
    throw new PatentToolError(
      'invalid_tool_input',
      `不可变 CAD 引用必须是 ${expectedName}@<64 位摘要>：${ref}`,
      { tool },
    )
  }
  return normalizeImmutableCadRef({
    ref,
    sha256: expectedSha256 ?? (match[1] as string),
    mediaType: 'application/json',
  }, expectedName, tool)
}

/**
 * 解析携带 CAD 来源引用的工具所属案卷目录。
 * @param caseId - 当前案号。
 * @param workRoot - 部署工作根。
 * @param cwd - 当前工作目录。
 * @param tool - 发起调用的工具名。
 * @returns 位于授权工作目录内的案卷根目录。
 * @throws PatentToolError 缺案号、无法解析或目录越出授权根时。
 */
export function resolveCadSourceCaseDir(
  caseId: string | undefined,
  workRoot: string | undefined,
  cwd: string,
  tool: string,
): string {
  if (caseId === undefined || caseId.trim() === '') {
    throw new PatentToolError('invalid_tool_input', '使用 CAD 来源引用必须给出 case_id', { tool })
  }
  const found = lookupCaseRoot({
    caseId,
    workRoot,
    cwd,
    createNameError: message => new PatentToolError('invalid_tool_input', message, { tool }),
  })
  if (found.kind === 'unresolved') {
    throw new PatentToolError(
      'invalid_tool_input',
      '无法解析案卷目录：请传案号并配置 workbenchCaseRoot，或在案卷目录内调用',
      { tool },
    )
  }
  const root = workRoot === undefined ? cwd : resolve(cwd, workRoot)
  return resolveConfinedPath(found.dir, root, '案卷目录', message =>
    new PatentToolError('invalid_tool_input', message, { tool }))
}

/**
 * 从 legacy 案卷重读并验证一个 `cad_source_bundle`。
 * @param caseDir - 已授权的案卷目录。
 * @param scope - 请求所属案件作用域。
 * @param ref - 已规范化的不可变来源引用。
 * @param tool - 发起调用的工具名。
 * @returns 已完成离线字节核验的来源。
 * @throws PatentToolError 引用、作用域、清单或任一文件摘要不合法时。
 */
export async function loadLegacyVerifiedCadSource(
  caseDir: string,
  scope: CadSourceScope,
  ref: SourceContentRef,
  tool: string,
): Promise<VerifiedCadSource> {
  const normalized = normalizeImmutableCadRef(ref, 'cad_source_bundle', tool)
  const reader = createLegacyCadSourceCasReader(caseDir, scope)
  let verified: VerifiedCadSource
  try {
    verified = await loadVerifiedCadSource(reader, normalized.ref, normalized.sha256)
  } catch (error) {
    if (error instanceof PatentToolError) throw error
    const missing = error instanceof Error && 'code' in error
      && (error.code === 'CAD_RESOURCE_MISSING' || error.code === 'ENOENT')
    throw new PatentToolError(
      missing ? 'file_not_found' : 'tool_execution_failed',
      `CAD 来源离线重读失败：${error instanceof Error ? error.message : String(error)}`,
      { tool },
    )
  }
  if (verified.bundleRef.ref !== normalized.ref || verified.bundleRef.sha256 !== normalized.sha256) {
    throw new PatentToolError('file_conflict', `CAD 来源引用在重读前后不一致：${normalized.ref}`, { tool })
  }
  return verified
}
