/**
 * CAD 来源 provider 门面与宿主导入编排。
 *
 * 门面实例只保存显式注册的 provider，不写案件文件；导入编排只接收原始字节和
 * 存储端口。Cordis 生命周期和案件目录解析由插件接线层负责。
 * @module @deepseek-ai/dsh-patent-tools/figure/cad-source-service
 */

import { createHash } from 'node:crypto'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type {
  CadExportFile,
  CadGeometryIdentity,
  CadSourceBundle,
  CadSourceEvidenceLevel,
  CadSourceFile,
  CadSourceProvider,
  CadSourceScope,
  SourceContentRef,
} from '@deepseek-ai/dsh-patent-core'
import {
  assertCadSourceBundle,
  serializeCadSourceBundle,
} from '@deepseek-ai/dsh-patent-core'
import type { Digest } from '@deepseek-ai/dsh-patent-case'
import type { CaseToolScope } from '@deepseek-ai/dsh-patent-case-tools'
import { putCadResource } from '@deepseek-ai/dsh-patent-workflow/artifacts'
import { PatentToolError } from '../error.ts'
import { createLegacyCadByteStore, createManagedCadByteStore } from './pdir/cad-binary-cas.ts'

/** 门面支持的能力名称。 */
export type CadSourceProviderCapability = 'resolve-objects' | 'measure'

/** 提供方在自身命名空间中解析 CAD 对象的稳定规则。 */
export type CadObjectAnchorRule = {
  readonly ruleId: string
  readonly kind: string
  readonly params?: Readonly<Record<string, JsonValue>>
}

/** 解析活 CAD 对象的请求；输入引用必须已经不可变落盘。 */
export type CadObjectResolutionRequest = {
  readonly bundle: SourceContentRef
  readonly cadObject: string
  readonly rules: readonly CadObjectAnchorRule[]
}

/** 提供方对一个 CAD 对象返回的候选锚点。 */
export type CadObjectResolution = {
  readonly status: 'resolved' | 'ambiguous' | 'missing' | 'not_assessed'
  readonly anchors: readonly {
    readonly ruleId: string
    readonly point3d: readonly [number, number, number]
    readonly model: number
  }[]
}

/** 可选 CAD 提供方；实现放在对应插件的同域桥接模块中。 */
export type PatentCadSourceProvider = {
  readonly providerId: string
  readonly kind: 'cad-studio' | 'freecad-mcp' | 'other'
  readonly adapterVersion: string
  readonly capabilities: readonly CadSourceProviderCapability[]
  /** 解析提供方命名空间中的活对象；不支持该能力时省略。 */
  readonly resolveObjects?: (request: CadObjectResolutionRequest) => Promise<CadObjectResolution>
}

/** 可在同域消费方之间路由的 CAD 来源门面。 */
export type PatentCadSources = {
  registerProvider(provider: PatentCadSourceProvider): () => void
  listProviders(): readonly Pick<PatentCadSourceProvider, 'providerId' | 'kind' | 'adapterVersion' | 'capabilities'>[]
  resolveObjects(providerId: string, request: CadObjectResolutionRequest): Promise<CadObjectResolution>
}

function providerError(message: string): PatentToolError {
  return new PatentToolError('invalid_tool_input', message, { tool: 'patent_cad_sources' })
}

/**
 * 创建一个由 Cordis 插件实例拥有的 CAD 来源门面。
 * @returns 独立的 provider 注册表；不同插件实例之间不共享状态。
 */
