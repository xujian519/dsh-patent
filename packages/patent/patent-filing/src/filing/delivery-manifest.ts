/**
 * 成文交付记录：把 DOCX 与内嵌媒体的实际摘要写在成品旁边。
 *
 * 记录绑定成文所用的验收引用、artifact 与准备入文的源图／位图摘要；最终核验重读
 * 实际 DOCX 与记录比对。v3 记录交付档、草案摘要、逐图证据等级、审核/签认引用、
 * 待补录著录项与验证摘要；v2 只记录逐图绑定；v1 只保存一张图，读取时保留以核对既有成品。
 * 记录只保存摘要与标识，不保存绝对路径或时间，因此同一输入重写得到同一份正文。
 * @module @deepseek-ai/dsh-patent-filing/filing/delivery-manifest
 */

import { basename, dirname, join } from 'node:path'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { asRecord } from '@deepseek-ai/dsh-value'
import type { FigureEvidenceGrade } from '@deepseek-ai/dsh-patent-core'
import { PatentFilingError } from '../types.ts'
import type {
  DeliveryProfile,
  FigureDeliveryPlacement,
  FigureImageIdentity,
  PendingBibliographicField,
} from '../types.ts'
import { readFileBounded } from './bounded-read.ts'
import type { DocxDelivery } from './docx-media.ts'

/** Maximum size of a delivery manifest file read from disk (16 MiB). */
export const MAX_DELIVERY_MANIFEST_BYTES = 16 * 1024 * 1024

/** 交付记录文件名后缀；与 `.docx` 同目录。 */
export const FIGURE_DELIVERY_SUFFIX = '.figure-delivery.json'

/** 当前交付记录版本（v3）。 */
export const FIGURE_DELIVERY_VERSION = 3

/** 一张图的交付绑定。 */
export type FigureDeliveryFigure = {
  readonly figureNumber: number
  readonly acceptanceRef: string
  readonly artifactRef: string
  readonly artifactDigest: string
  readonly sourceFigureSha256: string
  readonly sourceFigureKind: 'svg' | 'raster'
  readonly preparedRasterSha256: string
  /** 准备入文位图的内容身份；旧记录或无法解码时缺省。 */
  readonly preparedImage?: FigureImageIdentity
  /** v3 记录的图证据等级；v1/v2 不写。 */
  readonly evidenceGrade?: FigureEvidenceGrade
}

/** 构建交付记录的输入；摘要由 `buildFigureDeliveryManifest` 计算。 */
export type FigureDeliveryManifestInput = {
  /** 案号。 */
  readonly caseId: string
  /** 全部逐图绑定，按图号顺序；无附图时为空数组。 */
  readonly figures: readonly FigureDeliveryFigure[]
  /** 写盘后读回的 DOCX 与媒体摘要。 */
  readonly delivery: Pick<DocxDelivery, 'docxSha256' | 'media'>
  /** 同时交付的 PDF 摘要；未交付 PDF 时省略。 */
  readonly pdfSha256?: string
  /** 交付档；缺省 review。 */
  readonly deliveryProfile?: DeliveryProfile
  /** 当前草案的版本化投影摘要（`sha256:<64 hex>`）；formal 必填。 */
  readonly draftDigest?: string
  /** 提交前审核 receipt 引用；给出时写入记录。 */
  readonly filingReviewRef?: string
  /** 正式提交签认 receipt 引用；formal 必填。 */
  readonly signingReceiptRef?: string
  /** 著录项中仍使用允许占位的字段。 */
  readonly pendingBibliographic?: readonly PendingBibliographicField[]
  /** 实际产物验证结果摘要；缺省为通过且无错误。 */
  readonly verification?: { readonly passed: boolean; readonly errors: readonly string[] }
  /** 摘要附图图号（1 起）；有附图时写入。 */
  readonly abstractFigureNumber?: number
  /** 正文图片顺序与落版期望；旧引擎缺落版度量时省略。 */
  readonly placements?: readonly FigureDeliveryPlacement[]
  /** 实际成文引擎版本；旧引擎未报告时省略。 */
  readonly engineVersion?: string
}

