/**
 * `register_cad_component`：新建、修改或逐项确认迁移稳定 CAD 部件身份。
 *
 * 新建时 componentId 只由宿主生成；模型不能指定身份或摘要。每次有效修改写入新的
 * 不可变 `cad_component_registry` 版本并推进当前作用域指针，登记记录不含标号。
 * @module @deepseek-ai/dsh-patent-tools/tool/register-cad-component
 */

import { stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { resolveConfinedPath } from '@deepseek-ai/dsh-patent-core'
import { errorMessage } from '@deepseek-ai/dsh-value'
import { PatentToolError } from '../error.ts'
import { registerCadComponents } from '../figure/pdir/cad-component-registry-store.ts'
import { callCwd, type ToolCwdResolver } from './internal/cwd.ts'

const TOOL = 'register_cad_component'

/** 登记工具依赖。 */
export type RegisterCadComponentToolDeps = {
  readonly cwd?: string
  readonly resolveCwd?: ToolCwdResolver
  readonly workspaceRoot?: string
}

function inputError(message: string): PatentToolError {
  return new PatentToolError('invalid_tool_input', message, { tool: TOOL })
}

/**
 * 创建模型可见的部件登记工具。
 * @param deps - 工作区与当前目录解析依赖。
 * @returns 可由插件注册的工具定义。
 */
export function createRegisterCadComponentTool(deps: RegisterCadComponentToolDeps = {}): ToolDefinition {
  return defineTool({
    name: TOOL,
    description: '新建、改名/别名/状态或逐项确认旧标号迁移。componentId 由宿主生成且永不改变；登记不含标号。返回不可变 cad_component_registry 引用。',
    parameters: {
      case_id: { type: 'string', required: true, description: '当前案卷标识，写入登记作用域' },
      case_dir: { type: 'string', required: true, description: '案卷目录，必须位于授权工作区内' },
      create: {
        type: 'array',
        description: '新建部件；只给名称/别名/状态，componentId 由宿主生成',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            name: { type: 'string', required: true },
            aliases: { type: 'array', items: { type: 'string' } },
            status: { type: 'string', enum: ['active', 'disabled'] },
          },
        },
      },
      update: {
        type: 'array',
        description: '修改既有稳定 componentId 的名称、别名或状态；componentId 不变',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            component_id: { type: 'string', required: true },
            name: { type: 'string' },
            aliases: { type: 'array', items: { type: 'string' } },
            status: { type: 'string', enum: ['active', 'disabled'] },
          },
        },
      },
      migrate: {
        type: 'array',
        description: '逐项确认旧标号记录到稳定 componentId 的迁移；confirmed 必须为 true',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            legacy_component_id: { type: 'string', required: true },
            legacy_numeral: { type: 'string', required: true },
            component_id: { type: 'string', required: true },
            confirmed: { type: 'boolean', enum: [true], required: true },
          },
        },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          component_registry_ref: { type: 'string', required: true },
          component_registry_sha256: { type: 'string', required: true },
          created_component_ids: { type: 'array', required: true, items: { type: 'string' } },
          updated_component_ids: { type: 'array', required: true, items: { type: 'string' } },
          migrations_added: { type: 'integer', required: true },
          components: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                component_id: { type: 'string', required: true },
                name: { type: 'string', required: true },
                aliases: { type: 'array', required: true, items: { type: 'string' } },
                status: { type: 'string', required: true, enum: ['active', 'disabled'] },
              },
            },
          },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: `CAD 部件登记已保存：${value.component_registry_ref}\n新建 ${String(value.created_component_ids.length)}，修改 ${String(value.updated_component_ids.length)}，迁移 ${String(value.migrations_added)}。`,
      }],
    },
    async execute(args, exec) {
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
      const create = args.create ?? []
      const update = args.update ?? []
      const migrate = args.migrate ?? []
      if (create.length + update.length + migrate.length === 0) {
        throw inputError('至少提供 create、update 或 migrate 一项')
      }
      if (args.case_id.trim() === '') throw inputError('case_id 不能为空')
      const result = await registerCadComponents(caseDir, {
        scope: { scopeType: 'case', caseId: args.case_id },
        ...(create.length === 0 ? {} : { create }),
        ...(update.length === 0 ? {} : {
          update: update.map(item => ({
            componentId: item.component_id,
            ...(item.name === undefined ? {} : { name: item.name }),
            ...(item.aliases === undefined ? {} : { aliases: item.aliases }),
            ...(item.status === undefined ? {} : { status: item.status }),
          })),
        }),
        ...(migrate.length === 0 ? {} : {
          migrate: migrate.map(item => ({
            legacyComponentId: item.legacy_component_id,
            legacyNumeral: item.legacy_numeral,
            componentId: item.component_id,
            confirmed: item.confirmed,
          })),
        }),
      })
      return {
        component_registry_ref: result.ref.ref,
        component_registry_sha256: result.ref.sha256,
        created_component_ids: [...result.createdComponentIds],
        updated_component_ids: [...result.updatedComponentIds],
        migrations_added: result.migrationsAdded,
        components: result.registry.components.map(component => ({
          component_id: component.componentId,
          name: component.name,
          aliases: [...component.aliases],
          status: component.status,
        })),
      }
    },
  })
}
