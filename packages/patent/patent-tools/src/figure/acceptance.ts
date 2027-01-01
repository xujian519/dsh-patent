/**
 * `figure-acceptance.json` 的构造与写出。
 *
 * 类型、版本分派与读取校验在 `@deepseek-ai/dsh-patent-core`；本模块把一次复核
 * 写成版本化验收文件，v2 记录携带逐图 `evidenceGrade` 与可选 `reviewCriteria`，
 * 并把交付复核与形式合规报告并入检查集合。
 * @module @deepseek-ai/dsh-patent-tools/figure/acceptance
 */

import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import {
  aggregateFigureStatus,
  artifactRef,
  assertFigureAcceptanceChain,
  FigureAcceptanceRecordError,
  recordDigest,
} from '@deepseek-ai/dsh-patent-core'
import type {
  CaseAcceptanceRecordV1,
  CaseAcceptanceRecordV2,
  CaseCheckName,
  CaseClaimBinding,
  DrawingArtifact,
  FigureAcceptanceFile,
  FigureAcceptanceFileV1,
  FigureAcceptanceFileV2,
  FigureAcceptanceRecord,
  FigureAcceptanceRecordV1,
  FigureAcceptanceRecordV2,
  FigureCheckReport,
  FigureChecks,
  FigureContentIdentity,
  FigureEvidenceGrade,
  FigureFinding,
  FigureReviewCriteria,
  LegacyDrawingArtifact,
  PatentType,
  VersionedDrawingArtifact,
} from '@deepseek-ai/dsh-patent-core'
import type { DeliveryFinding } from './delivery-review.ts'
import { renderCheckReport } from './render-check.ts'
import type { RenderCheckReport } from './render-check.ts'
import type { PaperGapCheck } from './submission-sheet.ts'
import { fontDigestState } from './artifact.ts'

export {
  assertFigureAcceptanceChain,
  assertFigureAcceptanceFile,
  evidenceDigest,
  FigureAcceptanceRecordError,
  parseFigureAcceptanceJson,
} from '@deepseek-ai/dsh-patent-core'

/** 验收文件写出的公共字段。 */
type FigureAcceptanceBuildBase = {
  /** 产出工具；只作展示。 */
  readonly generatedBy: { readonly tool: string; readonly version: string }
  /**
   * 同一图的上一版验收文件；给出时新文件与图记录都指向它。
   *
   * 父文件必须含同一 caseId 与图号。旧对象不被修改；新文件的
   * `parentRecordDigest` 指向父文件摘要，图记录的 `parentRecordDigest` 指向父记录摘要。
   */
  readonly parent?: FigureAcceptanceFile
  /** 案级检查结论；缺省时三项保持 `not_assessed`（写盘阶段没有全案输入）。 */
  readonly caseChecks?: Readonly<Record<CaseCheckName, FigureCheckReport>>
  /** 案级检查使用的权项绑定；随案级检查一起写入案件汇总，供复核重算。 */
  readonly claimBindings?: readonly CaseClaimBinding[]
  /** 验收写盘时使用的复核判据；给出时写入记录并参与摘要。 */
  readonly reviewCriteria?: FigureReviewCriteria
  /** 申请类型；v2 记录取自 artifact 的 PDIR，legacy 记录取调用方声明。 */
  readonly applicationType?: PatentType
  /** 单图内容、来源与用途标识。 */
  readonly content?: FigureContentIdentity
  /**
   * 证据等级覆盖：草稿定稿交付页以 legacy v1 制品承载时显式标 `draft`；
   * 缺省按 artifact 版本推导（v2 → pdir，v1 → basic）。
   */
  readonly evidenceGrade?: 'draft'
  /**
   * 渲染复核报告覆盖：draft 证据等级按草稿复核口径投影 `not-measured`；给出时取代
   * 五项检查中的 `renderCheck`。
   */
  readonly renderCheckOverride?: FigureCheckReport
}

/** 验收记录中不属于五项重算检查的形式结论。 */
export type FigureFormCheckReports = {
  /** 交付复核结论；缺省表示本次写盘没有交付复核证据。 */
  readonly deliveryReview?: FigureCheckReport
  /** 形式合规结论；缺省表示本次写盘没有合规证据。 */
  readonly compliance?: FigureCheckReport
}

