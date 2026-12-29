/**
 * src/patent/graph/domains — 三性领域子图公共设施。
 *
 * - handlerNode：现有 StageHandler → 图节点（可注入固定 params）；
 * - llmNode：通用 LLM 节点工厂（JSON schema + 降级标记，复用 atoms llm 语义）；
 * - ruleGateNode：确定性规则门收口节点（只评估声明的来源键，经注入的 RuleEvaluator 评估，fail-closed）；
 * - requireRuleEvaluator：启用规则门时强制注入评估器（缺少评估器在构图期报错）；
 * - collectStateText：通用 state 文本汇总（re-export）。
 */

import { isAbortError } from '@deepseek-ai/dsh-value'
import type { GraphBuilder } from '../engine.ts'
import type { GraphNode, GraphState, StateDelta } from '../types.ts'
import { absorbHandlerDegradation, markDegraded, isDegraded } from '../degradation.ts'
import { runStageHandler } from '../adapter.ts'
import type { StageHandler } from '../../atoms/index.ts'
import {
  APPROVAL_GRANTED_KEY,
  StageCancelledError,
  isApprovalGateHandler,
  isGateApproved,
  isStageCancelledError,
} from '../../atoms/index.ts'
import { collectStateText } from '../../atoms/handler.ts'
import { tryParseJson } from '../../llm-json.ts'
import type { RuleEvaluator, RuleGateAssessment, RuleGateRequest } from '../../checker/index.ts'
import { LevelMust } from '../../checker/types.ts'
import type { RuleCheckResult, Verdict } from '../../checker/types.ts'

export { collectStateText }

/** 现有 StageHandler → 图节点（注入固定 params，合并进执行态，不污染共享 state）。
 *
 * 审批门放行按**门粒度**判定：节点名取自引擎注入的 `nodeName`，命中该节点在共享 state 的
 * 放行记录时把 `APPROVAL_GRANTED_KEY` 注入执行态拷贝。拿不到节点名（直接构造上下文调用节点）
 * 时不放行——fail-closed，绝不退化为"任意放行"。
 * handler 以 `_error` 返回的预期失败在节点边界转为 `<node>__degradation` 标记，图状态不含内部诊断键。
 * @param handler - 要包装为图节点的 StageHandler。
 * @param params - 注入 handler 的固定参数（可选）。
 * @returns 包装后的图节点。
 */
export function handlerNode(handler: StageHandler, params?: Record<string, unknown>): GraphNode {
  return async ({ state, provider, signal, nodeName }) => {
    const approvedGate =
      nodeName !== undefined && isApprovalGateHandler(handler) && isGateApproved(state, nodeName)
    const execState =
      params !== undefined || approvedGate
        ? { ...state, ...params, ...(approvedGate ? { [APPROVAL_GRANTED_KEY]: true } : {}) }
        : state
    const segment = await runStageHandler(handler, execState, provider, signal)
    return absorbHandlerDegradation(segment, nodeName ?? handler.name)
  }
}

/** LLM 节点工厂：JSON schema 结构化输出，LLM 缺失/失败 → markDegraded（不中断全图）。 */
export type LlmNodeOptions = {
  outputKey: string
  buildPrompt: (state: GraphState) => string
  schema?: unknown
  temperature?: number
}

/** A JSON-schema-like object used by domain LLM nodes. */
type DomainSchema = {
  readonly type?: unknown
  readonly properties?: Readonly<Record<string, unknown>>
  readonly required?: readonly unknown[]
  readonly items?: unknown
  readonly enum?: readonly unknown[]
  readonly const?: unknown
  readonly additionalProperties?: unknown
  readonly minimum?: number
  readonly maximum?: number
  readonly minLength?: number
  readonly maxLength?: number
}

const TYPE_LABELS: Readonly<Record<string, string>> = {
  string: '字符串',
  number: '数字',
  integer: '整数',
  boolean: '布尔值',
  array: '数组',
  object: '对象',
  null: 'null',
}

