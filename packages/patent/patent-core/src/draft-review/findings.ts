/**
 * src/draft-review/findings — 逐条销账用的稳定 finding id 与跨轮对账。
 *
 * draft-review 每跑一轮，把当轮可执行争议点按稳定 id 记进 `_revision_ledger_rounds`。
 * 该键刻意不列入任何 atom 的 `outputSchema`：回退清理会删除已声明输出键，而这份轮次
 * 记录必须跨回退保留，下一轮才认得出上一轮标记过哪些问题，逐条判定已销账、仍存在还是
 * 新出现。finding id 只由口径与定位（权项号/特征号）派生，不含 anchor——锚点是模型
 * 每轮重新摘录的文本，措辞变动会让同一个问题在轮次间被误判成新问题。
 */

import { isJsonRecord } from '../llm-json.ts'
import {
  DRAFT_REVIEW_CATEGORIES,
  DRAFT_REVIEW_DISMISSAL_REASONS,
  DRAFT_REVIEW_RECOMMENDATIONS,
  draftReviewGapId,
  type DraftReviewCategory,
  type DraftReviewDispute,
  type DraftReviewDisposition,
  type DraftReviewDispositionOutcome,
  type DraftReviewDismissalReason,
  type DraftReviewRecommendation,
} from './types.ts'

/** 账本轮次记录的状态键；不在任何 outputSchema 中，故跨回退保留。 */
export const REVISION_LEDGER_ROUNDS_KEY = '_revision_ledger_rounds'

/** 上一轮复核清单最多列示的 finding 数；也是可处置 findingId 的上限。 */
export const PRIOR_FINDINGS_LIMIT = 12

/**
 * 一条争议点的稳定 finding id。
 * @param dispute - 已构造的争议点。
 * @returns 形如 `draft-review:enablement:claim1` 的 id；定位优先权项号，其次特征号，都缺时按全篇。
 */
export function draftReviewFindingId(dispute: DraftReviewDispute): string {
  const locator = dispute.claimNumber !== undefined
    ? `claim${String(dispute.claimNumber)}`
    : dispute.featureId !== undefined
      ? `feat-${dispute.featureId}`
      : 'doc'
  return `${draftReviewGapId(dispute.category)}:${locator}`
}

/**
 * 一条 finding 的人可读定位（权项/特征/全篇）；与 finding id 同源派生。
 * @param dispute - 已构造的争议点。
 * @returns 定位文本。
 */
export function draftReviewFindingLocator(dispute: DraftReviewDispute): string {
  if (dispute.claimNumber !== undefined) return `权利要求 ${String(dispute.claimNumber)}`
  if (dispute.featureId !== undefined) return `特征 ${dispute.featureId}`
  return '全篇'
}

/** 上一轮复核清单的一组条目；同一 finding id 的多条 dispute 合并显示。 */
export type DraftReviewPriorFindingGroup = {
  findingId: string
  /** 该组第一条争议点，用于渲染口径、定位与建议。 */
  dispute: DraftReviewDispute
  /** 同 id 的条目数；大于 1 时清单注明同类同定位多条。 */
  count: number
}

/**
 * 按稳定 finding id 分组并按首次出现排序，截断到 {@link PRIOR_FINDINGS_LIMIT} 组。
 * 一组只占一行，因此上限按唯一 finding id 计，不按同一 id 的 dispute 条数计。
 * @param disputes - 上一轮的可执行争议点。
 * @returns 列示的组与未列示的 dispute 数。
 */
