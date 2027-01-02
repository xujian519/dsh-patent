/**
 * `record_insight_confirmation`：由宿主审批服务签发 PFIE 发明认知确认凭证。
 *
 * 工具先校验当前 PFIE、确认节点与采纳候选，再向部署审批服务提问；只有
 * `allowed-once` 才构造 `insight-confirmation` receipt、写入内容寻址存储并返回引用。
 * 候选内容与摘要由程序计算；签发方与签名密钥来自部署配置，模型输入不能覆盖。
 * @module @deepseek-ai/dsh-patent-tools/tool/record-insight-confirmation
 */
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ParameterSchemaSpec, ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import {
  applyConfirmedCandidates,
  approvalCaseId,
  asJsonRecord,
  buildInsightConfirmationPayload,
  parsePfeTriples,
  readJsonString,
  resolveApprovalSignerSettings,
} from '@deepseek-ai/dsh-patent-core'
import type {
  ApprovalReceipt,
  InsightCandidateInput,
  InsightCandidateInputTarget,
  InsightConfirmationPayload,
  PFETriple,
} from '@deepseek-ai/dsh-patent-core'
import { bindArtifactStore, putApprovalReceiptInStore } from '@deepseek-ai/dsh-patent-workflow/artifacts'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { errorMessage } from '@deepseek-ai/dsh-value'
import { PatentToolError } from '../error.ts'
import type { ApprovalFace } from './internal/approval-gate.ts'
import { callCwd, type ToolCwdResolver } from './internal/cwd.ts'
import { toJsonValue } from './internal/json-value.ts'
import { artifactStore, resolveCaseDir } from './internal/workflow-helpers.ts'

const TOOL_NAME = 'record_insight_confirmation'
/** 审批问题允许的最大字符数；整份清单超限时在提问前失败，不截断。 */
export const INSIGHT_CONFIRMATION_QUESTION_MAX_CHARS = 4000

/** 工具依赖：宿主注入的签发方、签名密钥、审批服务与时钟。 */
export type RecordInsightConfirmationDeps = {
  /** 路径基准，默认 process.cwd()。 */
  cwd?: string
  /** 按调用解析会话工作目录；装配层用它替代进程目录。 */
  resolveCwd?: ToolCwdResolver
  /** 部署的 `workbenchCaseRoot`。 */
  workRoot?: string
  /** 是否允许案号携带路径形式；缺省 false。 */
  allowCasePath?: boolean
  /** 本部署的签发方标识；未配置时工具报 `setup_required`。 */
  issuer?: string
  /** 本部署的签名密钥；未配置时拒绝签发。 */
  approvalKey?: string
  /** 惰性解析审批服务；未挂载时同样报 `setup_required`。 */
  approval?: () => ApprovalFace | undefined
  /** 可注入的审批时间，测试用；缺省取当前时间。 */
  now?: () => Date
}

/** 工具输入：当前 PFIE、原文、确认节点与可选采纳候选。 */
export type RecordInsightConfirmationInput = {
  case_id: string
  text: string
  pfe_triples: unknown[]
  unit_ids: string[]
  candidates?: unknown[]
  reviewer?: string
  note?: string
}

/** 工具输出：确认凭证引用与派生结果。 */
export type RecordInsightConfirmationOutput = {
  confirmation_ref: string
  pfe_digest: string
  source_digest: string
  confirmed_unit_ids: string[]
  accepted_candidate_ids: string[]
  promoted_pfe_triples?: JsonValue[]
}