/** 记录共有的成品摘要与来源。 */
type FigureDeliveryRecordFields = {
  readonly docxSha256: string
  /** 同时交付的 PDF 完整 sha256；未交付时省略。 */
  readonly pdfSha256?: string
  readonly media: DocxDelivery['media']
  readonly generatedBy: { readonly tool: 'build_patent_filing'; readonly version: string }
}

/** v2 成文交付记录：逐图绑定。 */
export type FigureDeliveryManifestV2 = {
  readonly version: 2
  readonly caseId: string
  readonly figures: readonly FigureDeliveryFigure[]
} & FigureDeliveryRecordFields

/** v3 成文交付记录：交付档、草案摘要、逐图等级、审核/签认引用与验证摘要。 */
export type FigureDeliveryManifestV3 = {
  readonly version: typeof FIGURE_DELIVERY_VERSION
  readonly caseId: string
  readonly deliveryProfile: DeliveryProfile
  readonly draftDigest?: string
  readonly figures: readonly FigureDeliveryFigure[]
  readonly filingReviewRef?: string
  readonly signingReceiptRef?: string
  readonly pendingBibliographic?: readonly PendingBibliographicField[]
  readonly verification: { readonly passed: boolean; readonly errors: readonly string[] }
  /** 摘要附图图号（1 起）；有附图时写入。 */
  readonly abstractFigureNumber?: number
  /** 正文图片顺序与落版期望。 */
  readonly placements?: readonly FigureDeliveryPlacement[]
  /** 实际成文引擎版本。 */
  readonly engineVersion?: string
} & FigureDeliveryRecordFields

/** v1 成文交付记录：单图；只用于核对既有成品。 */
export type FigureDeliveryManifestV1 = FigureDeliveryFigure & {
  readonly version: 1
  readonly caseId: string
} & FigureDeliveryRecordFields

/** 成文交付记录；v1、v2 与 v3 都接受读取，旧记录不升级为 formal。 */
export type FigureDeliveryManifest = FigureDeliveryManifestV1 | FigureDeliveryManifestV2 | FigureDeliveryManifestV3

/**
 * 由成品路径派生交付记录路径。
 * @param docxPath - 成品 .docx 路径。
 * @returns 同目录、同文件名的 `.figure-delivery.json` 路径。
 */
export function figureDeliveryManifestPath(docxPath: string): string {
  const name = basename(docxPath)
  const stem = name.toLowerCase().endsWith('.docx') ? name.slice(0, -5) : name
  return join(dirname(docxPath), `${stem}${FIGURE_DELIVERY_SUFFIX}`)
}

/** 校验并返回图片内容身份（仅允许已声明的结构）。 */
function validatePreparedImage(value: FigureImageIdentity): FigureImageIdentity {
  const format: string = value.format
  if (format !== 'png' && format !== 'jpeg' && format !== 'other') {
    throw new PatentFilingError('交付记录 preparedImage.format 非法', 'filing_delivery_manifest_invalid')
  }
  for (const field of ['widthPx', 'heightPx'] as const) {
    const number = value[field]
    if (number !== undefined && (!Number.isInteger(number) || number <= 0)) {
      throw new PatentFilingError(`交付记录 preparedImage.${field} 必须是正整数`, 'filing_delivery_manifest_invalid')
    }
  }
  if (value.pixelSha256 !== undefined && !/^[0-9a-f]{64}$/u.test(value.pixelSha256)) {
    throw new PatentFilingError('交付记录 preparedImage.pixelSha256 必须是 64 位小写十六进制', 'filing_delivery_manifest_invalid')
  }
  return { ...value }
}

/** 构造落版期望校验错误。 */
function placementError(message: string, where?: string): PatentFilingError {
  const prefix = where === undefined ? '交付记录' : `交付记录 ${where}`
  return new PatentFilingError(`${prefix} ${message}`, 'filing_delivery_manifest_invalid')
}

