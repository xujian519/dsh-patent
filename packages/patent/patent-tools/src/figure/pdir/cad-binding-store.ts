/**
 * `cad_binding_table` 的不可变存储与独立当前指针。
 *
 * 映射表只引用指定版本的部件登记；保存产生内容寻址新版本，当前指针另行推进。
 * 正式附图只消费不可变表引用，不消费可移动指针。
 * @module @deepseek-ai/dsh-patent-tools/figure/pdir/cad-binding-store
 */

import { sha256Hex } from '@deepseek-ai/dsh-patent-core'
import type {
  CadBindingRow,
  CadBindingTable,
  CadComponentRegistry,
  CadSourceScope,
  SourceContentRef,
} from '@deepseek-ai/dsh-patent-core'
import {
  assertCadBindingTable,
  parseCadBindingTableJson,
  serializeCadBindingTable,
} from '@deepseek-ai/dsh-patent-core'
import { putCadResource, readCadResource } from '@deepseek-ai/dsh-patent-workflow/artifacts'
import { PatentToolError } from '../../error.ts'
import { normalizeImmutableCadRef } from './cad-source-binding.ts'
import type { CadJsonSourceRef } from './cad-source-store.ts'
import {
  loadCadComponentRegistry,
  type LoadedCadComponentRegistry,
} from './cad-component-registry-store.ts'
import {
  cadPointerPath,
  publishCadResourcePointer,
  readCadResourcePointer,
  type CadResourcePointer,
} from './cad-pointer-store.ts'

const TOOL = 'cad_binding_store'

/** 读取并跨登记校验后的映射表。 */
export type LoadedCadBindingTable = {
  readonly table: CadBindingTable
  readonly ref: CadJsonSourceRef
  readonly registry: LoadedCadComponentRegistry
}

/** 保存映射表的输入；引用只能是不可变登记版本。 */
export type SaveCadBindingTableInput = {
  readonly scope: CadSourceScope
  readonly componentRegistry: SourceContentRef
  readonly rows: readonly CadBindingRow[]
}

function inputError(message: string): PatentToolError {
  return new PatentToolError('invalid_tool_input', message, { tool: TOOL })
}

async function readText(caseDir: string, scope: CadSourceScope, ref: string): Promise<string> {
  try {
    return (await readCadResource(caseDir, scope, ref)).text
  } catch (error) {
    if (error instanceof PatentToolError) throw error
    throw new PatentToolError(
      'tool_execution_failed',
      `CAD 映射表重读失败：${error instanceof Error ? error.message : String(error)}`,
      { tool: TOOL },
    )
  }
}

/**
 * 从不可变存储读取映射表，并重读其指定版本的登记做交叉校验。
 * @param caseDir - 案卷根目录。
 * @param scope - 当前请求作用域。
 * @param ref - 不可变 `cad_binding_table` 引用。
 * @returns 映射表、规范引用与对应登记。
 */
export async function loadCadBindingTable(
  caseDir: string,
  scope: CadSourceScope,
  ref: SourceContentRef,
): Promise<LoadedCadBindingTable> {
  const normalized = normalizeImmutableCadRef(ref, 'cad_binding_table', TOOL)
  const text = await readText(caseDir, scope, normalized.ref)
  if (sha256Hex(text) !== normalized.sha256) {
    throw new PatentToolError('tool_execution_failed', `CAD 映射表 ${normalized.ref} 的正文摘要不符`, { tool: TOOL })
  }
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw inputError('CAD 映射表不是合法 JSON')
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw inputError('CAD 映射表必须是对象')
  const registryInput = (raw as Record<string, unknown>)['componentRegistry']
  if (typeof registryInput !== 'object' || registryInput === null || Array.isArray(registryInput)) {
    throw inputError('CAD 映射表缺少 componentRegistry')
  }
  const registryRef = normalizeImmutableCadRef(registryInput as SourceContentRef, 'cad_component_registry', TOOL)
  const registry = await loadCadComponentRegistry(caseDir, scope, registryRef)
  const table = parseCadBindingTableJson(text, registry.registry)
  return { table, ref: normalized, registry }
}

