/**
 * 附图制品（artifact）的版本化纯类型。
 *
 * `DrawingArtifact` v2 承载 PDIR 语义、可重读几何与完整证据链；`LegacyDrawingArtifact`
 * v1 只承载旧通路可重读的规范化输入，供 T1b–M3 的草稿与迁移使用。两者都不反向
 * 包含验收记录，因此 `artifactRef` 没有循环引用。
 *
 * 读取方必须按 `version` 分派；未知版本 fail loud，不做降级或猜测。
 * @module @deepseek-ai/dsh-patent-core/figure/artifact
 */

import type {
  CaseId,
  DrawingTypeId,
  FigureId,
  PdirSemantic,
  RendererAdapterId,
  SourceContentRef,
} from './pdir.ts'
import { contentDigest } from './digest.ts'

/** `SourceContentRef.mediaType` 已发布的取值。 */
const SOURCE_MEDIA_TYPES: ReadonlySet<string> = new Set([
  'application/json',
  'text/plain',
  'image/svg+xml',
  'model/step',
  'model/iges',
  'application/octet-stream',
])

/** 完整 SHA-256 的文本形式。 */
const SHA256_PATTERN = /^[0-9a-f]{64}$/

/** 图型注册表引用：规范 id、载荷版本、注册表版本与定义的完整摘要。 */
export type DrawingTypeRef = {
  readonly id: DrawingTypeId
  /** 图型载荷契约版本。 */
  readonly version: number
  /** 图型注册表版本；注册表语义变化使旧 artifact 的图型解释失效。 */
  readonly registryVersion: number
  /** 图型定义 canonical JSON 的完整 SHA-256。 */
  readonly digest: string
}

/** 体例解析链与本案覆盖项；链上每一项都参与失效判断。 */
export type DrawingStyleRef = {
  readonly id: string
  readonly version: number
  /** 解析后 `ResolvedStyle` 的完整 SHA-256。 */
  readonly digest: string
  /** 继承链（基础体例到本案体例）。 */
  readonly chain: readonly { readonly id: string; readonly version: number }[]
  /** 本案显式覆盖的档位或参数名。 */
  readonly overrides: readonly string[]
}

/** 实际渲染引擎与可复现性输入。 */
export type DrawingArtifactEngine = {
  readonly renderer: RendererAdapterId
  readonly flavor?: 'wasm' | 'cli' | 'python'
  readonly version: string
  readonly postProcessors?: readonly { readonly id: string; readonly version: string }[]
  readonly environment: {
    /** 实际字体文件而非仅 family；缺失时不得承诺字节级可复现。 */
    readonly fontFiles: readonly { readonly family: string; readonly sha256: string }[]
    readonly rendererExecutableSha256?: string
    readonly platform: string
  }
}

/** 交付链上各环节的完整 SHA-256；由生成与成文工具分段追加。 */
export type DrawingArtifactChain = {
  readonly checkedSvgSha256: string
  readonly deliveredSvgSha256: string
  readonly sheetSvgSha256?: string
  readonly rasterSha256?: string
  readonly pdfSha256?: string
  readonly docxSha256?: string
  readonly deliveryManifestSha256?: string
}

/** v2 制品的摘要集合；`artifactDigest` 不覆盖 `chain`。 */
export type DrawingArtifactDigests = {
  readonly caseSourceDigest: string
  readonly caseSemanticDigest: string
  readonly figureSourceDigest: string
  readonly configDigest: string
  readonly environmentDigest: string
  readonly artifactDigest: string
  readonly ruleVersion: string
}

/** 字体文件摘要状态；`missing` 表示环境没有记录每个实际字体文件的摘要。 */
export type FontDigestState = 'recorded' | 'missing'

/**
 * 计算渲染环境摘要；覆盖渲染器、后处理器、平台、可执行文件与字体文件。
 *
 * 字体文件按 `family` 与 `sha256` 排序，清单顺序不影响摘要；同一 family 的
 * 不同字体文件因此得到不同摘要。缺字体摘要时摘要仍可计算，但读取方不得据此
 * 承诺字节级可复现。
 * @param engine - 渲染引擎与环境。
 * @returns 64 位十六进制摘要。
 */
