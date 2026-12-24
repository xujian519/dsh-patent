/**
 * 校验并应用 CAD 准入豁免。
 *
 * 豁免记录必须由独立的 `cad-admission-waiver` scope receipt 绑定；应用时只标记
 * 精确命中的阻断发现并保留原项。旧模型、旧映射或旧规则版本只使豁免失效，
 * 不会删除发现或制造通用通过。
 * @module @deepseek-ai/dsh-patent-tools/figure/cad-waiver
 */

import {
  aggregateFigureStatus,
  cadAdmissionWaiverDigest,
  cadAdmissionWaiverRef,
  canonicalJson,
  FigureCapabilityError,
  serializeCadAdmissionWaiver,
} from '@deepseek-ai/dsh-patent-core'
import type {
  ApprovalReceiptVerifier,
  CadAdmissionWaiver,
  CadSourceScope,
  CaseId,
} from '@deepseek-ai/dsh-patent-core'
import { PatentToolError } from '../error.ts'
import type { CadAdmissionFinding, CadAdmissionReport } from './cad-admission.ts'

const TOOL = 'cad_admission_waiver'

/** 应用豁免后仍保留在原位的发现；命中项带记录与 receipt 引用。 */
export type CadWaiverFinding = CadAdmissionFinding & {
  readonly waived?: true
  readonly waiverRef?: string
  readonly waiverReceiptRef?: string
}

/** 可在发现上标注豁免引用的准入报告。 */
export type CadAdmissionWaivedReport = Omit<CadAdmissionReport, 'findings'> & {
  readonly findings: readonly CadWaiverFinding[]
}

/** 豁免未生效的结构化原因。 */
export type CadWaiverInvalidReason =
  | 'scope-mismatch'
  | 'expired'
  | 'target-mismatch'
  | 'rule-version-mismatch'
  | 'integrity-failure-not-waivable'
  | 'no-matching-blocking-finding'

/** 当前待评估对象身份；映射存在与否也属于精确身份。 */
export type CadWaiverCurrentIdentity = {
  readonly scope: CadSourceScope
  readonly bundleSha256: string
  readonly mappingSha256?: string
  readonly modelSha256: string
}

/** 一次专用授权校验与豁免应用的结果。 */
export type CadAdmissionWaiverApplication = {
  readonly report: CadAdmissionWaivedReport
  readonly applied: boolean
  readonly invalidReason?: CadWaiverInvalidReason
  readonly waiverRef: string
  readonly waiverReceiptRef: string
}

/**
 * 校验专用 receipt 并按当前身份、规则版本与有效期应用豁免。
 * @param input - 豁免记录、可信 receipt 引用、审批校验器、报告与当前目标身份。
 * @returns 保留全部原发现的应用报告；失效原因显式返回，不静默通过。
 * @throws PatentToolError 豁免记录非法时。
 * @throws FigureCapabilityError receipt 不受信、范围不符、摘要不符或未批准时。
 */
export async function verifyAndApplyCadAdmissionWaiver(input: {
  readonly caseDir: string
  readonly caseId: CaseId
  readonly receiptRef: string
  readonly approvals: ApprovalReceiptVerifier
  readonly waiver: CadAdmissionWaiver
  readonly report: CadAdmissionReport
  readonly current: CadWaiverCurrentIdentity
  readonly now?: Date
}): Promise<CadAdmissionWaiverApplication> {
  let waiverDigest: string
  let waiverRef: string
  try {
    serializeCadAdmissionWaiver(input.waiver)
    waiverDigest = cadAdmissionWaiverDigest(input.waiver)
    waiverRef = cadAdmissionWaiverRef(input.waiver)
  } catch (error) {
    throw new PatentToolError('invalid_tool_input', error instanceof Error ? error.message : String(error), { tool: TOOL })
  }
  const verified = await input.approvals.verify({
    caseDir: input.caseDir,
    receiptRef: input.receiptRef,
    caseId: input.caseId,
    expected: { scope: 'cad-admission-waiver', waiverDigest },
  })
  if (verified.decision !== 'approved') {
    throw new FigureCapabilityError('approval-rejected', `CAD 准入豁免 receipt ${input.receiptRef} 未批准`)
  }
  const invalidReason = waiverInvalidReason(input)
  if (invalidReason !== undefined) {
    return {
      report: input.report,
      applied: false,
      invalidReason,
      waiverRef,
      waiverReceiptRef: input.receiptRef,
    }
  }
  const checkIds = new Set(
    input.waiver.waives
      .filter(entry => entry.ruleVersion === input.report.rulesVersion)
      .map(entry => entry.checkId),
  )
  const matches = (finding: CadAdmissionFinding): boolean => finding.severity === 'blocking'
    && checkIds.has(finding.check)
    && (finding.modelSha256 === undefined || finding.modelSha256 === input.waiver.target.modelSha256)
  if (!input.report.findings.some(matches)) {
    return {
      report: input.report,
      applied: false,
      invalidReason: 'no-matching-blocking-finding',
      waiverRef,
      waiverReceiptRef: input.receiptRef,
    }
  }
  const findings: CadWaiverFinding[] = input.report.findings.map(finding =>
    matches(finding)
      ? { ...finding, waived: true, waiverRef, waiverReceiptRef: input.receiptRef }
      : finding)
  const active = findings.filter(finding => finding.waived !== true)
  const waivedChecks = new Set(findings.flatMap(finding => finding.waived === true ? [finding.check] : []))
  const outcomes = input.report.outcomes.map(outcome => outcome.status === 'failed'
    && waivedChecks.has(outcome.check)
    && !active.some(finding => finding.check === outcome.check && finding.severity === 'blocking')
    ? { ...outcome, status: 'passed' as const }
    : outcome)
  const status = aggregateFigureStatus(outcomes, active)
  return {
    report: {
      ...input.report,
      status,
      outcomes,
      findings,
      summary: `${input.report.summary}；已应用精确豁免 ${waiverRef}`,
    },
    applied: true,
    waiverRef,
    waiverReceiptRef: input.receiptRef,
  }
}

function waiverInvalidReason(input: {
  readonly waiver: CadAdmissionWaiver
  readonly report: CadAdmissionReport
  readonly current: CadWaiverCurrentIdentity
  readonly now?: Date
}): CadWaiverInvalidReason | undefined {
  if (canonicalJson(input.waiver.scope) !== canonicalJson(input.current.scope)) return 'scope-mismatch'
  if (input.waiver.validUntil !== undefined
    && Date.parse(input.waiver.validUntil) < (input.now ?? new Date()).getTime()) return 'expired'
  const expectedMapping = input.waiver.target.mappingSha256
  const currentMapping = input.current.mappingSha256
  if (input.waiver.target.bundleSha256 !== input.current.bundleSha256
    || input.waiver.target.modelSha256 !== input.current.modelSha256
    || expectedMapping !== currentMapping) return 'target-mismatch'
  if (!input.waiver.waives.some(entry => entry.ruleVersion === input.report.rulesVersion)) return 'rule-version-mismatch'
  if (input.report.integrityFailed) return 'integrity-failure-not-waivable'
  return undefined
}
