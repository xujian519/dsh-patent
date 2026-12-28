/**
 * 申请文件提交前审核 receipt：构建、内容寻址引用、解析与一致性校验。
 *
 * receipt 由八门判定折叠得到，记录版本化 `draftDigest`、逐门 verdict、失败/未评估
 * 计数、降级阶段、修订账本状态与处置结论。校验会重新计算计数、处置结论与聚合门，
 * 拒绝字段自相矛盾、降级阶段被标通过或摘要格式非法的 receipt。
 * @module @deepseek-ai/dsh-patent-core/filing-review/receipt
 */

import { HarnessError } from '@deepseek-ai/dsh-error'
import { isRecord } from '@deepseek-ai/dsh-value'
import { contentDigest } from '../figure/digest.ts'
import {
  evaluateFilingReviewGates,
  effectiveFilingRevisionLedger,
  resolveFilingReviewReadiness,
  FILING_REVIEW_GATES,
  type FilingReviewGate,
  type FilingReviewGateStatus,
  type FilingReviewGateVerdict,
  type FilingReviewReadiness,
  type FilingReviewRevisionLedger,
} from './gates.ts'
import { FILING_DRAFT_PROJECTION_VERSION } from './projection.ts'

/** 内置申请文件提交前审核 manifest 的 id。 */
export const FILING_REVIEW_MANIFEST_ID = 'patent_filing_review_v1'

/** 已发布的提交前审核 receipt 版本。 */
export const FILING_REVIEW_RECEIPT_VERSION = 1

/** 内容寻址提交前审核 receipt。 */
export type FilingReviewReceipt = {
  /** receipt 结构版本。 */
  readonly version: typeof FILING_REVIEW_RECEIPT_VERSION
  /** 产出该 receipt 的 manifest id。 */
  readonly manifestId: typeof FILING_REVIEW_MANIFEST_ID
  /** 案件身份；校验时必须与预期案号一致。 */
  readonly caseId: string
  /** 产出该 receipt 的运行标识；缺省时省略。 */
  readonly runId?: string
  /** 审核已执行；固定为 true。 */
  readonly evaluated: true
  /** 版本化草案投影的摘要（`sha256:` 前缀）。 */
  readonly draftDigest: string
  /** 草案投影版本。 */
  readonly projectionVersion: typeof FILING_DRAFT_PROJECTION_VERSION
  /** 工作流是否完成全部阶段且无降级。 */
  readonly completed: boolean
  /** 降级阶段 id；固定门阶段之一。 */
  readonly degradedSteps: string[]
  /** 固定八门的逐门判定。 */
  readonly verdicts: FilingReviewGateVerdict[]
  /** 未过门数。 */
  readonly failed: number
  /** 未评估门数。 */
  readonly unassessed: number
  /** 修订账本状态与计数。 */
  readonly revisionLedger: FilingReviewRevisionLedger
  /** 门级处置结论。 */
  readonly readiness: FilingReviewReadiness
}

/** 构建 receipt 的运行信息与执行态。 */
export type FilingReviewReceiptBuildInput = {
  /** 案件身份。 */
  readonly caseId: string
  /** 运行标识；缺省时省略。 */
  readonly runId?: string
  /** 版本化草案投影摘要。 */
  readonly draftDigest: string
  /** 草案投影版本。 */
  readonly projectionVersion: typeof FILING_DRAFT_PROJECTION_VERSION
  /** 工作流完成标记。 */
  readonly completed: boolean
  /** 降级阶段 id。 */
  readonly degradedSteps: readonly string[]
  /** 运行结束时的共享执行态。 */
  readonly state: Readonly<Record<string, unknown>>
}

/** receipt 校验与预期比对的稳定错误码。 */
export type FilingReviewReceiptErrorCode =
  | 'invalid-json'
  | 'shape-invalid'
  | 'version-unsupported'
  | 'inconsistent'
  | 'receipt-ref-mismatch'
  | 'case-mismatch'
  | 'draft-digest-mismatch'
  | 'projection-version-mismatch'

/** receipt 不可用、结构非法、自相矛盾或与预期不符。 */
export class FilingReviewReceiptError extends HarnessError {
  /** 稳定错误分类。 */
  declare readonly code: FilingReviewReceiptErrorCode

  /**
   * @param code - 稳定错误分类。
   * @param message - 面向调用方的具体原因。
   */
  constructor(code: FilingReviewReceiptErrorCode, message: string) {
    super(message, code)
  }
}

/** 校验失败时抛错并保持类型收窄。 */
function fail(code: FilingReviewReceiptErrorCode, message: string): never {
  throw new FilingReviewReceiptError(code, message)
}

