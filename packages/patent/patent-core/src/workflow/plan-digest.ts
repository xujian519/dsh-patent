/**
 * 计划编译的摘要与标识：信号摘要只覆盖理由 id，选择摘要覆盖执行/跳过集。
 *
 * 摘要不包含时间、模型输出或命中片段，因此同一输入与同一覆盖表在重放、
 * 录制会话与不同进程间得到相同 planId。
 *
 * @module @deepseek-ai/dsh-patent-core/workflow/plan-digest
 */

import { brandString } from '@deepseek-ai/dsh-brand'
import { digestText } from './signal.ts'
import type {
  PatentPlanId,
  PlanFallback,
  PlanSignal,
  PlanSkippedStage,
} from './plan-types.ts'

/**
 * 计算信号摘要：只覆盖排序后的非否定理由 id。
 * @param signal - 案由信号。
 * @returns 16 位十六进制摘要。
 */
export function digestSignal(signal: PlanSignal): string {
  const asserted = new Set<string>()
  const negated = new Set<string>()
  for (const ground of signal.grounds) {
    if (ground.negated) negated.add(ground.id)
    else asserted.add(ground.id)
  }
  const ids = [...asserted].sort()
  const conflicts = ids.filter(id => negated.has(id))
  const payload = conflicts.length === 0
    ? ids.join('\n')
    : `${ids.join('\n')}\nconflict:${conflicts.join(',')}`
  return digestText(payload)
}

/**
 * 计算计划摘要：基础 id、回退策略、信号摘要、执行集与跳过集/原因。
 * @param input - 摘要输入。
 * @param input.baseManifestId - 基础 manifest id。
 * @param input.executed - 执行阶段 id，按 manifest 顺序。
 * @param input.skipped - 跳过阶段及原因，按 manifest 顺序。
 * @param input.fallback - 回退策略。
 * @param input.signalDigest - 信号摘要。
 * @returns 16 位十六进制摘要。
 */
export function digestPlan(input: {
  baseManifestId: string
  executed: readonly string[]
  skipped: readonly PlanSkippedStage[]
  fallback: PlanFallback
  signalDigest: string
}): string {
  const skipped = input.skipped
    .map(item => `${item.stageId}:${item.reasonCode}:${item.groundIds.join('|')}`)
    .join(',')
  return digestText([
    input.baseManifestId,
    input.fallback,
    input.signalDigest,
    input.executed.join(','),
    skipped,
  ].join('\n'))
}

/**
 * 生成稳定计划标识。
 * @param baseManifestId - 基础 manifest id。
 * @param digest - 计划摘要。
 * @returns `<baseManifestId>@<摘要前 12 位>`。
 */
export function makePlanId(baseManifestId: string, digest: string): PatentPlanId {
  return brandString<PatentPlanId>(`${baseManifestId}@${digest.slice(0, 12)}`)
}

/**
 * 把持久化的计划身份读回品牌类型。
 * @param value - {@link makePlanId} 写出的 `<manifestId>@<12 位十六进制>`。
 * @returns 计划身份。
 * @throws Error 当值不是本模块写出的形状。
 */
export function parsePlanId(value: string): PatentPlanId {
  if (!/^.+@[0-9a-f]{12}$/u.test(value)) throw new Error(`not a plan id: ${JSON.stringify(value)}`)
  return brandString<PatentPlanId>(value)
}
