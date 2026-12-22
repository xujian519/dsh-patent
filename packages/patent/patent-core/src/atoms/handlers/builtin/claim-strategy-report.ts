/**
 * claim-strategy 的复核报告渲染与 PFIE 层级读数。
 *
 * 报告供 `review_gate` 人工复核：特征归属、锚点判定来源、从权树、最接近现有技术
 * 编号与单一性提示。顶层组数与最长链取自 `pfe-consistency` 的产出，本模块不重复
 * 走父子链。
 *
 * @module @deepseek-ai/dsh-patent-core/atoms/handlers/builtin/claim-strategy-report
 */

import { tryParseJson } from '../../../llm-json.ts'
import { type PipelineState, getStateString } from '../../handler.ts'
import { type ClaimStrategy } from './claim-strategy-parse.ts'
import { isRecord } from './state-keys.ts'

/**
 * 读取 `pfe-consistency` 已给出的 PFIE 层级读数，避免重复走一遍父子链。
 * @param state - 阶段执行态。
 * @returns 顶层组数与最长链层数；未跑 consistency 阶段或产出不符约定时缺省。
 */
export function readHierarchyReading(state: PipelineState): { roots: number; maxDepth: number } | undefined {
  const text = getStateString(state, 'pfe_consistency_report')
  if (text.trim() === '') return undefined
  const parsed = tryParseJson(text)
  if (!isRecord(parsed)) return undefined
  const roots = parsed['roots']
  const maxDepth = parsed['maxDepth']
  if (typeof roots !== 'number' || typeof maxDepth !== 'number') return undefined
  if (!Number.isInteger(roots) || !Number.isInteger(maxDepth) || roots < 1 || maxDepth < 1) return undefined
  return { roots, maxDepth }
}

/**
 * 渲染策略表报告：特征归属、原文锚点、从权树与现有技术编号。
 * @param strategy - 已复核的策略表。
 * @param hierarchy - `pfe-consistency` 给出的 PFIE 层级读数；未跑该阶段时缺省。
 * @returns 供人工复核的中文报告。
 */
export function renderClaimStrategyReport(
  strategy: ClaimStrategy,
  hierarchy?: { roots: number; maxDepth: number },
): string {
  const groups = strategy.subject_groups ?? []
  const lines = groups.length > 1
    ? [`权利要求策略表：保护客体 ${String(groups.length)} 组`, ...groups.map(group => `- ${group.subject}「${group.claim_name}」必要 ${String(group.essential_features.length)} 项，可选 ${String(group.optional_features.length)} 项，从权 ${String(group.dependent_tree.length)} 项`)]
    : [`权利要求策略表：必要特征 ${String(strategy.essential_features.length)} 项，可选特征 ${String(strategy.optional_features.length)} 项，从权 ${String(strategy.dependent_tree.length)} 项`]
  lines.push('必要特征：')
  for (const feature of strategy.essential_features) {
    lines.push(`- ${feature.id}「${feature.text}」锚点 ${feature.anchor_reason}`)
  }
  if (strategy.optional_features.length > 0) {
    lines.push('可选特征：')
    for (const feature of strategy.optional_features) {
      const kind = feature.kind === undefined ? '' : `（${feature.kind}）`
      lines.push(`- ${feature.id}${kind}「${feature.text}」锚点 ${feature.anchor_reason}`)
    }
  }
  if (strategy.dependent_tree.length > 0) {
    lines.push('从权树：')
    for (const node of strategy.dependent_tree) {
      const parents = typeof node.parent === 'number' ? String(node.parent) : node.parent.join(' 或 ')
      lines.push(`- 权利要求${String(node.number)} → 引用${parents}（${node.feature_id}）`)
    }
  }
  if (strategy.prior_art_normalized !== undefined) {
    lines.push(`现有技术编号：模型输出「${strategy.prior_art_normalized}」，按未点名处理（null）。`)
  }
  lines.push(strategy.prior_art_ref === null
    ? '最接近现有技术：未点名（prior_art_ref = null）'
    : `最接近现有技术：${strategy.prior_art_ref}`)
  if (hierarchy !== undefined && hierarchy.maxDepth > 1) {
    lines.push(`PFIE 层级：顶层构思 ${hierarchy.roots} 组，最长链 ${hierarchy.maxDepth} 层`)
    if (hierarchy.roots > 1) {
      lines.push('单一性提示：顶层构思多于一组，需确认它们是否共享同一特定技术特征（第31条第1款）；不共享的构思应分案或另起独立权利要求。')
    }
  }
  return lines.join('\n')
}
