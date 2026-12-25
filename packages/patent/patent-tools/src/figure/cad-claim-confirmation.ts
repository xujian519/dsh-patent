/**
 * 验证权项几何事实的专业确认。
 *
 * 确认必须由宿主签发的 `evidence-confirmation` receipt 绑定当前 canonical 负载；
 * 任一事实、bundle、映射、状态或结论变化都会让摘要变化并返回 `stale`。几何事实的
 * `observed` 状态不会在这里生成或改写任何专业结论。
 * @module @deepseek-ai/dsh-patent-tools/figure/cad-claim-confirmation
 */

import {
  assertCadClaimConfirmation,
  cadClaimConfirmationDigest,
} from '@deepseek-ai/dsh-patent-core'
import type {
  ApprovalReceiptVerifier,
  CadClaimConclusion,
  CadClaimConfirmation,
  CaseId,
} from '@deepseek-ai/dsh-patent-core'
import { PatentToolError } from '../error.ts'

const TOOL = 'cad_claim_confirmation'

/** 当前实际输入；字段与确认负载除版本/案号外的部分一致。 */
export type CadClaimConfirmationCurrent = Omit<CadClaimConfirmation, 'version' | 'caseId'>

/** 专业确认的计算状态。 */
export type CadClaimConfirmationStatus =
  | 'confirmed'
  | 'stale'
  | 'unconfirmed'
  | 'pending'
  | 'unsupported'

/** 逐结论返回的验证结果；只有整体 confirmed 且结论 supported 才标记 confirmed。 */
export type CadClaimConclusionResult = CadClaimConclusion & {
  readonly confirmed: boolean
}

/** 一次专业确认验证结果。 */
export type CadClaimConfirmationResult = {
  readonly status: CadClaimConfirmationStatus
  readonly evidenceDigest: string
  readonly currentEvidenceDigest: string
  readonly receiptRef?: string
  readonly issuer?: string
  readonly conclusions: readonly CadClaimConclusionResult[]
  readonly summary: string
}

function invalid(message: string): never {
  throw new PatentToolError('invalid_tool_input', message, { tool: TOOL })
}

/**
 * 用当前输入重算确认摘要，并仅在可信 receipt 覆盖且全部结论为 supported 时确认。
 * @param input - 已记录负载、当前实际输入、案号与可选可信 verifier/receipt。
 * @returns 专业确认状态；事实 observed 本身不参与决定。
 * @throws PatentToolError 负载或当前输入字段非法时。
 */
export async function verifyCadClaimConfirmation(input: {
  readonly caseDir: string
  readonly expectedCaseId: CaseId
  readonly confirmation: CadClaimConfirmation
  readonly current: CadClaimConfirmationCurrent
  readonly receiptRef?: string
  readonly approvals?: ApprovalReceiptVerifier
}): Promise<CadClaimConfirmationResult> {
  try {
    assertCadClaimConfirmation(input.confirmation)
  } catch (error) {
    invalid(error instanceof Error ? error.message : String(error))
  }
  const currentConfirmation: CadClaimConfirmation = {
    version: 1,
    caseId: input.expectedCaseId,
    ...input.current,
  }
  try {
    assertCadClaimConfirmation(currentConfirmation)
  } catch (error) {
    invalid(`当前确认输入非法：${error instanceof Error ? error.message : String(error)}`)
  }
  const evidenceDigest = cadClaimConfirmationDigest(input.confirmation)
  const currentEvidenceDigest = cadClaimConfirmationDigest(currentConfirmation)
  const conclusions = input.confirmation.conclusions.map(conclusion => ({ ...conclusion, confirmed: false }))
  if (input.confirmation.caseId !== input.expectedCaseId) {
    return {
      status: 'unconfirmed',
      evidenceDigest,
      currentEvidenceDigest,
      ...(input.receiptRef === undefined ? {} : { receiptRef: input.receiptRef }),
      conclusions,
      summary: '专业确认负载属于其他案件，不能确认当前案件',
    }
  }
  if (input.receiptRef === undefined || input.approvals === undefined) {
    return {
      status: 'unconfirmed',
      evidenceDigest,
      currentEvidenceDigest,
      conclusions,
      summary: '缺少宿主签发的 evidence-confirmation receipt，专业确认尚未成立',
    }
  }
  let verified: Awaited<ReturnType<ApprovalReceiptVerifier['verify']>>
  try {
    verified = await input.approvals.verify({
      caseDir: input.caseDir,
      receiptRef: input.receiptRef,
      caseId: input.expectedCaseId,
      expected: { scope: 'evidence-confirmation', evidenceDigest },
    })
  } catch (error) {
    return {
      status: 'unconfirmed',
      evidenceDigest,
      currentEvidenceDigest,
      receiptRef: input.receiptRef,
      conclusions,
      summary: `专业确认 receipt 未通过可信校验：${error instanceof Error ? error.message : String(error)}`,
    }
  }
  if (verified.decision !== 'approved') {
    return {
      status: 'unconfirmed',
      evidenceDigest,
      currentEvidenceDigest,
      receiptRef: input.receiptRef,
      issuer: verified.issuer,
      conclusions,
      summary: '专业确认 receipt 的结论不是 approved',
    }
  }
  if (currentEvidenceDigest !== evidenceDigest) {
    return {
      status: 'stale',
      evidenceDigest,
      currentEvidenceDigest,
      receiptRef: input.receiptRef,
      issuer: verified.issuer,
      conclusions,
      summary: '事实、来源、映射、状态或结论已变化，原专业确认失效',
    }
  }
  const anyUnsupported = input.confirmation.conclusions.some(conclusion => conclusion.decision === 'unsupported')
  const anyPending = input.confirmation.conclusions.some(conclusion => conclusion.decision === 'pending')
  let status: CadClaimConfirmationStatus
  if (anyUnsupported) {
    status = 'unsupported'
  } else if (anyPending) {
    status = 'pending'
  } else {
    status = 'confirmed'
  }
  let summary: string
  if (status === 'confirmed') {
    summary = '专业确认有效，全部结论为 supported'
  } else if (status === 'unsupported') {
    summary = '专业确认有效，但至少一项结论为 unsupported'
  } else {
    summary = '专业确认有效，但至少一项结论仍为 pending'
  }
  return {
    status,
    evidenceDigest,
    currentEvidenceDigest,
    receiptRef: input.receiptRef,
    issuer: verified.issuer,
    conclusions: input.confirmation.conclusions.map(conclusion => ({
      ...conclusion,
      confirmed: status === 'confirmed' && conclusion.decision === 'supported',
    })),
    summary,
  }
}