export function createPatentCadSourceFacade(): PatentCadSources {
  const providers = new Map<string, PatentCadSourceProvider>()
  return {
    registerProvider(provider) {
      if (provider.providerId.trim() === '') throw providerError('CAD providerId 不能为空')
      if (providers.has(provider.providerId)) {
        throw providerError(`CAD provider 已注册：${provider.providerId}`)
      }
      providers.set(provider.providerId, provider)
      let active = true
      return () => {
        if (!active) return
        active = false
        if (providers.get(provider.providerId) === provider) providers.delete(provider.providerId)
      }
    },
    listProviders() {
      return [...providers.values()].map(provider => ({
        providerId: provider.providerId,
        kind: provider.kind,
        adapterVersion: provider.adapterVersion,
        capabilities: [...provider.capabilities],
      }))
    },
    async resolveObjects(providerId, request) {
      const provider = providers.get(providerId)
      if (provider === undefined) {
        throw new PatentToolError('setup_required', `CAD 来源提供方未安装或未注册：${providerId}`, {
          tool: 'patent_cad_sources',
          providerId,
        })
      }
      if (provider.resolveObjects === undefined || !provider.capabilities.includes('resolve-objects')) {
        throw new PatentToolError('setup_required', `CAD 来源提供方不支持对象解析：${providerId}`, {
          tool: 'patent_cad_sources',
          providerId,
        })
      }
      return provider.resolveObjects(request)
    },
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** 宿主同域发布的 CAD 来源门面；未启用时为 undefined。 */
    patentCadSources?: PatentCadSources
  }
}

/** 导入前已获准读取的建模源原始字节。 */
export type CadSourceImportInput = {
  readonly bytes: Uint8Array
  readonly role: CadSourceFile['role']
  readonly format: CadSourceFile['format']
  readonly encoding: CadSourceFile['encoding']
  readonly nameHint: string
}

/** 导入前已获准读取的导出模型原始字节。 */
export type CadExportImportInput = {
  readonly bytes: Uint8Array
  readonly format: CadExportFile['format']
  readonly options: Readonly<Record<string, JsonValue>>
}

/** 字节与来源清单的宿主存储端口。 */
export type CadSourceImportPort = {
  putBytes(bytes: Uint8Array, descriptor: {
    readonly format: CadSourceFile['format'] | CadExportFile['format']
    readonly mediaType: SourceContentRef['mediaType']
  }): Promise<{ readonly ref: string; readonly sha256: string }>
  putBundle(text: string): Promise<{ readonly ref: string; readonly sha256: string }>
}

/** 一次导入得到的不可变来源引用。 */
export type CadSourceImportResult = {
  readonly bundle: SourceContentRef
  readonly evidenceLevel: CadSourceBundle['evidenceLevel']
  readonly sourceFiles: readonly SourceContentRef[]
  readonly exportFiles: readonly SourceContentRef[]
}

/** 由宿主交给导入编排的来源与导出描述。 */
export type CadSourceImportRequest = {
  readonly scope: CadSourceScope
  readonly provider: CadSourceProvider
  readonly sourceFiles: readonly CadSourceImportInput[]
  readonly exportFiles: readonly CadExportImportInput[]
  readonly geometryIdentity?: CadGeometryIdentity
  readonly limitations?: readonly string[]
}

const SOURCE_MEDIA_TYPES: Readonly<Record<CadSourceFile['format'], SourceContentRef['mediaType']>> = {
  FCStd: 'application/octet-stream',
  JSON: 'application/json',
  Python: 'text/plain',
}

const EXPORT_MEDIA_TYPES: Readonly<Record<CadExportFile['format'], SourceContentRef['mediaType']>> = {
  STEP: 'model/step',
  IGES: 'model/iges',
  BREP: 'application/octet-stream',
}

/**
 * 把已获准读取的 CAD 原始字节写入存储并生成、落盘来源清单。
 * @param request - 来源提供方、作用域和原始字节。
 * @param port - 当前 legacy 或受管作用域的存储端口。
 * @returns 来源清单与各文件的内容引用。
 * @throws PatentToolError 无法形成可支持的证据水平时。
 */
