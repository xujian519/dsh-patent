/**
 * LegacyDrawingArtifact v1 的构造与存储序列化。
 *
 * 类型、版本分派与读取校验在 `@deepseek-ai/dsh-patent-core`；本模块只负责从工具面
 * 输入构造 artifact，并按 canonical JSON 写入内容寻址存储。T1b–M3 的旧通路不创建
 * 空 PDIR，也不得把 legacy 摘要冒称案件语义摘要。
 * @module @deepseek-ai/dsh-patent-tools/figure/artifact
 */

import {
  artifactRef,
  canonicalJson,
  environmentDigest,
  FigureArtifactError,
  LegacyArtifactError,
  legacySemanticDigest,
  recomputeDrawingArtifactDigest,
  recomputeLegacyArtifactDigest,
} from '@deepseek-ai/dsh-patent-core'
import type {
  CaseId,
  DrawingArtifact,
  DrawingArtifactChain,
  DrawingArtifactEngine,
  DrawingStyleRef,
  DrawingTypeRef,
  FigureId,
  LegacyDrawingArtifact,
  PdirFigure,
  PdirSemantic,
  SourceContentRef,
  VersionedDrawingArtifact,
} from '@deepseek-ai/dsh-patent-core'
import {
  caseSemanticDigest,
  caseSourceDigest,
  figurePayloadSchemaForVersion,
  figureSourceDigest,
  figureTypeRef,
  figureTypeRefForVersion,
} from './pdir/expectation.ts'
import { assertPayloadMatchesSchema, PdirPayloadSchemaError } from './pdir/schema.ts'
import { approveSemanticPdir } from './semantics/approval.ts'
import type { SemanticApprovalRequest } from './semantics/approval.ts'

export {
  assertLegacyArtifact,
  environmentDigest,
  fontDigestState,
  LegacyArtifactError,
  parseLegacyArtifactJson,
  recomputeDrawingArtifactDigest,
  recomputeLegacyArtifactDigest,
} from '@deepseek-ai/dsh-patent-core'
export type { FontDigestState } from '@deepseek-ai/dsh-patent-core'

/** 已提交标号分配；同一 componentId 在案内唯一。 */
export type LegacyArtifactNumeral = {
  readonly componentId: string
  readonly numeral: string
}

/** 构造 legacy artifact 的输入；摘要由构造器计算，调用方不得代填。 */
export type LegacyArtifactBuildInput = {
  readonly caseId: CaseId
  readonly figureId: FigureId
  readonly figureNumber: number
  /** 可重读的规范化旧输入 canonical JSON。 */
  readonly inputContent: SourceContentRef
  /** 本案已提交的标号分配；为空表示该图尚未分配标号。 */
  readonly numerals?: readonly LegacyArtifactNumeral[]
  /** HLR 等成文重检所需的原始证据。 */
  readonly supportingEvidence?: readonly SourceContentRef[]
  readonly typeRef: DrawingTypeRef
  readonly styleRef: DrawingStyleRef
  readonly engine: DrawingArtifactEngine
  readonly figureSourceDigest: string
  readonly configDigest: string
  readonly ruleVersion: string
  readonly checkedSvgSha256: string
  readonly deliveredSvgSha256: string
}

/**
 * 构造 v1 artifact；不包含 `pdir`。
 * @param input - 图身份、可重读输入、体例、环境与交付哈希。
 * @returns 可直接写入内容寻址存储的 legacy artifact。
 * @throws LegacyArtifactError 摘要格式或标号分配不合法。
 */
export function buildLegacyDrawingArtifact(input: LegacyArtifactBuildInput): LegacyDrawingArtifact {
  assertInputSha256(input.inputContent.sha256, 'inputContent.sha256')
  assertInputSha256(input.figureSourceDigest, 'figureSourceDigest')
  assertInputSha256(input.configDigest, 'configDigest')
  assertInputSha256(input.checkedSvgSha256, 'checkedSvgSha256')
  assertInputSha256(input.deliveredSvgSha256, 'deliveredSvgSha256')
  const semanticDigest = legacySemanticDigest(input.inputContent.sha256, input.numerals ?? [])
  const draft: LegacyDrawingArtifact = {
    version: 1,
    caseId: input.caseId,
    figureId: input.figureId,
    figureNumber: input.figureNumber,
    inputContent: input.inputContent,
    supportingEvidence: input.supportingEvidence ?? [],
    typeRef: input.typeRef,
    styleRef: input.styleRef,
    engine: input.engine,
    digests: {
      legacySemanticDigest: semanticDigest,
      figureSourceDigest: input.figureSourceDigest,
      configDigest: input.configDigest,
      environmentDigest: environmentDigest(input.engine),
      artifactDigest: '',
      ruleVersion: input.ruleVersion,
    },
    chain: {
      checkedSvgSha256: input.checkedSvgSha256,
      deliveredSvgSha256: input.deliveredSvgSha256,
    },
  }
  return { ...draft, digests: { ...draft.digests, artifactDigest: recomputeLegacyArtifactDigest(draft) } }
}

