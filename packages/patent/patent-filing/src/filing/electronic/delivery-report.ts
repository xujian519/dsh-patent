/**
 * 电子交付报告：绑定官方标准、转换工具、正式成文 DOCX 与交付记录、案卷包摘要、
 * 逐图映射、官方核对视图与人工结论，并分别给出「正式成文完成」「电子文件核对通过」
 * 「待人工提交」三阶段；只有调用方给出真实回执时才记录已提交。
 * @module @deepseek-ai/dsh-patent-filing/filing/electronic/delivery-report
 */

import { errorMessage } from '@deepseek-ai/dsh-value'
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import type {
  ElectronicDeliveryReport,
  ElectronicDeliveryReportInput,
  ElectronicFilingIssue,
  ElectronicFigureMapping,
} from '../../types.ts'
import {
  figureDeliveryManifestPath,
  readFigureDeliveryManifestWithText,
  type FigureDeliveryManifest,
  type FigureDeliveryManifestV3,
} from '../delivery-manifest.ts'
import { MAX_DOCX_ARCHIVE_BYTES, readDocxFigurePreviews } from '../docx-media.ts'
import { hashFileBounded, BoundedReadTooLargeError } from '../bounded-read.ts'
import { sameImagePixels } from '../image-digest.ts'
import { verifyElectronicFilingPackage } from './compare.ts'
import { ELECTRONIC_FILING_STANDARD } from './standard.ts'

/** 判定为证据不足而非确定不一致的问题码。 */
const UNMEASURED_CODES = new Set([
  'image-content-unmeasured',
  'reference-figure-missing',
  'reference-figure-unmeasured',
  'abstract-figure-designation-unmeasured',
  'verification-view-missing',
  'manual-review-missing',
  'manual-review-pending',
])

/** Maximum size of one official verification view file (64 MiB). */
const MAX_VERIFICATION_VIEW_BYTES = 64 * 1024 * 1024

/** 构造问题。 */
function issue(
  code: string,
  message: string,
  file?: string,
  blocking = true,
): ElectronicFilingIssue {
  return {
    code,
    message,
    blocking,
    ...(file === undefined ? {} : { file }),
  }
}