/**
 * 从共享执行态构建审核 receipt。
 * @param input - 案件、草案摘要、投影版本、完成标记、降级阶段与审核状态。
 * @returns 按审核门与修订账本计算出的不可变 receipt。
 */
export function buildFilingReviewReceipt(input: FilingReviewReceiptBuildInput): FilingReviewReceipt {
  const degradedSteps = [...new Set(input.degradedSteps)]
  const verdicts = evaluateFilingReviewGates(input.state, degradedSteps)
  const receipt: FilingReviewReceipt = {
    version: FILING_REVIEW_RECEIPT_VERSION,
    manifestId: FILING_REVIEW_MANIFEST_ID,
    caseId: input.caseId,
    ...(input.runId === undefined ? {} : { runId: input.runId }),
    evaluated: true,
    draftDigest: input.draftDigest,
    projectionVersion: input.projectionVersion,
    completed: input.completed,
    degradedSteps,
    verdicts,
    failed: verdicts.filter(verdict => verdict.status === 'failed').length,
    unassessed: verdicts.filter(verdict => verdict.status === 'unassessed').length,
    revisionLedger: effectiveFilingRevisionLedger(input.state, degradedSteps),
    readiness: resolveFilingReviewReadiness(verdicts),
  }
  return validateFilingReviewReceipt(receipt)
}

/**
 * 计算 receipt 的内容寻址引用。
 * @param receipt - 提交前审核 receipt。
 * @returns `filing_review@<64 位小写十六进制>`。
 */
export function filingReviewReceiptRef(receipt: FilingReviewReceipt): string {
  return `filing_review@${contentDigest(receipt)}`
}

/** 判断字符串是否为固定门 id。 */
function isGate(value: unknown): value is FilingReviewGate {
  return typeof value === 'string' && (FILING_REVIEW_GATES as readonly string[]).includes(value)
}

/** 判断值是否为未知元素数组。 */
function isUnknownArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value)
}

/** 判断字符串是否为门状态。 */
function isGateStatus(value: unknown): value is FilingReviewGateStatus {
  return value === 'passed' || value === 'failed' || value === 'unassessed'
}

/** 判断字符串是否为处置结论。 */
function isReadiness(value: unknown): value is FilingReviewReadiness {
  return value === 'checks-clear'
    || value === 'revision-required'
    || value === 'blocking-follow-up'
    || value === 'undetermined'
}

/** 读取非负整数字段。 */
function readCount(record: Record<string, unknown>, field: string, label: string): number {
  const value = record[field]
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    fail('shape-invalid', `${label}.${field} 必须是非负整数`)
  }
  return value
}

/** 按第一至第七门推导聚合门应得状态。 */
function expectedQualityStatus(verdicts: readonly FilingReviewGateVerdict[]): FilingReviewGateStatus {
  if (verdicts.some(verdict => verdict.status === 'failed')) return 'failed'
  if (verdicts.some(verdict => verdict.status === 'unassessed')) return 'unassessed'
  return 'passed'
}

/**
 * 校验并重建一份 receipt，拒绝缺失字段、非法状态与自相矛盾。
 * @param value - 来自 JSON.parse 或其他无类型来源的候选值。
 * @returns 通过校验的 receipt。
 * @throws FilingReviewReceiptError 版本未发布、形状非法或字段不一致。
 */
