/**
 * 与事实层隔离的 PFIE 探索候选。
 * @module @deepseek-ai/dsh-patent-core/pfie/candidates
 */

import { isAbortError } from '@deepseek-ai/dsh-value'
import { StageCancelledError } from '../atoms/handler.ts'
import { tryParseJson } from '../llm-json.ts'
import { collectPortText } from '../model-port.ts'
import { dataBlock } from '../prompt-hygiene.ts'
import type { PatentModelPort } from '../types.ts'
import { pfeDigests } from './digest.ts'
import { asRecord, readStringArray, readText } from './model.ts'
import { verifyPfeSupport } from './support.ts'
import {
  PFE_CANDIDATE_OPERATORS,
  PFE_CANDIDATE_STATUS,
  type PFETriple,
  type PfeCandidateOperator,
  type PfieCandidate,
} from './types.ts'

/** 纯函数构造结果。 */
export type PfieCandidatesBuildResult =
  | { readonly ok: true; readonly candidates: readonly PfieCandidate[] }
  | { readonly ok: false; readonly reason: string }

/** 探索请求选项。 */
export type PfieCandidateRequestOptions = {
  readonly sourceUnitId: string
  readonly operator: PfeCandidateOperator
  readonly signal?: AbortSignal
  readonly temperature?: number
}

/** 探索请求结果。 */
export type PfieCandidatesOutcome =
  | { readonly ok: true; readonly candidates: readonly PfieCandidate[] }
  | { readonly ok: false; readonly message: string }

function isOperator(value: string): value is PfeCandidateOperator {
  return PFE_CANDIDATE_OPERATORS.some(item => item === value)
}

/**
 * 校验模型生成的探索候选，并强制隔离状态与程序编号。
 * @param raw - 模型返回 JSON。
 * @param triples - 当前 PFIE 事实。
 * @param sourceText - 当前原文。
 * @returns 待发明人确认的候选；不修改事实层。
 */
export function buildPfieCandidates(
  raw: unknown,
  triples: readonly PFETriple[],
  sourceText: string,
): PfieCandidatesBuildResult {
  const record = asRecord(raw)
  const rows = record?.['candidates']
  if (!Array.isArray(rows)) return { ok: false, reason: '模型结果缺少 candidates 数组' }
  const known = new Set(triples.map(item => item.id))
  const digests = pfeDigests(triples, sourceText)
  const candidates: PfieCandidate[] = []
  for (const [index, value] of rows.entries()) {
    const row = asRecord(value)
    if (row === undefined) return { ok: false, reason: `candidates 第 ${index + 1} 项不是对象` }
    const sourceUnitId = readText(row['source_unit_id'], 'source_unit_id')
    const operatorText = readText(row['operator'], 'operator')
    const rationale = readText(row['rationale'], 'rationale')
    if (sourceUnitId === undefined || !known.has(sourceUnitId)) {
      return { ok: false, reason: `候选来源节点不存在：${sourceUnitId ?? ''}` }
    }
    if (operatorText === undefined || !isOperator(operatorText)) {
      return { ok: false, reason: `未知探索操作符：${operatorText ?? ''}` }
    }
    if (rationale === undefined) return { ok: false, reason: `候选 ${index + 1} 缺少 rationale` }
    const referencesRaw = row['references'] === undefined ? [] : readStringArray(row['references'], 'references')
    if (typeof referencesRaw === 'string') return { ok: false, reason: referencesRaw }
    for (const reference of referencesRaw) {
      if (!known.has(reference)) return { ok: false, reason: `候选引用了不存在的节点：${reference}` }
    }
    const supportRaw = row['support'] === undefined ? [] : readStringArray(row['support'], 'support')
    if (typeof supportRaw === 'string') return { ok: false, reason: supportRaw }
    const checked = verifyPfeSupport(supportRaw, sourceText)
    if (checked.rejected.length > 0) return { ok: false, reason: `候选 ${index + 1} 含有无法定位的原文引用` }
    const problem = row['problem'] === undefined ? undefined : readText(row['problem'], 'problem')
    const insight = row['insight'] === undefined ? undefined : readText(row['insight'], 'insight')
    let features: string[] | undefined
    if (row['features'] !== undefined) {
      const parsed = readStringArray(row['features'], 'features')
      if (typeof parsed === 'string') return { ok: false, reason: parsed }
      features = parsed
    }
    let effects: string[] | undefined
    if (row['effects'] !== undefined) {
      const parsed = readStringArray(row['effects'], 'effects')
      if (typeof parsed === 'string') return { ok: false, reason: parsed }
      effects = parsed
    }
    const hasContent = problem !== undefined || insight !== undefined
      || (features !== undefined && features.length > 0)
      || (effects !== undefined && effects.length > 0)
    if (!hasContent) return { ok: false, reason: `候选 ${index + 1} 没有可确认的 PFIE 内容` }
    candidates.push({
      id: `C${index + 1}`,
      sourceUnitId,
      operator: operatorText,
      status: PFE_CANDIDATE_STATUS,
      ...(problem === undefined ? {} : { problem }),
      ...(insight === undefined ? {} : { insight }),
      ...(features === undefined ? {} : { features }),
      ...(effects === undefined ? {} : { effects }),
      rationale,
      references: referencesRaw,
      support: checked.accepted,
      ...digests,
    })
  }
  return { ok: true, candidates }
}

/**
 * 渲染隔离的探索候选，明确其未进入事实层。
 * @param candidates - 候选列表。
 * @returns 模型可读文本。
 */