export function groupPriorFindings(disputes: readonly DraftReviewDispute[]): {
  groups: DraftReviewPriorFindingGroup[]
  omittedFindings: number
} {
  const all: DraftReviewPriorFindingGroup[] = []
  const index = new Map<string, number>()
  for (const dispute of disputes) {
    const findingId = draftReviewFindingId(dispute)
    const existing = index.get(findingId)
    if (existing === undefined) {
      index.set(findingId, all.length)
      all.push({ findingId, dispute, count: 1 })
      continue
    }
    const group = all[existing]
    /* v8 ignore next -- index entries always point at an existing group. */
    if (group === undefined) continue
    group.count += 1
  }
  const groups = all.slice(0, PRIOR_FINDINGS_LIMIT)
  const omittedFindings = all.slice(PRIOR_FINDINGS_LIMIT).reduce((sum, group) => sum + group.count, 0)
  return { groups, omittedFindings }
}

/**
 * 提示词实际列出的 finding id；处置只接受这些 id。
 * @param disputes - 上一轮的可执行争议点。
 * @returns 按清单顺序排列的 finding id。
 */
export function listedPriorFindingIds(disputes: readonly DraftReviewDispute[]): string[] {
  return groupPriorFindings(disputes).groups.map(group => group.findingId)
}

/** 模型对一条已消失历史 finding 的处置，写入轮次账本时带实际轮次。 */
export type DraftReviewLedgerDisposition = DraftReviewDisposition & { round: number }

/** 当前有效销账分类；条目复现时移除 `clearance`。 */
export type DraftReviewClearance = {
  outcome: DraftReviewDispositionOutcome | 'unclassified'
  round: number
  reason?: DraftReviewDismissalReason
  note?: string
}

/** 一轮换位审查的账本记录：轮次序号、该轮可执行争议点与合法处置。 */
export type DraftReviewLedgerRound = {
  /** 轮次序号（1 基），按 draft-review 实际执行顺序递增。 */
  round: number
  /** 该轮的可执行争议点（recommendation 非 none）。 */
  findings: DraftReviewDispute[]
  /** 模型对本轮不再出现的历史 finding 的合法处置；旧轮次缺省按空数组读取。 */
  dispositions?: DraftReviewLedgerDisposition[]
}

/** 判定值是否为已登记的审查口径。 */
function isReviewCategory(value: unknown): value is DraftReviewCategory {
  return typeof value === 'string' && (DRAFT_REVIEW_CATEGORIES as readonly string[]).includes(value)
}

/** 判定值是否为已登记的审查建议。 */
function isReviewRecommendation(value: unknown): value is DraftReviewRecommendation {
  return typeof value === 'string' && (DRAFT_REVIEW_RECOMMENDATIONS as readonly string[]).includes(value)
}

/** 判定值是否为已登记的驳回理由。 */
function isDismissalReason(value: unknown): value is DraftReviewDismissalReason {
  return typeof value === 'string' && (DRAFT_REVIEW_DISMISSAL_REASONS as readonly string[]).includes(value)
}

/**
 * 读取一条账本争议点；字段或取值不合法时返回 undefined。
 * @param value - 账本中的候选争议点。
 * @returns 收窄并去除未知字段后的争议点。
 */
function readLedgerDispute(value: unknown): DraftReviewDispute | undefined {
  if (!isJsonRecord(value)) return undefined
  const category = value['category']
  const recommendation = value['recommendation']
  const provision = value['provision']
  if (!isReviewCategory(category) || !isReviewRecommendation(recommendation)) return undefined
  if (typeof provision !== 'string' || provision.trim().length === 0) return undefined
  const claimNumber = value['claimNumber']
  if (claimNumber !== undefined && (typeof claimNumber !== 'number' || !Number.isInteger(claimNumber) || claimNumber < 1)) {
    return undefined
  }
  const featureId = value['featureId']
  if (featureId !== undefined && (typeof featureId !== 'string' || featureId.trim().length === 0)) return undefined
  const anchor = value['anchor']
  if (anchor !== undefined && (typeof anchor !== 'string' || anchor.trim().length === 0)) return undefined
  return {
    category,
    provision,
    recommendation,
    ...(claimNumber !== undefined ? { claimNumber } : {}),
    ...(featureId !== undefined ? { featureId } : {}),
    ...(anchor !== undefined ? { anchor } : {}),
  }
}

