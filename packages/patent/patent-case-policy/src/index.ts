/**
 * Managed patent-case request and tool policy. The service binds Agent Sessions
 * to managed matters, evaluates current immutable case restrictions before
 * model and network actions, and rejects tools that can bypass case storage.
 * @module @deepseek-ai/dsh-patent-case-policy
 */

import { dirname, isAbsolute, relative, resolve } from 'node:path'
import { Service, type Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { brandString } from '@deepseek-ai/dsh-brand'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type PatentCase from '@deepseek-ai/dsh-patent-case'
import { createCaseHostWriter } from '@deepseek-ai/dsh-patent-case/host'
import { APPLICATION_CASE_CAPABILITIES } from '@deepseek-ai/dsh-patent-core'
import type {
  MatterId,
  OperationId,
  PatentCaseProjection,
  ResourceId,
  RestrictionEvaluation,
  RestrictionRequest,
} from '@deepseek-ai/dsh-patent-case'
import { evaluateRestrictions, PatentCaseProtocolError } from '@deepseek-ai/dsh-patent-case/protocol'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import { TOOL_ABORTED, type PostToolDecision, type PreToolDecision, type ToolExecution, type ToolExecutionResult, type ToolGuardDenial } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-working-directory'
import { createPolicyPorts } from './adapters.ts'
import { buildManagedToolAdmission, resolveManagedBaseRevisions } from './managed-targets.ts'
import type {
  PolicyAgent,
  PolicyCallId,
  PolicyModelDenial,
  PolicyModelRequest,
  PolicyPathTarget,
  PolicyPorts,
} from './ports.ts'
import type {
  BindSessionRequest,
  Config,
  OperationAdmissionInput,
  OperationAdmissionRequest,
  ManagedToolBaseRevision,
  ManagedToolDeclaration,
  ManagedToolDeclarationView,
  ManagedToolOperationRequest,
  ManagedToolExecution,
  ManagedToolParsedRequest,
  ResolvedManagedToolOperation,
  ManagedToolDerivedResource,
  SessionCaseBinding,
  SessionCaseBindingState,
} from './types.ts'

export type * from './ports.ts'

export type {
  BindSessionRequest,
  Config,
  OperationAdmissionInput,
  OperationAdmissionRequest,
  ManagedToolBaseRevision,
  ManagedToolBaseRevisionMode,
  ManagedToolCaseAccess,
  ManagedToolCategory,
  ManagedToolDeclaration,
  ManagedToolDeclarationInput,
  ManagedToolDeclarationView,
  ManagedToolNewResource,
  ManagedToolDerivedResource,
  ManagedToolOperationFields,
  ManagedToolOperationRequest,
  ManagedToolParsedRequest,
  ManagedToolExecution,
  ResolvedManagedToolOperation,
  SessionCaseBinding,
  SessionCaseBindingState,
  SessionExternalChange,
} from './types.ts'

const MATTER_ID = /^matter_[0-9a-f]{32}$/u
const encoder = new TextEncoder()
const APPLICATION_CASE_READ_OPTIONS = { capabilities: [...APPLICATION_CASE_CAPABILITIES] }

interface ResolvedConfig {
  readonly workspaces: readonly string[]
  readonly localProviders: readonly string[]
}

interface PendingTool {
  readonly legacyWorkspace?: string
  readonly externalChange?: {
    readonly callId: PolicyCallId
    readonly tool: string
    readonly paths: readonly string[]
  }
}

interface ExtractedFileTargets {
  readonly mode: 'read' | 'write'
  readonly paths: readonly string[]
}

interface ParsedBinding {
  readonly workspaceRoot: string
  readonly matterId: MatterId
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Managed patent-case Session, model-request, and tool-execution policy. */
    patentCasePolicy: PatentCasePolicyService
  }
}

/**
 * Host policy for managed patent cases. Binding is explicit or derived from a
 * uniquely identified materialized case file; unbound Sessions keep legacy
 * behavior. A bound Session is treated conservatively as carrying the whole
 * matter because ordinary conversation can quote any case resource.
 */
export class PatentCasePolicyService extends Service {
  /** Loader schema for configured managed workspaces and local model routes. */
  static Config: z<Config> = z.object({
    workspaces: z.array(z.string()).default([]),
    localProviders: z.array(z.string()).default([]),
  })

  static inject = ['tools', 'fs', 'llm']

  private readonly config: ResolvedConfig
  private readonly ports: PolicyPorts
  private readonly pending = new WeakMap<object, PendingTool>()
  private readonly declarations = new Map<string, ManagedToolDeclaration>()
  private readonly sessionLocks = new Map<string, Promise<void>>()

  constructor(ctx: Context, config: Config) {
    super(ctx, 'patentCasePolicy')
    this.config = resolveConfig(config)
    this.ports = createPolicyPorts(ctx)
    this.ports.modelAdmission.register(request => this.admitModelRequest(request))
    ctx.on('tools/pre-execute', (exec, next) => this.preExecute(exec, next), { prepend: true })
    ctx.tools.guard(exec => this.guardTool(exec))
    ctx.on('tools/execute', async (exec, next) => {
      const pending = this.pending.get(exec)
      /* v8 ignore next 3 -- the monotonic guard above rejects an uninspected call before this wrapper. */
      if (pending === undefined) {
        throw new PatentCaseProtocolError('POLICY_DENIED', '工具调用未通过受管案件执行检查')
      }
      if (pending.legacyWorkspace === undefined) return next()
      return createCaseHostWriter(this.requirePatentCase())
        .withLegacyWorkspaceWrite(pending.legacyWorkspace, () => next())
    })
    ctx.on('tools/post-execute', (exec, result, next) => this.postExecute(exec, result, next), { prepend: true })
  }