/**
 * 计算 artifact 的内容寻址引用。
 * @param artifact - v1 artifact。
 * @returns `drawing_artifact@<64 位十六进制>`。
 */
export function legacyArtifactRef(artifact: LegacyDrawingArtifact): string {
  return artifactRef(artifact)
}

/**
 * 序列化为存储正文；内容摘要与 {@link legacyArtifactRef} 必须一致。
 * @param artifact - v1 artifact。
 * @returns canonical JSON 正文与内容寻址引用。
 */
export function serializeLegacyArtifact(artifact: LegacyDrawingArtifact): { readonly text: string; readonly ref: string } {
  return { text: canonicalJson(artifact), ref: legacyArtifactRef(artifact) }
}

/** 成文与导出阶段可追加的交付链字段；生成阶段固定的两项基础哈希不在其中。 */
export type DrawingArtifactChainAddition = Partial<Pick<
  DrawingArtifactChain,
  'sheetSvgSha256' | 'rasterSha256' | 'pdfSha256' | 'docxSha256' | 'deliveryManifestSha256'
>>

const APPENDABLE_CHAIN_FIELDS = [
  'sheetSvgSha256',
  'rasterSha256',
  'pdfSha256',
  'docxSha256',
  'deliveryManifestSha256',
] as const

/**
 * 在 artifact 的交付链上追加一项或多项哈希，返回同版本的新 artifact。
 *
 * `artifactDigest` 不覆盖 `chain`，因此摘要保持不变、`artifactRef` 随内容变化。
 * 追加只允许补充尚未记录的阶段：空追加不会产生新引用，覆盖既有哈希说明调用方
 * 应构造新 artifact，两者都 fail loud。传入的 artifact 不被修改。
 * @param artifact - 任一已发布版本的 artifact。
 * @param addition - 要追加的交付链哈希。
 * @returns 带新 `chain` 的同版本 artifact。
 * @throws FigureArtifactError 空追加、覆盖既有字段或哈希不是完整摘要时。
 */
export function appendArtifactChain<T extends VersionedDrawingArtifact>(
  artifact: T,
  addition: DrawingArtifactChainAddition,
): T {
  const appended: { readonly field: (typeof APPENDABLE_CHAIN_FIELDS)[number]; readonly value: string }[] = []
  for (const field of APPENDABLE_CHAIN_FIELDS) {
    const value = addition[field]
    if (value === undefined) continue
    if (artifact.chain[field] !== undefined) {
      throw new FigureArtifactError('unsupported-shape', `chain.${field} 已存在；追加不得覆盖既有交付哈希`)
    }
    assertV2Sha256(value, `chain.${field}`)
    appended.push({ field, value })
  }
  if (appended.length === 0) {
    throw new FigureArtifactError('unsupported-shape', '交付链追加至少需要一项哈希；空追加不会产生新 artifactRef')
  }
  const chain: DrawingArtifactChain = { ...artifact.chain, ...addition }
  return { ...artifact, chain }
}

/**
 * 构造 v2 影子 artifact 的输入；案件身份、图号与图型引用由 PDIR 派生。
 *
 * `caseSourceDigest`、`caseSemanticDigest` 与 `figureSourceDigest` 不接受调用方
 * 代填，避免制品与 PDIR 快照不一致。
 */
export type DrawingArtifactV2BuildInput = {
  readonly pdir: PdirSemantic
  readonly figureId: FigureId
  readonly styleRef: DrawingStyleRef
  readonly engine: DrawingArtifactEngine
  readonly configDigest: string
  readonly ruleVersion: string
  readonly chain: DrawingArtifactChain
  /** HLR 等成文重检所需的原始证据。 */
  readonly supportingEvidence?: readonly SourceContentRef[]
  /** 可重读的 canonical PDIR-G；影子阶段可缺省。 */
  readonly geometryContent?: SourceContentRef
}

