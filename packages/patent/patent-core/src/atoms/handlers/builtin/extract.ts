/**
 * 提取域原子：extract（结构化抽取，按 output_key 分键或按 output_mode 输出问题—发明认知配对）。
 *
 * 配对条目与严格解析在 extract-pairing.ts，merge（PFIE 四路融合）在 extract-merge.ts；
 * 本模块保留既有导出路径供 barrel 与 pfe.ts 消费。
 */

import { type Atom } from '../../atom.ts'
import {
  type PipelineState,
  type StageExecuteInput,
  type StageHandler,
  getStateString,
} from '../../handler.ts'
import { dataBlock } from '../../../prompt-hygiene.ts'
import { parseJsonStringArray, parseOptionalJsonStringArray } from '../../../llm-json.ts'
import { callLlm, degraded, parseLlmJson, requireLlm, resolveInputText } from './llm.ts'
import { readAtomTunables } from '../../tunables.ts'
import {
  PROBLEM_INSIGHT_MODE,
  parseProblemInsight,
  readProblemInsightMode,
  type ProblemInsightEntry,
} from './extract-pairing.ts'
import {
  TARGETED_FEATURES_MODE,
  parseTargetUnitIds,
  parseTargetedFacts,
  readTargetedFactsMode,
  type TargetedFactsMode,
} from '../../../pfie/targeted-facts.ts'

// 配对解析与 merge 融合定义在同目录模块，此处保留本模块的既有导出路径。
export type { ProblemInsightEntry } from './extract-pairing.ts'
export {
  mergeAtom,
  MergeHandler,
  readPfeHierarchy,
  type PFETriple,
  type PfeHierarchy,
} from './extract-merge.ts'

// ---------------------------------------------------------------------------
// extract —— 结构化抽取（JSON Schema 约束）
// ---------------------------------------------------------------------------

/** extract 原子：从文本结构化抽取特征/问题/效果。 */
export const extractAtom: Atom = {
  name: 'extract',
  description: '从文本中结构化抽取特征/问题/效果（JSON Schema 约束 LLM 输出），可按法条缺口清单做定向补提',
  category: 'extract',
  // revision_coverage：上一轮的覆盖结果，本轮并入而不是覆盖。
  inputSchema: ['text', 'extraction_type', 'domain', 'output_key', 'output_mode', 'target_unit_ids', 'revision_targets', 'revision_coverage'],
  outputSchema: ['extraction_result', 'features', 'problems', 'effects', 'insight', 'problem_insight', 'targeted_features', 'targeted_effects', 'revision_coverage'],
  usesModel: true,
}

/** extract 支持的分键输出；无 output_key 时沿用全量 features 模式。 */
const EXTRACT_OUTPUT_KEYS = ['features', 'problems', 'effects', 'insight'] as const

type ExtractOutputKey = (typeof EXTRACT_OUTPUT_KEYS)[number]

/** 判断 output_key 是否属于 extract 的分键输出。 */
function isExtractOutputKey(value: string | undefined): value is ExtractOutputKey {
  return value !== undefined && EXTRACT_OUTPUT_KEYS.some(key => key === value)
}

/** 单次反哺最多消费的目标数（与 legal-gaps 的产出上限一致）。 */
const MAX_REVISION_TARGETS = 8

/** 规则缺口反哺目标：法条/检查编号与名称。 */
type RevisionTarget = {
  checkId: string
  provision: string
  label: string
}

/**
 * 读取 legal-gaps 反哺清单；非数组、缺字段或超长条目被丢弃。
 * @param value - `state.revision_targets` 的原始值。
 * @returns 最多 {@link MAX_REVISION_TARGETS} 个合法目标。
 */
function parseRevisionTargets(value: unknown): RevisionTarget[] {
  if (!Array.isArray(value)) return []
  const targets: RevisionTarget[] = []
  for (const item of value) {
    if (typeof item !== 'object' || item === null) continue
    const record = item as Record<string, unknown>
    const checkId = typeof record['checkId'] === 'string' ? record['checkId'].trim() : ''
    const provision = typeof record['provision'] === 'string' ? record['provision'].trim() : ''
    const label = typeof record['label'] === 'string' ? record['label'].trim() : ''
    if (checkId === '' || provision === '' || label === '') continue
    targets.push({ checkId, provision, label })
    if (targets.length >= MAX_REVISION_TARGETS) break
  }
  return targets
}