/** 验收文件写出输入；v1 按渲染报告构造，v2 直接传入同一份重算结果。 */
export type FigureAcceptanceBuildInput = FigureAcceptanceBuildBase & (
  | {
    /** 已写入内容寻址存储的 legacy artifact。 */
    readonly artifact: LegacyDrawingArtifact
    /** 本次 SVG 渲染复核报告。 */
    readonly renderReport: RenderCheckReport
    /** 本次写盘的纸面净距判定；缺省时标注检查保持 `not_assessed`。 */
    readonly paperGapCheck?: PaperGapCheck
    /** 交付复核与形式合规结论；缺省时记录不含这两项。 */
    readonly formChecks?: FigureFormCheckReports
    readonly checks?: never
  }
  | {
    /** 已写入内容寻址存储的 PDIR v2 artifact。 */
    readonly artifact: DrawingArtifact
    /** 按 artifact 重算的五项检查；必须来自同一判据。 */
    readonly checks: FigureChecks
    /** 交付复核与形式合规结论；缺省时记录不含这两项。 */
    readonly formChecks?: FigureFormCheckReports
    readonly renderReport?: never
    readonly paperGapCheck?: never
  }
)

/**
 * 构造验收文件。
 * @param input - artifact、渲染报告与产出工具。
 * @returns 带完整 `recordDigest` 的验收文件。
 */
export function buildFigureAcceptanceFile(input: FigureAcceptanceBuildInput): FigureAcceptanceFileV2 {
  const parent = input.parent
  if (parent !== undefined && parent.version !== 2) {
    throw new FigureAcceptanceRecordError(
      'chain-mismatch',
      `上一版验收文件是版本 ${String(parent.version)}；本版写出版本 2，不能把旧版本记录带入新文件。`,
    )
  }
  if (parent !== undefined && parent.case.caseId !== input.artifact.caseId) {
    throw new FigureAcceptanceRecordError(
      'chain-mismatch',
      `上一版验收文件属于案件 ${parent.case.caseId}，不能追加图 ${String(input.artifact.figureNumber)}（${input.artifact.caseId}）`,
    )
  }
  const computedChecks: FigureChecks = input.checks === undefined
    ? buildLegacyFigureChecks(input.renderReport, input.artifact, input.paperGapCheck, input.formChecks)
    : withFormChecks(input.checks, input.formChecks)
  const checks: FigureChecks = input.renderCheckOverride === undefined
    ? computedChecks
    : { ...computedChecks, renderCheck: input.renderCheckOverride }
  const nextArtifactRef = artifactRef(input.artifact)
  const parentRecord = parent === undefined
    ? undefined
    : findParentFigureRecord(parent, input.artifact.figureNumber)
  if (input.evidenceGrade === 'draft' && input.artifact.version === 2) {
    throw new FigureAcceptanceRecordError(
      'shape-invalid',
      'draft 证据等级只用于 legacy v1 草稿交付页制品；v2 PDIR 制品固定为 pdir',
    )
  }
  const evidenceGrade: FigureEvidenceGrade = input.evidenceGrade ?? (input.artifact.version === 2 ? 'pdir' : 'basic')
  const applicationType = input.applicationType
    ?? (input.artifact.version === 2 ? input.artifact.pdir.document.applicationType : undefined)
  const recordBase = {
    version: 2 as const,
    scope: 'figure' as const,
    evidenceGrade,
    ...(parentRecord === undefined ? {} : { parentRecordDigest: parentRecord.recordDigest }),
    generatedBy: input.generatedBy,
    artifactRef: nextArtifactRef,
    artifactDigest: input.artifact.digests.artifactDigest,
    ...(applicationType === undefined ? {} : { applicationType }),
    ...(input.content === undefined ? {} : { content: input.content }),
    checks,
    manualReview: { status: 'pending' as const },
    ...(input.reviewCriteria === undefined ? {} : { reviewCriteria: input.reviewCriteria }),
  }
  const record: FigureAcceptanceRecordV2 = { ...recordBase, recordDigest: recordDigest(recordBase) }
  const caseFigures = mergeCaseFigures(parent, {
    figureNumber: input.artifact.figureNumber,
    artifactDigest: input.artifact.digests.artifactDigest,
    recordDigest: record.recordDigest,
  })
  const figureCountNote = caseFigures.length > 1 ? `本案共 ${String(caseFigures.length)} 张图。` : ''
  const caseRecord = {
    version: 2 as const,
    scope: 'case' as const,
    caseId: input.artifact.caseId,
    figures: caseFigures,
    checks: input.caseChecks ?? {
      setConsistency: notAssessedCheckReport('set-consistency', '验收写盘阶段不重新核对整案图集。'),
      claimReferenceCheck: notAssessedCheckReport('claim-reference-check', '验收写盘阶段不重新核对权项引用。'),
      claimRelationCheck: notAssessedCheckReport('claim-relation-check', '验收写盘阶段不重新核对权项关系。'),
    },
    ...(input.claimBindings === undefined || input.claimBindings.length === 0
      ? {}
      : { claimBindings: input.claimBindings }),
    summary: input.artifact.version === 2
      ? `图 ${String(input.artifact.figureNumber)} 的 PDIR 证据链；检查由 artifact 重算。${figureCountNote}`
      : evidenceGrade === 'draft'
        ? `图 ${String(input.artifact.figureNumber)} 的草稿定稿交付证据链（draft）；渲染复核、交付复核与形式合规通过，完整 PDIR 检查尚未评估。${figureCountNote}`
        : `图 ${String(input.artifact.figureNumber)} 的基础证据链（basic）；完整 PDIR 检查尚未评估。${figureCountNote}`,
  }
  const figures = parent === undefined
    ? [record]
    : mergeFigureRecords(parent, record, parentRecord, caseFigures)
  const fileBase = {
    version: 2 as const,
    ...(parent === undefined ? {} : { parentRecordDigest: parent.recordDigest }),
    generatedBy: input.generatedBy,
    figures,
    case: caseRecord,
  }
  const file: FigureAcceptanceFileV2 = { ...fileBase, recordDigest: recordDigest(fileBase) }
  if (parent !== undefined) assertFigureAcceptanceChain(parent, file)
  return file
}

