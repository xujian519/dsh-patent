/**
 * 附图审批凭证的纯类型。
 *
 * `ApprovalReceipt` 由宿主审批服务签发，绑定案件、审批范围与对应摘要；
 * `receiptRef` 只对不含自身的 canonical receipt 计算，保存在外部信封中。模型、
 * 制图员与普通文件写入工具都不能签发 receipt，普通 JSON 字段也不构成证据。
 * @module @deepseek-ai/dsh-patent-core/figure/approval
 */

import { createHmac, timingSafeEqual } from 'node:crypto'
import { brandString } from '@deepseek-ai/dsh-brand'
import { asRecord } from '@deepseek-ai/dsh-value'
import { canonicalJson, receiptRef } from './digest.ts'
import type { CaseId } from './pdir.ts'
import type { InsightConfirmationPayload } from '../pfie/types.ts'

const APPROVAL_SCOPE_NAMES = [
  'figure-plan',
  'figure-semantic',
  'figure-delivery',
  'evidence-confirmation',
  'filing-formal',
  'cad-admission-waiver',
  'insight-confirmation',
] as const

/** 七类审批范围，含独立 CAD 准入豁免授权与发明认知确认。 */
export type ApprovalScope = (typeof APPROVAL_SCOPE_NAMES)[number]

/** 审批结论。 */
export type ApprovalDecision = 'approved' | 'rejected'

/** 每个审批范围各自绑定的摘要字段；receipt 与校验期望共用。 */
export type ApprovalScopeDigest =
  | { readonly scope: 'figure-plan'; readonly planDigest: string }
  | { readonly scope: 'figure-semantic'; readonly semanticDigest: string }
  | {
    readonly scope: 'figure-delivery'
    readonly artifactDigest: string
    readonly semanticDigest: string
    readonly deliveredSvgSha256: string
  }
  | { readonly scope: 'evidence-confirmation'; readonly evidenceDigest: string }
  | { readonly scope: 'cad-admission-waiver'; readonly waiverDigest: string }
  | {
    readonly scope: 'filing-formal'
    readonly deliveryProfile: 'formal'
    /** 当前草案的版本化投影摘要（`sha256:<64 hex>`）。 */
    readonly draftDigest: string
  }
  | InsightConfirmationPayload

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
export type ApprovalReceipt = ApprovalReceiptBase & ApprovalScopeDigest

/** 可信存储中的审批信封；`receiptRef` 是 `figure_review@<完整 64 位 sha256>`。 */
export type ApprovalReceiptEnvelope = {
  readonly version: 1
  readonly receiptRef: string
  readonly receipt: SignedApprovalReceipt
}

/**
 * 已签发的审批 receipt；`signature` 是部署密钥对排除自身的 canonical receipt 计算的
 * HMAC-SHA256。签发方字符串只是展示与可信名单校验，签名才是防伪依据。
 */
