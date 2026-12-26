/**
 * src/patent/workflow — 单阶段执行器（参数化）。
 *
 * 副作用时序契约（勿改）：
 * - Object.assign(state, segment) 在 handler 产出后立即合并到本阶段持有的执行态；串行阶段直接
 *   使用共享 state，并行阶段先写隔离副本，完成后再合并改动的顶层键；
 * - 主输出键 = atom.outputSchema[0]，兜底 state[stage.id]；executor 阶段的输出同样写入
 *   state[stage.id]（图适配器亦然），使下游阶段能按 consumes 取到它；
 * - handler 的降级诊断键只作为阶段局部输入，不写入共享 state；终态失败输出
 *   [WORKFLOW_DEGRADED] 原因，LLM/检索临时失败按 maxRetries 重试；调用方取消
 *   （StageCancelledError）直接向上抛出，不重试也不转降级；
 * - approvedGate 由 approvalGrants（stageId 白名单）判定，命中时把 APPROVAL_GRANTED_KEY
 *   注入 execState 执行态拷贝；与图路径同一契约——两条路径都只写执行态、都不写共享 state
 *   （写共享 state 会让一次放行泄漏到同 run 内后续所有门，见 patent-core 的 gate.ts）。
 */

import {
  APPROVAL_GRANTED_KEY,
  APPROVAL_GRANTED_OUTPUT,
  DEGRADED_ERROR_KEY,
  DEGRADED_RETRYABLE_KEY,
  REVISION_SIGNALS_KEY,
  StageCancelledError,
  WorkflowError,
  digestText,
  isApprovalGateHandler,
  isInterruptStageError,
  isStageCancelledError,
  parseRetrySignals,
} from '@deepseek-ai/dsh-patent-core'
import type {
  AtomRegistry,
  PatentModelPort,
  PipelineState,
  RetrySignal,
  StageExecutor,
  StageHandlerRegistry,
  StageProvider,
  WorkflowContext,
  WorkflowInterrupt,
  WorkflowOperationJournal,
  WorkflowOperationRecord,
  WorkflowOperationStateChanges,
  WorkflowStage,
} from '@deepseek-ai/dsh-patent-core'

/** 单阶段执行选项（handlers/atoms/provider/executor/maxRetries/approvalGrants/ctx/signal）。 */
export type RunStageOnceOptions = {
  handlers: StageHandlerRegistry
  atoms: AtomRegistry
  provider?: StageProvider | undefined
  executor?: StageExecutor | undefined
  maxRetries: number
  approvalGrants?: string[] | undefined
  ctx: WorkflowContext
  /** 调用方取消信号；透传给 handler（LLM 端口流）。 */
  signal?: AbortSignal
  /**
   * 并行组内不写 atom 的共享主输出键：同 atom 的多个阶段会互相覆盖，结果取决于完成
   * 顺序；并行时只写 `state[stage.id]`，主键留给串行阶段。
   */
  isolateMainKey?: boolean
  /** Run identity used by the durable operation journal. */
  runId?: string
  /** Manifest identity used by the durable operation journal. */
  manifestId?: string
  /** Optional journal; when present every non-gate attempt is recorded. */
  operationJournal?: WorkflowOperationJournal
  /** Stable base id for this stage invocation epoch. */
  operationBaseId?: string
  /** Base ids explicitly allowed to retry after an unknown outcome. */
  retryUnknownOperations?: readonly string[]
}

/** Apply completed operation state changes to the shared state object. */
function applyStateChanges(state: PipelineState, changes: WorkflowOperationStateChanges): void {
  for (const key of changes.delete) Reflect.deleteProperty(state, key)
  for (const [key, value] of Object.entries(changes.set)) state[key] = structuredClone(value)
}

/** Compute the top-level state changes between two snapshots. */
function diffState(before: PipelineState, after: PipelineState): WorkflowOperationStateChanges {
  const set: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(after)) {
    if (stateJson(before[key]) !== stateJson(value)) set[key] = structuredClone(value)
  }
  return {
    set,
    delete: Object.keys(before).filter(key => !Object.hasOwn(after, key)),
  }
}

function stateJson(value: unknown): string {
  if (value === undefined || typeof value === 'function' || typeof value === 'symbol') return String(value)
  return JSON.stringify(value)
}