/** 校验正文落版期望与图号集合一致。 */
function validatePlacements(
  placements: readonly FigureDeliveryPlacement[],
  figureNumbers: readonly number[],
  abstractFigureNumber: number | undefined,
  where?: string,
): FigureDeliveryPlacement[] {
  if (placements.length === 0) {
    throw placementError('placements 不能为空数组', where)
  }
  const orderSet = new Set<number>()
  const seenFigures = new Set<number>()
  const known = new Set(figureNumbers)
  for (const placement of placements) {
    if (!Number.isInteger(placement.order) || placement.order < 0) {
      throw placementError('placements.order 必须是非负整数', where)
    }
    if (orderSet.has(placement.order)) {
      throw placementError(`placements.order 重复：${String(placement.order)}`, where)
    }
    orderSet.add(placement.order)
    if (!known.has(placement.figureNumber)) {
      throw placementError(`placements 引用不存在的图号 ${String(placement.figureNumber)}`, where)
    }
    if (placement.section.length === 0) {
      throw placementError('placements.section 必须是非空字符串', where)
    }
    const role: string = placement.role
    if (role !== 'main-page' && role !== 'abstract-view') {
      throw placementError('placements.role 必须是 main-page 或 abstract-view', where)
    }
    for (const field of ['widthMm', 'heightMm', 'areaWidthMm', 'areaHeightMm'] as const) {
      const number = placement[field]
      if (!Number.isFinite(number) || number <= 0) {
        throw placementError(`placements.${field} 必须是正的有限数`, where)
      }
    }
    if (placement.widthMm > placement.areaWidthMm + 0.01 || placement.heightMm > placement.areaHeightMm + 0.01) {
      throw placementError('placements 的落版尺寸超出可用区', where)
    }
    if (placement.layoutDigest !== undefined && !/^sha256:[0-9a-f]{64}$/u.test(placement.layoutDigest)) {
      throw placementError('placements.layoutDigest 格式不合法', where)
    }
    seenFigures.add(placement.figureNumber)
  }
  for (let expectedOrder = 0; expectedOrder < placements.length; expectedOrder += 1) {
    if (!orderSet.has(expectedOrder)) {
      throw placementError(`placements.order 必须从 0 起连续：缺少 ${String(expectedOrder)}`, where)
    }
  }
  for (const figureNumber of figureNumbers) {
    if (!seenFigures.has(figureNumber)) {
      throw placementError(`placements 缺少图${String(figureNumber)} 的落版位置`, where)
    }
  }
  if (abstractFigureNumber !== undefined) {
    const abstractPlacement = placements.find(placement => placement.role === 'abstract-view')
    if (abstractPlacement === undefined || abstractPlacement.figureNumber !== abstractFigureNumber) {
      throw placementError(`摘要附图号 ${String(abstractFigureNumber)} 与 placements 的 abstract-view 不一致`, where)
    }
  }
  return placements.map(placement => ({ ...placement }))
}

/**
 * 构造交付记录。
 * @param input - 案号、逐图绑定、读回结果与交付档信息。
 * @returns 可直接写出的 v3 记录。
 * @throws PatentFilingError 图号重复或 formal 缺少必需绑定时。
 */