export type SignedApprovalReceipt = ApprovalReceipt & {
  readonly signature?: string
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
const RECEIPT_REF_PATTERN = /^(?:figure_review|insight_confirmation)@[0-9a-f]{64}$/

const SHA256_PATTERN = /^[0-9a-f]{64}$/

/** 每个审批范围必须携带的摘要字段，与 {@link ApprovalScopeDigest} 一一对应。 */
const APPROVAL_SCOPE_DIGEST_FIELDS: Readonly<Record<ApprovalScope, readonly string[]>> = {
  'figure-plan': ['planDigest'],
  'figure-semantic': ['semanticDigest'],
  'figure-delivery': ['artifactDigest', 'semanticDigest', 'deliveredSvgSha256'],
  'evidence-confirmation': ['evidenceDigest'],
  'filing-formal': ['draftDigest'],
  'cad-admission-waiver': ['waiverDigest'],
  'insight-confirmation': [],
}

/**
 * 每个审批范围写入的制品名。
 * @param scope - 审批范围。
 * @returns 附图相关范围使用 `figure_review`，发明认知确认使用 `insight_confirmation`。
 */
export function approvalArtifactName(scope: ApprovalScope): 'figure_review' | 'insight_confirmation' {
  return scope === 'insight-confirmation' ? 'insight_confirmation' : 'figure_review'
}

/** 审批信封版本或内容不可用。 */
export class ApprovalReceiptError extends Error {
  /** 稳定错误分类。 */
  readonly code: 'shape-invalid' | 'version-unsupported' | 'receipt-ref-mismatch' | 'signature-invalid'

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
  if (record['version'] !== 1) {
    throw new ApprovalReceiptError(
      'version-unsupported',
      `不支持的审批 receipt 版本 ${String(record['version'])}；只接受 1`,
    )
  }
  const caseId = record['caseId']
  if (typeof caseId !== 'string' || caseId.length === 0) {
    throw new ApprovalReceiptError('shape-invalid', '审批 receipt 缺少 caseId')
  }
  const scope = APPROVAL_SCOPE_NAMES.find(name => name === record['scope'])
  if (scope === undefined) {
    throw new ApprovalReceiptError('shape-invalid', `审批 receipt 的 scope 不合法：${String(record['scope'])}`)
  }
  const decision = record['decision']
  if (decision !== 'approved' && decision !== 'rejected') {
    throw new ApprovalReceiptError('shape-invalid', `审批 receipt 的 decision 不合法：${String(decision)}`)
  }
  for (const field of ['reviewer', 'issuer'] as const) {
    const text = record[field]
    if (typeof text !== 'string' || text.trim().length === 0) {
      throw new ApprovalReceiptError('shape-invalid', `审批 receipt 缺少 ${field}`)
    }
  }
  const reviewedAt = record['reviewedAt']
  if (typeof reviewedAt !== 'string' || Number.isNaN(Date.parse(reviewedAt))) {
    throw new ApprovalReceiptError('shape-invalid', '审批 receipt 的 reviewedAt 必须是 ISO 8601 时间')
  }
  if (scope === 'filing-formal') {
    if (record['deliveryProfile'] !== 'formal') {
      throw new ApprovalReceiptError('shape-invalid', '审批 receipt 的 deliveryProfile 必须为 formal')
    }
    const draftDigest = record['draftDigest']
    if (typeof draftDigest !== 'string' || !/^sha256:[0-9a-f]{64}$/u.test(draftDigest)) {
      throw new ApprovalReceiptError('shape-invalid', '审批 receipt 的 draftDigest 必须是 sha256:<64 位摘要>')
    }
  } else if (scope === 'insight-confirmation') {
    validateInsightConfirmationPayload(record)
  } else {
    for (const field of APPROVAL_SCOPE_DIGEST_FIELDS[scope]) assertDigest(record[field], field)
  }
  const signature = record['signature']
  if (signature !== undefined && (typeof signature !== 'string' || !SHA256_PATTERN.test(signature))) {
    throw new ApprovalReceiptError('shape-invalid', '审批 receipt 的 signature 必须是完整 64 位摘要')
  }
}

/** 读取非空字符串的字段值。 */
function isNonEmptyText(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

/**
 * 校验 `insight-confirmation` 范围的凭证内容。
 * @param record - 待校验的 receipt 记录。
 * @throws ApprovalReceiptError 字段缺失、形状非法或 id 重复。
 */
function validateInsightConfirmationPayload(record: Record<string, unknown>): void {
  assertDigest(record['pfeDigest'], 'pfeDigest')
  assertDigest(record['sourceDigest'], 'sourceDigest')
  const units = record['confirmedUnits']
  if (!Array.isArray(units)) {
    throw new ApprovalReceiptError('shape-invalid', '审批 receipt 的 confirmedUnits 必须是数组')
  }
  const unitIds = new Set<string>()
  for (const [index, raw] of units.entries()) {
    const item = asRecord(raw)
    if (item === null) {
      throw new ApprovalReceiptError('shape-invalid', `审批 receipt 的 confirmedUnits 第 ${index + 1} 项不是对象`)
    }
    const unitId = item['unitId']
    if (!isNonEmptyText(unitId) || !isNonEmptyText(item['insight'])) {
      throw new ApprovalReceiptError('shape-invalid', `审批 receipt 的 confirmedUnits 第 ${index + 1} 项缺少非空 unitId 或 insight`)
    }
    if (unitIds.has(unitId)) {
      throw new ApprovalReceiptError('shape-invalid', `审批 receipt 的 confirmedUnits 含有重复节点 ${unitId}`)
    }
    unitIds.add(unitId)
  }
  const candidates = record['acceptedCandidates']
  if (!Array.isArray(candidates)) {
    throw new ApprovalReceiptError('shape-invalid', '审批 receipt 的 acceptedCandidates 必须是数组')
  }
  const candidateIds = new Set<string>()
  const resultIds = new Set<string>()
  const fillTargets = new Set<string>()
  for (const [index, raw] of candidates.entries()) {
    validateInsightCandidate(raw, index, candidateIds, resultIds, fillTargets)
  }
  if (units.length === 0 && candidates.length === 0) {
    throw new ApprovalReceiptError('shape-invalid', '审批 receipt 的 confirmedUnits 与 acceptedCandidates 不能同时为空')
  }
}

/**
 * 校验一条被采纳候选的形状与摘要格式。
 * @param raw - acceptedCandidates 中的一项。
 * @param index - 数组下标（0 基），用于错误说明。
 * @param candidateIds - 已出现的候选 id 集合。
 * @param resultIds - 已分配的 new-unit 目标 id 集合。
 * @param fillTargets - 已出现的 fill-insight 目标节点 id 集合。
 * @throws ApprovalReceiptError 字段缺失、形状非法或 id 重复。
 */
function validateInsightCandidate(
  raw: unknown,
  index: number,
  candidateIds: Set<string>,
  resultIds: Set<string>,
  fillTargets: Set<string>,
): void {
  const label = `审批 receipt 的 acceptedCandidates 第 ${index + 1} 项`
  const item = asRecord(raw)
  if (item === null) throw new ApprovalReceiptError('shape-invalid', `${label}不是对象`)
  const candidateId = item['candidateId']
  if (!isNonEmptyText(candidateId) || !isNonEmptyText(item['sourceUnitId']) || !isNonEmptyText(item['insight'])) {
    throw new ApprovalReceiptError('shape-invalid', `${label}缺少非空 candidateId、sourceUnitId 或 insight`)
  }
  if (candidateIds.has(candidateId)) {
    throw new ApprovalReceiptError('shape-invalid', `${label}的 candidateId 重复：${candidateId}`)
  }
  candidateIds.add(candidateId)
  assertDigest(item['candidateDigest'], `${label}的 candidateDigest`)
  if (item['problem'] !== undefined && !isNonEmptyText(item['problem'])) {
    throw new ApprovalReceiptError('shape-invalid', `${label}的 problem 不是非空字符串`)
  }
  for (const field of ['features', 'effects'] as const) {
    const value = item[field]
    if (value === undefined) continue
    if (!Array.isArray(value) || value.some(entry => !isNonEmptyText(entry))) {
      throw new ApprovalReceiptError('shape-invalid', `${label}的 ${field} 必须是非空字符串数组`)
    }
  }
  const target = asRecord(item['target'])
  if (target === null) throw new ApprovalReceiptError('shape-invalid', `${label}的 target 不是对象`)
  if (target['kind'] === 'fill-insight') {
    const unitId = target['unitId']
    if (!isNonEmptyText(unitId)) {
      throw new ApprovalReceiptError('shape-invalid', `${label}的 fill-insight 目标缺少非空 unitId`)
    }
    if (fillTargets.has(unitId)) {
      throw new ApprovalReceiptError('shape-invalid', `${label}重复指向 fill-insight 目标 ${unitId}`)
    }
    fillTargets.add(unitId)
    return
  }
  if (target['kind'] === 'new-unit') {
    const resultUnitId = target['resultUnitId']
    if (!isNonEmptyText(resultUnitId)) {
      throw new ApprovalReceiptError('shape-invalid', `${label}的 new-unit 目标缺少非空 resultUnitId`)
    }
    if (!isNonEmptyText(item['problem'])) {
      throw new ApprovalReceiptError('shape-invalid', `${label}的 new-unit 目标缺少非空 problem`)
    }
    if (target['parentId'] !== undefined && !isNonEmptyText(target['parentId'])) {
      throw new ApprovalReceiptError('shape-invalid', `${label}的 new-unit 目标 parentId 不是非空字符串`)
    }
    if (resultIds.has(resultUnitId)) {
      throw new ApprovalReceiptError('shape-invalid', `${label}的 resultUnitId 重复：${resultUnitId}`)
    }
    resultIds.add(resultUnitId)
    return
  }
  throw new ApprovalReceiptError('shape-invalid', `${label}的 target.kind 必须是 fill-insight 或 new-unit`)
}

/**
 * 拒绝空签名密钥。
 *
 * 空密钥的 HMAC 任何调用方都能重算，签不出可防伪的 receipt；把它当配置错误拒绝，
 * 而不是让签发与校验一起退化成无签名。
 * @param key - 部署配置的签名密钥。
 * @throws ApprovalReceiptError 密钥为空。
 */
function assertSignatureKey(key: string): void {
  if (key.trim().length > 0) return
  throw new ApprovalReceiptError(
    'signature-invalid',
    '部署签名密钥不能为空或仅含空白；请配置非空密钥后再签发或校验审批 receipt',
  )
}

/** 已确认可用的审批签发配置；issuer 已规范化，signingKey 保留原始空白用于 HMAC。 */
export type ResolvedApprovalSigner = {
  readonly issuer: string
  readonly signingKey: string
}

/** 审批签发配置解析结果。 */
export type ApprovalSignerResolution =
  | { readonly kind: 'disabled' }
  | { readonly kind: 'configured'; readonly signer: ResolvedApprovalSigner }
  | { readonly kind: 'invalid'; readonly reason: string }

/**
 * 解析部署审批签发配置：issuer 与 signingKey 必须同时配置且各自非空白。
 * issuer 去掉首尾空白；signingKey 只验证非空白、不 trim，以免改变合法密钥的 HMAC。
 * @param input - 原始配置的签发方与签名密钥。
 * @param options - `allowEmptyStringPair` 为 true 时，两个显式空字符串视为禁用。
 * @returns 禁用、已配置或无效原因。
 */
export function resolveApprovalSignerSettings(
  input: { readonly issuer?: string | undefined; readonly signingKey?: string | undefined },
  options: { readonly allowEmptyStringPair?: boolean } = {},
): ApprovalSignerResolution {
  const issuer = input.issuer
  const signingKey = input.signingKey
  if (issuer === undefined && signingKey === undefined) return { kind: 'disabled' }
  if (options.allowEmptyStringPair === true && issuer === '' && signingKey === '') {
    return { kind: 'disabled' }
  }
  if (issuer === undefined || issuer.trim().length === 0) {
    return { kind: 'invalid', reason: '审批签发方未配置或仅含空白' }
  }
  if (signingKey === undefined || signingKey.trim().length === 0) {
    return { kind: 'invalid', reason: '审批签名密钥未配置或仅含空白' }
  }
  return { kind: 'configured', signer: { issuer: issuer.trim(), signingKey } }
}

/**
 * 计算审批 receipt 的部署签名。
 * @param receipt - 待签发的 receipt；`signature` 字段不参与计算。
 * @param key - 部署配置的签名密钥；必须非空。
 * @returns HMAC-SHA256 的 64 位小写十六进制。
 * @throws ApprovalReceiptError 密钥为空。
 */
export function approvalReceiptSignature(receipt: ApprovalReceipt, key: string): string {
  assertSignatureKey(key)
  return createHmac('sha256', key)
    .update(canonicalJson(receipt, { exclude: ['signature'] }))
    .digest('hex')
}

/**
 * 给审批 receipt 附上部署签名。
 * @param receipt - 宿主审批服务放行后构造的 receipt。
 * @param key - 部署配置的签名密钥；必须非空。
 * @returns 带 `signature` 的 receipt。
 * @throws ApprovalReceiptError 密钥为空。
 */
export function signApprovalReceipt(receipt: ApprovalReceipt, key: string): SignedApprovalReceipt {
  return { ...receipt, signature: approvalReceiptSignature(receipt, key) }
}

/**
 * 校验审批 receipt 的部署签名。
 * @param receipt - 已解析的 receipt。
 * @param key - 部署配置的签名密钥；必须非空。
 * @returns 签名存在且与内容一致时为 true。
 * @throws ApprovalReceiptError 密钥为空。
 */
export function verifyApprovalReceiptSignature(receipt: SignedApprovalReceipt, key: string): boolean {
  assertSignatureKey(key)
  if (receipt.signature === undefined) return false
  const actual = Buffer.from(approvalReceiptSignature(receipt, key), 'utf8')
  const declared = Buffer.from(receipt.signature, 'utf8')
  return actual.length === declared.length && timingSafeEqual(actual, declared)
}

/**
 * 校验审批信封：版本、引用语法、receiptRef 与实际内容一致，以及可选的部署签名。
 * @param envelope - 已解析的信封。
 * @param signatureKey - 部署签名密钥；给出时 receipt 必须带有效签名。
 * @throws ApprovalReceiptError 版本未发布、引用格式错误、receiptRef 不符或签名无效。
 */
export function assertApprovalReceiptEnvelope(envelope: ApprovalReceiptEnvelope, signatureKey?: string): void {
  validateApprovalReceiptEnvelope(envelope, signatureKey)
}

/**
 * 校验未经类型系统证明的信封内容。
 * @param value - 来自 JSON.parse 或调用方的候选值。
 * @param signatureKey - 部署签名密钥；给出时 receipt 必须带有效签名。
 * @throws ApprovalReceiptError 版本未发布、引用格式错误、receiptRef 不符或签名无效。
 */
function validateApprovalReceiptEnvelope(value: unknown, signatureKey?: string): void {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ApprovalReceiptError('shape-invalid', '审批信封必须是 JSON 对象')
  }
  const record = value as Record<string, unknown>
  readApprovalReceiptVersion(record)
  const ref = record['receiptRef']
  if (typeof ref !== 'string' || !RECEIPT_REF_PATTERN.test(ref)) {
    throw new ApprovalReceiptError(
      'shape-invalid',
      `审批信封的 receiptRef 必须是 figure_review@<64 位摘要> 或 insight_confirmation@<64 位摘要>：${String(ref)}`,
    )
  }
  const receiptValue = record['receipt']
  validateApprovalReceipt(receiptValue)
  const receipt = receiptValue as SignedApprovalReceipt
  const actual = receiptRef(receipt, approvalArtifactName(receipt.scope))
  if (actual !== ref) {
    throw new ApprovalReceiptError('receipt-ref-mismatch', `审批信封的 receiptRef ${ref} 与内容 ${actual} 不符`)
  }
  if (signatureKey !== undefined && !verifyApprovalReceiptSignature(receipt, signatureKey)) {
    throw new ApprovalReceiptError('signature-invalid', `审批信封 ${ref} 的部署签名缺失或无效`)
  }
}

/**
 * 解析并校验审批信封 JSON。
 * @param text - 信封正文。
 * @param signatureKey - 部署签名密钥；给出时 receipt 必须带有效签名。
 * @returns 已校验的信封。
 * @throws ApprovalReceiptError JSON 非法、版本未发布、内容不符或签名无效。
 */
export function parseApprovalReceiptEnvelopeJson(text: string, signatureKey?: string): ApprovalReceiptEnvelope {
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
  assertApprovalReceiptEnvelope(envelope, signatureKey)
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
export type ApprovalExpectation = ApprovalScopeDigest