/**
 * 在父文件中查找同图号记录；没有该图号时返回 undefined（允许把新图加入案级文件）。
 * @param parent - 上一版验收文件。
 * @param figureNumber - 目标图号。
 * @returns 父文件中的同图记录；不存在时 undefined。
 */
function findParentFigureRecord(parent: FigureAcceptanceFileV2, figureNumber: number): FigureAcceptanceRecordV2 | undefined {
  const digest = parent.case.figures.find(entry => entry.figureNumber === figureNumber)?.recordDigest
  if (digest === undefined) return undefined
  const record = parent.figures.find(candidate => candidate.recordDigest === digest)
  if (record === undefined) {
    throw new FigureAcceptanceRecordError('shape-invalid', `上一版验收文件缺少图 ${String(figureNumber)} 的记录`)
  }
  return record
}

/**
 * 合并图记录：同图号替换，新图号追加，其它图记录原样保留。
 * @param parent - 上一版验收文件。
 * @param record - 本次写出的图记录。
 * @param parentRecord - 父文件中同图号记录；新图号时为 undefined。
 * @param caseFigures - 合并后的案级图号表，用于按图号排序。
 * @returns 合并后的图记录列表，按图号升序。
 */
function mergeFigureRecords(
  parent: FigureAcceptanceFileV2,
  record: FigureAcceptanceRecordV2,
  parentRecord: FigureAcceptanceRecordV2 | undefined,
  caseFigures: FigureAcceptanceFile['case']['figures'],
): readonly FigureAcceptanceRecordV2[] {
  const merged = parentRecord === undefined
    ? [...parent.figures, record]
    : parent.figures.map(candidate => candidate.recordDigest === parentRecord.recordDigest ? record : candidate)
  const numberByDigest = new Map(caseFigures.map(entry => [entry.recordDigest, entry.figureNumber]))
  return [...merged].sort((left, right) =>
    (numberByDigest.get(left.recordDigest) ?? 0) - (numberByDigest.get(right.recordDigest) ?? 0))
}

/**
 * 合并案级图号表：同图号更新摘要，新图号追加，按图号排序。
 * @param parent - 上一版验收文件；首版省略。
 * @param entry - 本次图记录的汇总条目。
 * @returns 合并后的案级图号表。
 */
function mergeCaseFigures(
  parent: FigureAcceptanceFileV2 | undefined,
  entry: FigureAcceptanceFile['case']['figures'][number],
): readonly FigureAcceptanceFile['case']['figures'][number][] {
  if (parent === undefined) return [entry]
  const exists = parent.case.figures.some(candidate => candidate.figureNumber === entry.figureNumber)
  const merged = exists
    ? parent.case.figures.map(candidate => candidate.figureNumber === entry.figureNumber ? entry : candidate)
    : [...parent.case.figures, entry]
  return [...merged].sort((left, right) => left.figureNumber - right.figureNumber)
}

