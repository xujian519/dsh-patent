/**
 * TRIZ 方案方向生成（阶段二）：在矩阵落格完成后，按已核验矛盾与可用原理生成方向。
 *
 * 阶段一只识别矛盾；本模块把推荐原理/分离原理与矛盾一起交给模型，要求每条方向
 * 落在已给出的支撑上。方向仍是手段假设，没有交底书锚点，只进入待发明人确认的候选。
 * 生成失败返回失败结果而不抛错，让调用方降级为“矛盾与缺口可用、候选为空”。
 * @module @deepseek-ai/dsh-patent-core/triz/directions
 */

import { loadSeparations } from '@deepseek-ai/dsh-methodology'
import { asJsonArray, asJsonRecord, readJsonString } from '../llm-json.ts'
import { dataBlock } from '../prompt-hygiene.ts'
import type { PatentModelPort } from '../types.ts'
import { callTrizModel } from './model-call.ts'
import type {
  TrizContradictionAnalysis,
  TrizDirectionApplication,
  TrizDirectionExtraction,
  TrizDirectionOutcome,
} from './types.ts'

/** 方向生成调用选项。 */
export type TrizDirectionOptions = {
  /** 关注的技术问题方向（可选，收窄方向范围）。 */
  readonly focus?: string
  /** 调用方取消信号，透传到 port.stream。 */
  readonly signal?: AbortSignal
}

/** 提示级 JSON 形状（端口把它作为 advisory schema 传递，落地约束在应用阶段）。 */
export const TRIZ_DIRECTION_SCHEMA = {
  type: 'object',
  properties: {
    directions: {
      type: 'array',
      description: '每条已核验矛盾 1-3 条可替代手段方向',
      items: {
        type: 'object',
        properties: {
          contradiction_id: { type: 'string', description: '已核验矛盾的 id，C# 或 P#' },
          text: { type: 'string', description: '可替代的手段方向，不是结论' },
          separation_id: {
            type: 'string',
            enum: ['space', 'time', 'condition', 'direction', 'system-level'],
            description: '物理矛盾方向选定的分离原理 id；技术矛盾省略',
          },
        },
        required: ['contradiction_id', 'text'],
      },
    },
  },
  required: ['directions'],
} as const

/** 已核验矛盾的紧凑上下文：id、参数、证据与可用支撑。 */
function contradictionContext(analysis: TrizContradictionAnalysis): string {
  const lines: string[] = []
  if (analysis.contradictions.length > 0) {
    lines.push('【技术矛盾】')
    for (const contradiction of analysis.contradictions) {
      lines.push(
        `- ${contradiction.id} 改善「${contradiction.improving.name}（${contradiction.improving.number}）」`
        + `↔ 恶化「${contradiction.worsening.name}（${contradiction.worsening.number}）」`,
      )
      lines.push(`  - 矛盾：${contradiction.statement}`)
      lines.push(`  - 证据：${contradiction.evidence}`)
      lines.push(
        '  - 推荐原理：'
        + (contradiction.principles.length > 0
          ? contradiction.principles.map(principle => `${principle.number} ${principle.name}`).join('；')
          : '无（矩阵转录空缺或对角格）'),
      )
    }
  }
  if (analysis.physicalContradictions.length > 0) {
    lines.push('【物理矛盾】')
    for (const physical of analysis.physicalContradictions) {
      lines.push(
        `- ${physical.id} 参数「${physical.parameter.name}（${physical.parameter.number}）」：`
        + `既要求「${physical.demands[0]}」，又要求「${physical.demands[1]}」`,
      )
      lines.push(`  - 矛盾：${physical.statement}`)
      lines.push(`  - 证据：${physical.evidence}`)
      lines.push(`  - 可用分离原理：${physical.separations.map(separation => `${separation.id} ${separation.name}`).join('；')}`)
    }
  }
  return lines.join('\n')
}

/** 5 条分离原理的完整说明，供物理矛盾方向选配。 */
function separationCatalog(): string {
  return loadSeparations()
    .map(separation => `${separation.id} ${separation.name}：${separation.description} 信号：${separation.signals.join('; ')}`)
    .join('\n')
}

/**
 * 构建方向生成提示：只使用已核验矛盾与给定原理。
 * @param analysis - 已核验的矛盾分析。
 * @param sourceText - 交底书原文，供模型理解技术语境。
 * @param focus - 可选关注方向。
 * @returns 提示文本。
 */