/** Planned action stored with an operation receipt. */
function operationPlannedAction(stage: WorkflowStage): string {
  return stage.atom === undefined ? 'executor' : `atom:${stage.atom}`
}

/** Digest of the stage declaration and pre-operation state. */
function operationInputDigest(stage: WorkflowStage, state: PipelineState): string {
  return digestText(stateJson({ stage, state }))
}

/** Restore a state object to the snapshot taken before an unconfirmed operation. */
function restoreState(state: PipelineState, before: PipelineState): void {
  for (const key of Object.keys(state)) {
    if (!Object.hasOwn(before, key)) Reflect.deleteProperty(state, key)
  }
  for (const [key, value] of Object.entries(before)) state[key] = structuredClone(value)
}

/** Wrap a model port so each external invocation receives the stable idempotency key. */
function withOperationId(port: PatentModelPort, idempotencyKey: string): PatentModelPort {
  const wrapped: PatentModelPort = {
    stream: (request, signal) => port.stream({ ...request, idempotencyKey }, signal),
    ...(port.route === undefined ? {} : { route: port.route }),
  }
  if (port.bindSession !== undefined) {
    const bound = port.bindSession.bind(port)
    wrapped.bindSession = sessionId => withOperationId(bound(sessionId), idempotencyKey)
  }
  if (port.withRoute !== undefined) {
    const routed = port.withRoute.bind(port)
    wrapped.withRoute = route => withOperationId(routed(route), idempotencyKey)
  }
  return wrapped
}

/** Pass the stable invocation key to optional model and search adapters without mutating the caller's port. */
function providerForOperation(provider: StageProvider | undefined, idempotencyKey: string | undefined): StageProvider | undefined {
  if (provider === undefined || idempotencyKey === undefined) return provider
  const callLLM = provider.callLLM
  const search = provider.search
  const out: StageProvider = {
    ...(provider.caseId === undefined ? {} : { caseId: provider.caseId }),
    ...(callLLM === undefined
      ? {}
      : {
        callLLM: (prompt, opts, signal) => callLLM(prompt, { ...opts, idempotencyKey }, signal),
      }),
    ...(provider.llm === undefined ? {} : { llm: withOperationId(provider.llm, idempotencyKey) }),
    ...(search === undefined
      ? {}
      : { search: (query, opts) => search(query, { ...opts, idempotencyKey }) }),
    ...(provider.writingSkillsForStage === undefined
      ? {}
      : { writingSkillsForStage: provider.writingSkillsForStage.bind(provider) }),
  }
  return out
}

/** 读取取消信号当前状态；独立函数避免 `catch` 继承尝试前的窄化结果。 */
function isSignalAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true
}

/**
 * 阶段输出值的文本化：字符串原样，缺省为空串，其余按两空格缩进序列化。
 * @param value - 主输出键或兜底键上的值。
 * @returns 文本输出。
 */
function outputText(value: unknown): string {
  if (typeof value === 'string') return value
  if (value === undefined) return ''
  return JSON.stringify(value, null, 2)
}

/**
 * 执行单个 stage（含重试循环与 degraded 输出构造），不处理信号回退。
 * 供 runWorkflow 串行路径与并行组共用；state 为调用方持有的共享对象（原地合并）。
 *
 * 主循环与重试、降级、审批门标记剥离和结构化信号共享模块头声明的副作用时序，
 * 保持为单一函数；可独立抽出的只有 {@link outputText} 这类纯字符串构造。
 * @param stage - 待执行阶段。
 * @param state - 本次阶段持有的执行态（串行共享、并行隔离；原地合并）。
 * @param options - 执行配置（handlers/atoms/provider/executor/maxRetries 等）。
 * @returns 阶段输出、重试次数与可选中断信号。
 */
