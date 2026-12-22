/**
 * Shared filing preflight, draft digest, review receipt, and bibliographic helpers.
 * Legacy `buildFiling` and the managed review adapter use these functions so both
 * gates and digest projections stay identical without duplicating validation.
 * @module @deepseek-ai/dsh-patent-filing/filing/engine-support
 */

import {
  approvalCaseId,
  draftTextsDigest,
  FILING_DRAFT_PROJECTION_VERSION,
  filingDraftProjectionDigest,
  filingDraftProjectionFromDraft,
  FigureCapabilityError,
} from '@deepseek-ai/dsh-patent-core'
import type {
  FigureCapabilityProviders,
  FilingPreflightInputs,
  FilingPreflightReport,
  FilingReviewReport,
  PatentType,
  SpecDraft,
} from '@deepseek-ai/dsh-patent-core'
import { PatentFilingError } from '../types.ts'
import type {
  FilingPreflightGate,
  FilingPreflightSummary,
  PendingBibliographicField,
} from '../types.ts'
import {
  isBibliographicPlaceholder,
  type ResolvedContentHygienePolicy,
} from './content-hygiene.ts'
import { filingTextsFromDraft } from './fromDraft.ts'

/** 把预检阻断项渲染成模型可据此修改草案的拒绝理由。 */
function renderPreflightDenial(report: FilingPreflightReport): string {
  const violations = report.violations.filter(violation => violation.blocking)
  const notAssessed = report.notAssessed.filter(item => item.blocking)
  const lines = [`申请文件正式提交预检未通过，成文已拒绝（${String(violations.length + notAssessed.length)} 项阻断）：`]
  for (const violation of violations) {
    lines.push(`- ${violation.rule}：${violation.message}`)
    if (violation.matchedSentence !== undefined) lines.push(`  命中句：${violation.matchedSentence}`)
    if (violation.suggestion !== undefined) lines.push(`  修法：${violation.suggestion}`)
  }
  for (const item of notAssessed) {
    lines.push(`- 未评估 ${item.id}：${item.label}——${item.reason}`)
  }
  lines.push('修改 draft 后重新调用；被拒绝的调用不会写出 docx。')
  return lines.join('\n')
}

/** 把预检阻断项渲染成 review 模式的提示文本。 */
function renderPreflightWarnings(report: FilingPreflightReport): string[] {
  return [
    ...report.violations
      .filter(violation => violation.blocking)
      .map(violation => `正式提交预检：${violation.rule}：${violation.message}`),
    ...report.notAssessed
      .filter(item => item.blocking)
      .map(item => `正式提交预检未评估：${item.label}——${item.reason}`),
  ]
}

/** Preflight inputs resolved by an explicit gate and provider. */
export interface FilingPreflightRunInput {
  /** Validated draft to audit and bind to its textual digest. */
  readonly draft: SpecDraft
  /** Number of figures declared by the content model. */
  readonly figureCount: number
  /** Figure bindings resolved by the evidence gate. */
  readonly bindings: readonly {
    readonly figureNumber: number
    readonly artifactRef: string
    readonly artifactDigest: string
  }[]
  /** Application type declared by the first acceptance record, when present. */
  readonly acceptanceApplicationType?: PatentType
  /** Already-resolved case directory for legacy providers; omitted in managed mode. */
  readonly caseDir?: string
  /** Deferred case-directory resolver for legacy providers. */
  readonly resolveCaseDir?: () => string | undefined
  /** Preflight gate deciding whether blocking findings reject the call. */
  readonly gate: FilingPreflightGate
  /** Provider selected by the caller's capability seam. */
  readonly provider?: FigureCapabilityProviders['filingPreflight']
}

/**
 * Build the evidence-derived preflight inputs shared by legacy and managed callers.
 * @param evidence - Figure evidence outcome carrying accepted bindings and the acceptance file.
 * @returns Figure bindings and the first acceptance record's application type.
 */