/** Check one schema type name against a JSON value. */
function matchesType(typeName: string, value: unknown): boolean {
  switch (typeName) {
    case 'string': return typeof value === 'string'
    case 'number': return typeof value === 'number' && Number.isFinite(value)
    case 'integer': return typeof value === 'number' && Number.isInteger(value)
    case 'boolean': return typeof value === 'boolean'
    case 'array': return Array.isArray(value)
    case 'object': return typeof value === 'object' && value !== null && !Array.isArray(value)
    case 'null': return value === null
    default: return false
  }
}

/** Validate a JSON value against the subset of JSON Schema used by domain nodes. */
function validateDomainSchema(schema: unknown, value: unknown, path: string): string | undefined {
  if (typeof schema !== 'object' || schema === null) return undefined
  const node = schema as DomainSchema
  const label = path === '' ? '根' : path
  if (node.type !== undefined) {
    const allowed = Array.isArray(node.type) ? node.type : [node.type]
    const matched = allowed.some(candidate => typeof candidate === 'string' && matchesType(candidate, value))
    if (!matched) {
      const wanted = allowed.filter((item): item is string => typeof item === 'string').map(item => TYPE_LABELS[item] ?? item).join('|')
      let actual: string = typeof value
      if (value === null) actual = 'null'
      else if (Array.isArray(value)) actual = 'array'
      return `${label} 类型不符：需要${wanted || '指定类型'}，实际为 ${actual}`
    }
  }
  if (node.const !== undefined && value !== node.const) return `${label} 必须等于 ${JSON.stringify(node.const)}`
  if (node.enum !== undefined && !node.enum.includes(value)) {
    return `${label} 不在允许取值内：${JSON.stringify(value)}`
  }
  if (typeof value === 'string') {
    if (node.minLength !== undefined && value.length < node.minLength) return `${label} 至少需要 ${String(node.minLength)} 个字符`
    if (node.maxLength !== undefined && value.length > node.maxLength) return `${label} 不得超过 ${String(node.maxLength)} 个字符`
  }
  if (typeof value === 'number') {
    if (node.minimum !== undefined && value < node.minimum) return `${label} 不得小于 ${String(node.minimum)}`
    if (node.maximum !== undefined && value > node.maximum) return `${label} 不得大于 ${String(node.maximum)}`
  }
  if (Array.isArray(value)) {
    if (node.items !== undefined) {
      for (const [index, item] of value.entries()) {
        const error = validateDomainSchema(node.items, item, `${label}[${String(index)}]`)
        if (error !== undefined) return error
      }
    }
    return undefined
  }
  if (typeof value === 'object' && value !== null) {
    const record = value as Record<string, unknown>
    for (const key of node.required ?? []) {
      if (typeof key === 'string' && !(key in record)) return `${label} 缺少必填字段 ${key}`
    }
    const properties = node.properties
    for (const [key, fieldValue] of Object.entries(record)) {
      const propertySchema = properties?.[key]
      if (propertySchema === undefined) {
        if (node.additionalProperties === false) return `${label} 不允许额外字段 ${key}`
        continue
      }
      const error = validateDomainSchema(propertySchema, fieldValue, path === '' ? key : `${path}.${key}`)
      if (error !== undefined) return error
    }
  }
  return undefined
}

/** 基于 LlmNodeOptions 构造 LLM 图节点：调用 provider.callLLM，缺失/失败时写降级标记。
 *
 * 取消不是阶段失败：`RunOptions.signal` 契约要求节点内取消以 {@link StageCancelledError}
 * 拒绝，故 `StageCancelledError`、abort 与已中止信号都向上抛出，不写降级标记。
 *
 * 声明 `schema` 的节点要求结构化输出：原文不是可解析的 JSON 对象或不符合声明
 * schema 的 type/required/properties/enum/items 约束时写 `llm_invalid_output` 降级标记，
 * 值键置空，避免下游把不完整或类型漂移的输出当作已解析结果。
 * @param input - LlmNodeOptions。
 * @returns 图节点。
 */