export function buildFigureDeliveryManifest(input: FigureDeliveryManifestInput): FigureDeliveryManifestV3 {
  const profile = input.deliveryProfile ?? 'review'
  if (input.draftDigest !== undefined && !/^sha256:[0-9a-f]{64}$/u.test(input.draftDigest)) {
    throw new PatentFilingError('交付记录的 draftDigest 必须是 sha256:<64 位小写十六进制>', 'filing_delivery_manifest_invalid')
  }
  if (input.filingReviewRef !== undefined && !/^filing_review@[0-9a-f]{64}$/u.test(input.filingReviewRef)) {
    throw new PatentFilingError('交付记录的 filingReviewRef 必须是 filing_review@<64 位小写十六进制>', 'filing_delivery_manifest_invalid')
  }
  if (input.signingReceiptRef !== undefined && !/^figure_review@[0-9a-f]{64}$/u.test(input.signingReceiptRef)) {
    throw new PatentFilingError('交付记录的 signingReceiptRef 必须是 figure_review@<64 位小写十六进制>', 'filing_delivery_manifest_invalid')
  }
  if (profile === 'formal') {
    if (input.draftDigest === undefined) {
      throw new PatentFilingError('formal 交付记录需要当前草案的版本化 draftDigest', 'filing_delivery_manifest_invalid')
    }
    if (input.filingReviewRef === undefined) {
      throw new PatentFilingError('formal 交付记录需要 filing_review@ 引用的提交前审核 receipt', 'filing_delivery_manifest_invalid')
    }
    if (input.signingReceiptRef === undefined) {
      throw new PatentFilingError('formal 交付记录需要 figure_review@ 引用的签认 receipt', 'filing_delivery_manifest_invalid')
    }
    for (const figure of input.figures) {
      if (figure.evidenceGrade === undefined) {
        throw new PatentFilingError(
          `formal 交付记录的图 ${String(figure.figureNumber)} 缺少 evidenceGrade`,
          'filing_delivery_manifest_invalid',
        )
      }
    }
  } else if (input.signingReceiptRef !== undefined) {
    throw new PatentFilingError('review 交付记录不得携带 signingReceiptRef', 'filing_delivery_manifest_invalid')
  }
  const numbers = new Set<number>()
  for (const figure of input.figures) {
    if (!Number.isInteger(figure.figureNumber) || figure.figureNumber < 1) {
      throw new PatentFilingError(
        `交付记录图号必须是正整数：${String(figure.figureNumber)}`,
        'filing_delivery_manifest_invalid',
      )
    }
    if (numbers.has(figure.figureNumber)) {
      throw new PatentFilingError(`交付记录图号重复：${String(figure.figureNumber)}`, 'filing_delivery_manifest_invalid')
    }
    numbers.add(figure.figureNumber)
  }
  const abstractFigureNumber = input.abstractFigureNumber
  if (abstractFigureNumber !== undefined) {
    if (!Number.isInteger(abstractFigureNumber) || !numbers.has(abstractFigureNumber)) {
      throw new PatentFilingError(
        `交付记录 abstractFigureNumber ${String(abstractFigureNumber)} 必须是 figures 中的图号`,
        'filing_delivery_manifest_invalid',
      )
    }
  }
  if (input.engineVersion !== undefined && input.engineVersion.length === 0) {
    throw new PatentFilingError('交付记录 engineVersion 必须是非空字符串', 'filing_delivery_manifest_invalid')
  }
  const placements = input.placements === undefined
    ? undefined
    : validatePlacements(input.placements, [...numbers].sort((left, right) => left - right), abstractFigureNumber)
  const figuresWithImages = input.figures.map(figure => ({
    ...figure,
    ...(figure.preparedImage === undefined ? {} : { preparedImage: validatePreparedImage(figure.preparedImage) }),
  }))
  for (const [index, entry] of (input.pendingBibliographic ?? []).entries()) {
    if (entry.field.length === 0 || entry.value.length === 0) {
      throw new PatentFilingError(
        `交付记录 pendingBibliographic[${String(index)}] 的 field 与 value 必须是非空字符串`,
        'filing_delivery_manifest_invalid',
      )
    }
  }
  const verification = input.verification ?? { passed: true, errors: [] }
  return {
    version: FIGURE_DELIVERY_VERSION,
    caseId: input.caseId,
    deliveryProfile: profile,
    ...(input.draftDigest === undefined ? {} : { draftDigest: input.draftDigest }),
    figures: figuresWithImages,
    ...(input.filingReviewRef === undefined ? {} : { filingReviewRef: input.filingReviewRef }),
    ...(input.signingReceiptRef === undefined ? {} : { signingReceiptRef: input.signingReceiptRef }),
    ...(input.pendingBibliographic === undefined
      ? {}
      : { pendingBibliographic: input.pendingBibliographic.map(entry => ({ ...entry })) }),
    ...(abstractFigureNumber === undefined ? {} : { abstractFigureNumber }),
    ...(placements === undefined ? {} : { placements }),
    ...(input.engineVersion === undefined ? {} : { engineVersion: input.engineVersion }),
    docxSha256: input.delivery.docxSha256,
    ...(input.pdfSha256 === undefined ? {} : { pdfSha256: input.pdfSha256 }),
    media: input.delivery.media.map(entry => ({ name: entry.name, sha256: entry.sha256 })),
    generatedBy: { tool: 'build_patent_filing', version: '3' },
    verification: { passed: verification.passed, errors: [...verification.errors] },
  }
}