/**
 * 在上一版验收文件之后追加一版交付链记录。
 *
 * 新记录沿用上一版的检查与人工复核结论，只替换 `artifactRef`、`artifactDigest`
 * 并写入两级 `parentRecordDigest`；其他图的记录原样保留。调用方负责把返回的文件
 * 写到新路径，旧文件不改。
 * @param input - 上一版文件、追加了交付链哈希的新 artifact 与产出工具。
 * @returns 带完整摘要的新验收文件。
 * @throws FigureAcceptanceRecordError 图号对不上、父文件缺该图记录或追加关系不成立时。
 */
export function appendFigureAcceptanceVersion(input: {
  readonly parent: FigureAcceptanceFile
  readonly artifact: VersionedDrawingArtifact
  readonly generatedBy: { readonly tool: string; readonly version: string }
}): FigureAcceptanceFile {
  const nextRef = artifactRef(input.artifact)
  if (input.parent.version === 1) {
    const parentRecord = parentFigureRecord(input.parent, input.artifact.figureNumber)
    const recordBase: FigureAcceptanceRecordV1 = {
      ...parentRecord,
      artifactRef: nextRef,
      artifactDigest: input.artifact.digests.artifactDigest,
      parentRecordDigest: parentRecord.recordDigest,
    }
    const record: FigureAcceptanceRecordV1 = { ...recordBase, recordDigest: recordDigest(recordBase) }
    const figures = input.parent.figures.map(candidate =>
      candidate.recordDigest === parentRecord.recordDigest ? record : candidate)
    const caseFigures = input.parent.case.figures.map(entry =>
      entry.recordDigest === parentRecord.recordDigest ? { ...entry, recordDigest: record.recordDigest } : entry)
    const nextCase: CaseAcceptanceRecordV1 = { ...input.parent.case, figures: caseFigures }
    const fileBase = {
      version: 1 as const,
      parentRecordDigest: input.parent.recordDigest,
      generatedBy: input.generatedBy,
      figures,
      case: nextCase,
    }
    const file: FigureAcceptanceFileV1 = { ...fileBase, recordDigest: recordDigest(fileBase) }
    assertFigureAcceptanceChain(input.parent, file)
    return file
  }
  const parentRecord = parentFigureRecord(input.parent, input.artifact.figureNumber)
  const recordBase: FigureAcceptanceRecordV2 = {
    ...parentRecord,
    artifactRef: nextRef,
    artifactDigest: input.artifact.digests.artifactDigest,
    parentRecordDigest: parentRecord.recordDigest,
  }
  const record: FigureAcceptanceRecordV2 = { ...recordBase, recordDigest: recordDigest(recordBase) }
  const figures = input.parent.figures.map(candidate =>
    candidate.recordDigest === parentRecord.recordDigest ? record : candidate)
  const caseFigures = input.parent.case.figures.map(entry =>
    entry.recordDigest === parentRecord.recordDigest ? { ...entry, recordDigest: record.recordDigest } : entry)
  const nextCase: CaseAcceptanceRecordV2 = { ...input.parent.case, figures: caseFigures }
  const fileBase = {
    version: 2 as const,
    parentRecordDigest: input.parent.recordDigest,
    generatedBy: input.generatedBy,
    figures,
    case: nextCase,
  }
  const file: FigureAcceptanceFileV2 = { ...fileBase, recordDigest: recordDigest(fileBase) }
  assertFigureAcceptanceChain(input.parent, file)
  return file
}

/**
 * 在上一版验收文件中定位同一图号的记录。
 * @param parent - 上一版验收文件。
 * @param figureNumber - 要追加的图号。
 * @returns 该图号的图记录。
 * @throws FigureAcceptanceRecordError 父文件没有该图号，或图号表指向不存在的记录。
 */
function parentFigureRecord(parent: FigureAcceptanceFileV1, figureNumber: number): FigureAcceptanceRecordV1
function parentFigureRecord(parent: FigureAcceptanceFileV2, figureNumber: number): FigureAcceptanceRecordV2
function parentFigureRecord(parent: FigureAcceptanceFile, figureNumber: number): FigureAcceptanceRecord
function parentFigureRecord(parent: FigureAcceptanceFile, figureNumber: number): FigureAcceptanceRecord {
  const digest = parent.case.figures.find(entry => entry.figureNumber === figureNumber)?.recordDigest
  const record = parent.figures.find(candidate => candidate.recordDigest === digest)
  if (record === undefined) {
    throw new FigureAcceptanceRecordError(
      'chain-mismatch',
      `上一版验收文件没有图 ${String(figureNumber)} 的记录，不能追加该图的新版本`,
    )
  }
  return record
}