export async function importCadSource(
  request: CadSourceImportRequest,
  port: CadSourceImportPort,
): Promise<CadSourceImportResult> {
  let evidenceLevel: CadSourceEvidenceLevel
  if (request.sourceFiles.length > 0) {
    evidenceLevel = 'authored'
  } else if (request.exportFiles.length > 0) {
    evidenceLevel = 'export-only'
  } else {
    evidenceLevel = 'reference-only'
  }
  if (evidenceLevel === 'reference-only' && (request.limitations?.length ?? 0) === 0) {
    throw new PatentToolError('invalid_tool_input', 'reference-only 导入必须声明来源限制', { tool: 'import_cad_source' })
  }
  const sourceFiles: CadSourceFile[] = []
  for (const input of request.sourceFiles) {
    const content = await port.putBytes(input.bytes, { format: input.format, mediaType: SOURCE_MEDIA_TYPES[input.format] })
    sourceFiles.push({
      role: input.role,
      format: input.format,
      encoding: input.encoding,
      nameHint: input.nameHint,
      content: { ...content, mediaType: SOURCE_MEDIA_TYPES[input.format] },
    })
  }
  const exportFiles: CadExportFile[] = []
  for (const input of request.exportFiles) {
    const content = await port.putBytes(input.bytes, { format: input.format, mediaType: EXPORT_MEDIA_TYPES[input.format] })
    exportFiles.push({
      format: input.format,
      unit: 'mm',
      options: input.options,
      content: { ...content, mediaType: EXPORT_MEDIA_TYPES[input.format] },
    })
  }
  const bundle: CadSourceBundle = {
    schemaVersion: 1,
    evidenceLevel,
    scope: request.scope,
    provider: request.provider,
    sourceFiles,
    exportFiles,
    ...(request.geometryIdentity === undefined ? {} : { geometryIdentity: request.geometryIdentity }),
    limitations: [...(request.limitations ?? [])],
  }
  assertCadSourceBundle(bundle)
  const text = serializeCadSourceBundle(bundle)
  const stored = await port.putBundle(text)
  return {
    bundle: { ...stored, mediaType: 'application/json' },
    evidenceLevel,
    sourceFiles: sourceFiles.map(file => file.content),
    exportFiles: exportFiles.map(file => file.content),
  }
}

/**
 * 创建写入 legacy 案卷 CAD 资源目录的导入端口。
 * @param caseDir - 已授权并限制的案卷根目录。
 * @param scope - 本次导入所属案件或项目作用域。
 * @returns 原始字节与来源清单共用同一作用域的导入端口。
 */
export function createLegacyCadSourceImportPort(caseDir: string, scope: CadSourceScope): CadSourceImportPort {
  const bytes = createLegacyCadByteStore(caseDir)
  return {
    putBytes: (input, descriptor) => bytes.put(input, descriptor),
    async putBundle(text) {
      const meta = await putCadResource(caseDir, scope, 'cad_source_bundle', text)
      return { ref: meta.ref, sha256: meta.digest }
    },
  }
}

/** 受管导入端口及其候选提交动作。 */
export type ManagedCadSourceImport = {
  readonly port: CadSourceImportPort
  /** 把本次写入的全部对象摘要纳入当前操作的候选提交。 */
  registerCandidate(): Promise<void>
}

/**
 * 创建只调用当前受管 scope 对象端口的导入适配器。
 * @param scope - 当前受管操作端口。
 * @returns 导入端口与显式候选提交动作。
 */
export function createManagedCadSourceImport(scope: Pick<CaseToolScope, 'putObject' | 'readObject' | 'registerCandidate'>): ManagedCadSourceImport {
  const bytes = createManagedCadByteStore(scope)
  const objectDigests: Digest[] = []
  return {
    port: {
      async putBytes(input, descriptor) {
        const written = await bytes.put(input, descriptor)
        objectDigests.push(written.ref as Digest)
        return written
      },
      async putBundle(text) {
        const bytesInput = new TextEncoder().encode(text)
        const digest = createHash('sha256').update(bytesInput).digest('hex')
        const written = await scope.putObject(bytesInput)
        if (written.digest !== `sha256:${digest}` || written.byteLength !== bytesInput.byteLength) {
          throw new PatentToolError('tool_execution_failed', '受管来源清单写入回执与正文摘要不符', {
            tool: 'import_cad_source',
          })
        }
        objectDigests.push(written.digest)
        return { ref: `cad_source_bundle@${digest}`, sha256: digest }
      },
    },
    async registerCandidate() {
      if (objectDigests.length === 0) return
      await scope.registerCandidate({ artifactDigests: [...new Set(objectDigests)] })
    },
  }
}