/**
 * 构造 v2 影子 artifact。
 *
 * M1 只实例化制品与完整 `artifactRef`，不生成验收记录或交付审批；缺少可信
 * `semanticConfirmation` 时 {@link isShadowDrawingArtifact} 为 true，调用方不得
 * 把它当作正式交付证据。语义审批由 {@link buildApprovedDrawingArtifactV2} 校验
 * 后写入；本构造器拒绝摘要已过期或引用格式错误的确认。
 * @param input - PDIR 快照、图身份、体例、环境、配置与交付链哈希。
 * @returns 摘要完整的 v2 artifact。
 * @throws FigureArtifactError PDIR 中没有该图、配置或交付链哈希格式非法，或语义确认与当前 PDIR 不符时。
 */
export function buildDrawingArtifactV2(input: DrawingArtifactV2BuildInput): DrawingArtifact {
  const figure = requirePdirFigure(input.pdir, input.figureId)
  const semanticDigest = caseSemanticDigest(input.pdir)
  assertPdirSemanticConfirmation(input.pdir, semanticDigest)
  assertV2Sha256(input.configDigest, 'configDigest')
  assertChain(input.chain)
  for (const source of input.supportingEvidence ?? []) assertSourceRef(source, 'supportingEvidence')
  if (input.geometryContent !== undefined) assertSourceRef(input.geometryContent, 'geometryContent')
  const draft: DrawingArtifact = {
    version: 2,
    caseId: input.pdir.document.caseId,
    figureId: figure.id,
    figureNumber: figure.number,
    pdir: input.pdir,
    ...(input.geometryContent === undefined ? {} : { geometryContent: input.geometryContent }),
    supportingEvidence: input.supportingEvidence ?? [],
    typeRef: figureTypeRef(figure.typeId),
    styleRef: input.styleRef,
    engine: input.engine,
    digests: {
      caseSourceDigest: caseSourceDigest(input.pdir),
      caseSemanticDigest: semanticDigest,
      figureSourceDigest: figureSourceDigest(input.pdir, figure),
      configDigest: input.configDigest,
      environmentDigest: environmentDigest(input.engine),
      artifactDigest: '',
      ruleVersion: input.ruleVersion,
    },
    chain: input.chain,
  }
  return {
    ...draft,
    digests: { ...draft.digests, artifactDigest: recomputeDrawingArtifactDigest(draft) },
  }
}

/**
 * 校验语义审批并构造非影子 v2 artifact。
 *
 * 这是 PDIR 制品入口：receipt 未通过宿主校验时不会产生制品；通过后确认写入
 * PDIR 的 `semanticConfirmation`，产物不再是影子制品。M3 的渲染器在出图前用
 * {@link assertSemanticApproved} 再次确认，防止绕过本入口的旧快照进入渲染。
 * @param input - PDIR 快照、图身份、体例、环境、配置与交付链哈希。
 * @param request - 可信审批校验提供方、案件目录与 receipt 引用。
 * @returns 带语义确认的 v2 artifact。
 * @throws FigureArtifactError PDIR 或制品字段不合法，或已有确认与本次审批冲突。
 * @throws FigureCapabilityError 审批不可读、签发方不可信、案件或摘要不符，或结论为拒绝。
 */
export async function buildApprovedDrawingArtifactV2(
  input: DrawingArtifactV2BuildInput,
  request: SemanticApprovalRequest,
): Promise<DrawingArtifact> {
  const pdir = await approveSemanticPdir(input.pdir, request)
  return buildDrawingArtifactV2({ ...input, pdir })
}

/**
 * 判断 v2 制品是否只能作为影子制品。
 *
 * `semanticConfirmation` 缺失表示语义尚未获批，制品不得用于正式交付；该字段
 * 存在也不等于审批可信，仍需宿主验证 receipt。
 * @param artifact - v2 artifact。
 * @returns 缺少语义确认时为 true。
 */
export function isShadowDrawingArtifact(artifact: DrawingArtifact): boolean {
  return artifact.pdir.document.semanticConfirmation === undefined
}

/**
 * 计算 v2 artifact 的内容寻址引用。
 * @param artifact - v2 artifact。
 * @returns `drawing_artifact@<64 位十六进制>`。
 */