const PARAMETERS = {
  case_id: { type: 'string', required: true, description: '案件 id，用于定位 <caseDir>/artifacts/' },
  text: { type: 'string', required: true, description: '技术交底书或技术方案原文。' },
  pfe_triples: { type: 'array', required: true, items: { type: 'json' }, description: '当前 PFIE 条目数组。' },
  unit_ids: { type: 'array', required: true, items: { type: 'string' }, description: '本次确认的既有 PFIE 节点 id。' },
  candidates: {
    type: 'array',
    items: { type: 'json' },
    description: '本次一并采纳的候选数组：{ candidate_id, source_unit_id, target: { kind: "fill-insight", unit_id } 或 { kind: "new-unit", parent_id?, problem }, insight, problem?, features?, effects? }。new-unit 必须给出非空 problem 与 insight；目标新节点 id 由程序分配。',
  },
  reviewer: { type: 'string', description: '审批人展示名，默认 user；只用于展示，不是签发方' },
  note: { type: 'string', description: '复核备注' },
} satisfies ParameterSchemaSpec

const DESCRIPTION = [
  '记录发明人对 PFIE 发明认知的确认。工具校验当前 PFIE、确认节点与采纳候选，向部署的审批服务提问，只有用户放行后才签发绑定交底书摘要与确认内容的确认凭证（insight_confirmation@ 引用）并写入案件内容寻址存储。',
  '候选分为两类目标：fill-insight 为既有节点补充发明认知（目标不得已有发明认知）；new-unit 晋升为新节点（必须给出非空 problem，可带 parent_id，resultUnitId 由程序分配）。候选内容与摘要由程序计算；签发方与签名密钥来自部署配置，模型不能指定。',
  '审批问题会标明案件 id 与 PFIE、交底书摘要，并完整列出每个确认节点与采纳候选的问题、特征、效果与发明认知；清单超出长度上限时在提问前失败，不截断。',
  '审批被拒、取消或没有可用的审批服务时，本工具失败，不产生凭证。幂等重试只属于 applyConfirmedCandidates；对已晋升快照再次调用本工具会因已填写的 fill-insight 目标在构造凭证内容阶段失败。',
].join('\n')

/** 读取可选的字符串数组；非数组或含空白项时失败。 */
function readOptionalStrings(value: unknown, label: string): string[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value)) {
    throw new PatentToolError('invalid_tool_input', `${label} 必须是字符串数组`, { tool: TOOL_NAME })
  }
  const result: string[] = []
  for (const entry of value) {
    const text = readJsonString(entry)
    if (text === undefined) {
      throw new PatentToolError('invalid_tool_input', `${label} 含有非字符串或空白项`, { tool: TOOL_NAME })
    }
    result.push(text)
  }
  return result
}

/** 解析模型给出的候选数组为类型化输入。 */
function parseCandidateInputs(raw: unknown[] | undefined): InsightCandidateInput[] {
  const result: InsightCandidateInput[] = []
  for (const [index, item] of (raw ?? []).entries()) {
    const label = `candidates 第 ${index + 1} 项`
    const record = asJsonRecord(item)
    if (record === undefined) {
      throw new PatentToolError('invalid_tool_input', `${label}不是对象`, { tool: TOOL_NAME })
    }
    const candidateId = readJsonString(record['candidate_id'])
    const sourceUnitId = readJsonString(record['source_unit_id'])
    const insight = readJsonString(record['insight'])
    if (candidateId === undefined || sourceUnitId === undefined || insight === undefined) {
      throw new PatentToolError('invalid_tool_input', `${label}缺少非空 candidate_id、source_unit_id 或 insight`, { tool: TOOL_NAME })
    }
    const targetRecord = asJsonRecord(record['target'])
    if (targetRecord === undefined) {
      throw new PatentToolError('invalid_tool_input', `${label}的 target 不是对象`, { tool: TOOL_NAME })
    }
    const kind = readJsonString(targetRecord['kind'])
    let target: InsightCandidateInputTarget
    if (kind === 'fill-insight') {
      const unitId = readJsonString(targetRecord['unit_id'])
      if (unitId === undefined) {
        throw new PatentToolError('invalid_tool_input', `${label}的 fill-insight 目标缺少非空 unit_id`, { tool: TOOL_NAME })
      }
      target = { kind: 'fill-insight', unitId }
    } else if (kind === 'new-unit') {
      const parentRaw = targetRecord['parent_id']
      const parentId = parentRaw === undefined || parentRaw === null ? undefined : readJsonString(parentRaw)
      if (parentRaw !== undefined && parentRaw !== null && parentId === undefined) {
        throw new PatentToolError('invalid_tool_input', `${label}的 new-unit 目标 parent_id 不是非空字符串`, { tool: TOOL_NAME })
      }
      target = { kind: 'new-unit', ...(parentId === undefined ? {} : { parentId }) }
    } else {
      throw new PatentToolError('invalid_tool_input', `${label}的 target.kind 必须是 fill-insight 或 new-unit`, { tool: TOOL_NAME })
    }
    const problem = record['problem'] === undefined ? undefined : readJsonString(record['problem'])
    if (record['problem'] !== undefined && problem === undefined) {
      throw new PatentToolError('invalid_tool_input', `${label}的 problem 不是非空字符串`, { tool: TOOL_NAME })
    }
    const features = readOptionalStrings(record['features'], `${label}的 features`)
    const effects = readOptionalStrings(record['effects'], `${label}的 effects`)
    result.push({
      candidateId,
      sourceUnitId,
      target,
      insight,
      ...(problem === undefined ? {} : { problem }),
      ...(features === undefined ? {} : { features }),
      ...(effects === undefined ? {} : { effects }),
    })
  }
  return result
}