export function renderPfieCandidates(candidates: readonly PfieCandidate[]): string {
  const lines = [
    `PFIE 探索候选：${candidates.length} 条，状态均为 ${PFE_CANDIDATE_STATUS}。`,
    '候选与事实层隔离，发明人确认前不得写入 pfe_triples、权利要求策略或说明书。',
  ]
  for (const candidate of candidates) {
    lines.push(
      '',
      `## ${candidate.id} · ${candidate.operator} · 来源 ${candidate.sourceUnitId}`,
      `- 理由：${candidate.rationale}`,
      ...(candidate.problem === undefined ? [] : [`- 问题：${candidate.problem}`]),
      ...(candidate.insight === undefined ? [] : [`- 发明认知：${candidate.insight}`]),
      ...(candidate.features === undefined ? [] : [`- 候选特征：${candidate.features.join('；')}`]),
      ...(candidate.effects === undefined ? [] : [`- 候选效果：${candidate.effects.join('；')}`]),
      ...(candidate.references.length === 0 ? [] : [`- 引用节点：${candidate.references.join('、')}`]),
      ...(candidate.support.length === 0
        ? ['- 原文支持：无（属于模型建议）']
        : candidate.support.map(item => `- 原文支持：${item.quote}`)),
    )
  }
  return lines.join('\n')
}

const CANDIDATE_SCHEMA = {
  type: 'object',
  properties: {
    candidates: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          source_unit_id: { type: 'string' },
          operator: { type: 'string', enum: [...PFE_CANDIDATE_OPERATORS] },
          problem: { type: 'string' },
          insight: { type: 'string' },
          features: { type: 'array', items: { type: 'string' } },
          effects: { type: 'array', items: { type: 'string' } },
          rationale: { type: 'string' },
          references: { type: 'array', items: { type: 'string' } },
          support: { type: 'array', items: { type: 'string' } },
        },
        required: ['source_unit_id', 'operator', 'rationale'],
      },
    },
  },
  required: ['candidates'],
} as const

const OPERATOR_GUIDANCE: Record<PfeCandidateOperator, string> = {
  clarify: 'WHAT：澄清该节点的技术问题、机制或限制，避免引入新事实。',
  decompose: 'WHAT：把该节点拆成更具体的下位问题或实现分支。',
  evaluate: 'SO WHAT：评价该方案解决什么、牺牲什么、带来哪些新问题或取舍。',
  extend: 'WHAT NEXT：扩展替代实施例、下位实现或相邻构思。',
}

function buildCandidatePrompt(
  triples: readonly PFETriple[],
  sourceText: string,
  options: PfieCandidateRequestOptions,
): string {
  const selected = triples.find(item => item.id === options.sourceUnitId)
  return [
    '你是专利发明探索助手。请只围绕用户选定的 PFIE 节点执行指定操作符。',
    `操作符：${options.operator}。${OPERATOR_GUIDANCE[options.operator]}`,
    '一个 PFIE 节点的 features 数组整体表示 Solution。',
    '操作属于探索，可能生成没有原文锚点的模型建议；不得把建议写成已确认事实。',
    'support 只放逐字出现在原文中的摘录；没有原文依据时留空。references 只能引用下面已有的 PFIE 节点 id。',
    '候选只供发明人确认，不得修改 pfe_triples、权利要求策略或说明书。',
    '',
    '【选定的 PFIE 节点】',
    dataBlock(JSON.stringify(selected, null, 2)),
    '',
    '【现有 PFIE 节点】',
    dataBlock(JSON.stringify(triples, null, 2)),
    '',
    '【交底书原文】',
    dataBlock(sourceText),
    '',
    '请严格输出 JSON：{ candidates: [{ source_unit_id, operator, problem?, insight?, features?, effects?, rationale, references, support }] }。',
  ].join('\n')
}

/**
 * 对选定 PFIE 节点运行一个探索操作符，并返回隔离候选。
 * @param port - 专利域模型端口。
 * @param triples - 当前 PFIE 事实。
 * @param sourceText - 当前原文。
 * @param options - 选定节点、操作符、取消信号与温度。
 * @returns 待确认候选，或模型/结构失败原因。
 * @throws {StageCancelledError} 调用被取消时。
 */
export async function requestPfieCandidates(
  port: PatentModelPort,
  triples: readonly PFETriple[],
  sourceText: string,
  options: PfieCandidateRequestOptions,
): Promise<PfieCandidatesOutcome> {
  if (!PFE_CANDIDATE_OPERATORS.some(item => item === options.operator)) {
    return { ok: false, message: `未知探索操作符：${options.operator}` }
  }
  if (!triples.some(item => item.id === options.sourceUnitId)) {
    return { ok: false, message: `探索来源节点不存在：${options.sourceUnitId}` }
  }
  let raw: string
  try {
    raw = await collectPortText(port, buildCandidatePrompt(triples, sourceText, options), options.signal, {
      temperature: options.temperature ?? 0.2,
      schema: CANDIDATE_SCHEMA,
    })
  } catch (error) {
    if (error instanceof StageCancelledError) throw error
    if (options.signal?.aborted === true || isAbortError(error)) {
      throw new StageCancelledError('pfie-candidates')
    }
    const message = error instanceof Error ? error.message : String(error)
    return { ok: false, message: `模型调用失败：${message}` }
  }
  const parsed = tryParseJson(raw)
  if (parsed === undefined) return { ok: false, message: '模型输出不是可解析的 JSON 对象' }
  const built = buildPfieCandidates(parsed, triples, sourceText)
  if (!built.ok) return { ok: false, message: built.reason }
  if (built.candidates.some(item => item.sourceUnitId !== options.sourceUnitId)) {
    return { ok: false, message: '候选没有全部指向本次选定的 PFIE 节点' }
  }
  return { ok: true, candidates: built.candidates }
}
