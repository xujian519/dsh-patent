/**
 * 最终交付核验：沿验收引用重读 artifact，再把成品旁边的交付记录与实际 DOCX 对照。
 *
 * 这一层不信任交付记录本身：记录只是待核对的声明。验收引用、artifact 摘要、源图
 * 摘要、整份 DOCX 与每一项内嵌媒体都要重新计算；任一级不一致即报告，`error`
 * 门禁下直接拒绝。
 * @module @deepseek-ai/dsh-patent-filing/filing/delivery-verification
 */

import { basename, dirname, join } from 'node:path'
import {
  artifactRef,
  figureAcceptanceEvidenceGrade,
  FigureCapabilityError,
  sha256Hex,
  type FigureEvidenceGrade,
  type FigureCapabilityProviders,
  type VersionedDrawingArtifact,
} from '@deepseek-ai/dsh-patent-core'
import type { FigureAcceptanceRecord, FigureVerificationResult } from '@deepseek-ai/dsh-patent-core'
import { PatentFilingError } from '../types.ts'
import type {
  FigureDeliveryIssue,
  FigureDeliveryVerification,
  FigureEvidenceGate,
} from '../types.ts'
import { resolveCaseDir } from './case-dir.ts'
import { aggregateEvidenceChecks, approvalIssue, deliveryExpectation } from './figure-evidence.ts'
import {
  figureDeliveryManifestPath,
  readFigureDeliveryManifestWithText,
  type FigureDeliveryManifest,
  type FigureDeliveryManifestV1,
} from './delivery-manifest.ts'
import { hashFileBounded } from './bounded-read.ts'
import { readDocxDelivery, type DocxDelivery } from './docx-media.ts'
import { validateDocxFigures } from './docx-figures.ts'
import { expectationsFromManifest } from './document-expectations.ts'
import { sameImagePixels } from './image-digest.ts'

/** Maximum size of the delivered PDF that is hashed for verification (64 MiB). */
const MAX_DELIVERY_PDF_BYTES = 64 * 1024 * 1024

/** 最终交付核验的输入。 */
export type FigureDeliveryVerificationInput = {
  /** 待核验的成品 .docx。 */
  readonly docxPath: string
  /** `figure_acceptance@<64 位摘要>`；只接受内容寻址存储中的验收文件。 */
  readonly acceptanceRef: string
  /** `build_patent_filing` 返回的交付引用；给出时必须与当前文件组合重算的引用一致。 */
  readonly expectedDeliveryRef?: string | undefined
  /** 案号；与工作根一起定位案卷目录。 */
  readonly caseId?: string | undefined
  /** 验收文件含多图记录时选定图号。 */
  readonly figureNumber?: number | undefined
  /** 工作目录，用于解析案卷目录。 */
  readonly cwd: string
  /** `workbenchCaseRoot`。 */
  readonly workRoot?: string | undefined
  /** 是否允许案号携带路径形式；缺省 false。 */
  readonly allowCasePath?: boolean | undefined
  /** 门禁档位；`error` 下任一级不一致都抛错。 */
  readonly gate: FigureEvidenceGate
  /** 按需读取能力提供方；缺省表示部署未发布。 */
  readonly figureCapabilities?: (() => FigureCapabilityProviders | undefined) | undefined
  /** 多图聚合时由外层统一执行正文文档级核对；单图调用保持缺省。 */
  readonly skipDocumentFigures?: boolean | undefined
}

/** 门禁关闭时的固定结论。 */
function offGateVerification(acceptanceRef: string): FigureDeliveryVerification {
  return {
    status: 'not_assessed',
    acceptanceRef,
    issues: [{ code: 'not-assessed', message: '附图证据门禁已关闭，未核验交付记录' }],
  }
}

/**
 * 从 v1 或 v2 交付记录中取出一张图的单图视图。
 * @param manifest - 已读取的交付记录。
 * @param figureNumber - 目标图号；缺省取第一张。
 * @returns 单图视图；记录没有该图号时 undefined。
 */
