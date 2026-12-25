/**
 * `cad_component_registry` 的不可变存储、当前指针与登记操作。
 *
 * `componentId` 只能由宿主创建；名称、别名、状态与逐项确认的旧身份迁移会生成新的
 * 不可变登记版本。登记表不含标号，标号继续由附图标记表保存。
 * @module @deepseek-ai/dsh-patent-tools/figure/pdir/cad-component-registry-store
 */

import { randomBytes } from 'node:crypto'
import { canonicalJson, sha256Hex } from '@deepseek-ai/dsh-patent-core'
import type {
  CadComponentRecord,
  CadComponentRegistry,
  CadComponentStatus,
  CadSourceScope,
  SourceContentRef,
} from '@deepseek-ai/dsh-patent-core'
import {
  assertCadComponentRegistry,
  createEmptyCadComponentRegistry,
  parseCadComponentRegistryJson,
  serializeCadComponentRegistry,
} from '@deepseek-ai/dsh-patent-core'
import { putCadResource, readCadResource } from '@deepseek-ai/dsh-patent-workflow/artifacts'
import { PatentToolError } from '../../error.ts'
import { normalizeImmutableCadRef } from './cad-source-binding.ts'
import type { CadJsonSourceRef } from './cad-source-store.ts'
import {
  cadPointerPath,
  publishCadResourcePointer,
  readCadResourcePointer,
  type CadResourcePointer,
} from './cad-pointer-store.ts'

const TOOL = 'cad_component_registry'

/** 读取并核对摘要后的登记版本。 */
export type LoadedCadComponentRegistry = {
  readonly registry: CadComponentRegistry
  readonly ref: CadJsonSourceRef
}

/** 新建部件的输入；componentId 由宿主生成。 */
export type CadComponentCreateInput = {
  readonly name: string
  readonly aliases?: readonly string[]
  readonly status?: CadComponentStatus
}

/** 修改既有部件当前属性的输入；componentId 不变。 */
export type CadComponentUpdateInput = {
  readonly componentId: string
  readonly name?: string
  readonly aliases?: readonly string[]
  readonly status?: CadComponentStatus
}

/** 调用方逐项确认的旧标号迁移。 */
export type CadComponentMigrationInput = {
  readonly legacyComponentId: string
  readonly legacyNumeral: string
  readonly componentId: string
  readonly confirmed: boolean
}

/** 一次登记操作。 */
export type RegisterCadComponentsRequest = {
  readonly scope: CadSourceScope
  readonly baseRegistryRef?: SourceContentRef
  readonly create?: readonly CadComponentCreateInput[]
  readonly update?: readonly CadComponentUpdateInput[]
  readonly migrate?: readonly CadComponentMigrationInput[]
}

/** 登记操作结果；改动时返回新的不可变版本。 */
export type RegisterCadComponentsResult = LoadedCadComponentRegistry & {
  readonly createdComponentIds: readonly string[]
  readonly updatedComponentIds: readonly string[]
  readonly migrationsAdded: number
  readonly pointerPath?: string
}

function scopeMatches(left: CadSourceScope, right: CadSourceScope): boolean {
  return canonicalJson(left) === canonicalJson(right)
}

function inputError(message: string): PatentToolError {
  return new PatentToolError('invalid_tool_input', message, { tool: TOOL })
}

/**
 * 从独立 CAD 资源目录重读并验证指定登记版本。
 * @param caseDir - 案卷根目录。
 * @param scope - 当前请求作用域。
 * @param ref - 不可变 `cad_component_registry` 引用。
 * @returns 校验后的登记与规范引用。
 * @throws PatentToolError 引用、作用域、摘要或字段非法时。
 */
export async function loadCadComponentRegistry(
  caseDir: string,
  scope: CadSourceScope,
  ref: SourceContentRef,
): Promise<LoadedCadComponentRegistry> {
  const normalized = normalizeImmutableCadRef(ref, 'cad_component_registry', TOOL)
  let text: string
  try {
    text = (await readCadResource(caseDir, scope, normalized.ref)).text
  } catch (error) {
    if (error instanceof PatentToolError) throw error
    throw new PatentToolError(
      'tool_execution_failed',
      `CAD 部件登记重读失败：${error instanceof Error ? error.message : String(error)}`,
      { tool: TOOL },
    )
  }
  if (sha256Hex(text) !== normalized.sha256) {
    throw new PatentToolError('tool_execution_failed', `CAD 部件登记 ${normalized.ref} 的正文摘要不符`, { tool: TOOL })
  }
  const registry = parseCadComponentRegistryJson(text)
  if (!scopeMatches(registry.scope, scope)) {
    throw new PatentToolError('path_not_allowed', 'CAD 部件登记作用域与当前请求不一致', { tool: TOOL })
  }
  return { registry, ref: normalized }
}

/**
 * 把登记正文写入独立 CAD 资源目录并返回不可变引用。
 * @param caseDir - 案卷根目录。
 * @param scope - 登记所属作用域。
 * @param registry - 已校验登记。
 * @returns 内容寻址引用与登记。
 */
export async function saveCadComponentRegistry(
  caseDir: string,
  scope: CadSourceScope,
  registry: CadComponentRegistry,
): Promise<LoadedCadComponentRegistry> {
  assertCadComponentRegistry(registry)
  if (!scopeMatches(registry.scope, scope)) throw inputError('部件登记的作用域与保存请求不一致')
  const text = serializeCadComponentRegistry(registry)
  const meta = await putCadResource(caseDir, scope, 'cad_component_registry', text)
  const ref: CadJsonSourceRef = { ref: meta.ref, sha256: meta.digest, mediaType: 'application/json' }
  return { registry, ref: normalizeImmutableCadRef(ref, 'cad_component_registry', TOOL) }
}