  /**
   * Bind one Session to an anchored managed matter. A Session accepts at most
   * one binding; repeating the same binding is idempotent and conflicting
   * rebinding is refused.
   * @param agent - Agent whose Session receives the binding.
   * @param request - Configured workspace and anchored matter identity.
   * @returns the durable binding now governing the Session.
   */
  async bindSession(agent: PolicyAgent, request: BindSessionRequest): Promise<SessionCaseBinding> {
    const workspaceRoot = this.configuredWorkspace(request.workspaceRoot)
    if (!MATTER_ID.test(request.matterId)) {
      throw new PatentCaseProtocolError('RECORD_INVALID', '受管案件绑定缺少有效的案件 ID')
    }
    const patentCase = this.requirePatentCase()
    const matters = await patentCase.listAuthorizedCases(workspaceRoot)
    if (!matters.includes(request.matterId)) {
      throw new PatentCaseProtocolError('CASE_NOT_ADOPTED', '该案件尚未在本机工作目录中接管，不能绑定会话')
    }
    await patentCase.readCaseProjection(workspaceRoot, request.matterId, APPLICATION_CASE_READ_OPTIONS)
    return this.withSessionLock(agent.session.id, async () => {
      const state = await this.effectiveBindingState(agent.session)
      if (state.kind === 'invalid') {
        throw new PatentCaseProtocolError('POLICY_DENIED', state.reason)
      }
      if (state.kind === 'bound') {
        if (state.binding.workspaceRoot === workspaceRoot && state.binding.matterId === request.matterId) {
          return state.binding
        }
        throw new PatentCaseProtocolError('POLICY_DENIED', '会话已绑定其他受管案件；请使用新的清洁会话')
      }
      return this.appendBinding(agent.session, workspaceRoot, request.matterId)
    })
  }

  /**
   * Read the durable binding state of one Session without creating a binding.
   * @param session - Session whose log is inspected.
   * @returns unbound, one valid binding, or a fail-closed invalid state.
   */
  async readSessionBinding(session: Session): Promise<SessionCaseBindingState> {
    let found: ParsedBinding | undefined
    for (const event of await session.readEvents()) {
      if (event.type !== 'patent-case/session-binding') continue
      const parsed = parseBinding(event.data)
      if (parsed === undefined) return { kind: 'invalid', reason: '会话中的受管案件绑定记录无效' }
      if (!this.managedWorkspaces().includes(resolve(parsed.workspaceRoot))) {
        return { kind: 'invalid', reason: '会话绑定的工作目录已不在受管配置中' }
      }
      if (found !== undefined
        && (found.workspaceRoot !== parsed.workspaceRoot || found.matterId !== parsed.matterId)) {
        return { kind: 'invalid', reason: '同一会话包含多个不同的受管案件绑定' }
      }
      found = parsed
    }
    if (found === undefined) return { kind: 'unbound' }
    return {
      kind: 'bound',
      binding: Object.freeze({
        schemaVersion: 1,
        workspaceRoot: found.workspaceRoot,
        matterId: found.matterId,
      }),
    }
  }

  /**
   * Resolve the binding governing a Session, inheriting a live parent's binding
   * for delegated subagent Sessions so a bound matter's restrictions cannot be
   * bypassed by spawning a fresh child Session.
   */
  private async effectiveBindingState(session: Session): Promise<SessionCaseBindingState> {
    const visited = new Set<string>()
    let current: Session | undefined = session
    while (current !== undefined) {
      const currentId = String(current.header.id)
      if (visited.has(currentId)) {
        return { kind: 'invalid', reason: '会话父子链存在循环，无法核验受管案件绑定' }
      }
      visited.add(currentId)
      const state = await this.readSessionBinding(current)
      if (state.kind !== 'unbound') return state
      const parentId: SessionId | undefined = current.header.parentSession
      if (parentId === undefined) return state
      current = this.ports.agents.sessionOf(parentId)
    }
    return { kind: 'unbound' }
  }

  /**
   * Authorize one governed action requested by an adapted patent tool.
   * The OperationContext must have been minted by the mounted `ctx.patentCase`
   * service and match the matter's current restriction generation.
   * @param input - Minted operation, configured workspace, and exact action attributes.
   * @returns the allowed restriction evaluation.
   */
  async assertOperationAllowed(input: OperationAdmissionInput): Promise<RestrictionEvaluation> {
    const workspaceRoot = this.configuredWorkspace(input.workspaceRoot)
    const patentCase = this.requirePatentCase()
    await patentCase.readOperationResult(input.context)
    const projection = await patentCase.readCaseProjection(
      workspaceRoot,
      input.context.matterId,
      APPLICATION_CASE_READ_OPTIONS,
    )
    if (projection.restrictionGeneration !== input.context.restrictionGeneration) {
      throw new PatentCaseProtocolError('RESTRICTION_CHANGED', '案件限制已变化，请基于当前版本重新开始操作')
    }
    const evaluation = evaluateRestrictions(projection, restrictionRequest(input.request, projection))
    if (evaluation.status !== 'allowed') {
      throw new PatentCaseProtocolError('POLICY_DENIED', evaluationMessage(evaluation))
    }
    return evaluation
  }