export function llmNode(input: LlmNodeOptions): GraphNode {
  const { outputKey, buildPrompt, schema, temperature = 0.2 } = input
  return async ({ state, provider, signal }) => {
    if (!provider?.callLLM) {
      const delta: StateDelta = {}
      markDegraded(delta, outputKey, '', 'llm_unavailable', `${outputKey} 需要 LLM（provider.callLLM 缺失）`)
      return delta
    }
    const prompt = buildPrompt(state)
    try {
      const raw = await provider.callLLM(prompt, {
        ...(schema !== undefined ? { jsonSchema: schema } : {}),
        temperature,
      }, signal)
      if (schema !== undefined) {
        const parsed = tryParseJson(raw)
        if (parsed === undefined) {
          const delta: StateDelta = {}
          markDegraded(delta, outputKey, '', 'llm_invalid_output', `${outputKey} 的结构化输出不是可解析的 JSON 对象`)
          return delta
        }
        const schemaError = validateDomainSchema(schema, parsed, '')
        if (schemaError !== undefined) {
          const delta: StateDelta = {}
          markDegraded(delta, outputKey, '', 'llm_invalid_output', `${outputKey} 的结构化输出不符合 schema：${schemaError}`)
          return delta
        }
      }
      return { [outputKey]: raw }
    } catch (err) {
      if (isStageCancelledError(err)) throw err
      if (signal?.aborted === true || isAbortError(err)) throw new StageCancelledError(outputKey)
      const delta: StateDelta = {}
      markDegraded(
        delta,
        outputKey,
        '',
        'llm_unavailable',
        `${outputKey} LLM 调用失败: ${err instanceof Error ? err.message : String(err)}`,
      )
      return delta
    }
  }
}

/** 规则门写入 state 的结果键。 */
const RULE_GATE_STATE_KEY = 'rule_gate'

/** 规则门启用开关与评估器注入（领域子图构建选项的公共部分）。 */
export interface RuleGateOptions {
  /** 规则门收口（缺省 true）。 */
  ruleGate?: boolean
  /** 规则评估器；启用规则门时必填，缺少评估器在构图期报错。 */
  ruleEvaluator?: RuleEvaluator
}

/**
 * 读取规则门评估器；启用规则门而未注入评估器属配置错误，构图期即失败。
 * @param options - 子图构建选项中的规则门部分。
 * @returns 注入的规则评估器。
 * @throws 当规则门启用但 `ruleEvaluator` 缺失时抛出。
 */
export function requireRuleEvaluator(options: RuleGateOptions): RuleEvaluator {
  if (options.ruleEvaluator === undefined) {
    throw new Error(
      '规则门已启用但未注入 ruleEvaluator：规则语料由 @deepseek-ai/dsh-patent-rule 提供，'
      + '请在构图时注入其 createCheckerRuleEvaluator() 或等价实现（或显式设置 ruleGate: false）。',
    )
  }
  return options.ruleEvaluator
}

/**
 * Append the shared conclude → approval → rule gate tail to a domain graph.
 * @param builder - Graph builder receiving the nodes and edges.
 * @param options - Rule gate and approval switches.
 * @param approval - Registered approval-gate handler, when available.
 * @param input - Domain names, conclusion state keys, and approval review context.
 */
export function appendReviewTail(
  builder: GraphBuilder,
  options: RuleGateOptions & { readonly includeApproval?: boolean },
  approval: StageHandler | undefined,
  input: {
    readonly domains: string[]
    readonly sourceKeys: string[]
    readonly reviewContext: string
  },
): void {
  const withRuleGate = options.ruleGate !== false
  if (withRuleGate) {
    builder.addNode('rule_gate', ruleGateNode({
      domains: input.domains,
      sourceKeys: input.sourceKeys,
      evaluator: requireRuleEvaluator(options),
    }))
  }
  if (approval !== undefined && options.includeApproval !== false) {
    builder.addNode('approval', handlerNode(approval, { review_context: input.reviewContext }))
    builder.addEdge('conclude', 'approval')
    builder.addEdge('approval', withRuleGate ? 'rule_gate' : '__end__')
  } else {
    builder.addEdge('conclude', withRuleGate ? 'rule_gate' : '__end__')
  }
  if (withRuleGate) builder.addEdge('rule_gate', '__end__')
}

