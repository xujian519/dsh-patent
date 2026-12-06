/**
 * 附图审批凭证的纯类型。
 *
 * `ApprovalReceipt` 由宿主审批服务签发，绑定案件、审批范围与对应摘要；
 * `receiptRef` 只对不含自身的 canonical receipt 计算，保存在外部信封中。模型、
 * 制图员与普通文件写入工具都不能签发 receipt，普通 JSON 字段也不构成证据。
 * @module @deepseek-ai/dsh-patent-core/figure/approval
 */

import { brandString } from '@deepseek-ai/dsh-brand'
import { receiptRef } from './digest.ts'
import type { CaseId } from './pdir.ts'

/** 四类审批范围：规划、语义、交付与单条证据确认。 */
export type ApprovalScope = 'figure-plan' | 'figure-semantic' | 'figure-delivery' | 'evidence-confirmation'

/** 审批结论。 */
export type ApprovalDecision = 'approved' | 'rejected'

/** 不含 `receiptRef` 的待签发内容；receiptRef 只覆盖这份 payload。 */
export type ApprovalReceiptBase = {
  readonly version: 1
  readonly caseId: CaseId
  readonly scope: ApprovalScope
  readonly decision: ApprovalDecision
  readonly reviewer: string
  /** 审批时间（ISO 8601）。 */
  readonly reviewedAt: string
  /** 签证方标识；由宿主审批服务写入，模型输入不能覆盖。 */
  readonly issuer: string
}

/** 按 scope 绑定不同摘要的审批内容。 */
export type ApprovalReceipt = ApprovalReceiptBase & (
  | { readonly scope: 'figure-plan'; readonly planDigest: string }
  | { readonly scope: 'figure-semantic'; readonly semanticDigest: string }
  | {
    readonly scope: 'figure-delivery'
    readonly artifactDigest: string
    readonly semanticDigest: string
    readonly deliveredSvgSha256: string
  }
  | { readonly scope: 'evidence-confirmation'; readonly evidenceDigest: string }
)

/** 可信存储中的审批信封；`receiptRef` 是 `figure_review@<完整 64 位 sha256>`。 */
export type ApprovalReceiptEnvelope = {
  readonly version: 1
  readonly receiptRef: string
  readonly receipt: ApprovalReceipt
}

/** 已发布的审批信封版本。 */
export type ApprovalReceiptVersion = ApprovalReceiptEnvelope['version']

/**
 * 把工具面的案件 id 字符串标记为 {@link CaseId}。
 * @param value - 调用方给出的案件 id。
 * @returns 同一字符串的 branded 视图；空值由 receipt 校验拒绝。
 */
export function approvalCaseId(value: string): CaseId {
  return brandString<CaseId>(value)
}

/** 可信存储中的审批信封引用语法。 */
const RECEIPT_REF_PATTERN = /^figure_review@[0-9a-f]{64}$/

const SHA256_PATTERN = /^[0-9a-f]{64}$/

const APPROVAL_SCOPES: ReadonlySet<string> = new Set<ApprovalScope>([
  'figure-plan',
  'figure-semantic',
  'figure-delivery',
  'evidence-confirmation',
])

/** 审批信封版本或内容不可用。 */
export class ApprovalReceiptError extends Error {
  /** 稳定错误分类。 */
  readonly code: 'shape-invalid' | 'version-unsupported' | 'receipt-ref-mismatch'

  /**
   * @param code - 稳定错误分类。
   * @param message - 面向调用方的具体原因。
   */
  constructor(code: ApprovalReceiptError['code'], message: string) {
    super(message)
    this.name = 'ApprovalReceiptError'
    this.code = code
  }
}

/**
 * 读取审批信封版本号；未知版本直接拒绝。
 * @param value - 已解析的 JSON 对象。
 * @returns 已发布的版本号。
 * @throws ApprovalReceiptError 版本缺失或未发布。
 */
export function readApprovalReceiptVersion(value: { readonly version?: unknown }): ApprovalReceiptVersion {
  if (value.version === 1) return 1
  throw new ApprovalReceiptError(
    'version-unsupported',
    `不支持的审批信封版本 ${String(value.version)}；只接受 1`,
  )
}

/**
 * 校验审批内容：字段、摘要格式与审批时间。
 * @param receipt - 已解析的 receipt。
 * @throws ApprovalReceiptError 形状或摘要格式不合法。
 */
export function assertApprovalReceipt(receipt: ApprovalReceipt): void {
  validateApprovalReceipt(receipt)
}

/**
 * 校验未经类型系统证明的 receipt 内容。
 * @param value - 来自 JSON.parse 或调用方的候选值。
 * @throws ApprovalReceiptError 形状或摘要格式不合法。
 */
