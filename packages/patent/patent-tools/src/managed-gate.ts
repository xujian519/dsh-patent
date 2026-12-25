/**
 * Managed delivery-gate checks and evidence helpers shared by patent tools.
 * @module @deepseek-ai/dsh-patent-tools/managed-gate
 */

import { filingTextsFromDraft, type SpecDraft } from '@deepseek-ai/dsh-patent-core'
import { PatentCaseProtocolError } from '@deepseek-ai/dsh-patent-case/protocol'
import {
  checkGateValidations,
  MANAGED_LAW_VERIFY_VALIDATION,
  MANAGED_RULE_CHECK_VALIDATION,
  textGateInputRef,
  type CaseToolScope,
  type GateValidationRequirement,
} from '@deepseek-ai/dsh-patent-case-tools'
import { MANAGED_FILING_RULE_CHECK_SCOPE } from './managed-rule-gate.ts'

/**
 * Build the required input-bound checks for one managed filing draft.
 * Both checks must have evaluated the exact filing-text projection the engine
 * will use, under the current restriction generation; the rule check must also
 * cover the filing-drafting rule scope.
 * @param draft - Validated managed filing draft.
 * @returns Required gate validations bound to the draft's full-text projection and rule scope.
 */
export function managedFilingInputRequirements(draft: SpecDraft): readonly GateValidationRequirement[] {
  const textRef = textGateInputRef('text', filingTextsFromDraft(draft).text)
  const scopeRef = textGateInputRef('scope', MANAGED_FILING_RULE_CHECK_SCOPE)
  return [
    { ...MANAGED_RULE_CHECK_VALIDATION, inputRefs: [textRef, scopeRef] },
    { ...MANAGED_LAW_VERIFY_VALIDATION, inputRefs: [textRef] },
  ]
}

/**
 * Assert that current input-bound rule and law checks exist for one managed filing draft.
 * @param scope - Current managed operation scope.
 * @param draft - Validated managed filing draft about to be composed.
 * @throws PatentCaseProtocolError with `DEPENDENCY_STALE` when evidence is missing or stale.
 */
export async function assertManagedFilingInputChecks(
  scope: Pick<CaseToolScope, 'restrictionGeneration' | 'readGateValidations'>,
  draft: SpecDraft,
): Promise<void> {
  const result = await checkGateValidations(scope, managedFilingInputRequirements(draft))
  if (result.ready) return
  const problems = result.results
    .filter(item => !item.satisfied)
    .map((item) => {
      const tool = item.requirement.capability === MANAGED_RULE_CHECK_VALIDATION.capability
        ? 'rule_check'
        : 'law_verify'
      if (item.failures.length === 0) {
        return `缺少 ${tool} 对当前草案文本的通过记录`
      }
      const details = item.failures.map(failure =>
        `${failure.validation.body.validationId}: ${failure.reasons.join('、')}`)
      return `${tool} 记录已失效（${details.join('；')}）`
    })
  throw new PatentCaseProtocolError(
    'DEPENDENCY_STALE',
    `受管成文缺少当前草案的有效检查记录：${problems.join('；')}。`
      + `请对当前草案全文以 scope=${MANAGED_FILING_RULE_CHECK_SCOPE}`
      + '（或 patent-full、领域 scope 等覆盖成文规则域的 scope）重新运行 rule_check，并重新运行 law_verify 后再成文。',
  )
}