/**
 * 读取当前作用域登记指针并重读所指向的不可变版本。
 * @param caseDir - 案卷根目录。
 * @param scope - 当前请求作用域。
 * @returns 当前登记；尚未登记时为 undefined。
 */
export async function readCurrentCadComponentRegistry(
  caseDir: string,
  scope: CadSourceScope,
): Promise<(LoadedCadComponentRegistry & { readonly pointer: CadResourcePointer }) | undefined> {
  const path = cadPointerPath(caseDir, scope, 'cad_component_registry')
  const pointer = await readCadResourcePointer(path, 'cad_component_registry', scope)
  if (pointer === undefined) return undefined
  const loaded = await loadCadComponentRegistry(caseDir, scope, {
    ref: pointer.ref,
    sha256: pointer.sha256,
    mediaType: 'application/json',
  })
  return { ...loaded, pointer }
}

function generatedComponentId(): string {
  return `cmp_${randomBytes(6).toString('hex')}`
}

/**
 * 新建、修改或确认迁移部件，并发布新的不可变登记版本。
 * @param caseDir - 案卷根目录。
 * @param request - 当前作用域与登记动作。
 * @param options - 宿主测试可注入身份生成器；生产使用随机宿主身份。
 * @returns 新登记版本、引用与本次新建身份。
 */
export async function registerCadComponents(
  caseDir: string,
  request: RegisterCadComponentsRequest,
  options: { readonly newComponentId?: () => string } = {},
): Promise<RegisterCadComponentsResult> {
  const pointerPath = cadPointerPath(caseDir, request.scope, 'cad_component_registry')
  const currentPointer = await readCadResourcePointer(pointerPath, 'cad_component_registry', request.scope)
  let base: { readonly registry: CadComponentRegistry; readonly ref?: CadJsonSourceRef }
  if (request.baseRegistryRef !== undefined) {
    base = await loadCadComponentRegistry(caseDir, request.scope, request.baseRegistryRef)
  } else if (currentPointer === undefined) {
    base = { registry: createEmptyCadComponentRegistry(request.scope) }
  } else {
    base = await loadCadComponentRegistry(caseDir, request.scope, {
      ref: currentPointer.ref,
      sha256: currentPointer.sha256,
      mediaType: 'application/json',
    })
  }

  const components: CadComponentRecord[] = base.registry.components.map(component => ({
    componentId: component.componentId,
    name: component.name,
    aliases: [...component.aliases],
    status: component.status,
  }))
  const migrations = [...(base.registry.legacyMigrations ?? [])]
  const createdComponentIds: string[] = []
  const updatedComponentIds: string[] = []
  let migrationsAdded = 0
  const allocate = options.newComponentId ?? generatedComponentId
  for (const input of request.create ?? []) {
    let componentId = allocate()
    for (let attempts = 0; components.some(component => component.componentId === componentId); attempts += 1) {
      if (attempts >= 8) throw inputError('无法生成唯一的宿主 componentId')
      componentId = allocate()
    }
    components.push({
      componentId,
      name: input.name,
      aliases: [...(input.aliases ?? [])],
      status: input.status ?? 'active',
    })
    createdComponentIds.push(componentId)
  }
  for (const input of request.update ?? []) {
    const target = components.find(component => component.componentId === input.componentId)
    if (target === undefined) throw inputError(`登记表中没有部件 ${input.componentId}`)
    if (input.name === undefined && input.aliases === undefined && input.status === undefined) {
      throw inputError(`部件 ${input.componentId} 的修改没有给出 name、aliases 或 status`)
    }
    const index = components.indexOf(target)
    components[index] = {
      ...target,
      ...(input.name === undefined ? {} : { name: input.name }),
      ...(input.aliases === undefined ? {} : { aliases: [...input.aliases] }),
      ...(input.status === undefined ? {} : { status: input.status }),
    }
    updatedComponentIds.push(input.componentId)
  }
  for (const input of request.migrate ?? []) {
    if (!input.confirmed) {
      throw inputError(`旧记录 ${input.legacyComponentId}/${input.legacyNumeral} 尚未逐项确认，不能迁移`)
    }
    if (!components.some(component => component.componentId === input.componentId)) {
      throw inputError(`迁移目标部件不存在：${input.componentId}`)
    }
    const existing = migrations.find(item => item.legacyComponentId === input.legacyComponentId
      && item.legacyNumeral === input.legacyNumeral)
    if (existing !== undefined) {
      if (existing.componentId !== input.componentId) {
        throw inputError(`旧记录 ${input.legacyComponentId}/${input.legacyNumeral} 已迁移到其他部件 ${existing.componentId}`)
      }
      continue
    }
    migrations.push({ ...input, confirmed: true })
    migrationsAdded += 1
  }
  const changed = createdComponentIds.length > 0 || updatedComponentIds.length > 0 || migrationsAdded > 0
  const next: CadComponentRegistry = {
    schemaVersion: 1,
    scope: request.scope,
    components,
    ...(migrations.length === 0 ? {} : { legacyMigrations: migrations }),
  }
  assertCadComponentRegistry(next)
  if (!changed && base.ref !== undefined) {
    return {
      registry: next,
      ref: base.ref,
      createdComponentIds,
      updatedComponentIds,
      migrationsAdded,
    }
  }
  const saved = await saveCadComponentRegistry(caseDir, request.scope, next)
  await publishCadResourcePointer(pointerPath, {
    version: 1,
    resource: 'cad_component_registry',
    scope: request.scope,
    ref: saved.ref.ref,
    sha256: saved.ref.sha256,
    updatedAt: new Date().toISOString(),
  }, currentPointer?.ref)
  return {
    ...saved,
    createdComponentIds,
    updatedComponentIds,
    migrationsAdded,
    pointerPath,
  }
}