function selectDeliveryBinding(
  manifest: FigureDeliveryManifest,
  figureNumber: number | undefined,
): FigureDeliveryManifestV1 | undefined {
  if (manifest.version === 1) {
    if (figureNumber !== undefined && figureNumber !== manifest.figureNumber) return undefined
    return manifest
  }
  const entry = figureNumber === undefined
    ? manifest.figures[0]
    : manifest.figures.find(figure => figure.figureNumber === figureNumber)
  if (entry === undefined) return undefined
  return {
    version: 1,
    caseId: manifest.caseId,
    ...entry,
    docxSha256: manifest.docxSha256,
    ...(manifest.pdfSha256 === undefined ? {} : { pdfSha256: manifest.pdfSha256 }),
    media: manifest.media,
    generatedBy: manifest.generatedBy,
  }
}

/**
 * 核验最终交付路径。
 * @param input - 成品、验收引用、案卷解析与门禁。
 * @param signal - 调用方取消信号。
 * @returns 三态结论与逐条问题。
 * @throws PatentFilingError 门禁为 `error` 且存在阻断问题时。
 */
export async function verifyFigureDelivery(
  input: FigureDeliveryVerificationInput,
  signal: AbortSignal,
): Promise<FigureDeliveryVerification> {
  if (input.gate === 'off') return offGateVerification(input.acceptanceRef)
  const issues: FigureDeliveryIssue[] = []
  const caseDir = resolveCaseDir({ caseId: input.caseId }, input.workRoot, input.cwd, input.allowCasePath === true)
  let artifactRef: string | undefined
  let evidenceGrade: FigureEvidenceGrade | undefined
  let docxSha256: string | undefined
  let mediaCount: number | undefined
  let deliveryArtifactRef: string | undefined
  let deliveryManifestSha256: string | undefined
  let pdfSha256: string | undefined
  if (caseDir === undefined) {
    issues.push({
      code: 'invalid-input',
      message: '给出 acceptance_ref 时必须能解析案卷目录：请传 case_id 并配置 workbenchCaseRoot，或在案卷目录内调用',
    })
  } else {
    const providers = input.figureCapabilities?.()
    if (providers === undefined) {
      issues.push({
        code: 'setup_required',
        message: `部署未发布 patentFigureCapabilities，验收 ${input.acceptanceRef} 无法复核交付路径`,
      })
    } else {
      signal.throwIfAborted()
      let read
      try {
        read = await providers.artifacts.read({
          caseDir,
          acceptanceRef: input.acceptanceRef,
          ...(input.figureNumber === undefined ? {} : { figureNumber: input.figureNumber }),
        })
      } catch (error) {
        issues.push({ code: capabilityCode(error, 'artifact-unreadable'), message: reasonOf(error) })
      }
      if (read !== undefined) {
        artifactRef = read.artifactRef
        const declaredGrade = figureAcceptanceEvidenceGrade(read.record)
        const grade = declaredGrade ?? 'pdir'
        if (declaredGrade !== undefined) evidenceGrade = declaredGrade
        const loaded = await loadManifest(input.docxPath, issues, signal)
        const binding = loaded === undefined ? undefined : selectDeliveryBinding(loaded.manifest, input.figureNumber)
        if (loaded !== undefined && binding === undefined) {
          // v1 记录图号固定、v2 记录至少一张图，寻不到绑定必然带显式图号。
          issues.push({
            code: 'reference-mismatch',
            message: `交付记录没有图号 ${String(input.figureNumber)} 的绑定`,
          })
        }
        if (loaded !== undefined && binding !== undefined) {
          const { text } = loaded
          compareManifest(binding, read.artifact, read.artifactRef, issues)
          const recorded = previewDelivery({
            artifact: read.artifact,
            docxSha256: binding.docxSha256,
            manifestText: text,
            ...(binding.pdfSha256 === undefined ? {} : { pdfSha256: binding.pdfSha256 }),
            ...(input.expectedDeliveryRef === undefined ? {} : { expectedDeliveryRef: input.expectedDeliveryRef }),
            requireExpectedRef: input.gate === 'error',
          }, issues)
          if (recorded !== undefined) {
            deliveryArtifactRef = recorded.artifactRef
            deliveryManifestSha256 = recorded.manifestSha256
            pdfSha256 = recorded.pdfSha256
          }
          if (binding.pdfSha256 !== undefined) {
            await comparePdf(input.docxPath, binding.pdfSha256, issues, signal)
          }
        }
        const delivery = await loadDelivery(input.docxPath, issues, signal)
        if (delivery !== undefined) {
          docxSha256 = delivery.docxSha256
          mediaCount = delivery.media.length
          if (loaded !== undefined && binding !== undefined) compareDelivery(binding, delivery, issues)
          if (loaded !== undefined && input.skipDocumentFigures !== true) {
            issues.push(...documentFigureDeliveryIssues(loaded.manifest, delivery))
          }
        }
        let verified: FigureVerificationResult | undefined
        try {
          verified = await providers.verification.verify({
            caseDir,
            artifact: read.artifact,
            record: read.record,
          })
        } catch (error) {
          issues.push({ code: 'figure_verification_failed', message: reasonOf(error) })
        }
        if (verified !== undefined) {
          if (!verified.consistent) {
            issues.push({ code: 'content-mismatch', message: '按 artifactRef 重算的检查与验收记录不一致' })
          }
          for (const issue of verified.issues) {
            issues.push({ code: issue.code, message: `${issue.check}: ${issue.message}` })
          }
          const aggregate = aggregateEvidenceChecks(verified.checks, grade)
          if (declaredGrade === undefined && aggregate === 'passed'
            && verified.consistent && verified.issues.length === 0) {
            evidenceGrade = 'pdir'
          }
          if (aggregate === 'not_assessed' && !issues.some(issue => issue.code === 'not-assessed')) {
            issues.push({ code: 'not-assessed', message: '存在未评估的检查，不能作为正式交付依据' })
          }
          if ((grade === 'basic' || grade === 'draft') && aggregate === 'failed'
            && !issues.some(issue => issue.code === 'check-failed')) {
            issues.push({ code: 'check-failed', message: '基础图证据检查未通过，不能作为交付依据' })
          }
          await appendManualReviewIssues({
            providers,
            caseDir,
            artifact: read.artifact,
            record: read.record,
            issues,
          })
        }
      }
    }
  }
  const blocking = input.gate === 'error' ? issues : issues.filter(issue => issue.code !== 'not-assessed')
  const first = blocking[0]
  if (input.gate === 'error' && first !== undefined) {
    throw new PatentFilingError(
      `附图交付未通过核验：${blocking.map(issue => issue.message).join('；')}`,
      first.code,
    )
  }
  const status = blocking.length > 0
    ? 'mismatch'
    : issues.length === 0 ? 'verified' : 'not_assessed'
  return {
    status,
    acceptanceRef: input.acceptanceRef,
    ...(evidenceGrade === undefined ? {} : { evidenceGrade }),
    ...(artifactRef === undefined ? {} : { artifactRef }),
    ...(docxSha256 === undefined ? {} : { docxSha256 }),
    ...(mediaCount === undefined ? {} : { mediaCount }),
    ...(deliveryArtifactRef === undefined ? {} : { deliveryArtifactRef }),
    ...(deliveryManifestSha256 === undefined ? {} : { deliveryManifestSha256 }),
    ...(pdfSha256 === undefined ? {} : { pdfSha256 }),
    issues,
  }
}
/**
 * 把人工复核状态归入交付核验事项：`approved` 必须带可校验的审批信封，
 * `pending` 记未评估，`rejected` 直接记审批失败。记录本身不是权威，只作待核声明。
 * @param input - 能力提供方、案卷目录、artifact、验收记录与问题列表。
 */