  /**
   * Resolve a bound Session and build the deterministic managed operation for
   * one adapted tool call. An unbound Session whose workspace tool names an
   * adopted Matter is bound to that uniquely located Matter; a legacy case id
   * or an unbound caller without a managed target returns `undefined`.
   * @param exec - Current tool execution carrying trusted Agent and cancellation.
   * @param request - Trusted tool action, replay request, optional case id, and target domain type.
   * @returns The operation request and exact restriction dimensions, or undefined for legacy execution.
   */
  async resolveManagedToolOperation(
    exec: ManagedToolExecution,
    request: ManagedToolOperationRequest,
  ): Promise<ResolvedManagedToolOperation | undefined> {
    exec.signal.throwIfAborted()
    if (exec.agent === undefined) return undefined
    const binding = await this.managedToolBinding(exec.agent, request.caseId)
    if (binding === undefined) return undefined
    if (request.caseId !== undefined && request.caseId !== String(binding.matterId)) {
      throw new PatentCaseProtocolError('POLICY_DENIED', '工具指定的案件与会话已绑定的受管案件不一致')
    }
    const patentCase = this.requirePatentCase()
    const projection = await patentCase.readCaseProjection(
      binding.workspaceRoot,
      binding.matterId,
      APPLICATION_CASE_READ_OPTIONS,
    )
    exec.signal.throwIfAborted()
    if (request.caseLevel === true
      && (request.baseRevisions !== undefined
        || request.targetDomainType !== undefined
        || (request.newResources !== undefined && request.newResources.length > 0))) {
      throw new PatentCaseProtocolError(
        'RECORD_INVALID',
        '案件级受管操作不能同时声明资源基准、目标资源类型或新资源',
      )
    }
    const seed = patentCase.digestContent(encoder.encode(patentCase.canonicalize({
      kind: 'patent-case.managed-tool',
      sessionId: exec.agent.session.id,
      tool: exec.name,
      callId: exec.callId,
      matterId: binding.matterId,
      ...(request.operationKey === undefined ? {} : { operationKey: request.operationKey }),
    })))
    const operationId = brandString<OperationId>(`operation_${seed.slice('sha256:'.length, 'sha256:'.length + 32)}`)
    const newResources: ManagedToolDerivedResource[] = (request.newResources ?? []).map((item, index) => {
      if (item.domainType.trim().length === 0) {
        throw new PatentCaseProtocolError('RECORD_INVALID', '受管工具请求的新资源类型不能为空')
      }
      if (request.targetDomainType !== undefined && request.targetDomainType !== item.domainType) {
        throw new PatentCaseProtocolError('RECORD_INVALID', '受管工具请求的新资源类型与目标资源类型不一致')
      }
      const derived = patentCase.digestContent(encoder.encode(patentCase.canonicalize({
        kind: 'patent-case.managed-tool.new-resource',
        operationId,
        index,
        domainType: item.domainType,
      })))
      return {
        resourceId: brandString<ResourceId>(`resource_${derived.slice('sha256:'.length, 'sha256:'.length + 32)}`),
        domainType: item.domainType,
      }
    })
    let resolvedBases: ManagedToolBaseRevision[] = []
    if (request.caseLevel === true) {
      resolvedBases = []
    } else if (request.baseRevisions !== undefined || request.targetDomainType !== undefined) {
      resolvedBases = await resolveManagedBaseRevisions({
        patentCase,
        workspaceRoot: binding.workspaceRoot,
        matterId: binding.matterId,
        projection,
        ...(request.targetDomainType === undefined ? {} : { targetDomainType: request.targetDomainType }),
        ...(request.baseRevisions === undefined ? {} : { baseRevisions: request.baseRevisions }),
      })
    } else if (newResources.length === 0) {
      resolvedBases = await resolveManagedBaseRevisions({
        patentCase,
        workspaceRoot: binding.workspaceRoot,
        matterId: binding.matterId,
        projection,
      })
    }
    const baseRevisions = resolvedBases.concat(newResources.map(item => ({ resourceId: item.resourceId, revisionId: null })))
    exec.signal.throwIfAborted()
    const { requestDigest, admission } = buildManagedToolAdmission(patentCase, request, baseRevisions, projection.restrictionGeneration)
    return {
      workspaceRoot: binding.workspaceRoot,
      operation: {
        operationId,
        requestDigest,
        matterId: binding.matterId,
        projectId: null,
        baseRevisions,
        restrictionGeneration: projection.restrictionGeneration,
        action: request.action,
      },
      admission,
      newResources,
    }
  }

  /**
   * Resolve the bound managed case for one adapted tool call without starting an operation.
   * @param exec - Current tool execution carrying the trusted Agent and cancellation.
   * @param caseId - Optional case id supplied by the tool for binding checks.
   * @returns The bound or newly adopted session binding, or `undefined` for a legacy call.
   */
  async resolveManagedToolBinding(
    exec: ManagedToolExecution,
    caseId?: string,
  ): Promise<SessionCaseBinding | undefined> {
    exec.signal.throwIfAborted()
    if (exec.agent === undefined) return undefined
    const binding = await this.managedToolBinding(exec.agent, caseId)
    if (binding === undefined) return undefined
    if (caseId !== undefined && caseId !== String(binding.matterId)) {
      throw new PatentCaseProtocolError('POLICY_DENIED', '工具指定的案件与会话已绑定的受管案件不一致')
    }
    return binding
  }

  /**
   * Register one owner-declared managed-tool admission record. The declaration
   * is indexed by exact tool name at registration time; no call-time scanning
   * or wildcard matching occurs.
   * @param declaration - Owner, category, case access, resource limits, and parser.
   * @returns Idempotent disposer removing exactly this declaration.
   */
  registerManagedToolDeclaration(declaration: ManagedToolDeclaration): () => void {
    validateManagedToolDeclaration(declaration)
    if (this.declarations.has(declaration.name)) {
      throw new HarnessError(`tool ${declaration.name} is already registered in a managed tool category`, 'INVALID_ARGS')
    }
    if (this.ports.tools.accessOf(declaration.name) !== undefined) {
      throw new HarnessError(`built-in tool ${declaration.name} cannot be registered in a managed tool category`, 'INVALID_ARGS')
    }
    this.declarations.set(declaration.name, declaration)
    let active = true
    return () => {
      if (!active) return
      active = false
      this.declarations.delete(declaration.name)
    }
  }

  /**
   * Read the serializable view of every live managed-tool declaration.
   * @returns Declarations sorted by exact tool name.
   */
  readManagedToolDeclarations(): readonly ManagedToolDeclarationView[] {
    return [...this.declarations.values()]
      .sort((left, right) => left.name.localeCompare(right.name))
      .map(declaration => ({
        name: declaration.name,
        owner: declaration.owner,
        category: declaration.category,
        caseAccess: declaration.caseAccess,
        ...(declaration.resourceDomain === undefined ? {} : { resourceDomain: declaration.resourceDomain }),
        baseRevisionMode: declaration.baseRevisionMode,
        requestParser: declaration.parseRequest !== undefined,
        ...(declaration.denyReason === undefined ? {} : { denyReason: declaration.denyReason }),
      }))
  }

  private async preExecute(exec: ToolExecution, next: () => Promise<PreToolDecision>): Promise<PreToolDecision> {
    const decision = await this.classifyTool(exec)
    if (decision !== undefined) return decision
    const legacyWorkspace = await this.legacyWorkspaceFor(exec)
    const externalChange = await this.externalChangeOf(exec)
    this.pending.set(exec, {
      ...(legacyWorkspace === undefined ? {} : { legacyWorkspace }),
      ...(externalChange === undefined ? {} : { externalChange }),
    })
    return next()
  }

  private guardTool(exec: Readonly<ToolExecution>): ToolGuardDenial | undefined {
    /* v8 ignore next 7 -- prepended pre-execute always establishes this entry before the guard runs. */
    return this.pending.has(exec)
      ? undefined
      : {
        reason: '工具调用未经受管案件执行检查，已拒绝执行',
        info: { name: 'PatentCaseProtocolError', code: 'POLICY_DENIED' },
      }
  }

  private async postExecute(
    exec: ToolExecution,
    result: ToolExecutionResult,
    next: () => Promise<PostToolDecision>,
  ): Promise<PostToolDecision> {
    let decision: PostToolDecision
    try {
      decision = await next()
    } catch (error: unknown) {
      this.recordExternalChange(exec, result)
      throw error
    }
    return this.recordExternalChange(exec, result) ?? decision
  }

