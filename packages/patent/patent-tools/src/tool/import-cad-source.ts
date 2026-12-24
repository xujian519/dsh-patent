/**
 * `import_cad_source`：把工作区内已获准读取的 CAD 建模源和导出模型导入当前案卷。
 * 工具只读取原始字节并调用宿主导入编排，不执行脚本，也不接受调用方代填摘要。
 * @module @deepseek-ai/dsh-patent-tools/tool/import-cad-source
 */

import { readFile, stat } from 'node:fs/promises'
import { basename, resolve } from 'node:path'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { resolveConfinedPath } from '@deepseek-ai/dsh-patent-core'
import type { CadSourceScope } from '@deepseek-ai/dsh-patent-core'
import { errorMessage } from '@deepseek-ai/dsh-value'
import { PatentToolError } from '../error.ts'
import {
  createLegacyCadSourceImportPort,
  importCadSource,
} from '../figure/cad-source-service.ts'
import { callCwd, type ToolCwdResolver } from './internal/cwd.ts'

const TOOL = 'import_cad_source'
const MAX_IMPORT_BYTES = 512 * 1024 * 1024
const SOURCE_FORMATS = ['FCStd', 'JSON', 'Python'] as const
const SOURCE_ROLES = ['feature_document', 'parameter_set', 'script', 'sketch'] as const
const EXPORT_FORMATS = ['STEP', 'IGES', 'BREP'] as const

/** 导入工具依赖。 */
export type ImportCadSourceDeps = {
  /** 相对路径解析基准。 */
  readonly cwd?: string
  /** 按调用解析当前工作目录。 */
  readonly resolveCwd?: ToolCwdResolver
  /** 授权工作区根；所有输入和案卷目录必须留在其中。 */
  readonly workspaceRoot?: string
}

function inputError(message: string): PatentToolError {
  return new PatentToolError('invalid_tool_input', message, { tool: TOOL })
}

async function confinedExistingPath(raw: string, cwd: string, root: string, field: string): Promise<string> {
  const absolute = resolve(cwd, raw)
  const path = resolveConfinedPath(absolute, root, field, () => inputError(`${field} 越出授权工作区：${raw}`))
  try {
    const info = await stat(path)
    if (!info.isFile()) throw inputError(`${field} 不是普通文件：${raw}`)
    if (info.size > MAX_IMPORT_BYTES) throw inputError(`${field} 超过单文件 ${String(MAX_IMPORT_BYTES)} 字节上限：${raw}`)
  } catch (error) {
    if (error instanceof PatentToolError) throw error
    throw new PatentToolError('file_not_found', `${field} 不可读：${raw}：${errorMessage(error)}`, { tool: TOOL })
  }
  return path
}

async function readBounded(path: string, raw: string, signal: AbortSignal): Promise<Uint8Array> {
  signal.throwIfAborted()
  let bytes: Uint8Array
  try {
    bytes = await readFile(path)
  } catch (error) {
    throw new PatentToolError('file_not_found', `CAD 输入不可读：${raw}：${errorMessage(error)}`, { tool: TOOL })
  }
  if (bytes.byteLength > MAX_IMPORT_BYTES) throw inputError(`CAD 输入超过单文件 ${String(MAX_IMPORT_BYTES)} 字节上限：${raw}`)
  return new Uint8Array(bytes)
}

/**
 * 创建模型可见的人工 CAD 来源导入工具。
 * @param deps - 工作区与当前目录解析依赖。
 * @returns 可由插件注册的工具定义。
 */