export async function runStageOnce(
  stage: WorkflowStage,
  state: PipelineState,
  options: RunStageOnceOptions,
): Promise<{
  output: string
  retries: number
  degraded?: boolean
  interrupted?: WorkflowInterrupt
  /** Present when a previously started operation has no known completion receipt. */
  outcomeUnknown?: { operationId: string; message: string }
  /** 结构化回退请求（handler 的 `_revision_signals`），未触发时为空数组。 */
  revisionSignals?: RetrySignal[]
}> {
  const handler = stage.atom !== undefined ? options.handlers.lookup(stage.atom) : undefined
  let output = ''
  let retries = 0
  let lastError: unknown
  let revisionSignals: RetrySignal[] = []
  const journal = stage.atom === 'approval-gate' ? undefined : options.operationJournal
  const baseOperationId = journal === undefined ? undefined : options.operationBaseId
  if (journal !== undefined && (
    baseOperationId === undefined || options.runId === undefined || options.manifestId === undefined
  )) {
    throw new WorkflowError('operationJournal 需要同时提供 runId、manifestId 与 operationBaseId')
  }
  const plannedAction = operationPlannedAction(stage)
  const currentInputDigest = operationInputDigest(stage, state)
  let attemptOffset = 0
  if (journal !== undefined && baseOperationId !== undefined) {
    const prior = await journal.lookup(baseOperationId)
    if (prior !== undefined && (prior.plannedAction !== plannedAction || prior.inputDigest !== currentInputDigest)) {
      throw new WorkflowError(
        `operation ${baseOperationId} was recorded for different stage inputs; refusing to replay stale output`,
      )
    }
    if (prior?.status === 'completed') {
      if (prior.stateChanges === undefined) {
        throw new WorkflowError(`completed operation ${prior.operationId} has no recorded state changes`)
      }
      applyStateChanges(state, prior.stateChanges)
      return {
        output: prior.output ?? '',
        retries: prior.retries ?? 0,
        ...(prior.degraded === true ? { degraded: true } : {}),
        ...(prior.revisionSignals === undefined ? {} : { revisionSignals: prior.revisionSignals }),
      }
    }
    if (prior !== undefined) {
      if (options.retryUnknownOperations?.includes(baseOperationId) !== true) {
        return {
          output: '',
          retries: 0,
          outcomeUnknown: {
            operationId: baseOperationId,
            message: `workflow operation ${prior.operationId} is ${prior.status}; verify its external effect before retrying`,
          },
        }
      }
      attemptOffset = prior.attempt + 1
    }
  }

  for (let attempt = 0; attempt <= options.maxRetries; attempt += 1) {
    // `retries` 统一表示「已重试次数」：第 attempt 轮是第 attempt+1 次尝试，
    // 成功、中断与耗尽路径都返回该值，消费方不再区分重试数与尝试数。
    retries = attempt
    // 取消是调用方决定，重试只会把取消拖长：每次尝试前与失败后都先看信号。
    if (isSignalAborted(options.signal)) throw new StageCancelledError(stage.id)
    let operation: WorkflowOperationRecord | undefined
    let before: PipelineState | undefined
    if (journal !== undefined && baseOperationId !== undefined
      && options.runId !== undefined && options.manifestId !== undefined
      && (handler !== undefined || options.executor !== undefined)) {
      before = structuredClone(state)
      const attemptNumber = attemptOffset + attempt
      operation = {
        operationId: `${baseOperationId}:a${String(attemptNumber)}`,
        baseOperationId,
        runId: options.runId,
        manifestId: options.manifestId,
        stageId: stage.id,
        attempt: attemptNumber,
        inputDigest: operationInputDigest(stage, before),
        plannedAction,
        status: 'started',
      }
      await journal.begin(operation)
    }
    const stageProvider = providerForOperation(options.provider, operation?.baseOperationId)
    type ReceiptFailure = {
      status: 'completed' | 'failed'
      baseOperationId: string
      operationId: string
      before: PipelineState
    }
    const finish = async (
      status: 'completed' | 'failed',
      details: Partial<Pick<WorkflowOperationRecord, 'output' | 'degraded' | 'retries' | 'errorDigest' | 'revisionSignals'>> = {},
    ): Promise<ReceiptFailure | undefined> => {
      if (journal === undefined || operation === undefined || before === undefined) return undefined
      try {
        await journal.complete({
          ...operation,
          status,
          ...details,
          ...(status === 'completed' ? { stateChanges: diffState(before, state) } : {}),
        })
        return undefined
      } catch (_receiptFailed) {
        // The operation may already have executed. Returning unknown prevents this
        // catch from turning a storage failure into an implicit adapter retry.
        return {
          status,
          baseOperationId: operation.baseOperationId,
          operationId: operation.operationId,
          before,
        }
      }
    }
    const receiptFailure = (failure: ReceiptFailure) => {
      restoreState(state, failure.before)
      return {
        output: '',
        retries,
        outcomeUnknown: {
          operationId: failure.baseOperationId,
          message: `workflow operation ${failure.operationId} could not persist its ${failure.status} receipt; verify its external effect before retrying`,
        },
      }
    }
    try {
      if (handler) {
        // 已人工批准的审批门：把放行标记注入 handler 执行态，由 ApprovalGateHandler
        // 统一判定放行（与图路径同一契约）；此处不跳过执行。标记只写本次 handler
        // 可见的副本——绝不写入共享 state，否则后续未授权审批门会读到泄漏的标记被静默放行。
        const approvedGate = isApprovalGateHandler(handler) && options.approvalGrants?.includes(stage.id)
        // 阶段静态参数合并进执行态（不污染共享 state，仅本次 handler 可见）。
        const execState = stage.params !== undefined || approvedGate
          ? { ...state, ...stage.params }
          : state
        if (approvedGate) {
          execState[APPROVAL_GRANTED_KEY] = true
        }
        const segment = await handler.execute({
          state: execState,
          ...(stageProvider !== undefined ? { provider: stageProvider } : {}),
          ...(options.signal !== undefined ? { signal: options.signal } : {}),
        })
        // 审批门在 handler 内取得现场放行时返回同一放行标记；它只表达本次决定，
        // 因此与预批准一样在这里剥离，绝不写入共享 state。
        const grantedByHandler = isApprovalGateHandler(handler) && segment[APPROVAL_GRANTED_KEY] === true
        // 降级诊断是阶段局部契约：剥离后不写入共享 state，避免上一轮错误残留；
        // 终态失败直接产出可读原因，临时失败（LLM/检索）按 maxRetries 重试。
        const diagnostic = segment[DEGRADED_ERROR_KEY]
        const retryable = segment[DEGRADED_RETRYABLE_KEY] === true
        revisionSignals = parseRetrySignals(segment[REVISION_SIGNALS_KEY])
        const delta: PipelineState = { ...segment }
        Reflect.deleteProperty(delta, DEGRADED_ERROR_KEY)
        Reflect.deleteProperty(delta, DEGRADED_RETRYABLE_KEY)
        Reflect.deleteProperty(delta, REVISION_SIGNALS_KEY)
        Reflect.deleteProperty(delta, APPROVAL_GRANTED_KEY)
        // 主输出键 = atom.outputSchema[0]（对齐 Mady 约定，文本/JSON 均可）；兜底按 stage.id 引用。
        const mainKey = stage.atom !== undefined ? options.atoms.lookup(stage.atom)?.outputSchema[0] : undefined
        const raw = mainKey !== undefined ? delta[mainKey] : undefined
        if (options.isolateMainKey === true && mainKey !== undefined) {
          Reflect.deleteProperty(delta, mainKey)
        }
        Object.assign(state, delta)
        if (typeof diagnostic === 'string' && diagnostic.trim().length > 0) {
          const message = diagnostic.trim()
          if (retryable && attempt < options.maxRetries) {
            const failedReceipt = await finish('failed', { retries: attempt, errorDigest: digestText(message) })
            if (failedReceipt !== undefined) return receiptFailure(failedReceipt)
            lastError = new Error(message)
            revisionSignals = []
            continue
          }
          output = `[WORKFLOW_DEGRADED] ${message}`
          state[stage.id] = output
          const failedReceipt = await finish('completed', { output, retries: attempt, degraded: true })
          if (failedReceipt !== undefined) return receiptFailure(failedReceipt)
          return { output, retries: attempt, degraded: true }
        }
        output = outputText(raw)
        if (output.trim().length === 0) {
          output = outputText(state[stage.id])
        }
        // 审批门放行后无实质输出：占位避免被标记 degraded（语义 = 已人工批准）。
        // 预批准与 handler 内现场放行共享这一占位。
        if ((approvedGate || grantedByHandler) && output.trim().length === 0) {
          output = APPROVAL_GRANTED_OUTPUT
        }
        state[stage.id] = output
        // 结构化缺口信号本身就是阶段产出：它不依赖文本输出，不能被「空输出」的
        // 内部重试吞掉（否则 handler 会原地再跑一次并丢掉信号）。
        if (revisionSignals.length > 0) {
          const degraded = output.trim().length === 0 || output.startsWith('[WORKFLOW_DEGRADED]')
          const recorded = await finish('completed', {
            output,
            retries: attempt,
            revisionSignals,
            ...(degraded ? { degraded: true } : {}),
          })
          if (recorded !== undefined) return receiptFailure(recorded)
          return { output, retries: attempt, revisionSignals, ...(degraded ? { degraded: true } : {}) }
        }
      } else if (options.executor) {
        output = await options.executor(
          stage,
          options.ctx,
          state,
          options.signal,
          operation === undefined
            ? undefined
            : {
              operationId: operation.operationId,
              baseOperationId: operation.baseOperationId,
              idempotencyKey: operation.baseOperationId,
            },
        )
        // 阶段输出一律落到 state[stage.id]（与图适配器同一约定）：后续阶段的 executor
        // 按 stage.consumes 从这里取上游产出。
        state[stage.id] = output
      }
      if (output.trim().length > 0) {
        const degraded = output.startsWith('[WORKFLOW_DEGRADED]')
        const failedReceipt = await finish('completed', { output, retries: attempt, ...(degraded ? { degraded: true } : {}) })
        if (failedReceipt !== undefined) return receiptFailure(failedReceipt)
        break
      }
      // 保留前一次可重试失败的真实原因；空输出本身不是更有价值的诊断。
      lastError ??= new Error('阶段执行未产生输出')
      if (attempt < options.maxRetries) {
        const failedReceipt = await finish('failed', { retries: attempt, errorDigest: digestText('阶段执行未产生输出') })
        if (failedReceipt !== undefined) return receiptFailure(failedReceipt)
      } else {
        const failedReceipt = await finish('completed', { output: '', retries: attempt, degraded: true })
        if (failedReceipt !== undefined) return receiptFailure(failedReceipt)
      }
    } catch (err) {
      // 调用方取消：立即中止，不重试也不产出降级结果。executor 可能以任意错误
      // （如 AbortError）结束，信号已中止时统一转成取消，避免被当作可重试失败。
      const errorDigest = digestText(err instanceof Error ? err.message : String(err))
      if (isStageCancelledError(err)) {
        const failedReceipt = await finish('failed', { retries: attempt, errorDigest })
        if (failedReceipt !== undefined) return receiptFailure(failedReceipt)
        throw err
      }
      if (isSignalAborted(options.signal)) {
        const failedReceipt = await finish('failed', { retries: attempt, errorDigest })
        if (failedReceipt !== undefined) return receiptFailure(failedReceipt)
        throw new StageCancelledError(stage.id)
      }
      if (isInterruptStageError(err)) {
        const failedReceipt = await finish('failed', { retries: attempt, errorDigest })
        if (failedReceipt !== undefined) return receiptFailure(failedReceipt)
        return { output: '', retries: attempt, interrupted: { stageId: stage.id, message: err.message, data: err.data } }
      }
      // 配置类错误（fail-loud LLM stub 的 setup_required）向上传播，不重试不降级。
      if (err instanceof Error && (err as { code?: unknown }).code === 'setup_required') {
        const failedReceipt = await finish('failed', { retries: attempt, errorDigest })
        if (failedReceipt !== undefined) return receiptFailure(failedReceipt)
        throw err
      }
      lastError = err
      if (attempt >= options.maxRetries) {
        const detail = err instanceof Error ? err.message : typeof err === 'string' ? err : JSON.stringify(err)
        output = `[WORKFLOW_DEGRADED] ${stage.id}: ${detail}`
        const failedReceipt = await finish('completed', { output, retries: attempt, degraded: true })
        if (failedReceipt !== undefined) return receiptFailure(failedReceipt)
        break
      }
      const failedReceipt = await finish('failed', { retries: attempt, errorDigest })
      if (failedReceipt !== undefined) return receiptFailure(failedReceipt)
    }
  }

  if (
    output.trim().length === 0 &&
    lastError !== undefined &&
    !(lastError instanceof Error && lastError.message === '阶段执行未产生输出')
  ) {
    // 保留错误信息到输出，便于诊断；仍标记 degraded。
    const detail = lastError instanceof Error ? lastError.message : typeof lastError === 'string' ? lastError : JSON.stringify(lastError)
    output = `[WORKFLOW_DEGRADED] ${stage.id}: ${detail}`
  }
  // 有结构化信号的路径在上面提前返回；这里只剩无信号的终结结果。
  return {
    output,
    retries,
    ...(output.trim().length === 0 || output.startsWith('[WORKFLOW_DEGRADED]') ? { degraded: true } : {}),
  }
}