  private recordExternalChange(exec: ToolExecution, result: ToolExecutionResult): PostToolDecision | undefined {
    const change = this.pending.get(exec)?.externalChange
    if (change === undefined || exec.agent === undefined || !mayHaveChangedWorkspaceFiles(result)) return undefined
    try {
      exec.agent.session.append('patent-case/external-change', {
        schemaVersion: 1,
        callId: change.callId,
        tool: change.tool,
        paths: [...change.paths],
      })
      return undefined
    } catch (error: unknown) {
      /* v8 ignore start -- disposed Session logs are the only expected append failure after dispatch. */
      const detail = error instanceof Error ? error.message : '会话无法写入登记记录'
      return {
        kind: 'block',
        feedback: [{
          type: 'text',
          text: `文件已可能被修改，但无法登记为案件外部变更：${detail}。请停止后续正式提交并检查该文件。`,
        }],
        info: { name: 'PatentCaseProtocolError', code: 'POLICY_DENIED' },
      }
      /* v8 ignore stop */
    }
  }

  private async classifyTool(exec: ToolExecution): Promise<PreToolDecision | undefined> {
    try {
      const declaration = this.declarations.get(exec.name)
      const access = exec.definition?.access
      if (declaration !== undefined && access !== undefined) {
        return deny('POLICY_DENIED', `工具 ${exec.name} 的受管声明与访问类别 ${access} 冲突`)
      }
      const state = exec.agent === undefined
        ? ({ kind: 'unbound' } as const)
        : await this.effectiveBindingState(exec.agent.session)
      if (state.kind === 'invalid') return deny('POLICY_DENIED', state.reason)
      if (access === 'interactive') return undefined
      if (access === 'file') return await this.classifyFileTool(exec, state)
      if (access === 'network') return await this.classifyNetworkTool(exec, state)
      if (declaration !== undefined) return await this.classifyDeclaredTool(exec, state, declaration)
      if (state.kind === 'bound') {
        return deny('TOOL_NOT_ADAPTED', `工具 ${exec.name} 尚未声明受管准入类别，已拒绝执行；请改用受管专利工具或新的清洁会话`)
      }
      if (exec.agent !== undefined && await this.sessionTouchesManagedWorkspace(exec.agent.session)) {
        return deny('TOOL_NOT_ADAPTED', `工具 ${exec.name} 未声明受管准入类别，当前会话所在工作目录包含受管案件，已拒绝执行`)
      }
      return undefined
    } catch (error: unknown) {
      return deny(errorCode(error), error instanceof Error ? error.message : '无法核验受管案件执行条件')
    }
  }

  private async classifyDeclaredTool(
    exec: ToolExecution,
    state: SessionCaseBindingState,
    declaration: ManagedToolDeclaration,
  ): Promise<PreToolDecision | undefined> {
    if (declaration.category === 'explicit-deny') {
      if (state.kind === 'bound'
        || (exec.agent !== undefined && await this.sessionTouchesManagedWorkspace(exec.agent.session))) {
        return deny('TOOL_NOT_ADAPTED', `工具 ${exec.name} 已在受管声明中明确拒绝：${declaration.denyReason}`)
      }
      return undefined
    }
    if (declaration.category === 'pure-compute' || declaration.category === 'coordination') return undefined
    if (declaration.parseRequest === undefined) return undefined
    let parsed: ManagedToolParsedRequest | undefined
    try {
      parsed = declaration.parseRequest(exec.arguments)
    } catch (error: unknown) {
      const reason = error instanceof Error ? error.message : '未知原因'
      return deny('POLICY_DENIED', `工具 ${exec.name} 的受管声明无法解析本次参数：${reason}`)
    }
    if (parsed === undefined) {
      return deny('POLICY_DENIED', `工具 ${exec.name} 的受管声明无法解析本次参数`)
    }
    if (declaration.category === 'read-only') {
      if (parsed.kind !== 'case-restriction') {
        return deny('POLICY_DENIED', `工具 ${exec.name} 的只读声明与实际请求解析不符`)
      }
      if (state.kind !== 'bound') {
        if (exec.agent !== undefined && await this.sessionTouchesManagedWorkspace(exec.agent.session)) {
          return deny('CASE_NOT_ADOPTED', `受管工作目录中的只读工具 ${exec.name} 需要先绑定案件，才能核对访问限制`)
        }
        return undefined
      }
      const evaluation = await this.evaluateSessionRequest(state.binding, {
        action: parsed.action,
        ...(parsed.purposes === undefined ? {} : { purposes: parsed.purposes }),
        ...(parsed.recipients === undefined ? {} : { recipients: parsed.recipients }),
      })
      if (evaluation.status !== 'allowed') return deny('POLICY_DENIED', evaluationMessage(evaluation))
      return undefined
    }
    if (parsed.kind !== 'managed-operation') {
      return deny('POLICY_DENIED', `工具 ${exec.name} 的受管写入声明与实际请求解析不符`)
    }
    const mismatch = managedOperationDeclarationMismatch(declaration, parsed)
    if (mismatch !== undefined) {
      return deny('POLICY_DENIED', `工具 ${exec.name} 的声明与请求解析不一致：${mismatch}`)
    }
    return await this.classifyAdaptedTool(exec, state, parsed.caseId)
  }

