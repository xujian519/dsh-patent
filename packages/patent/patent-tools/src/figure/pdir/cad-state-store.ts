/**
 * CAD 派生状态的不可变落盘、离线重读与 PDIR 绑定。
 *
 * 状态清单写入独立 CAD 资源目录，派生模型字节写入 `CadByteStore`。重读时父来源、
 * 清单正文与派生模型原始字节都要重新核对摘要；任何一个不符都拒绝使用。
 * @module @deepseek-ai/dsh-patent-tools/figure/pdir/cad-state-store
 */

import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { canonicalJson, sha256Hex } from '@deepseek-ai/dsh-patent-core'
import type {
  CadSourceScope,
  CadStateManifest,
  CadStateType,
  FigureId,
  PdirSemantic,
  SourceContentRef,
} from '@deepseek-ai/dsh-patent-core'
import {
  parseCadStateManifestJson,
  serializeCadStateManifest,
} from '@deepseek-ai/dsh-patent-core'
import { putCadResource, readCadResource } from '@deepseek-ai/dsh-patent-workflow/artifacts'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { PatentToolError } from '../../error.ts'
import { createLegacyCadByteStore, type CadBinaryDescriptor, type CadByteStore } from './cad-binary-cas.ts'
import { createLegacyCadSourceCasReader, loadVerifiedCadSource } from './cad-source-store.ts'
import type { CadJsonSourceRef, VerifiedCadSource } from './cad-source-store.ts'
import { mergeCadSourceIntoPdir } from './cad-source-merge.ts'
import type { ProjectionModelSources } from './projection-sources.ts'

const TOOL = 'cad_state_store'
const LEGACY_DERIVED = /^figure-sources\/[0-9a-f]{64}\.(step|iges|brep)$/u

/** 已由宿主重读并核对摘要的派生状态。 */
export type VerifiedCadState = {
  readonly manifest: CadStateManifest
  readonly ref: CadJsonSourceRef
  readonly derivedExport: SourceContentRef
  /** legacy 案卷内已物化的受限路径；受管对象没有本地路径。 */
  readonly localPath?: string
}

/** 写入一份派生状态所需的宿主输入。 */
export type PersistCadStateInput = {
  readonly caseDir: string
  readonly scope: CadSourceScope
  readonly manifest: CadStateManifest
  readonly derivedBytes: Uint8Array
  /** 缺省写 legacy 案卷 CAS；受管调用方传入对应作用域内的 CadByteStore。 */
  readonly byteStore?: CadByteStore
}

/** 持久化成功后返回的不可变引用。 */
export type PersistedCadState = {
  readonly ref: CadJsonSourceRef
  readonly derivedExport: SourceContentRef
  readonly manifest: CadStateManifest
}

function fail(code: 'invalid_tool_input' | 'file_conflict' | 'file_not_found' | 'tool_execution_failed', message: string): never {
  throw new PatentToolError(code, message, { tool: TOOL })
}

function descriptorFor(mediaType: SourceContentRef['mediaType']): CadBinaryDescriptor {
  if (mediaType === 'model/step') return { format: 'STEP', mediaType }
  if (mediaType === 'model/iges') return { format: 'IGES', mediaType }
  if (mediaType === 'application/octet-stream') return { format: 'BREP', mediaType }
  fail('invalid_tool_input', `派生状态导出模型媒体类型不受支持：${mediaType}`)
}