/**
 * 读取一条账本处置；字段或取值不合法时返回 undefined。
 * @param value - 账本中的候选处置。
 * @returns 收窄并去除未知字段后的处置。
 */
function readLedgerDisposition(value: unknown): DraftReviewLedgerDisposition | undefined {
  if (!isJsonRecord(value)) return undefined
  const findingId = value['findingId']
  const outcome = value['outcome']
  const round = value['round']
  if (typeof findingId !== 'string' || findingId.trim().length === 0) return undefined
  if (outcome !== 'resolved' && outcome !== 'dismissed') return undefined
  if (typeof round !== 'number' || !Number.isInteger(round) || round < 1) return undefined
  const reason = value['reason']
  if (reason !== undefined && !isDismissalReason(reason)) return undefined
  const note = value['note']
  if (note !== undefined && typeof note !== 'string') return undefined
  return {
    findingId,
    outcome,
    round,
    ...(reason !== undefined ? { reason } : {}),
    ...(note !== undefined ? { note } : {}),
  }
}

/**
 * 读取一轮账本记录；任一字段或元素不合法时丢弃整轮。
 * @param value - 账本中的候选轮次。
 * @returns 合法轮次，或 undefined。
 */
function readLedgerRound(value: unknown): DraftReviewLedgerRound | undefined {
  if (!isJsonRecord(value)) return undefined
  const round = value['round']
  if (typeof round !== 'number' || !Number.isInteger(round) || round < 1) return undefined
  const rawFindings = value['findings']
  if (!Array.isArray(rawFindings)) return undefined
  const findings: DraftReviewDispute[] = []
  for (const raw of rawFindings) {
    const finding = readLedgerDispute(raw)
    if (finding === undefined) return undefined
    findings.push(finding)
  }
  const rawDispositions = value['dispositions']
  if (rawDispositions === undefined) return { round, findings }
  if (!Array.isArray(rawDispositions)) return undefined
  const dispositions: DraftReviewLedgerDisposition[] = []
  for (const raw of rawDispositions) {
    const disposition = readLedgerDisposition(raw)
    if (disposition === undefined) return undefined
    dispositions.push(disposition)
  }
  return { round, findings, dispositions }
}

/**
 * 安全读取已累积的轮次记录。
 *
 * 非数组值返回空数组；元素逐项校验，字段、取值或嵌套结构不合法时只丢弃该轮，
 * 避免损坏的记录在折叠时抛 TypeError 或伪造 finding 身份。
 * @param value - state 中 `_revision_ledger_rounds` 的原始值。
 * @returns 合法轮次数组。
 */
export function readLedgerRounds(value: unknown): DraftReviewLedgerRound[] {
  if (!Array.isArray(value)) return []
  const rounds: DraftReviewLedgerRound[] = []
  for (const entry of value) {
    const round = readLedgerRound(entry)
    if (round !== undefined) rounds.push(round)
  }
  return rounds
}

/**
 * 可执行争议点：过滤掉 recommendation 为 none 的条目。
 * @param disputes - 一轮审查的全部争议点。
 * @returns 需要上游改稿的争议点，顺序与输入一致。
 */
export function draftReviewActionableFindings(disputes: readonly DraftReviewDispute[]): DraftReviewDispute[] {
  return disputes.filter(dispute => dispute.recommendation !== 'none')
}

/** 单条 finding 的跨轮判定。 */
export type DraftReviewLedgerEntry = {
  /** 稳定 finding id。 */
  findingId: string
  /** 审查口径。 */
  category: DraftReviewCategory
  /** 法条或指南节号。 */
  provision: string
  /** 人可读定位。 */
  locator: string
  /** 首次标记的轮次。 */
  firstRound: number
  /** 最后一次标记的轮次。 */
  lastSeenRound: number
  /** 末轮是否仍标记着（true=未销账，false=已销账）。 */
  persisting: boolean
  /** 当前非 persisting 条目的销账分类；复现时删除。 */
  clearance?: DraftReviewClearance
  /** 最近一次模型驳回；供“驳回后又复现”提示，不参与 persisting 判定。 */
  lastDismissal?: DraftReviewLedgerDisposition
}