export function environmentDigest(engine: DrawingArtifactEngine): string {
  const fontFiles = [...engine.environment.fontFiles]
    .map(file => ({ family: file.family, sha256: file.sha256 }))
    .sort((left, right) => {
      const leftKey = `${left.family}\u0000${left.sha256}`
      const rightKey = `${right.family}\u0000${right.sha256}`
      return leftKey < rightKey ? -1 : 1
    })
  return contentDigest({
    renderer: engine.renderer,
    ...(engine.flavor === undefined ? {} : { flavor: engine.flavor }),
    version: engine.version,
    ...(engine.postProcessors === undefined ? {} : { postProcessors: engine.postProcessors }),
    environment: {
      fontFiles,
      ...(engine.environment.rendererExecutableSha256 === undefined
        ? {}
        : { rendererExecutableSha256: engine.environment.rendererExecutableSha256 }),
      platform: engine.environment.platform,
    },
  })
}

/**
 * 判断环境是否记录了每个实际字体文件的摘要。
 * @param engine - 渲染引擎与环境。
 * @returns 至少一个字体文件且全部带 64 位摘要时为 `recorded`，否则 `missing`。
 */
export function fontDigestState(engine: DrawingArtifactEngine): FontDigestState {
  const files = engine.environment.fontFiles
  if (files.length === 0) return 'missing'
  return files.every(file => /^[0-9a-f]{64}$/.test(file.sha256)) ? 'recorded' : 'missing'
}

/** v1 制品的摘要集合；legacy 摘要不得冒称案件语义摘要。 */
export type LegacyDrawingArtifactDigests =
  & Omit<DrawingArtifactDigests, 'caseSourceDigest' | 'caseSemanticDigest'>
  & {
    /** 规范化旧输入与已提交标号分配的完整 SHA-256。 */
    readonly legacySemanticDigest: string
  }

/** PDIR 图面产物与证据的载体（v2）。 */
export type DrawingArtifact = {
  readonly version: 2
  /** 来自案卷持久元数据，不由单图输入摘要派生。 */
  readonly caseId: CaseId
  readonly figureId: FigureId
  readonly figureNumber: number
  /** 本图出图时的案件级快照；共享语义变化使同案旧 artifact 全部失效。 */
  readonly pdir: PdirSemantic
  /** 可重读的 canonical PDIR-G；M1 影子阶段可缺省，M4 正式交付必须提供或有等效原始证据。 */
  readonly geometryContent?: SourceContentRef
  /** HLR 等成文重检所需的原始证据；没有时相应检查为 `not_assessed`。 */
  readonly supportingEvidence: readonly SourceContentRef[]
  readonly typeRef: DrawingTypeRef
  readonly styleRef: DrawingStyleRef
  readonly engine: DrawingArtifactEngine
  readonly digests: DrawingArtifactDigests
  readonly chain: DrawingArtifactChain
}

/** 旧通路制品（v1）；不得伪装成 PDIR artifact，也不得用于 M4 后的正式交付。 */
export type LegacyDrawingArtifact = {
  readonly version: 1
  readonly caseId: CaseId
  readonly figureId: FigureId
  readonly figureNumber: number
  /** 可重读的规范化旧输入 canonical JSON；不得只保存路径或摘要。 */
  readonly inputContent: SourceContentRef
  /** legacy 不得伪造 PDIR-G；可使用 `supportingEvidence` 中已持久化的 HLR。 */
  readonly geometryContent?: never
  readonly supportingEvidence: readonly SourceContentRef[]
  readonly typeRef: DrawingTypeRef
  readonly styleRef: DrawingStyleRef
  readonly engine: DrawingArtifactEngine
  readonly digests: LegacyDrawingArtifactDigests
  readonly chain: DrawingArtifactChain
}