/**
 * 序列化交付记录；写盘与摘要计算必须使用同一份正文。
 * @param manifest - 已构造的记录。
 * @returns 带末尾换行的 canonical 展示 JSON。
 */
export function serializeFigureDeliveryManifest(manifest: FigureDeliveryManifest): string {
  return `${JSON.stringify(manifest, null, 2)}\n`
}

/**
 * 写出交付记录；原子替换同路径旧记录，避免并发读取方看到截半的 JSON。
 * @param path - 记录路径。
 * @param manifest - 已构造的记录。
 */
export async function writeFigureDeliveryManifest(path: string, manifest: FigureDeliveryManifest): Promise<void> {
  await writeFileAtomic(path, serializeFigureDeliveryManifest(manifest), { mode: 0o644 })
}

/**
 * 读取并校验交付记录。
 * @param path - 记录路径。
 * @param signal - 可选的取消信号。
 * @returns 已校验的记录。
 * @throws PatentFilingError 文件缺失、JSON 非法或字段不合法时。
 */
export async function readFigureDeliveryManifest(path: string, signal?: AbortSignal): Promise<FigureDeliveryManifest> {
  return (await readFigureDeliveryManifestWithText(path, signal)).manifest
}

/**
 * 读取交付记录并保留原始正文；最终核验需要正文摘要。
 * @param path - 记录路径。
 * @param signal - 可选的取消信号。
 * @returns 已校验的记录与磁盘正文。
 * @throws PatentFilingError 文件缺失、超限、JSON 非法或字段不合法时。
 */
export async function readFigureDeliveryManifestWithText(
  path: string,
  signal?: AbortSignal,
): Promise<{ readonly manifest: FigureDeliveryManifest; readonly text: string }> {
  let text: string
  try {
    text = (await readFileBounded(path, MAX_DELIVERY_MANIFEST_BYTES, signal)).toString('utf8')
  } catch (error) {
    signal?.throwIfAborted()
    throw new PatentFilingError(
      `交付记录不可读：${path}：${error instanceof Error ? error.message : /* v8 ignore next -- bounded read only rejects with Error */ String(error)}`,
      'filing_delivery_manifest_unreadable',
      { cause: error },
    )
  }
  return { manifest: parseFigureDeliveryManifest(text, path), text }
}

/**
 * 解析并校验交付记录正文。
 * @param text - 记录正文。
 * @param where - 面向消息的位置说明。
 * @returns 已校验的记录。
 * @throws PatentFilingError JSON 非法或字段不合法时。
 */
