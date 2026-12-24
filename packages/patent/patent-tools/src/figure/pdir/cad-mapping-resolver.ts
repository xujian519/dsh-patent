/**
 * CAD 映射的独立解析与不可变快照。
 *
 * 只有本模块的公开解析入口会调用 `patentCadSources` 提供方。解析结果先写入
 * `cad_mapping_resolution`，后续 prepare/build 只重读快照，不调用提供方或重算坐标。
 * @module @deepseek-ai/dsh-patent-tools/figure/pdir/cad-mapping-resolver
 */

import { canonicalJson, sha256Hex } from '@deepseek-ai/dsh-patent-core'
import type {
  CadComponentRegistry,
  CadSourceScope,
  SourceContentRef,
} from '@deepseek-ai/dsh-patent-core'
import { putCadResource, readCadResource } from '@deepseek-ai/dsh-patent-workflow/artifacts'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { PatentToolError } from '../../error.ts'
import type { StructureAnchorCandidate } from '../freecad-structure-script.ts'
import type { PatentCadSources } from '../cad-source-service.ts'
import { normalizeImmutableCadRef } from './cad-source-binding.ts'
import { loadLegacyVerifiedCadSource } from './cad-source-binding.ts'
import type { CadJsonSourceRef } from './cad-source-store.ts'
import { loadCadComponentRegistry } from './cad-component-registry-store.ts'
import { loadCadBindingTable } from './cad-binding-store.ts'

const TOOL = 'resolve_cad_mapping'
const STATUSES = ['resolved', 'ambiguous', 'missing', 'not_assessed'] as const
const SHA256 = /^[0-9a-f]{64}$/u
const CONTROL = /[\u0000-\u001f\u007f]/u

type CadMappingStatus = (typeof STATUSES)[number]

/** 一个候选锚点；模型下标指向来源清单的导出文件顺序。 */
export type CadMappingAnchorCandidate = {
  readonly ruleId: string
  readonly point3d: readonly [number, number, number]
  readonly model: number
}

/** 一个部件在一次独立解析中的确定性结果。 */
export type CadMappingResolutionRow = {
  readonly componentId: string
  readonly providerId: string
  readonly cadObject: string
  readonly status: CadMappingStatus
  readonly anchors: readonly CadMappingAnchorCandidate[]
  readonly selected?: CadMappingAnchorCandidate
}

/** 不可变映射解析快照正文。 */
export type CadMappingResolution = {
  readonly schemaVersion: 1
  readonly checkVersion: 1
  readonly scope: CadSourceScope
  readonly bundle: SourceContentRef
  readonly componentRegistry: SourceContentRef
  readonly bindingTable: SourceContentRef
  readonly providerId: string
  readonly adapterVersion: string
  readonly numerals: readonly { readonly componentId: string; readonly numeral: string }[]
  readonly rows: readonly CadMappingResolutionRow[]
}

/** 解析请求的宿主输入。 */
export type ResolveCadMappingInput = {
  readonly caseDir: string
  readonly scope: CadSourceScope
  readonly bundle: SourceContentRef
  readonly componentRegistry: SourceContentRef
  readonly bindingTable: SourceContentRef
  readonly providerId: string
  readonly numerals: readonly { readonly componentId: string; readonly numeral: string }[]
  readonly facade: PatentCadSources
}

/** 已解析并写入 CAS 的快照。 */
export type LoadedCadMappingResolution = {
  readonly resolution: CadMappingResolution
  readonly ref: CadJsonSourceRef
}

/** 快照整形后的图输入与按 callout 对齐的锚点候选。 */
export type AppliedCadMapping = {
  readonly figureInput: Readonly<Record<string, JsonValue>>
  readonly anchorCandidatesByCallout: readonly (readonly StructureAnchorCandidate[])[]
}

function fail(code: 'invalid_tool_input' | 'tool_execution_failed', message: string): never {
  throw new PatentToolError(code, message, { tool: TOOL })
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function requireKeys(value: Record<string, unknown>, path: string, required: readonly string[], optional: readonly string[] = []): void {
  for (const key of required) if (!Object.hasOwn(value, key)) fail('invalid_tool_input', `${path}.${key} 缺失`)
  const allowed = new Set([...required, ...optional])
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) fail('invalid_tool_input', `${path}.${key} 不是已支持字段`)
  }
}

function assertPoint3d(value: unknown, path: string): asserts value is readonly [number, number, number] {
  if (!Array.isArray(value) || value.length !== 3 || value.some(entry => typeof entry !== 'number' || !Number.isFinite(entry))) {
    fail('invalid_tool_input', `${path} 必须是三个有限数`)
  }
}