  private async classifyFileTool(
    exec: ToolExecution,
    state: SessionCaseBindingState,
  ): Promise<PreToolDecision | undefined> {
    const extracted = extractFileTargets(this.ports.patch, exec.name, exec.arguments)
    if (extracted === undefined) {
      if (state.kind === 'bound'
        || (exec.agent !== undefined && await this.sessionTouchesManagedWorkspace(exec.agent.session))) {
        return deny('POLICY_DENIED', `工具 ${exec.name} 的目标无法核验，已拒绝执行`)
      }
      return undefined
    }
    const files = this.ports.fs
    const cwd = this.workingDirectory(exec)
    const targets: PolicyPathTarget[] = []
    for (const path of extracted.paths) {
      targets.push(await files.resolve(path, {
        ...cwd === undefined ? {} : { cwd },
        signal: exec.signal,
      }))
    }

    const workspaceTargets = new Map<string, PolicyPathTarget[]>()
    for (const target of targets) {
      const containing: string[] = []
      for (const workspace of this.managedWorkspaces()) {
        const root = await files.resolve(workspace)
        if (!files.contains(root, target)) continue
        containing.push(workspace)
      }
      if (containing.length > 1) {
        return deny('WORKSPACE_CONFLICT', '目标同时落在多个受管工作目录中，请调整配置后重试')
      }
      const workspace = containing[0]
      if (workspace === undefined) continue
      const packageRoot = await files.resolve('_patent-case', { cwd: workspace })
      if (files.contains(packageRoot, target)) {
        return deny('TOOL_NOT_ADAPTED', '普通文件工具不得读写案件包内部数据；请使用受管案件工具')
      }
      const group = workspaceTargets.get(workspace) ?? []
      group.push(target)
      workspaceTargets.set(workspace, group)
    }
    if (workspaceTargets.size === 0) return undefined
    if (workspaceTargets.size > 1) {
      return deny('WORKSPACE_CONFLICT', '一次工具调用不能同时修改多个受管工作目录')
    }
    const [entry] = workspaceTargets.entries()
    /* v8 ignore next -- a populated Map always yields its first entry. */
    if (entry === undefined) return undefined
    const [workspace, group] = entry
    if (state.kind === 'bound' && state.binding.workspaceRoot !== workspace) {
      return deny('WORKSPACE_CONFLICT', '当前会话绑定另一受管案件，不能访问此工作目录内的案件文件')
    }

    const patentCase = this.ctx.get('patentCase')
    if (patentCase === undefined) {
      return deny('SERVICE_UNAVAILABLE', '未挂载 patentCase 服务，拒绝访问已配置的受管工作目录')
    }
    const matters = await patentCase.listAuthorizedCases(workspace)
    if (matters.length === 0) {
      if (extracted.mode === 'write' && await patentCase.readWorkspaceMode(workspace) !== 'legacy') {
        return deny('CASE_NOT_ADOPTED', '该工作目录已进入受管模式；请先接管案件，再通过受管入口修改文件')
      }
      return undefined
    }
    if (state.kind === 'unbound' && exec.agent !== undefined) {
      const agent = exec.agent
      const matching = await this.matchingMatters(patentCase, workspace, matters, group, exec.signal)
      if (matching.length !== 1) {
        return deny('CASE_NOT_ADOPTED', '无法唯一确定目标所属的受管案件；请先选择案件，或使用新的清洁会话')
      }
      const matterId = matching[0]
      /* v8 ignore next -- the preceding length check guarantees one unique matter. */
      if (matterId === undefined) {
        return deny('CASE_NOT_ADOPTED', '无法唯一确定目标所属的受管案件；请先选择案件')
      }
      await this.withSessionLock(agent.session.id, async () => {
        const current = await this.readSessionBinding(agent.session)
        if (current.kind === 'unbound') this.appendBinding(agent.session, workspace, matterId)
      })
    }
    return undefined
  }

  private async classifyNetworkTool(
    exec: ToolExecution,
    state: SessionCaseBindingState,
  ): Promise<PreToolDecision | undefined> {
    if (state.kind !== 'bound') return undefined
    const request = networkRestrictionRequest(exec.name, exec.arguments)
    if (request === undefined) {
      return deny('POLICY_DENIED', `工具 ${exec.name} 的网络目标无法核验，已拒绝执行`)
    }
    const evaluation = await this.evaluateSessionRequest(state.binding, request)
    if (evaluation.status !== 'allowed') {
      return deny('POLICY_DENIED', evaluationMessage(evaluation))
    }
    return undefined
  }

  private async classifyAdaptedTool(
    exec: ToolExecution,
    state: SessionCaseBindingState,
    caseId?: string,
  ): Promise<PreToolDecision | undefined> {
    if (state.kind === 'bound' || exec.agent === undefined) return undefined
    const sessionWorkspaces = await this.sessionWorkspaces(exec.agent.session)
    if (sessionWorkspaces.length === 0) return undefined
    const patentCase = this.ctx.get('patentCase')
    if (patentCase === undefined) {
      return deny('SERVICE_UNAVAILABLE', '未挂载 patentCase 服务，无法核验受管工作目录中的适配工具调用')
    }
    let managedMode = false
    for (const workspace of sessionWorkspaces) {
      if (await patentCase.readWorkspaceMode(workspace) !== 'legacy') {
        managedMode = true
        break
      }
    }
    if (!managedMode) return undefined
    const candidate = caseId ?? managedCaseIdArgument(exec.arguments)
    if (candidate === undefined || !MATTER_ID.test(candidate)) {
      return deny('CASE_NOT_ADOPTED', '受管工作目录中的适配工具调用必须提供已接管的 MatterId')
    }
    const matterId = brandString<MatterId>(candidate)
    for (const workspace of this.managedWorkspaces()) {
      if ((await patentCase.listAuthorizedCases(workspace)).includes(matterId)) return undefined
    }
    return deny('CASE_NOT_ADOPTED', '工具指定的案件尚未在本机工作目录中接管')
  }

  private async legacyWorkspaceFor(exec: ToolExecution): Promise<string | undefined> {
    if (exec.agent === undefined) return undefined
    const isWriteFile = exec.definition?.access === 'file'
      && extractFileTargets(this.ports.patch, exec.name, exec.arguments)?.mode === 'write'
    const managedWrite = this.declarations.get(exec.name)?.category === 'managed-write'
    if (!isWriteFile && !managedWrite) return undefined
    if ((await this.effectiveBindingState(exec.agent.session)).kind !== 'unbound') return undefined
    const patentCase = this.ctx.get('patentCase')
    if (patentCase === undefined) return undefined
    for (const workspace of await this.sessionWorkspaces(exec.agent.session)) {
      if (await patentCase.readWorkspaceMode(workspace) === 'legacy') return workspace
    }
    return undefined
  }

  private async externalChangeOf(exec: ToolExecution): Promise<PendingTool['externalChange']> {
    if (exec.definition?.access !== 'file' || exec.agent === undefined) return undefined
    if ((await this.effectiveBindingState(exec.agent.session)).kind !== 'bound') return undefined
    const extracted = extractFileTargets(this.ports.patch, exec.name, exec.arguments)
    /* v8 ignore next -- pre-execute admits only file write targets it already extracted successfully. */
    if (extracted?.mode !== 'write') return undefined
    const cwd = this.workingDirectory(exec)
    const paths: string[] = []
    for (const path of extracted.paths) {
      const target = await this.ports.fs.resolve(path, {
        ...cwd === undefined ? {} : { cwd },
        signal: exec.signal,
      })
      for (const workspace of this.managedWorkspaces()) {
        const root = await this.ports.fs.resolve(workspace)
        if (this.ports.fs.contains(root, target)) {
          paths.push(target.displayPath)
          break
        }
      }
    }
    return paths.length === 0
      ? undefined
      : { callId: exec.callId, tool: exec.name, paths }
  }