/** 任一已发布版本的 artifact；读取方按 `version` 分派。 */
export type VersionedDrawingArtifact = LegacyDrawingArtifact | DrawingArtifact

/** 已发布的 artifact 版本。 */
export type DrawingArtifactVersion = VersionedDrawingArtifact['version']

/** artifact 版本、形状或摘要不可用。 */
export class FigureArtifactError extends Error {
  /** 稳定错误分类。 */
  readonly code: 'unknown-version' | 'unsupported-shape' | 'digest-mismatch'

  /**
   * @param code - 稳定错误分类。
   * @param message - 面向调用方的具体原因。
   */
  constructor(code: FigureArtifactError['code'], message: string) {
    super(message)
    this.name = 'FigureArtifactError'
    this.code = code
  }
}

/**
 * 读取 artifact 的版本号；未知版本直接拒绝。
 * @param value - 已解析的 JSON 对象。
 * @returns 已发布的版本号。
 * @throws FigureArtifactError 版本缺失、非整数或未发布。
 */
export function readDrawingArtifactVersion(value: { readonly version?: unknown }): DrawingArtifactVersion {
  if (value.version === 1 || value.version === 2) return value.version
  throw new FigureArtifactError(
    'unknown-version',
    `不支持的附图 artifact 版本 ${String(value.version)}；只接受 1（legacy）或 2（PDIR）`,
  )
}

/** legacy artifact 的读取失败。 */
export class LegacyArtifactError extends Error {
  /** 稳定错误分类。 */
  readonly code: 'unknown-version' | 'shape-invalid' | 'digest-mismatch'

  /**
   * @param code - 稳定错误分类。
   * @param message - 面向调用方的具体原因。
   */
  constructor(code: LegacyArtifactError['code'], message: string) {
    super(message)
    this.name = 'LegacyArtifactError'
    this.code = code
  }
}

/**
 * 计算 v1 的 `legacySemanticDigest`：输入正文摘要与已提交标号分配（按 `componentId` 排序）。
 *
 * 构造与验证共用本函数：两处各写一遍 `contentDigest` 的字段表与排序，任何一处
 * 漂移都会让同一 artifact 被重算成不同摘要。
 * @param inputSha256 - 规范化旧输入的正文摘要。
 * @param numerals - 已提交的标号分配。
 * @returns 64 位十六进制摘要。
 */
export function legacySemanticDigest(
  inputSha256: string,
  numerals: readonly { readonly componentId: string; readonly numeral: string }[],
): string {
  const sorted = [...numerals]
    .map(item => ({ componentId: item.componentId, numeral: item.numeral }))
    .sort((left, right) => {
      if (left.componentId < right.componentId) return -1
      if (left.componentId > right.componentId) return 1
      return 0
    })
  return contentDigest({ inputSha256, numerals: sorted })
}

/**
 * 重算 artifact 的 `artifactDigest`；不覆盖 `chain`。
 * @param artifact - v1 artifact。
 * @returns 64 位十六进制摘要。
 */
export function recomputeLegacyArtifactDigest(artifact: LegacyDrawingArtifact): string {
  return contentDigest({
    legacySemanticDigest: artifact.digests.legacySemanticDigest,
    figureSourceDigest: artifact.digests.figureSourceDigest,
    typeRef: artifact.typeRef,
    styleRef: artifact.styleRef,
    configDigest: artifact.digests.configDigest,
    environmentDigest: environmentDigest(artifact.engine),
    engine: engineDigestInput(artifact.engine),
    ruleVersion: artifact.digests.ruleVersion,
  })
}

/**
 * 取 artifact 摘要覆盖的引擎字段；两个版本共用同一投影。
 * @param engine - 渲染引擎与环境。
 * @returns 进入摘要的引擎字段。
 */
