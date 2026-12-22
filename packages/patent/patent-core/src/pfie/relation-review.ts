/**
 * 只读 PFIE 语义关系审查。
 *
 * 模型只判断三类语义关系；程序绑定版本、校验封闭枚举与原文引用。结果不写回
 * `pfe_triples`，也不参与自动回退。
 * @module @deepseek-ai/dsh-patent-core/pfie/relation-review
 */

import { isAbortError } from '@deepseek-ai/dsh-value'
import { StageCancelledError } from '../atoms/handler.ts'
import { tryParseJson } from '../llm-json.ts'
import { collectPortText } from '../model-port.ts'
import { dataBlock } from '../prompt-hygiene.ts'
import type { PatentModelPort } from '../types.ts'
import { pfeDigests, isPfeVersionCurrent } from './digest.ts'
import { asRecord, readStringArray, readText, selectPfeUnits, type PfeParseResult } from './model.ts'
import { verifyPfeSupport } from './support.ts'
import {
  PFE_RELATION_KINDS,
  PFE_RELATION_VERDICTS,
  type PFETriple,
  type PfeRelationFinding,
  type PfeRelationKind,
  type PfeRelationReview,
  type PfeRelationVerdict,
} from './types.ts'

/** 模型调用与校验的总体结果。 */
export type PfeRelationReviewOutcome =
  | { readonly ok: true; readonly review: PfeRelationReview }
  | { readonly ok: false; readonly message: string }

/** 纯函数构造结果。 */
export type PfeRelationReviewBuildResult =
  | { readonly ok: true; readonly review: PfeRelationReview }
  | { readonly ok: false; readonly reason: string }

/** 关系审查请求选项。 */
export type PfeRelationReviewOptions = {
  readonly unitIds?: readonly string[]
  readonly maxUnits?: number
  readonly signal?: AbortSignal
  readonly temperature?: number
}

type RawFinding = {
  unitId: string
  relation: PfeRelationKind
  verdict: PfeRelationVerdict
  reason: string
  support: readonly string[]
}

function isRelationKind(value: string): value is PfeRelationKind {
  return PFE_RELATION_KINDS.some(item => item === value)
}

function isRelationVerdict(value: string): value is PfeRelationVerdict {
  return PFE_RELATION_VERDICTS.some(item => item === value)
}

function keyOf(unitId: string, relation: PfeRelationKind): string {
  return `${unitId}\u0000${relation}`
}

function readRawFindings(value: unknown): PfeParseResult<readonly RawFinding[]> {
  const record = asRecord(value)
  if (record === undefined) return { ok: false, reason: '模型结果不是 JSON 对象' }
  const rows = record['findings']
  if (!Array.isArray(rows)) return { ok: false, reason: '模型结果的 findings 不是数组' }
  const findings: RawFinding[] = []
  const seen = new Set<string>()
  for (const [index, raw] of rows.entries()) {
    const item = asRecord(raw)
    if (item === undefined) return { ok: false, reason: `findings 第 ${index + 1} 项不是对象` }
    const unitId = readText(item['unit_id'], 'unit_id')
    const relationText = readText(item['relation'], 'relation')
    const verdictText = readText(item['verdict'], 'verdict')
    const reason = readText(item['reason'], 'reason')
    const support = readStringArray(item['support'], `findings 第 ${index + 1} 项的 support`)
    if (unitId === undefined || relationText === undefined || verdictText === undefined || reason === undefined) {
      return { ok: false, reason: `findings 第 ${index + 1} 项缺少非空必填字段` }
    }
    if (!isRelationKind(relationText)) return { ok: false, reason: `未知关系：${relationText}` }
    if (!isRelationVerdict(verdictText)) return { ok: false, reason: `未知关系状态：${verdictText}` }
    if (typeof support === 'string') return { ok: false, reason: support }
    const key = keyOf(unitId, relationText)
    if (seen.has(key)) return { ok: false, reason: `关系重复：${unitId} / ${relationText}` }
    seen.add(key)
    findings.push({ unitId, relation: relationText, verdict: verdictText, reason, support })
  }
  return { ok: true, value: findings }
}