/** 读取字符串数组并去掉首尾空白与空项。 */
function stringFacts(value: readonly unknown[]): string[] {
  return value
    .filter((item): item is string => typeof item === 'string')
    .map(item => item.trim())
    .filter(item => item.length > 0)
}

/**
 * 读取反哺提取的覆盖结果：只接受字符串数组，缺失或类型不符的条目按「没有补提到事实」
 * 处理。覆盖结果是审计信息，不是提取成功的前提——第二轮模型漏写 `revision_coverage`
 * 时仍应保留已抽取的特征，不能把整轮产出判成降级。
 * @param value - LLM 返回的 `revision_coverage`。
 * @param targets - 本轮反哺目标。
 * @returns 已提供的覆盖映射（按 checkId）。
 */
function parseRevisionCoverage(
  value: unknown,
  targets: readonly RevisionTarget[],
): Record<string, string[]> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}
  const record = value as Record<string, unknown>
  const coverage: Record<string, string[]> = {}
  for (const target of targets) {
    const entry = record[target.checkId]
    if (!Array.isArray(entry)) continue
    coverage[target.checkId] = stringFacts(entry)
  }
  return coverage
}

/** 合并多路提取的覆盖事实：同一检查项的事实取并集，避免后一路覆盖前一路。 */
function mergeRevisionCoverage(
  existing: unknown,
  incoming: Record<string, string[]>,
): Record<string, string[]> {
  const merged: Record<string, string[]> = {}
  if (typeof existing === 'object' && existing !== null && !Array.isArray(existing)) {
    for (const [key, value] of Object.entries(existing)) {
      if (Array.isArray(value)) merged[key] = stringFacts(value)
    }
  }
  for (const [key, value] of Object.entries(incoming)) {
    const prior = merged[key] ?? []
    merged[key] = [...new Set([...prior, ...value])]
  }
  return merged
}

/** 四个分键共享的 JSON 属性声明；Schema 只把当前目标键设为 required。 */
const EXTRACT_PROPERTIES = {
  features: { type: 'array', items: { type: 'string' }, description: '技术特征列表' },
  problems: { type: 'array', items: { type: 'string' }, description: '要解决的技术问题' },
  effects: { type: 'array', items: { type: 'string' }, description: '技术效果' },
  insight: {
    type: 'array',
    items: { type: 'string' },
    description: '发明认知：使特征组合得以奏效的机制层认知',
  },
  problem_insight: {
    type: 'array',
    description: '问题与其发明认知逐条配对；每条给出唯一 id，未提炼出认知时省略 insight',
    items: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '本条配对的唯一标识（同一输出内不重复）' },
        problem: { type: 'string', description: '要解决的技术问题' },
        insight: { type: 'string', description: '使该问题相关特征组合得以奏效的机制层认知' },
        parent: {
          type: ['string', 'null'],
          description: '本条所隶属的上位问题 id（同一输出内的另一条）；本条即顶层构思时写 null',
        },
      },
      required: ['id', 'problem'],
    },
  },
} as const

/**
 * 构造当前分键的 JSON Schema：只要求目标键，避免 problems/effects/insight
 * 提取被 features 的 required 约束逼成“必须同时返回特征”。反哺轮次额外要求
 * `revision_coverage`，把「补提了什么」变成可校验的产出。
 * @param outputKey - 分键输出；缺省或未知时按 features 全量模式。
 * @param requiresCoverage - 本轮是否带规则缺口反哺目标。
 * @param problemInsight - 是否为 problems 与 insight 的单次配对输出。
 * @returns 供 LLM 端口使用的对象 Schema。
 */