function engineDigestInput(engine: DrawingArtifactEngine): {
  readonly renderer: DrawingArtifactEngine['renderer']
  readonly flavor?: NonNullable<DrawingArtifactEngine['flavor']>
  readonly version: string
  readonly postProcessors?: NonNullable<DrawingArtifactEngine['postProcessors']>
} {
  return {
    renderer: engine.renderer,
    ...(engine.flavor === undefined ? {} : { flavor: engine.flavor }),
    version: engine.version,
    ...(engine.postProcessors === undefined ? {} : { postProcessors: engine.postProcessors }),
  }
}

/**
 * 校验 v1 artifact 的摘要与形状。
 * @param artifact - 待校验 artifact。
 * @throws LegacyArtifactError `pdir` 出现、摘要不符或必填字段缺失。
 */
export function assertLegacyArtifact(artifact: LegacyDrawingArtifact): void {
  if ('pdir' in artifact) {
    throw new LegacyArtifactError('shape-invalid', 'legacy artifact 不得包含 pdir')
  }
  if (artifact.digests.environmentDigest !== environmentDigest(artifact.engine)) {
    throw new LegacyArtifactError('digest-mismatch', 'legacy artifact 的 environmentDigest 与 engine 不符')
  }
  if (recomputeLegacyArtifactDigest(artifact) !== artifact.digests.artifactDigest) {
    throw new LegacyArtifactError('digest-mismatch', 'legacy artifact 的 artifactDigest 与内容不符')
  }
  assertSha256(artifact.inputContent.sha256, 'inputContent.sha256')
  assertSha256(artifact.digests.legacySemanticDigest, 'legacySemanticDigest')
}

/**
 * 解析并校验 legacy artifact JSON。
 * @param text - `drawing_artifact@<64>` 的正文。
 * @returns v1 artifact。
 * @throws LegacyArtifactError JSON 非法、版本未发布或摘要不符。
 */
export function parseLegacyArtifactJson(text: string): LegacyDrawingArtifact {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new LegacyArtifactError('shape-invalid', 'legacy artifact 正文不是合法 JSON')
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new LegacyArtifactError('shape-invalid', 'legacy artifact 正文必须是 JSON 对象')
  }
  const record = parsed as Record<string, unknown>
  try {
    readDrawingArtifactVersion(record)
  } catch (error) {
    /* v8 ignore next 2 -- readDrawingArtifactVersion 只抛 FigureArtifactError；其余错误原样透传。 */
    if (!(error instanceof FigureArtifactError)) throw error
    throw new LegacyArtifactError('unknown-version', error.message)
  }
  if (record['version'] !== 1) {
    throw new LegacyArtifactError('unknown-version', `legacy 读取器只接受 version 1，收到 ${String(record['version'])}`)
  }
  assertLegacyShape(record)
  const artifact = parsed as LegacyDrawingArtifact
  assertLegacyArtifact(artifact)
  return artifact
}

/**
 * 校验 legacy artifact 的字段形状；复用 v2 的嵌套校验并翻译错误类型。
 *
 * `assertLegacyArtifact` 读取 `engine`、`digests` 与 `inputContent` 的嵌套字段；
 * 不先做形状校验会把缺字段的 JSON 变成 TypeError，而不是可分类的制品错误。
 * @param value - 已解析的 JSON 对象。
 * @throws LegacyArtifactError 任一必填对象或字段缺失、类型不符。
 */
function assertLegacyShape(value: Readonly<Record<string, unknown>>): void {
  try {
    requireText(value['caseId'], 'caseId')
    requireText(value['figureId'], 'figureId')
    requirePositiveInteger(value['figureNumber'], 'figureNumber')
    requireSourceContent(value['inputContent'], 'inputContent')
    requireSourceArray(value['supportingEvidence'], 'supportingEvidence')
    requireTypeRef(value['typeRef'])
    requireStyleRef(value['styleRef'])
    requireEngine(value['engine'])
    requireChain(value['chain'])
    requireLegacyDigests(value['digests'])
  } catch (error) {
    /* v8 ignore next 2 -- 复用校验器只抛 FigureArtifactError；其余异常是运行时缺陷。 */
    if (!(error instanceof FigureArtifactError)) throw error
    throw new LegacyArtifactError('shape-invalid', error.message)
  }
}