export function filingPreflightEvidenceInput(evidence: {
  readonly bindings?: readonly {
    readonly artifactRef: string
    readonly artifact: {
      readonly figureNumber: number
      readonly digests: { readonly artifactDigest: string }
    }
  }[]
  readonly acceptance?: {
    readonly figures?: readonly {
      readonly applicationType?: PatentType
      readonly reviewCriteria?: { readonly delivery?: { readonly patentType?: PatentType } }
    }[]
  }
}): Pick<FilingPreflightRunInput, 'bindings' | 'acceptanceApplicationType'> {
  const acceptanceRecord = evidence.acceptance?.figures?.[0]
  const acceptanceApplicationType = acceptanceRecord?.applicationType
    ?? acceptanceRecord?.reviewCriteria?.delivery?.patentType
  return {
    bindings: (evidence.bindings ?? []).map(binding => ({
      figureNumber: binding.artifact.figureNumber,
      artifactRef: binding.artifactRef,
      artifactDigest: binding.artifact.digests.artifactDigest,
    })),
    ...(acceptanceApplicationType === undefined ? {} : { acceptanceApplicationType }),
  }
}

/** Summary, warnings, and parsed inputs produced by one preflight run. */
export interface FilingPreflightRunResult {
  /** Structured blocking summary when the provider ran. */
  readonly summary?: FilingPreflightSummary
  /** Non-blocking warnings retained by the caller. */
  readonly warnings: readonly string[]
  /** Parsed figure inputs used for review projection digests. */
  readonly inputs?: FilingPreflightInputs
}

/**
 * Run filing preflight with an explicit provider and gate.
 * @param input - Validated draft, evidence bindings, gate, and optional case resolver.
 * @returns Structured summary, warnings, and parsed inputs.
 */
export async function resolveFilingPreflightForDraft(
  input: FilingPreflightRunInput,
): Promise<FilingPreflightRunResult> {
  const provider = input.provider
  if (provider === undefined) {
    if (input.gate === 'error') {
      throw new PatentFilingError(
        '正式提交预检需要 patentFigureCapabilities.filingPreflight 提供方；部署未接线。',
        'setup_required',
      )
    }
    return { warnings: [] }
  }
  try {
    const caseDir = input.caseDir ?? input.resolveCaseDir?.()
    const resolved = await provider.resolveFigureInputs({
      ...(caseDir === undefined ? {} : { caseDir }),
      figureCount: input.figureCount,
      bindings: [...input.bindings],
    })
    const inputs: FilingPreflightInputs = input.acceptanceApplicationType === undefined
      ? resolved
      : { ...resolved, acceptanceApplicationType: input.acceptanceApplicationType }
    const report = provider.auditDraft({ draft: input.draft, inputs })
    const blockingViolations = report.violations.filter(violation => violation.blocking)
    const blockingNotAssessed = report.notAssessed.filter(item => item.blocking)
    const formalBlockingPassed = blockingViolations.length === 0 && blockingNotAssessed.length === 0
    if (report.formalBlockingPassed !== formalBlockingPassed) {
      throw new PatentFilingError(
        `成文预检报告的 formalBlockingPassed=${String(report.formalBlockingPassed)} 与逐项阻断结论（${String(blockingViolations.length + blockingNotAssessed.length)} 项）不一致`,
        'filing_preflight_failed',
      )
    }
    const texts = filingTextsFromDraft(input.draft)
    const expectedDraftDigest = draftTextsDigest({
      text: texts.text,
      claims: texts.claims,
      abstract: texts.abstract,
      title: input.draft.meta.title,
    })
    if (report.draftDigest !== expectedDraftDigest) {
      throw new PatentFilingError(
        `成文预检报告的草案摘要 ${report.draftDigest} 与当前草案文本投影 ${expectedDraftDigest} 不一致`,
        'filing_preflight_failed',
      )
    }
    const summary: FilingPreflightSummary = {
      formalBlockingPassed,
      draftDigest: report.draftDigest,
      blockingViolations,
      blockingNotAssessed,
    }
    if (!formalBlockingPassed) {
      if (input.gate === 'error') {
        throw new PatentFilingError(renderPreflightDenial(report), 'filing_preflight_rejected')
      }
      return { summary, warnings: renderPreflightWarnings(report), inputs }
    }
    return { summary, warnings: [], inputs }
  } catch (error) {
    if (error instanceof PatentFilingError) throw error
    throw new PatentFilingError(
      `成文预检失败：${error instanceof Error ? error.message : /* v8 ignore next -- 预检提供方只以 Error 拒绝 */ String(error)}`,
      'filing_preflight_failed',
      { cause: error },
    )
  }
}