function assertRef(value: unknown, prefix: 'cad_source_bundle' | 'cad_component_registry' | 'cad_binding_table', path: string): asserts value is SourceContentRef {
  if (!isRecord(value)) fail('invalid_tool_input', `${path} 必须是不可变引用`)
  requireKeys(value, path, ['ref', 'sha256', 'mediaType'])
  const sha256 = value['sha256']
  if (
    typeof sha256 !== 'string'
    || !SHA256.test(sha256)
    || value['ref'] !== `${prefix}@${sha256}`
    || value['mediaType'] !== 'application/json'
  ) fail('invalid_tool_input', `${path} 必须是 ${prefix}@<64 位摘要> 与 application/json`)
}

function assertScope(value: unknown, path: string): asserts value is CadSourceScope {
  if (!isRecord(value)) fail('invalid_tool_input', `${path} 必须是对象`)
  if (value['scopeType'] === 'case') {
    if (Object.keys(value).length !== 2 || typeof value['caseId'] !== 'string' || value['caseId'].trim() === '' || CONTROL.test(value['caseId'])) {
      fail('invalid_tool_input', `${path} 的 case 作用域必须且只能含非空 caseId`)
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
      || CONTROL.test(value['matterId'])
      || CONTROL.test(value['projectId'])
    ) fail('invalid_tool_input', `${path} 的 project 作用域必须且只能含非空 matterId 与 projectId`)
    return
  }
  fail('invalid_tool_input', `${path}.scopeType 必须是 case 或 project`)
}

function assertAnchor(value: unknown, path: string): asserts value is CadMappingAnchorCandidate {
  if (!isRecord(value)) fail('invalid_tool_input', `${path} 必须是对象`)
  requireKeys(value, path, ['ruleId', 'point3d', 'model'])
  if (typeof value['ruleId'] !== 'string' || value['ruleId'].trim() === '' || CONTROL.test(value['ruleId'])) {
    fail('invalid_tool_input', `${path}.ruleId 必须是非空安全标识`)
  }
  assertPoint3d(value['point3d'], `${path}.point3d`)
  if (typeof value['model'] !== 'number' || !Number.isInteger(value['model']) || value['model'] < 0) {
    fail('invalid_tool_input', `${path}.model 必须是非负整数`)
  }
}

/**
 * 校验映射解析快照字段与内部一致性。
 * @param text - JSON 文本。
 * @returns 校验后的快照。
 */
