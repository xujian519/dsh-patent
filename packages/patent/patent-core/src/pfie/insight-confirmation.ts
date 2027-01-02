/**
 * 发明认知确认凭证的纯构造函数与只读解析。
 *
 * 凭证绑定交底书摘要与逐条确认的 `(unitId, insight)` 内容；`pfeDigest` 只记录
 * 发明人当时看到的快照。确认不写回 `pfe_triples`，晋升由纯函数派生新快照。
 * @module @deepseek-ai/dsh-patent-core/pfie/insight-confirmation
 */

import type { ApprovalReceipt } from '../figure/approval.ts'
import { contentDigest, receiptRef } from '../figure/digest.ts'
import { pfeDigests } from './digest.ts'
import type { PfeParseResult } from './model.ts'
import type {
  ConfirmedInsightEntry,
  InsightCandidateAcceptance,
  InsightCandidateInput,
  InsightCandidateTarget,
  InsightConfirmationPayload,
  PFETriple,
} from './types.ts'

/** 确认凭证解析出的一条已确认发明认知。 */
export type ConfirmedInsightView = {
  readonly unitId: string
  readonly insight: string
  readonly receiptRef: string
  readonly reviewer: string
  readonly confirmedAt: string
}

/** 当前 PFIE 与原文下的确认解析结果。 */
export type InsightConfirmationResolution = {
  readonly confirmed: readonly ConfirmedInsightView[]
  readonly staleReceiptCount: number
  readonly ignoredEntryCount: number
}

/**
 * 计算一条候选内容的 canonical 摘要。
 * @param candidate - 除 `candidateDigest` 外的候选内容。
 * @returns 64 位摘要。
 */
export function insightCandidateDigest(
  candidate: Omit<InsightCandidateAcceptance, 'candidateDigest'>,
): string {
  return contentDigest(candidate)
}

/** 取候选内容中参与摘要的字段，省略未给出的可选字段。 */
function candidateContent(candidate: InsightCandidateAcceptance): Omit<InsightCandidateAcceptance, 'candidateDigest'> {
  return {
    candidateId: candidate.candidateId,
    sourceUnitId: candidate.sourceUnitId,
    target: candidate.target,
    insight: candidate.insight,
    ...(candidate.problem === undefined ? {} : { problem: candidate.problem }),
    ...(candidate.features === undefined ? {} : { features: candidate.features }),
    ...(candidate.effects === undefined ? {} : { effects: candidate.effects }),
  }
}

/** 判断候选保存的摘要是否与内容一致。 */
function candidateDigestMatches(candidate: InsightCandidateAcceptance): boolean {
  return insightCandidateDigest(candidateContent(candidate)) === candidate.candidateDigest
}

/** 读取文本数组：任一项空白即失败。 */
function readNormalizedTexts(values: readonly string[] | undefined, label: string): string[] | string | undefined {
  if (values === undefined) return undefined
  const result: string[] = []
  for (const value of values) {
    const trimmed = value.trim()
    if (trimmed.length === 0) return `${label} 含有空项`
    result.push(trimmed)
  }
  return result
}

/**
 * 校验节点与候选并构造确认凭证内容。
 * @param input - 当前 PFIE、原文、确认节点 id 与可选的采纳候选。
 * @returns 已绑定摘要的凭证内容，或具体失败原因。
 */