export function parseFigureDeliveryManifest(text: string, where: string): FigureDeliveryManifest {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    throw invalid(where, '不是合法 JSON', error)
  }
  const record = requireRecord(parsed, where)
  const version = record['version']
  if (version !== 1 && version !== 2 && version !== FIGURE_DELIVERY_VERSION) {
    throw invalid(where, `version 必须是 1、2 或 ${String(FIGURE_DELIVERY_VERSION)}`)
  }
  const common = {
    caseId: requireString(record, 'caseId', where),
    docxSha256: requireSha(record, 'docxSha256', where),
    ...(record['pdfSha256'] === undefined ? {} : { pdfSha256: requireSha(record, 'pdfSha256', where) }),
    media: parseMedia(record['media'], where),
    generatedBy: parseGeneratedBy(record['generatedBy'], where),
  }
  if (version === 1) {
    return { version: 1, ...common, ...parseFigure(record, where) }
  }
  const figures = record['figures']
  if (!Array.isArray(figures) || (version === 2 && figures.length === 0)) {
    throw invalid(where, version === 2 ? 'figures 必须是非空数组' : 'figures 必须是数组')
  }
  if (version === 2) {
    return {
      version: 2,
      ...common,
      figures: figures.map((entry, index) => parseFigure(entry, `${where} figures[${String(index)}]`)),
    }
  }
  const profile = record['deliveryProfile']
  if (profile !== 'review' && profile !== 'formal') {
    throw invalid(where, 'deliveryProfile 必须是 review 或 formal')
  }
  const draftDigest = parseOptionalDigest(record, 'draftDigest', where, /^sha256:[0-9a-f]{64}$/u)
  const filingReviewRef = parseOptionalDigest(record, 'filingReviewRef', where, /^filing_review@[0-9a-f]{64}$/u)
  const signingReceiptRef = parseOptionalDigest(record, 'signingReceiptRef', where, /^figure_review@[0-9a-f]{64}$/u)
  if (profile === 'formal') {
    if (draftDigest === undefined) throw invalid(where, 'formal 记录缺少 draftDigest')
    if (filingReviewRef === undefined) throw invalid(where, 'formal 记录缺少 filingReviewRef')
    if (signingReceiptRef === undefined) throw invalid(where, 'formal 记录缺少 signingReceiptRef')
  } else if (signingReceiptRef !== undefined) {
    throw invalid(where, 'review 记录不得携带 signingReceiptRef')
  }
  const pendingBibliographic = parsePendingBibliographic(record['pendingBibliographic'], where)
  const parsedFigures = figures.map((entry, index) =>
    parseFigure(entry, `${where} figures[${String(index)}]`, profile === 'formal'))
  const abstractRaw = record['abstractFigureNumber']
  let abstractFigureNumber: number | undefined
  if (abstractRaw !== undefined) {
    if (typeof abstractRaw !== 'number' || !Number.isInteger(abstractRaw) || abstractRaw < 1) {
      throw invalid(where, 'abstractFigureNumber 必须是正整数')
    }
    if (!parsedFigures.some(figure => figure.figureNumber === abstractRaw)) {
      throw invalid(where, `abstractFigureNumber ${String(abstractRaw)} 不在 figures 中`)
    }
    abstractFigureNumber = abstractRaw
  }
  const engineVersionRaw = record['engineVersion']
  let engineVersion: string | undefined
  if (engineVersionRaw !== undefined) {
    if (typeof engineVersionRaw !== 'string' || engineVersionRaw.length === 0) {
      throw invalid(where, 'engineVersion 必须是非空字符串')
    }
    engineVersion = engineVersionRaw
  }
  const placementsRaw = record['placements']
  let placements: FigureDeliveryPlacement[] | undefined
  if (placementsRaw !== undefined) {
    placements = validatePlacements(
      parsePlacements(placementsRaw, where),
      parsedFigures.map(figure => figure.figureNumber),
      abstractFigureNumber,
      where,
    )
  }
  return {
    version: 3,
    ...common,
    deliveryProfile: profile,
    ...(draftDigest === undefined ? {} : { draftDigest }),
    ...(filingReviewRef === undefined ? {} : { filingReviewRef }),
    ...(signingReceiptRef === undefined ? {} : { signingReceiptRef }),
    ...(pendingBibliographic === undefined ? {} : { pendingBibliographic }),
    ...(abstractFigureNumber === undefined ? {} : { abstractFigureNumber }),
    ...(placements === undefined ? {} : { placements }),
    ...(engineVersion === undefined ? {} : { engineVersion }),
    figures: parsedFigures,
    verification: parseVerification(record['verification'], where),
  }
}

/** 解析一项逐图绑定。 */
function parseFigure(value: unknown, where: string, requireGrade = false): FigureDeliveryFigure {
  const record = requireRecord(value, where)
  const grade = record['evidenceGrade']
  if (grade !== undefined && grade !== 'pdir' && grade !== 'basic' && grade !== 'draft') {
    throw invalid(where, 'evidenceGrade 必须是 pdir、basic 或 draft')
  }
  if (requireGrade && grade === undefined) {
    throw invalid(where, 'evidenceGrade 必须是 pdir、basic 或 draft')
  }
  const imageRaw = record['preparedImage']
  const preparedImage = imageRaw === undefined ? undefined : parsePreparedImage(imageRaw, where)
  return {
    figureNumber: requireInteger(record, 'figureNumber', where),
    acceptanceRef: requireString(record, 'acceptanceRef', where),
    artifactRef: requireString(record, 'artifactRef', where),
    artifactDigest: requireSha(record, 'artifactDigest', where),
    sourceFigureSha256: requireSha(record, 'sourceFigureSha256', where),
    sourceFigureKind: requireKind(record, where),
    preparedRasterSha256: requireSha(record, 'preparedRasterSha256', where),
    ...(preparedImage === undefined ? {} : { preparedImage }),
    ...(grade === undefined ? {} : { evidenceGrade: grade }),
  }
}