/** 把审批信封引用写回验收记录所需的输入。 */
export type FigureApprovalApplication = {
  /** 已通过 `parseFigureAcceptanceJson` 的验收文件。 */
  readonly file: FigureAcceptanceFile
  /** 多图文件用于定位记录；单图文件可省略。 */
  readonly figureNumber?: number
  /** `figure_review@<64 位摘要>`。 */
  readonly approvalReceiptRef: string
  /** 交付审批绑定的 artifactDigest；给出时与选定记录比对。 */
  readonly expectedArtifactDigest?: string
  /** 可选的复核备注。 */
  readonly note?: string
}

/**
 * 把审批信封引用写入选定图的 `manualReview`，并重算记录与文件摘要。
 *
 * 验收记录仍不是权威：receiptRef 只证明审批通道签发了绑定该图 artifact 的结论，
 * 成文前仍须重算检查与文件哈希。
 * @param input - 验收文件、图号、receiptRef 与备注。
 * @returns 新的验收文件；`figures` 中选定记录与 `case.figures` 的摘要同步更新。
 * @throws FigureAcceptanceRecordError 找不到唯一目标记录，或记录摘要已损坏。
 */
export function applyApprovalReceipt(input: FigureApprovalApplication): FigureAcceptanceFile {
  if (input.file.version === 1) return applyApprovalV1(input, input.file)
  return applyApprovalV2(input, input.file)
}

/**
 * 把审批引用写回 v1 验收文件。
 * @param input - 审批回填输入。
 * @param file - 版本 1 验收文件。
 * @returns 新的版本 1 验收文件。
 */
function applyApprovalV1(input: FigureApprovalApplication, file: FigureAcceptanceFileV1): FigureAcceptanceFileV1 {
  const target = selectRecord(file, input.figureNumber)
  assertApprovalArtifactDigest(input, target.record)
  const recordBase: FigureAcceptanceRecordV1 = {
    ...target.record,
    manualReview: approvedReview(input),
    parentRecordDigest: target.record.recordDigest,
  }
  const nextRecord: FigureAcceptanceRecordV1 = { ...recordBase, recordDigest: recordDigest(recordBase) }
  const figures = file.figures.map(record => record === target.record ? nextRecord : record)
  const caseFigures = updatedCaseFigures(file.case.figures, target, nextRecord, input.approvalReceiptRef)
  const nextCase: CaseAcceptanceRecordV1 = { ...file.case, figures: caseFigures }
  const fileBase = {
    ...file,
    parentRecordDigest: file.recordDigest,
    figures,
    case: nextCase,
  }
  const next: FigureAcceptanceFileV1 = { ...fileBase, recordDigest: recordDigest(fileBase) }
  assertFigureAcceptanceChain(file, next)
  return next
}

/**
 * 把审批引用写回 v2 验收文件，保留记录的证据等级与复核判据。
 * @param input - 审批回填输入。
 * @param file - 版本 2 验收文件。
 * @returns 新的版本 2 验收文件。
 */
function applyApprovalV2(input: FigureApprovalApplication, file: FigureAcceptanceFileV2): FigureAcceptanceFileV2 {
  const target = selectRecord(file, input.figureNumber)
  assertApprovalArtifactDigest(input, target.record)
  const recordBase: FigureAcceptanceRecordV2 = {
    ...target.record,
    manualReview: approvedReview(input),
    parentRecordDigest: target.record.recordDigest,
  }
  const nextRecord: FigureAcceptanceRecordV2 = { ...recordBase, recordDigest: recordDigest(recordBase) }
  const figures = file.figures.map(record => record === target.record ? nextRecord : record)
  const caseFigures = updatedCaseFigures(file.case.figures, target, nextRecord, input.approvalReceiptRef)
  const nextCase: CaseAcceptanceRecordV2 = { ...file.case, figures: caseFigures }
  const fileBase = {
    ...file,
    parentRecordDigest: file.recordDigest,
    figures,
    case: nextCase,
  }
  const next: FigureAcceptanceFileV2 = { ...fileBase, recordDigest: recordDigest(fileBase) }
  assertFigureAcceptanceChain(file, next)
  return next
}