/**
 * 校验并保存新的不可变映射表版本。
 * @param caseDir - 案卷根目录。
 * @param input - 作用域、指定登记版本与映射行。
 * @returns 新映射表与内容寻址引用。
 */
export async function saveCadBindingTable(
  caseDir: string,
  input: SaveCadBindingTableInput,
): Promise<LoadedCadBindingTable> {
  const registryRef = normalizeImmutableCadRef(input.componentRegistry, 'cad_component_registry', TOOL)
  const registry = await loadCadComponentRegistry(caseDir, input.scope, registryRef)
  const table: CadBindingTable = {
    schemaVersion: 1,
    scope: input.scope,
    componentRegistry: registry.ref,
    rows: input.rows,
  }
  assertCadBindingTable(table, registry.registry)
  const text = serializeCadBindingTable(table, registry.registry)
  const meta = await putCadResource(caseDir, input.scope, 'cad_binding_table', text)
  const ref = normalizeImmutableCadRef({
    ref: meta.ref,
    sha256: meta.digest,
    mediaType: 'application/json',
  }, 'cad_binding_table', TOOL)
  return { table, ref, registry }
}

/**
 * 发布当前映射指针；发布前重读并核对目标映射版本。
 * @param caseDir - 案卷根目录。
 * @param scope - 完整作用域。
 * @param bindingRef - 要设为当前的不可变映射引用。
 * @param expectedBaseRef - 旧当前映射引用；缺省按调用开始时实际当前值。
 * @returns 新当前指针。
 */
export async function publishCadBindingCurrent(
  caseDir: string,
  scope: CadSourceScope,
  bindingRef: SourceContentRef,
  expectedBaseRef?: string,
): Promise<CadResourcePointer> {
  const loaded = await loadCadBindingTable(caseDir, scope, bindingRef)
  const path = cadPointerPath(caseDir, scope, 'cad_binding_table')
  const pointer: CadResourcePointer = {
    version: 1,
    resource: 'cad_binding_table',
    scope,
    ref: loaded.ref.ref,
    sha256: loaded.ref.sha256,
    updatedAt: new Date().toISOString(),
  }
  await publishCadResourcePointer(path, pointer, expectedBaseRef)
  return pointer
}

/**
 * 读取当前映射指针并重读目标版本；损坏或摘要不符时失败。
 * @param caseDir - 案卷根目录。
 * @param scope - 完整作用域。
 * @returns 当前映射；尚未发布时为 undefined。
 */
export async function readCurrentCadBindingTable(
  caseDir: string,
  scope: CadSourceScope,
): Promise<(LoadedCadBindingTable & { readonly pointer: CadResourcePointer }) | undefined> {
  const path = cadPointerPath(caseDir, scope, 'cad_binding_table')
  const pointer = await readCadResourcePointer(path, 'cad_binding_table', scope)
  if (pointer === undefined) return undefined
  const loaded = await loadCadBindingTable(caseDir, scope, {
    ref: pointer.ref,
    sha256: pointer.sha256,
    mediaType: 'application/json',
  })
  return { ...loaded, pointer }
}

/**
 * 只允许登记中的稳定身份写入映射；该检查供工具在构造行前复用。
 * @param registry - 当前指定版本登记。
 * @param componentIds - 映射行里的身份集合。
 * @throws PatentToolError 任一身分未登记时。
 */
export function assertRegisteredBindingComponents(
  registry: CadComponentRegistry,
  componentIds: readonly string[],
): void {
  const known = new Set(registry.components.map(component => component.componentId))
  for (const componentId of componentIds) {
    if (!known.has(componentId)) throw inputError(`映射引用了登记版本中不存在的部件：${componentId}`)
  }
}