async function appendManualReviewIssues(input: {
  readonly providers: FigureCapabilityProviders
  readonly caseDir: string
  readonly artifact: VersionedDrawingArtifact
  readonly record: FigureAcceptanceRecord
  readonly issues: FigureDeliveryIssue[]
}): Promise<void> {
  const review = input.record.manualReview
  if (review.status === 'approved') {
    const receiptRef = review.approvalReceiptRef
    if (receiptRef === undefined) {
      input.issues.push({
        code: 'content-mismatch',
        message: 'manual-review: 人工复核标记为 approved，但验收记录没有 approvalReceiptRef',
      })
      return
    }
    try {
      await input.providers.approvals.verify({
        caseDir: input.caseDir,
        receiptRef,
        caseId: input.artifact.caseId,
        expected: deliveryExpectation(input.artifact),
      })
    } catch (error) {
      const issue = approvalIssue(error)
      input.issues.push({ code: issue.code, message: `${issue.check}: ${issue.message}` })
    }
    return
  }
  if (review.status === 'pending') {
    input.issues.push({ code: 'not-assessed', message: 'manual-review: 人工复核尚未完成' })
    return
  }
  input.issues.push({ code: 'approval-rejected', message: 'manual-review: 人工复核结论为 rejected' })
}

/**
 * 读取交付记录；失败时记一条问题并继续核验实际 DOCX。
 * @param docxPath - 成品路径，用于派生记录路径。
 * @param issues - 收集问题的列表。
 * @param signal - 调用方取消信号。
 * @returns 记录；读取失败时为 undefined。
 */