/**
 * 校验审批绑定的 artifact 摘要与选定记录一致。
 * @param input - 审批回填输入。
 * @param record - 选定图记录。
 * @throws FigureAcceptanceRecordError 期望摘要与记录不符时。
 */
function assertApprovalArtifactDigest(
  input: FigureApprovalApplication,
  record: FigureAcceptanceRecord,
): void {
  if (input.expectedArtifactDigest !== undefined && record.artifactDigest !== input.expectedArtifactDigest) {
    throw new FigureAcceptanceRecordError(
      'digest-mismatch',
      `验收记录的 artifactDigest ${record.artifactDigest} 与审批绑定的 ${input.expectedArtifactDigest} 不符`,
    )
  }
}

/**
 * 构造人工复核结论。
 * @param input - 审批回填输入。
 * @returns 已批准的 manualReview 字段。
 */
function approvedReview(input: FigureApprovalApplication): FigureAcceptanceRecord['manualReview'] {
  return {
    status: 'approved',
    approvalReceiptRef: input.approvalReceiptRef,
    ...(input.note === undefined ? {} : { note: input.note }),
  }
}

/**
 * 同步案件图号表中选定记录的摘要。
 * @param entries - 原案件图号表。
 * @param target - 选定记录及索引。
 * @param nextRecord - 新图记录。
 * @param approvalReceiptRef - 审批引用，仅用于不可达分支的诊断。
 * @returns 更新后的案件图号表。
 * @throws FigureAcceptanceRecordError 选中项与记录摘要不一致时。
 */
function updatedCaseFigures<TRecord extends FigureAcceptanceRecord>(
  entries: FigureAcceptanceFile['case']['figures'],
  target: SelectedRecord<TRecord>,
  nextRecord: TRecord,
  approvalReceiptRef: string,
): FigureAcceptanceFile['case']['figures'] {
  const caseFigures = entries.map((entry, index) =>
    index === target.index && entry.recordDigest === target.record.recordDigest
      ? { ...entry, recordDigest: nextRecord.recordDigest }
      : entry)
  /* v8 ignore next 3 -- selectRecord 选中的 case 条目与 figures 记录同摘要，替换后必然相等。 */
  if (caseFigures[target.index]?.recordDigest !== nextRecord.recordDigest) {
    throw new FigureAcceptanceRecordError('shape-invalid', `验收文件缺少 ${approvalReceiptRef} 对应的案件图号记录`)
  }
  return caseFigures
}

/** 选定的验收记录及其在案件图号表中的位置。 */
type SelectedRecord<TRecord extends FigureAcceptanceRecord = FigureAcceptanceRecord> = {
  readonly record: TRecord
  readonly index: number
}

/**
 * 按图号或单图文件选定唯一记录。
 * @param file - 验收文件。
 * @param figureNumber - 可选图号。
 * @returns 记录与其在 `case.figures` 中的位置。
 * @throws FigureAcceptanceRecordError 文件含多图但未给图号，或图号找不到记录。
 */
function selectRecord(file: FigureAcceptanceFileV1, figureNumber: number | undefined): SelectedRecord<FigureAcceptanceRecordV1>
function selectRecord(file: FigureAcceptanceFileV2, figureNumber: number | undefined): SelectedRecord<FigureAcceptanceRecordV2>
function selectRecord(file: FigureAcceptanceFile, figureNumber: number | undefined): SelectedRecord
function selectRecord(file: FigureAcceptanceFile, figureNumber: number | undefined): SelectedRecord {
  if (file.figures.length === 1 && figureNumber === undefined) {
    const record = file.figures[0]
    /* v8 ignore next 3 -- figures.length === 1 时首项必然存在。 */
    if (record === undefined) {
      throw new FigureAcceptanceRecordError('shape-invalid', '验收文件没有图记录')
    }
    const index = file.case.figures.findIndex(entry => entry.recordDigest === record.recordDigest)
    if (index < 0) {
      throw new FigureAcceptanceRecordError('shape-invalid', '验收文件的图记录未登记到案件图号表')
    }
    return { record, index }
  }
  if (figureNumber === undefined) {
    throw new FigureAcceptanceRecordError('shape-invalid', '验收文件含多图记录，必须给出 figure_number')
  }
  const index = file.case.figures.findIndex(entry => entry.figureNumber === figureNumber)
  if (index < 0) {
    throw new FigureAcceptanceRecordError('shape-invalid', `验收文件没有图 ${String(figureNumber)} 的记录`)
  }
  const recordDigestOfFigure = file.case.figures[index]?.recordDigest
  const record = file.figures.find(candidate => candidate.recordDigest === recordDigestOfFigure)
  if (record === undefined) {
    throw new FigureAcceptanceRecordError('shape-invalid', `验收文件没有图 ${String(figureNumber)} 的记录`)
  }
  return { record, index }
}

