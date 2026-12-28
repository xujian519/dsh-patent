/**
 * Live approval gate for manifest runs.
 *
 * A manifest's `approval-gate` stage normally pauses the run, and the caller
 * passes the stage id back in `approveStageIds` to continue — a model-supplied
 * whitelist, so the "human decision" exists only in the model's account of the
 * previous turn. This handler asks the deployment's `approval` service at the
 * gate instead, and only a granted decision continues the run. A refusal, a
 * cancellation, a missing service, or a `never` policy pauses the run with the
 * reason, so the failure direction stays closed.
 * @module @deepseek-ai/dsh-patent-tools/tool/internal/approval-gate
 */

import { errorMessage } from '@deepseek-ai/dsh-value'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { ApprovalOutcome, ApprovalService } from '@deepseek-ai/dsh-user-approval'
import {
  APPROVAL_GRANTED_KEY,
  ApprovalGateHandler,
  InterruptStageError,
  StageHandlerRegistry,
  getStateString,
  type PipelineState,
  type StageExecuteInput,
} from '@deepseek-ai/dsh-patent-core'

/** The approval service methods a live gate consumes. */
export type ApprovalFace = Pick<ApprovalService, 'policyOf' | 'request'>

/** What one live gate needs from the calling run. */
export interface LiveApprovalGateOptions {
  /** The agent the approval request is attributed to and audited on. */
  readonly agent: Agent
  /** The `patent_workflow_run` call the prompt attaches to. */
  readonly callId: ToolCallId
  /** Manifest id named in the prompt and refusal text. */
  readonly manifestId: string
  /** Resolve the deployment's approval service when the gate is reached. */
  readonly service: () => ApprovalFace | undefined
  /** Run cancellation, forwarded so an aborted run withdraws the question. */
  readonly signal?: AbortSignal
}

/** Characters of each pending deliverable quoted in the approval question. */
const REVIEW_PREVIEW_CHARS = 140

/** Deliverables quoted at most, so the question stays one readable approval headline. */
const REVIEW_PREVIEW_LIMIT = 2

/** Summary of pending deliverables: shown previews, omitted keys, and unusable keys. */
type ReviewPreviewSummary = {
  previews: string[]
  omitted: string[]
  emptyKeys: string[]
  invalidCount: number
}

/**
 * Read the pending deliverables named by the gate stage's `review_keys` param.
 * @param state - the gate's execution state, with the stage params merged in.
 * @returns previews for the first {@link REVIEW_PREVIEW_LIMIT} keys with text,
 *   the remaining keys with text, and keys whose values are missing or blank.
 */
function reviewPreviews(state: PipelineState): ReviewPreviewSummary {
  const keys = state['review_keys']
  if (!Array.isArray(keys)) return { previews: [], omitted: [], emptyKeys: [], invalidCount: 0 }
  const previews: string[] = []
  const omitted: string[] = []
  const emptyKeys: string[] = []
  const seen = new Set<string>()
  let invalidCount = 0
  for (const key of keys) {
    if (typeof key !== 'string') {
      invalidCount += 1
      continue
    }
    if (seen.has(key)) continue
    seen.add(key)
    const value = state[key]
    if (typeof value !== 'string') {
      emptyKeys.push(key)
      continue
    }
    const text = value.replace(/\s+/gu, ' ').trim()
    if (text === '') {
      emptyKeys.push(key)
      continue
    }
    if (previews.length < REVIEW_PREVIEW_LIMIT) {
      const excerpt = text.slice(0, REVIEW_PREVIEW_CHARS)
      previews.push(`${key}：${excerpt}${text.length > REVIEW_PREVIEW_CHARS ? '…' : ''}`)
    } else {
      omitted.push(key)
    }
  }
  return { previews, omitted, emptyKeys, invalidCount }
}

/**
 * The reason text for one gate, from the stage's review context and pending deliverables.
 * @param manifestId - the manifest id named in the question.
 * @param reviewContext - the stage's review context sentence.
 * @param state - the gate's execution state.
 * @returns the approval question with bounded deliverable previews and omission notices.
 */
