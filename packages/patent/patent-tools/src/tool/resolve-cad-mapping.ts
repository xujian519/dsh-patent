/**
 * `resolve_cad_mapping`：唯一允许在生成附图前调用 CAD 提供方解析对象坐标的模型入口。
 *
 * 输出是不可变 `cad_mapping_resolution` 快照；后续 prepare/build 只读该快照。
 * @module @deepseek-ai/dsh-patent-tools/tool/resolve-cad-mapping
 */

import { stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { resolveConfinedPath } from '@deepseek-ai/dsh-patent-core'
import { errorMessage } from '@deepseek-ai/dsh-value'
import { PatentToolError } from '../error.ts'
import type { PatentCadSources } from '../figure/cad-source-service.ts'
import { resolveCadMappingSnapshot } from '../figure/pdir/cad-mapping-resolver.ts'
import { callCwd, type ToolCwdResolver } from './internal/cwd.ts'

const TOOL = 'resolve_cad_mapping'

const CAD_REF_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    ref: { type: 'string', required: true },
    sha256: { type: 'string', required: true },
    mediaType: { type: 'string', enum: ['application/json'], required: true },
  },
} as const

/** 解析工具依赖。 */
export type ResolveCadMappingToolDeps = {
  readonly cwd?: string
  readonly resolveCwd?: ToolCwdResolver
  readonly workspaceRoot?: string
  readonly getFacade?: () => PatentCadSources | undefined
}

function inputError(message: string): PatentToolError {
  return new PatentToolError('invalid_tool_input', message, { tool: TOOL })
}

/**
 * 创建模型可见的独立映射解析工具。
 * @param deps - 工作区、当前目录与 CAD 门面依赖。
 * @returns 可由插件注册的工具定义。
 */
export function createResolveCadMappingTool(deps: ResolveCadMappingToolDeps = {}): ToolDefinition {
  return defineTool({
    name: TOOL,
    description: '调用指定 CAD 提供方解析映射表中的对象规则，写入不可变 cad_mapping_resolution 快照并返回引用。该工具是生成前唯一调用提供方解析坐标的入口；不修改映射表或审批。',
    parameters: {
      case_id: { type: 'string', required: true, description: '当前案卷标识' },
      case_dir: { type: 'string', required: true, description: '案卷目录，必须位于授权工作区内' },
      cad_source_ref: { ...CAD_REF_SCHEMA, required: true, description: '不可变 cad_source_bundle 引用' },
      cad_component_registry_ref: { ...CAD_REF_SCHEMA, required: true, description: '指定版本 cad_component_registry 引用' },
      cad_binding_table_ref: { ...CAD_REF_SCHEMA, required: true, description: '指定版本 cad_binding_table 引用' },
      provider_id: { type: 'string', required: true, description: '负责解析的 CAD 提供方标识' },
      numerals: {
        type: 'array',
        required: true,
        description: '独立标号表的 componentId 到 numeral 分配；解析快照固定保存该分配',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            component_id: { type: 'string', required: true },
            numeral: { type: 'string', required: true },
          },
        },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          mapping_resolution_ref: { type: 'string', required: true },
          mapping_resolution_sha256: { type: 'string', required: true },
          resolved_count: { type: 'integer', required: true },
          unresolved_count: { type: 'integer', required: true },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: `CAD 映射解析快照已保存：${value.mapping_resolution_ref}\n已解析 ${String(value.resolved_count)}，未解析 ${String(value.unresolved_count)}。`,
      }],
    },
    async execute(args, exec) {
      const allowed = new Set([
        'case_id', 'case_dir', 'cad_source_ref', 'cad_component_registry_ref', 'cad_binding_table_ref',
        'provider_id', 'numerals',
      ])
      for (const key of Object.keys(args)) {
        if (!allowed.has(key)) throw inputError(`不接受调用方字段 ${key}`)
      }
      const cwd = await callCwd(deps, exec)
      const root = resolve(deps.workspaceRoot ?? cwd)
      const caseDir = resolveConfinedPath(resolve(cwd, args.case_dir), root, 'case_dir', () =>
        inputError(`case_dir 越出授权工作区：${args.case_dir}`))
      try {
        if (!(await stat(caseDir)).isDirectory()) throw inputError(`case_dir 不是目录：${args.case_dir}`)
      } catch (error) {
        if (error instanceof PatentToolError) throw error
        throw new PatentToolError('file_not_found', `case_dir 不可读：${args.case_dir}：${errorMessage(error)}`, { tool: TOOL })
      }
      if (args.case_id.trim() === '') throw inputError('case_id 不能为空')
      const facade = deps.getFacade?.()
      if (facade === undefined) {
        throw new PatentToolError('setup_required', 'patentCadSources 门面未发布；请启用 cadSourcesEnabled 并安装 CAD 提供方', { tool: TOOL })
      }
      const saved = await resolveCadMappingSnapshot({
        caseDir,
        scope: { scopeType: 'case', caseId: args.case_id },
        bundle: args.cad_source_ref,
        componentRegistry: args.cad_component_registry_ref,
        bindingTable: args.cad_binding_table_ref,
        providerId: args.provider_id,
        numerals: args.numerals.map(item => ({ componentId: item.component_id, numeral: item.numeral })),
        facade,
      })
      const resolved = saved.resolution.rows.filter(row => row.status === 'resolved').length
      return {
        mapping_resolution_ref: saved.ref.ref,
        mapping_resolution_sha256: saved.ref.sha256,
        resolved_count: resolved,
        unresolved_count: saved.resolution.rows.length - resolved,
      }
    },
  })
}