/**
 * 校验 legacy 摘要集合。
 * @param value - 候选值。
 * @throws FigureArtifactError 任一摘要缺失或取值非法。
 */
function requireLegacyDigests(value: unknown): void {
  if (!isRecord(value)) throw new FigureArtifactError('unsupported-shape', 'digests 必须是对象')
  for (const field of [
    'figureSourceDigest',
    'configDigest',
    'environmentDigest',
    'artifactDigest',
    'legacySemanticDigest',
  ] as const) {
    requireSha256(value[field], `digests.${field}`)
  }
  requireText(value['ruleVersion'], 'digests.ruleVersion')
}

/**
 * 校验摘要字段是 64 位小写十六进制。
 * @param value - 待校验字符串。
 * @param field - 字段名，用于错误消息。
 * @throws LegacyArtifactError 格式不符。
 */
function assertSha256(value: string, field: string): void {
  if (!/^[0-9a-f]{64}$/.test(value)) {
    throw new LegacyArtifactError('shape-invalid', `${field} 必须是 64 位小写十六进制 SHA-256`)
  }
}

/**
 * 重算 v2 artifact 的 `artifactDigest`；不覆盖 `chain`。
 * @param artifact - v2 artifact；`digests.artifactDigest` 不参与计算。
 * @returns 64 位十六进制摘要。
 */
export function recomputeDrawingArtifactDigest(artifact: DrawingArtifact): string {
  return contentDigest({
    caseSourceDigest: artifact.digests.caseSourceDigest,
    caseSemanticDigest: artifact.digests.caseSemanticDigest,
    figureSourceDigest: artifact.digests.figureSourceDigest,
    typeRef: artifact.typeRef,
    styleRef: artifact.styleRef,
    configDigest: artifact.digests.configDigest,
    environmentDigest: environmentDigest(artifact.engine),
    engine: engineDigestInput(artifact.engine),
    ruleVersion: artifact.digests.ruleVersion,
    pdir: artifact.pdir,
  })
}

/**
 * 校验 v2 制品的身份、形状、环境摘要与 `artifactDigest`。
 *
 * 只做纯结构校验：语义摘要（案件、单图与来源）由 `patent-tools` 按 PDIR 重算，
 * 本模块不依赖图型插件。读取 JSON 的调用方应先调用本函数，再使用类型化字段。
 * @param value - 待校验的 JSON 值或已构造的制品。
 * @returns 断言通过时输入即 v2 artifact。
 * @throws FigureArtifactError 版本、身份、字段形状、来源引用或摘要不符。
 */