  private async admitModelRequest(request: Readonly<PolicyModelRequest>): Promise<PolicyModelDenial | undefined> {
    if (request.sessionId === undefined) return undefined
    const session = this.ports.agents.sessionOf(request.sessionId)
    if (session === undefined) return undefined
    try {
      const state = await this.effectiveBindingState(session)
      if (state.kind === 'unbound') return undefined
      if (state.kind === 'invalid') return requestBlocked(state.reason)
      const restriction = modelRestrictionRequest(request, this.config.localProviders)
      const evaluation = await this.evaluateSessionRequest(state.binding, restriction)
      return evaluation.status === 'allowed'
        ? undefined
        : requestBlocked(evaluationMessage(evaluation))
    } catch (error: unknown) {
      const detail = error instanceof Error ? error.message : '无法读取案件限制'
      return requestBlocked(`无法核验受管案件的当前限制，已拒绝本次模型请求：${detail}`)
    }
  }

  private async evaluateSessionRequest(
    binding: SessionCaseBinding,
    request: Omit<RestrictionRequest, 'resourceIds' | 'mediaTypes'>,
  ): Promise<RestrictionEvaluation> {
    const patentCase = this.requirePatentCase()
    const projection = await patentCase.readCaseProjection(
      binding.workspaceRoot,
      binding.matterId,
      APPLICATION_CASE_READ_OPTIONS,
    )
    return evaluateRestrictions(projection, {
      ...request,
      resourceIds: projection.resources.map(resource => resource.resourceId),
      mediaTypes: projectionMediaTypes(projection),
    })
  }

  private async managedToolBinding(agent: PolicyAgent, caseId: string | undefined): Promise<SessionCaseBinding | undefined> {
    const state = await this.effectiveBindingState(agent.session)
    if (state.kind === 'invalid') {
      throw new PatentCaseProtocolError('POLICY_DENIED', state.reason)
    }
    if (state.kind === 'bound') return state.binding
    const patentCase = this.ctx.get('patentCase')
    if (caseId === undefined || !MATTER_ID.test(caseId)) {
      const sessionWorkspaces = await this.sessionWorkspaces(agent.session)
      if (sessionWorkspaces.length === 0) return undefined
      if (patentCase === undefined) {
        throw new PatentCaseProtocolError('SERVICE_UNAVAILABLE', '未挂载 patentCase 服务，无法核验工作目录模式')
      }
      for (const workspace of sessionWorkspaces) {
        if (await patentCase.readWorkspaceMode(workspace) !== 'legacy') {
          throw new PatentCaseProtocolError('CASE_NOT_ADOPTED', '受管工作目录中的工具调用不能回退到旧案卷')
        }
      }
      return undefined
    }
    if (patentCase === undefined) {
      if (this.managedWorkspaces().length === 0) return undefined
      throw new PatentCaseProtocolError('SERVICE_UNAVAILABLE', '未挂载 patentCase 服务，无法绑定工具指定的受管案件')
    }
    const matterId = brandString<MatterId>(caseId)
    for (const workspace of this.managedWorkspaces()) {
      if ((await patentCase.listAuthorizedCases(workspace)).includes(matterId)) {
        return this.bindSession(agent, { workspaceRoot: workspace, matterId })
      }
    }
    throw new PatentCaseProtocolError('CASE_NOT_ADOPTED', '工具指定的案件尚未在本机工作目录中接管')
  }

  private async sessionWorkspaces(session: Session): Promise<string[]> {
    const cwd = this.workingDirectoryOfSession(session)
    if (cwd === undefined) return []
    const cwdTarget = await this.ports.fs.resolve(cwd)
    const containing: string[] = []
    for (const workspace of this.managedWorkspaces()) {
      const root = await this.ports.fs.resolve(workspace)
      if (this.ports.fs.contains(root, cwdTarget)) containing.push(workspace)
    }
    return containing
  }

  private async matchingMatters(
    patentCase: PatentCase,
    workspace: string,
    matters: readonly MatterId[],
    targets: readonly PolicyPathTarget[],
    signal: AbortSignal,
  ): Promise<MatterId[]> {
    if (matters.length === 1) return [...matters]
    const matched: MatterId[] = []
    for (const matter of matters) {
      const view = await patentCase.readCaseMaterializations(workspace, matter)
      const files: PolicyPathTarget[] = []
      const directories: PolicyPathTarget[] = []
      for (const binding of view.bindings) {
        if (binding.state === 'missing' || binding.state === 'unreadable') continue
        files.push(await this.ports.fs.resolve(binding.binding.relativePath, { cwd: workspace, signal }))
        const directory = dirname(binding.binding.relativePath)
        if (directory !== '.') {
          directories.push(await this.ports.fs.resolve(directory, { cwd: workspace, signal }))
        }
      }
      if (targets.every(target => files.some(file => file.targetKey === target.targetKey)
        || directories.some(directory => this.ports.fs.contains(directory, target)))) {
        matched.push(matter)
      }
    }
    return matched
  }

  private async sessionTouchesManagedWorkspace(session: Session): Promise<boolean> {
    if (this.managedWorkspaces().length === 0) return false
    const cwd = this.workingDirectoryOfSession(session)
    if (cwd === undefined) return false
    const cwdTarget = await this.ports.fs.resolve(cwd)
    for (const workspace of this.managedWorkspaces()) {
      const root = await this.ports.fs.resolve(workspace)
      if (!this.ports.fs.contains(root, cwdTarget)) continue
      const patentCase = this.ctx.get('patentCase')
      if (patentCase === undefined) return true
      if (await patentCase.readWorkspaceMode(workspace) !== 'legacy') return true
      if ((await patentCase.listAuthorizedCases(workspace)).length > 0) return true
    }
    return false
  }

  private workingDirectory(exec: ToolExecution): string | undefined {
    return exec.agent === undefined ? undefined : this.workingDirectoryOfSession(exec.agent.session)
  }

  private workingDirectoryOfSession(session: Session): string | undefined {
    return this.ctx.get('workingDirectory')?.get(session) ?? session.header.cwd
  }

