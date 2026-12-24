/**
 * CAD 来源清单的离线重读与宿主验证。
 *
 * 本模块只从不可变资源与对象存储读取，不调用 `patentCadSources`，不写文件，
 * 也不启动 CAD。它验证清单、作用域、文件原始字节摘要与已物化本地路径。
 * @module @deepseek-ai/dsh-patent-tools/figure/pdir/cad-source-store
 */

import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { canonicalJson } from '@deepseek-ai/dsh-patent-core'
import type {
  CadSourceBundle,
  CadSourceScope,
  SourceContentRef,
} from '@deepseek-ai/dsh-patent-core'
import { parseCadSourceBundleJson } from '@deepseek-ai/dsh-patent-core'
import type { Digest } from '@deepseek-ai/dsh-patent-case'
import type { CaseToolScope } from '@deepseek-ai/dsh-patent-case-tools'
import {
  parseCadResourceRef,
  readCadResource,
} from '@deepseek-ai/dsh-patent-workflow/artifacts'
import { PatentToolError } from '../../error.ts'
import { readManagedCadResource } from '@deepseek-ai/dsh-patent-case-tools'
import { createLegacyCadByteStore } from './cad-binary-cas.ts'

/** CAD JSON 资源引用；媒体类型固定为 `application/json`。 */
export type CadJsonSourceRef = SourceContentRef & { readonly mediaType: 'application/json' }

/** 已由宿主重新读取并核对摘要的 CAD 来源。 */
export type VerifiedCadSource = {
  readonly bundle: CadSourceBundle
  readonly bundleRef: SourceContentRef
  readonly exportFiles: readonly {
    readonly source: SourceContentRef
    /** legacy 案卷内已物化的受限路径；受管对象没有本地路径。 */
    readonly localPath?: string
  }[]
  readonly evidenceLevel: CadSourceBundle['evidenceLevel']
}

/** 只读的 CAD 来源存储端口。 */
export type CadSourceCasReader = {
  readonly scope: CadSourceScope
  readBundle(ref: string): Promise<string>
  readBytes(ref: string): Promise<Uint8Array>
  localPath?(ref: string): string | undefined
}

function sha256Bytes(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function scopeMatches(left: CadSourceScope, right: CadSourceScope): boolean {
  return canonicalJson(left) === canonicalJson(right)
}

/**
 * 创建读取 legacy 案卷 CAD 资源的只读适配器。
 * @param caseDir - 已授权的案卷根目录。
 * @param scope - 请求的 case 或 project 作用域。
 * @returns 读取清单、原始字节并提供受限物化路径的端口。
 */
export function createLegacyCadSourceCasReader(caseDir: string, scope: CadSourceScope): CadSourceCasReader {
  const bytes = createLegacyCadByteStore(caseDir)
  return {
    scope,
    async readBundle(ref) {
      return (await readCadResource(caseDir, scope, ref)).text
    },
    readBytes: ref => bytes.read(ref),
    localPath(ref) {
      if (!/^figure-sources\/[0-9a-f]{64}\.(fcstd|json|py|step|iges|brep)$/u.test(ref)) return undefined
      return join(caseDir, ref)
    },
  }
}

/**
 * 创建读取受管 CAD 对象与清单的只读适配器。
 * @param scope - 当前受管操作端口。
 * @param resourceScope - 本操作所属案件或项目作用域。
 * @returns 仅使用只读对象方法的离线端口。
 */
export function createManagedCadSourceCasReader(
  scope: Pick<CaseToolScope, 'readObject'>,
  resourceScope: CadSourceScope,
): CadSourceCasReader {
  return {
    scope: resourceScope,
    async readBundle(ref) {
      return (await readManagedCadResource(scope, ref)).text
    },
    async readBytes(ref) {
      const match = /^sha256:([0-9a-f]{64})$/u.exec(ref)
      if (match === null) {
        throw new PatentToolError('invalid_tool_input', `受管 CAD 来源引用无效：${ref}`, { tool: 'cad_source_store' })
      }
      const sha256 = match[1] as string
      const digest = `sha256:${sha256}` as Digest
      const object = await scope.readObject(digest)
      if (object.digest !== digest || sha256Bytes(object.bytes) !== sha256) {
        throw new PatentToolError('tool_execution_failed', `受管 CAD 来源 ${ref} 的原始字节摘要不符`, { tool: 'cad_source_store' })
      }
      return new Uint8Array(object.bytes)
    },
  }
}

/**
 * 从不可变引用重读并验证 CAD 来源，不访问 getExternalProvider。
 * @param reader - 当前 legacy 或受管存储的只读端口。
 * @param ref - `cad_source_bundle@<64 位 sha256>`。
 * @param expectedSha256 - 可选的调用方期望清单摘要。
 * @returns 已验证清单和导出文件引用。
 * @throws PatentToolError 引用、作用域或任一文件原始字节摘要不符时。
 */
export async function loadVerifiedCadSource(
  reader: CadSourceCasReader,
  ref: string,
  expectedSha256?: string,
): Promise<VerifiedCadSource> {
  const parsed = parseCadResourceRef(ref)
  if (parsed.name !== 'cad_source_bundle') {
    throw new PatentToolError('invalid_tool_input', `来源引用必须是 cad_source_bundle：${ref}`, { tool: 'cad_source_store' })
  }
  if (expectedSha256 !== undefined && (!/^[0-9a-f]{64}$/u.test(expectedSha256) || expectedSha256 !== parsed.digest)) {
    throw new PatentToolError('file_conflict', `来源清单期望摘要与引用不符：${ref}`, { tool: 'cad_source_store' })
  }
  const text = await reader.readBundle(ref)
  if (createHash('sha256').update(text).digest('hex') !== parsed.digest) {
    throw new PatentToolError('tool_execution_failed', `来源清单 ${ref} 的正文摘要与引用不符`, { tool: 'cad_source_store' })
  }
  const bundle = parseCadSourceBundleJson(text)
  if (bundle.scope !== undefined && !scopeMatches(bundle.scope, reader.scope)) {
    throw new PatentToolError('path_not_allowed', `来源清单 ${ref} 的作用域与当前请求不符`, { tool: 'cad_source_store' })
  }
  const verifyContent = async (source: SourceContentRef): Promise<void> => {
    const bytes = await reader.readBytes(source.ref)
    if (sha256Bytes(bytes) !== source.sha256) {
      throw new PatentToolError('tool_execution_failed', `CAD 来源文件 ${source.ref} 的原始字节摘要不符`, { tool: 'cad_source_store' })
    }
  }
  for (const file of bundle.sourceFiles) await verifyContent(file.content)
  const exportFiles = []
  for (const file of bundle.exportFiles) {
    await verifyContent(file.content)
    const localPath = reader.localPath?.(file.content.ref)
    exportFiles.push({ source: file.content, ...(localPath === undefined ? {} : { localPath }) })
  }
  return {
    bundle,
    bundleRef: { ref, sha256: parsed.digest, mediaType: 'application/json' },
    exportFiles,
    evidenceLevel: bundle.evidenceLevel,
  }
}