/**
 * 写出验收文件；同一路径覆盖写，调用方负责版本链的 parent 选择。
 * @param path - 输出路径。
 * @param file - 已构造的验收文件。
 */
export async function writeFigureAcceptanceFile(path: string, file: FigureAcceptanceFile): Promise<void> {
  await writeFileAtomic(path, `${JSON.stringify(file, null, 2)}\n`, { mode: 0o644 })
}

/**
 * 构造 legacy v1 的五项检查；只有渲染复核可重算，其余四项保持 `not_assessed`。
 *
 * 验收写盘与成文重算共用同一构造，避免两条路径对同一份渲染报告给出不同摘要。
 * @param report - 本次渲染复核报告；缺省表示无可重算的渲染输入。
 * @param artifact - 产出该图的 legacy artifact；给出时按环境字体摘要区分可复现性原因。
 * @param paperGapCheck - 本次写盘的纸面净距判定；缺省时标注检查保持 `not_assessed`。
 * @param formChecks - 交付复核与形式合规结论；缺省时记录不含这两项。
 * @returns 五项检查，未执行项写 `not_assessed` 并给出原因。
 */
export function buildLegacyFigureChecks(
  report: RenderCheckReport | undefined,
  artifact?: LegacyDrawingArtifact,
  paperGapCheck?: PaperGapCheck,
  formChecks?: FigureFormCheckReports,
): FigureChecks {
  return withFormChecks({
    renderCheck: report === undefined
      ? notAssessedCheckReport('render-check', 'legacy inputContent 未包含可复核的 SVG。')
      : renderCheckReport(report),
    annotationCheck: paperGapCheck === undefined
      ? notAssessedCheckReport('annotation-check', '本次写盘未提供纸面净距量测。')
      : paperGapCheckReport(paperGapCheck),
    analysisComparison: notAssessedCheckReport('analysis-comparison', '验收写盘阶段不重新比对分析结果。'),
    reproducibilityCheck: reproducibilityCheckReport(artifact),
    evidenceCheck: { ...notAssessedCheckReport('evidence-check', '旧通路没有可重算的逐对象证据。'), objects: [] },
  }, formChecks)
}

/**
 * 把交付复核与形式合规结论并入检查集合；缺省字段不写入，旧记录不受影响。
 * @param checks - 五项重算检查。
 * @param form - 交付复核与形式合规报告。
 * @returns 含可选形式结论的检查集合。
 */
function withFormChecks(checks: FigureChecks, form: FigureFormCheckReports | undefined): FigureChecks {
  if (form === undefined) return checks
  return {
    ...checks,
    ...(form.deliveryReview === undefined ? {} : { deliveryReview: form.deliveryReview }),
    ...(form.compliance === undefined ? {} : { compliance: form.compliance }),
  }
}

/**
 * 可复现性检查在未重跑渲染时保持 `not_assessed`；字体摘要决定原因。
 * @param artifact - legacy artifact；缺省表示调用方未提供环境事实。
 * @returns `not_assessed` 报告。
 */
function reproducibilityCheckReport(artifact: LegacyDrawingArtifact | undefined): FigureCheckReport {
  if (artifact === undefined) {
    return notAssessedCheckReport('reproducibility-check', '验收写盘阶段不重跑渲染。')
  }
  return fontDigestState(artifact.engine) === 'missing'
    ? notAssessedCheckReport('reproducibility-check', '环境未记录实际字体文件摘要，不能承诺字节级可复现。')
    : notAssessedCheckReport('reproducibility-check', '验收写盘阶段不重跑渲染；环境摘要已记录实际字体文件。')
}

/**
 * 把交付复核发现与形式合规口径写成验收记录里的两份报告。
 *
 * 交付复核未启用时写 `not_assessed`，而不是省略：验收记录必须能区分「没有阻断项」
 * 与「没有复核」。形式合规的输入（色彩策略、图号、摘要附图）不经过本工具，因此
 * 始终记为 `not_assessed`，并写明缺的是哪组证据。
 * @param findings - 本次交付复核发现。
 * @param reviewed - 本次是否启用了交付复核。
 * @returns 交付复核与形式合规报告。
 */