/**
 * 把模型给出的关系判断绑定到具体 PFIE 与原文版本。
 *
 * 未返回的关系会补成 `uncertain`；引用定位失败或支持/缺口没有有效引用的条目也会
 * 降为 `uncertain`。这些处理保留覆盖和问题数量，不把不完整输出伪装成通过。
 * @param raw - 模型返回的 JSON 对象。
 * @param triples - 当前 PFIE 条目。
 * @param sourceText - 当前原文。
 * @param unitIds - 可选显式审查节点；缺省审查全部。
 * @returns 已校验并绑定版本的审查结果。
 */
export function buildPfeRelationReview(
  raw: unknown,
  triples: readonly PFETriple[],
  sourceText: string,
  unitIds?: readonly string[],
): PfeRelationReviewBuildResult {
  const selected = selectPfeUnits(triples, unitIds, undefined)
  if (!selected.ok) return selected
  const findingsRaw = readRawFindings(raw)
  if (!findingsRaw.ok) return findingsRaw
  const allowed = new Set(selected.value.requestedIds)
  for (const finding of findingsRaw.value) {
    if (!allowed.has(finding.unitId)) {
      return { ok: false, reason: `模型审查了未请求或不存在的节点：${finding.unitId}` }
    }
  }
  const byKey = new Map(findingsRaw.value.map(item => [keyOf(item.unitId, item.relation), item]))
  const findings: PfeRelationFinding[] = []
  const reviewed: string[] = []
  let invalidSupportCount = 0
  for (const unitId of selected.value.requestedIds) {
    const hasAllRelations = PFE_RELATION_KINDS.every(relation => byKey.has(keyOf(unitId, relation)))
    if (hasAllRelations) reviewed.push(unitId)
    for (const relation of PFE_RELATION_KINDS) {
      const rawFinding = byKey.get(keyOf(unitId, relation))
      if (rawFinding === undefined) {
        findings.push({
          unitId,
          relation,
          verdict: 'uncertain',
          reason: '模型未返回该关系判断。',
          support: [],
        })
        continue
      }
      const checked = verifyPfeSupport(rawFinding.support, sourceText)
      const needsSupport = rawFinding.verdict !== 'uncertain'
      const invalid = checked.rejected.length > 0 || (needsSupport && checked.accepted.length === 0)
      if (invalid) invalidSupportCount += 1
      findings.push({
        unitId,
        relation,
        verdict: invalid ? 'uncertain' : rawFinding.verdict,
        reason: invalid
          ? `支持摘录未通过原文校验或缺少有效摘录；原判断：${rawFinding.reason}`
          : rawFinding.reason,
        support: invalid ? [] : checked.accepted,
      })
    }
  }
  const digests = pfeDigests(triples, sourceText)
  return {
    ok: true,
    review: {
      schemaVersion: 1,
      ...digests,
      findings,
      coverage: {
        totalUnits: triples.length,
        requestedUnits: selected.value.requestedIds.length,
        reviewedUnits: reviewed.length,
        requestedUnitIds: [...selected.value.requestedIds],
        reviewedUnitIds: reviewed,
        invalidSupportCount,
      },
    },
  }
}

/**
 * 判断关系审查是否仍适用于当前 PFIE 与原文。
 * @param review - 既有审查结果。
 * @param triples - 当前 PFIE。
 * @param sourceText - 当前原文。
 * @returns 版本未改变时为 true。
 */
export function isPfeRelationReviewCurrent(
  review: PfeRelationReview,
  triples: readonly PFETriple[],
  sourceText: string,
): boolean {
  return isPfeVersionCurrent(review, triples, sourceText)
}

const RELATION_SCHEMA = {
  type: 'object',
  properties: {
    findings: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          unit_id: { type: 'string' },
          relation: { type: 'string', enum: [...PFE_RELATION_KINDS] },
          verdict: { type: 'string', enum: [...PFE_RELATION_VERDICTS] },
          reason: { type: 'string' },
          support: { type: 'array', items: { type: 'string' } },
        },
        required: ['unit_id', 'relation', 'verdict', 'reason', 'support'],
      },
    },
  },
  required: ['findings'],
} as const