export function parseCadMappingResolutionJson(text: string): CadMappingResolution {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    fail('invalid_tool_input', 'CAD 映射解析快照不是合法 JSON')
  }
  if (!isRecord(parsed)) fail('invalid_tool_input', 'CAD 映射解析快照必须是对象')
  requireKeys(parsed, 'resolution', [
    'schemaVersion', 'checkVersion', 'scope', 'bundle', 'componentRegistry', 'bindingTable',
    'providerId', 'adapterVersion', 'numerals', 'rows',
  ])
  if (parsed['schemaVersion'] !== 1 || parsed['checkVersion'] !== 1) {
    fail('invalid_tool_input', 'CAD 映射解析快照版本不受支持')
  }
  assertScope(parsed['scope'], 'resolution.scope')
  assertRef(parsed['bundle'], 'cad_source_bundle', 'resolution.bundle')
  assertRef(parsed['componentRegistry'], 'cad_component_registry', 'resolution.componentRegistry')
  assertRef(parsed['bindingTable'], 'cad_binding_table', 'resolution.bindingTable')
  if (typeof parsed['providerId'] !== 'string' || parsed['providerId'].trim() === '' || CONTROL.test(parsed['providerId'])) {
    fail('invalid_tool_input', 'resolution.providerId 非法')
  }
  if (typeof parsed['adapterVersion'] !== 'string' || parsed['adapterVersion'].trim() === '' || CONTROL.test(parsed['adapterVersion'])) {
    fail('invalid_tool_input', 'resolution.adapterVersion 非法')
  }
  if (!Array.isArray(parsed['numerals'])) fail('invalid_tool_input', 'resolution.numerals 必须是数组')
  const numeralByComponent = new Map<string, string>()
  const componentByNumeral = new Map<string, string>()
  for (const [index, item] of parsed['numerals'].entries()) {
    const path = `resolution.numerals[${String(index)}]`
    if (!isRecord(item)) fail('invalid_tool_input', `${path} 必须是对象`)
    requireKeys(item, path, ['componentId', 'numeral'])
    if (typeof item['componentId'] !== 'string' || typeof item['numeral'] !== 'string'
      || item['componentId'].trim() === '' || item['numeral'].trim() === '') {
      fail('invalid_tool_input', `${path} 的 componentId/numeral 不能为空`)
    }
    if (numeralByComponent.has(item['componentId']) || componentByNumeral.has(item['numeral'])) {
      fail('invalid_tool_input', `${path} 重复分配 componentId 或 numeral`)
    }
    numeralByComponent.set(item['componentId'], item['numeral'])
    componentByNumeral.set(item['numeral'], item['componentId'])
  }
  if (!Array.isArray(parsed['rows'])) fail('invalid_tool_input', 'resolution.rows 必须是数组')
  const seen = new Set<string>()
  for (const [index, raw] of parsed['rows'].entries()) {
    const path = `resolution.rows[${String(index)}]`
    if (!isRecord(raw)) fail('invalid_tool_input', `${path} 必须是对象`)
    requireKeys(raw, path, ['componentId', 'providerId', 'cadObject', 'status', 'anchors'], ['selected'])
    if (typeof raw['componentId'] !== 'string' || !numeralByComponent.has(raw['componentId'])) {
      fail('invalid_tool_input', `${path}.componentId 缺少独立标号分配`)
    }
    if (seen.has(raw['componentId'])) fail('invalid_tool_input', `${path}.componentId 重复`)
    seen.add(raw['componentId'])
    if (typeof raw['providerId'] !== 'string' || raw['providerId'].trim() === '') fail('invalid_tool_input', `${path}.providerId 非法`)
    if (typeof raw['cadObject'] !== 'string' || raw['cadObject'].trim() === '' || CONTROL.test(raw['cadObject'])) {
      fail('invalid_tool_input', `${path}.cadObject 非法`)
    }
    if (typeof raw['status'] !== 'string' || !(STATUSES as readonly string[]).includes(raw['status'])) {
      fail('invalid_tool_input', `${path}.status 非法`)
    }
    if (!Array.isArray(raw['anchors'])) fail('invalid_tool_input', `${path}.anchors 必须是数组`)
    for (const [anchorIndex, anchor] of raw['anchors'].entries()) {
      assertAnchor(anchor, `${path}.anchors[${String(anchorIndex)}]`)
    }
    if (raw['status'] === 'resolved') {
      if (raw['anchors'].length === 0) fail('invalid_tool_input', `${path} 状态 resolved 但没有候选锚点`)
      assertAnchor(raw['selected'], `${path}.selected`)
      if (canonicalJson(raw['selected']) !== canonicalJson(raw['anchors'][0])) {
        fail('invalid_tool_input', `${path}.selected 必须是固定规则优先级后的首个候选`)
      }
    } else if (raw['selected'] !== undefined) {
      fail('invalid_tool_input', `${path} 非 resolved 状态不能有 selected`)
    }
  }
  if (seen.size !== numeralByComponent.size) {
    fail('invalid_tool_input', 'resolution.numerals 必须与 rows 的 componentId 一一对应')
  }
  return parsed as CadMappingResolution
}

function normalizeNumerals(
  numerals: readonly { readonly componentId: string; readonly numeral: string }[],
): readonly { readonly componentId: string; readonly numeral: string }[] {
  const byComponent = new Map<string, string>()
  const byNumeral = new Map<string, string>()
  for (const item of numerals) {
    if (item.componentId.trim() === '' || item.numeral.trim() === '') fail('invalid_tool_input', 'numerals 的 componentId/numeral 不能为空')
    if (byComponent.has(item.componentId) || byNumeral.has(item.numeral)) fail('invalid_tool_input', 'numerals 中 componentId 或 numeral 重复')
    byComponent.set(item.componentId, item.numeral)
    byNumeral.set(item.numeral, item.componentId)
  }
  return [...byComponent.entries()]
    .map(([componentId, numeral]) => ({ componentId, numeral }))
    .sort((left, right) => left.componentId.localeCompare(right.componentId, 'en'))
}

/**
 * 调用提供方解析映射候选并保存不可变快照。
 * @param input - 不可变来源、登记、映射、提供方与独立标号分配。
 * @returns 已保存快照与内容寻址引用。
 */