export function buildInsightConfirmationPayload(input: {
  readonly triples: readonly PFETriple[]
  readonly sourceText: string
  readonly unitIds: readonly string[]
  readonly candidates?: readonly InsightCandidateInput[]
}): PfeParseResult<InsightConfirmationPayload> {
  const { triples } = input
  const byId = new Map(triples.map(triple => [triple.id, triple]))
  const confirmedUnits: ConfirmedInsightEntry[] = []
  const seenUnits = new Set<string>()
  for (const unitId of input.unitIds) {
    if (seenUnits.has(unitId)) return { ok: false, reason: `unit_ids 含有重复项：${unitId}` }
    seenUnits.add(unitId)
    const triple = byId.get(unitId)
    if (triple === undefined) return { ok: false, reason: `unit_ids 引用了不存在的节点 ${unitId}` }
    if (triple.insight === undefined || triple.insight.trim().length === 0) {
      return { ok: false, reason: `节点 ${unitId} 没有可确认的发明认知` }
    }
    confirmedUnits.push({ unitId, insight: triple.insight })
  }
  const candidates = input.candidates ?? []
  if (confirmedUnits.length === 0 && candidates.length === 0) {
    return { ok: false, reason: '至少需要确认一个节点或采纳一个候选' }
  }
  let maxSuffix = 0
  for (const triple of triples) {
    const match = /^T(\d+)$/u.exec(triple.id)
    if (match !== null) maxSuffix = Math.max(maxSuffix, Number(match[1]))
  }
  const acceptedCandidates: InsightCandidateAcceptance[] = []
  const seenCandidates = new Set<string>()
  const fillTargets = new Set<string>()
  for (const candidate of candidates) {
    const candidateId = candidate.candidateId.trim()
    if (candidateId.length === 0) return { ok: false, reason: '候选缺少 candidateId' }
    if (seenCandidates.has(candidateId)) return { ok: false, reason: `候选 id 重复：${candidateId}` }
    seenCandidates.add(candidateId)
    const sourceUnitId = candidate.sourceUnitId.trim()
    if (sourceUnitId.length === 0 || !byId.has(sourceUnitId)) {
      return { ok: false, reason: `候选 ${candidateId} 的来源节点不存在：${sourceUnitId}` }
    }
    const insight = candidate.insight.trim()
    if (insight.length === 0) return { ok: false, reason: `候选 ${candidateId} 缺少发明认知` }
    const problem = candidate.problem?.trim()
    if (candidate.problem !== undefined && (problem === undefined || problem.length === 0)) {
      return { ok: false, reason: `候选 ${candidateId} 的 problem 不是非空字符串` }
    }
    const features = readNormalizedTexts(candidate.features, `候选 ${candidateId} 的 features`)
    if (typeof features === 'string') return { ok: false, reason: features }
    const effects = readNormalizedTexts(candidate.effects, `候选 ${candidateId} 的 effects`)
    if (typeof effects === 'string') return { ok: false, reason: effects }
    let target: InsightCandidateTarget
    if (candidate.target.kind === 'fill-insight') {
      const unitId = candidate.target.unitId.trim()
      const unit = byId.get(unitId)
      if (unit === undefined) return { ok: false, reason: `fill-insight 目标不存在：${unitId}` }
      if (unit.insight !== undefined && unit.insight.trim().length > 0) {
        return { ok: false, reason: `fill-insight 目标 ${unitId} 已有发明认知` }
      }
      if (fillTargets.has(unitId)) {
        return { ok: false, reason: `候选 ${candidateId} 重复指向 fill-insight 目标 ${unitId}` }
      }
      fillTargets.add(unitId)
      target = { kind: 'fill-insight', unitId }
    } else {
      if (problem === undefined || problem.length === 0) {
        return { ok: false, reason: `new-unit 候选 ${candidateId} 缺少非空 problem` }
      }
      const rawParentId = candidate.target.parentId
      const parentId = rawParentId?.trim()
      if (rawParentId !== undefined && (parentId === undefined || !byId.has(parentId))) {
        return { ok: false, reason: `new-unit 的 parentId 不存在：${rawParentId}` }
      }
      maxSuffix += 1
      target = {
        kind: 'new-unit',
        ...(parentId === undefined ? {} : { parentId }),
        resultUnitId: `T${maxSuffix}`,
      }
    }
    const base = {
      candidateId,
      sourceUnitId,
      target,
      insight,
      ...(problem === undefined ? {} : { problem }),
      ...(features === undefined ? {} : { features }),
      ...(effects === undefined ? {} : { effects }),
    }
    acceptedCandidates.push({ ...base, candidateDigest: insightCandidateDigest(base) })
  }
  return {
    ok: true,
    value: {
      scope: 'insight-confirmation',
      ...pfeDigests(triples, input.sourceText),
      confirmedUnits,
      acceptedCandidates,
    },
  }
}

/**
 * 按当前 PFIE 与原文解析仍有效的确认结果。
 * @param receipts - 已校验签发方与签名的凭证；非 `insight-confirmation` 范围被忽略。
 * @param triples - 当前 PFIE 条目。
 * @param sourceText - 当前交底书原文。
 * @returns 已确认的发明认知、陈旧凭证数与未命中条目数。
 */