function buildRelationPrompt(
  selected: readonly PFETriple[],
  sourceText: string,
): string {
  return [
    '你是专利交底书分析审查员。请只审查给定 PFIE 节点的三组语义关系。',
    '一个 PFIE 节点的 features 数组整体表示 Solution；每条 Feature 只是方案的组成部分。',
    '需逐一判断：',
    '- insight-realizes-solution：Insight 是否体现为这组 Solution 特征；',
    '- solution-addresses-problem：Solution 是否针对 Problem；',
    '- solution-produces-effect：Effect 是否能由 Solution 产生。',
    '这是语义判断而不是形式逻辑证明。材料不足或存在多种解释时使用 uncertain，不得臆断。',
    'verdict 只能为 supported、gap、uncertain。',
    'supported 与 gap 必须提供至少一条逐字出现在原文中的 support 摘录；原文没有直接材料时使用 uncertain。',
    '原文只证明相应文字确有记载，不自动证明因果关系。',
    '不要修改 PFIE，不要生成权项、法条结论或新特征。',
    '',
    '【待审查的 PFIE 节点】',
    dataBlock(JSON.stringify(selected, null, 2)),
    '',
    '【交底书原文】',
    dataBlock(sourceText),
    '',
    '请严格输出 JSON：{ findings: [{ unit_id, relation, verdict, reason, support: [string] }] }。每个给定节点必须返回三类关系各一条。',
  ].join('\n')
}

/**
 * 调用模型并生成只读 PFIE 关系审查。
 * @param port - 专利域模型端口。
 * @param triples - 当前 PFIE 条目。
 * @param sourceText - 当前原文。
 * @param options - 审查范围、取消信号与温度。
 * @returns 已绑定版本并通过程序校验的结果，或模型/结构失败原因。
 * @throws {StageCancelledError} 调用被取消时。
 */
export async function requestPfeRelationReview(
  port: PatentModelPort,
  triples: readonly PFETriple[],
  sourceText: string,
  options: PfeRelationReviewOptions = {},
): Promise<PfeRelationReviewOutcome> {
  const selected = selectPfeUnits(triples, options.unitIds, options.maxUnits)
  if (!selected.ok) return { ok: false, message: selected.reason }
  let raw: string
  try {
    raw = await collectPortText(port, buildRelationPrompt(selected.value.selected, sourceText), options.signal, {
      temperature: options.temperature ?? 0.1,
      schema: RELATION_SCHEMA,
    })
  } catch (error) {
    if (error instanceof StageCancelledError) throw error
    if (options.signal?.aborted === true || isAbortError(error)) {
      throw new StageCancelledError('pfie-relation-review')
    }
    const message = error instanceof Error ? error.message : String(error)
    return { ok: false, message: `模型调用失败：${message}` }
  }
  const parsed = tryParseJson(raw)
  if (parsed === undefined) return { ok: false, message: '模型输出不是可解析的 JSON 对象' }
  const built = buildPfeRelationReview(parsed, triples, sourceText, selected.value.requestedIds)
  return built.ok ? { ok: true, review: built.review } : { ok: false, message: built.reason }
}

/**
 * 渲染关系审查的可读报告。
 * @param review - 审查结果。
 * @returns 带覆盖信息和逐条判断的文本。
 */
export function renderPfeRelationReview(review: PfeRelationReview): string {
  const counts = { supported: 0, gap: 0, uncertain: 0 }
  for (const finding of review.findings) counts[finding.verdict] += 1
  const lines = [
    `PFIE 关系审查：支持 ${counts.supported}，缺口 ${counts.gap}，无法判断 ${counts.uncertain}。`,
    `覆盖：请求 ${review.coverage.requestedUnits}/${review.coverage.totalUnits} 个节点，完整审查 ${review.coverage.reviewedUnits} 个；无效支持 ${review.coverage.invalidSupportCount} 条。`,
    '本结果是带原文引用的只读提醒，不修改 PFIE，也不触发工作流回退。',
  ]
  for (const finding of review.findings) {
    lines.push('', `- ${finding.unitId} · ${finding.relation} · ${finding.verdict}：${finding.reason}`)
    for (const quote of finding.support) lines.push(`  - 支持：${quote.quote}`)
  }
  return lines.join('\n')
}
