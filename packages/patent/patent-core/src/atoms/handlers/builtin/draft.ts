/**
 * 撰写域原子：draft-claims（按策略表确定性渲染权利要求书）。
 *
 * 分工：`claim-strategy` 已决定必要/可选特征、从权树与最接近现有技术；
 * 本原子不再让模型自由撰写全文，而是：
 *
 * 1. 读取 `claim_strategy`（JSON），把特征编号映射回特征文本；
 * 2. 调用 {@link draftClaims} 渲染独立权利要求与多路从权树（B1 的
 *    `dependent_tree`）；
 * 3. 可选的第二步「从权专员」只重排或补充从权，独立权利要求文本保持渲染结果；
 * 4. 最终文本再过 {@link lintClaimText}：任一 error 即否决本轮草稿，不写
 *    `claims_draft`，避免半成品覆盖已确认稿。
 *
 * `slop_clean` 回退到本阶段时，策略表不变，因此特征归属不变；从权专员在带
 * `slop_revision_hint` 时只调整从权表述。
 */

import {
  type ClaimViolation,
  type DraftedClaim,
  type SubjectClaimGroup,
  claimCountViolations,
  draftClaims,
  validateClaims,
} from '../../../claim-draft/index.ts'
import { lintClaimText, type ClaimLintReport } from '../../../claim-lint/index.ts'
import { type Atom } from '../../atom.ts'
import {
  type PipelineState,
  type StageExecuteInput,
  type StageHandler,
  getStateString,
} from '../../handler.ts'
import { readAtomTunables } from '../../tunables.ts'
import { degraded } from './llm.ts'
import { readStateText } from './state-keys.ts'
import { buildTreeFrom, parseStrategy } from './draft-strategy.ts'
import { renderSpecialistDependents, specializeDependents, type SpecialistOutcome } from './draft-specialist.ts'

/** draft-claims 原子：按策略表渲染权利要求书并执行形式否决。 */
export const draftClaimsAtom: Atom = {
  name: 'draft-claims',
  description:
    '按 claim-strategy 的特征表与从权树确定性渲染权利要求书（独权+多路从权），从权专员只重排或补充带可选特征表 feature_id 的从权，claim_lint 任一 error 否决本轮草稿',
  category: 'extract',
  inputSchema: [
    'claim_strategy',
    'claim_strategy_report',
    'max_claims',
    'slop_revision_hint',
  ],
  outputSchema: ['claims_draft', 'draft_claims_result', 'review_context'],
  usesModel: true,
}

/**
 * 渲染权利要求正文。
 * @param claims - 已排序的权利要求。
 * @returns `1. …` 形式的全文。
 */
function renderClaims(claims: readonly DraftedClaim[]): string {
  return claims.map(claim => `${String(claim.number)}. ${claim.text}`).join('\n\n')
}

/**
 * 汇总 lint 发现的可读原因。
 * @param report - claim_lint 报告。
 * @returns 前三条 error 的说明。
 */
function lintReason(report: ClaimLintReport): string {
  const errors = report.findings.filter(finding => finding.severity === 'error')
  const listed = errors.slice(0, 3).map(finding => `权${String(finding.claim)} ${finding.rule}: ${finding.message}`)
  return `claim_lint 否决本轮草稿（${String(report.errorCount)} 项 error）：${listed.join('；')}`
}

/**
 * 渲染复核上下文：特征表、从权树与权利要求草稿。
 * @param strategyReport - `claim_strategy_report` 文本。
 * @param claimsText - 权利要求全文。
 * @returns 审批门展示的复核上下文。
 */
function renderReviewContext(strategyReport: string, claimsText: string): string {
  return [
    '披露分析报告、权利要求与说明书草案需人工复核后方可交付。',
    '',
    '【权利要求策略表】',
    strategyReport,
    '',
    '【权利要求草稿】',
    claimsText,
  ].join('\n')
}

/** draft-claims 执行器：读策略表、确定性渲染、从权专员与形式否决。 */
export class DraftClaimsHandler implements StageHandler {
  readonly name = 'draft-claims'
  readonly category = 'extract' as const