export async function resolveCadMappingSnapshot(input: ResolveCadMappingInput): Promise<LoadedCadMappingResolution> {
  const bundleRef = normalizeImmutableCadRef(input.bundle, 'cad_source_bundle', TOOL)
  const registryRef = normalizeImmutableCadRef(input.componentRegistry, 'cad_component_registry', TOOL)
  const bindingRef = normalizeImmutableCadRef(input.bindingTable, 'cad_binding_table', TOOL)
  const verified = await loadLegacyVerifiedCadSource(input.caseDir, input.scope, bundleRef, TOOL)
  const registry = await loadCadComponentRegistry(input.caseDir, input.scope, registryRef)
  const binding = await loadCadBindingTable(input.caseDir, input.scope, bindingRef)
  if (binding.registry.ref.ref !== registryRef.ref || binding.table.componentRegistry.ref !== registryRef.ref) {
    fail('invalid_tool_input', '映射表、登记与解析请求引用的登记版本不一致')
  }
  const providerInfo = input.facade.listProviders().find(provider => provider.providerId === input.providerId)
  if (providerInfo === undefined) fail('invalid_tool_input', `CAD 来源提供方未注册：${input.providerId}`)
  const numerals = normalizeNumerals(input.numerals)
  const rows: CadMappingResolutionRow[] = []
  for (const bindingRow of binding.table.rows) {
    if (bindingRow.providerId !== input.providerId) {
      fail('invalid_tool_input', `映射行 ${bindingRow.componentId} 的提供方 ${bindingRow.providerId} 与解析请求 ${input.providerId} 不一致`)
    }
    if (!numerals.some(item => item.componentId === bindingRow.componentId)) {
      fail('invalid_tool_input', `映射行 ${bindingRow.componentId} 缺少独立标号分配`)
    }
    const response: unknown = await input.facade.resolveObjects(input.providerId, {
      bundle: verified.bundleRef,
      cadObject: bindingRow.cadObject,
      rules: bindingRow.anchorRules,
    })
    if (!isRecord(response)) fail('tool_execution_failed', `提供方 ${input.providerId} 返回的解析结果不是对象`)
    if (typeof response['status'] !== 'string' || !(STATUSES as readonly string[]).includes(response['status'])) {
      fail('tool_execution_failed', `提供方 ${input.providerId} 返回了未知解析状态`)
    }
    if (!Array.isArray(response['anchors'])) fail('tool_execution_failed', `提供方 ${input.providerId} 的 anchors 必须是数组`)
    const ruleOrder = new Map(bindingRow.anchorRules.map((rule, index) => [rule.ruleId, index]))
    const candidates: CadMappingAnchorCandidate[] = []
    for (const [index, anchor] of response['anchors'].entries()) {
      if (!isRecord(anchor)) fail('tool_execution_failed', `提供方锚点 ${String(index)} 不是对象`)
      const ruleId = anchor['ruleId']
      if (typeof ruleId !== 'string' || !ruleOrder.has(ruleId)) {
        fail('tool_execution_failed', `提供方返回了未登记规则：${JSON.stringify(ruleId)}`)
      }
      assertPoint3d(anchor['point3d'], `提供方锚点 ${String(index)}.point3d`)
      const model = anchor['model']
      if (typeof model !== 'number' || !Number.isInteger(model) || model < 0 || model >= verified.exportFiles.length) {
        fail('tool_execution_failed', `提供方锚点 ${String(index)} 的 model 下标越界：${JSON.stringify(model)}`)
      }
      candidates.push({
        ruleId,
        point3d: [anchor['point3d'][0], anchor['point3d'][1], anchor['point3d'][2]],
        model,
      })
    }
    candidates.sort((left, right) => (ruleOrder.get(left.ruleId) as number) - (ruleOrder.get(right.ruleId) as number))
    const status = response['status'] as CadMappingStatus
    if (status === 'resolved' && candidates.length === 0) {
      fail('tool_execution_failed', `提供方对 ${bindingRow.componentId} 报告 resolved 但没有候选锚点`)
    }
    rows.push({
      componentId: bindingRow.componentId,
      providerId: bindingRow.providerId,
      cadObject: bindingRow.cadObject,
      status,
      anchors: candidates,
      ...(status === 'resolved' ? { selected: candidates[0] as CadMappingAnchorCandidate } : {}),
    })
  }
  const resolution: CadMappingResolution = {
    schemaVersion: 1,
    checkVersion: 1,
    scope: input.scope,
    bundle: verified.bundleRef,
    componentRegistry: registry.ref,
    bindingTable: binding.ref,
    providerId: input.providerId,
    adapterVersion: providerInfo.adapterVersion,
    numerals,
    rows,
  }
  const text = canonicalJson(resolution)
  parseCadMappingResolutionJson(text)
  const meta = await putCadResource(input.caseDir, input.scope, 'cad_mapping_resolution', text)
  const ref = normalizeImmutableCadRef({
    ref: meta.ref,
    sha256: meta.digest,
    mediaType: 'application/json',
  }, 'cad_mapping_resolution', TOOL)
  return { resolution, ref }
}