export function validateFilingReviewReceipt(value: unknown): FilingReviewReceipt {
  if (!isRecord(value)) fail('shape-invalid', '申请文件审核 receipt 必须是 JSON 对象')
  if (value['version'] !== FILING_REVIEW_RECEIPT_VERSION) {
    fail('version-unsupported', `不支持的申请文件审核 receipt 版本 ${String(value['version'])}；只接受 ${String(FILING_REVIEW_RECEIPT_VERSION)}`)
  }
  if (value['manifestId'] !== FILING_REVIEW_MANIFEST_ID) {
    fail('shape-invalid', `申请文件审核 receipt 的 manifestId 必须是 ${FILING_REVIEW_MANIFEST_ID}`)
  }
  const caseId = value['caseId']
  if (typeof caseId !== 'string' || caseId.length === 0) fail('shape-invalid', '申请文件审核 receipt 缺少 caseId')
  const runId = value['runId']
  if (runId !== undefined && (typeof runId !== 'string' || runId.length === 0)) {
    fail('shape-invalid', '申请文件审核 receipt 的 runId 必须是非空字符串')
  }
  if (value['evaluated'] !== true) fail('shape-invalid', '申请文件审核 receipt 的 evaluated 必须为 true')
  const draftDigest = value['draftDigest']
  if (typeof draftDigest !== 'string' || !/^sha256:[0-9a-f]{64}$/u.test(draftDigest)) {
    fail('shape-invalid', '申请文件审核 receipt 的 draftDigest 必须是 sha256:<64 位摘要>')
  }
  const projectionVersion = value['projectionVersion']
  if (projectionVersion !== FILING_DRAFT_PROJECTION_VERSION) {
    fail(
      'projection-version-mismatch',
      `申请文件审核 receipt 的投影版本 ${String(projectionVersion)} 不受支持；当前版本为 ${String(FILING_DRAFT_PROJECTION_VERSION)}`,
    )
  }
  const completed = value['completed']
  if (typeof completed !== 'boolean') fail('shape-invalid', '申请文件审核 receipt 的 completed 必须是布尔值')
  const degradedStepsRaw = value['degradedSteps']
  if (!Array.isArray(degradedStepsRaw)) fail('shape-invalid', '申请文件审核 receipt 的 degradedSteps 必须是数组')
  const degradedSteps: string[] = []
  for (const step of degradedStepsRaw) {
    if (!isGate(step)) fail('shape-invalid', `申请文件审核 receipt 的 degradedSteps 含未知阶段 ${String(step)}`)
    if (degradedSteps.includes(step)) fail('shape-invalid', `申请文件审核 receipt 的 degradedSteps 重复阶段 ${step}`)
    degradedSteps.push(step)
  }
  if (completed && degradedSteps.length > 0) {
    fail('inconsistent', '申请文件审核 receipt 的 completed=true 与降级阶段不能并存')
  }
  const verdictsRaw = value['verdicts']
  if (!isUnknownArray(verdictsRaw) || verdictsRaw.length !== FILING_REVIEW_GATES.length) {
    fail('shape-invalid', `申请文件审核 receipt 的 verdicts 必须恰好包含 ${String(FILING_REVIEW_GATES.length)} 门`)
  }
  const verdicts: FilingReviewGateVerdict[] = []
  for (const [index, expectedGate] of FILING_REVIEW_GATES.entries()) {
    const raw = verdictsRaw[index]
    if (!isRecord(raw)) fail('shape-invalid', `申请文件审核 receipt 的 verdicts[${index}] 必须是对象`)
    const gate = raw['gate']
    if (gate !== expectedGate) {
      fail('inconsistent', `申请文件审核 receipt 的第 ${String(index + 1)} 门应为 ${expectedGate}，收到 ${String(gate)}`)
    }
    const status = raw['status']
    if (!isGateStatus(status)) {
      fail('shape-invalid', `申请文件审核 receipt 的 ${expectedGate} 状态不合法：${String(status)}`)
    }
    const evidence = raw['evidence']
    if (typeof evidence !== 'string' || evidence.trim().length === 0) {
      fail('shape-invalid', `申请文件审核 receipt 的 ${expectedGate} 缺少 evidence`)
    }
    verdicts.push({ gate: expectedGate, status, evidence })
  }
  for (const step of degradedSteps) {
    const verdict = verdicts.find(item => item.gate === step)
    /* v8 ignore next -- degradedSteps 已校验为固定门且 verdicts 覆盖全部门 */
    if (verdict === undefined || verdict.status === 'unassessed') continue
    fail('inconsistent', `申请文件审核 receipt 标记阶段 ${step} 降级，但该门状态为 ${verdict.status}`)
  }
  const failed = readCount(value, 'failed', '申请文件审核 receipt')
  const unassessed = readCount(value, 'unassessed', '申请文件审核 receipt')
  const actualFailed = verdicts.filter(verdict => verdict.status === 'failed').length
  const actualUnassessed = verdicts.filter(verdict => verdict.status === 'unassessed').length
  if (failed !== actualFailed || unassessed !== actualUnassessed) {
    fail('inconsistent', `申请文件审核 receipt 的 failed/unassessed 计数与逐门判定不一致（声明 ${String(failed)}/${String(unassessed)}，实际 ${String(actualFailed)}/${String(actualUnassessed)}）`)
  }
  const ledgerRaw = value['revisionLedger']
  if (!isRecord(ledgerRaw)) fail('shape-invalid', '申请文件审核 receipt 的 revisionLedger 必须是对象')
  const ledgerStatus = ledgerRaw['status']
  if (ledgerStatus !== 'cleared' && ledgerStatus !== 'uncleared' && ledgerStatus !== 'unassessed') {
    fail('shape-invalid', `申请文件审核 receipt 的 revisionLedger.status 不合法：${String(ledgerStatus)}`)
  }
  const revisionLedger: FilingReviewRevisionLedger = {
    status: ledgerStatus,
    roundCount: readCount(ledgerRaw, 'roundCount', '申请文件审核 receipt.revisionLedger'),
    persisting: readCount(ledgerRaw, 'persisting', '申请文件审核 receipt.revisionLedger'),
    dismissed: readCount(ledgerRaw, 'dismissed', '申请文件审核 receipt.revisionLedger'),
    unclassified: readCount(ledgerRaw, 'unclassified', '申请文件审核 receipt.revisionLedger'),
  }
  const ledgerVerdict = verdicts[5]
  if (ledgerStatus === 'cleared') {
    if (ledgerVerdict?.status !== 'passed' || revisionLedger.roundCount === 0
      || revisionLedger.persisting !== 0 || revisionLedger.dismissed !== 0 || revisionLedger.unclassified !== 0) {
      fail('inconsistent', '申请文件审核 receipt 的 revisionLedger 声明已清账，但与账本计数或 revision_ledger 门不一致')
    }
  } else if (ledgerStatus === 'uncleared') {
    if (ledgerVerdict?.status !== 'failed' || revisionLedger.roundCount === 0
      || revisionLedger.persisting + revisionLedger.dismissed + revisionLedger.unclassified === 0) {
      fail('inconsistent', '申请文件审核 receipt 的 revisionLedger 声明未清账，但与账本计数或 revision_ledger 门不一致')
    }
  } else if (ledgerVerdict?.status !== 'unassessed') {
    fail('inconsistent', '申请文件审核 receipt 的 revisionLedger 声明未评估，但 revision_ledger 门不是未评估')
  }
  const qualityVerdict = verdicts[FILING_REVIEW_GATES.length - 1]
  if (!degradedSteps.includes('draft_quality') && qualityVerdict !== undefined
    && qualityVerdict.status !== expectedQualityStatus(verdicts.slice(0, -1))) {
    fail('inconsistent', '申请文件审核 receipt 的 draft_quality 聚合门与其余七门结论不一致')
  }
  const readiness = value['readiness']
  if (!isReadiness(readiness)) {
    fail('shape-invalid', `申请文件审核 receipt 的 readiness 不合法：${String(readiness)}`)
  }
  const expectedReadiness = resolveFilingReviewReadiness(verdicts)
  if (readiness !== expectedReadiness) {
    fail('inconsistent', `申请文件审核 receipt 的 readiness=${readiness} 与逐门判定推导的 ${expectedReadiness} 不一致`)
  }
  return {
    version: FILING_REVIEW_RECEIPT_VERSION,
    manifestId: FILING_REVIEW_MANIFEST_ID,
    caseId,
    ...(runId === undefined ? {} : { runId }),
    evaluated: true,
    draftDigest,
    projectionVersion: FILING_DRAFT_PROJECTION_VERSION,
    completed,
    degradedSteps,
    verdicts,
    failed,
    unassessed,
    revisionLedger,
    readiness,
  }
}