export function drawingArtifactRef(artifact: DrawingArtifact): string {
  return artifactRef(artifact)
}

/**
 * 校验 v2 artifact 的身份、摘要与证据引用。
 *
 * 读取方必须重算三份语义摘要与 `artifactDigest`；`chain` 只影响 `artifactRef`，
 * 不参与 `artifactDigest`。
 * @param artifact - 已构造或已按版本分派的 v2 artifact。
 * @returns 断言通过时输入即 v2 artifact。
 * @throws FigureArtifactError 版本、身份、摘要或哈希格式不符。
 */
export function assertDrawingArtifactV2(artifact: VersionedDrawingArtifact): asserts artifact is DrawingArtifact {
  if (artifact.version !== 2) {
    throw new FigureArtifactError('unknown-version', `预期 version 2，收到 ${String(artifact.version)}`)
  }
  if (artifact.caseId !== artifact.pdir.document.caseId) {
    throw new FigureArtifactError('unsupported-shape', 'artifact.caseId 与 PDIR 文档不一致')
  }
  const figure = requirePdirFigure(artifact.pdir, artifact.figureId)
  if (figure.number !== artifact.figureNumber) {
    throw new FigureArtifactError('unsupported-shape', 'artifact.figureNumber 与 PDIR 图节点不一致')
  }
  const expectedTypeRef = figureTypeRefForVersion(figure.typeId, artifact.typeRef.version)
  if (expectedTypeRef === undefined || canonicalJson(artifact.typeRef) !== canonicalJson(expectedTypeRef)) {
    throw new FigureArtifactError('digest-mismatch', 'artifact.typeRef 与图型注册表不符')
  }
  const payloadSchema = figurePayloadSchemaForVersion(figure.typeId, artifact.typeRef.version)
  if (payloadSchema === undefined) {
    throw new FigureArtifactError('digest-mismatch', 'artifact.typeRef 没有对应的图型载荷 schema')
  }
  try {
    assertPayloadMatchesSchema(payloadSchema, figure.payload, figure.typeId)
  } catch (error) {
    if (!(error instanceof PdirPayloadSchemaError)) throw error
    throw new FigureArtifactError(
      'unsupported-shape',
      `artifact 的 PDIR 载荷不符合 ${figure.typeId} typeRef v${String(artifact.typeRef.version)} 的 schema：${error.message}`,
    )
  }
  assertV2Sha256(artifact.digests.caseSourceDigest, 'caseSourceDigest')
  assertV2Sha256(artifact.digests.caseSemanticDigest, 'caseSemanticDigest')
  assertV2Sha256(artifact.digests.figureSourceDigest, 'figureSourceDigest')
  assertV2Sha256(artifact.digests.configDigest, 'configDigest')
  assertV2Sha256(artifact.digests.environmentDigest, 'environmentDigest')
  assertV2Sha256(artifact.digests.artifactDigest, 'artifactDigest')
  assertChain(artifact.chain)
  for (const source of artifact.supportingEvidence) assertSourceRef(source, 'supportingEvidence')
  if (artifact.geometryContent !== undefined) assertSourceRef(artifact.geometryContent, 'geometryContent')
  assertDigestMatch(artifact.digests.caseSourceDigest, caseSourceDigest(artifact.pdir), 'caseSourceDigest')
  assertDigestMatch(artifact.digests.caseSemanticDigest, caseSemanticDigest(artifact.pdir), 'caseSemanticDigest')
  assertPdirSemanticConfirmation(artifact.pdir, artifact.digests.caseSemanticDigest)
  assertDigestMatch(artifact.digests.figureSourceDigest, figureSourceDigest(artifact.pdir, figure), 'figureSourceDigest')
  assertDigestMatch(artifact.digests.environmentDigest, environmentDigest(artifact.engine), 'environmentDigest')
  assertDigestMatch(artifact.digests.artifactDigest, recomputeDrawingArtifactDigest(artifact), 'artifactDigest')
}

/**
 * 序列化 v2 artifact；写盘前先校验完整摘要链。
 * @param artifact - v2 artifact。
 * @returns canonical JSON 正文与内容寻址引用。
 * @throws FigureArtifactError 摘要或身份不符。
 */
export function serializeDrawingArtifactV2(artifact: DrawingArtifact): { readonly text: string; readonly ref: string } {
  assertDrawingArtifactV2(artifact)
  return { text: canonicalJson(artifact), ref: drawingArtifactRef(artifact) }
}

