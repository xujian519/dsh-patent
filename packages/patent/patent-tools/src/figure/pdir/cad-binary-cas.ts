/**
 * CAD 建模源与导出模型的二进制内容寻址存储。
 *
 * legacy 后端写入受限案卷目录中的 `figure-sources/<sha256>.<ext>`；受管后端只
 * 使用 `CaseToolScope.putObject/readObject`。两者均按原始字节计算完整 SHA-256，
 * 不把 `.FCStd`、BREP 或其他二进制内容转成 UTF-8 文本。
 * @module @deepseek-ai/dsh-patent-tools/figure/pdir/cad-binary-cas
 */

import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { resolveConfinedPath } from '@deepseek-ai/dsh-patent-core-host'
import type {
  CadExportFile,
  CadSourceFile,
  SourceMediaType,
} from '@deepseek-ai/dsh-patent-core'
import type { CaseToolScope } from '@deepseek-ai/dsh-patent-case-tools'
import { PatentToolError } from '../../error.ts'
import { readImmutableBytes, writeImmutableBytes } from './source-store.ts'

/** 可由二进制 CAS 保存的封闭格式集合。 */
export type CadBinaryFormat = CadSourceFile['format'] | CadExportFile['format']

/** 描述原始字节的格式与媒体类型，二者必须来自同一受支持组合。 */
export type CadBinaryDescriptor = {
  readonly mediaType: SourceMediaType
  readonly format: CadBinaryFormat
}

/** legacy 案卷目录或受管对象库上的二进制 CAD 存储端口。 */
export type CadByteStore = {
  /**
   * 写入原始字节。
   * @param bytes - 完整原始字节。
   * @param descriptor - 已支持的格式与媒体类型组合。
   * @returns 可供读取的引用与完整 SHA-256。
   */
  put(bytes: Uint8Array, descriptor: CadBinaryDescriptor): Promise<{ readonly ref: string; readonly sha256: string }>
  /**
   * 按引用读取并核对原始字节。
   * @param ref - `put` 返回的引用。
   * @returns 完整原始字节。
   */
  read(ref: string): Promise<Uint8Array>
}

type BinaryFormatSpec = {
  readonly extension: 'fcstd' | 'json' | 'py' | 'step' | 'iges' | 'brep'
  readonly mediaType: SourceMediaType
}

const FORMAT_SPECS: Readonly<Record<CadBinaryFormat, BinaryFormatSpec>> = {
  FCStd: { extension: 'fcstd', mediaType: 'application/octet-stream' },
  JSON: { extension: 'json', mediaType: 'application/json' },
  Python: { extension: 'py', mediaType: 'text/plain' },
  STEP: { extension: 'step', mediaType: 'model/step' },
  IGES: { extension: 'iges', mediaType: 'model/iges' },
  BREP: { extension: 'brep', mediaType: 'application/octet-stream' },
}

const LEGACY_REF_PATTERN = /^figure-sources\/([0-9a-f]{64})\.(fcstd|json|py|step|iges|brep)$/u
const OBJECT_REF_PATTERN = /^sha256:([0-9a-f]{64})$/u
const BYTE_TOOL = 'cad_binary_cas'

function sha256Bytes(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function assertDescriptor(descriptor: CadBinaryDescriptor): BinaryFormatSpec {
  const spec = FORMAT_SPECS[descriptor.format]
  if (spec.mediaType !== descriptor.mediaType) {
    throw new PatentToolError(
      'invalid_tool_input',
      `CAD 二进制格式 ${descriptor.format} 需要媒体类型 ${spec.mediaType}，收到 ${descriptor.mediaType}`,
      { tool: BYTE_TOOL },
    )
  }
  return spec
}

/**
 * 创建案卷目录内的 legacy 二进制 CAD 存储。
 * @param caseDir - 已由调用方授权并限制的案卷根目录。
 * @returns 以 `figure-sources` 为根、按内部格式表物化的存储。
 */
export function createLegacyCadByteStore(caseDir: string): CadByteStore {
  const sourceRoot = resolveConfinedPath(
    'figure-sources',
    caseDir,
    'CAD 二进制来源目录',
    message => new PatentToolError('path_not_allowed', message, { tool: BYTE_TOOL }),
  )
  return {
    async put(bytes, descriptor) {
      const spec = assertDescriptor(descriptor)
      const sha256 = sha256Bytes(bytes)
      const ref = `figure-sources/${sha256}.${spec.extension}`
      await writeImmutableBytes(join(sourceRoot, `${sha256}.${spec.extension}`), bytes, sha256, 'CAD 原始字节来源')
      return { ref, sha256 }
    },
    async read(ref) {
      const match = LEGACY_REF_PATTERN.exec(ref)
      if (match === null) {
        throw new PatentToolError(
          'invalid_tool_input',
          `legacy CAD 二进制引用必须为 figure-sources/<64位摘要>.<受支持扩展名>：${ref}`,
          { tool: BYTE_TOOL },
        )
      }
      const sha256 = match[1] as string
      const extension = match[2] as BinaryFormatSpec['extension']
      return readImmutableBytes(join(sourceRoot, `${sha256}.${extension}`), sha256)
    },
  }
}

/**
 * 创建受管案件对象库上的二进制 CAD 存储。
 * @param scope - 当前受管操作的精确对象读写端口。
 * @returns 使用 `sha256:<hex>` 引用的对象存储适配器。
 */
export function createManagedCadByteStore(scope: Pick<CaseToolScope, 'putObject' | 'readObject'>): CadByteStore {
  return {
    async put(bytes, descriptor) {
      assertDescriptor(descriptor)
      const sha256 = sha256Bytes(bytes)
      const written = await scope.putObject(bytes)
      const expected = `sha256:${sha256}`
      if (written.digest !== expected || written.byteLength !== bytes.byteLength) {
        throw new PatentToolError('tool_execution_failed', `受管对象写入回执与 CAD 原始字节摘要不符：期望 ${expected}`, { tool: BYTE_TOOL })
      }
      return { ref: expected, sha256 }
    },
    async read(ref) {
      const match = OBJECT_REF_PATTERN.exec(ref)
      if (match === null) {
        throw new PatentToolError('invalid_tool_input', `受管 CAD 二进制引用必须为 sha256:<64位摘要>：${ref}`, { tool: BYTE_TOOL })
      }
      const sha256 = match[1] as string
      const object = await scope.readObject(`sha256:${sha256}` as Parameters<CaseToolScope['readObject']>[0])
      if (object.digest !== `sha256:${sha256}` || sha256Bytes(object.bytes) !== sha256) {
        throw new PatentToolError('tool_execution_failed', `受管 CAD 对象 ${ref} 的正文摘要不符`, { tool: BYTE_TOOL })
      }
      return new Uint8Array(object.bytes)
    },
  }
}