/** 构造规则门的失败结果（配置/评估器错误按 Must 级阻断）。 */
function gateFailure(ruleId: string, message: string, fixSuggestion: string): RuleCheckResult {
  return {
    ruleId,
    ruleName: '规则门配置错误',
    passed: false,
    level: LevelMust,
    severity: 'critical',
    message,
    fixSuggestion,
  }
}

function blocked(failure: RuleCheckResult): RuleGateAssessment {
  return { verdict: 'blocked', failures: [failure], evaluatedRules: 0 }
}

/**
 * 执行一次规则门评估，未知领域、空领域、评估器异常与空规则集一律 fail-closed。
 * @param evaluator - 注入的规则评估器。
 * @param request - 待评估文本与声明领域。
 * @returns 评估结论；配置/评估器异常时返回 blocked。
 */
export function evaluateRuleGate(evaluator: RuleEvaluator, request: RuleGateRequest): RuleGateAssessment {
  if (request.domains.length === 0) {
    return blocked(
      gateFailure('RULE-GATE-NO-DOMAINS', '规则门没有声明评估领域，拒绝放行', '为规则门声明至少一个评估领域'),
    )
  }
  const supported = evaluator.domains
  if (supported !== undefined) {
    const unknown = request.domains.filter(domain => !supported.includes(domain))
    if (unknown.length > 0) {
      return blocked(
        gateFailure(
          'RULE-GATE-UNKNOWN-DOMAIN',
          `规则评估器 ${evaluator.id} 不支持领域：${unknown.join('、')}`,
          '检查规则门领域配置或注入支持该领域的评估器',
        ),
      )
    }
  }
  let assessment: RuleGateAssessment
  try {
    assessment = evaluator.evaluate(request)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return blocked(
      gateFailure(
        'RULE-GATE-EVALUATOR-ERROR',
        `规则评估器 ${evaluator.id} 执行失败：${message}`,
        '检查规则资产与评估器实现；规则评估失败时不得放行',
      ),
    )
  }
  if (assessment.evaluatedRules === 0) {
    return blocked(
      gateFailure(
        'RULE-GATE-EMPTY-RULESET',
        `领域 ${request.domains.join('、')} 没有可评估的规则`,
        '检查规则资产加载是否完整；空规则集不得作为通过',
      ),
    )
  }
  return assessment
}

/** 规则门结论：pass 放行；fail 规则判需修改；blocked 来源不可用或门无法评估。 */
export type RuleGateStatus = 'pass' | 'fail' | 'blocked'

/** 规则门节点选项。 */
export type RuleGateNodeOptions = {
  /** 规则门评估的领域列表（至少一个）。 */
  domains: readonly string[]
  /** 待评估的输出键：规则门只汇总这些键，不扫描整个 state。 */
  sourceKeys: readonly string[]
  /** 规则评估器（规则语料由其来源包提供）。 */
  evaluator: RuleEvaluator
}

/** 规则门写入 state（`rule_gate` 键）的结构化结论。 */
export type RuleGateState = {
  /** 门结论。 */
  status: RuleGateStatus
  /** 评估器原始判级（`needs_revision` 归入 `fail`）。 */
  verdict: Verdict
  /** 本次声明的评估领域。 */
  domains: string[]
  /** 失败规则（含消息与修复建议）。 */
  failures: RuleCheckResult[]
  /** 评估器标识。 */
  evaluator: string
  /** 实际参与评估的规则条数。 */
  evaluatedRules: number
  /** 汇总进评估文本的来源键（按声明顺序）。 */
  evaluatedKeys: string[]
  /** 未能参与评估的来源键：缺失、非字符串/为空或存在降级标记。 */
  degradedSources: string[]
}

/** 来源键不可用的原因。 */
type UnavailableSource = { key: string; reason: 'missing' | 'empty' | 'not_text' | 'degraded' }

const UNAVAILABLE_REASON_LABELS: Record<UnavailableSource['reason'], string> = {
  missing: '缺失',
  empty: '为空',
  not_text: '非字符串',
  degraded: '已降级',
}