/** 描述候选目标，用于审批问题文案。 */
function describeTarget(target: InsightCandidateInput['target']): string {
  if (target.kind === 'fill-insight') return `补全节点 ${target.unitId}`
  const parent = target.parentId === undefined ? '（顶层）' : `（父节点 ${target.parentId}）`
  return `新节点${parent}`
}

/**
 * 构造并校验审批问题文案；超限即失败。
 * @param triples - 当前 PFIE 条目。
 * @param payload - 待确认的凭证内容。
 * @param caseId - 工具入参中的案件 id。
 * @returns 审批问题文案。
 */
function buildQuestion(triples: readonly PFETriple[], payload: InsightConfirmationPayload, caseId: string): string {
  const byId = new Map(triples.map(triple => [triple.id, triple]))
  const lines = [
    `为案件 ${caseId} 记录 PFIE 发明认知确认（pfeDigest=${payload.pfeDigest}，sourceDigest=${payload.sourceDigest}）：`,
  ]
  for (const entry of payload.confirmedUnits) {
    const triple = byId.get(entry.unitId)
    lines.push(`- 节点 ${entry.unitId}：问题「${triple?.problem ?? ''}」→ 发明认知「${entry.insight}」`)
  }
  for (const candidate of payload.acceptedCandidates) {
    const details: string[] = []
    if (candidate.problem !== undefined) details.push(`问题「${candidate.problem}」`)
    if (candidate.features !== undefined) details.push(`特征：${candidate.features.join('；')}`)
    if (candidate.effects !== undefined) details.push(`效果：${candidate.effects.join('；')}`)
    const detail = details.length === 0 ? '' : `；${details.join('；')}`
    lines.push(`- 候选 ${candidate.candidateId}（来源 ${candidate.sourceUnitId}，${describeTarget(candidate.target)}）：发明认知「${candidate.insight}」${detail}`)
  }
  lines.push('是否确认以上发明认知？确认后将签发绑定当前 PFIE 与交底书版本的确认凭证。')
  const reason = lines.join('\n')
  if (reason.length > INSIGHT_CONFIRMATION_QUESTION_MAX_CHARS) {
    throw new PatentToolError(
      'invalid_tool_input',
      `待确认清单过长（${reason.length} 字符，上限 ${INSIGHT_CONFIRMATION_QUESTION_MAX_CHARS}）；请分批确认，不截断清单。`,
      { tool: TOOL_NAME },
    )
  }
  return reason
}