/** 解析持久化的图片内容身份。 */
function parsePreparedImage(value: unknown, where: string): FigureImageIdentity {
  const record = requireRecord(value, `${where} preparedImage`)
  const format = record['format']
  if (format !== 'png' && format !== 'jpeg' && format !== 'other') {
    throw invalid(where, 'preparedImage.format 必须是 png、jpeg 或 other')
  }
  const widthPx = optionalPositiveInteger(record, 'widthPx', where)
  const heightPx = optionalPositiveInteger(record, 'heightPx', where)
  const pixelSha256 = record['pixelSha256'] === undefined
    ? undefined
    : requireSha(record, 'pixelSha256', where)
  const unmeasuredReason = record['unmeasuredReason'] === undefined
    ? undefined
    : requireString(record, 'unmeasuredReason', where)
  return {
    format,
    ...(widthPx === undefined ? {} : { widthPx }),
    ...(heightPx === undefined ? {} : { heightPx }),
    ...(pixelSha256 === undefined ? {} : { pixelSha256 }),
    ...(unmeasuredReason === undefined ? {} : { unmeasuredReason }),
  }
}

/** 解析可选的计数字段：给出时必须是正整数。 */
function optionalPositiveInteger(record: Record<string, unknown>, key: string, where: string): number | undefined {
  const raw = record[key]
  if (raw === undefined) return undefined
  const valid = typeof raw === 'number' && Number.isInteger(raw) && raw >= 1
  if (!valid) throw invalid(where, `${key} 必须是正整数`)
  return raw
}

/** 解析正文落版期望列表。 */
function parsePlacements(value: unknown, where: string): FigureDeliveryPlacement[] {
  if (!Array.isArray(value)) throw invalid(where, 'placements 必须是数组')
  return value.map((entry, index) => {
    const itemWhere = `${where} placements[${String(index)}]`
    const record = requireRecord(entry, itemWhere)
    const role = record['role']
    if (role !== 'main-page' && role !== 'abstract-view') {
      throw invalid(where, `placements[${String(index)}].role 必须是 main-page 或 abstract-view`)
    }
    const order = requireNonNegativeInteger(record, 'order', where)
    const figureNumber = requireInteger(record, 'figureNumber', where)
    const section = requireString(record, 'section', itemWhere)
    const widthMm = requirePositiveNumber(record, 'widthMm', where)
    const heightMm = requirePositiveNumber(record, 'heightMm', where)
    const areaWidthMm = requirePositiveNumber(record, 'areaWidthMm', where)
    const areaHeightMm = requirePositiveNumber(record, 'areaHeightMm', where)
    const layoutDigestRaw = record['layoutDigest']
    let layoutDigest: string | undefined
    if (layoutDigestRaw !== undefined) {
      if (typeof layoutDigestRaw !== 'string' || !/^sha256:[0-9a-f]{64}$/u.test(layoutDigestRaw)) {
        throw invalid(where, `placements[${String(index)}].layoutDigest 格式不合法`)
      }
      layoutDigest = layoutDigestRaw
    }
    return {
      order,
      figureNumber,
      section,
      role,
      widthMm,
      heightMm,
      areaWidthMm,
      areaHeightMm,
      ...(layoutDigest === undefined ? {} : { layoutDigest }),
    }
  })
}

/** 取必填的非负整数。 */
function requireNonNegativeInteger(record: Record<string, unknown>, key: string, where: string): number {
  const value = record[key]
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw invalid(where, `${key} 必须是非负整数`)
  }
  return value
}

/** 取必填的正有限数。 */
function requirePositiveNumber(record: Record<string, unknown>, key: string, where: string): number {
  const value = record[key]
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw invalid(where, `${key} 必须是正的有限数`)
  }
  return value
}