function validateApprovalReceipt(value: unknown): void {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ApprovalReceiptError('shape-invalid', '审批 receipt 必须是 JSON 对象')
  }
  const record = value as Record<string, unknown>
  const caseId = record['caseId']
  if (typeof caseId !== 'string' || caseId.length === 0) {
    throw new ApprovalReceiptError('shape-invalid', '审批 receipt 缺少 caseId')
  }
  const scope = record['scope']
  if (typeof scope !== 'string' || !APPROVAL_SCOPES.has(scope)) {
    throw new ApprovalReceiptError('shape-invalid', `审批 receipt 的 scope 不合法：${String(scope)}`)
  }
  const decision = record['decision']
  if (decision !== 'approved' && decision !== 'rejected') {
    throw new ApprovalReceiptError('shape-invalid', `审批 receipt 的 decision 不合法：${String(decision)}`)
  }
  for (const field of ['reviewer', 'issuer'] as const) {
    const text = record[field]
    if (typeof text !== 'string' || text.length === 0) {
      throw new ApprovalReceiptError('shape-invalid', `审批 receipt 缺少 ${field}`)
    }
  }
  const reviewedAt = record['reviewedAt']
  if (typeof reviewedAt !== 'string' || Number.isNaN(Date.parse(reviewedAt))) {
    throw new ApprovalReceiptError('shape-invalid', '审批 receipt 的 reviewedAt 必须是 ISO 8601 时间')
  }
  switch (scope) {
    case 'figure-plan':
      assertDigest(record['planDigest'], 'planDigest')
      break
    case 'figure-semantic':
      assertDigest(record['semanticDigest'], 'semanticDigest')
      break
    case 'figure-delivery':
      assertDigest(record['artifactDigest'], 'artifactDigest')
      assertDigest(record['semanticDigest'], 'semanticDigest')
      assertDigest(record['deliveredSvgSha256'], 'deliveredSvgSha256')
      break
    case 'evidence-confirmation':
      assertDigest(record['evidenceDigest'], 'evidenceDigest')
      break
  }
}

/**
 * 校验审批信封：版本、引用语法，以及 receiptRef 与实际内容一致。
 * @param envelope - 已解析的信封。
 * @throws ApprovalReceiptError 版本未发布、引用格式错误或 receiptRef 不符。
 */
export function assertApprovalReceiptEnvelope(envelope: ApprovalReceiptEnvelope): void {
  validateApprovalReceiptEnvelope(envelope)
}

/**
 * 校验未经类型系统证明的信封内容。
 * @param value - 来自 JSON.parse 或调用方的候选值。
 * @throws ApprovalReceiptError 版本未发布、引用格式错误或 receiptRef 不符。
 */
function validateApprovalReceiptEnvelope(value: unknown): void {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ApprovalReceiptError('shape-invalid', '审批信封必须是 JSON 对象')
  }
  const record = value as Record<string, unknown>
  readApprovalReceiptVersion(record)
  const ref = record['receiptRef']
  if (typeof ref !== 'string' || !RECEIPT_REF_PATTERN.test(ref)) {
    throw new ApprovalReceiptError(
      'shape-invalid',
      `审批信封的 receiptRef 必须是 figure_review@<64 位摘要>：${String(ref)}`,
    )
  }
  const receiptValue = record['receipt']
  validateApprovalReceipt(receiptValue)
  const receipt = receiptValue as ApprovalReceipt
  const actual = receiptRef(receipt)
  if (actual !== ref) {
    throw new ApprovalReceiptError('receipt-ref-mismatch', `审批信封的 receiptRef ${ref} 与内容 ${actual} 不符`)
  }
}

/**
 * 解析并校验审批信封 JSON。
 * @param text - 信封正文。
 * @returns 已校验的信封。
 * @throws ApprovalReceiptError JSON 非法、版本未发布或内容不符。
 */
export function parseApprovalReceiptEnvelopeJson(text: string): ApprovalReceiptEnvelope {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new ApprovalReceiptError('shape-invalid', '审批信封不是合法 JSON')
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new ApprovalReceiptError('shape-invalid', '审批信封必须是 JSON 对象')
  }
  const envelope = parsed as ApprovalReceiptEnvelope
  assertApprovalReceiptEnvelope(envelope)
  return envelope
}

/**
 * 校验一个摘要字段是完整 64 位小写十六进制。
 * @param value - 摘要字段。
 * @param field - 字段名，用于错误消息。
 * @throws ApprovalReceiptError 摘要缺失或格式不合法。
 */
function assertDigest(value: unknown, field: string): void {
  if (typeof value !== 'string' || !SHA256_PATTERN.test(value)) {
    throw new ApprovalReceiptError('shape-invalid', `审批 receipt 的 ${field} 必须是完整 64 位摘要`)
  }
}

/** verifier 需要匹配的预期摘要；与实际 receipt 的 scope 一起校验。 */
export type ApprovalExpectation =
  | { readonly scope: 'figure-plan'; readonly planDigest: string }
  | { readonly scope: 'figure-semantic'; readonly semanticDigest: string }
  | {
    readonly scope: 'figure-delivery'
    readonly artifactDigest: string
    readonly semanticDigest: string
    readonly deliveredSvgSha256: string
  }
  | { readonly scope: 'evidence-confirmation'; readonly evidenceDigest: string }