async function loadManifest(
  docxPath: string,
  issues: FigureDeliveryIssue[],
  signal: AbortSignal,
): Promise<{ readonly manifest: FigureDeliveryManifest; readonly text: string } | undefined> {
  try {
    return await readFigureDeliveryManifestWithText(figureDeliveryManifestPath(docxPath), signal)
  } catch (error) {
    signal.throwIfAborted()
    issues.push({
      code: manifestFailureCode(error),
      message: reasonOf(error),
    })
    return undefined
  }
}

/**
 * 预览追加交付链后的内容寻址引用；不写入存储。
 * @param request - artifact、DOCX 摘要、交付记录正文与可选 PDF 摘要。
 * @param issues - 收集问题的列表。
 * @returns 预览结果；交付链冲突时为 undefined。
 */
function previewDelivery(
  request: {
    readonly artifact: VersionedDrawingArtifact
    readonly docxSha256: string
    readonly manifestText: string
    readonly pdfSha256?: string
    readonly expectedDeliveryRef?: string
    /** 正式门禁下必须给出 build 返回的交付引用。 */
    readonly requireExpectedRef: boolean
  },
  issues: FigureDeliveryIssue[],
): {
  readonly artifactRef: string
  readonly manifestSha256: string
  readonly pdfSha256?: string
} | undefined {
  const manifestSha256 = sha256Hex(request.manifestText)
  const additions = {
    docxSha256: request.docxSha256,
    deliveryManifestSha256: manifestSha256,
    ...(request.pdfSha256 === undefined ? {} : { pdfSha256: request.pdfSha256 }),
  } as const
  const chain = { ...request.artifact.chain }
  for (const [field, value] of Object.entries(additions)) {
    const existing = chain[field as keyof typeof chain]
    if (existing !== undefined && existing !== value) {
      issues.push({
        code: 'content-mismatch',
        message: `artifact 的交付链 ${field} 已是 ${existing}，与当前交付记录 ${value} 不一致`,
      })
      return undefined
    }
  }
  const computed = artifactRef({ ...request.artifact, chain: { ...chain, ...additions } })
  if (request.expectedDeliveryRef === undefined) {
    if (request.requireExpectedRef) {
      issues.push({
        code: 'reference-missing',
        message: '正式核验必须给出 build_patent_filing 返回的 figure_delivery_ref；否则无法区分成文时的交付链与事后重写的 DOCX/记录/PDF 组合',
      })
    }
  } else if (computed !== request.expectedDeliveryRef) {
    issues.push({
      code: 'reference-mismatch',
      message: `当前 DOCX、交付记录与 PDF 组合重算的交付引用 ${computed} 与成文返回的 ${request.expectedDeliveryRef} 不一致`,
    })
    return undefined
  }
  return {
    artifactRef: computed,
    manifestSha256,
    ...(request.pdfSha256 === undefined ? {} : { pdfSha256: request.pdfSha256 }),
  }
}