  private configuredWorkspace(path: string): string {
    if (!isAbsolute(path)) {
      throw new PatentCaseProtocolError('RECORD_INVALID', '受管案件工作目录必须为绝对路径')
    }
    const resolved = resolve(path)
    if (!this.managedWorkspaces().includes(resolved)) {
      throw new PatentCaseProtocolError('AUTHORIZATION_DENIED', '该工作目录未出现在受管案件配置中')
    }
    return resolved
  }

  private requirePatentCase(): PatentCase {
    const service = this.ctx.get('patentCase')
    if (service === undefined) {
      throw new PatentCaseProtocolError('SERVICE_UNAVAILABLE', '未挂载 patentCase 服务，无法核验受管案件')
    }
    return service
  }

  private managedWorkspaces(): readonly string[] {
    if (this.config.workspaces.length > 0) return this.config.workspaces
    return this.ctx.get('patentCase')?.config.workspaces ?? []
  }

  private appendBinding(session: Session, workspaceRoot: string, matterId: MatterId): SessionCaseBinding {
    session.append('patent-case/session-binding', {
      schemaVersion: 1,
      workspaceRoot,
      matterId,
    })
    return Object.freeze({ schemaVersion: 1, workspaceRoot, matterId })
  }

  private async withSessionLock<T>(sessionId: string, task: () => Promise<T>): Promise<T> {
    const previous = this.sessionLocks.get(sessionId) ?? Promise.resolve()
    const running = previous.then(task)
    const settled = running.then(() => undefined, () => undefined)
    this.sessionLocks.set(sessionId, settled)
    try {
      return await running
    } finally {
      /* v8 ignore next -- a newer queued operation replaces the settled marker before an earlier waiter cleans up. */
      if (this.sessionLocks.get(sessionId) === settled) this.sessionLocks.delete(sessionId)
    }
  }
}

function invalidDeclaration(declaration: ManagedToolDeclaration, reason: string): HarnessError {
  return new HarnessError(`invalid managed tool declaration for ${declaration.name}: ${reason}`, 'INVALID_ARGS')
}

function validateManagedToolDeclaration(declaration: ManagedToolDeclaration): void {
  if (declaration.name.trim().length === 0) {
    throw new HarnessError('managed tool name must not be empty', 'INVALID_ARGS')
  }
  if (declaration.owner.trim().length === 0) {
    throw new HarnessError('managed tool owner must not be empty', 'INVALID_ARGS')
  }
  const { category, caseAccess, baseRevisionMode } = declaration
  if (category === 'pure-compute' || category === 'coordination') {
    if (caseAccess !== 'none') throw invalidDeclaration(declaration, `${category} tools must use caseAccess none`)
    if (baseRevisionMode !== 'none') {
      throw invalidDeclaration(declaration, `${category} tools must use baseRevisionMode none`)
    }
    if (declaration.resourceDomain !== undefined
      || declaration.parseRequest !== undefined
      || declaration.denyReason !== undefined) {
      throw invalidDeclaration(declaration, `${category} tools cannot declare a resource domain, parser, or denial reason`)
    }
    return
  }
  if (category === 'read-only') {
    if (caseAccess === 'write') throw invalidDeclaration(declaration, 'read-only tools cannot write case content')
    if (baseRevisionMode !== 'none') throw invalidDeclaration(declaration, 'read-only tools must use baseRevisionMode none')
    if (declaration.resourceDomain !== undefined) throw invalidDeclaration(declaration, 'read-only tools cannot declare a resource domain')
    if (declaration.denyReason !== undefined) throw invalidDeclaration(declaration, 'read-only tools cannot carry a denial reason')
    if (caseAccess === 'read' && declaration.parseRequest === undefined) {
      throw invalidDeclaration(declaration, 'read-only tools that read case content require a request parser')
    }
    return
  }
  if (category === 'managed-write') {
    if (caseAccess !== 'write') throw invalidDeclaration(declaration, 'managed-write tools must use caseAccess write')
    if (baseRevisionMode === 'none') throw invalidDeclaration(declaration, 'managed-write tools require a base revision mode')
    if (declaration.parseRequest === undefined) {
      throw invalidDeclaration(declaration, 'managed-write tools require a request parser')
    }
    if (declaration.denyReason !== undefined) throw invalidDeclaration(declaration, 'managed-write tools cannot carry a denial reason')
    if (baseRevisionMode !== 'case-level' && declaration.resourceDomain === undefined) {
      throw invalidDeclaration(declaration, 'managed-write tools with base revisions require a resource domain')
    }
    return
  }
  if (declaration.denyReason === undefined || declaration.denyReason.trim().length === 0) {
    throw invalidDeclaration(declaration, 'explicit-deny tools require a non-empty denial reason')
  }
  if (baseRevisionMode !== 'none' || declaration.parseRequest !== undefined || declaration.resourceDomain !== undefined) {
    throw invalidDeclaration(declaration, 'explicit-deny tools cannot declare a resource domain, base revision mode, or parser')
  }
}

function managedOperationDeclarationMismatch(
  declaration: ManagedToolDeclaration,
  parsed: Extract<ManagedToolParsedRequest, { readonly kind: 'managed-operation' }>,
): string | undefined {
  if (parsed.action.trim().length === 0) return 'action must not be empty'
  const hasBaseRevisions = parsed.baseRevisions !== undefined && parsed.baseRevisions.length > 0
  const hasNewResources = parsed.newResources !== undefined && parsed.newResources.length > 0
  if (parsed.caseLevel === true && declaration.baseRevisionMode !== 'case-level') {
    return 'parser returned caseLevel for a resource-based declaration'
  }
  if (declaration.baseRevisionMode === 'case-level') {
    if (parsed.caseLevel !== true) return 'case-level declarations require parsed caseLevel'
    if (parsed.targetDomainType !== undefined
      || (parsed.baseRevisions !== undefined && parsed.baseRevisions.length > 0)
      || (parsed.newResources !== undefined && parsed.newResources.length > 0)) {
      return 'case-level declarations cannot carry resource bases or new resources'
    }
  }
  if (declaration.baseRevisionMode === 'current-head' && hasNewResources) {
    return 'current-head declarations cannot initialize new resources'
  }
  if (declaration.baseRevisionMode === 'explicit' && !hasBaseRevisions && !hasNewResources) {
    return 'explicit declarations require base revisions or new resources'
  }
  if (declaration.resourceDomain !== undefined
    && parsed.targetDomainType !== undefined
    && parsed.targetDomainType !== declaration.resourceDomain) {
    return `resource domain ${parsed.targetDomainType} does not match declared ${declaration.resourceDomain}`
  }
  for (const resource of parsed.newResources ?? []) {
    if (resource.domainType.trim().length === 0) return 'new resource domain must not be empty'
    if (declaration.resourceDomain !== undefined && resource.domainType !== declaration.resourceDomain) {
      return `new resource domain ${resource.domainType} does not match declared ${declaration.resourceDomain}`
    }
  }
  return undefined
}