export function assertDrawingArtifact(value: unknown): asserts value is DrawingArtifact {
  if (!isRecord(value)) {
    throw new FigureArtifactError('unsupported-shape', 'PDIR artifact 必须是 JSON 对象')
  }
  if (value['version'] !== 2) {
    throw new FigureArtifactError('unknown-version', `预期 version 2，收到 ${String(value['version'])}`)
  }
  requireText(value['caseId'], 'caseId')
  requireText(value['figureId'], 'figureId')
  requirePositiveInteger(value['figureNumber'], 'figureNumber')
  const pdir = value['pdir']
  if (!isRecord(pdir)) throw new FigureArtifactError('unsupported-shape', 'pdir 必须是 JSON 对象')
  const document = pdir['document']
  if (!isRecord(document) || document['version'] !== 1) {
    throw new FigureArtifactError('unsupported-shape', 'pdir.document 必须是 version 1 的 JSON 对象')
  }
  if (document['caseId'] !== value['caseId']) {
    throw new FigureArtifactError('unsupported-shape', 'pdir.document.caseId 与 artifact.caseId 不一致')
  }
  const rawFigures = pdir['figures']
  if (!Array.isArray(rawFigures)) {
    throw new FigureArtifactError('unsupported-shape', 'pdir.figures 必须是数组')
  }
  const figures: readonly unknown[] = rawFigures
  const figure = figures.find(entry => isRecord(entry) && entry['id'] === value['figureId'])
  if (!isRecord(figure)) {
    throw new FigureArtifactError('unsupported-shape', `pdir.figures 中没有制品引用的图 ${value['figureId']}`)
  }
  if (figure['number'] !== value['figureNumber']) {
    throw new FigureArtifactError('unsupported-shape', 'artifact.figureNumber 与 pdir 图节点不一致')
  }
  requireTypeRef(value['typeRef'])
  requireStyleRef(value['styleRef'])
  requireChain(value['chain'])
  requireEngine(value['engine'])
  requireDigests(value['digests'])
  requireSourceArray(value['supportingEvidence'], 'supportingEvidence')
  if (value['geometryContent'] !== undefined) {
    requireSourceContent(value['geometryContent'], 'geometryContent')
  }
  // 各字段已逐项校验；这里集中做一次 JSON 边界上的类型化，避免在比较逻辑中反复断言。
  const artifact: DrawingArtifact = {
    version: 2,
    caseId: value['caseId'] as CaseId,
    figureId: value['figureId'] as FigureId,
    figureNumber: value['figureNumber'],
    pdir: value['pdir'] as PdirSemantic,
    ...(value['geometryContent'] === undefined
      ? {}
      : { geometryContent: value['geometryContent'] as SourceContentRef }),
    supportingEvidence: value['supportingEvidence'] as readonly SourceContentRef[],
    typeRef: value['typeRef'] as DrawingTypeRef,
    styleRef: value['styleRef'] as DrawingStyleRef,
    engine: value['engine'] as DrawingArtifactEngine,
    digests: value['digests'] as DrawingArtifactDigests,
    chain: value['chain'] as DrawingArtifactChain,
  }
  if (artifact.digests.environmentDigest !== environmentDigest(artifact.engine)) {
    throw new FigureArtifactError('digest-mismatch', 'artifact.environmentDigest 与 engine 不符')
  }
  if (artifact.digests.artifactDigest !== recomputeDrawingArtifactDigest(artifact)) {
    throw new FigureArtifactError('digest-mismatch', 'artifact.artifactDigest 与内容不符')
  }
}

/**
 * 解析并校验 v2 制品 JSON。
 * @param text - `drawing_artifact@<64>` 的正文。
 * @returns v2 artifact。
 * @throws FigureArtifactError JSON 非法、版本未发布或摘要不符。
 */
export function parseDrawingArtifactJson(text: string): DrawingArtifact {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new FigureArtifactError('unsupported-shape', 'PDIR artifact 正文不是合法 JSON')
  }
  assertDrawingArtifact(parsed)
  return parsed
}

/**
 * 判断是否为 v2 PDIR artifact。
 * @param artifact - 任一版本 artifact。
 * @returns 版本为 2 时为 true。
 */
export function isDrawingArtifactV2(artifact: VersionedDrawingArtifact): artifact is DrawingArtifact {
  return artifact.version === 2
}

/**
 * 判断是否为 v1 legacy artifact。
 * @param artifact - 任一版本 artifact。
 * @returns 版本为 1 时为 true。
 */
export function isLegacyDrawingArtifact(artifact: VersionedDrawingArtifact): artifact is LegacyDrawingArtifact {
  return artifact.version === 1
}

/**
 * 判断 JSON 值是否为普通对象。
 * @param value - 候选值。
 * @returns 非数组、非 null 的对象时为 true。
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 校验非空字符串字段。
 * @param value - 候选值。
 * @param field - 字段名，用于错误消息。
 * @throws FigureArtifactError 值不是非空字符串。
 */
function requireText(value: unknown, field: string): asserts value is string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new FigureArtifactError('unsupported-shape', `${field} 必须是非空字符串`)
  }
}