/** 把 PFETriple 转为输出 JSON 记录。 */
function toTripleRecord(triple: PFETriple): Record<string, unknown> {
  return {
    id: triple.id,
    problem: triple.problem,
    ...(triple.insight === undefined ? {} : { insight: triple.insight }),
    ...(triple.parentId === undefined ? {} : { parentId: triple.parentId }),
    features: [...triple.features],
    effects: [...triple.effects],
  }
}

/**
 * 校验入参、取得审批、签发 receipt 并返回引用。
 * @param args - 工具入参。
 * @param deps - 签发方、审批服务与时间源。
 * @param exec - 调用上下文，提供 agent、callId 与取消信号。
 * @returns 签发回执与派生结果。
 * @throws PatentToolError 入参不合法、缺少签发方或审批服务、审批未放行。
 */
async function recordInsightConfirmation(
  args: RecordInsightConfirmationInput,
  deps: RecordInsightConfirmationDeps,
  exec: ToolRunContext,
): Promise<RecordInsightConfirmationOutput> {
  const sourceText = args.text.trim()
  if (sourceText.length === 0) {
    throw new PatentToolError('invalid_tool_input', 'text 为空（须为交底书或技术方案原文）', { tool: TOOL_NAME })
  }
  if (args.case_id.trim().length === 0) {
    throw new PatentToolError('invalid_tool_input', 'case_id 不能为空', { tool: TOOL_NAME })
  }
  const parsed = parsePfeTriples(args.pfe_triples)
  if (!parsed.ok) throw new PatentToolError('invalid_tool_input', parsed.reason, { tool: TOOL_NAME })
  const candidates = parseCandidateInputs(args.candidates)
  const payloadResult = buildInsightConfirmationPayload({
    triples: parsed.value,
    sourceText,
    unitIds: args.unit_ids,
    ...(candidates.length === 0 ? {} : { candidates }),
  })
  if (!payloadResult.ok) throw new PatentToolError('invalid_tool_input', payloadResult.reason, { tool: TOOL_NAME })
  const payload = payloadResult.value
  let promoted: readonly PFETriple[] | undefined
  if (payload.acceptedCandidates.length > 0) {
    const applied = applyConfirmedCandidates(parsed.value, payload.acceptedCandidates)
    if (!applied.ok) throw new PatentToolError('invalid_tool_input', applied.reason, { tool: TOOL_NAME })
    promoted = applied.value
  }
  const resolvedSigner = resolveApprovalSignerSettings({ issuer: deps.issuer, signingKey: deps.approvalKey })
  if (resolvedSigner.kind !== 'configured') {
    throw new PatentToolError(
      'setup_required',
      '本部署未配置发明认知确认的签发方或签名密钥（Config.pfieInsightConfirmationIssuer / Config.pfieInsightConfirmationKey），无法签发确认凭证。',
      { tool: TOOL_NAME },
    )
  }
  const { issuer, signingKey } = resolvedSigner.signer
  const reviewer = (args.reviewer === undefined || args.reviewer.length === 0 ? 'user' : args.reviewer).trim()
  if (reviewer.length === 0) {
    throw new PatentToolError('invalid_tool_input', 'reviewer 不能为空白；省略该参数或提供非空审批人名称。', { tool: TOOL_NAME })
  }
  const approval = deps.approval?.()
  if (approval === undefined) {
    throw new PatentToolError('setup_required', '本部署未挂载审批服务，record_insight_confirmation 无法取得人工审批。', { tool: TOOL_NAME })
  }
  const agent = exec.agent
  if (agent === undefined) {
    throw new PatentToolError('setup_required', 'record_insight_confirmation 必须在有调用 agent 的回合内执行。', { tool: TOOL_NAME })
  }
  const reason = buildQuestion(parsed.value, payload, args.case_id)
  const policy = approval.policyOf(agent)
  let outcome: Awaited<ReturnType<ApprovalFace['request']>>
  try {
    outcome = await approval.request({
      agent,
      toolName: TOOL_NAME,
      callId: exec.callId,
      reason,
      signal: exec.signal,
    })
  } catch (error) {
    throw new PatentToolError(
      'permission_denied',
      `发明认知确认无法取得结论（${errorMessage(error)}），按拒绝处理；未签发凭证。`,
      { tool: TOOL_NAME },
    )
  }
  if (outcome !== 'allowed-once') {
    if (outcome === 'cancelled') {
      throw new PatentToolError('permission_cancelled', '发明认知确认被取消，未签发凭证。', { tool: TOOL_NAME })
    }
    const detail = policy === 'never'
      ? '本会话审批策略为 never：审批提示不会弹出，所有需要审批的操作被自动拒绝'
      : `审批结果为 ${outcome}`
    const code = outcome === 'unavailable' ? 'setup_required' : 'permission_denied'
    throw new PatentToolError(code, `发明认知确认未放行：${detail}；未签发凭证。`, { tool: TOOL_NAME })
  }
  const reviewedAt = (deps.now?.() ?? new Date()).toISOString()
  const receipt: ApprovalReceipt = {
    version: 1,
    caseId: approvalCaseId(args.case_id),
    scope: 'insight-confirmation',
    decision: 'approved',
    reviewer,
    reviewedAt,
    issuer,
    pfeDigest: payload.pfeDigest,
    sourceDigest: payload.sourceDigest,
    confirmedUnits: payload.confirmedUnits,
    acceptedCandidates: payload.acceptedCandidates,
  }
  const cwd = await callCwd(deps, exec)
  const caseDir = resolveCaseDir(args.case_id, cwd, deps.workRoot, deps.allowCasePath === true)
  const store = bindArtifactStore(artifactStore(cwd, deps.workRoot, deps.allowCasePath === true), caseDir)
  const envelope = await putApprovalReceiptInStore(store, receipt, signingKey, 'insight_confirmation')
  return {
    confirmation_ref: envelope.receiptRef,
    pfe_digest: payload.pfeDigest,
    source_digest: payload.sourceDigest,
    confirmed_unit_ids: payload.confirmedUnits.map(entry => entry.unitId),
    accepted_candidate_ids: payload.acceptedCandidates.map(candidate => candidate.candidateId),
    ...(promoted === undefined ? {} : { promoted_pfe_triples: promoted.map(triple => toJsonValue(toTripleRecord(triple))) }),
  }
}