/**
 * Compute the versioned review projection digest for a validated draft.
 * @param draft - Controlled draft whose text projection is hashed.
 * @param preflightInputs - Figure analysis and numeral inputs from preflight.
 * @param acceptanceRef - Figure acceptance reference included in evidence refs.
 * @returns Versioned draft projection digest.
 */
export function filingDraftDigestForReview(
  draft: SpecDraft,
  preflightInputs: FilingPreflightInputs | undefined,
  acceptanceRef: string | undefined,
): string {
  return filingDraftProjectionDigest(
    filingDraftProjectionFromDraft(draft, filingTextsFromDraft(draft), {
      ...(preflightInputs?.figureAnalysis === undefined ? {} : { figureAnalysis: preflightInputs.figureAnalysis }),
      ...(preflightInputs?.numeralTable === undefined ? {} : { numeralTable: preflightInputs.numeralTable }),
      figureEvidenceRefs: acceptanceRef === undefined ? [] : [acceptanceRef],
    }),
  )
}

/**
 * Verify a filing review receipt with an explicit scoped or legacy provider.
 * @param request - Receipt reference, expected case and draft digest, and provider.
 * @returns Verified review report.
 */
export async function verifyFilingReviewWithProvider(request: {
  readonly provider?: FigureCapabilityProviders['filingReview']
  readonly caseDir: string
  readonly caseId: string
  readonly receiptRef: string
  readonly draftDigest: string
}): Promise<FilingReviewReport> {
  const { provider, caseDir, caseId, receiptRef, draftDigest } = request
  if (provider === undefined) {
    throw new PatentFilingError(
      `申请文件审核 receipt 校验：部署未接线 patentFigureCapabilities.filingReview，${receiptRef} 无法重读`,
      'setup_required',
    )
  }
  try {
    const report = await provider.verify({
      caseDir,
      receiptRef,
      caseId,
      draftDigest,
      projectionVersion: FILING_DRAFT_PROJECTION_VERSION,
    })
    const bindingProblems: string[] = []
    if (report.receiptRef !== receiptRef) {
      bindingProblems.push(`receiptRef ${report.receiptRef} 与请求的 ${receiptRef} 不一致`)
    }
    if (report.receipt.caseId !== caseId) {
      bindingProblems.push(`caseId ${report.receipt.caseId} 与请求的 ${caseId} 不一致`)
    }
    if (report.receipt.draftDigest !== draftDigest) {
      bindingProblems.push(`draftDigest ${report.receipt.draftDigest} 与当前草案 ${draftDigest} 不一致`)
    }
    const projectionVersion: number = report.receipt.projectionVersion
    if (projectionVersion !== FILING_DRAFT_PROJECTION_VERSION) {
      bindingProblems.push(`projectionVersion ${String(projectionVersion)} 与当前版本 ${String(FILING_DRAFT_PROJECTION_VERSION)} 不一致`)
    }
    if (bindingProblems.length > 0) {
      throw new PatentFilingError(
        `申请文件审核 receipt 与当前请求不匹配（${receiptRef}）：${bindingProblems.join('；')}`,
        'filing_review_rejected',
      )
    }
    return report
  } catch (error) {
    if (error instanceof PatentFilingError) throw error
    if (error instanceof FigureCapabilityError) {
      throw new PatentFilingError(
        `申请文件审核 receipt 校验未通过（${receiptRef}）：${error.message}`,
        error.code,
        { cause: error },
      )
    }
    throw new PatentFilingError(
      `申请文件审核 receipt 校验失败（${receiptRef}）：${error instanceof Error ? error.message : /* v8 ignore next -- receipt verifier rejects with Error values */ String(error)}`,
      'filing_review_rejected',
      { cause: error },
    )
  }
}