/**
 * 核对同时交付的 PDF：与 DOCX 同目录、同文件名主干。
 * @param docxPath - 成品 DOCX 路径。
 * @param expected - 交付记录声明的 PDF 摘要。
 * @param issues - 收集问题的列表。
 * @param signal - 调用方取消信号。
 */
async function comparePdf(
  docxPath: string,
  expected: string,
  issues: FigureDeliveryIssue[],
  signal: AbortSignal,
): Promise<void> {
  const name = basename(docxPath)
  const stem = name.toLowerCase().endsWith('.docx') ? name.slice(0, -5) : name
  const pdfPath = join(dirname(docxPath), `${stem}.pdf`)
  let actual: string
  try {
    actual = (await hashFileBounded(pdfPath, MAX_DELIVERY_PDF_BYTES, signal)).sha256
  } catch (error) {
    signal.throwIfAborted()
    issues.push({
      code: 'filing_pdf_unreadable',
      message: `交付记录声明了 PDF ${expected}，但同目录 PDF 不可读：${pdfPath}：${reasonOf(error)}`,
    })
    return
  }
  if (actual !== expected) {
    issues.push({
      code: 'content-mismatch',
      message: `PDF 的 sha256 ${actual} 与交付记录 ${expected} 不一致`,
    })
  }
}

/**
 * 取交付记录读取失败的问题码。
 * @param error - 读取或解析抛出的异常。
 * @returns `PatentFilingError` 的稳定码；其余异常归入记录不可读。
 */
function manifestFailureCode(error: unknown): string {
  /* v8 ignore if -- 读取与解析都把失败包成 PatentFilingError；其余值是防御性归码。 */
  if (error instanceof PatentFilingError) return error.code
  /* v8 ignore next -- 同上：非 PatentFilingError 不会到达这里。 */
  return 'filing_delivery_manifest_unreadable'
}

/**
 * 读回实际 DOCX；失败时记一条问题并继续。
 * @param docxPath - 成品路径。
 * @param issues - 收集问题的列表。
 * @param signal - 调用方取消信号。
 * @returns 读回结果；失败时为 undefined。
 */
async function loadDelivery(
  docxPath: string,
  issues: FigureDeliveryIssue[],
  signal: AbortSignal,
): Promise<DocxDelivery | undefined> {
  try {
    return await readDocxDelivery(docxPath, signal)
  } catch (error) {
    signal.throwIfAborted()
    issues.push({ code: 'filing_docx_unreadable', message: reasonOf(error) })
    return undefined
  }
}

/**
 * 按交付记录核对成品 DOCX 的正文附图结构：图序、摘要指定、替换、重图、
 * 缺图、显示尺寸漂移与页内裁切。旧记录缺少摘要指定或落版位置时返回未评估。
 * @param manifest - 完整交付记录。
 * @param delivery - 写盘后读回的实际文件。
 * @returns 正文附图问题；空数组表示全部核对项一致。
 */
export function documentFigureDeliveryIssues(
  manifest: FigureDeliveryManifest,
  delivery: DocxDelivery,
): FigureDeliveryIssue[] {
  const expectations = expectationsFromManifest(manifest)
  if (expectations === undefined) {
    return [{
      code: 'not-assessed',
      message: '交付记录缺少摘要附图号或正文落版位置期望，无法复核成品 DOCX 的图序、摘要指定与显示尺寸',
    }]
  }
  return validateDocxFigures(delivery, expectations).map(issue => ({
    code: issue.code,
    message: issue.message,
  }))
}