/**
 * 校验正整数字段。
 * @param value - 候选值。
 * @param field - 字段名，用于错误消息。
 * @throws FigureArtifactError 值不是正整数。
 */
function requirePositiveInteger(value: unknown, field: string): asserts value is number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
    throw new FigureArtifactError('unsupported-shape', `${field} 必须是正整数`)
  }
}

/**
 * 校验完整 SHA-256 字段。
 * @param value - 候选值。
 * @param field - 字段名，用于错误消息。
 * @throws FigureArtifactError 值不是 64 位小写十六进制。
 */
function requireSha256(value: unknown, field: string): asserts value is string {
  if (typeof value !== 'string' || !SHA256_PATTERN.test(value)) {
    throw new FigureArtifactError('unsupported-shape', `${field} 必须是 64 位小写十六进制 SHA-256`)
  }
}

/**
 * 校验来源内容引用。
 * @param value - 候选值。
 * @param field - 字段名，用于错误消息。
 * @throws FigureArtifactError 引用字段缺失或取值未发布。
 */
function requireSourceContent(value: unknown, field: string): void {
  if (!isRecord(value)) {
    throw new FigureArtifactError('unsupported-shape', `${field} 必须是来源内容引用`)
  }
  requireText(value['ref'], `${field}.ref`)
  requireSha256(value['sha256'], `${field}.sha256`)
  const mediaType = value['mediaType']
  if (typeof mediaType !== 'string' || !SOURCE_MEDIA_TYPES.has(mediaType)) {
    throw new FigureArtifactError('unsupported-shape', `${field}.mediaType 未发布：${String(mediaType)}`)
  }
}

/**
 * 校验来源内容引用数组。
 * @param value - 候选值。
 * @param field - 字段名，用于错误消息。
 * @throws FigureArtifactError 值不是数组或含非法引用。
 */
function requireSourceArray(value: unknown, field: string): void {
  if (!Array.isArray(value)) {
    throw new FigureArtifactError('unsupported-shape', `${field} 必须是来源内容引用数组`)
  }
  value.forEach((entry, index) => {
    requireSourceContent(entry, `${field}[${String(index)}]`)
  })
}

/**
 * 校验图型引用。
 * @param value - 候选值。
 * @throws FigureArtifactError 字段缺失或取值非法。
 */
function requireTypeRef(value: unknown): void {
  if (!isRecord(value)) throw new FigureArtifactError('unsupported-shape', 'typeRef 必须是对象')
  requireText(value['id'], 'typeRef.id')
  requirePositiveInteger(value['version'], 'typeRef.version')
  requirePositiveInteger(value['registryVersion'], 'typeRef.registryVersion')
  requireSha256(value['digest'], 'typeRef.digest')
}

/**
 * 校验体例引用。
 * @param value - 候选值。
 * @throws FigureArtifactError 字段缺失或取值非法。
 */
function requireStyleRef(value: unknown): void {
  if (!isRecord(value)) throw new FigureArtifactError('unsupported-shape', 'styleRef 必须是对象')
  requireText(value['id'], 'styleRef.id')
  requirePositiveInteger(value['version'], 'styleRef.version')
  requireSha256(value['digest'], 'styleRef.digest')
  if (!Array.isArray(value['chain'])) {
    throw new FigureArtifactError('unsupported-shape', 'styleRef.chain 必须是数组')
  }
  value['chain'].forEach((entry, index) => {
    if (!isRecord(entry)) {
      throw new FigureArtifactError('unsupported-shape', `styleRef.chain[${String(index)}] 必须是对象`)
    }
    requireText(entry['id'], `styleRef.chain[${String(index)}].id`)
    requirePositiveInteger(entry['version'], `styleRef.chain[${String(index)}].version`)
  })
  if (!Array.isArray(value['overrides']) || value['overrides'].some(entry => typeof entry !== 'string')) {
    throw new FigureArtifactError('unsupported-shape', 'styleRef.overrides 必须是字符串数组')
  }
}