  /**
   * 执行 draft-claims 阶段，返回下一管线状态。
   * @param execInput - 阶段执行输入（state 携带策略表与可选修订提示）。
   * @returns 下一管线状态（可能带降级标记）。
   */
  async execute(execInput: StageExecuteInput): Promise<PipelineState> {
    const { state, provider, signal } = execInput
    const tuned = readAtomTunables(state, { temperature: 0.1, promptLimit: 8000 })
    if (!tuned.ok) return degraded('draft-claims', tuned.reason)
    const { temperature } = tuned.tunables
    const raw = readStateText(state, 'claim_strategy')
    if (raw === undefined) return degraded('draft-claims', '输入为空（state.claim_strategy 缺失，需先执行 claim-strategy）')
    const parsed = parseStrategy(raw)
    if (typeof parsed === 'string') return degraded('draft-claims', parsed)
    const groups = parsed.groups
    const tree = groups === undefined ? buildTreeFrom(parsed.nodes, parsed.optional) : []
    if (typeof tree === 'string') return degraded('draft-claims', tree)
    const hint = getStateString(state, 'slop_revision_hint')
    const maxClaims = state['max_claims']
    const maxClaimCount = typeof maxClaims === 'number' && Number.isInteger(maxClaims) && maxClaims > 0 ? maxClaims : undefined

    const subjectGroups: SubjectClaimGroup[] = []
    for (const group of groups ?? []) {
      const groupTree = buildTreeFrom(group.nodes, group.optional)
      if (typeof groupTree === 'string') return degraded('draft-claims', groupTree)
      subjectGroups.push({
        subject: group.subject,
        claim_name: group.claim_name,
        technical_features: group.essential.map(feature => feature.text),
        ...(groupTree.length > 0
          ? { dependent_tree: groupTree }
          : { optional_features: group.optional.map(feature => feature.text) }),
      })
    }

    const priorArtInput = parsed.prior_art_text.trim().length > 0 ? { prior_art: parsed.prior_art_text } : {}
    const dependentTreeInput = tree.length > 0 ? { dependent_tree: tree } : {}
    const claimCapInput = maxClaimCount !== undefined ? { max_claims: maxClaimCount } : {}
    const deterministic = subjectGroups.length > 0
      ? draftClaims({
        invention_name: parsed.invention_name,
        tech_domain: parsed.tech_domain,
        subject_groups: subjectGroups,
        ...priorArtInput,
        ...claimCapInput,
      })
      : draftClaims({
        invention_name: parsed.invention_name,
        tech_domain: parsed.tech_domain,
        technical_features: parsed.essential.map(feature => feature.text),
        ...dependentTreeInput,
        ...priorArtInput,
        ...claimCapInput,
      })

    let specialist: SpecialistOutcome = { applied: false, reason: '未配置 LLM，保留确定性从权' }
    const independentClaims = deterministic.claims.slice(0, 1)
    const dependentClaims = deterministic.claims.slice(1)
    let claims = deterministic.claims
    if (subjectGroups.length > 0) {
      specialist = { applied: false, reason: '多保护客体草稿保留确定性从权，未交给从权专员' }
    } else if (provider !== undefined && dependentClaims.length > 0) {
      specialist = await specializeDependents(
        provider,
        independentClaims.map(claim => claim.text).join(''),
        parsed.optional,
        dependentClaims,
        hint,
        temperature,
        signal,
      )
      if (specialist.applied) {
        claims = [...independentClaims, ...renderSpecialistDependents(specialist.dependents, parsed.invention_name)]
      }
    } else if (dependentClaims.length === 0) {
      specialist = { applied: false, reason: '没有从属权利要求，跳过从权专员' }
    }

    const violations: ClaimViolation[] = [
      ...validateClaims(claims),
      ...claimCountViolations(claims.length, maxClaimCount),
    ]
    const blocking = violations.find(violation => violation.severity === 'error')
    if (blocking !== undefined) {
      return degraded('draft-claims', `形式校验否决本轮草稿：${blocking.rule} ${blocking.message}`)
    }

    const claimsText = renderClaims(claims)
    const lint = lintClaimText(claimsText, maxClaimCount !== undefined ? { maxClaims: maxClaimCount } : {})
    if (!lint.passed) return degraded('draft-claims', lintReason(lint))

    const strategyReport = getStateString(state, 'claim_strategy_report')
    const effectiveTree = specialist.applied
      ? specialist.dependents.map(dependent => ({
        number: dependent.number,
        parent: dependent.parent,
        feature_id: dependent.feature_id,
        text: dependent.text,
      }))
      : undefined
    const result = {
      strategy: {
        essential: parsed.essential.map(feature => feature.id),
        optional: parsed.optional.map(feature => feature.id),
        dependent_tree: parsed.nodes,
        ...(effectiveTree !== undefined ? { effective_tree: effectiveTree } : {}),
      },
      specialist: specialist.applied ? 'applied' : 'skipped',
      ...(specialist.applied ? {} : { specialist_reason: specialist.reason }),
      violations,
      lint: {
        errors: lint.errorCount,
        warnings: lint.warningCount,
        findings: lint.findings,
      },
      claims,
    }
    return {
      claims_draft: claimsText,
      draft_claims_result: JSON.stringify(result),
      review_context: renderReviewContext(strategyReport, claimsText),
    }
  }
}