function gateReason(manifestId: string, reviewContext: string, state: PipelineState): string {
  const { previews, omitted, emptyKeys, invalidCount } = reviewPreviews(state)
  const notes: string[] = []
  if (previews.length > 0) notes.push(`待确认产出：${previews.join('；')}。`)
  if (omitted.length > 0) notes.push(`另有 ${String(omitted.length)} 项未展开：${omitted.join('、')}，请查看运行产出。`)
  if (emptyKeys.length > 0) notes.push(`无有效文本：${emptyKeys.join('、')}。`)
  if (invalidCount > 0) notes.push(`review_keys 含 ${String(invalidCount)} 个非字符串项。`)
  return `工作流 ${manifestId} 到达人工审批门：${reviewContext}。${notes.join('')}是否放行并继续后续阶段？`
}

/**
 * Approval gate that asks the deployment's approval service at the stage.
 *
 * A granted decision returns {@link APPROVAL_GRANTED_KEY}; the executor strips
 * that marker before merging the stage output, so it cannot leak to later gates
 * and the run records the same `APPROVED` placeholder a pre-approved gate writes.
 */
export class LiveApprovalGateHandler extends ApprovalGateHandler {
  /**
   * @param options - the calling agent, tool call, manifest, and approval lookup.
   */
  constructor(private readonly options: LiveApprovalGateOptions) {
    super()
  }

  /**
   * Ask for one decision; continue only on `allowed-once`.
   * @param input - the stage execution state carrying the gate's review context.
   * @returns the granted marker on approval, or an empty stage delta.
   * @throws InterruptStageError when no decision granted the stage; its message
   *   names the outcome so the paused run explains itself.
   */
  override async execute(input: StageExecuteInput): Promise<PipelineState> {
    if (input.state[APPROVAL_GRANTED_KEY] === true) return {}
    const reviewContext = getStateString(input.state, 'review_context') || '该阶段产出需要人工确认'
    const service = this.options.service()
    if (service === undefined) {
      throw new InterruptStageError(
        'approval-gate',
        `工作流 ${this.options.manifestId} 到达审批门（${reviewContext}）：本部署的审批服务在运行中不可用，按拒绝处理；关闭 approveStageGates 后重跑，或在审批服务恢复后重新运行`,
        { outcome: 'unavailable' },
      )
    }
    const policy = service.policyOf(this.options.agent)
    let outcome: ApprovalOutcome
    try {
      outcome = await service.request({
        agent: this.options.agent,
        toolName: 'patent_workflow_run',
        callId: this.options.callId,
        reason: gateReason(this.options.manifestId, reviewContext, input.state),
        ...(this.options.signal !== undefined ? { signal: this.options.signal } : {}),
      })
    } catch (error) {
      // A closed turn (the audit pair cannot commit) or a failed audit append
      // leaves no recorded decision; both mean no approval, so the run pauses.
      throw new InterruptStageError(
        'approval-gate',
        `工作流 ${this.options.manifestId} 的审批门（${reviewContext}）无法取得审批（${errorMessage(error)}），按拒绝处理；后续阶段未执行`,
        { outcome: 'unavailable' },
      )
    }
    if (outcome === 'allowed-once') return { [APPROVAL_GRANTED_KEY]: true }
    const detail = policy === 'never'
      ? '本会话审批策略为 never：审批提示不会弹出，所有需要审批的操作被自动拒绝。这不是用户对本次运行的否决——请把权限模式切回会弹审批的模式后重跑，不要重复调用'
      : `审批结果为 ${outcome}`
    throw new InterruptStageError(
      'approval-gate',
      `工作流 ${this.options.manifestId} 的审批门（${reviewContext}）未放行：${detail}；后续阶段未执行`,
      { outcome },
    )
  }
}

/**
 * Copy a handler registry and replace its `approval-gate` handler with the live
 * approval handler, preserving every other registered handler.
 * @param base - registry whose handlers are copied.
 * @param options - calling agent, call id, manifest id, service lookup, and signal.
 * @returns a new registry with the live approval gate registered.
 */
export function withLiveApprovalGate(
  base: StageHandlerRegistry,
  options: LiveApprovalGateOptions,
): StageHandlerRegistry {
  const handlers = new StageHandlerRegistry()
  for (const handler of base.list()) handlers.register(handler)
  handlers.register(new LiveApprovalGateHandler(options))
  return handlers
}