/** 解析可选的带前缀摘要字段。 */
function parseOptionalDigest(
  record: Record<string, unknown>,
  key: string,
  where: string,
  pattern: RegExp,
): string | undefined {
  const value = record[key]
  if (value === undefined) return undefined
  if (typeof value !== 'string' || !pattern.test(value)) {
    throw invalid(where, `${key} 格式不合法`)
  }
  return value
}

/** 解析著录项待补录字段列表。 */
function parsePendingBibliographic(
  value: unknown,
  where: string,
): PendingBibliographicField[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value)) throw invalid(where, 'pendingBibliographic 必须是数组')
  return value.map((entry, index) => {
    const item = requireRecord(entry, `${where} pendingBibliographic[${String(index)}]`)
    return {
      field: requireString(item, 'field', `${where} pendingBibliographic[${String(index)}]`),
      value: requireString(item, 'value', `${where} pendingBibliographic[${String(index)}]`),
    }
  })
}

/** 解析验证结果摘要。 */
function parseVerification(value: unknown, where: string): { passed: boolean; errors: string[] } {
  const record = requireRecord(value, `${where} verification`)
  if (typeof record['passed'] !== 'boolean') throw invalid(where, 'verification.passed 必须是布尔值')
  const errors = record['errors']
  if (!Array.isArray(errors) || errors.some(entry => typeof entry !== 'string')) {
    throw invalid(where, 'verification.errors 必须是字符串数组')
  }
  return { passed: record['passed'], errors: errors as string[] }
}

/** 解析源图类别。 */
function requireKind(record: Record<string, unknown>, where: string): 'svg' | 'raster' {
  const kind = requireString(record, 'sourceFigureKind', where)
  if (kind !== 'svg' && kind !== 'raster') {
    throw invalid(where, 'sourceFigureKind 必须是 svg 或 raster')
  }
  return kind
}

/** 解析媒体摘要列表。 */
function parseMedia(value: unknown, where: string): FigureDeliveryManifestV2['media'] {
  if (!Array.isArray(value)) throw invalid(where, 'media 必须是数组')
  return value.map((entry, index) => {
    const item = requireRecord(entry, `${where} media[${String(index)}]`)
    return {
      name: requireString(item, 'name', `${where} media[${String(index)}]`),
      sha256: requireSha(item, 'sha256', `${where} media[${String(index)}]`),
    }
  })
}

/** 解析生成者标识；tool 必须匹配当前写入者，拒绝其他工具伪造或误标的记录。 */
function parseGeneratedBy(value: unknown, where: string): FigureDeliveryManifestV2['generatedBy'] {
  const record = requireRecord(value, `${where} generatedBy`)
  const tool = requireString(record, 'tool', `${where} generatedBy`)
  if (tool !== 'build_patent_filing') {
    throw invalid(where, 'generatedBy.tool 必须是 build_patent_filing')
  }
  return {
    tool,
    version: requireString(record, 'version', `${where} generatedBy`),
  }
}

/** 断言值是 JSON 对象。 */
function requireRecord(value: unknown, where: string): Record<string, unknown> {
  const record = asRecord(value)
  if (record === null) {
    throw invalid(where, '必须是 JSON 对象')
  }
  return record
}

/** 取必填字符串。 */
function requireString(record: Record<string, unknown>, key: string, where: string): string {
  const value = record[key]
  if (typeof value !== 'string' || value.length === 0) {
    throw invalid(where, `${key} 必须是非空字符串`)
  }
  return value
}

/** 取必填的 64 位小写十六进制摘要。 */
function requireSha(record: Record<string, unknown>, key: string, where: string): string {
  const value = requireString(record, key, where)
  if (!/^[0-9a-f]{64}$/.test(value)) {
    throw invalid(where, `${key} 必须是 64 位小写十六进制 SHA-256`)
  }
  return value
}

/** 取必填的正整数。 */
function requireInteger(record: Record<string, unknown>, key: string, where: string): number {
  const value = record[key]
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw invalid(where, `${key} 必须是正整数`)
  }
  return value
}

/** 构造交付记录校验失败。 */
function invalid(where: string, message: string, cause?: unknown): PatentFilingError {
  return new PatentFilingError(
    `交付记录 ${where} ${message}`,
    'filing_delivery_manifest_invalid',
    cause === undefined ? undefined : { cause },
  )
}