/** 汇总声明的来源键；任一来源不可用即整体不可评估（fail-closed）。 */
function collectRuleGateSources(
  state: GraphState,
  sourceKeys: readonly string[],
): { text: string; evaluatedKeys: string[]; unavailable: UnavailableSource[] } {
  const blocks: string[] = []
  const evaluatedKeys: string[] = []
  const unavailable: UnavailableSource[] = []
  for (const key of sourceKeys) {
    if (isDegraded(state, key)) {
      unavailable.push({ key, reason: 'degraded' })
      continue
    }
    const value = state[key]
    if (value === undefined) {
      unavailable.push({ key, reason: 'missing' })
    } else if (typeof value !== 'string') {
      unavailable.push({ key, reason: 'not_text' })
    } else if (value.trim().length === 0) {
      unavailable.push({ key, reason: 'empty' })
    } else {
      blocks.push(`## ${key}\n${value}`)
      evaluatedKeys.push(key)
    }
  }
  return { text: blocks.join('\n\n'), evaluatedKeys, unavailable }
}

/** 评估器判级 → 门结论（`needs_revision` 是规则失败，不是无法评估）。 */
function ruleGateStatus(verdict: Verdict): RuleGateStatus {
  return verdict === 'needs_revision' ? 'fail' : verdict
}

/**
 * 规则门收口节点：只汇总声明的 `sourceKeys` → 注入的评估器按域评估 → 结构化结论写入 state。
 *
 * 任一来源键缺失、非字符串、为空或带降级标记时直接判 `blocked`，不调用评估器：
 * 上游没产出可评估的最终报告时，"没有规则失败"不能当作通过。
 * @param options - 评估领域、来源键与规则评估器。
 * @returns 规则门图节点。
 * @throws 当 `sourceKeys` 为空时抛出——规则门必须声明评估范围。
 */
export function ruleGateNode(options: RuleGateNodeOptions): GraphNode {
  const { domains, sourceKeys, evaluator } = options
  if (sourceKeys.length === 0) {
    throw new Error('ruleGateNode: sourceKeys 不能为空——规则门必须声明待评估的输出键')
  }
  // oxlint-disable-next-line typescript/require-await -- GraphNode contract requires Promise<StateDelta>
  return async ({ state }) => {
    const sources = collectRuleGateSources(state, sourceKeys)
    let assessment: RuleGateAssessment
    if (sources.unavailable.length > 0) {
      const description = sources.unavailable
        .map(source => `${source.key}（${UNAVAILABLE_REASON_LABELS[source.reason]}）`)
        .join('、')
      assessment = blocked(gateFailure(
        'RULE-GATE-SOURCES-UNAVAILABLE',
        `规则门来源不可用：${description}`,
        '确保声明的来源节点产出非空文本且未降级；来源不可用时不得放行规则门',
      ))
    } else {
      assessment = evaluateRuleGate(evaluator, { text: sources.text, domains })
    }
    const result: RuleGateState = {
      status: ruleGateStatus(assessment.verdict),
      verdict: assessment.verdict,
      domains: [...domains],
      failures: assessment.failures.map(failure => ({ ...failure })),
      evaluator: evaluator.id,
      evaluatedRules: assessment.evaluatedRules,
      evaluatedKeys: sources.evaluatedKeys,
      degradedSources: sources.unavailable.map(source => source.key),
    }
    return { [RULE_GATE_STATE_KEY]: result }
  }
}

/** 通用：从 state 读取输入文本（对齐 workflowCtx 映射的多键回退）。
 * @param state - 图状态。
 * @param keys - 按优先级回退的候选键。
 * @returns 首个非空字符串值；均无返回空字符串。
 */
export function resolveInput(state: GraphState, keys: string[]): string {
  for (const key of keys) {
    const value = state[key]
    if (typeof value === 'string' && value.trim().length > 0) return value
  }
  return ''
}

/** 将现有技术证据条目数组格式化为逐行文本（对象 JSON 序列化，其余转字符串）。
 * @param priorArt - 现有技术证据条目数组。
 * @returns 逐行拼接后的现有技术文本。
 */
export function formatPriorArtLines(priorArt: unknown[]): string {
  return priorArt.map(d => (typeof d === 'object' && d !== null ? JSON.stringify(d) : String(d))).join('\n')
}