function extractSchema(
  outputKey: ExtractOutputKey | undefined,
  requiresCoverage: boolean,
  problemInsight: boolean,
  targetedMode: TargetedFactsMode | undefined,
): Record<string, unknown> {
  let primaryOutputKey: string
  if (problemInsight) primaryOutputKey = PROBLEM_INSIGHT_MODE
  else if (targetedMode !== undefined) primaryOutputKey = targetedMode
  else if (outputKey !== undefined) primaryOutputKey = outputKey
  else primaryOutputKey = 'features'
  const required = [primaryOutputKey]
  if (requiresCoverage) required.push('revision_coverage')
  return {
    type: 'object',
    properties: {
      ...EXTRACT_PROPERTIES,
      ...(requiresCoverage
        ? {
          revision_coverage: {
            type: 'object',
            additionalProperties: { type: 'array', items: { type: 'string' } },
            description: '按 checkId 列出本轮补提到的事实；原文没有对应事实时写空数组',
          },
        }
        : {}),
      ...(targetedMode === undefined
        ? {}
        : {
          [targetedMode]: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                target_id: { type: 'string', description: '本条事实所属的 PFIE 目标节点 id' },
                value: { type: 'string', description: '该目标节点的一条特征或效果' },
              },
              required: ['target_id', 'value'],
            },
          },
        }),
    },
    required,
  }
}

type ExtractionTargetUnit = Pick<ProblemInsightEntry, 'id' | 'problem' | 'insight' | 'parent'>

/** 构造抽取模式对应的结构化输出提示。 */
function buildExtractionInstructions(
  pairEnabled: boolean,
  activeTargetedMode: TargetedFactsMode | undefined,
  targetUnitIds: readonly string[],
  targetUnits: readonly ExtractionTargetUnit[],
  targetKey: ExtractOutputKey | undefined,
): string[] {
  if (pairEnabled) {
    return [
      '请从以下文本中提取待解决的技术问题，并为每个问题提炼一条发明认知（使该问题的相关特征组合得以奏效的机制层认知）。严格输出 JSON：',
      `{ "${PROBLEM_INSIGHT_MODE}": [{"id": "P1", "problem": "<技术问题>", "insight": "<发明认知>", "parent": null}] }`,
      'id 在同一输出内唯一；problem 与 insight 必须描述同一个问题。原文不足以提炼发明认知时省略该条的 insight，不得编造原文没有的技术手段。',
      '一个问题只能是另一个问题的下位拆解：把上位问题的 id 写进下位条目的 parent，顶层问题写 null。parent 必须指向同一输出内已给出的 id，不得自指或成环；只有一层构思时全部写 null，不得为了造层级而拆出重复问题。',
    ]
  }
  if (activeTargetedMode !== undefined) {
    return [
      `请按目标节点提取事实，严格输出 JSON：{ "${activeTargetedMode}": [{"target_id": "目标 id", "value": "事实文本"}] }`,
      `target_id 只能取以下目标之一：${targetUnitIds.join('、')}。每条事实必须明确归属于一个目标；不得按数组位置暗示归属。`,
      '同一目标可以有多条事实；没有原文依据的内容不得编造。',
      '',
      '【目标 PFIE 节点及含义】',
      dataBlock(JSON.stringify(targetUnits, null, 2)),
    ]
  }
  if (targetKey !== undefined) {
    return [`请从以下文本中提取结构化结果，严格输出 JSON：{ "${targetKey}": [...] }`]
  }
  return ['请从以下文本中提取结构化结果，严格输出 JSON：']
}

/**
 * 特征抽取的 MTU（最小技术单元）拆分与反幻觉标注规则（移植 Mady feature-extraction
 * 模板，Apache-2.0）。仅注入特征类抽取的提示词；标注随特征文本落串，不改变
 * features 的字符串数组 schema 及其下游消费方（merge/keywords/novelty）。
 */
const FEATURE_MTU_GUIDANCE = [
  'MTU 拆分规则：每条特征必须是最小技术单元——单一技术手段、单一技术效果、可与现有技术独立比对；可再拆分的必须继续拆分。',
  '逐条在句末标注：[必要性:必要|非必要]（以解决技术问题是否必需判断）与 [依赖:<所依赖特征文本|无>]。',
  '原文无法确定的技术含义不得编造；不确定时在句末追加 [待确认] 并简述推测依据。',
].join('\n')