/** 跨轮对账汇总。 */
export type DraftReviewLedgerSummary = {
  /** 账本记录的轮次数。 */
  roundCount: number
  /** 末轮轮次序号（无记录时为 0）。 */
  lastRound: number
  /** 曾标记过的全部 finding 的判定，按首次出现顺序。 */
  entries: DraftReviewLedgerEntry[]
  /** 首轮标记、末轮已消失的条数。 */
  resolved: number
  /** 末轮仍在的条数。 */
  persisting: number
  /** 仅末轮新出现的条数（修订过程中冒出的新问题）。 */
  introduced: number
  /** 当前非 persisting 且 clearance 为 resolved 的条数。 */
  fixed: number
  /** 当前非 persisting 且 clearance 为 dismissed 的条数。 */
  dismissed: number
  /** 当前非 persisting 且 clearance 为 unclassified 的条数。 */
  unclassified: number
}

/**
 * 按稳定 finding id 折叠各轮记录，判定销账 / 未销账 / 新增。
 * @param rounds - draft-review 累积的轮次记录。
 * @returns 对账汇总；rounds 为空时 roundCount 与条目均为零。
 */
export function reconcileDraftReviewLedger(
  rounds: readonly DraftReviewLedgerRound[],
): DraftReviewLedgerSummary {
  const latest = rounds.at(-1)
  const lastRound = latest === undefined ? 0 : latest.round
  const byId = new Map<string, DraftReviewLedgerEntry>()
  for (const round of rounds) {
    const roundIds = new Set<string>()
    for (const finding of round.findings) {
      const findingId = draftReviewFindingId(finding)
      roundIds.add(findingId)
      const entry = byId.get(findingId)
      if (entry === undefined) {
        byId.set(findingId, {
          findingId,
          category: finding.category,
          provision: finding.provision,
          locator: draftReviewFindingLocator(finding),
          firstRound: round.round,
          lastSeenRound: round.round,
          persisting: round.round === lastRound,
        })
      } else {
        entry.lastSeenRound = round.round
        entry.persisting = round.round === lastRound
        delete entry.clearance
      }
    }
    for (const disposition of round.dispositions ?? []) {
      if (roundIds.has(disposition.findingId)) continue
      const entry = byId.get(disposition.findingId)
      /* v8 ignore next -- handler validates ids against the prior round; defensive fold ignores unknown ids. */
      if (entry === undefined) continue
      entry.clearance = {
        outcome: disposition.outcome,
        round: disposition.round,
        ...(disposition.reason === undefined ? {} : { reason: disposition.reason }),
        ...(disposition.note === undefined ? {} : { note: disposition.note }),
      }
      if (disposition.outcome === 'dismissed') entry.lastDismissal = disposition
    }
  }
  const entries = [...byId.values()]
  for (const entry of entries) {
    if (entry.persisting) {
      delete entry.clearance
      continue
    }
    if (entry.clearance === undefined) {
      entry.clearance = {
        outcome: 'unclassified',
        round: Math.min(entry.lastSeenRound + 1, lastRound),
      }
    }
  }
  const persisting = entries.filter(entry => entry.persisting).length
  const introduced = entries.filter(entry => entry.persisting && entry.firstRound === lastRound).length
  const fixed = entries.filter(entry => !entry.persisting && entry.clearance?.outcome === 'resolved').length
  const dismissed = entries.filter(entry => !entry.persisting && entry.clearance?.outcome === 'dismissed').length
  const unclassified = entries.filter(entry => !entry.persisting && entry.clearance?.outcome === 'unclassified').length
  return {
    roundCount: rounds.length,
    lastRound,
    entries,
    resolved: entries.length - persisting,
    persisting,
    introduced,
    fixed,
    dismissed,
    unclassified,
  }
}