/**
 * 重读并校验不可变映射解析快照。
 * @param caseDir - 案卷根目录。
 * @param scope - 当前请求作用域。
 * @param ref - `cad_mapping_resolution@<sha256>`。
 * @returns 快照与规范引用。
 */
export async function loadCadMappingResolution(
  caseDir: string,
  scope: CadSourceScope,
  ref: SourceContentRef,
): Promise<LoadedCadMappingResolution> {
  const normalized = normalizeImmutableCadRef(ref, 'cad_mapping_resolution', TOOL)
  let text: string
  try {
    text = (await readCadResource(caseDir, scope, normalized.ref)).text
  } catch (error) {
    throw new PatentToolError(
      'tool_execution_failed',
      `CAD 映射解析快照重读失败：${error instanceof Error ? error.message : String(error)}`,
      { tool: TOOL },
    )
  }
  if (sha256Hex(text) !== normalized.sha256) {
    throw new PatentToolError('tool_execution_failed', `${normalized.ref} 的正文摘要不符`, { tool: TOOL })
  }
  const resolution = parseCadMappingResolutionJson(text)
  if (canonicalJson(resolution.scope) !== canonicalJson(scope)) {
    throw new PatentToolError('path_not_allowed', 'CAD 映射解析快照作用域与当前请求不一致', { tool: TOOL })
  }
  return { resolution, ref: normalized }
}

/**
 * 用不可变解析快照整形既有 `figure_input.callouts`；不调用提供方或重新计算几何。
 * @param figureInput - 原规范化图型输入。
 * @param resolution - 已重读核验的解析快照。
 * @param registry - 快照绑定登记版本。
 * @returns 写入确定性 point3d/model 的新输入对象。
 */
export function applyCadMappingResolution(
  figureInput: Readonly<Record<string, JsonValue>>,
  resolution: CadMappingResolution,
  registry: CadComponentRegistry,
): AppliedCadMapping {
  const rawCallouts = figureInput['callouts']
  if (!Array.isArray(rawCallouts)) fail('invalid_tool_input', '来源绑定映射路径要求 figure_input.callouts 为数组')
  const componentByNumeral = new Map(resolution.numerals.map(item => [item.numeral, item.componentId]))
  const rowByComponent = new Map(resolution.rows.map(row => [row.componentId, row]))
  const registryById = new Map(registry.components.map(component => [component.componentId, component]))
  const anchorCandidatesByCallout: (readonly StructureAnchorCandidate[])[] = []
  const callouts = rawCallouts.map((raw, index) => {
    if (!isRecord(raw) || typeof raw['numeral'] !== 'string' || raw['numeral'].trim() === '') {
      fail('invalid_tool_input', `figure_input.callouts[${String(index)}].numeral 必须是非空字符串`)
    }
    const componentId = componentByNumeral.get(raw['numeral'])
    if (componentId === undefined) {
      fail('invalid_tool_input', `figure_input 的件号 ${raw['numeral']} 没有对应的稳定部件与解析快照`)
    }
    const row = rowByComponent.get(componentId)
    if (row === undefined || row.status !== 'resolved' || row.selected === undefined) {
      const status = row === undefined ? 'missing' : row.status
      fail('invalid_tool_input', `CAD 映射解析未完成：部件 ${componentId} 状态为 ${status}`)
    }
    const component = registryById.get(componentId)
    if (component === undefined) fail('invalid_tool_input', `解析快照引用了登记中不存在的部件：${componentId}`)
    anchorCandidatesByCallout.push(row.anchors.map((anchor, priority) => ({
      ruleId: anchor.ruleId,
      priority,
      point3d: [anchor.point3d[0], anchor.point3d[1], anchor.point3d[2]],
    })))
    return {
      ...raw,
      numeral: raw['numeral'],
      label: component.name,
      point3d: [...row.selected.point3d],
      model: row.selected.model,
    } satisfies Record<string, JsonValue>
  })
  return {
    figureInput: { ...figureInput, callouts },
    anchorCandidatesByCallout,
  }
}