export function resolveConfirmedInsights(
  receipts: readonly ApprovalReceipt[],
  triples: readonly PFETriple[],
  sourceText: string,
): InsightConfirmationResolution {
  const current = pfeDigests(triples, sourceText)
  const byId = new Map(triples.map(triple => [triple.id, triple]))
  const confirmed: ConfirmedInsightView[] = []
  const claimed = new Set<string>()
  let staleReceiptCount = 0
  let ignoredEntryCount = 0
  for (const receipt of receipts) {
    if (receipt.scope !== 'insight-confirmation' || receipt.decision !== 'approved') continue
    if (receipt.sourceDigest !== current.sourceDigest) {
      staleReceiptCount += 1
      continue
    }
    const ref = receiptRef(receipt, 'insight_confirmation')
    const claim = (unitId: string, insight: string): void => {
      const unit = byId.get(unitId)
      if (unit === undefined || unit.insight !== insight) {
        ignoredEntryCount += 1
        return
      }
      if (claimed.has(unitId)) return
      claimed.add(unitId)
      confirmed.push({ unitId, insight, receiptRef: ref, reviewer: receipt.reviewer, confirmedAt: receipt.reviewedAt })
    }
    for (const entry of receipt.confirmedUnits) {
      claim(entry.unitId, entry.insight)
    }
    for (const candidate of receipt.acceptedCandidates) {
      if (!candidateDigestMatches(candidate)) {
        ignoredEntryCount += 1
        continue
      }
      if (candidate.target.kind === 'fill-insight') {
        claim(candidate.target.unitId, candidate.insight)
        continue
      }
      const unit = byId.get(candidate.target.resultUnitId)
      const parentMatches = unit !== undefined
        && (unit.parentId ?? undefined) === (candidate.target.parentId ?? undefined)
      if (unit === undefined || !parentMatches) {
        ignoredEntryCount += 1
        continue
      }
      claim(candidate.target.resultUnitId, candidate.insight)
    }
  }
  return { confirmed, staleReceiptCount, ignoredEntryCount }
}

/**
 * 把已采纳候选应用到 PFIE 快照，返回新数组。
 * @param triples - 基线 PFIE 条目；不修改输入。
 * @param accepted - 凭证中被采纳的候选。
 * @returns 晋升后的新 PFIE 数组，或具体失败原因。
 */
export function applyConfirmedCandidates(
  triples: readonly PFETriple[],
  accepted: readonly InsightCandidateAcceptance[],
): PfeParseResult<readonly PFETriple[]> {
  const result: PFETriple[] = triples.map(triple => ({
    ...triple,
    features: [...triple.features],
    effects: [...triple.effects],
  }))
  const ids = new Set(result.map(triple => triple.id))
  const seenCandidates = new Set<string>()
  for (const candidate of accepted) {
    if (seenCandidates.has(candidate.candidateId)) {
      return { ok: false, reason: `候选 id 重复：${candidate.candidateId}` }
    }
    seenCandidates.add(candidate.candidateId)
    if (!candidateDigestMatches(candidate)) {
      return { ok: false, reason: `候选 ${candidate.candidateId} 的摘要与内容不符` }
    }
    if (candidate.insight.trim().length === 0) {
      return { ok: false, reason: `候选 ${candidate.candidateId} 缺少发明认知` }
    }
    const target = candidate.target
    if (target.kind === 'fill-insight') {
      const index = result.findIndex(triple => triple.id === target.unitId)
      if (index < 0) return { ok: false, reason: `fill-insight 目标不存在：${target.unitId}` }
      const unit = result[index] as PFETriple
      if (unit.insight !== undefined && unit.insight.trim().length > 0) {
        if (unit.insight === candidate.insight) continue
        return { ok: false, reason: `fill-insight 目标 ${target.unitId} 已有不同的发明认知` }
      }
      result[index] = { ...unit, insight: candidate.insight }
      continue
    }
    const existing = result.find(triple => triple.id === target.resultUnitId)
    if (existing !== undefined) {
      const sameParent = (existing.parentId ?? undefined) === (target.parentId ?? undefined)
      if (existing.insight === candidate.insight && sameParent) continue
      return { ok: false, reason: `resultUnitId ${target.resultUnitId} 已指向不同内容` }
    }
    if (candidate.problem === undefined || candidate.problem.trim().length === 0) {
      return { ok: false, reason: `new-unit 候选 ${candidate.candidateId} 缺少非空 problem` }
    }
    if (target.parentId !== undefined && !ids.has(target.parentId)) {
      return { ok: false, reason: `new-unit 的 parentId 不存在：${target.parentId}` }
    }
    result.push({
      id: target.resultUnitId,
      problem: candidate.problem,
      insight: candidate.insight,
      ...(target.parentId === undefined ? {} : { parentId: target.parentId }),
      features: [...(candidate.features ?? [])],
      effects: [...(candidate.effects ?? [])],
    })
    ids.add(target.resultUnitId)
  }
  return { ok: true, value: result }
}
