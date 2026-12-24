/**
 * `save_cad_binding_table`：用当前作用域的登记身份保存不可变部件到 CAD 对象映射。
 *
 * 调用方不能提供摘要、路径或 componentId 以外的身份；工具不修改附图或审批。
 * 当前指针发布是可选的独立动作，正式附图仍只消费返回的不可变版本引用。
 * @module @deepseek-ai/dsh-patent-tools/tool/save-cad-binding-table
 */

import { stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { CadBindingRow } from '@deepseek-ai/dsh-patent-core'
import { resolveConfinedPath } from '@deepseek-ai/dsh-patent-core'
import { errorMessage } from '@deepseek-ai/dsh-value'
import { PatentToolError } from '../error.ts'
import { readCurrentCadComponentRegistry } from '../figure/pdir/cad-component-registry-store.ts'
import {
  publishCadBindingCurrent,
  saveCadBindingTable,
} from '../figure/pdir/cad-binding-store.ts'
import { cadPointerPath, readCadResourcePointer } from '../figure/pdir/cad-pointer-store.ts'
import { callCwd, type ToolCwdResolver } from './internal/cwd.ts'

const TOOL = 'save_cad_binding_table'

/** 映射保存工具依赖。 */
export type SaveCadBindingTableToolDeps = {
  readonly cwd?: string
  readonly resolveCwd?: ToolCwdResolver
  readonly workspaceRoot?: string
}

function inputError(message: string): PatentToolError {
  return new PatentToolError('invalid_tool_input', message, { tool: TOOL })
}

/**
 * 创建模型可见的映射表保存工具。
 * @param deps - 工作区与当前目录解析依赖。
 * @returns 可由插件注册的工具定义。
 */
export function createSaveCadBindingTableTool(deps: SaveCadBindingTableToolDeps = {}): ToolDefinition {
  return defineTool({
    name: TOOL,
    description: '以当前作用域不可变部件登记保存 cad_binding_table。调用方只给稳定 componentId、提供方、CAD 对象与锚点规则；摘要和路径由宿主生成。不修改附图或审批。',
    parameters: {
      case_id: { type: 'string', required: true, description: '当前案卷标识' },
      case_dir: { type: 'string', required: true, description: '案卷目录，必须位于授权工作区内' },
      publish_current: { type: 'boolean', description: '默认 false；为 true 时另行推进当前映射指针' },
      rows: {
        type: 'array',
        required: true,
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            component_id: { type: 'string', required: true },
            provider_id: { type: 'string', required: true },
            cad_object: { type: 'string', required: true },
            role: { type: 'string', required: true, enum: ['part', 'subassembly', 'feature'] },
            anchor_rules: {
              type: 'array',
              required: true,
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  rule_id: { type: 'string', required: true },
                  kind: { type: 'string', required: true },
                  params: { type: 'object', additionalProperties: true },
                },
              },
            },
          },
        },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          binding_ref: { type: 'string', required: true },
          binding_sha256: { type: 'string', required: true },
          component_registry_ref: { type: 'string', required: true },
          published_current: { type: 'boolean', required: true },
          row_count: { type: 'integer', required: true },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: `CAD 映射表已保存：${value.binding_ref}\n部件 ${String(value.row_count)} 行；当前指针${value.published_current ? '已发布' : '未发布'}。`,
      }],
    },
    async execute(args, exec) {
      const allowedArgs = new Set(['case_id', 'case_dir', 'rows', 'publish_current'])
      for (const key of Object.keys(args)) {
        if (!allowedArgs.has(key)) throw inputError(`不接受调用方字段 ${key}；摘要和路径只能由宿主生成`)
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
      const scope = { scopeType: 'case' as const, caseId: args.case_id }
      const registry = await readCurrentCadComponentRegistry(caseDir, scope)
      if (registry === undefined) {
        throw new PatentToolError('invalid_tool_input', '当前案卷尚未建立部件登记；请先运行 register_cad_component', { tool: TOOL })
      }
      const rows: CadBindingRow[] = args.rows.map(row => ({
        componentId: row.component_id,
        providerId: row.provider_id,
        cadObject: row.cad_object,
        role: row.role,
        anchorRules: row.anchor_rules.map(rule => ({
          ruleId: rule.rule_id,
          kind: rule.kind,
          ...(rule.params === undefined ? {} : { params: rule.params }),
        })),
      }))
      const saved = await saveCadBindingTable(caseDir, {
        scope,
        componentRegistry: registry.ref,
        rows,
      })
      let publishedCurrent = false
      if (args.publish_current === true) {
        const pointerPath = cadPointerPath(caseDir, scope, 'cad_binding_table')
        const current = await readCadResourcePointer(pointerPath, 'cad_binding_table', scope)
        await publishCadBindingCurrent(caseDir, scope, saved.ref, current?.ref)
        publishedCurrent = true
      }
      return {
        binding_ref: saved.ref.ref,
        binding_sha256: saved.ref.sha256,
        component_registry_ref: registry.ref.ref,
        published_current: publishedCurrent,
        row_count: saved.table.rows.length,
      }
    },
  })
}