/**
 * 对照交付记录与当前 artifact。
 * @param manifest - 成文时的交付记录。
 * @param artifact - 当前验收引用指向的 artifact。
 * @param artifactRef - 当前 artifact 的完整引用。
 * @param issues - 收集问题的列表。
 */
function compareManifest(
  manifest: FigureDeliveryManifestV1,
  artifact: VersionedDrawingArtifact,
  artifactRef: string,
  issues: FigureDeliveryIssue[],
): void {
  if (manifest.caseId !== artifact.caseId) {
    issues.push({ code: 'case-mismatch', message: `交付记录的案号 ${manifest.caseId} 与 artifact ${artifact.caseId} 不一致` })
  }
  if (manifest.figureNumber !== artifact.figureNumber) {
    issues.push({
      code: 'reference-mismatch',
      message: `交付记录的图号 ${String(manifest.figureNumber)} 与 artifact ${String(artifact.figureNumber)} 不一致`,
    })
  }
  if (manifest.artifactRef !== artifactRef) {
    issues.push({ code: 'reference-mismatch', message: `交付记录的 artifact ${manifest.artifactRef} 与当前验收引用的 ${artifactRef} 不一致` })
  }
  if (manifest.artifactDigest !== artifact.digests.artifactDigest) {
    issues.push({ code: 'digest-mismatch', message: '交付记录的 artifactDigest 与 artifact 不符' })
  }
  if (manifest.sourceFigureKind === 'svg') {
    const known = [artifact.chain.deliveredSvgSha256, artifact.chain.checkedSvgSha256]
    if (!known.includes(manifest.sourceFigureSha256)) {
      issues.push({ code: 'content-mismatch', message: `交付记录的源图摘要 ${manifest.sourceFigureSha256} 与 artifact 的 SVG 摘要不符` })
    }
    return
  }
  const raster = artifact.chain.rasterSha256
  if (raster === undefined) {
    issues.push({ code: 'not-assessed', message: 'artifact 未记录 rasterSha256，无法核对交付记录的源位图' })
  } else if (raster !== manifest.sourceFigureSha256) {
    issues.push({ code: 'content-mismatch', message: `交付记录的源图摘要 ${manifest.sourceFigureSha256} 与 artifact 的位图摘要 ${raster} 不符` })
  }
}

/**
 * 对照交付记录与实际 DOCX 字节。
 * @param manifest - 成文时的交付记录。
 * @param delivery - 写盘后读回的实际文件。
 * @param issues - 收集问题的列表。
 */
function compareDelivery(
  manifest: FigureDeliveryManifestV1,
  delivery: DocxDelivery,
  issues: FigureDeliveryIssue[],
): void {
  if (manifest.docxSha256 !== delivery.docxSha256) {
    issues.push({ code: 'content-mismatch', message: `DOCX 的 sha256 ${delivery.docxSha256} 与交付记录 ${manifest.docxSha256} 不一致` })
  }
  const sameMedia = manifest.media.length === delivery.media.length
    && manifest.media.every((entry, index) => {
      const actual = delivery.media[index]
      return actual !== undefined && entry.name === actual.name && entry.sha256 === actual.sha256
    })
  if (!sameMedia) {
    issues.push({ code: 'content-mismatch', message: 'DOCX 的内嵌媒体与交付记录不一致' })
  }
  const preparedImage = manifest.preparedImage
  const preparedInMedia = delivery.media.some(entry => entry.sha256 === manifest.preparedRasterSha256)
    || (preparedImage !== undefined
      && delivery.mediaImages.some(entry => sameImagePixels(preparedImage, entry.image)))
  if (!preparedInMedia) {
    issues.push({ code: 'content-mismatch', message: '交付记录中的入文位图不在 DOCX 内嵌媒体中' })
  }
}

/** 把能力错误映射为稳定问题码。 */
function capabilityCode(error: unknown, fallback: string): string {
  return error instanceof FigureCapabilityError ? error.code : fallback
}

/** 取异常的可读原因。 */
function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