export function createImportCadSourceTool(deps: ImportCadSourceDeps = {}): ToolDefinition {
  return defineTool({
    name: TOOL,
    description: '导入工作区内已存在的 CAD 建模源与导出模型，生成不可变 cad_source_bundle 引用。工具只读取并哈希原始字节，不执行脚本，不接受调用方提供的摘要；有建模源为 authored，只有导出模型为 export-only。',
    parameters: {
      case_id: { type: 'string', required: true, description: '当前案卷标识，写入来源清单作用域' },
      case_dir: { type: 'string', required: true, description: '案卷目录，相对于当前工作目录解析且必须留在授权工作区内' },
      source_files: {
        type: 'array',
        description: '可选建模源文件；每个条目的 role、format、encoding 必须显式给出',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            path: { type: 'string', required: true },
            role: { type: 'string', enum: [...SOURCE_ROLES], required: true },
            format: { type: 'string', enum: [...SOURCE_FORMATS], required: true },
            encoding: { type: 'string', enum: ['binary', 'utf-8'], required: true },
            name_hint: { type: 'string' },
          },
        },
      },
      export_files: {
        type: 'array',
        description: '投影用导出模型文件；至少为零个，reference-only 时必须同时给 limitations',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            path: { type: 'string', required: true },
            format: { type: 'string', enum: [...EXPORT_FORMATS], required: true },
          },
        },
      },
      provider_id: { type: 'string', description: '来源工具标识；缺省为 manual-import' },
      adapter_version: { type: 'string', description: '适配器版本；缺省为 patent-tools-manual-v1' },
      kernel_name: { type: 'string', description: '可选 CAD 内核名' },
      kernel_version: { type: 'string', description: '可选 CAD 内核版本' },
      limitations: {
        type: 'array',
        items: { type: 'string' },
        description: '无法完整重建或适用范围的限制说明',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          bundle_ref: { type: 'string', required: true },
          bundle_sha256: { type: 'string', required: true },
          evidence_level: { type: 'string', enum: ['authored', 'export-only', 'reference-only'], required: true },
          source_refs: { type: 'array', items: { type: 'string' }, required: true },
          export_refs: { type: 'array', items: { type: 'string' }, required: true },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: `CAD 来源已导入：${value.bundle_ref}\n证据水平：${value.evidence_level}；建模源 ${String(value.source_refs.length)} 个，导出模型 ${String(value.export_refs.length)} 个。`,
      }],
    },
    async execute(args, exec) {
      const cwd = await callCwd(deps, exec)
      const root = resolve(deps.workspaceRoot ?? cwd)
      if (args.case_id.trim() === '') throw inputError('case_id 不能为空')
      const caseDir = resolveConfinedPath(resolve(cwd, args.case_dir), root, 'case_dir', () => inputError(`case_dir 越出授权工作区：${args.case_dir}`))
      try {
        if (!(await stat(caseDir)).isDirectory()) throw inputError(`case_dir 不是目录：${args.case_dir}`)
      } catch (error) {
        if (error instanceof PatentToolError) throw error
        throw new PatentToolError('file_not_found', `case_dir 不可读：${args.case_dir}：${errorMessage(error)}`, { tool: TOOL })
      }
      const sourceFiles = []
      for (const file of args.source_files ?? []) {
        const path = await confinedExistingPath(file.path, cwd, root, 'source_files[].path')
        sourceFiles.push({
          bytes: await readBounded(path, file.path, exec.signal),
          role: file.role,
          format: file.format,
          encoding: file.encoding,
          nameHint: file.name_hint ?? basename(file.path),
        })
      }
      const exportFiles = []
      for (const file of args.export_files ?? []) {
        const path = await confinedExistingPath(file.path, cwd, root, 'export_files[].path')
        exportFiles.push({
          bytes: await readBounded(path, file.path, exec.signal),
          format: file.format,
          options: {},
        })
      }
      const scope: CadSourceScope = { scopeType: 'case', caseId: args.case_id }
      const kernelName = args.kernel_name
      const kernelVersion = args.kernel_version
      if ((kernelName === undefined) !== (kernelVersion === undefined)) {
        throw inputError('kernel_name 与 kernel_version 必须同时给出或同时省略')
      }
      let limitations = [...(args.limitations ?? [])]
      if (limitations.length === 0 && sourceFiles.length === 0 && exportFiles.length > 0) {
        limitations = ['不能从此包重建建模过程']
      }
      const result = await importCadSource({
        scope,
        provider: {
          providerId: args.provider_id ?? 'manual-import',
          adapterVersion: args.adapter_version ?? 'patent-tools-manual-v1',
          ...(kernelName === undefined || kernelVersion === undefined ? {} : { kernel: { name: kernelName, version: kernelVersion } }),
        },
        sourceFiles,
        exportFiles,
        limitations,
      }, createLegacyCadSourceImportPort(caseDir, scope))
      return {
        bundle_ref: result.bundle.ref,
        bundle_sha256: result.bundle.sha256,
        evidence_level: result.evidenceLevel,
        source_refs: result.sourceFiles.map(ref => ref.ref),
        export_refs: result.exportFiles.map(ref => ref.ref),
      }
    },
  })
}
