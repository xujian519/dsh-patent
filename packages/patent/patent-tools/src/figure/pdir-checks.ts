/**
 * v2 PDIR artifact 的五项检查重算。
 *
 * 验收写盘与成文复核共用本模块，确保两条路径对同一 artifact 得到逐字节一致的
 * 检查结果。只读取 artifact 已绑定的来源；读不到的证据按各自检查记
 * `not_assessed` 或 `failed`，不从验收记录借用结论。
 * @module @deepseek-ai/dsh-patent-tools/figure/pdir-checks
 */

import { readFile } from 'node:fs/promises'
import {
  assertDrawingArtifact,
  FigureArtifactError,
  FigureCapabilityError,
  sha256Hex,
} from '@deepseek-ai/dsh-patent-core'
import { resolveConfinedPath } from '@deepseek-ai/dsh-patent-core-host'
import type {
  ApprovalReceiptVerifier,
  DrawingArtifact,
  FigureChecks,
  SourceContentRef,
  VersionedDrawingArtifact,
} from '@deepseek-ai/dsh-patent-core'
import { getArtifact } from '@deepseek-ai/dsh-patent-workflow/artifacts'
import { notAssessedCheckReport } from './acceptance.ts'
import { buildAnalysisComparison, buildAnnotationCheck } from './annotation-check.ts'
import { assertDrawingArtifactV2, fontDigestState } from './artifact.ts'
import { buildEvidenceCheck, listEvidenceObjects } from './evidence/check.ts'
import type { SourceContentReader } from './evidence/source-integrity.ts'
import {
  assertGeometryMatchesPdir,
  parsePdirGeometryJson,
  PdirGeometryError,
} from './pdir/geometry.ts'
import { checkFigureRendering, renderCheckReport } from './render-check.ts'
import { clearanceMmForDrawingType } from './render-check-findings.ts'

/** 内容寻址存储中的 artifact 引用；其余引用按案卷内文件读取。 */
const STORE_REF_PATTERN = /^drawing_artifact@[0-9a-f]{64}$/

/** 读取 artifact 引用来源正文的回调；返回 undefined 表示来源不可读。 */
export type FigureSourceReader = (ref: string, source: SourceContentRef) => Promise<string | undefined>

/** v2 检查重算的输入。 */
export type PdirFigureChecksInput = {
  /** 案件根目录；来源正文从这里读取。 */
  readonly caseDir: string
  /** 已解析的 v2 artifact。 */
  readonly artifact: DrawingArtifact
  /** 已读取的 SVG 正文；给出时必须与交付链哈希一致。 */
  readonly svgText?: string
  /** 渲染复核判据；验收写盘与成文复核必须使用同一组值。 */
  readonly renderOptions?: {
    readonly minFontMm?: number
    readonly textClearanceMm?: number
  }
  /**
   * 审批校验能力；给出且 artifact 带 `semanticConfirmation` 时校验 receipt。
   * 缺省时证据检查保持 `not_assessed`，正式门禁据此拒绝。
   */
  readonly approvals?: ApprovalReceiptVerifier
  /**
   * 可选来源正文读取器；同时收到逻辑 ref 与包含声明摘要的完整来源引用。
   * 受管读取器用已核验的案件包修订提供内存来源，缺省时从 `caseDir` 的旧目录布局读取；
   * 返回 `undefined` 表示来源不可读。
   */
  readonly readSource?: FigureSourceReader
}

/**
 * 重算 v2 artifact 的五项检查。
 * @param input - 案件目录、artifact、可选 SVG 与渲染判据。
 * @returns 五项检查。
 * @throws FigureCapabilityError artifact 摘要、来源引用或 PDIR-G 不成立。
 */
export async function buildPdirFigureChecks(input: PdirFigureChecksInput): Promise<FigureChecks> {
  const artifact = requirePdirArtifact(input.artifact)
  const sources = await readPdirSources(input.caseDir, artifact, input.readSource)
  const read: SourceContentReader = source => sources.get(source.ref)
  const confirmation = await verifiedSemanticConfirmation(input)
  const evidenceCheck = await buildEvidenceCheck({
    pdir: artifact.pdir,
    read,
    ...(confirmation === undefined
      ? {}
      : {
        assessSemantics: () => Promise.resolve({
          semanticSupport: 'approved' as const,
          approvalReceiptRef: confirmation.approvalReceiptRef,
        }),
      }),
  })
  const geometry = readPdirGeometry(artifact, sources)
  const renderSource = input.svgText === undefined
    ? findCheckedSvg(artifact, sources)
    : checkedSvgText(artifact, input.svgText, sources)
  return {
    renderCheck: renderSource === undefined
      ? notAssessedCheckReport('render-check', 'artifact 的 supportingEvidence 没有与交付链哈希一致的 SVG，无法重算渲染检查。')
      : renderCheckReport(checkFigureRendering(renderSource, {
        ...(input.renderOptions?.minFontMm === undefined ? {} : { minFontMm: input.renderOptions.minFontMm }),
        textClearanceMm: input.renderOptions?.textClearanceMm
          ?? clearanceMmForDrawingType(artifact.typeRef.id),
      })),
    annotationCheck: geometry === undefined
      ? notAssessedCheckReport('annotation-check', 'artifact 没有可读的 geometryContent（PDIR-G），无法重算标注几何。')
      : buildAnnotationCheck({ pdir: artifact.pdir, figureId: artifact.figureId, geometry }),
    analysisComparison: geometry === undefined
      ? notAssessedCheckReport('analysis-comparison', 'artifact 没有可读的 geometryContent（PDIR-G），无法比对图面标号。')
      : buildAnalysisComparison({ pdir: artifact.pdir, figureId: artifact.figureId, geometry }),
    reproducibilityCheck: pdirReproducibilityCheck(artifact),
    evidenceCheck,
  }
}