function sha256Bytes(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

/**
 * 写入状态清单与派生模型字节，并核对父 bundle、清单和模型摘要。
 * @param input - 案卷、作用域、已构造的状态清单与派生模型字节。
 * @returns 状态清单与派生模型的不可变引用。
 * @throws PatentToolError 清单非法、作用域不符、父来源或字节摘要不一致时。
 */
export async function persistCadState(input: PersistCadStateInput): Promise<PersistedCadState> {
  const { manifest, scope, caseDir } = input
  let manifestText: string
  try {
    manifestText = serializeCadStateManifest(manifest)
  } catch (error) {
    fail('invalid_tool_input', error instanceof Error ? error.message : String(error))
  }
  if (canonicalJson(manifest.scope) !== canonicalJson(scope)) {
    fail('invalid_tool_input', '派生状态清单作用域与当前写入作用域不符')
  }
  const derivedSha256 = sha256Bytes(input.derivedBytes)
  if (derivedSha256 !== manifest.derivedExport.sha256) {
    fail('file_conflict', `派生模型实际摘要 ${derivedSha256} 与状态清单声明 ${manifest.derivedExport.sha256} 不符`)
  }
  try {
    const reader = createLegacyCadSourceCasReader(caseDir, scope)
    await loadVerifiedCadSource(reader, manifest.parentBundle.ref, manifest.parentBundle.sha256)
  } catch (error) {
    if (error instanceof PatentToolError) throw error
    fail('file_conflict', `父来源无法通过离线核验：${error instanceof Error ? error.message : String(error)}`)
  }
  const byteStore = input.byteStore ?? createLegacyCadByteStore(caseDir)
  let stored: { readonly ref: string; readonly sha256: string }
  try {
    stored = await byteStore.put(input.derivedBytes, descriptorFor(manifest.derivedExport.mediaType))
  } catch (error) {
    if (error instanceof PatentToolError) throw error
    fail('tool_execution_failed', `派生模型写入 CAS 失败：${error instanceof Error ? error.message : String(error)}`)
  }
  if (stored.sha256 !== manifest.derivedExport.sha256 || stored.ref !== manifest.derivedExport.ref) {
    fail('file_conflict', `派生模型 CAS 引用 ${stored.ref} 与状态清单声明 ${manifest.derivedExport.ref} 不符`)
  }
  const manifestSha256 = sha256Hex(manifestText)
  let storedManifest: Awaited<ReturnType<typeof putCadResource>>
  try {
    storedManifest = await putCadResource(caseDir, scope, 'cad_state_manifest', manifestText)
  } catch (error) {
    fail('tool_execution_failed', `派生状态清单写入失败：${error instanceof Error ? error.message : String(error)}`)
  }
  if (storedManifest.digest !== manifestSha256 || storedManifest.ref !== `cad_state_manifest@${manifestSha256}`) {
    fail('file_conflict', '派生状态清单写入回执与 canonical 正文摘要不符')
  }
  return {
    ref: { ref: storedManifest.ref, sha256: manifestSha256, mediaType: 'application/json' },
    derivedExport: manifest.derivedExport,
    manifest,
  }
}

/**
 * 重读并核验状态清单、父来源与派生模型原始字节。
 * @param input - 案卷、作用域、已规范化的状态引用与可选 CAS。
 * @returns 可交给 PDIR 绑定的已核验状态。
 * @throws PatentToolError 资源缺失、作用域不符或任一摘要不一致时。
 */
export async function loadVerifiedCadState(input: {
  readonly caseDir: string
  readonly scope: CadSourceScope
  readonly ref: CadJsonSourceRef
  readonly byteStore?: Pick<CadByteStore, 'read'>
}): Promise<VerifiedCadState> {
  let loaded: Awaited<ReturnType<typeof readCadResource>>
  try {
    loaded = await readCadResource(input.caseDir, input.scope, input.ref.ref)
  } catch (error) {
    throw new PatentToolError(
      'file_not_found',
      `无法读取 CAD 派生状态 ${input.ref.ref}：${error instanceof Error ? error.message : String(error)}`,
      { tool: TOOL },
    )
  }
  if (sha256Hex(loaded.text) !== input.ref.sha256) {
    fail('file_conflict', `CAD 派生状态 ${input.ref.ref} 的正文摘要与引用不符`)
  }
  let manifest: CadStateManifest
  try {
    manifest = parseCadStateManifestJson(loaded.text)
  } catch (error) {
    fail('invalid_tool_input', error instanceof Error ? error.message : String(error))
  }
  if (canonicalJson(manifest.scope) !== canonicalJson(input.scope)) {
    fail('invalid_tool_input', 'CAD 派生状态清单的作用域与当前请求不符')
  }
  try {
    const reader = createLegacyCadSourceCasReader(input.caseDir, input.scope)
    const parent = await loadVerifiedCadSource(reader, manifest.parentBundle.ref, manifest.parentBundle.sha256)
    if (parent.bundleRef.ref !== manifest.parentBundle.ref) fail('file_conflict', '派生状态的父来源引用不一致')
  } catch (error) {
    if (error instanceof PatentToolError) throw error
    fail('file_conflict', `派生状态的父来源无法核验：${error instanceof Error ? error.message : String(error)}`)
  }
  const byteStore = input.byteStore ?? createLegacyCadByteStore(input.caseDir)
  let bytes: Uint8Array
  try {
    bytes = await byteStore.read(manifest.derivedExport.ref)
  } catch (error) {
    if (error instanceof PatentToolError) throw error
    fail('file_not_found', `无法读取派生模型 ${manifest.derivedExport.ref}`)
  }
  if (sha256Bytes(bytes) !== manifest.derivedExport.sha256) {
    fail('file_conflict', `派生模型 ${manifest.derivedExport.ref} 的原始字节摘要不符`)
  }
  return {
    manifest,
    ref: input.ref,
    derivedExport: manifest.derivedExport,
    ...(LEGACY_DERIVED.test(manifest.derivedExport.ref)
      ? { localPath: join(input.caseDir, manifest.derivedExport.ref) }
      : {}),
  }
}

/**
 * 把图输入里的模型位置替换为状态派生模型引用。
 *
 * 首版一张图只接受一个状态，所有普通投影视图共用这份派生模型。调用方若显式给出
 * `view_states` 或 `view_state_refs`，直接报告不支持，避免静默让所有视图使用同一模型。
 * @param figureInput - 规范化图输入。
 * @param state - 已核验派生状态。
 * @returns 模型路径已固定到派生模型引用的新图输入。
 * @throws PatentToolError 输入未给单一模型，或试图同图声明多个状态时。
 */
export function bindCadStateFigureInput(
  figureInput: Readonly<Record<string, JsonValue>>,
  state: VerifiedCadState,
): Record<string, JsonValue> {
  if (Object.hasOwn(figureInput, 'view_states') || Object.hasOwn(figureInput, 'view_state_refs')) {
    fail('invalid_tool_input', '首版同图多视图共用同一派生状态，不支持逐视图不同状态；请拆图或先合版为单一模型')
  }
  const single = figureInput['model_path']
  const many = figureInput['model_paths']
  if (single !== undefined && many !== undefined) {
    fail('invalid_tool_input', '派生状态投影的 model_path 与 model_paths 只能给一个')
  }
  if (many !== undefined && (!Array.isArray(many) || many.length === 0)) {
    fail('invalid_tool_input', '派生状态投影的 model_paths 必须是非空数组')
  }
  if (single === undefined && many === undefined) {
    fail('invalid_tool_input', '派生状态投影需要 model_path 或仅含一项的 model_paths')
  }
  const { model_paths: _modelPaths, ...rest } = figureInput
  return { ...rest, model_path: state.manifest.derivedExport.ref }
}

/**
 * 解析状态派生模型的受限投影路径。
 * @param state - 已核验派生状态。
 * @param figureInput - 已由 {@link bindCadStateFigureInput} 固定的图输入。
 * @param tool - 发起调用的工具名。
 * @param explicitPaths - 调用方已解析的路径，给定时必须与 CAS 路径相同。
 * @returns 单模型投影路径与来源。
 * @throws PatentToolError 输入不唯一、模型未物化或显式路径不符时。
 */
export function resolveCadStateProjection(
  state: VerifiedCadState,
  figureInput: Readonly<Record<string, JsonValue>>,
  tool: string,
  explicitPaths?: readonly string[],
): ProjectionModelSources {
  if (figureInput['model_path'] !== state.manifest.derivedExport.ref || figureInput['model_paths'] !== undefined) {
    throw new PatentToolError('invalid_tool_input', '状态投影必须固定为唯一派生模型引用', { tool })
  }
  if (state.localPath === undefined) {
    throw new PatentToolError('setup_required', '派生状态模型尚未物化为当前案卷的受限路径', { tool })
  }
  if (explicitPaths !== undefined && (explicitPaths.length !== 1 || explicitPaths[0] !== state.localPath)) {
    throw new PatentToolError('invalid_tool_input', '显式投影路径与派生状态模型 CAS 路径不一致', { tool })
  }
  return { resolvedPaths: [state.localPath], sources: [state.manifest.derivedExport] }
}

/**
 * 把父来源链、状态清单与派生模型绑定进 PDIR-S，并让所有普通视图指向同一派生模型。
 * @param pdir - 已编译 PDIR-S。
 * @param figureId - 目标图 id。
 * @param source - 已核验父 CAD 来源。
 * @param state - 已核验派生状态。
 * @param additionalSources - 登记、映射与解析快照等中间引用。
 * @returns 带来源、状态与派生模型绑定的新 PDIR-S。
 */
export function mergeCadStateIntoPdir(
  pdir: PdirSemantic,
  figureId: FigureId,
  source: VerifiedCadSource,
  state: VerifiedCadState,
  additionalSources: readonly SourceContentRef[] = [],
): PdirSemantic {
  const merged = mergeCadSourceIntoPdir(pdir, figureId, source, [
    ...additionalSources,
    state.ref,
    state.manifest.derivedExport,
  ])
  return {
    ...merged,
    figures: merged.figures.map(figure => figure.id === figureId
      ? {
        ...figure,
        views: figure.views.map(view => ({ ...view, sourceContent: state.manifest.derivedExport })),
      }
      : figure),
  }
}

/** 状态类别在来源报告中的稳定标签。 */
export type CadStateBinding = {
  readonly stateType: CadStateType
  readonly ref: CadJsonSourceRef
  readonly derivedExport: SourceContentRef
}