/**
 * 校验 PDIR 中已写入的语义确认与当前案件语义摘要一致。
 *
 * 确认存在但摘要过期或引用格式错误时拒绝构造与序列化；缺少确认仍允许影子
 * 制品。可信审批校验由 {@link buildApprovedDrawingArtifactV2} 完成。
 * @param pdir - 案件级 PDIR-S。
 * @param semanticDigest - 由 PDIR 重算的案件语义摘要。
 * @throws FigureArtifactError 确认引用格式错误或摘要已过期。
 */
function assertPdirSemanticConfirmation(pdir: PdirSemantic, semanticDigest: string): void {
  const confirmation = pdir.document.semanticConfirmation
  if (confirmation === undefined) return
  if (!/^figure_review@[0-9a-f]{64}$/.test(confirmation.approvalReceiptRef)) {
    throw new FigureArtifactError(
      'unsupported-shape',
      `semanticConfirmation.approvalReceiptRef 必须是 figure_review@<64 位摘要>：${confirmation.approvalReceiptRef}`,
    )
  }
  if (confirmation.semanticDigest !== semanticDigest) {
    throw new FigureArtifactError(
      'digest-mismatch',
      `semanticConfirmation 绑定 ${confirmation.semanticDigest}，当前 PDIR 为 ${semanticDigest}；审批已过期`,
    )
  }
}

/**
 * 从案件 PDIR 取指定图节点。
 * @param pdir - 案件级 PDIR-S。
 * @param figureId - 附图 id。
 * @returns 图节点。
 * @throws FigureArtifactError 图不存在时。
 */
function requirePdirFigure(pdir: PdirSemantic, figureId: FigureId): PdirFigure {
  const figure = pdir.figures.find(candidate => candidate.id === figureId)
  if (figure === undefined) {
    throw new FigureArtifactError('unsupported-shape', `PDIR 中没有附图 ${figureId}`)
  }
  return figure
}

/**
 * 校验一枚摘要是 64 位小写十六进制。
 * @param value - 待校验摘要。
 * @param field - 字段名，用于错误消息。
 * @throws FigureArtifactError 格式不符。
 */
function assertV2Sha256(value: string, field: string): void {
  if (!/^[0-9a-f]{64}$/.test(value)) {
    throw new FigureArtifactError('unsupported-shape', `${field} 必须是 64 位小写十六进制 SHA-256`)
  }
}

/**
 * 校验交付链中已给出的哈希。
 * @param chain - 交付链。
 * @throws FigureArtifactError 任一哈希格式不符。
 */
function assertChain(chain: DrawingArtifactChain): void {
  assertV2Sha256(chain.checkedSvgSha256, 'chain.checkedSvgSha256')
  assertV2Sha256(chain.deliveredSvgSha256, 'chain.deliveredSvgSha256')
  for (const field of ['sheetSvgSha256', 'rasterSha256', 'pdfSha256', 'docxSha256', 'deliveryManifestSha256'] as const) {
    const value = chain[field]
    if (value !== undefined) assertV2Sha256(value, `chain.${field}`)
  }
}

/**
 * 校验来源引用的完整摘要。
 * @param source - 来源引用。
 * @param field - 字段名，用于错误消息。
 * @throws FigureArtifactError 摘要格式不符。
 */
function assertSourceRef(source: SourceContentRef, field: string): void {
  assertV2Sha256(source.sha256, `${field}.sha256`)
}

/**
 * 比较存盘摘要与重算值。
 * @param stored - artifact 中的摘要。
 * @param recomputed - 由内容重算的摘要。
 * @param field - 摘要字段名。
 * @throws FigureArtifactError 两者不一致。
 */
function assertDigestMatch(stored: string, recomputed: string, field: string): void {
  if (stored !== recomputed) {
    throw new FigureArtifactError('digest-mismatch', `${field} 与内容重算值不一致`)
  }
}

/**
 * 校验摘要字段是 64 位小写十六进制。
 * @param value - 待校验字符串。
 * @param field - 字段名，用于错误消息。
 * @throws LegacyArtifactError 格式不符。
 */
function assertInputSha256(value: string, field: string): void {
  if (!/^[0-9a-f]{64}$/.test(value)) {
    throw new LegacyArtifactError('shape-invalid', `${field} 必须是 64 位小写十六进制 SHA-256`)
  }
}