/** extract 执行器：结构化抽取（JSON Schema 约束）。 */
export class ExtractHandler implements StageHandler {
  readonly name = 'extract'
  readonly category = 'extract' as const

  /**
   * 执行 extract 阶段（PFE 抽取），返回下一管线状态。
   * @param execInput - 阶段执行输入（state 与 LLM provider）。
   * @returns 下一管线状态（可能带降级标记）。
   */
  async execute(execInput: StageExecuteInput): Promise<PipelineState> {
    const { state, provider, signal } = execInput
    const tuned = readAtomTunables(state, { temperature: 0, promptLimit: 8000 })
    if (!tuned.ok) return degraded('extract', tuned.reason)
    const { temperature, promptLimit } = tuned.tunables
    const missing = requireLlm(provider, 'extract')
    if (missing) return missing
    const text = resolveInputText(state, ['text', 'extraction_input'], '')
    if (text.trim().length === 0) {
      return degraded('extract', '输入文本为空')
    }
    const extractionType = getStateString(state, 'extraction_type') || '技术特征抽取'
    const domain = getStateString(state, 'domain') || '专利'
    // 按任务分键（经 stage.params.output_key 注入）：各路提取互不覆盖。
    // 缺省时保持旧行为（全量写 features/problems/effects）。
    const outputKey = getStateString(state, 'output_key')
    const targetKey = isExtractOutputKey(outputKey) ? outputKey : undefined
    // 问题与发明认知的单次配对输出：mode 与 output_key 都声明目标键，同时出现即配置矛盾。
    const rawMode = state['output_mode']
    const pairMode = rawMode === PROBLEM_INSIGHT_MODE ? readProblemInsightMode(rawMode) : undefined
    if (pairMode !== undefined && !pairMode.ok) return degraded('extract', pairMode.reason)
    const pairEnabled = pairMode?.ok === true && pairMode.enabled
    const targetedMode = pairEnabled ? undefined : readTargetedFactsMode(rawMode)
    if (targetedMode !== undefined && !targetedMode.ok) return degraded('extract', targetedMode.reason)
    const activeTargetedMode = targetedMode?.ok === true ? targetedMode.value : undefined
    if ((pairEnabled || activeTargetedMode !== undefined) && outputKey.trim() !== '') {
      return degraded('extract', `output_mode 与 output_key 不能同时使用（收到 output_key：${outputKey}）`)
    }
    let targetUnitIds: readonly string[] = []
    const targetUnits: ExtractionTargetUnit[] = []
    if (activeTargetedMode !== undefined) {
      const parsedTargets = parseTargetUnitIds(state['target_unit_ids'])
      if (!parsedTargets.ok) return degraded('extract', parsedTargets.reason)
      targetUnitIds = parsedTargets.value
      const parsedPairs = parseProblemInsight(state[PROBLEM_INSIGHT_MODE])
      if (!parsedPairs.ok) {
        return degraded('extract', `定向抽取需要合法的 problem_insight 目标：${parsedPairs.reason}`)
      }
      const byId = new Map(parsedPairs.values.map(entry => [entry.id, entry] as const))
      for (const id of targetUnitIds) {
        const entry = byId.get(id)
        if (entry === undefined) {
          return degraded('extract', `target_unit_ids 引用了当前 problem_insight 中不存在的节点 ${id}`)
        }
        targetUnits.push({
          id: entry.id,
          problem: entry.problem,
          ...(entry.insight === undefined ? {} : { insight: entry.insight }),
          ...(entry.parent === undefined ? {} : { parent: entry.parent }),
        })
      }
    }
    // MTU 规则只属于特征抽取：按结构化的 output_key 判定，不按提示词文本推断。
    const isFeatureExtraction = targetKey === 'features' || activeTargetedMode === TARGETED_FEATURES_MODE
    // 规则缺口反哺：legal-gaps 的未评估项经回退保留在 state.revision_targets，
    // 本轮抽取按清单定向补提，并要求逐项回报覆盖结果。
    const revisionTargets = parseRevisionTargets(state['revision_targets'])
    const requiresCoverage = revisionTargets.length > 0
    const extractionInstructions = buildExtractionInstructions(
      pairEnabled,
      activeTargetedMode,
      targetUnitIds,
      targetUnits,
      targetKey,
    )
    const prompt = [
      `你是 ${domain} 领域的技术分析助手。任务：${extractionType}。`,
      ...(isFeatureExtraction ? [FEATURE_MTU_GUIDANCE] : []),
      ...extractionInstructions,
      ...(requiresCoverage
        ? [
          '本轮为规则缺口反哺：以下法条/检查在上一轮未被确定性检查覆盖。',
          ...revisionTargets.map(target => `- [${target.checkId}] ${target.provision} — ${target.label}`),
          '除目标键外，必须另给 "revision_coverage": { "<checkId>": ["支持该法条评估的事实", ...] }；原文没有对应事实的写空数组，不得编造。',
        ]
        : []),
      dataBlock(text.slice(0, promptLimit)),
    ].join('\n')
    const res = await callLlm(
      provider,
      'extract',
      prompt,
      { schema: extractSchema(targetKey, requiresCoverage, pairEnabled, activeTargetedMode), temperature },
      signal,
    )
    if (!res.ok) return res.error
    // 非 JSON 输出的降级：分键与配对模式报缺键；全量模式没有目标键可报，
    // 保留原文供下游检索，同时必须落降级标记，否则「没解析出 features」会被
    // 读成「文本没有技术特征」。
    const degradeNonJson = (raw: string): PipelineState => {
      if (pairEnabled) return degraded('extract', `LLM 输出不是 JSON 对象，缺少 ${PROBLEM_INSIGHT_MODE} 数组`)
      if (activeTargetedMode !== undefined) return degraded('extract', `LLM 输出不是 JSON 对象，缺少 ${activeTargetedMode} 数组`)
      if (targetKey !== undefined) return degraded('extract', `LLM 输出不是 JSON 对象，缺少 ${targetKey} 数组`)
      return { extraction_result: raw, ...degraded('extract', 'LLM 输出不是 JSON 对象，全量提取结果未结构化') }
    }
    return parseLlmJson(
      res.raw,
      (parsed, raw) => {
        const coverage = requiresCoverage
          ? parseRevisionCoverage(parsed.revision_coverage, revisionTargets)
          : undefined
        const coverageDelta = coverage === undefined
          ? {}
          : { revision_coverage: mergeRevisionCoverage(state['revision_coverage'], coverage) }
        if (pairEnabled) {
          const pairs = parseProblemInsight(parsed[PROBLEM_INSIGHT_MODE])
          if (!pairs.ok) return degraded('extract', pairs.reason)
          return {
            extraction_result: raw,
            problem_insight: pairs.values,
            // problems 是派生投影：下游按问题清单读取（draft-specification、legal-gaps 采集）。
            problems: pairs.values.map(entry => entry.problem),
            ...coverageDelta,
          }
        }
        if (activeTargetedMode !== undefined) {
          const result = parseTargetedFacts(parsed[activeTargetedMode], targetUnitIds, activeTargetedMode)
          if (!result.ok) return degraded('extract', result.reason)
          return {
            extraction_result: raw,
            [activeTargetedMode]: result.values,
            ...coverageDelta,
          }
        }
        if (targetKey !== undefined) {
          const result = parseJsonStringArray(parsed[targetKey], targetKey)
          if (!result.ok) return degraded('extract', result.reason)
          return { extraction_result: raw, [targetKey]: result.values, ...coverageDelta }
        }
        const features = parseJsonStringArray(parsed.features, 'features')
        if (!features.ok) return degraded('extract', features.reason)
        const problems = parseOptionalJsonStringArray(parsed.problems, 'problems')
        if (!problems.ok) return degraded('extract', problems.reason)
        const effects = parseOptionalJsonStringArray(parsed.effects, 'effects')
        if (!effects.ok) return degraded('extract', effects.reason)
        return {
          extraction_result: raw,
          features: features.values,
          problems: problems.values,
          effects: effects.values,
          ...coverageDelta,
        }
      },
      degradeNonJson,
    )
  }
}