/**
 * 校验交付链哈希。
 * @param value - 候选值。
 * @throws FigureArtifactError 必填哈希缺失或取值非法。
 */
function requireChain(value: unknown): void {
  if (!isRecord(value)) throw new FigureArtifactError('unsupported-shape', 'chain 必须是对象')
  requireSha256(value['checkedSvgSha256'], 'chain.checkedSvgSha256')
  requireSha256(value['deliveredSvgSha256'], 'chain.deliveredSvgSha256')
  for (const field of ['sheetSvgSha256', 'rasterSha256', 'pdfSha256', 'docxSha256', 'deliveryManifestSha256'] as const) {
    if (value[field] !== undefined) requireSha256(value[field], `chain.${field}`)
  }
}

/**
 * 校验渲染引擎与环境。
 * @param value - 候选值。
 * @throws FigureArtifactError 字段缺失或取值非法。
 */
function requireEngine(value: unknown): void {
  if (!isRecord(value)) throw new FigureArtifactError('unsupported-shape', 'engine 必须是对象')
  const renderer = value['renderer']
  if (renderer !== 'svg-emitter' && renderer !== 'graphviz' && renderer !== 'freecad-techdraw') {
    throw new FigureArtifactError('unsupported-shape', `engine.renderer 未发布：${String(renderer)}`)
  }
  if (value['flavor'] !== undefined && value['flavor'] !== 'wasm' && value['flavor'] !== 'cli' && value['flavor'] !== 'python') {
    throw new FigureArtifactError('unsupported-shape', `engine.flavor 未发布：${JSON.stringify(value['flavor'])}`)
  }
  requireText(value['version'], 'engine.version')
  if (value['postProcessors'] !== undefined) {
    if (!Array.isArray(value['postProcessors'])) {
      throw new FigureArtifactError('unsupported-shape', 'engine.postProcessors 必须是数组')
    }
    value['postProcessors'].forEach((entry, index) => {
      if (!isRecord(entry)) {
        throw new FigureArtifactError('unsupported-shape', `engine.postProcessors[${String(index)}] 必须是对象`)
      }
      requireText(entry['id'], `engine.postProcessors[${String(index)}].id`)
      requireText(entry['version'], `engine.postProcessors[${String(index)}].version`)
    })
  }
  const environment = value['environment']
  if (!isRecord(environment)) {
    throw new FigureArtifactError('unsupported-shape', 'engine.environment 必须是对象')
  }
  requireText(environment['platform'], 'engine.environment.platform')
  if (environment['rendererExecutableSha256'] !== undefined) {
    requireSha256(environment['rendererExecutableSha256'], 'engine.environment.rendererExecutableSha256')
  }
  if (!Array.isArray(environment['fontFiles'])) {
    throw new FigureArtifactError('unsupported-shape', 'engine.environment.fontFiles 必须是数组')
  }
  environment['fontFiles'].forEach((entry, index) => {
    if (!isRecord(entry)) {
      throw new FigureArtifactError('unsupported-shape', `engine.environment.fontFiles[${String(index)}] 必须是对象`)
    }
    requireText(entry['family'], `engine.environment.fontFiles[${String(index)}].family`)
    requireSha256(entry['sha256'], `engine.environment.fontFiles[${String(index)}].sha256`)
  })
}

/**
 * 校验 v2 摘要集合。
 * @param value - 候选值。
 * @throws FigureArtifactError 任一摘要缺失或取值非法。
 */
function requireDigests(value: unknown): void {
  if (!isRecord(value)) throw new FigureArtifactError('unsupported-shape', 'digests 必须是对象')
  for (const field of [
    'caseSourceDigest',
    'caseSemanticDigest',
    'figureSourceDigest',
    'configDigest',
    'environmentDigest',
    'artifactDigest',
  ] as const) {
    requireSha256(value[field], `digests.${field}`)
  }
  requireText(value['ruleVersion'], 'digests.ruleVersion')
}