export function buildFigureFormChecks(
  findings: readonly DeliveryFinding[],
  reviewed: boolean,
): { readonly deliveryReview: FigureCheckReport; readonly compliance: FigureCheckReport } {
  const mapped = findings.map((finding) => {
    let severity: FigureFinding['severity']
    if (finding.notAssessed === true) severity = 'manual'
    else if (finding.advisory === true) severity = 'advisory'
    else severity = 'blocking'
    return {
      check: finding.check,
      severity,
      message: finding.message,
    }
  })
  const blocking = mapped.filter(finding => finding.severity === 'blocking').length
  const manual = mapped.filter(finding => finding.severity === 'manual').length
  const advisory = mapped.length - blocking - manual
  let summary = '交付复核无阻断项。'
  if (blocking > 0 && advisory > 0) {
    summary = `交付复核有 ${String(blocking)} 条阻断项、${String(advisory)} 条提示。`
  } else if (blocking > 0) {
    summary = `交付复核有 ${String(blocking)} 条阻断项。`
  } else if (manual > 0) {
    summary = `交付复核有 ${String(manual)} 项未评估（需人工确认）${advisory > 0 ? `，${String(advisory)} 条提示` : ''}。`
  } else if (advisory > 0) {
    summary = `交付复核无阻断项，${String(advisory)} 条提示。`
  }
  let deliveryReview: FigureCheckReport
  if (reviewed) {
    let status: FigureCheckReport['status']
    if (blocking > 0) status = 'failed'
    else if (manual > 0) status = 'not_assessed'
    else status = 'passed'
    deliveryReview = {
      status,
      findings: mapped,
      assessmentIssues: mapped
        .filter(finding => finding.severity === 'manual')
        .map(finding => ({
          code: 'not-assessed' as const,
          check: finding.check,
          message: finding.message,
        })),
      summary,
    }
  } else {
    deliveryReview = notAssessedCheckReport('delivery-review', '本次复核未启用交付复核。')
  }
  return {
    deliveryReview,
    compliance: notAssessedCheckReport(
      'compliance',
      '本次复核未提供色彩策略、图号与摘要附图证据；形式合规未评估。',
    ),
  }
}

/**
 * 把纸面净距判定转换为标注检查报告。
 *
 * 本次只量测纸面净距，标注几何、关联与锚点仍未评估，因此完成状态保持
 * `not_assessed`；主附图的阻断发现把报告提升为 `failed`，摘要附图的 `advisory`
 * 不改变状态。
 * @param check - 一个版式的纸面净距判定。
 * @returns 标注检查报告。
 */
function paperGapCheckReport(check: PaperGapCheck): FigureCheckReport {
  const findings: FigureFinding[] = check.findings.map(finding => ({
    check: finding.check,
    severity: finding.severity,
    message: finding.message,
  }))
  const layout = check.layout === 'main-sheet' ? '主附图' : '摘要附图'
  const status = aggregateFigureStatus([{ check: 'annotation-check', status: 'not_assessed' }], findings)
  const blocking = findings.filter(finding => finding.severity === 'blocking').length
  const advisory = findings.length - blocking
  const summary = check.status === 'not_assessed'
    ? `${layout}版式没有可判定的纸面净距量测；标注几何、关联与锚点尚未评估。`
    : blocking > 0
      ? `${layout}版式有 ${String(blocking)} 条纸面净距低于下限；标注几何、关联与锚点尚未评估。`
      : advisory > 0
        ? `${layout}版式有 ${String(advisory)} 条纸面净距提示；标注几何、关联与锚点尚未评估。`
        : `${layout}版式纸面净距达到下限 ${String(check.minMm)} 毫米；标注几何、关联与锚点尚未评估。`
  return { status, findings, assessmentIssues: [], summary }
}

/**
 * 构造未评估报告；验收写盘与 v2 重检共用同一形状。
 * @param check - 检查标识。
 * @param reason - 未评估原因。
 * @returns `not_assessed` 报告。
 */
export function notAssessedCheckReport(check: string, reason: string): FigureCheckReport {
  return {
    status: 'not_assessed',
    findings: [],
    assessmentIssues: [{ code: 'not-assessed', check, message: reason }],
    summary: reason,
  }
}