/** 计算字节 sha256。 */
function sha256Of(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

/** 成品 DOCX 读出的主图参考。 */
interface DocumentReference {
  readonly figureNumber: number
  readonly source: string
  readonly bytes: Uint8Array
  readonly widthMm: number
  readonly heightMm: number
}

/** 判定正式成文阶段与读取 DOCX 参考图。 */
async function inspectFormalDocument(
  input: ElectronicDeliveryReportInput,
  signal?: AbortSignal,
): Promise<{
  issues: ElectronicFilingIssue[]
  docxSha256?: string
  manifest?: FigureDeliveryManifestV3
  manifestSha256?: string
  references: DocumentReference[]
}> {
  const issues: ElectronicFilingIssue[] = []
  const references: DocumentReference[] = []
  let docxSha256: string | undefined
  try {
    docxSha256 = (await hashFileBounded(input.docxPath, MAX_DOCX_ARCHIVE_BYTES, signal)).sha256
  } catch (error) {
    signal?.throwIfAborted()
    issues.push(issue('docx-unreadable', `正式成品 DOCX 不可读：${errorMessage(error)}`, input.docxPath))
    return { issues, references }
  }
  const manifestPath = figureDeliveryManifestPath(input.docxPath)
  let manifest: FigureDeliveryManifest | undefined
  let manifestSha256: string | undefined
  try {
    const loaded = await readFigureDeliveryManifestWithText(manifestPath, signal)
    manifest = loaded.manifest
    manifestSha256 = sha256Of(Buffer.from(loaded.text, 'utf8'))
  } catch (error) {
    signal?.throwIfAborted()
    issues.push(issue('delivery-manifest-unreadable', `成文交付记录不可读：${errorMessage(error)}`, manifestPath))
  }
  if (manifest !== undefined) {
    if (manifest.version !== 3) {
      issues.push(issue('delivery-manifest-version', `电子交付要求 v3 交付记录，实际为 v${String(manifest.version)}`, manifestPath))
    } else {
      if (manifest.deliveryProfile !== 'formal') {
        issues.push(issue('document-not-formal', `正式成文阶段要求 deliveryProfile=formal，实际为 ${manifest.deliveryProfile}`, manifestPath))
      }
      if (manifest.docxSha256 !== docxSha256) {
        issues.push(issue('docx-digest-mismatch', `DOCX 摘要 ${docxSha256} 与交付记录 ${manifest.docxSha256} 不一致`, input.docxPath))
      }
      if (input.expectedDraftDigest !== undefined && manifest.draftDigest !== input.expectedDraftDigest) {
        issues.push(issue(
          'document-draft-digest-mismatch',
          `交付记录草案摘要 ${String(manifest.draftDigest)} 与当前草案投影 ${input.expectedDraftDigest} 不一致`,
          manifestPath,
        ))
      }
      if (!manifest.verification.passed) {
        issues.push(issue('document-verification-failed', `交付记录验收未通过：${manifest.verification.errors.join('；')}`, manifestPath))
      }
    }
  }
  try {
    const previews = await readDocxFigurePreviews(input.docxPath, signal)
    if (manifest?.version === 3 && manifest.placements !== undefined) {
      for (const placement of manifest.placements) {
        if (placement.role !== 'main-page') continue
        const preview = previews.find(item => item.order === placement.order)
        if (preview === undefined) {
          issues.push(issue('docx-figure-missing', `交付记录声明的图${String(placement.figureNumber)}（正文顺序 ${String(placement.order)}）在 DOCX 中未找到`, input.docxPath))
          continue
        }
        const binding = manifest.figures.find(figure => figure.figureNumber === placement.figureNumber)
        /* v8 ignore next 7 -- parseFigureDeliveryManifest 已校验每个 placements 图号都在 figures 中 */
        if (binding === undefined) {
          issues.push(issue(
            'docx-figure-unbound',
            `成品图${String(placement.figureNumber)}在交付记录中没有对应的逐图绑定`,
            manifestPath,
          ))
          continue
        }
        const sameImage = preview.mediaSha256 === binding.preparedRasterSha256
          || (binding.preparedImage !== undefined && sameImagePixels(binding.preparedImage, preview.image))
        if (!sameImage) {
          issues.push(issue(
            'docx-figure-content-mismatch',
            `成品图${String(placement.figureNumber)}的嵌入媒体 ${preview.mediaSha256} 与交付记录的准备位图 ${binding.preparedRasterSha256} 不一致`,
            input.docxPath,
          ))
          continue
        }
        references.push({
          figureNumber: placement.figureNumber,
          source: preview.mediaName,
          bytes: preview.mediaBytes,
          widthMm: preview.widthMm,
          heightMm: preview.heightMm,
        })
      }
      if (manifest.figures.length > 0 && references.length === 0) {
        issues.push(issue('docx-figure-missing', '交付记录声明有附图，但 DOCX 未读出主图参考', input.docxPath))
      }
    } else if (manifest?.version === 3 && manifest.figures.length > 0) {
      issues.push(issue('document-placements-missing', '正式交付记录缺少 placements，无法把成品内嵌图绑定到图号', manifestPath))
    }
  } catch (error) {
    signal?.throwIfAborted()
    issues.push(issue('docx-figures-unreadable', `DOCX 附图参考不可读：${errorMessage(error)}`, input.docxPath))
  }
  return {
    issues,
    docxSha256,
    ...(manifest?.version === 3 ? { manifest } : {}),
    ...(manifestSha256 === undefined ? {} : { manifestSha256 }),
    references,
  }
}

/** 检查官方核对视图并返回摘要绑定。 */
async function inspectVerificationView(
  input: ElectronicDeliveryReportInput,
  issues: ElectronicFilingIssue[],
  signal?: AbortSignal,
): Promise<ElectronicDeliveryReport['verificationView'] | undefined> {
  const view = input.verificationView
  if (view === undefined) {
    issues.push(issue('verification-view-missing', '缺少官方核对视图（XML 检查或预览窗口导出件）'))
    return undefined
  }
  const path = resolve(input.cwd ?? process.cwd(), view.path)
  let digest: { readonly sha256: string; readonly bytes: number }
  try {
    digest = await hashFileBounded(path, MAX_VERIFICATION_VIEW_BYTES, signal)
  } catch (error) {
    signal?.throwIfAborted()
    if (error instanceof BoundedReadTooLargeError) {
      issues.push(issue('verification-view-too-large', `官方核对视图超过 ${String(MAX_VERIFICATION_VIEW_BYTES)} 字节上限：${path}`, path))
    } else {
      issues.push(issue('verification-view-unreadable', `官方核对视图不可读：${errorMessage(error)}`, path))
    }
    return undefined
  }
  if (digest.bytes === 0) {
    issues.push(issue('verification-view-empty', '官方核对视图为空文件', path))
    return undefined
  }
  const sha256 = digest.sha256
  if (view.ref !== undefined && view.ref !== `official_view@${sha256}`) {
    issues.push(issue('verification-view-digest-mismatch', `官方核对视图摘要与引用不一致：实际 official_view@${sha256}`, path))
  }
  return {
    path,
    sha256,
    toolVersion: view.toolVersion,
    kind: view.kind ?? 'official-xml-check',
    ...(view.ref === undefined ? {} : { ref: view.ref }),
  }
}

/** 核对人工结论是否绑定当前案卷包并给出电子核对状态。 */
function evaluateElectronicStage(
  input: ElectronicDeliveryReportInput,
  comparisonStatus: 'passed' | 'failed' | 'not_assessed',
  issuesSoFar: readonly ElectronicFilingIssue[],
  packageDigest: string,
  viewPresent: boolean,
): {
  status: 'passed' | 'failed' | 'not_assessed'
  issues: ElectronicFilingIssue[]
  manualReview?: ElectronicDeliveryReport['manualReview']
} {
  const issues = [...issuesSoFar]
  if (input.expectedPackageDigest !== undefined && input.expectedPackageDigest !== packageDigest) {
    issues.push(issue(
      're-conversion-detected',
      `重新转换产生新案卷包摘要 ${packageDigest}，与期望 ${input.expectedPackageDigest} 不一致；必须重新复核`,
    ))
  }
  const review = input.manualReview
  let manualReview: ElectronicDeliveryReport['manualReview']
  if (review === undefined) {
    issues.push(issue('manual-review-missing', '缺少人工结论'))
  } else {
    const bound = review.packageDigest === packageDigest
    manualReview = { ...review, boundToCurrentPackage: bound }
    if (review.decision === 'pending') {
      issues.push(issue('manual-review-pending', '人工结论仍为待复核'))
    } else if (review.decision === 'rejected') {
      issues.push(issue('manual-review-rejected', `人工结论拒绝：${review.note ?? '未填写说明'}`))
    } else if (!bound) {
      issues.push(issue('manual-review-stale', `人工结论绑定旧案卷包 ${review.packageDigest}，当前为 ${packageDigest}`))
    }
  }
  const hasDefinite = comparisonStatus === 'failed' || issues.some(item => item.blocking && !UNMEASURED_CODES.has(item.code))
  const hasUnmeasured = comparisonStatus === 'not_assessed' || issues.some(item => UNMEASURED_CODES.has(item.code))
  const reviewAccepted = review?.decision === 'accepted' && manualReview?.boundToCurrentPackage === true
  let status: 'passed' | 'failed' | 'not_assessed'
  if (hasDefinite) status = 'failed'
  else if (hasUnmeasured || !viewPresent || !reviewAccepted) status = 'not_assessed'
  else status = 'passed'
  return {
    status,
    issues,
    ...(manualReview === undefined ? {} : { manualReview }),
  }
}

/** 核对提交回执；没有合法回执时保持待人工提交。 */
function evaluateSubmission(
  input: ElectronicDeliveryReportInput,
): {
  stage: ElectronicDeliveryReport['stages']['manualSubmission']
  issue?: ElectronicFilingIssue
} {
  const receipt = input.submissionReceipt
  if (receipt === undefined) {
    return { stage: { label: '待人工提交', status: 'awaiting_manual_submission' } }
  }
  if (receipt.receiptId.trim() === '' || receipt.receivedAt.trim() === '') {
    return {
      stage: { label: '待人工提交', status: 'awaiting_manual_submission' },
      issue: issue('submission-receipt-invalid', '提交回执缺少官方系统回执编号或收到时间，不得记录已提交'),
    }
  }
  return { stage: { label: '待人工提交', status: 'submitted', receipt: { ...receipt } } }
}

/** 核对人工给出的摘要附图图号；与草案不一致或无效时记阻断问题。 */
function evaluateManualAbstractFigure(
  input: ElectronicDeliveryReportInput,
  issues: ElectronicFilingIssue[],
): boolean {
  const attested = input.manualReview?.abstractFigureNumber
  if (attested === undefined) return false
  let expected: number | undefined
  if (input.draft.abstractFigure !== undefined) expected = Number(input.draft.abstractFigure)
  else if (input.draft.figureFiles.length > 0) expected = 1
  if (!Number.isInteger(attested) || attested <= 0) {
    issues.push(issue('manual-abstract-figure-invalid', `人工核对的摘要附图图号 ${String(attested)} 不是正整数`))
    return false
  }
  if (expected === undefined) {
    issues.push(issue('manual-abstract-figure-unexpected', `无附图草案不应人工指定摘要附图，实际指定图${String(attested)}`))
    return false
  }
  if (attested !== expected) {
    issues.push(issue('manual-abstract-figure-mismatch', `人工核对的摘要附图应为图${String(expected)}，实际为图${String(attested)}`))
    return false
  }
  return true
}

/** 把成品参考图信息补进逐图映射。 */
function bindFigureMappings(
  mappings: readonly ElectronicFigureMapping[],
  references: readonly DocumentReference[],
): ElectronicFigureMapping[] {
  return mappings.map((mapping) => {
    const reference = references.find(item => item.figureNumber === mapping.figureNumber)
    if (reference === undefined) return mapping
    return {
      ...mapping,
      docxMediaName: reference.source,
      docxMediaSha256: sha256Of(reference.bytes),
      docxWidthMm: reference.widthMm,
      docxHeightMm: reference.heightMm,
    }
  })
}

/**
 * 生成电子交付报告；不执行任何真实提交。
 * @param input - 草案、成品、案卷包、转换工具、核对视图、人工结论与可选回执。
 * @param signal - 可选的取消信号；读取期间中断。
 * @returns 三阶段状态、摘要绑定、逐图映射与问题列表。
 */
export async function buildElectronicDeliveryReport(
  input: ElectronicDeliveryReportInput,
  signal?: AbortSignal,
): Promise<ElectronicDeliveryReport> {
  const document = await inspectFormalDocument(input, signal)
  const comparison = await verifyElectronicFilingPackage({
    draft: input.draft,
    packagePath: input.packagePath,
    ...(input.cwd === undefined ? {} : { cwd: input.cwd }),
    ...(input.imageComparator === undefined ? {} : { imageComparator: input.imageComparator }),
    referenceImages: [
      ...(input.referenceImages ?? []),
      ...document.references,
    ],
  }, signal)
  const manualIssues: ElectronicFilingIssue[] = []
  const manualAttestationMatches = evaluateManualAbstractFigure(input, manualIssues)
  const reviewAcceptedBound = input.manualReview?.decision === 'accepted'
    && input.manualReview.packageDigest === comparison.packageDigest
  const designationResolved = manualAttestationMatches
    && comparison.abstractFigure.status === 'not_assessed'
    && reviewAcceptedBound
  const otherUnmeasured = comparison.figures.some(figure => figure.contentStatus === 'unmeasured')
    || comparison.issues.some(item =>
      item.code !== 'abstract-figure-designation-unmeasured' && UNMEASURED_CODES.has(item.code))
  const comparisonStatus = designationResolved && comparison.status === 'not_assessed' && !otherUnmeasured
    ? 'passed'
    : comparison.status
  const comparisonIssues = comparison.issues.filter(item =>
    !(designationResolved && item.code === 'abstract-figure-designation-unmeasured'))
  const electronicIssues: ElectronicFilingIssue[] = [...comparisonIssues, ...manualIssues]
  const view = await inspectVerificationView(input, electronicIssues, signal)
  const stage = evaluateElectronicStage(
    input,
    comparisonStatus,
    electronicIssues,
    comparison.packageDigest,
    view !== undefined,
  )
  const submission = evaluateSubmission(input)
  const formalStatus = document.issues.length === 0 ? 'complete' : 'incomplete'
  const electronicReady = formalStatus === 'complete' && stage.status === 'passed'
  const issues = [
    ...document.issues,
    ...stage.issues,
    ...(submission.issue === undefined ? [] : [submission.issue]),
  ]
  return {
    reportVersion: 1,
    standard: {
      id: ELECTRONIC_FILING_STANDARD.id,
      ...(comparison.standardVersion === undefined ? {} : { version: comparison.standardVersion }),
      dtd: ELECTRONIC_FILING_STANDARD.dtd,
      dataStandardName: ELECTRONIC_FILING_STANDARD.evidence.dataStandard.name,
      noticePublishedAt: ELECTRONIC_FILING_STANDARD.evidence.notice.publishedAt,
      effectiveAt: ELECTRONIC_FILING_STANDARD.evidence.notice.effectiveAt,
    },
    stages: {
      formalDocument: {
        label: '正式成文完成',
        status: formalStatus,
        ...(document.manifest === undefined ? {} : { deliveryProfile: document.manifest.deliveryProfile }),
        ...(document.docxSha256 === undefined ? {} : { docxSha256: document.docxSha256 }),
        ...(document.manifestSha256 === undefined ? {} : { manifestSha256: document.manifestSha256 }),
        issues: document.issues,
      },
      electronicCheck: {
        label: '电子文件核对通过',
        status: stage.status,
        packageDigest: comparison.packageDigest,
        issues: stage.issues,
      },
      manualSubmission: submission.stage,
    },
    conversion: {
      ...input.conversion,
      ...(document.docxSha256 === undefined ? {} : { inputDocxSha256: document.docxSha256 }),
      ...(document.manifestSha256 === undefined ? {} : { inputManifestSha256: document.manifestSha256 }),
      packageDigest: comparison.packageDigest,
    },
    figureMappings: bindFigureMappings(comparison.figures, document.references),
    allowedDifferences: comparison.allowedDifferences,
    ...(view === undefined ? {} : { verificationView: view }),
    ...(stage.manualReview === undefined ? {} : { manualReview: stage.manualReview }),
    issues,
    electronicReady,
  }
}

/**
 * 把电子交付报告渲染为中文状态行，分别标明三阶段结论与问题定位。
 * @param report - 电子交付报告。
 * @returns 可直接展示的多行文本。
 */
export function renderElectronicDeliveryReport(report: ElectronicDeliveryReport): string {
  const statusLabel = (status: string): string => {
    if (status === 'complete' || status === 'passed' || status === 'submitted') return '✅ 通过'
    if (status === 'not_assessed' || status === 'awaiting_manual_submission') return '⚠️ 待处理'
    return '❌ 未通过'
  }
  const lines = [
    `${report.stages.formalDocument.label}：${statusLabel(report.stages.formalDocument.status)}`,
    `${report.stages.electronicCheck.label}：${statusLabel(report.stages.electronicCheck.status)}`,
    `${report.stages.manualSubmission.label}：${report.stages.manualSubmission.status === 'submitted' ? '✅ 已提交' : '⚠️ 待人工提交'}`,
    `标准：${report.standard.id}${report.standard.version === undefined ? '' : ` v${report.standard.version}`}`,
    `转换工具：${report.conversion.tool} ${report.conversion.version}`,
    `案卷包摘要：${report.conversion.packageDigest}`,
  ]
  if (report.verificationView !== undefined) lines.push(`核对视图：${report.verificationView.path}（${report.verificationView.sha256.slice(0, 16)}…）`)
  for (const mapping of report.figureMappings) {
    lines.push(`图${String(mapping.figureNumber)}：官方 ${mapping.officialFile ?? '缺失'} · 内容 ${mapping.contentStatus}`)
  }
  for (const item of report.issues) {
    let where = ''
    if (item.file !== undefined) {
      const lineSuffix = item.line === undefined ? '' : `:${String(item.line)}`
      const nodeSuffix = item.node === undefined ? '' : ` ${item.node}`
      where = ` [${item.file}${lineSuffix}${nodeSuffix}]`
    }
    lines.push(`  - ${item.blocking ? '❌' : '⚠️'} ${item.code}${where} ${item.message}`)
  }
  return lines.join('\n')
}