/**
 * 读取 v2 artifact 中与交付链哈希一致的 SVG 正文。
 * @param caseDir - 案件根目录。
 * @param artifact - v2 artifact。
 * @param readSource - 可选的受管来源读取器；给出时绕过案卷目录读取对象。
 * @returns SVG 正文；来源不可读或哈希不一致时 undefined。
 */
export async function readPdirCheckedSvg(
  caseDir: string,
  artifact: DrawingArtifact,
  readSource?: FigureSourceReader,
): Promise<string | undefined> {
  const sources = await readPdirSources(caseDir, artifact, readSource)
  return findCheckedSvg(artifact, sources)
}

/**
 * 校验 artifact 的语义确认 receipt。
 *
 * 只有审批提供方确认 receipt 的签发方、案件与 `caseSemanticDigest` 后，逐条证据
 * 才能记为 `approved`；没有提供方时保持 `not_assessed`，不把 artifact 里的
 * `approvalReceiptRef` 当成已校验结论。
 * @param input - 案件、artifact 与可选审批提供方。
 * @returns 已校验的确认；artifact 没有确认或没有提供方时 undefined。
 * @throws FigureCapabilityError receipt 不可读、签发方不受信或摘要不符时。
 */
async function verifiedSemanticConfirmation(
  input: PdirFigureChecksInput,
): Promise<{ readonly approvalReceiptRef: string } | undefined> {
  const confirmation = input.artifact.pdir.document.semanticConfirmation
  if (confirmation === undefined || input.approvals === undefined) return undefined
  await input.approvals.verify({
    caseDir: input.caseDir,
    receiptRef: confirmation.approvalReceiptRef,
    caseId: input.artifact.caseId,
    expected: {
      scope: 'figure-semantic',
      semanticDigest: input.artifact.digests.caseSemanticDigest,
    },
  })
  return { approvalReceiptRef: confirmation.approvalReceiptRef }
}

/**
 * 确认请求携带的是 v2 artifact，并把制品错误归入能力错误。
 * @param artifact - 待复核制品。
 * @returns 已校验的 v2 artifact。
 * @throws FigureCapabilityError 摘要、身份或版本不成立。
 */
function requirePdirArtifact(artifact: VersionedDrawingArtifact): DrawingArtifact {
  try {
    // 先做纯形状校验，避免形状错误在后续字段访问中变成 TypeError。
    assertDrawingArtifact(artifact)
    assertDrawingArtifactV2(artifact)
  } catch (error) {
    /* v8 ignore next 2 -- 两个校验器只抛 FigureArtifactError；其余异常是运行时缺陷，原样上抛。 */
    if (!(error instanceof FigureArtifactError)) throw error
    throw new FigureCapabilityError('content-mismatch', `PDIR artifact 校验失败：${error.message}`)
  }
  return artifact
}

/**
 * 读取 artifact 与 PDIR 证据引用的全部来源正文。
 *
 * 读不到或越界的来源不进入映射，让来源完整性按 `failed` 报告；这里不把 I/O
 * 失败折成制品不可读，否则无法区分“缺件”和“引用被篡改”。
 * @param caseDir - 案件根目录。
 * @param artifact - v2 artifact。
 * @returns 按 `ref` 索引的正文。
 */
async function readPdirSources(
  caseDir: string,
  artifact: DrawingArtifact,
  readSource?: FigureSourceReader,
): Promise<ReadonlyMap<string, string>> {
  const refs = new Map<string, SourceContentRef>()
  const add = (source: SourceContentRef): void => {
    refs.set(source.ref, source)
  }
  artifact.supportingEvidence.forEach(add)
  if (artifact.geometryContent !== undefined) add(artifact.geometryContent)
  for (const entry of listEvidenceObjects(artifact.pdir)) {
    entry.evidence.forEach((evidence) => { add(evidence.sourceContent) })
  }
  const entries = await Promise.all([...refs.values()].map(async (source) => {
    const text = readSource === undefined ? await tryReadSource(caseDir, source.ref) : await readSource(source.ref, source)
    return [source.ref, text] as const
  }))
  return new Map(entries.filter((entry): entry is readonly [string, string] => entry[1] !== undefined))
}