/**
 * 解析 JSON 文本并校验 receipt。
 * @param text - 存储中的 receipt JSON 文本。
 * @returns 通过校验的 receipt。
 * @throws FilingReviewReceiptError 文本不是 JSON、形状非法或字段不一致。
 */
export function parseFilingReviewReceiptJson(text: string): FilingReviewReceipt {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    fail('invalid-json', '申请文件审核 receipt 不是合法 JSON')
  }
  return validateFilingReviewReceipt(parsed)
}

/** 校验 receipt 时的预期身份与草案摘要。 */
export type FilingReviewReceiptExpectation = {
  /** 调用方确认的案件身份。 */
  readonly caseId: string
  /** 当前草案的版本化投影摘要。 */
  readonly draftDigest: string
  /** 当前草案投影版本。 */
  readonly projectionVersion: number
}

/**
 * 校对 receipt 与当前案件及草案摘要。
 * @param receipt - 已通过结构校验的 receipt。
 * @param expected - 调用方当前案件与草案摘要。
 * @returns 校验通过时原样返回 receipt。
 * @throws FilingReviewReceiptError 案件、投影版本或草案摘要不一致。
 */
export function assertFilingReviewReceiptExpectation(
  receipt: FilingReviewReceipt,
  expected: FilingReviewReceiptExpectation,
): FilingReviewReceipt {
  if (receipt.caseId !== expected.caseId) {
    fail('case-mismatch', `申请文件审核 receipt 属于案件 ${receipt.caseId}，不是 ${expected.caseId}`)
  }
  if (receipt.projectionVersion !== expected.projectionVersion) {
    fail(
      'projection-version-mismatch',
      `申请文件审核 receipt 的投影版本 ${String(receipt.projectionVersion)} 与当前 ${String(expected.projectionVersion)} 不一致`,
    )
  }
  if (receipt.draftDigest !== expected.draftDigest) {
    fail('draft-digest-mismatch', '申请文件审核 receipt 的 draftDigest 与当前草案不一致；修改草案后必须重新审核')
  }
  return receipt
}