/**
 * Require every filing-review quality gate to pass for formal composition.
 * @param report - Verified filing-review receipt report.
 */
export function assertFormalFilingReview(report: FilingReviewReport): void {
  const receipt = report.receipt
  const problems: string[] = []
  if (!receipt.completed) problems.push('completed 不为 true')
  if (receipt.degradedSteps.length > 0) problems.push(`存在降级阶段 ${receipt.degradedSteps.join('、')}`)
  if (receipt.failed > 0) problems.push(`存在 ${String(receipt.failed)} 个失败门`)
  if (receipt.unassessed > 0) problems.push(`存在 ${String(receipt.unassessed)} 个未评估门`)
  if (receipt.revisionLedger.status !== 'cleared') problems.push(`修订账本状态为 ${receipt.revisionLedger.status}`)
  if (receipt.readiness !== 'checks-clear') problems.push(`readiness 为 ${receipt.readiness}`)
  if (problems.length > 0) {
    throw new PatentFilingError(
      `申请文件提交前审核未通过，不能以 formal 成文（${report.receiptRef}）：${problems.join('；')}`,
      'filing_review_rejected',
    )
  }
}

/**
 * Verify a formal signing receipt against the current case and draft digest.
 * @param request - Approval verifier, case directory, case identity, receipt ref, and draft digest.
 * @returns The verified receipt reference.
 */
export async function verifyFormalSigningReceiptWithProvider(request: {
  readonly provider?: FigureCapabilityProviders['approvals'] | undefined
  readonly caseDir: string
  readonly caseId: string
  readonly receiptRef: string
  readonly draftDigest: string
}): Promise<string> {
  const { provider, caseDir, caseId, receiptRef, draftDigest } = request
  if (provider === undefined) {
    throw new PatentFilingError(
      `formal 签认校验：部署未发布 patentFigureCapabilities.approvals，${receiptRef} 无法重读`,
      'setup_required',
    )
  }
  try {
    const result = await provider.verify({
      caseDir,
      receiptRef,
      caseId: approvalCaseId(caseId),
      expected: { scope: 'filing-formal', deliveryProfile: 'formal', draftDigest },
    })
    if (result.receiptRef !== receiptRef || result.decision !== 'approved') {
      throw new PatentFilingError(
        `formal 签认 receipt 校验结果不匹配（${receiptRef}）：receiptRef=${result.receiptRef}，decision=${result.decision}`,
        'filing_signoff_rejected',
      )
    }
    return receiptRef
  } catch (error) {
    if (error instanceof PatentFilingError) throw error
    if (error instanceof FigureCapabilityError) {
      throw new PatentFilingError(
        `formal 签认 receipt 校验未通过（${receiptRef}）：${error.message}`,
        error.code,
        { cause: error },
      )
    }
    throw new PatentFilingError(
      `formal 签认 receipt 校验失败（${receiptRef}）：${error instanceof Error ? error.message : /* v8 ignore next -- approval verifier rejects with Error values */ String(error)}`,
      'filing_signoff_rejected',
      { cause: error },
    )
  }
}

/**
 * 找出草案著录项中仍使用允许占位的字段。
 * @param draft - 已校验草案；缺省时没有著录项。
 * @param policy - 已解析内容卫生策略中的著录项占位规则。
 * @returns 使用允许占位的字段名与占位值。
 */
export function pendingBibliographicFields(
  draft: SpecDraft | undefined,
  policy: ResolvedContentHygienePolicy['policy'],
): PendingBibliographicField[] {
  if (draft === undefined) return []
  const meta = draft.meta
  const fields: readonly [string, string | undefined][] = [
    ['caseNumber', meta.caseNumber],
    ['title', meta.title],
    ['applicant', meta.applicant],
    ['inventor', meta.inventor],
    ['agent', meta.agent],
    ['date', meta.date],
  ]
  return fields.flatMap(([field, value]) => (
    value !== undefined && isBibliographicPlaceholder(value, policy) ? [{ field, value }] : []
  ))
}