function buildDirectionPrompt(
  analysis: TrizContradictionAnalysis,
  sourceText: string,
  focus: string | undefined,
): string {
  return [
    '你是专利方案探索助手。下面是从交底书中已核验的技术矛盾与物理矛盾，以及每条矛盾可用的原理。请为每条矛盾给出 1-3 条可替代的手段方向。',
    '要求：',
    '- 只使用下面列出的矛盾、原理与交底书原文，不新增矛盾、事实或法条依据。',
    '- 方向是可替换的手段，不是结论；不要写成创造性三步法第二步的“实际解决的技术问题”。',
    '- contradiction_id 只能取下面列出的 C# 或 P#；未知 id 的方向会被丢弃。',
    '- 技术矛盾：方向应体现所列推荐原理之一；没有推荐原理时仍可给方向，但这些方向不会折成候选。',
    '- 物理矛盾：每条方向从该矛盾的可用分离原理中选择一个，写入 separation_id；没有贴合的分离原理时省略，该方向不会折成候选。',
    ...(focus === undefined ? [] : [`关注方向：${focus}`]),
    '',
    contradictionContext(analysis),
    '',
    '【5 条分离原理】',
    separationCatalog(),
    '',
    '【技术交底书】',
    dataBlock(sourceText),
    '',
    '请严格输出 JSON：{ directions: [{ contradiction_id, text, separation_id? }] }。',
  ].join('\n')
}

/**
 * 在矩阵落格后为已核验矛盾生成方案方向。
 * @param port - 专利域模型端口。
 * @param analysis - 已核验的矛盾分析（`buildTrizAnalysis` 的产物）。
 * @param sourceText - 交底书原文。
 * @param options - 关注方向与调用方取消信号。
 * @returns 方向结果：成功为待校验的原始结果，失败为原因说明。
 */
export async function extractTrizDirections(
  port: PatentModelPort,
  analysis: TrizContradictionAnalysis,
  sourceText: string,
  options: TrizDirectionOptions = {},
): Promise<TrizDirectionOutcome> {
  if (analysis.contradictions.length === 0 && analysis.physicalContradictions.length === 0) {
    return { ok: true, extraction: { directions: [] } }
  }
  const prompt = buildDirectionPrompt(analysis, sourceText, options.focus)
  const outcome = await callTrizModel(port, prompt, options.signal, {
    temperature: 0.4,
    schema: TRIZ_DIRECTION_SCHEMA,
    stageId: 'triz-directions',
  })
  if (!outcome.ok) return outcome
  return { ok: true, extraction: { directions: outcome.value.directions } }
}

/** 一条已解析的方向：文本与可选的分离原理 id。 */
type ParsedDirection = {
  readonly text: string
  readonly separationId?: string
}

/** 解析方向条目；重复文本与畸形条目计入 dropped。 */
function readDirectionEntries(extraction: TrizDirectionExtraction): {
  byId: Map<string, ParsedDirection[]>
  dropped: number
} {
  const byId = new Map<string, ParsedDirection[]>()
  let dropped = 0
  for (const raw of asJsonArray(extraction.directions)) {
    const record = asJsonRecord(raw)
    if (record === undefined) {
      dropped += 1
      continue
    }
    const contradictionId = readJsonString(record.contradiction_id) ?? readJsonString(record.contradictionId)
    const text = readJsonString(record.text)
    if (contradictionId === undefined || text === undefined) {
      dropped += 1
      continue
    }
    const separationId = readJsonString(record.separation_id) ?? readJsonString(record.separationId)
    const list = byId.get(contradictionId) ?? []
    if (list.some(entry => entry.text === text)) {
      dropped += 1
      continue
    }
    list.push(separationId === undefined ? { text } : { text, separationId })
    byId.set(contradictionId, list)
  }
  return { byId, dropped }
}

/**
 * 把方向附加到已核验分析。未知矛盾 id 的方向丢弃并计数；物理方向未选定合法分离原理时
 * 仍保留文本，由候选折出阶段计入 skip。
 * @param analysis - 已核验的矛盾分析。
 * @param extraction - 方向生成的原始结果。
 * @returns 附加方向后的分析与未采纳方向数。
 */
export function applyTrizDirections(
  analysis: TrizContradictionAnalysis,
  extraction: TrizDirectionExtraction,
): TrizDirectionApplication {
  const { byId, dropped } = readDirectionEntries(extraction)
  const technicalIds = new Set(analysis.contradictions.map(contradiction => contradiction.id))
  const physicalIds = new Set(analysis.physicalContradictions.map(physical => physical.id))
  let droppedUnknown = 0
  for (const [id, list] of [...byId]) {
    if (technicalIds.has(id) || physicalIds.has(id)) continue
    droppedUnknown += list.length
    byId.delete(id)
  }

  const contradictions = analysis.contradictions.map((contradiction) => {
    const list = byId.get(contradiction.id)
    return list === undefined
      ? contradiction
      : { ...contradiction, solutionDirections: list.map(entry => entry.text) }
  })

  const physicalContradictions = analysis.physicalContradictions.map((physical) => {
    const list = byId.get(physical.id)
    if (list === undefined) return physical
    const separationIds = new Set(physical.separations.map(separation => separation.id))
    const solutionDirections = list.map(entry => (
      entry.separationId !== undefined && separationIds.has(entry.separationId)
        ? { text: entry.text, separationId: entry.separationId }
        : { text: entry.text }
    ))
    return { ...physical, solutionDirections }
  })

  return {
    analysis: { ...analysis, contradictions, physicalContradictions },
    dropped: dropped + droppedUnknown,
  }
}