function resolveConfig(config: Config): ResolvedConfig {
  const workspaces: string[] = []
  /* v8 ignore next -- Cordis schema materializes both arrays before construction. */
  for (const entry of config.workspaces ?? []) {
    if (!isAbsolute(entry)) throw new HarnessError('patent-case-policy: every workspace must be an absolute path', 'INVALID_CONFIG')
    const normalized = resolve(entry)
    if (workspaces.includes(normalized)) continue
    for (const existing of workspaces) {
      const oneToTwo = relative(existing, normalized)
      const twoToOne = relative(normalized, existing)
      if ((!oneToTwo.startsWith('..') && !isAbsolute(oneToTwo))
        || (!twoToOne.startsWith('..') && !isAbsolute(twoToOne))) {
        throw new HarnessError('patent-case-policy: configured workspaces must not overlap', 'INVALID_CONFIG')
      }
    }
    workspaces.push(normalized)
  }
  return {
    workspaces: Object.freeze(workspaces),
    /* v8 ignore next -- the schema materializes localProviders before construction. */
    localProviders: Object.freeze([...new Set(config.localProviders ?? [])]),
  }
}

function parseBinding(value: unknown): ParsedBinding | undefined {
  if (!isRecord(value) || value.schemaVersion !== 1) return undefined
  if (typeof value.workspaceRoot !== 'string' || !isAbsolute(value.workspaceRoot)) return undefined
  if (typeof value.matterId !== 'string' || !MATTER_ID.test(value.matterId)) return undefined
  return {
    workspaceRoot: resolve(value.workspaceRoot),
    matterId: brandString<MatterId>(value.matterId),
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function managedCaseIdArgument(args: unknown): string | undefined {
  if (!isRecord(args)) return undefined
  return typeof args['case_id'] === 'string' ? args['case_id'] : undefined
}

function extractFileTargets(
  patch: PolicyPorts['patch'],
  name: string,
  args: unknown,
): ExtractedFileTargets | undefined {
  if (!isRecord(args)) return undefined
  if (name === 'read' || name === 'read_image') {
    return typeof args.file_path === 'string' && args.file_path.trim().length > 0
      ? { mode: 'read', paths: [args.file_path] }
      : undefined
  }
  if (name === 'write' || name === 'edit') {
    return typeof args.file_path === 'string' && args.file_path.trim().length > 0
      ? { mode: 'write', paths: [args.file_path] }
      : undefined
  }
  if (name !== 'apply_patch' || typeof args.input !== 'string') return undefined
  const paths = patch.paths(args.input)
  if (paths === undefined) return undefined
  return { mode: 'write', paths }
}

function networkRestrictionRequest(name: string, args: unknown): Omit<RestrictionRequest, 'resourceIds' | 'mediaTypes'> | undefined {
  if (!isRecord(args)) return undefined
  if (name === 'web_search') {
    return { action: 'network.fetch', purposes: ['search', 'web_search'], recipients: ['remote', 'web_search'] }
  }
  if (name !== 'web_fetch' || typeof args.url !== 'string') return undefined
  let hostname: string
  try {
    hostname = new URL(args.url).hostname
  } catch (_invalidUrl) {
    return undefined
  }
  return {
    action: 'network.fetch',
    purposes: ['fetch', 'web_fetch'],
    recipients: ['remote', hostname, 'web_fetch'],
  }
}

function modelRestrictionRequest(
  request: Readonly<PolicyModelRequest>,
  localProviders: readonly string[],
): Omit<RestrictionRequest, 'resourceIds' | 'mediaTypes'> {
  const local = localProviders.includes(request.provider)
  return {
    action: 'model.call',
    purposes: [request.purpose ?? 'conversation'],
    recipients: [local ? 'local' : 'remote', request.provider, `${request.provider}/${request.model}`],
  }
}

function restrictionRequest(
  request: OperationAdmissionRequest,
  projection: PatentCaseProjection,
): RestrictionRequest {
  return {
    action: request.action,
    resourceIds: request.resourceIds ?? projection.resources.map(resource => resource.resourceId),
    mediaTypes: request.mediaTypes ?? projectionMediaTypes(projection),
    ...request.purposes === undefined ? {} : { purposes: request.purposes },
    ...request.recipients === undefined ? {} : { recipients: request.recipients },
  }
}

function projectionMediaTypes(projection: PatentCaseProjection): string[] {
  const types = new Set<string>()
  for (const record of projection.records) {
    if (record.status !== 'valid' || record.record.kind !== 'case.revision') continue
    types.add(record.record.body.mediaType)
  }
  return [...types].sort()
}

function evaluationMessage(
  evaluation: Exclude<RestrictionEvaluation, { readonly status: 'allowed' }>,
): string {
  if (evaluation.status === 'blocked') {
    return '无法核验受管案件的当前限制，已拒绝本次请求。请先修复案件包或限制记录，再使用新的清洁会话。'
  }
  return `受管案件限制拒绝本次请求。命中规则：${evaluation.matchedRuleIds.join(', ')}。请使用新的清洁会话，或调整案件限制后重试。`
}

function requestBlocked(message: string): PolicyModelDenial {
  return { failure: { code: 'REQUEST_BLOCKED', message } }
}

function deny(code: string, reason: string): PreToolDecision {
  return {
    kind: 'deny',
    reason,
    info: { name: 'PatentCaseProtocolError', code },
  }
}

function errorCode(error: unknown): string {
  return error instanceof PatentCaseProtocolError ? error.code : 'SERVICE_UNAVAILABLE'
}

/** Whether a dispatched file-tool result may have changed its admitted targets. */
function mayHaveChangedWorkspaceFiles(result: ToolExecutionResult): boolean {
  if (!result.isError) return true
  const code = result.error.info?.code
  return code === TOOL_ABORTED || code === 'FS_ABORTED'
}

export { PatentCasePolicyService as default }