/**
 * 创建 PFIE 发明认知确认工具。
 * @param deps - 宿主注入的签发方、签名密钥、审批服务与时钟。
 * @returns 可注册的工具定义。
 */
export function createRecordInsightConfirmationTool(deps: RecordInsightConfirmationDeps = {}): ToolDefinition {
  return defineTool({
    name: TOOL_NAME,
    description: DESCRIPTION,
    parameters: { ...PARAMETERS },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          confirmation_ref: { type: 'string', required: true },
          pfe_digest: { type: 'string', required: true },
          source_digest: { type: 'string', required: true },
          confirmed_unit_ids: { type: 'array', required: true, items: { type: 'string' } },
          accepted_candidate_ids: { type: 'array', required: true, items: { type: 'string' } },
          promoted_pfe_triples: { type: 'array', items: { type: 'json' } },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: [
          `已记录 PFIE 发明认知确认：${value.confirmation_ref}`,
          `- PFIE 摘要：${value.pfe_digest}`,
          `- 交底书摘要：${value.source_digest}`,
          `- 已确认节点：${value.confirmed_unit_ids.length === 0 ? '无' : value.confirmed_unit_ids.join('、')}`,
          `- 已采纳候选：${value.accepted_candidate_ids.length === 0 ? '无' : value.accepted_candidate_ids.join('、')}`,
          ...(value.promoted_pfe_triples === undefined
            ? []
            : [`- 晋升后 PFIE 快照：${JSON.stringify(value.promoted_pfe_triples)}`]),
        ].join('\n'),
      }],
    },
    async execute(args, exec) {
      return recordInsightConfirmation(args, deps, exec)
    },
  })
}