/**
 * 读取一条来源正文；不可读时返回 undefined。
 * @param caseDir - 案件根目录。
 * @param ref - 内容寻址引用或案卷内相对路径。
 * @returns 正文或 undefined。
 */
async function tryReadSource(caseDir: string, ref: string): Promise<string | undefined> {
  if (STORE_REF_PATTERN.test(ref)) {
    try {
      return (await getArtifact(caseDir, ref)).text
    } catch {
      // 缺件或摘要不符由来源完整性记为 failed，不在重算入口抛错。
      return undefined
    }
  }
  try {
    return await readFile(resolveConfinedPath(ref, caseDir, 'sourceContent', message => new Error(message)), 'utf8')
  } catch {
    // 越界路径与缺文件同样交给来源完整性报告。
    return undefined
  }
}

/**
 * 从来源映射中选出与交付链一致的 SVG 正文。
 * @param artifact - v2 artifact。
 * @param sources - 已读取的来源正文。
 * @returns 命中的 SVG；没有时 undefined。
 */
function findCheckedSvg(
  artifact: DrawingArtifact,
  sources: ReadonlyMap<string, string>,
): string | undefined {
  const known = [artifact.chain.checkedSvgSha256, artifact.chain.deliveredSvgSha256]
  for (const source of artifact.supportingEvidence) {
    if (source.mediaType !== 'image/svg+xml') continue
    const text = sources.get(source.ref)
    if (text !== undefined && known.includes(sha256Hex(text))) return text
  }
  return undefined
}

/**
 * 校验调用方给出的 SVG 与交付链一致。
 * @param artifact - v2 artifact。
 * @param text - 调用方已读取的 SVG 正文。
 * @param sources - 已读取的来源正文。
 * @returns 一致的 SVG；不一致或不在 supportingEvidence 中时 undefined。
 */
function checkedSvgText(
  artifact: DrawingArtifact,
  text: string,
  sources: ReadonlyMap<string, string>,
): string | undefined {
  const sha = sha256Hex(text)
  if (sha !== artifact.chain.checkedSvgSha256 && sha !== artifact.chain.deliveredSvgSha256) return undefined
  return artifact.supportingEvidence.some(source =>
    source.mediaType === 'image/svg+xml' && sources.get(source.ref) === text) ? text : undefined
}

/**
 * v2 可复现性检查：PDIR-G 已内容寻址且环境记录实际字体文件时通过。
 *
 * 验收阶段不重跑 Graphviz 布局；它核对的是制品自身是否足以重放：PDIR-G 的正文
 * 摘要与引用一致，环境摘要记录实际字体文件。缺少 PDIR-G 或字体摘要时仍记
 * `not_assessed`，正式门禁据此拒绝。
 * @param artifact - v2 artifact。
 * @returns 可复现性检查报告。
 */
function pdirReproducibilityCheck(artifact: DrawingArtifact): FigureChecks['reproducibilityCheck'] {
  if (artifact.geometryContent === undefined) {
    return notAssessedCheckReport('reproducibility-check', 'artifact 没有内容寻址的 PDIR-G，无法重放几何。')
  }
  if (fontDigestState(artifact.engine) === 'missing') {
    return notAssessedCheckReport('reproducibility-check', '环境未记录实际字体文件摘要，不能承诺字节级可复现。')
  }
  return {
    status: 'passed',
    findings: [],
    assessmentIssues: [],
    summary: '可复现性：PDIR-G 已内容寻址，环境记录实际字体文件；验收阶段未重跑渲染。',
  }
}

/**
 * 读取并校验 artifact 的 PDIR-G。
 * @param artifact - 已校验的 v2 artifact。
 * @param sources - 已读取的来源正文。
 * @returns 已核对引用的 PDIR-G；没有 geometryContent 或正文不可读时 undefined。
 * @throws FigureCapabilityError PDIR-G 形状或引用不成立。
 */
function readPdirGeometry(
  artifact: DrawingArtifact,
  sources: ReadonlyMap<string, string>,
): ReturnType<typeof parsePdirGeometryJson> | undefined {
  if (artifact.geometryContent === undefined) return undefined
  const text = sources.get(artifact.geometryContent.ref)
  if (text === undefined) return undefined
  const actual = sha256Hex(text)
  if (actual !== artifact.geometryContent.sha256) {
    throw new FigureCapabilityError(
      'content-mismatch',
      `PDIR-G 的内容摘要 ${actual} 与声明 ${artifact.geometryContent.sha256} 不符`,
    )
  }
  try {
    const geometry = parsePdirGeometryJson(text)
    assertGeometryMatchesPdir(geometry, artifact.pdir, artifact.figureId)
    return geometry
  } catch (error) {
    /* v8 ignore next 2 -- 两个校验器只抛 PdirGeometryError；其余异常是运行时缺陷，原样上抛。 */
    if (!(error instanceof PdirGeometryError)) throw error
    throw new FigureCapabilityError('content-mismatch', `PDIR-G 校验失败：${error.message}`)
  }
}
