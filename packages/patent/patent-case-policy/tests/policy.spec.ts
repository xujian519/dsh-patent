import { afterEach, describe, expect, it, vi } from 'vitest'
import { createTestAgent } from '@deepseek-ai/dsh-agent-loop-testkit'
import { mkdir, mkdtemp, realpath, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry, { type Agent } from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { brandString } from '@deepseek-ai/dsh-brand'
import { FsError } from '@deepseek-ai/dsh-fs'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import LlmRuntime, {
  createUserMessage,
  LlmAdapter,
  type GenerateOptions,
  type StreamChunk,
  type ToolCallId,
} from '@deepseek-ai/dsh-llm'
import PatentCase, {
  type Digest,
  type MatterId,
  type OperationId,
  type ResourceId,
  type RevisionId,
} from '@deepseek-ai/dsh-patent-case'
import { createCaseHostWriter } from '@deepseek-ai/dsh-patent-case/host'
import { PatentCaseProtocolError, canonicalDigest } from '@deepseek-ai/dsh-patent-case/protocol'
import { APPLICATION_PROJECT_CAPABILITY } from '@deepseek-ai/dsh-patent-core'
import type { SessionId } from '@deepseek-ai/dsh-session'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SessionStore from '@deepseek-ai/dsh-session-store'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import ToolRuntime, { defineTool, type PostToolDecision, type PreToolDecision, type ToolExecutionResult } from '@deepseek-ai/dsh-tools'
import WorkingDirectory from '@deepseek-ai/dsh-working-directory'
import PatentCasePolicy, {
  type Config as PolicyConfig,
  type ManagedToolDeclaration,
  type ManagedToolDeclarationInput,
  type ManagedToolExecution,
  type ManagedToolOperationRequest,
  type ResolvedManagedToolOperation,
} from '../src/index.ts'

const roots: string[] = []
const contexts: Context[] = []
let sequence = 0

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

const producerRecord = {
  kind: 'service',
  id: 'patent-case-policy-test',
  version: '0.3.0',
  actorName: '测试用户',
  actorId: 'actor_11111111111111111111111111111111',
  deviceId: 'device_22222222222222222222222222222222',
} as const

const matterId = 'matter_11111111111111111111111111111111' as MatterId
const secondMatterId = 'matter_22222222222222222222222222222222' as MatterId

function operation(matter: MatterId = matterId, restrictionGeneration = 0) {
  sequence += 1
  return {
    operationId: `operation_${sequence.toString(16).padStart(32, '0')}` as OperationId,
    requestDigest: `sha256:${sequence.toString(16).padStart(64, '0')}` as Digest,
    matterId: matter,
    projectId: null,
    baseRevisions: [],
    restrictionGeneration,
    action: 'case.policy-test',
  }
}

function record(kind: string, body: Record<string, unknown>) {
  return {
    schemaVersion: 1,
    kind,
    createdAt: '2026-12-20T00:00:00.000Z',
    producer: producerRecord,
    body,
  }
}

class TestAdapter extends LlmAdapter {
  readonly requests: GenerateOptions[] = []
  onRequest?: (attempt: number) => void | Promise<void>
  failFirst = false

  async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options)
    await this.onRequest?.(this.requests.length)
    if (this.requests.length === 1 && this.failFirst)
      yield { type: 'finish', reason: { kind: 'error', failure: { code: 'SERVER', message: 'retry' } } }
    else
      yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

interface Fixture {
  readonly ctx: Context
  readonly workspace: string
  readonly workspaces: readonly string[]
  readonly adapter: TestAdapter
  readonly bodies: Map<string, number>
}

async function fixture(options: {
  initializeCase?: boolean
  localProviders?: string[]
  additionalWorkspaces?: readonly string[]
  mountPatentCase?: boolean
  workspace?: string
  withWorkingDirectory?: boolean
  inheritPolicyWorkspaces?: boolean
  toolFailure?: (name: string, args: unknown) => Error | undefined
} = {}): Promise<Fixture> {
  const workspace = options.workspace ?? await realpath(await mkdtemp(join(tmpdir(), 'dsh-case-policy-workspace-')))
  const deviceRoot = await realpath(await mkdtemp(join(tmpdir(), 'dsh-case-policy-device-')))
  if (options.workspace === undefined) roots.push(workspace)
  roots.push(deviceRoot)
  const ctx = new Context()
  contexts.push(ctx)
  const adapter = new TestAdapter()
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(SessionStore)
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt, { personaPrefix: '', personaSuffix: '' })
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(AgentLoop, {})
  await ctx.plugin(LocalFileSystem, { cwd: workspace })
  if (options.withWorkingDirectory ?? true) {
    await ctx.plugin(WorkingDirectory, { defaultDirectory: workspace })
  }
  const additionalWorkspaces = options.additionalWorkspaces ?? []
  const workspaces = [workspace, ...additionalWorkspaces]
  if (options.mountPatentCase ?? true) {
    await ctx.plugin(PatentCase, { deviceRoot, workspaces })
  }
  await ctx.plugin(PatentCasePolicy, {
    ...options.inheritPolicyWorkspaces === true ? {} : { workspaces },
    localProviders: options.localProviders ?? [],
  })
  ctx.llm.registerAdapter(['mock', 'external'], adapter)
  const bodies = await registerTools(ctx, options.toolFailure)
  if ((options.initializeCase ?? true) && (options.mountPatentCase ?? true)) {
    await initializeCase(ctx, workspace, matterId)
  }
  return { ctx, workspace, workspaces, adapter, bodies }
}

async function initializeCase(ctx: Context, workspace: string, matter: MatterId = matterId) {
  const host = createCaseHostWriter(ctx.patentCase)
  const create = await ctx.patentCase.beginOperation(operation(matter))
  await host.initializeCasePackage(create.context, workspace, record('case.bootstrap', {
    matterId: matter,
    source: { kind: 'new' },
    operationId: create.context.operationId,
  }))
}

async function addRestriction(
  ctx: Context,
  workspace: string,
  rules: readonly Record<string, unknown>[],
  matter: MatterId = matterId,
) {
  const host = createCaseHostWriter(ctx.patentCase)
  const current = await ctx.patentCase.readCaseProjection(workspace, matter)
  const start = await ctx.patentCase.beginOperation(operation(matter, current.restrictionGeneration))
  const index = current.restrictions.length + 1
  const value = record('case.restriction', {
    restrictionId: `restriction_${String(index).repeat(32)}`,
    generation: current.restrictionGeneration + 1,
    parentRestrictionIds: [],
    mode: 'restrict',
    rules,
    operationId: start.context.operationId,
  })
  await host.putCaseRecord(start.context, workspace, value)
  return value
}

async function addUnsupportedRestriction(ctx: Context, workspace: string) {
  const host = createCaseHostWriter(ctx.patentCase)
  const start = await ctx.patentCase.beginOperation(operation())
  const value = {
    ...record('case.restriction', {
      restrictionId: `restriction_${'9'.repeat(32)}`,
      generation: 1,
      parentRestrictionIds: [],
      mode: 'restrict',
      rules: [{ ruleId: 'future-rule', effect: 'deny', action: 'model.call' }],
      operationId: start.context.operationId,
    }),
    requires: ['future-policy'],
  }
  await host.putCaseRecord(start.context, workspace, value, { capabilities: ['future-policy'] })
}

async function addRevision(ctx: Context, workspace: string, matter: MatterId = matterId) {
  const host = createCaseHostWriter(ctx.patentCase)
  const resourceId = brandString<ResourceId>('resource_11111111111111111111111111111111')
  const revisionId = brandString<RevisionId>('revision_11111111111111111111111111111111')
  const resourceOp = await ctx.patentCase.beginOperation(operation(matter))
  await host.putCaseRecord(resourceOp.context, workspace, record('case.resource', {
    resourceId,
    scope: 'shared',
    domainType: 'patent-writing',
    operationId: resourceOp.context.operationId,
  }))
  const revisionOp = await ctx.patentCase.beginOperation(operation(matter))
  await host.putCaseRecord(revisionOp.context, workspace, record('case.revision', {
    revisionId,
    resourceId,
    parentRevisionIds: [],
    snapshotDigest: `sha256:${'a'.repeat(64)}`,
    mediaType: 'text/markdown',
    byteLength: 1,
    domainRecordIds: [],
  }))
}

const figureResourceId = brandString<ResourceId>('resource_44444444444444444444444444444444')
const figureRevisionId = brandString<RevisionId>('revision_44444444444444444444444444444444')

async function addFigureProjection(
  ctx: Context,
  workspace: string,
  matter: MatterId = matterId,
  options: {
    readonly domainType?: string
    readonly commit?: boolean
    readonly capabilities?: readonly string[]
    readonly parentCommitIds?: readonly Digest[]
    readonly scope?: 'shared' | 'project'
    readonly projectId?: string
  } = {},
) {
  const host = createCaseHostWriter(ctx.patentCase)
  const resource = await ctx.patentCase.beginOperation(operation(matter))
  await host.putCaseRecord(resource.context, workspace, record('case.resource', {
    resourceId: figureResourceId,
    ...(options.scope === 'project'
      ? { scope: 'project' as const, projectId: options.projectId ?? `project_${'a'.repeat(32)}` }
      : { scope: 'shared' as const }),
    domainType: options.domainType ?? 'patent.figure.workbench',
    operationId: resource.context.operationId,
  }))
  if (options.commit === false) return
  const revision = await ctx.patentCase.beginOperation(operation(matter))
  const bytes = new TextEncoder().encode('{}')
  const object = await host.putCaseObject(revision.context, workspace, bytes)
  await host.putCaseRecord(revision.context, workspace, record('case.revision', {
    revisionId: figureRevisionId,
    resourceId: figureResourceId,
    parentRevisionIds: [],
    snapshotDigest: object.digest,
    mediaType: 'application/json',
    byteLength: bytes.byteLength,
    domainRecordIds: [],
  }))
  const commit = await ctx.patentCase.beginOperation(operation(matter))
  await host.publishCaseCommit(commit.context, workspace, record('case.commit', {
    operationId: commit.context.operationId,
    parentCommitIds: [...(options.parentCommitIds ?? [])],
    revisions: [{ resourceId: figureResourceId, revisionId: figureRevisionId }],
    recordRefs: [],
    restrictionGeneration: 0,
  }), options.capabilities === undefined ? {} : { capabilities: [...options.capabilities] })
}

async function addSecondFigureHead(
  ctx: Context,
  workspace: string,
  revision = brandString<RevisionId>('revision_55555555555555555555555555555555'),
): Promise<void> {
  const host = createCaseHostWriter(ctx.patentCase)
  const write = await ctx.patentCase.beginOperation(operation())
  const bytes = new TextEncoder().encode('{"second":true}')
  const object = await host.putCaseObject(write.context, workspace, bytes)
  await host.putCaseRecord(write.context, workspace, record('case.revision', {
    revisionId: revision,
    resourceId: figureResourceId,
    parentRevisionIds: [],
    snapshotDigest: object.digest,
    mediaType: 'application/json',
    byteLength: bytes.byteLength,
    domainRecordIds: [],
  }))
  await host.publishCaseCommit(write.context, workspace, record('case.commit', {
    operationId: write.context.operationId,
    parentCommitIds: [],
    revisions: [{ resourceId: figureResourceId, revisionId: revision }],
    recordRefs: [],
    restrictionGeneration: 0,
  }))
}

function managedExecution(agent: Agent, id = 'direct-scope-call'): ManagedToolExecution {
  return {
    agent,
    name: 'managed_tool_operation_probe',
    callId: brandString<ToolCallId>(id),
    signal: new AbortController().signal,
  }
}

function managedToolOperationProbe(ctx: Context): (
  agent: Agent | undefined,
  request: ManagedToolOperationRequest,
  callId?: string,
) => Promise<{ readonly result: ToolExecutionResult; readonly resolved: ResolvedManagedToolOperation | undefined }> {
  let next: ManagedToolOperationRequest | undefined
  let resolved: ResolvedManagedToolOperation | undefined
  ctx.tools.register(defineTool({
    name: 'managed_tool_operation_probe',
    description: 'resolve a managed tool operation',
    parameters: {},
    output: {
      schema: { type: 'object', additionalProperties: false, properties: { ok: { type: 'boolean', required: true } } },
      render: () => [{ type: 'text', text: 'ok' }],
    },
    execute: async (_args, exec) => {
      if (next === undefined) throw new Error('missing probe input')
      resolved = await ctx.patentCasePolicy.resolveManagedToolOperation(exec, next)
      return { ok: true }
    },
  }))
  declareWrite(ctx, 'managed_tool_operation_probe')
  return async (agent, request, callId = 'scope-call') => {
    next = request
    resolved = undefined
    const result = await call(ctx, agent, 'managed_tool_operation_probe', {}, callId)
    return { result, resolved }
  }
}

async function tempDirectory(prefix: string): Promise<string> {
  const directory = await realpath(await mkdtemp(join(tmpdir(), prefix)))
  roots.push(directory)
  return directory
}

async function collect(stream: AsyncIterable<StreamChunk>): Promise<StreamChunk[]> {
  const chunks: StreamChunk[] = []
  for await (const chunk of stream) chunks.push(chunk)
  return chunks
}

async function policyConfigContext(config: PolicyConfig): Promise<Context> {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(SessionStore)
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt, { personaPrefix: '', personaSuffix: '' })
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(AgentLoop, {})
  await ctx.plugin(LocalFileSystem, { cwd: tmpdir() })
  await ctx.plugin(WorkingDirectory, { defaultDirectory: tmpdir() })
  await ctx.plugin(PatentCasePolicy, config)
  return ctx
}

async function makeAgent(
  ctx: Context,
  workspace: string | undefined,
  id: string,
  provider = 'mock',
): Promise<Agent> {
  return createTestAgent(ctx,
    brandString<SessionId>(id),
    { provider, model: 'mock' },
    workspace === undefined ? {} : { cwd: workspace },
  )
}

async function call(
  ctx: Context,
  agent: Agent | undefined,
  name: string,
  args: unknown,
  id = name,
): Promise<ToolExecutionResult> {
  const callId = brandString<ToolCallId>(id)
  const batch = await ctx.tools.execute({
    calls: [{ type: 'tool-call', id: callId, name, arguments: JSON.stringify(args) }],
    ...agent === undefined ? {} : { agent },
    signal: new AbortController().signal,
  })
  const result = batch.results[0]?.result
  if (result === undefined) throw new Error(`tool ${name} returned no result`)
  return result
}

async function send(agent: Agent): Promise<void> {
  agent.followup(createUserMessage({
    content: [{ type: 'text', text: 'test' }],
    source: { kind: 'user' },
  }))
  await agent.whenIdle()
}

async function registerTools(
  ctx: Context,
  toolFailure?: (name: string, args: unknown) => Error | undefined,
): Promise<Map<string, number>> {
  const bodies = new Map<string, number>()
  const recordBody = (name: string): void => {
    bodies.set(name, (bodies.get(name) ?? 0) + 1)
  }
  const runBody = (name: string, args: unknown): void => {
    recordBody(name)
    const failure = toolFailure?.(name, args)
    if (failure !== undefined) throw failure
  }
  for (const name of ['write', 'edit']) {
    ctx.tools.register(defineTool({
      name,
      access: 'file',
      description: name,
      parameters: {
        file_path: { type: 'string', required: true },
        content: { type: 'string' },
        old_string: { type: 'string' },
        new_string: { type: 'string' },
      },
      output: {
        schema: { type: 'object', additionalProperties: false, properties: { ok: { type: 'boolean', required: true } } },
        render: () => [{ type: 'text', text: 'ok' }],
      },
      execute: async (args) => {
        runBody(name, args)
        return { ok: true }
      },
    }))
  }
  ctx.tools.register(defineTool({
    name: 'read',
    access: 'file',
    description: 'read',
    parameters: { file_path: { type: 'string', required: true } },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: { ok: { type: 'boolean', required: true } } },
      render: () => [{ type: 'text', text: 'ok' }],
    },
    execute: async () => {
      recordBody('read')
      return { ok: true }
    },
  }))
  ctx.tools.register(defineTool({
    name: 'apply_patch',
    access: 'file',
    description: 'patch',
    parameters: { input: { type: 'string', required: true } },
    output: {
      schema: { type: 'json' },
      render: () => [{ type: 'text', text: 'ok' }],
    },
    execute: async (args) => {
      runBody('apply_patch', args)
      if (args.input.includes('+partial')) {
        return {
          phase: 'commit',
          cancelled: false,
          affectedPaths: ['04-撰写/a.md'],
          operations: [
            {
              index: 0,
              kind: 'add',
              path: '04-撰写/a.md',
              patchLine: 1,
              status: 'completed',
              changes: [{ path: '04-撰写/a.md', before: null, after: 'partial\n' }],
            },
            {
              index: 1,
              kind: 'update',
              path: '04-撰写/b.md',
              patchLine: 4,
              status: 'failed',
              code: 'FS_PATCH_MISMATCH',
              message: 'hunk does not match',
            },
            { index: 2, kind: 'delete', path: '04-撰写/c.md', patchLine: 7, status: 'skipped' },
          ],
        }
      }
      return { ok: true }
    },
  }))
  for (const name of ['web_fetch', 'web_search']) {
    ctx.tools.register(defineTool({
      name,
      access: 'network',
      description: name,
      parameters: name === 'web_fetch'
        ? { url: { type: 'string', required: true } }
        : { queries: { type: 'array', required: true, items: { type: 'string' } } },
      output: {
        schema: { type: 'object', additionalProperties: false, properties: { ok: { type: 'boolean', required: true } } },
        render: () => [{ type: 'text', text: 'ok' }],
      },
      execute: async () => {
        recordBody(name)
        return { ok: true }
      },
    }))
  }
  for (const name of [
    'generate_patent_figure',
    'ask_user_question',
    'draft_claims',
    'draft_specification',
    'patent_teams_create',
    'build_pdir_figure_artifact',
    'generate_structure_figure',
    'assemble_patent_figures',
    'add_patent_figure_references',
    'preview_patent_figure',
    'analyze_patent_figure',
    'search_patent_figure',
    'response_diff',
    'review_patent_application',
    'render_patent_document',
    'verify_deliverable',
    'patent_pdf_download',
    'knowledge_note_save',
    'workbench_link_patent_case',
    'flexible_plan',
    'verify_patent_filing',
    'verify_patent_electronic_delivery',
    'patent_search',
    'patent_metadata',
    'patent_legal_status',
    'patent_analysis_report',
    'claim_chart_build',
    'triz_contradiction_analysis',
    'recognize_chemical_structure',
  ]) {
    ctx.tools.register(defineTool({
      name,
      ...name === 'ask_user_question' ? { access: 'interactive' as const } : {},
      description: name,
      parameters: {},
      output: {
        schema: { type: 'object', additionalProperties: false, properties: { ok: { type: 'boolean', required: true } } },
        render: () => [{ type: 'text', text: 'ok' }],
      },
      execute: async () => {
        recordBody(name)
        return { ok: true }
      },
    }))
  }
  return bodies
}

function declarePure(ctx: Context, name: string): () => void {
  return ctx.patentCasePolicy.registerManagedToolDeclaration({
    name,
    owner: 'policy-test',
    category: 'pure-compute',
    caseAccess: 'none',
    baseRevisionMode: 'none',
  })
}

function declareCoordination(ctx: Context, name: string): () => void {
  return ctx.patentCasePolicy.registerManagedToolDeclaration({
    name,
    owner: 'policy-test',
    category: 'coordination',
    caseAccess: 'none',
    baseRevisionMode: 'none',
  })
}

function declareReadOnly(
  ctx: Context,
  name: string,
  parseRequest?: ManagedToolDeclaration['parseRequest'],
  caseAccess: 'none' | 'read' = 'none',
): () => void {
  return ctx.patentCasePolicy.registerManagedToolDeclaration({
    name,
    owner: 'policy-test',
    category: 'read-only',
    caseAccess,
    baseRevisionMode: 'none',
    ...(parseRequest === undefined ? {} : { parseRequest }),
  })
}

function declareDenied(
  ctx: Context,
  name: string,
  denyReason = '测试声明：该工具不适用于受管会话',
  caseAccess: ManagedToolDeclaration['caseAccess'] = 'none',
): () => void {
  return ctx.patentCasePolicy.registerManagedToolDeclaration({
    name,
    owner: 'policy-test',
    category: 'explicit-deny',
    caseAccess,
    baseRevisionMode: 'none',
    denyReason,
  })
}

function declareWrite(ctx: Context, name: string, overrides: Partial<ManagedToolDeclaration> = {}): () => void {
  const declaration: ManagedToolDeclaration = {
    name,
    owner: 'policy-test',
    category: 'managed-write',
    caseAccess: 'write',
    baseRevisionMode: 'case-level',
    parseRequest: (args) => {
      const record = typeof args === 'object' && args !== null && !Array.isArray(args)
        ? args as Record<string, unknown>
        : undefined
      const raw = record?.['case_id']
      const caseId = typeof raw === 'string' ? raw : undefined
      return {
        kind: 'managed-operation',
        action: 'policy.test',
        ...(caseId === undefined ? {} : { caseId }),
        caseLevel: true,
      }
    },
    ...overrides,
  }
  return ctx.patentCasePolicy.registerManagedToolDeclaration(declaration)
}

describe('managed patent-case model policy', () => {
  it('keeps clean Sessions working and blocks a bound Session after a restriction is recorded', async () => {
    const { ctx, workspace, adapter } = await fixture()
    const clean = await makeAgent(ctx, workspace, 'clean')
    await send(clean)
    expect(adapter.requests).toHaveLength(1)

    const bound = await makeAgent(ctx, workspace, 'bound')
    await ctx.patentCasePolicy.bindSession(bound, { workspaceRoot: workspace, matterId })
    await send(bound)
    expect(adapter.requests).toHaveLength(2)

    await addRestriction(ctx, workspace, [{ ruleId: 'no-model', effect: 'deny', action: 'model.call' }])
    await send(bound)
    expect(adapter.requests).toHaveLength(2)
    expect(bound.session.snapshotEvents().findLast(event => event.type === 'turn/end')).toMatchObject({
      data: { reason: { kind: 'error', error: { code: 'REQUEST_BLOCKED' } } },
    })
  })

  it('classifies local providers from configuration', async () => {
    const { ctx, workspace, adapter } = await fixture({ localProviders: ['mock'] })
    await addRestriction(ctx, workspace, [{
      ruleId: 'no-remote-model',
      effect: 'deny',
      action: 'model.call',
      selectors: { recipients: ['remote'] },
    }])
    const local = await makeAgent(ctx, workspace, 'local', 'mock')
    await ctx.patentCasePolicy.bindSession(local, { workspaceRoot: workspace, matterId })
    await send(local)
    expect(adapter.requests).toHaveLength(1)

    const remote = await makeAgent(ctx, workspace, 'remote', 'external')
    await ctx.patentCasePolicy.bindSession(remote, { workspaceRoot: workspace, matterId })
    await send(remote)
    expect(adapter.requests).toHaveLength(1)
  })

  it('rechecks current case restrictions on an Agent retry', async () => {
    const { ctx, workspace, adapter } = await fixture()
    const retrying = await makeAgent(ctx, workspace, 'retrying', 'mock')
    await ctx.patentCasePolicy.bindSession(retrying, { workspaceRoot: workspace, matterId })
    adapter.failFirst = true
    adapter.onRequest = async (attempt) => {
      if (attempt === 1) {
        await addRestriction(ctx, workspace, [{ ruleId: 'no-retry', effect: 'deny', action: 'model.call' }])
      }
    }
    ctx.on('agent/request-finish', async ({ reason }, next) => {
      const failure = reason.kind === 'error' || reason.kind === 'aborted' ? reason.failure : undefined
      return failure?.code === 'SERVER' ? { kind: 'retry' as const } : next()
    })
    await send(retrying)
    expect(adapter.requests).toHaveLength(1)
    expect(retrying.session.snapshotEvents().findLast(event => event.type === 'turn/end')).toMatchObject({
      data: { reason: { kind: 'error', error: { code: 'REQUEST_BLOCKED' } } },
    })
  })

  it('requires an unforgeable current operation context for adapted tool actions', async () => {
    const { ctx, workspace } = await fixture()
    const started = await ctx.patentCase.beginOperation(operation())
    await addRestriction(ctx, workspace, [{ ruleId: 'no-tool-model', effect: 'deny', action: 'model.call' }])
    await expect(ctx.patentCasePolicy.assertOperationAllowed({
      context: started.context,
      workspaceRoot: workspace,
      request: { action: 'model.call', purposes: ['figure-analysis'], recipients: ['remote'] },
    })).rejects.toMatchObject({ code: 'RESTRICTION_CHANGED' })
    const fresh = await ctx.patentCase.beginOperation(operation(matterId, 1))
    await expect(ctx.patentCasePolicy.assertOperationAllowed({
      context: fresh.context,
      workspaceRoot: workspace,
      request: { action: 'model.call', purposes: ['figure-analysis'], recipients: ['remote'] },
    })).rejects.toMatchObject({ code: 'POLICY_DENIED' })
  })

  it('allows an operation with current generation and explicit restriction dimensions', async () => {
    const { ctx, workspace } = await fixture()
    await addRevision(ctx, workspace)
    const started = await ctx.patentCase.beginOperation(operation())
    const resourceId = brandString<ResourceId>('resource_11111111111111111111111111111111')
    await expect(ctx.patentCasePolicy.assertOperationAllowed({
      context: started.context,
      workspaceRoot: workspace,
      request: {
        action: 'model.call',
        purposes: ['figure-analysis'],
        recipients: ['remote'],
        resourceIds: [resourceId],
        mediaTypes: ['text/markdown'],
      },
    })).resolves.toMatchObject({ status: 'allowed' })
    const minimal = await ctx.patentCase.beginOperation(operation())
    await expect(ctx.patentCasePolicy.assertOperationAllowed({
      context: minimal.context,
      workspaceRoot: workspace,
      request: { action: 'network.fetch' },
    })).resolves.toMatchObject({ status: 'allowed' })
  })

  it('uses revision media types and fails closed when a restriction graph is blocked', async () => {
    const { ctx, workspace, adapter } = await fixture()
    await addRevision(ctx, workspace)
    const agent = await makeAgent(ctx, workspace, 'media-agent')
    await ctx.patentCasePolicy.bindSession(agent, { workspaceRoot: workspace, matterId })
    await addRestriction(ctx, workspace, [{
      ruleId: 'no-markdown-model',
      effect: 'deny',
      action: 'model.call',
      selectors: { mediaTypes: ['text/markdown'] },
    }])
    await send(agent)
    expect(adapter.requests).toHaveLength(0)

    const unsafe = await fixture()
    const blockedAgent = await makeAgent(unsafe.ctx, unsafe.workspace, 'blocked-agent')
    await unsafe.ctx.patentCasePolicy.bindSession(blockedAgent, {
      workspaceRoot: unsafe.workspace,
      matterId,
    })
    await addUnsupportedRestriction(unsafe.ctx, unsafe.workspace)
    await send(blockedAgent)
    expect(unsafe.adapter.requests).toHaveLength(0)
    const end = blockedAgent.session.snapshotEvents().findLast(event => event.type === 'turn/end')
    expect(end).toMatchObject({ data: { reason: { kind: 'error' } } })
    if (end?.type === 'turn/end' && end.data.reason.kind === 'error') {
      expect(end.data.reason.error.message).toContain('无法核验')
    }
  })

  it('allows direct calls without a bound Session and preserves auxiliary request purpose', async () => {
    const { ctx, workspace, adapter } = await fixture()
    await collect(ctx.llm.stream({ provider: 'mock', model: 'mock', messages: [] }))
    await collect(ctx.llm.stream({
      provider: 'mock',
      model: 'mock',
      messages: [],
      sessionId: brandString<SessionId>('not-live'),
    }))
    const agent = await makeAgent(ctx, workspace, 'compaction-agent')
    await ctx.patentCasePolicy.bindSession(agent, { workspaceRoot: workspace, matterId })
    await collect(ctx.llm.stream({
      provider: 'mock',
      model: 'mock',
      messages: [],
      sessionId: agent.session.id,
      purpose: 'compaction',
    }))
    expect(adapter.requests).toHaveLength(3)
    expect(adapter.requests[2]?.purpose).toBe('compaction')
  })

  it('blocks a bound Session when the case service is absent', async () => {
    const { ctx, workspace } = await fixture({ mountPatentCase: false })
    const agent = await makeAgent(ctx, workspace, 'missing-case-service')
    agent.session.append('patent-case/session-binding', {
      schemaVersion: 1,
      workspaceRoot: workspace,
      matterId,
    })
    await expect(collect(ctx.llm.stream({
      provider: 'mock',
      model: 'mock',
      messages: [],
      sessionId: agent.session.id,
    }))).rejects.toMatchObject({ code: 'REQUEST_BLOCKED' })
  })

  it('blocks invalid bindings and malformed Session reads on every model request', async () => {
    const { ctx, workspace } = await fixture()
    const invalid = await makeAgent(ctx, workspace, 'invalid-model-binding')
    invalid.session.append('patent-case/session-binding', { schemaVersion: 1, workspaceRoot: workspace, matterId })
    invalid.session.append('patent-case/session-binding', {
      schemaVersion: 1,
      workspaceRoot: workspace,
      matterId: secondMatterId,
    })
    await expect(collect(ctx.llm.stream({
      provider: 'mock',
      model: 'mock',
      messages: [],
      sessionId: invalid.session.id,
    }))).rejects.toMatchObject({ code: 'REQUEST_BLOCKED' })

    const damaged = await makeAgent(ctx, workspace, 'damaged-model-binding')
    vi.spyOn(damaged.session, 'readEvents').mockRejectedValueOnce('damaged session log')
    await expect(collect(ctx.llm.stream({
      provider: 'mock',
      model: 'mock',
      messages: [],
      sessionId: damaged.session.id,
    }))).rejects.toMatchObject({ code: 'REQUEST_BLOCKED' })
  })
})

describe('managed patent-case Session binding and configuration', () => {
  it('rejects invalid identities, unknown workspaces, and unadopted matters', async () => {
    const { ctx, workspace } = await fixture()
    const agent = await makeAgent(ctx, workspace, 'invalid-binding')
    const outside = await tempDirectory('dsh-case-policy-outside-')
    await expect(ctx.patentCasePolicy.bindSession(agent, {
      workspaceRoot: 'relative',
      matterId,
    })).rejects.toMatchObject({ code: 'RECORD_INVALID' })
    await expect(ctx.patentCasePolicy.bindSession(agent, {
      workspaceRoot: outside,
      matterId,
    })).rejects.toMatchObject({ code: 'AUTHORIZATION_DENIED' })
    await expect(ctx.patentCasePolicy.bindSession(agent, {
      workspaceRoot: workspace,
      matterId: brandString<MatterId>('invalid'),
    })).rejects.toMatchObject({ code: 'RECORD_INVALID' })
    await expect(ctx.patentCasePolicy.bindSession(agent, {
      workspaceRoot: workspace,
      matterId: secondMatterId,
    })).rejects.toMatchObject({ code: 'CASE_NOT_ADOPTED' })
    expect(agent.session.snapshotEvents().filter(event => event.type === 'patent-case/session-binding')).toHaveLength(0)
  })

  it('is idempotent for the same case and refuses conflicting rebinding', async () => {
    const { ctx, workspace } = await fixture()
    await initializeCase(ctx, workspace, secondMatterId)
    const agent = await makeAgent(ctx, workspace, 'rebind')
    const first = await ctx.patentCasePolicy.bindSession(agent, { workspaceRoot: workspace, matterId })
    const second = await ctx.patentCasePolicy.bindSession(agent, { workspaceRoot: workspace, matterId })
    expect(second).toEqual(first)
    expect(agent.session.snapshotEvents().filter(event => event.type === 'patent-case/session-binding')).toHaveLength(1)
    await expect(ctx.patentCasePolicy.bindSession(agent, {
      workspaceRoot: workspace,
      matterId: secondMatterId,
    })).rejects.toMatchObject({ code: 'POLICY_DENIED' })

    const concurrent = await makeAgent(ctx, workspace, 'concurrent-bind')
    await Promise.all([
      ctx.patentCasePolicy.bindSession(concurrent, { workspaceRoot: workspace, matterId }),
      ctx.patentCasePolicy.bindSession(concurrent, { workspaceRoot: workspace, matterId }),
    ])
    expect(concurrent.session.snapshotEvents().filter(event => event.type === 'patent-case/session-binding'))
      .toHaveLength(1)
  })

  it('treats malformed, configured-outside, and conflicting durable bindings as invalid', async () => {
    const { ctx, workspace } = await fixture()
    const otherWorkspace = await tempDirectory('dsh-case-policy-other-')
    const malformed: readonly unknown[] = [
      null,
      { schemaVersion: 2, workspaceRoot: workspace, matterId },
      { schemaVersion: 1, workspaceRoot: 'relative', matterId },
      { schemaVersion: 1, workspaceRoot: workspace, matterId: 'invalid' },
    ]
    for (const [index, value] of malformed.entries()) {
      const agent = await makeAgent(ctx, workspace, `malformed-${index}`)
      // @ts-expect-error -- durable plugin records require runtime validation on read.
      agent.session.append('patent-case/session-binding', value)
      await expect(ctx.patentCasePolicy.readSessionBinding(agent.session)).resolves.toMatchObject({ kind: 'invalid' })
      await expect(ctx.patentCasePolicy.bindSession(agent, { workspaceRoot: workspace, matterId }))
        .rejects.toMatchObject({ code: 'POLICY_DENIED' })
    }
    const outside = await makeAgent(ctx, workspace, 'configured-outside')
    outside.session.append('patent-case/session-binding', {
      schemaVersion: 1,
      workspaceRoot: otherWorkspace,
      matterId,
    })
    await expect(ctx.patentCasePolicy.readSessionBinding(outside.session)).resolves.toMatchObject({ kind: 'invalid' })

    const conflict = await makeAgent(ctx, workspace, 'binding-conflict')
    conflict.session.append('patent-case/session-binding', { schemaVersion: 1, workspaceRoot: workspace, matterId })
    conflict.session.append('patent-case/session-binding', {
      schemaVersion: 1,
      workspaceRoot: workspace,
      matterId: secondMatterId,
    })
    await expect(ctx.patentCasePolicy.readSessionBinding(conflict.session)).resolves.toMatchObject({ kind: 'invalid' })
  })

  it('fails binding when patentCase is not mounted', async () => {
    const { ctx, workspace } = await fixture({ mountPatentCase: false })
    const agent = await makeAgent(ctx, workspace, 'no-case-bind')
    await expect(ctx.patentCasePolicy.bindSession(agent, { workspaceRoot: workspace, matterId }))
      .rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' })
  })

  it('inherits the mounted patentCase workspaces when no policy override is configured', async () => {
    const { ctx, workspace } = await fixture({ inheritPolicyWorkspaces: true })
    const agent = await makeAgent(ctx, workspace, 'inherited-workspaces')
    await expect(ctx.patentCasePolicy.bindSession(agent, { workspaceRoot: workspace, matterId }))
      .resolves.toMatchObject({ workspaceRoot: workspace, matterId })
  })

  it('validates configured workspace paths and allows duplicate entries', async () => {
    const workspace = await tempDirectory('dsh-case-policy-config-')
    await expect(policyConfigContext({ workspaces: ['relative'] })).rejects.toThrow(/absolute path/)
    await expect(policyConfigContext({ workspaces: [workspace, join(workspace, 'nested')] }))
      .rejects.toThrow(/must not overlap/)
    await expect(policyConfigContext({ workspaces: [join(workspace, 'nested'), workspace] }))
      .rejects.toThrow(/must not overlap/)
    const ctx = await policyConfigContext({ workspaces: [workspace, workspace], localProviders: ['mock', 'mock'] })
    declareWrite(ctx, 'config-probe')()
    const empty = await policyConfigContext({})
    await registerTools(empty)
    const unmanaged = await makeAgent(empty, tmpdir(), 'empty-policy')
    expect((await call(empty, unmanaged, 'generate_patent_figure', {})).isError).toBe(false)
  })
})

describe('managed patent-case tool policy', () => {
  it('rejects package reads and writes through direct and symlinked paths before the tool body', async () => {
    const { ctx, workspace, bodies } = await fixture()
    const agent = await makeAgent(ctx, workspace, 'tool-agent')
    await ctx.patentCasePolicy.bindSession(agent, { workspaceRoot: workspace, matterId })

    const direct = await call(ctx, agent, 'write', { file_path: '_patent-case/packages/x', content: 'x' })
    expect(direct).toMatchObject({ isError: true, error: { info: { code: 'TOOL_NOT_ADAPTED' } } })
    if (process.platform !== 'win32') {
      await symlink(join(workspace, '_patent-case'), join(workspace, 'package-link'))
      const linked = await call(ctx, agent, 'write', { file_path: 'package-link/packages/y', content: 'y' })
      expect(linked).toMatchObject({ isError: true, error: { info: { code: 'TOOL_NOT_ADAPTED' } } })
    }
    const read = await call(ctx, agent, 'read', { file_path: '_patent-case/packages/x' })
    expect(read).toMatchObject({ isError: true, error: { info: { code: 'TOOL_NOT_ADAPTED' } } })
    expect(bodies.get('write') ?? 0).toBe(0)
    expect(bodies.get('read') ?? 0).toBe(0)
  })

  it('admits daily-file writes only as durable external changes and rejects an internal patch target', async () => {
    const { ctx, workspace, bodies } = await fixture()
    await mkdir(join(workspace, '04-撰写'), { recursive: true })
    const agent = await makeAgent(ctx, workspace, 'daily-agent')
    await ctx.patentCasePolicy.bindSession(agent, { workspaceRoot: workspace, matterId })

    const result = await call(ctx, agent, 'write', { file_path: '04-撰写/说明书.md', content: 'draft' })
    expect(result.isError).toBe(false)
    expect(bodies.get('write')).toBe(1)
    expect(agent.session.snapshotEvents().findLast(event => event.type === 'patent-case/external-change'))
      .toMatchObject({ data: { tool: 'write', paths: [join(workspace, '04-撰写/说明书.md')] } })

    await expect(call(ctx, agent, 'apply_patch', {
      input: '*** Begin Patch\n*** Add File: 04-撰写/new.md\n+one\n*** Add File: _patent-case/packages/matter/evil\n+x\n*** End Patch\n',
    })).resolves.toMatchObject({ isError: true, error: { info: { code: 'TOOL_NOT_ADAPTED' } } })
    expect(bodies.get('apply_patch') ?? 0).toBe(0)
  })

  it('classifies tools by declared access metadata instead of tool name', async () => {
    const { ctx, workspace, bodies } = await fixture()
    const agent = await makeAgent(ctx, workspace, 'access-metadata-agent')
    await ctx.patentCasePolicy.bindSession(agent, { workspaceRoot: workspace, matterId })
    await addRestriction(ctx, workspace, [{ ruleId: 'no-network', effect: 'deny', action: 'network.fetch' }])
    const probe = (name: string, access: 'file' | 'network' | 'interactive'): void => {
      ctx.tools.register(defineTool({
        name,
        access,
        description: name,
        parameters: {},
        output: {
          schema: { type: 'object', additionalProperties: false, properties: { ok: { type: 'boolean', required: true } } },
          render: () => [{ type: 'text', text: 'ok' }],
        },
        execute: async () => {
          bodies.set(name, (bodies.get(name) ?? 0) + 1)
          return { ok: true }
        },
      }))
    }
    probe('custom_network_probe', 'network')
    probe('custom_interactive_probe', 'interactive')
    probe('custom_file_probe', 'file')

    expect(await call(ctx, agent, 'custom_network_probe', {}))
      .toMatchObject({ isError: true, error: { info: { code: 'POLICY_DENIED' } } })
    expect(await call(ctx, agent, 'custom_file_probe', {}))
      .toMatchObject({ isError: true, error: { info: { code: 'POLICY_DENIED' } } })
    expect(await call(ctx, agent, 'custom_interactive_probe', {})).toMatchObject({ isError: false })
    expect(bodies.get('custom_network_probe') ?? 0).toBe(0)
    expect(bodies.get('custom_file_probe') ?? 0).toBe(0)
    expect(bodies.get('custom_interactive_probe')).toBe(1)
    expect(() => declarePure(ctx, 'custom_file_probe'))
      .toThrow(/built-in tool/)
  })

  it('fails closed for unadapted tools in managed Sessions and keeps interactive questions available', async () => {
    const { ctx, workspace, bodies } = await fixture()
    const agent = await makeAgent(ctx, workspace, 'unadapted-agent')
    await ctx.patentCasePolicy.bindSession(agent, { workspaceRoot: workspace, matterId })

    const blocked = await call(ctx, agent, 'generate_patent_figure', {})
    expect(blocked).toMatchObject({ isError: true, error: { info: { code: 'TOOL_NOT_ADAPTED' } } })
    const asked = await call(ctx, agent, 'ask_user_question', {})
    expect(asked.isError).toBe(false)
    expect(bodies.get('generate_patent_figure') ?? 0).toBe(0)
    expect(bodies.get('ask_user_question')).toBe(1)

    const unbound = await makeAgent(ctx, workspace, 'unbound-managed-cwd')
    expect(await call(ctx, unbound, 'generate_patent_figure', {}))
      .toMatchObject({ isError: true, error: { info: { code: 'TOOL_NOT_ADAPTED' } } })
  })

  it('explicitly denies unadapted stage 2 delivery, figure-writing, and model-backed tools', async () => {
    const { ctx, workspace, bodies } = await fixture()
    const agent = await makeAgent(ctx, workspace, 'stage2-unadapted-agent')
    await ctx.patentCasePolicy.bindSession(agent, { workspaceRoot: workspace, matterId })

    for (const name of [
      'generate_patent_figure',
      'build_pdir_figure_artifact',
      'generate_structure_figure',
      'assemble_patent_figures',
      'add_patent_figure_references',
      'preview_patent_figure',
      'analyze_patent_figure',
      'search_patent_figure',
      'response_diff',
      'review_patent_application',
      'render_patent_document',
      'verify_deliverable',
      'patent_pdf_download',
      'knowledge_note_save',
      'workbench_link_patent_case',
      'flexible_plan',
      'verify_patent_filing',
      'verify_patent_electronic_delivery',
      'patent_search',
      'patent_metadata',
      'patent_legal_status',
      'patent_analysis_report',
      'claim_chart_build',
      'triz_contradiction_analysis',
      'recognize_chemical_structure',
    ]) {
      expect(await call(ctx, agent, name, {}), name)
        .toMatchObject({ isError: true, error: { info: { code: 'TOOL_NOT_ADAPTED' } } })
      expect(bodies.get(name) ?? 0, name).toBe(0)
    }
  })

  it('admits explicitly registered pure-compute and coordination tools without a case scope', async () => {
    const { ctx, workspace, bodies } = await fixture()
    const agent = await makeAgent(ctx, workspace, 'passive-tools-bound')
    await ctx.patentCasePolicy.bindSession(agent, { workspaceRoot: workspace, matterId })

    expect(await call(ctx, agent, 'draft_claims', {}))
      .toMatchObject({ isError: true, error: { info: { code: 'TOOL_NOT_ADAPTED' } } })
    const disposePure = declarePure(ctx, 'draft_claims')
    const disposeCoordination = declareCoordination(ctx, 'patent_teams_create')

    expect(await call(ctx, agent, 'draft_claims', {})).toMatchObject({ isError: false })
    expect(await call(ctx, agent, 'patent_teams_create', {})).toMatchObject({ isError: false })
    expect(await call(ctx, agent, 'draft_specification', {}))
      .toMatchObject({ isError: true, error: { info: { code: 'TOOL_NOT_ADAPTED' } } })
    expect(bodies.get('draft_claims')).toBe(1)
    expect(bodies.get('patent_teams_create')).toBe(1)

    const unbound = await makeAgent(ctx, workspace, 'passive-tools-unbound')
    expect(await call(ctx, unbound, 'draft_claims', {})).toMatchObject({ isError: false })
    expect(await call(ctx, unbound, 'generate_patent_figure', {}))
      .toMatchObject({ isError: true, error: { info: { code: 'TOOL_NOT_ADAPTED' } } })

    disposePure()
    disposePure()
    expect(await call(ctx, agent, 'draft_claims', {}))
      .toMatchObject({ isError: true, error: { info: { code: 'TOOL_NOT_ADAPTED' } } })
    disposeCoordination()
    expect(await call(ctx, agent, 'patent_teams_create', {}))
      .toMatchObject({ isError: true, error: { info: { code: 'TOOL_NOT_ADAPTED' } } })

    expect(() => declarePure(ctx, ' ')).toThrow(/must not be empty/)
    const disposeAgain = declarePure(ctx, 'draft_claims')
    expect(() => declareCoordination(ctx, 'draft_claims')).toThrow(/already registered/)
    expect(() => declarePure(ctx, 'write')).toThrow(/built-in tool/)
    expect(() => declareWrite(ctx, 'draft_claims')).toThrow(/already registered/)
    disposeAgain()
  })

  it('evaluates network restrictions in bound Sessions', async () => {
    const { ctx, workspace, bodies } = await fixture()
    const agent = await makeAgent(ctx, workspace, 'network-agent')
    await ctx.patentCasePolicy.bindSession(agent, { workspaceRoot: workspace, matterId })
    await addRestriction(ctx, workspace, [{ ruleId: 'no-network', effect: 'deny', action: 'network.fetch' }])

    const fetched = await call(ctx, agent, 'web_fetch', { url: 'https://example.test/private' })
    expect(fetched).toMatchObject({ isError: true, error: { info: { code: 'POLICY_DENIED' } } })
    expect(bodies.get('web_fetch') ?? 0).toBe(0)
  })

  it('leaves unmanaged legacy directories on their existing tool behavior', async () => {
    const { ctx, workspace, adapter, bodies } = await fixture({ initializeCase: false })
    const legacy = await createTestAgent(ctx,
      brandString<SessionId>('legacy'),
      { provider: 'mock', model: 'mock' },
      { cwd: workspace },
    )
    expect((await call(ctx, legacy, 'generate_patent_figure', {})).isError).toBe(false)
    expect((await call(ctx, legacy, 'write', { file_path: 'legacy.md', content: 'x' })).isError).toBe(false)
    expect(bodies.get('write')).toBe(1)
    expect(adapter.requests).toHaveLength(0)
  })

  it('closes legacy writes and unadapted tools after the workspace enters managed-local mode', async () => {
    const { ctx, workspace, bodies } = await fixture({ initializeCase: false })
    await ctx.patentCase.activateManagedLocalWorkspace(workspace)
    const legacy = await createTestAgent(ctx,
      brandString<SessionId>('managed-workspace-without-case'),
      { provider: 'mock', model: 'mock' },
      { cwd: workspace },
    )

    expect(await call(ctx, legacy, 'generate_patent_figure', {}))
      .toMatchObject({ isError: true, error: { info: { code: 'TOOL_NOT_ADAPTED' } } })
    expect(await call(ctx, legacy, 'write', { file_path: 'legacy.md', content: 'x' }))
      .toMatchObject({ isError: true, error: { info: { code: 'CASE_NOT_ADOPTED' } } })
    expect(bodies.get('generate_patent_figure') ?? 0).toBe(0)
    expect(bodies.get('write') ?? 0).toBe(0)
  })

  it('holds legacy writes behind the activation barrier and denies adapted fallback after activation', async () => {
    const { ctx, workspace } = await fixture({ initializeCase: false })
    let enter!: () => void
    let release!: () => void
    const entered = new Promise<void>((resolve) => { enter = resolve })
    const gate = new Promise<void>((resolve) => { release = resolve })
    let calls = 0
    ctx.tools.register(defineTool({
      name: 'legacy_mode_probe',
      description: 'legacy mode probe',
      parameters: { case_id: { type: 'string' } },
      output: {
        schema: { type: 'object', additionalProperties: false, properties: { ok: { type: 'boolean', required: true } } },
        render: () => [{ type: 'text', text: 'ok' }],
      },
      execute: async () => {
        calls += 1
        enter()
        await gate
        return { ok: true }
      },
    }))
    declareWrite(ctx, 'legacy_mode_probe')
    const agent = await makeAgent(ctx, workspace, 'legacy-mode-barrier')
    const pending = call(ctx, agent, 'legacy_mode_probe', {})
    await entered

    await expect(ctx.patentCase.activateManagedLocalWorkspace(workspace))
      .rejects.toMatchObject({ code: 'CONCURRENT_WRITE' })
    release()
    expect(await pending).toMatchObject({ isError: false })
    await expect(ctx.patentCase.activateManagedLocalWorkspace(workspace))
      .resolves.toMatchObject({ mode: 'managed-local' })

    const denied = await call(ctx, agent, 'legacy_mode_probe', { case_id: 'legacy-case' })
    expect(denied).toMatchObject({ isError: true, error: { info: { code: 'CASE_NOT_ADOPTED' } } })
    expect(calls).toBe(1)
  })

  it('allows standalone daily-file writes and bound writes outside the case workspace without a case change', async () => {
    const { ctx, workspace, bodies } = await fixture()
    const outside = await tempDirectory('dsh-case-policy-file-outside-')
    expect((await call(ctx, undefined, 'write', { file_path: join(outside, 'standalone.txt'), content: 'x' })).isError)
      .toBe(false)
    const agent = await makeAgent(ctx, workspace, 'outside-file-agent')
    await ctx.patentCasePolicy.bindSession(agent, { workspaceRoot: workspace, matterId })
    expect((await call(ctx, agent, 'write', { file_path: join(outside, 'bound.txt'), content: 'x' })).isError)
      .toBe(false)
    expect(bodies.get('write')).toBe(2)
    expect(agent.session.snapshotEvents().some(event => event.type === 'patent-case/external-change')).toBe(false)
  })

  it('rejects cross-workspace access and patches spanning two configured workspaces', async () => {
    const other = await tempDirectory('dsh-case-policy-workspace-b-')
    const { ctx, workspace } = await fixture({ additionalWorkspaces: [other] })
    await initializeCase(ctx, other, secondMatterId)
    const agent = await makeAgent(ctx, workspace, 'cross-workspace')
    await ctx.patentCasePolicy.bindSession(agent, { workspaceRoot: workspace, matterId })
    expect(await call(ctx, agent, 'write', { file_path: join(other, 'a.md'), content: 'x' }))
      .toMatchObject({ isError: true, error: { info: { code: 'WORKSPACE_CONFLICT' } } })

    const unbound = await makeAgent(ctx, workspace, 'spanning-patch')
    const patch = `*** Begin Patch\n*** Add File: ${join(workspace, 'a.md')}\n+x\n` +
      `*** Add File: ${join(other, 'b.md')}\n+y\n*** End Patch\n`
    expect(await call(ctx, unbound, 'apply_patch', { input: patch }))
      .toMatchObject({ isError: true, error: { info: { code: 'WORKSPACE_CONFLICT' } } })
  })

  it('rejects targets that resolve into overlapping configured roots', async () => {
    if (process.platform === 'win32') return
    const workspace = await tempDirectory('dsh-case-policy-link-root-')
    const linked = join(await tempDirectory('dsh-case-policy-link-parent-'), 'alias')
    await symlink(workspace, linked)
    const { ctx } = await fixture({ workspace, additionalWorkspaces: [linked] })
    const agent = await makeAgent(ctx, workspace, 'overlap-agent')
    expect(await call(ctx, agent, 'write', { file_path: join(workspace, 'a.md'), content: 'x' }))
      .toMatchObject({ isError: true, error: { info: { code: 'WORKSPACE_CONFLICT' } } })
  })

  it('fails file access without patentCase and closes unbound tools in a managed cwd', async () => {
    const { ctx, workspace } = await fixture({ mountPatentCase: false })
    const standalone = await call(ctx, undefined, 'write', { file_path: join(workspace, 'a.md'), content: 'x' })
    expect(standalone).toMatchObject({ isError: true, error: { info: { code: 'SERVICE_UNAVAILABLE' } } })
    const agent = await makeAgent(ctx, workspace, 'managed-cwd')
    expect(await call(ctx, agent, 'generate_patent_figure', {}))
      .toMatchObject({ isError: true, error: { info: { code: 'TOOL_NOT_ADAPTED' } } })
  })

  it('rejects uninspectable file arguments in managed Sessions and admits them in clean legacy Sessions', async () => {
    const { ctx, workspace, bodies } = await fixture()
    const bound = await makeAgent(ctx, workspace, 'bad-file-args')
    await ctx.patentCasePolicy.bindSession(bound, { workspaceRoot: workspace, matterId })
    expect(await call(ctx, bound, 'apply_patch', { input: 'not a patch' }))
      .toMatchObject({ isError: true, error: { info: { code: 'POLICY_DENIED' } } })
    expect(await call(ctx, bound, 'write', { file_path: '', content: 'x' }))
      .toMatchObject({ isError: true, error: { info: { code: 'POLICY_DENIED' } } })
    expect(await call(ctx, bound, 'read', { file_path: '' }))
      .toMatchObject({ isError: true, error: { info: { code: 'POLICY_DENIED' } } })
    expect(await call(ctx, bound, 'apply_patch', { input: 1 }))
      .toMatchObject({ isError: true, error: { info: { code: 'POLICY_DENIED' } } })
    expect(await call(ctx, bound, 'write', null))
      .toMatchObject({ isError: true, error: { info: { code: 'POLICY_DENIED' } } })
    expect(await call(ctx, bound, 'read_image', { file_path: '_patent-case/packages/x' }))
      .toMatchObject({ isError: true, error: { info: { code: 'TOOL_NOT_ADAPTED' } } })

    const outside = await tempDirectory('dsh-case-policy-clean-cwd-')
    const clean = await makeAgent(ctx, outside, 'clean-invalid-patch')
    expect((await call(ctx, clean, 'apply_patch', { input: 'not a patch' })).isError).toBe(false)
    expect(bodies.get('apply_patch')).toBe(1)
  })

  it('auto-binds a single-matter workspace and records both patch move targets', async () => {
    const { ctx, workspace, bodies } = await fixture()
    await mkdir(join(workspace, '04-撰写'), { recursive: true })
    const agent = await makeAgent(ctx, workspace, 'single-matter-auto')
    expect((await call(ctx, agent, 'write', {
      file_path: '04-撰写/a.md',
      content: 'x',
    })).isError).toBe(false)
    await expect(ctx.patentCasePolicy.readSessionBinding(agent.session))
      .resolves.toMatchObject({ kind: 'bound', binding: { matterId } })
    expect((await call(ctx, agent, 'apply_patch', {
      input: '*** Begin Patch\n*** Update File: 04-撰写/a.md\n*** Move to: 04-撰写/b.md\n@@\n-x\n+y\n*** End Patch\n',
    })).isError).toBe(false)
    expect(agent.session.snapshotEvents().findLast(event => event.type === 'patent-case/external-change'))
      .toMatchObject({ data: { paths: [
        join(workspace, '04-撰写/a.md'),
        join(workspace, '04-撰写/b.md'),
      ] } })
    expect(bodies.get('apply_patch')).toBe(1)
  })

  it('rejects a malformed binding before tools and permits explicitly registered adapted tools', async () => {
    const { ctx, workspace } = await fixture()
    const invalid = await makeAgent(ctx, workspace, 'invalid-tool-binding')
    invalid.session.append('patent-case/session-binding', { schemaVersion: 1, workspaceRoot: workspace, matterId })
    invalid.session.append('patent-case/session-binding', {
      schemaVersion: 1,
      workspaceRoot: workspace,
      matterId: secondMatterId,
    })
    expect(await call(ctx, invalid, 'generate_patent_figure', {}))
      .toMatchObject({ isError: true, error: { info: { code: 'POLICY_DENIED' } } })

    const agent = await makeAgent(ctx, workspace, 'adapted-tool')
    await ctx.patentCasePolicy.bindSession(agent, { workspaceRoot: workspace, matterId })
    expect((await call(ctx, agent, 'generate_patent_figure', {})).isError).toBe(true)
    const dispose = declareWrite(ctx, 'generate_patent_figure')
    expect((await call(ctx, agent, 'generate_patent_figure', {})).isError).toBe(false)
    dispose()
    expect((await call(ctx, agent, 'generate_patent_figure', {})).isError).toBe(true)
    expect(() => declareWrite(ctx, ' ')).toThrow(/must not be empty/)
  })

  it('auto-binds an unbound Session from a unique materialized file and refuses ambiguity', async () => {
    const { ctx, workspace } = await fixture()
    await initializeCase(ctx, workspace, secondMatterId)
    const resourceId = brandString<ResourceId>('resource_33333333333333333333333333333333')
    const revisionId = brandString<RevisionId>('revision_33333333333333333333333333333333')
    vi.spyOn(ctx.patentCase, 'readCaseMaterializations').mockImplementation(async (ws, matter) => {
      const view = (relativePath: string, state: 'materialized' | 'missing' | 'unreadable') => ({
        binding: {
          schemaVersion: 1 as const,
          matterId: matter,
          resourceId,
          revisionId,
          snapshotDigest: brandString<Digest>(`sha256:${'b'.repeat(64)}`),
          mediaType: 'text/markdown',
          byteLength: 1,
          workspaceRoot: ws,
          relativePath,
          operationId: operation(matter).operationId,
          materializedAt: '2026-12-20T00:00:00.000Z',
        },
        state,
      })
      return {
        matterId: matter,
        heads: [],
        bindings: matter === matterId
          ? [view('case-a/a.md', 'materialized'), view('case-a/old.md', 'missing'), view('case-a/unreadable.md', 'unreadable')]
          : [view('b.md', 'materialized')],
      }
    })
    const a = await makeAgent(ctx, workspace, 'auto-bind-a')
    expect((await call(ctx, a, 'read', { file_path: 'case-a/a.md' })).isError).toBe(false)
    await expect(ctx.patentCasePolicy.readSessionBinding(a.session)).resolves.toMatchObject({
      kind: 'bound',
      binding: { matterId },
    })
    const b = await makeAgent(ctx, workspace, 'auto-bind-b')
    expect((await call(ctx, b, 'read', { file_path: 'b.md' })).isError).toBe(false)
    await expect(ctx.patentCasePolicy.readSessionBinding(b.session)).resolves.toMatchObject({
      kind: 'bound',
      binding: { matterId: secondMatterId },
    })
    const ambiguous = await makeAgent(ctx, workspace, 'auto-bind-ambiguous')
    expect(await call(ctx, ambiguous, 'read', { file_path: 'shared/unassigned.md' }))
      .toMatchObject({ isError: true, error: { info: { code: 'CASE_NOT_ADOPTED' } } })
  })

  it('serializes concurrent auto-binding and resolves relative files without a working-directory service', async () => {
    const { ctx } = await fixture({ withWorkingDirectory: false })
    const clean = await makeAgent(ctx, undefined, 'no-working-directory-clean')
    expect((await call(ctx, clean, 'generate_patent_figure', {})).isError).toBe(false)
    const agent = await makeAgent(ctx, undefined, 'concurrent-auto-bind')
    const [first, second] = await Promise.all([
      call(ctx, agent, 'write', { file_path: 'a.md', content: 'x' }, 'auto-a'),
      call(ctx, agent, 'write', { file_path: 'b.md', content: 'y' }, 'auto-b'),
    ])
    expect(first.isError).toBe(false)
    expect(second.isError).toBe(false)
    expect(agent.session.snapshotEvents().filter(event => event.type === 'patent-case/session-binding'))
      .toHaveLength(1)
    expect(agent.session.snapshotEvents().filter(event => event.type === 'patent-case/external-change'))
      .toHaveLength(2)
  })

  it('admits network tools in clean Sessions and rejects unverifiable targets in bound Sessions', async () => {
    const { ctx, workspace, bodies } = await fixture()
    const clean = await makeAgent(ctx, workspace, 'clean-network')
    expect((await call(ctx, clean, 'web_fetch', { url: 'https://example.test' })).isError).toBe(false)

    const bound = await makeAgent(ctx, workspace, 'bound-network')
    await ctx.patentCasePolicy.bindSession(bound, { workspaceRoot: workspace, matterId })
    expect((await call(ctx, bound, 'web_search', { queries: ['检索'] })).isError).toBe(false)
    expect(await call(ctx, bound, 'web_fetch', { url: 'not a url' }))
      .toMatchObject({ isError: true, error: { info: { code: 'POLICY_DENIED' } } })
    expect(await call(ctx, bound, 'web_fetch', {}))
      .toMatchObject({ isError: true, error: { info: { code: 'POLICY_DENIED' } } })
    expect(await call(ctx, bound, 'web_fetch', null))
      .toMatchObject({ isError: true, error: { info: { code: 'POLICY_DENIED' } } })
    expect(bodies.get('web_fetch')).toBe(1)
    expect(bodies.get('web_search')).toBe(1)
  })

  it('maps filesystem resolution failures through the stable tool policy category', async () => {
    const { ctx, workspace } = await fixture()
    const agent = await makeAgent(ctx, workspace, 'loop-agent')
    await ctx.patentCasePolicy.bindSession(agent, { workspaceRoot: workspace, matterId })
    const resolve = vi.spyOn(ctx.fs, 'resolve')
    resolve.mockRejectedValueOnce(new PatentCaseProtocolError('AUTHORIZATION_DENIED', 'denied'))
    expect(await call(ctx, agent, 'read', { file_path: 'a.md' }))
      .toMatchObject({ isError: true, error: { info: { code: 'AUTHORIZATION_DENIED' } } })
    const listCases = vi.spyOn(ctx.patentCase, 'listAuthorizedCases')
    listCases.mockRejectedValueOnce(new Error('read failure'))
    expect(await call(ctx, agent, 'read', { file_path: 'b.md' }))
      .toMatchObject({ isError: true, error: { info: { code: 'SERVICE_UNAVAILABLE' } } })
    listCases.mockRejectedValueOnce('damaged session record')
    expect(await call(ctx, agent, 'read', { file_path: 'c.md' }))
      .toMatchObject({ isError: true, error: { info: { code: 'SERVICE_UNAVAILABLE' } } })
  })
})

describe('managed patent-case external-change recording', () => {
  const externalChanges = (agent: Agent) =>
    agent.session.snapshotEvents().filter(event => event.type === 'patent-case/external-change')

  async function boundAgent(ctx: Context, workspace: string, id: string): Promise<Agent> {
    const agent = await makeAgent(ctx, workspace, id)
    await ctx.patentCasePolicy.bindSession(agent, { workspaceRoot: workspace, matterId })
    return agent
  }

  it('records one durable external change for a successful write', async () => {
    const { ctx, workspace } = await fixture()
    const agent = await boundAgent(ctx, workspace, 'successful-write')
    const result = await call(ctx, agent, 'write', {
      file_path: '04-撰写/a.md',
      content: 'x',
    }, 'successful-write-call')
    expect(result.isError).toBe(false)
    expect(externalChanges(agent)).toMatchObject([{
      data: {
        schemaVersion: 1,
        callId: 'successful-write-call',
        tool: 'write',
        paths: [join(workspace, '04-撰写/a.md')],
      },
    }])
  })

  it('does not record a downstream pre-execute denial', async () => {
    const { ctx, workspace, bodies } = await fixture()
    const agent = await boundAgent(ctx, workspace, 'downstream-denial')
    ctx.on('tools/pre-execute', async (): Promise<PreToolDecision> => ({ kind: 'deny', reason: 'downstream policy denied' }))
    const result = await call(ctx, agent, 'write', {
      file_path: 'a.md',
      content: 'x',
    }, 'downstream-denied')
    expect(result).toMatchObject({ isError: true, error: { message: 'downstream policy denied' } })
    expect(bodies.get('write') ?? 0).toBe(0)
    expect(externalChanges(agent)).toHaveLength(0)
  })

  it('does not record an approval denial or rejection', async () => {
    const { ctx, workspace, bodies } = await fixture()
    const agent = await boundAgent(ctx, workspace, 'approval-denial')
    let decision: PreToolDecision = { kind: 'ask', reason: 'confirm write' }
    ctx.on('tools/pre-execute', async (): Promise<PreToolDecision> => decision)

    const unavailable = await call(ctx, agent, 'write', { file_path: 'a.md', content: 'x' }, 'approval-unavailable')
    expect(unavailable).toMatchObject({
      isError: true,
      error: { info: { name: 'ApprovalError', code: 'APPROVAL_UNAVAILABLE' } },
    })

    decision = {
      kind: 'deny',
      reason: 'the user rejected tool "write"',
      info: { name: 'ApprovalError', code: 'APPROVAL_REJECTED' },
    }
    const rejected = await call(ctx, agent, 'write', { file_path: 'a.md', content: 'x' }, 'approval-rejected')
    expect(rejected).toMatchObject({
      isError: true,
      error: { info: { name: 'ApprovalError', code: 'APPROVAL_REJECTED' } },
    })

    expect(bodies.get('write') ?? 0).toBe(0)
    expect(externalChanges(agent)).toHaveLength(0)
  })

  it('does not record cancellation before dispatch', async () => {
    const { ctx, workspace, bodies } = await fixture()
    const agent = await boundAgent(ctx, workspace, 'cancelled-before-dispatch')
    let mode: 'cancel' | 'abort' = 'cancel'
    const controller = new AbortController()
    ctx.on('tools/pre-execute', async (): Promise<PreToolDecision> => {
      if (mode === 'abort') controller.abort('caller cancelled')
      return mode === 'cancel' ? { kind: 'cancel' } : { kind: 'allow' }
    })

    const cancelled = await call(ctx, agent, 'write', { file_path: 'a.md', content: 'x' }, 'cancelled-decision')
    expect(cancelled).toMatchObject({ isError: true, error: { info: { code: 'ABORTED_BEFORE_DISPATCH' } } })

    mode = 'abort'
    const batch = await ctx.tools.execute({
      calls: [{
        type: 'tool-call',
        id: brandString<ToolCallId>('aborted-call'),
        name: 'write',
        arguments: JSON.stringify({ file_path: 'b.md', content: 'x' }),
      }],
      agent,
      signal: controller.signal,
    })
    expect(batch.results[0]?.result).toMatchObject({
      isError: true,
      error: { info: { code: 'ABORTED_BEFORE_DISPATCH' } },
    })

    expect(bodies.get('write') ?? 0).toBe(0)
    expect(externalChanges(agent)).toHaveLength(0)
  })

  it('does not record failed edit, apply_patch, or write bodies', async () => {
    const { ctx, workspace, bodies } = await fixture({
      toolFailure: (name, args) => {
        if (typeof args !== 'object' || args === null) return undefined
        if (name === 'edit' && 'old_string' in args && args.old_string === 'missing') {
          return new Error('old_string not found')
        }
        if (name === 'apply_patch' && 'input' in args && typeof args.input === 'string'
          && args.input.includes('+Rejected')) {
          return new Error('Patch rejected before any change')
        }
        if (name === 'write' && 'file_path' in args && args.file_path === 'existing-directory') {
          return new Error('EISDIR: file_path is a directory')
        }
        return undefined
      },
    })
    const agent = await boundAgent(ctx, workspace, 'tool-body-failures')
    await mkdir(join(workspace, '04-撰写'), { recursive: true })

    const edit = await call(ctx, agent, 'edit', {
      file_path: '04-撰写/a.md',
      old_string: 'missing',
      new_string: 'replacement',
    }, 'failed-edit')
    expect(edit).toMatchObject({ isError: true, error: { message: 'old_string not found' } })

    const patch = await call(ctx, agent, 'apply_patch', {
      input: '*** Begin Patch\n*** Update File: 04-撰写/a.md\n@@\n-x\n+Rejected\n*** End Patch\n',
    }, 'failed-patch')
    expect(patch).toMatchObject({ isError: true, error: { message: 'Patch rejected before any change' } })

    const write = await call(ctx, agent, 'write', {
      file_path: 'existing-directory',
      content: 'x',
    }, 'failed-write')
    expect(write).toMatchObject({ isError: true, error: { message: 'EISDIR: file_path is a directory' } })

    expect(bodies.get('edit')).toBe(1)
    expect(bodies.get('apply_patch')).toBe(1)
    expect(bodies.get('write')).toBe(1)
    expect(externalChanges(agent)).toHaveLength(0)
  })

  it('records a successful structured partial apply_patch outcome', async () => {
    const { ctx, workspace } = await fixture()
    const agent = await boundAgent(ctx, workspace, 'partial-patch')
    const result = await call(ctx, agent, 'apply_patch', {
      input: '*** Begin Patch\n*** Add File: 04-撰写/a.md\n+partial\n*** Update File: 04-撰写/b.md\n@@\n-x\n+y\n*** Delete File: 04-撰写/c.md\n*** End Patch\n',
    }, 'partial-patch-call')
    expect(result.isError).toBe(false)
    expect(externalChanges(agent)).toMatchObject([{
      data: {
        callId: 'partial-patch-call',
        tool: 'apply_patch',
        paths: [
          join(workspace, '04-撰写/a.md'),
          join(workspace, '04-撰写/b.md'),
          join(workspace, '04-撰写/c.md'),
        ],
      },
    }])
  })

  it('records post-dispatch cancellation and filesystem aborts', async () => {
    const { ctx, workspace, bodies } = await fixture({
      toolFailure: (name, args) => {
        if (name === 'edit' && typeof args === 'object' && args !== null
          && 'file_path' in args && args.file_path === '04-撰写/aborted.md') {
          return new FsError('edit aborted', 'FS_ABORTED')
        }
        return undefined
      },
    })
    const agent = await boundAgent(ctx, workspace, 'post-dispatch-abort')
    const controller = new AbortController()
    ctx.on('tools/execute', async (_exec, next) => {
      const result = await next()
      controller.abort('caller cancelled after write')
      return result
    })
    const batch = await ctx.tools.execute({
      calls: [{
        type: 'tool-call',
        id: brandString<ToolCallId>('aborted-after-write'),
        name: 'write',
        arguments: JSON.stringify({ file_path: '04-撰写/after-write.md', content: 'x' }),
      }],
      agent,
      signal: controller.signal,
    })
    expect(batch.results[0]?.result).toMatchObject({
      isError: true,
      error: { info: { name: 'AbortError', code: 'ABORTED' } },
    })
    const aborted = await call(ctx, agent, 'edit', {
      file_path: '04-撰写/aborted.md',
      old_string: 'a',
      new_string: 'b',
    }, 'fs-aborted-edit')
    expect(aborted).toMatchObject({
      isError: true,
      error: { info: { name: 'FsError', code: 'FS_ABORTED' } },
    })
    expect(bodies.get('write')).toBe(1)
    expect(bodies.get('edit')).toBe(1)
    expect(externalChanges(agent)).toMatchObject([
      {
        data: {
          callId: 'aborted-after-write',
          tool: 'write',
          paths: [join(workspace, '04-撰写/after-write.md')],
        },
      },
      {
        data: {
          callId: 'fs-aborted-edit',
          tool: 'edit',
          paths: [join(workspace, '04-撰写/aborted.md')],
        },
      },
    ])
  })

  it('records a successful write blocked by a downstream post-execute listener', async () => {
    const { ctx, workspace, bodies } = await fixture()
    const agent = await boundAgent(ctx, workspace, 'post-execute-block')
    ctx.on('tools/post-execute', async (): Promise<PostToolDecision> => ({
      kind: 'block',
      feedback: [{ type: 'text', text: 'blocked after file write' }],
      info: { name: 'PolicyError', code: 'POST_EXECUTE_BLOCKED' },
    }))
    const result = await call(ctx, agent, 'write', {
      file_path: '04-撰写/blocked.md',
      content: 'x',
    }, 'blocked-write')
    expect(result).toMatchObject({ isError: true, error: { message: 'blocked after file write' } })
    expect(bodies.get('write')).toBe(1)
    expect(externalChanges(agent)).toMatchObject([{
      data: {
        callId: 'blocked-write',
        tool: 'write',
        paths: [join(workspace, '04-撰写/blocked.md')],
      },
    }])
  })

  it('records before propagating a failing downstream post-execute listener', async () => {
    const { ctx, workspace, bodies } = await fixture()
    const agent = await boundAgent(ctx, workspace, 'post-execute-failure')
    ctx.on('tools/post-execute', async (): Promise<PostToolDecision> => {
      throw new Error('post-execute listener failed')
    })
    const result = await call(ctx, agent, 'write', {
      file_path: '04-撰写/failure.md',
      content: 'x',
    }, 'post-execute-failure-write')
    expect(result).toMatchObject({ isError: true, error: { message: 'post-execute listener failed' } })
    expect(bodies.get('write')).toBe(1)
    expect(externalChanges(agent)).toMatchObject([{
      data: {
        callId: 'post-execute-failure-write',
        tool: 'write',
        paths: [join(workspace, '04-撰写/failure.md')],
      },
    }])
  })
})

describe('managed tool operation resolution', () => {
  const targetDomainType = 'patent.figure.workbench'

  it('selects the shared workbench projection when project-scoped projections also exist', async () => {
    const { ctx, workspace } = await fixture()
    await addFigureProjection(ctx, workspace)
    const host = createCaseHostWriter(ctx.patentCase)
    const projectResource = await ctx.patentCase.beginOperation(operation())
    await host.putCaseRecord(projectResource.context, workspace, record('case.resource', {
      resourceId: brandString<ResourceId>('resource_77777777777777777777777777777777'),
      scope: 'project',
      projectId: `project_${'a'.repeat(32)}`,
      domainType: 'patent.figure.workbench',
      operationId: projectResource.context.operationId,
    }))
    const agent = await makeAgent(ctx, workspace, 'managed-operation-shared-with-project')
    await ctx.patentCasePolicy.bindSession(agent, { workspaceRoot: workspace, matterId })
    const resolved = await ctx.patentCasePolicy.resolveManagedToolOperation(managedExecution(agent), {
      action: 'figure.verify',
      request: {},
      caseId: String(matterId),
      targetDomainType: 'patent.figure.workbench',
    })
    expect(resolved?.operation.projectId).toBeNull()
    expect(resolved?.operation.baseRevisions).toEqual([{ resourceId: figureResourceId, revisionId: figureRevisionId }])
  })

  it('rejects case-only managed tool operations when only project projections exist', async () => {
    const { ctx, workspace } = await fixture()
    await addFigureProjection(ctx, workspace, matterId, { scope: 'project' })
    const agent = await makeAgent(ctx, workspace, 'managed-operation-project-only')
    await ctx.patentCasePolicy.bindSession(agent, { workspaceRoot: workspace, matterId })
    await expect(ctx.patentCasePolicy.resolveManagedToolOperation(managedExecution(agent), {
      action: 'figure.verify',
      request: {},
      caseId: String(matterId),
      targetDomainType: 'patent.figure.workbench',
    })).rejects.toMatchObject({ code: 'REFERENCE_MISSING' })
  })

  it('keeps a delegated subagent Session unbound when its parent Session is unavailable', async () => {
    const { ctx, workspace, adapter } = await fixture()
    const orphan = await ctx.agents.create({
      sessionId: brandString<SessionId>('orphan-parent-child'),
      agentOptions: { provider: 'mock', model: 'mock' },
      meta: {
        cwd: workspace,
        parentSession: brandString<SessionId>('missing-parent-session'),
        origin: 'subagent',
      },
    })
    await send(orphan.agent)
    expect(adapter.requests).toHaveLength(1)
  })

  it('rejects a self-referencing parentSession chain', async () => {
    const { ctx, workspace } = await fixture()
    const id = brandString<SessionId>('self-parent-cycle')
    const child = await ctx.agents.create({
      sessionId: id,
      agentOptions: { provider: 'mock', model: 'mock' },
      meta: { cwd: workspace, parentSession: id, origin: 'subagent' },
    })
    expect(await call(ctx, child.agent, 'write', { file_path: 'cycle.md', content: 'x' }))
      .toMatchObject({ isError: true, error: { info: { code: 'POLICY_DENIED' } } })
  })

  it('inherits a live parent binding for delegated subagent Sessions', async () => {
    const { ctx, workspace, adapter, bodies } = await fixture()
    const parent = await makeAgent(ctx, workspace, 'bound-parent-session')
    await ctx.patentCasePolicy.bindSession(parent, { workspaceRoot: workspace, matterId })
    await addRestriction(ctx, workspace, [
      { ruleId: 'no-model', effect: 'deny', action: 'model.call' },
      { ruleId: 'no-network', effect: 'deny', action: 'network.fetch' },
    ])
    const child = await ctx.agents.create({
      sessionId: brandString<SessionId>('bound-parent-child'),
      agentOptions: { provider: 'mock', model: 'mock' },
      meta: { cwd: workspace, parentSession: parent.session.id, origin: 'subagent' },
    })
    await send(child.agent)
    expect(adapter.requests).toHaveLength(0)
    expect(child.agent.session.snapshotEvents().findLast(event => event.type === 'turn/end'))
      .toMatchObject({ data: { reason: { kind: 'error', error: { code: 'REQUEST_BLOCKED' } } } })
    expect(await call(ctx, child.agent, 'web_fetch', { url: 'https://example.test/private' }))
      .toMatchObject({ isError: true, error: { info: { code: 'POLICY_DENIED' } } })
    expect(bodies.get('web_fetch') ?? 0).toBe(0)
  })

  it('builds a deterministic operation from the bound Session and current target head', async () => {
    const { ctx, workspace } = await fixture()
    await addFigureProjection(ctx, workspace)
    const agent = await makeAgent(ctx, workspace, 'managed-operation-bound')
    await ctx.patentCasePolicy.bindSession(agent, { workspaceRoot: workspace, matterId })
    const run = managedToolOperationProbe(ctx)
    const request: ManagedToolOperationRequest = {
      action: 'figure.verify',
      request: { artifact_ref: 'drawing_artifact@example', svg_path: 'fig.svg' },
      caseId: String(matterId),
      targetDomainType,
    }

    const first = await run(agent, request, 'scope-operation')
    expect(first.result.isError).toBe(false)
    expect(first.resolved).toMatchObject({
      workspaceRoot: workspace,
      operation: {
        matterId,
        projectId: null,
        baseRevisions: [{ resourceId: figureResourceId, revisionId: figureRevisionId }],
        restrictionGeneration: 0,
        action: 'figure.verify',
      },
      admission: { action: 'figure.verify', resourceIds: [figureResourceId] },
    })
    expect(first.resolved?.operation.operationId).toMatch(/^operation_[0-9a-f]{32}$/)
    expect(first.resolved?.operation.requestDigest).toMatch(/^sha256:[0-9a-f]{64}$/)

    const repeated = await run(agent, request, 'scope-operation')
    expect(repeated.resolved).toEqual(first.resolved)
    const differentCall = await run(agent, request, 'scope-operation-two')
    expect(differentCall.resolved?.operation.operationId).not.toBe(first.resolved?.operation.operationId)

    await addRestriction(ctx, workspace, [{ ruleId: 'figure-guard', effect: 'deny', action: 'figure.verify' }])
    const current = await run(agent, request, 'scope-after-restriction')
    expect(current.resolved?.operation.restrictionGeneration).toBe(1)
    expect(current.resolved?.operation.baseRevisions).toEqual(first.resolved?.operation.baseRevisions)
  })

  it('derives new resource identities and accepts explicit initial revision bases', async () => {
    const { ctx, workspace } = await fixture()
    const agent = await makeAgent(ctx, workspace, 'managed-operation-new-resources')
    await ctx.patentCasePolicy.bindSession(agent, { workspaceRoot: workspace, matterId })
    const base = {
      action: 'filing.draft.save',
      request: { draft: { title: '一种装置' } },
      caseId: String(matterId),
      newResources: [{ domainType: 'patent.filing.draft' }],
      operationKey: 'stage',
    } as const
    const first = await ctx.patentCasePolicy.resolveManagedToolOperation(managedExecution(agent), base)
    const derived = first?.newResources[0]
    expect(derived).toMatchObject({ domainType: 'patent.filing.draft' })
    expect(derived?.resourceId).toMatch(/^resource_[0-9a-f]{32}$/)
    expect(first?.operation.baseRevisions).toEqual([{ resourceId: derived?.resourceId, revisionId: null }])
    expect(first?.admission).toEqual({
      action: 'filing.draft.save',
      resourceIds: [derived?.resourceId],
    })

    const repeated = await ctx.patentCasePolicy.resolveManagedToolOperation(managedExecution(agent), base)
    expect(repeated).toEqual(first)
    const otherStep = await ctx.patentCasePolicy.resolveManagedToolOperation(managedExecution(agent), {
      ...base,
      operationKey: 'commit',
    })
    expect(otherStep?.operation.operationId).not.toBe(first?.operation.operationId)
    expect(otherStep?.newResources[0]?.resourceId).not.toBe(derived?.resourceId)

    await expect(ctx.patentCasePolicy.resolveManagedToolOperation(managedExecution(agent), {
      ...base,
      newResources: [{ domainType: '  ' }],
    })).rejects.toMatchObject({ code: 'RECORD_INVALID' })
    await expect(ctx.patentCasePolicy.resolveManagedToolOperation(managedExecution(agent), {
      ...base,
      targetDomainType: 'patent.other',
    })).rejects.toMatchObject({ code: 'RECORD_INVALID' })

    const host = createCaseHostWriter(ctx.patentCase)
    const resourceStart = await ctx.patentCase.beginOperation(operation(matterId))
    await host.putCaseRecord(resourceStart.context, workspace, record('case.resource', {
      resourceId: derived?.resourceId,
      scope: 'shared',
      domainType: 'patent.filing.draft',
      operationId: resourceStart.context.operationId,
    }))
    const commit = await ctx.patentCasePolicy.resolveManagedToolOperation(managedExecution(agent, 'draft-commit'), {
      action: 'filing.draft.commit',
      request: {},
      caseId: String(matterId),
      targetDomainType: 'patent.filing.draft',
      baseRevisions: [{ resourceId: derived?.resourceId as ResourceId, revisionId: null }],
    })
    expect(commit?.operation.baseRevisions).toEqual([{ resourceId: derived?.resourceId, revisionId: null }])
    const unknownResource = brandString<ResourceId>('resource_77777777777777777777777777777777')
    const initial = await ctx.patentCasePolicy.resolveManagedToolOperation(managedExecution(agent, 'draft-new'), {
      action: 'filing.draft.commit',
      request: {},
      caseId: String(matterId),
      targetDomainType: 'patent.filing.draft',
      baseRevisions: [{ resourceId: unknownResource, revisionId: null }],
    })
    expect(initial?.operation.baseRevisions).toEqual([{ resourceId: unknownResource, revisionId: null }])
    await expect(ctx.patentCasePolicy.resolveManagedToolOperation(managedExecution(agent, 'draft-missing-version'), {
      action: 'filing.draft.commit',
      request: {},
      caseId: String(matterId),
      baseRevisions: [{ resourceId: unknownResource, revisionId: brandString<RevisionId>('revision_77777777777777777777777777777777') }],
    })).rejects.toMatchObject({ code: 'REFERENCE_MISSING' })
    await expect(ctx.patentCasePolicy.resolveManagedToolOperation(managedExecution(agent, 'draft-domain'), {
      action: 'filing.draft.commit',
      request: {},
      caseId: String(matterId),
      targetDomainType: 'patent.other',
      baseRevisions: [{ resourceId: derived?.resourceId as ResourceId, revisionId: null }],
    })).rejects.toMatchObject({ code: 'RECORD_INVALID' })
  })

  it('resolves case-level operations without resource bases or resource-scoped admission', async () => {
    const { ctx, workspace } = await fixture()
    const agent = await makeAgent(ctx, workspace, 'managed-case-level-operation')
    await ctx.patentCasePolicy.bindSession(agent, { workspaceRoot: workspace, matterId })
    const resolved = await ctx.patentCasePolicy.resolveManagedToolOperation(managedExecution(agent), {
      action: 'gate.rule_check',
      request: { text: 'draft' },
      caseId: String(matterId),
      caseLevel: true,
    })
    expect(resolved?.operation.baseRevisions).toEqual([])
    expect(resolved?.operation.action).toBe('gate.rule_check')
    expect(resolved?.admission).toEqual({ action: 'gate.rule_check' })
    for (const conflict of [
      { baseRevisions: [] },
      { targetDomainType: 'patent.figure.workbench' },
      { newResources: [{ domainType: 'patent.filing.draft' }] },
    ]) {
      await expect(ctx.patentCasePolicy.resolveManagedToolOperation(managedExecution(agent, 'case-level-conflict'), {
        action: 'gate.rule_check',
        request: {},
        caseId: String(matterId),
        caseLevel: true,
        ...conflict,
      })).rejects.toMatchObject({ code: 'RECORD_INVALID' })
    }
  })

  it('resolves the managed tool binding without starting an operation', async () => {
    const { ctx, workspace } = await fixture()
    const agent = await makeAgent(ctx, workspace, 'managed-binding-probe')
    const exec = managedExecution(agent, 'binding-probe')
    await expect(ctx.patentCasePolicy.resolveManagedToolBinding(exec)).resolves.toBeUndefined()
    await expect(ctx.patentCasePolicy.resolveManagedToolBinding({ ...exec, agent: undefined }))
      .resolves.toBeUndefined()
    const binding = await ctx.patentCasePolicy.resolveManagedToolBinding(exec, String(matterId))
    expect(binding).toMatchObject({ workspaceRoot: workspace, matterId })
    await expect(ctx.patentCasePolicy.resolveManagedToolBinding(exec)).resolves.toEqual(binding)
    await expect(ctx.patentCasePolicy.resolveManagedToolBinding(exec, String(secondMatterId)))
      .rejects.toMatchObject({ code: 'POLICY_DENIED' })
  })

  it('builds an operation from explicit committed resource revisions, including a non-head revision', async () => {
    const { ctx, workspace } = await fixture()
    await addFigureProjection(ctx, workspace)
    await addSecondFigureHead(ctx, workspace)
    const agent = await makeAgent(ctx, workspace, 'managed-operation-explicit')
    await ctx.patentCasePolicy.bindSession(agent, { workspaceRoot: workspace, matterId })
    const resolved = await ctx.patentCasePolicy.resolveManagedToolOperation(managedExecution(agent), {
      action: 'filing.review',
      request: { draft_resource_id: figureResourceId, draft_revision_id: figureRevisionId },
      caseId: String(matterId),
      baseRevisions: [{ resourceId: figureResourceId, revisionId: figureRevisionId }],
    })
    expect(resolved?.operation).toMatchObject({
      matterId,
      projectId: null,
      baseRevisions: [{ resourceId: figureResourceId, revisionId: figureRevisionId }],
      action: 'filing.review',
    })
    expect(resolved?.admission).toEqual({
      action: 'filing.review',
      resourceIds: [figureResourceId],
    })
    const compatible = await ctx.patentCasePolicy.resolveManagedToolOperation(managedExecution(agent, 'domain-match'), {
      action: 'filing.review',
      request: {},
      caseId: String(matterId),
      targetDomainType,
      baseRevisions: [{ resourceId: figureResourceId, revisionId: figureRevisionId }],
    })
    expect(compatible?.operation.baseRevisions).toEqual([{ resourceId: figureResourceId, revisionId: figureRevisionId }])
  })

  it('rejects invalid explicit base revisions before starting an operation', async () => {
    const { ctx, workspace } = await fixture()
    await addFigureProjection(ctx, workspace)
    const agent = await makeAgent(ctx, workspace, 'managed-operation-explicit-errors')
    await ctx.patentCasePolicy.bindSession(agent, { workspaceRoot: workspace, matterId })
    const request: ManagedToolOperationRequest = {
      action: 'filing.review',
      request: {},
      caseId: String(matterId),
    }
    const resolve = (override: Partial<ManagedToolOperationRequest>) =>
      ctx.patentCasePolicy.resolveManagedToolOperation(managedExecution(agent), { ...request, ...override })

    await expect(resolve({})).rejects.toMatchObject({ code: 'RECORD_INVALID' })
    await expect(resolve({ baseRevisions: [] })).rejects.toMatchObject({ code: 'RECORD_INVALID' })
    const unknownResource = brandString<ResourceId>('resource_77777777777777777777777777777777')
    await expect(resolve({ baseRevisions: [{ resourceId: unknownResource, revisionId: figureRevisionId }] }))
      .rejects.toMatchObject({ code: 'REFERENCE_MISSING' })
    await expect(resolve({ baseRevisions: [
      { resourceId: figureResourceId, revisionId: figureRevisionId },
      { resourceId: figureResourceId, revisionId: figureRevisionId },
    ] })).rejects.toMatchObject({ code: 'RECORD_INVALID' })
    await expect(resolve({
      targetDomainType: 'patent.other',
      baseRevisions: [{ resourceId: figureResourceId, revisionId: figureRevisionId }],
    })).rejects.toMatchObject({ code: 'RECORD_INVALID' })
    const unknownRevision = brandString<RevisionId>('revision_88888888888888888888888888888888')
    await expect(resolve({ baseRevisions: [{ resourceId: figureResourceId, revisionId: unknownRevision }] }))
      .rejects.toMatchObject({ code: 'REFERENCE_MISSING' })

    const uncommittedRevision = brandString<RevisionId>('revision_99999999999999999999999999999999')
    const host = createCaseHostWriter(ctx.patentCase)
    const write = await ctx.patentCase.beginOperation(operation())
    const bytes = new TextEncoder().encode('{"uncommitted":true}')
    const object = await host.putCaseObject(write.context, workspace, bytes)
    await host.putCaseRecord(write.context, workspace, record('case.revision', {
      revisionId: uncommittedRevision,
      resourceId: figureResourceId,
      parentRevisionIds: [],
      snapshotDigest: object.digest,
      mediaType: 'application/json',
      byteLength: bytes.byteLength,
      domainRecordIds: [],
    }))
    await expect(resolve({ baseRevisions: [{ resourceId: figureResourceId, revisionId: uncommittedRevision }] }))
      .rejects.toMatchObject({ code: 'REFERENCE_MISSING' })

    const summaries = await ctx.patentCase.listCaseRevisions(workspace, matterId, figureResourceId)
    const committed = summaries.find(item => item.revisionId === figureRevisionId)
    expect(committed).toBeDefined()
    for (const [contentStatus, code] of [
      ['waiting', 'CONTENT_WAITING'],
      ['corrupt', 'CONTENT_CORRUPT'],
      ['cleared', 'CONTENT_CLEARED'],
    ] as const) {
      const list = vi.spyOn(ctx.patentCase, 'listCaseRevisions').mockResolvedValueOnce([
        { ...committed!, contentStatus },
      ])
      await expect(resolve({ baseRevisions: [{ resourceId: figureResourceId, revisionId: figureRevisionId }] }))
        .rejects.toMatchObject({ code })
      list.mockRestore()
    }
  })

  it('resolves the current workbench head after a capability-bearing project commit', async () => {
    const { ctx, workspace } = await fixture()
    const host = createCaseHostWriter(ctx.patentCase)
    const projectOperation = await ctx.patentCase.beginOperation(operation())
    const projectRecord = await host.putCaseRecord(projectOperation.context, workspace, {
      ...record('patent.application.project', {
        schemaVersion: 1,
        projectId: 'project_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        title: '政策兼容项目',
        applicationType: 'invention',
        operationId: projectOperation.context.operationId,
        requestDigest: canonicalDigest({
          schemaVersion: 1,
          kind: 'patent.application.project.create',
          matterId: projectOperation.context.matterId,
          projectId: 'project_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
          title: '政策兼容项目',
          applicationType: 'invention',
        }),
      }),
      requires: [APPLICATION_PROJECT_CAPABILITY],
    }, { capabilities: [APPLICATION_PROJECT_CAPABILITY] })
    const projectCommit = await host.publishCaseCommit(projectOperation.context, workspace, record('case.commit', {
      operationId: projectOperation.context.operationId,
      parentCommitIds: [],
      revisions: [],
      recordRefs: [projectRecord.digest],
      restrictionGeneration: 0,
    }), { capabilities: [APPLICATION_PROJECT_CAPABILITY] })
    await addFigureProjection(ctx, workspace, matterId, {
      capabilities: [APPLICATION_PROJECT_CAPABILITY],
      parentCommitIds: [projectCommit.digest],
    })
    const agent = await makeAgent(ctx, workspace, 'managed-operation-capability-parent')
    await ctx.patentCasePolicy.bindSession(agent, { workspaceRoot: workspace, matterId })
    const resolved = await ctx.patentCasePolicy.resolveManagedToolOperation(managedExecution(agent), {
      action: 'figure.verify',
      request: {},
      caseId: String(matterId),
      targetDomainType,
    })
    expect(resolved?.operation.baseRevisions).toEqual([{
      resourceId: figureResourceId,
      revisionId: figureRevisionId,
    }])
  })

  it('binds an unbound Session from the uniquely located adopted Matter and rejects a conflicting case', async () => {
    const { ctx, workspace } = await fixture()
    await addFigureProjection(ctx, workspace)
    const agent = await makeAgent(ctx, workspace, 'managed-operation-bind')
    const run = managedToolOperationProbe(ctx)
    const request: ManagedToolOperationRequest = {
      action: 'figure.review',
      request: { case_id: String(matterId) },
      caseId: String(matterId),
      targetDomainType,
    }

    const bound = await run(agent, request, 'scope-bind')
    expect(bound.result.isError).toBe(false)
    expect(bound.resolved?.operation.matterId).toBe(matterId)
    await expect(ctx.patentCasePolicy.readSessionBinding(agent.session)).resolves.toMatchObject({
      kind: 'bound',
      binding: { workspaceRoot: workspace, matterId },
    })

    const conflict = await run(agent, { ...request, caseId: String(secondMatterId) }, 'scope-conflict')
    expect(conflict.result).toMatchObject({ isError: true, error: { info: { code: 'POLICY_DENIED' } } })
  })

  it('keeps legacy case ids on the old path and rejects unadopted Matter ids and missing target resources', async () => {
    const { ctx, workspace } = await fixture()
    const legacy = await makeAgent(ctx, workspace, 'managed-operation-legacy')
    const unadopted = await makeAgent(ctx, workspace, 'managed-operation-unadopted')
    const missingTarget = await makeAgent(ctx, workspace, 'managed-operation-missing-target')
    await ctx.patentCasePolicy.bindSession(missingTarget, { workspaceRoot: workspace, matterId })
    const run = managedToolOperationProbe(ctx)

    const old = await run(legacy, { action: 'figure.verify', request: {}, caseId: 'legacy-case', targetDomainType })
    expect(old.result.isError).toBe(false)
    expect(old.resolved).toBeUndefined()

    const absent = await run(unadopted, {
      action: 'figure.verify',
      request: {},
      caseId: String(secondMatterId),
      targetDomainType,
    })
    expect(absent.result).toMatchObject({ isError: true, error: { info: { code: 'CASE_NOT_ADOPTED' } } })

    const missing = await run(missingTarget, {
      action: 'figure.verify',
      request: {},
      caseId: String(matterId),
      targetDomainType,
    })
    expect(missing.result).toMatchObject({ isError: true, error: { info: { code: 'REFERENCE_MISSING' } } })
  })

  it('refuses a managed-looking case when the case service is unavailable', async () => {
    const { ctx, workspace } = await fixture({ mountPatentCase: false })
    const agent = await makeAgent(ctx, workspace, 'managed-operation-no-service')
    const run = managedToolOperationProbe(ctx)
    const result = await run(agent, {
      action: 'figure.verify',
      request: {},
      caseId: String(matterId),
      targetDomainType,
    })
    expect(result.result).toMatchObject({ isError: true, error: { info: { code: 'SERVICE_UNAVAILABLE' } } })
  })

  it('refuses ambiguous target resources, branches, duplicate cases, and invalid bindings', async () => {
    const { ctx, workspace } = await fixture()
    const agent = await makeAgent(ctx, workspace, 'managed-operation-guards')
    await ctx.patentCasePolicy.bindSession(agent, { workspaceRoot: workspace, matterId })
    const request: ManagedToolOperationRequest = {
      action: 'figure.verify',
      request: {},
      caseId: String(matterId),
      targetDomainType,
    }

    await addFigureProjection(ctx, workspace)
    const host = createCaseHostWriter(ctx.patentCase)
    const secondResourceId = brandString<ResourceId>('resource_66666666666666666666666666666666')
    const secondRevisionId = brandString<RevisionId>('revision_66666666666666666666666666666666')
    const second = await ctx.patentCase.beginOperation(operation())
    await host.putCaseRecord(second.context, workspace, record('case.resource', {
      resourceId: secondResourceId,
      scope: 'shared',
      domainType: targetDomainType,
      operationId: second.context.operationId,
    }))
    const secondBytes = new TextEncoder().encode('{"second":true}')
    const secondObject = await host.putCaseObject(second.context, workspace, secondBytes)
    await host.putCaseRecord(second.context, workspace, record('case.revision', {
      revisionId: secondRevisionId,
      resourceId: secondResourceId,
      parentRevisionIds: [],
      snapshotDigest: secondObject.digest,
      mediaType: 'application/json',
      byteLength: secondBytes.byteLength,
      domainRecordIds: [],
    }))
    await host.publishCaseCommit(second.context, workspace, record('case.commit', {
      operationId: second.context.operationId,
      parentCommitIds: [],
      revisions: [{ resourceId: secondResourceId, revisionId: secondRevisionId }],
      recordRefs: [],
      restrictionGeneration: 0,
    }))
    await expect(ctx.patentCasePolicy.resolveManagedToolOperation(managedExecution(agent), request))
      .rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })

    const branched = await fixture()
    await addFigureProjection(branched.ctx, branched.workspace)
    await addSecondFigureHead(branched.ctx, branched.workspace)
    const branchAgent = await makeAgent(branched.ctx, branched.workspace, 'managed-operation-branch')
    await branched.ctx.patentCasePolicy.bindSession(branchAgent, { workspaceRoot: branched.workspace, matterId })
    await expect(branched.ctx.patentCasePolicy.resolveManagedToolOperation(managedExecution(branchAgent), request))
      .rejects.toMatchObject({ code: 'REVISION_STALE' })

    const empty = await fixture()
    await addFigureProjection(empty.ctx, empty.workspace, matterId, { commit: false })
    const emptyAgent = await makeAgent(empty.ctx, empty.workspace, 'managed-operation-empty-target')
    await empty.ctx.patentCasePolicy.bindSession(emptyAgent, { workspaceRoot: empty.workspace, matterId })
    await expect(empty.ctx.patentCasePolicy.resolveManagedToolOperation(managedExecution(emptyAgent), request))
      .rejects.toMatchObject({ code: 'REFERENCE_MISSING' })

    const orphaned = await fixture()
    await addFigureProjection(orphaned.ctx, orphaned.workspace)
    const orphanHost = createCaseHostWriter(orphaned.ctx.patentCase)
    const orphan = await orphaned.ctx.patentCase.beginOperation(operation())
    await orphanHost.putCaseRecord(orphan.context, orphaned.workspace, record('case.resource', {
      resourceId: brandString<ResourceId>('resource_66666666666666666666666666666666'),
      scope: 'shared',
      domainType: targetDomainType,
      operationId: orphan.context.operationId,
    }))
    const orphanedAgent = await makeAgent(orphaned.ctx, orphaned.workspace, 'managed-operation-orphaned-target')
    await orphaned.ctx.patentCasePolicy.bindSession(orphanedAgent, { workspaceRoot: orphaned.workspace, matterId })
    const orphanResolved = await orphaned.ctx.patentCasePolicy.resolveManagedToolOperation(managedExecution(orphanedAgent), request)
    expect(orphanResolved?.operation.baseRevisions).toEqual([{ resourceId: figureResourceId, revisionId: figureRevisionId }])

    const duplicateAgent = await makeAgent(ctx, workspace, 'managed-operation-invalid-binding')
    duplicateAgent.session.append('patent-case/session-binding', {
      schemaVersion: 1,
      workspaceRoot: workspace,
      matterId,
    })
    duplicateAgent.session.append('patent-case/session-binding', {
      schemaVersion: 1,
      workspaceRoot: workspace,
      matterId: secondMatterId,
    })
    await expect(ctx.patentCasePolicy.resolveManagedToolOperation(managedExecution(duplicateAgent), request))
      .rejects.toMatchObject({ code: 'POLICY_DENIED' })
  })

  it('keeps a Matter-shaped id on the legacy path when no managed workspace is configured', async () => {
    const ctx = await policyConfigContext({})
    const agent = await makeAgent(ctx, undefined, 'managed-operation-no-workspaces')
    await expect(ctx.patentCasePolicy.resolveManagedToolOperation({
      name: 'managed_tool_operation_probe',
      callId: brandString<ToolCallId>('no-agent-scope-call'),
      signal: new AbortController().signal,
    }, {
      action: 'figure.verify',
      request: {},
      caseId: String(matterId),
      targetDomainType,
    })).resolves.toBeUndefined()
    await expect(ctx.patentCasePolicy.resolveManagedToolOperation(managedExecution(agent), {
      action: 'figure.verify',
      request: {},
      caseId: String(matterId),
      targetDomainType,
    })).resolves.toBeUndefined()
  })

  it('refuses an unbound adapted operation without a managed case after managed mode activation', async () => {
    const { ctx, workspace } = await fixture()
    await ctx.patentCase.activateManagedLocalWorkspace(workspace)
    const agent = await makeAgent(ctx, workspace, 'managed-operation-no-case-id')
    const base = { action: 'figure.verify', request: {}, targetDomainType }
    await expect(ctx.patentCasePolicy.resolveManagedToolOperation(managedExecution(agent), base))
      .rejects.toMatchObject({ code: 'CASE_NOT_ADOPTED' })
    await expect(ctx.patentCasePolicy.resolveManagedToolOperation(managedExecution(agent), {
      ...base,
      caseId: 'legacy-case',
    })).rejects.toMatchObject({ code: 'CASE_NOT_ADOPTED' })
  })

  it('skips adapted operations without a resolvable workspace and reports missing patentCase service', async () => {
    const noWorkspace = await fixture({ withWorkingDirectory: false })
    const run = managedToolOperationProbe(noWorkspace.ctx)
    const uncategorizedAgent = await makeAgent(noWorkspace.ctx, undefined, 'adapted-without-workspace')
    const skipped = await run(uncategorizedAgent, {
      action: 'figure.verify',
      request: {},
      targetDomainType,
    }, 'adapted-without-workspace-call')
    expect(skipped.result.isError).toBe(false)
    expect(skipped.resolved).toBeUndefined()

    const otherWorkspace = await tempDirectory('dsh-case-policy-other-workspace-')
    const withoutService = await fixture({
      mountPatentCase: false,
      additionalWorkspaces: [otherWorkspace],
    })
    const agent = await makeAgent(withoutService.ctx, withoutService.workspace, 'adapted-without-service')
    const base: ManagedToolOperationRequest = { action: 'figure.verify', request: {}, targetDomainType }
    await expect(withoutService.ctx.patentCasePolicy.resolveManagedToolOperation(managedExecution(agent), base))
      .rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' })
    await expect(withoutService.ctx.patentCasePolicy.resolveManagedToolOperation(managedExecution(agent), {
      ...base,
      caseId: String(matterId),
    })).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' })
  })

  it('requires an adopted case id for adapted tools in managed-local workspaces', async () => {
    const { ctx, workspace } = await fixture()
    await ctx.patentCase.activateManagedLocalWorkspace(workspace)
    let calls = 0
    ctx.tools.register(defineTool({
      name: 'adapted_case_probe',
      description: 'adapted case probe',
      parameters: { case_id: { type: 'string' } },
      output: {
        schema: { type: 'object', additionalProperties: false, properties: { ok: { type: 'boolean', required: true } } },
        render: () => [{ type: 'text', text: 'ok' }],
      },
      execute: async () => {
        calls += 1
        return { ok: true }
      },
    }))
    declareWrite(ctx, 'adapted_case_probe')
    ctx.tools.register(defineTool({
      name: 'adapted_argument_probe',
      description: 'adapted argument probe',
      parameters: {},
      output: {
        schema: { type: 'object', additionalProperties: false, properties: { ok: { type: 'boolean', required: true } } },
        render: () => [{ type: 'text', text: 'ok' }],
      },
      execute: async () => {
        calls += 1
        return { ok: true }
      },
    }))
    declareWrite(ctx, 'adapted_argument_probe')
    ctx.tools.register(defineTool({
      name: 'adapted_fallback_probe',
      description: 'adapted fallback probe',
      parameters: { case_id: { type: 'string' } },
      output: {
        schema: { type: 'object', additionalProperties: false, properties: { ok: { type: 'boolean', required: true } } },
        render: () => [{ type: 'text', text: 'ok' }],
      },
      execute: async () => {
        calls += 1
        return { ok: true }
      },
    }))
    ctx.patentCasePolicy.registerManagedToolDeclaration({
      name: 'adapted_fallback_probe',
      owner: 'policy-test',
      category: 'managed-write',
      caseAccess: 'write',
      baseRevisionMode: 'case-level',
      parseRequest: () => ({ kind: 'managed-operation', action: 'policy.test', caseLevel: true }),
    })
    const agent = await makeAgent(ctx, workspace, 'managed-local-adapted-probe')

    expect(await call(ctx, agent, 'adapted_case_probe', { case_id: String(matterId) })).toMatchObject({ isError: false })
    expect(calls).toBe(1)
    expect(await call(ctx, agent, 'adapted_fallback_probe', { case_id: String(matterId) }))
      .toMatchObject({ isError: false })
    expect(calls).toBe(2)
    expect(await call(ctx, agent, 'adapted_case_probe', { case_id: String(secondMatterId) }))
      .toMatchObject({ isError: true, error: { info: { code: 'CASE_NOT_ADOPTED' } } })
    expect(await call(ctx, agent, 'adapted_case_probe', { case_id: 'legacy-case' }))
      .toMatchObject({ isError: true, error: { info: { code: 'CASE_NOT_ADOPTED' } } })
    expect(await call(ctx, agent, 'adapted_argument_probe', { case_id: 123 }))
      .toMatchObject({ isError: true, error: { info: { code: 'CASE_NOT_ADOPTED' } } })
    expect(await call(ctx, agent, 'adapted_argument_probe', null))
      .toMatchObject({ isError: true, error: { info: { code: 'CASE_NOT_ADOPTED' } } })
    expect(calls).toBe(2)
  })

  it('leaves writes outside configured workspaces on the legacy path without patentCase', async () => {
    const { ctx, workspace } = await fixture({ mountPatentCase: false })
    const outside = await tempDirectory('dsh-case-policy-outside-write-')
    const agent = await makeAgent(ctx, workspace, 'legacy-write-without-case-service')
    expect(await call(ctx, agent, 'write', { file_path: join(outside, 'outside.md'), content: 'x' }))
      .toMatchObject({ isError: false })
  })
})

describe('declarative managed-tool admission', () => {
  function probeTool(name: string, bodies: Map<string, number>, access?: 'file' | 'network' | 'interactive') {
    return defineTool({
      name,
      ...(access === undefined ? {} : { access }),
      description: name,
      parameters: access === 'file' ? { file_path: { type: 'string', required: true } } : {},
      output: {
        schema: { type: 'object', additionalProperties: false, properties: { ok: { type: 'boolean', required: true } } },
        render: () => [{ type: 'text', text: 'ok' }],
      },
      execute: async () => {
        bodies.set(name, (bodies.get(name) ?? 0) + 1)
        return { ok: true }
      },
    })
  }

  it('admits pure-compute and read-only tools, enforces read-only restrictions, and explains explicit denials', async () => {
    const { ctx, workspace, bodies } = await fixture()
    const agent = await makeAgent(ctx, workspace, 'decl-admitted')
    await ctx.patentCasePolicy.bindSession(agent, { workspaceRoot: workspace, matterId })
    declarePure(ctx, 'draft_claims')
    let parserArgs: unknown
    declareReadOnly(ctx, 'patent_search', (args) => {
      parserArgs = args
      return {
        kind: 'case-restriction',
        action: 'network.fetch',
        purposes: ['search', 'patent_search'],
        recipients: ['remote', 'patent_search'],
      }
    })
    expect(await call(ctx, agent, 'draft_claims', {})).toMatchObject({ isError: false })
    expect(await call(ctx, agent, 'patent_search', { query: 'x' })).toMatchObject({ isError: false })
    expect(parserArgs).toEqual({ query: 'x' })
    expect(bodies.get('draft_claims')).toBe(1)
    expect(bodies.get('patent_search')).toBe(1)

    await addRestriction(ctx, workspace, [{ ruleId: 'no-network', effect: 'deny', action: 'network.fetch' }])
    expect(await call(ctx, agent, 'patent_search', { query: 'y' }))
      .toMatchObject({ isError: true, error: { info: { code: 'POLICY_DENIED' } } })
    expect(bodies.get('patent_search')).toBe(1)

    declareDenied(ctx, 'generate_patent_figure', '旧路径直接写文件')
    const denied = await call(ctx, agent, 'generate_patent_figure', {})
    expect(denied).toMatchObject({ isError: true, error: { info: { code: 'TOOL_NOT_ADAPTED' } } })
    expect(denied.content.map(block => block.type === 'text' ? block.text : '').join('\n'))
      .toContain('旧路径直接写文件')
    expect(bodies.get('generate_patent_figure') ?? 0).toBe(0)

    expect(await call(ctx, agent, 'search_patent_figure', {}))
      .toMatchObject({ isError: true, error: { info: { code: 'TOOL_NOT_ADAPTED' } } })
    expect(bodies.get('search_patent_figure') ?? 0).toBe(0)
  })

  it('keeps explicit-deny tools on the legacy path when no managed case governs the workspace', async () => {
    const { ctx, workspace, bodies } = await fixture({ initializeCase: false })
    declareDenied(ctx, 'generate_patent_figure', '旧路径直接写文件')
    const agent = await makeAgent(ctx, workspace, 'decl-legacy')
    expect(await call(ctx, agent, 'generate_patent_figure', {})).toMatchObject({ isError: false })
    expect(bodies.get('generate_patent_figure')).toBe(1)
  })

  it('enforces declared case reads and refuses unbound sessions in governed workspaces', async () => {
    const { ctx, workspace, bodies } = await fixture()
    ctx.tools.register(probeTool('case_read_probe', bodies))
    ctx.tools.register(probeTool('network_read_probe', bodies))
    ctx.tools.register(probeTool('local_read_probe', bodies))
    declareReadOnly(ctx, 'case_read_probe', () => ({
      kind: 'case-restriction',
      action: 'figure.search',
      purposes: ['search', 'case_read_probe'],
    }), 'read')
    declareReadOnly(ctx, 'network_read_probe', () => ({
      kind: 'case-restriction',
      action: 'network.fetch',
      purposes: ['search', 'network_read_probe'],
      recipients: ['remote', 'network_read_probe'],
    }))
    declareReadOnly(ctx, 'local_read_probe')

    const unbound = await makeAgent(ctx, workspace, 'decl-unbound-governed')
    expect(await call(ctx, unbound, 'case_read_probe', {}))
      .toMatchObject({ isError: true, error: { info: { code: 'CASE_NOT_ADOPTED' } } })
    expect(await call(ctx, unbound, 'network_read_probe', {}))
      .toMatchObject({ isError: true, error: { info: { code: 'CASE_NOT_ADOPTED' } } })
    expect(bodies.get('case_read_probe') ?? 0).toBe(0)
    expect(bodies.get('network_read_probe') ?? 0).toBe(0)

    const bound = await makeAgent(ctx, workspace, 'decl-bound-case-read')
    await ctx.patentCasePolicy.bindSession(bound, { workspaceRoot: workspace, matterId })
    await addRestriction(ctx, workspace, [
      { ruleId: 'no-figure-read', effect: 'deny', action: 'figure.search' },
      { ruleId: 'no-network', effect: 'deny', action: 'network.fetch' },
    ])
    expect(await call(ctx, bound, 'case_read_probe', {}))
      .toMatchObject({ isError: true, error: { info: { code: 'POLICY_DENIED' } } })
    expect(await call(ctx, bound, 'network_read_probe', {}))
      .toMatchObject({ isError: true, error: { info: { code: 'POLICY_DENIED' } } })
    expect(await call(ctx, bound, 'local_read_probe', {}))
      .toMatchObject({ isError: false })
    expect(bodies.get('case_read_probe') ?? 0).toBe(0)
    expect(bodies.get('network_read_probe') ?? 0).toBe(0)
    expect(bodies.get('local_read_probe')).toBe(1)
  })

  it('rejects malformed and duplicate declarations at registration', async () => {
    const { ctx } = await fixture()
    expect(() => ctx.patentCasePolicy.registerManagedToolDeclaration({
      name: ' ',
      owner: 'test',
      category: 'pure-compute',
      caseAccess: 'none',
      baseRevisionMode: 'none',
    })).toThrow(/must not be empty/)
    expect(() => ctx.patentCasePolicy.registerManagedToolDeclaration({
      name: 'bad-pure',
      owner: 'test',
      category: 'pure-compute',
      caseAccess: 'write',
      baseRevisionMode: 'none',
    })).toThrow(/caseAccess none/)
    expect(() => ctx.patentCasePolicy.registerManagedToolDeclaration({
      name: 'bad-pure-base',
      owner: 'test',
      category: 'pure-compute',
      caseAccess: 'none',
      baseRevisionMode: 'current-head',
    })).toThrow(/baseRevisionMode none/)
    expect(() => ctx.patentCasePolicy.registerManagedToolDeclaration({
      name: 'bad-pure-extra',
      owner: 'test',
      category: 'pure-compute',
      caseAccess: 'none',
      resourceDomain: 'domain',
      baseRevisionMode: 'none',
    })).toThrow(/cannot declare a resource domain/)
    expect(() => ctx.patentCasePolicy.registerManagedToolDeclaration({
      name: 'bad-owner',
      owner: ' ',
      category: 'pure-compute',
      caseAccess: 'none',
      baseRevisionMode: 'none',
    })).toThrow(/owner must not be empty/)
    expect(() => ctx.patentCasePolicy.registerManagedToolDeclaration({
      name: 'bad-write',
      owner: 'test',
      category: 'managed-write',
      caseAccess: 'write',
      resourceDomain: 'domain',
      baseRevisionMode: 'current-head',
    })).toThrow(/request parser/)
    expect(() => ctx.patentCasePolicy.registerManagedToolDeclaration({
      name: 'bad-read',
      owner: 'test',
      category: 'read-only',
      caseAccess: 'read',
      baseRevisionMode: 'none',
    })).toThrow(/request parser/)
    expect(() => ctx.patentCasePolicy.registerManagedToolDeclaration({
      name: 'bad-read-write',
      owner: 'test',
      category: 'read-only',
      caseAccess: 'write',
      baseRevisionMode: 'none',
    })).toThrow(/cannot write case content/)
    expect(() => ctx.patentCasePolicy.registerManagedToolDeclaration({
      name: 'bad-read-base',
      owner: 'test',
      category: 'read-only',
      caseAccess: 'none',
      baseRevisionMode: 'current-head',
    })).toThrow(/baseRevisionMode none/)
    expect(() => ctx.patentCasePolicy.registerManagedToolDeclaration({
      name: 'bad-read-domain',
      owner: 'test',
      category: 'read-only',
      caseAccess: 'none',
      resourceDomain: 'domain',
      baseRevisionMode: 'none',
    })).toThrow(/cannot declare a resource domain/)
    expect(() => ctx.patentCasePolicy.registerManagedToolDeclaration({
      name: 'bad-read-deny',
      owner: 'test',
      category: 'read-only',
      caseAccess: 'none',
      baseRevisionMode: 'none',
      denyReason: 'reason',
    })).toThrow(/denial reason/)
    expect(() => ctx.patentCasePolicy.registerManagedToolDeclaration({
      name: 'bad-write-access',
      owner: 'test',
      category: 'managed-write',
      caseAccess: 'read',
      baseRevisionMode: 'case-level',
      parseRequest: () => ({ kind: 'managed-operation', action: 'write', caseLevel: true }),
    })).toThrow(/caseAccess write/)
    expect(() => ctx.patentCasePolicy.registerManagedToolDeclaration({
      name: 'bad-write-base',
      owner: 'test',
      category: 'managed-write',
      caseAccess: 'write',
      baseRevisionMode: 'none',
      parseRequest: () => ({ kind: 'managed-operation', action: 'write', caseLevel: true }),
    })).toThrow(/base revision mode/)
    expect(() => ctx.patentCasePolicy.registerManagedToolDeclaration({
      name: 'bad-write-domain',
      owner: 'test',
      category: 'managed-write',
      caseAccess: 'write',
      baseRevisionMode: 'current-head',
      parseRequest: () => ({ kind: 'managed-operation', action: 'write' }),
    })).toThrow(/require a resource domain/)
    expect(() => ctx.patentCasePolicy.registerManagedToolDeclaration({
      name: 'bad-write-deny',
      owner: 'test',
      category: 'managed-write',
      caseAccess: 'write',
      baseRevisionMode: 'case-level',
      denyReason: 'reason',
      parseRequest: () => ({ kind: 'managed-operation', action: 'write', caseLevel: true }),
    })).toThrow(/denial reason/)
    expect(() => ctx.patentCasePolicy.registerManagedToolDeclaration({
      name: 'bad-deny',
      owner: 'test',
      category: 'explicit-deny',
      caseAccess: 'none',
      baseRevisionMode: 'none',
    })).toThrow(/denial reason/)
    expect(() => ctx.patentCasePolicy.registerManagedToolDeclaration({
      name: 'bad-deny-domain',
      owner: 'test',
      category: 'explicit-deny',
      caseAccess: 'none',
      resourceDomain: 'domain',
      baseRevisionMode: 'none',
      denyReason: '旧路径',
    })).toThrow(/cannot declare a resource domain/)
    expect(() => declareDenied(ctx, 'write')).toThrow(/built-in tool/)
    declarePure(ctx, 'draft_claims')
    expect(() => declareCoordination(ctx, 'draft_claims')).toThrow(/already registered/)
  })

  it('serializes declarations in exact-name order with optional fields', async () => {
    const { ctx } = await fixture()
    ctx.patentCasePolicy.registerManagedToolDeclaration({
      name: 'alpha_write',
      owner: 'policy-test',
      category: 'managed-write',
      caseAccess: 'write',
      resourceDomain: 'domain-a',
      baseRevisionMode: 'current-head',
      parseRequest: () => ({ kind: 'managed-operation', action: 'write', targetDomainType: 'domain-a' }),
    })
    const disposePure = declarePure(ctx, 'middle_pure')
    declareDenied(ctx, 'zeta_denied', '旧路径')
    const names = new Set(['alpha_write', 'middle_pure', 'zeta_denied'])
    const declarations = ctx.patentCasePolicy.readManagedToolDeclarations()
      .filter(declaration => names.has(declaration.name))
    expect(declarations).toEqual([
      {
        name: 'alpha_write',
        owner: 'policy-test',
        category: 'managed-write',
        caseAccess: 'write',
        resourceDomain: 'domain-a',
        baseRevisionMode: 'current-head',
        requestParser: true,
      },
      {
        name: 'middle_pure',
        owner: 'policy-test',
        category: 'pure-compute',
        caseAccess: 'none',
        baseRevisionMode: 'none',
        requestParser: false,
      },
      {
        name: 'zeta_denied',
        owner: 'policy-test',
        category: 'explicit-deny',
        caseAccess: 'none',
        baseRevisionMode: 'none',
        requestParser: false,
        denyReason: '旧路径',
      },
    ])
    disposePure()
    disposePure()
  })

  it('handles parser failures and unbound restriction checks without bypassing them', async () => {
    const { ctx, workspace, bodies } = await fixture()
    ctx.tools.register(probeTool('throwing_read_probe', bodies))
    ctx.tools.register(probeTool('non_error_read_probe', bodies))
    ctx.tools.register(probeTool('empty_read_probe', bodies))
    ctx.tools.register(probeTool('wrong_kind_write_probe', bodies))
    ctx.tools.register(probeTool('bare_read_probe', bodies))
    ctx.tools.register(probeTool('outside_read_probe', bodies))
    declareReadOnly(ctx, 'throwing_read_probe', () => {
      throw new Error('解析失败')
    })
    declareReadOnly(ctx, 'non_error_read_probe', () => {
      const failure: unknown = '非 Error 失败'
      throw failure
    })
    declareReadOnly(ctx, 'empty_read_probe', () => undefined)
    ctx.patentCasePolicy.registerManagedToolDeclaration({
      name: 'wrong_kind_write_probe',
      owner: 'policy-test',
      category: 'managed-write',
      caseAccess: 'write',
      baseRevisionMode: 'case-level',
      parseRequest: () => ({ kind: 'case-restriction', action: 'wrong' }),
    })
    declareReadOnly(ctx, 'bare_read_probe', () => ({ kind: 'case-restriction', action: 'bare.read' }))
    declareReadOnly(ctx, 'outside_read_probe', () => ({ kind: 'case-restriction', action: 'outside.read' }))

    const bound = await makeAgent(ctx, workspace, 'decl-parser-bound')
    await ctx.patentCasePolicy.bindSession(bound, { workspaceRoot: workspace, matterId })
    for (const name of ['throwing_read_probe', 'non_error_read_probe', 'empty_read_probe', 'wrong_kind_write_probe']) {
      const result = await call(ctx, bound, name, {})
      expect(result, name).toMatchObject({ isError: true, error: { info: { code: 'POLICY_DENIED' } } })
      expect(bodies.get(name) ?? 0, name).toBe(0)
    }
    expect(await call(ctx, bound, 'bare_read_probe', {})).toMatchObject({ isError: false })
    expect(bodies.get('bare_read_probe')).toBe(1)

    const outside = await tempDirectory('dsh-case-policy-outside-read-')
    const unbound = await makeAgent(ctx, outside, 'decl-parser-outside-unbound')
    expect(await call(ctx, unbound, 'outside_read_probe', {})).toMatchObject({ isError: false })
    expect(await call(ctx, undefined, 'outside_read_probe', {}, 'outside-read-no-agent'))
      .toMatchObject({ isError: false })
    expect(bodies.get('outside_read_probe')).toBe(2)
  })

  it('rejects base-mode mismatches and accepts matching new resources', async () => {
    const { ctx, workspace, bodies } = await fixture()
    const agent = await makeAgent(ctx, workspace, 'decl-mismatch-modes')
    await ctx.patentCasePolicy.bindSession(agent, { workspaceRoot: workspace, matterId })
    const mismatches: readonly Omit<ManagedToolDeclaration, 'name' | 'owner'>[] = [
      {
        category: 'managed-write',
        caseAccess: 'write',
        resourceDomain: 'domain-a',
        baseRevisionMode: 'current-head',
        parseRequest: () => ({ kind: 'managed-operation', action: ' ', targetDomainType: 'domain-a' }),
      },
      {
        category: 'managed-write',
        caseAccess: 'write',
        resourceDomain: 'domain-a',
        baseRevisionMode: 'current-head',
        parseRequest: () => ({
          kind: 'managed-operation',
          action: 'write',
          targetDomainType: 'domain-a',
          caseLevel: true,
        }),
      },
      {
        category: 'managed-write',
        caseAccess: 'write',
        baseRevisionMode: 'case-level',
        parseRequest: () => ({ kind: 'managed-operation', action: 'write' }),
      },
      {
        category: 'managed-write',
        caseAccess: 'write',
        baseRevisionMode: 'case-level',
        parseRequest: () => ({
          kind: 'managed-operation',
          action: 'write',
          caseLevel: true,
          targetDomainType: 'domain-a',
        }),
      },
      {
        category: 'managed-write',
        caseAccess: 'write',
        baseRevisionMode: 'case-level',
        parseRequest: () => ({
          kind: 'managed-operation',
          action: 'write',
          caseLevel: true,
          baseRevisions: [{
            resourceId: brandString<ResourceId>('resource_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'),
            revisionId: brandString<RevisionId>('revision_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'),
          }],
        }),
      },
      {
        category: 'managed-write',
        caseAccess: 'write',
        baseRevisionMode: 'case-level',
        parseRequest: () => ({
          kind: 'managed-operation',
          action: 'write',
          caseLevel: true,
          newResources: [{ domainType: 'domain-a' }],
        }),
      },
      {
        category: 'managed-write',
        caseAccess: 'write',
        resourceDomain: 'domain-a',
        baseRevisionMode: 'explicit',
        parseRequest: () => ({
          kind: 'managed-operation',
          action: 'write',
          baseRevisions: [],
          newResources: [],
        }),
      },
      {
        category: 'managed-write',
        caseAccess: 'write',
        resourceDomain: 'domain-a',
        baseRevisionMode: 'explicit',
        parseRequest: () => ({
          kind: 'managed-operation',
          action: 'write',
          newResources: [{ domainType: ' ' }],
        }),
      },
    ]
    for (const [index, declaration] of mismatches.entries()) {
      const name = `mismatch_mode_probe_${String(index)}`
      ctx.tools.register(probeTool(name, bodies))
      ctx.patentCasePolicy.registerManagedToolDeclaration({
        ...declaration,
        name,
        owner: 'policy-test',
      })
      expect(await call(ctx, agent, name, {}), name)
        .toMatchObject({ isError: true, error: { info: { code: 'POLICY_DENIED' } } })
      expect(bodies.get(name) ?? 0, name).toBe(0)
    }

    const matchingDeclarations: readonly (readonly [string, Omit<ManagedToolDeclarationInput, 'name'>])[] = [
      ['matching_new_resource_probe', {
        category: 'managed-write',
        caseAccess: 'write',
        resourceDomain: 'domain-a',
        baseRevisionMode: 'explicit',
        parseRequest: () => ({
          kind: 'managed-operation',
          action: 'write',
          newResources: [{ domainType: 'domain-a' }],
        }),
      }],
      ['empty_case_level_probe', {
        category: 'managed-write',
        caseAccess: 'write',
        baseRevisionMode: 'case-level',
        parseRequest: () => ({
          kind: 'managed-operation',
          action: 'write',
          caseLevel: true,
          baseRevisions: [],
          newResources: [],
        }),
      }],
    ]
    for (const [name, declaration] of matchingDeclarations) {
      ctx.tools.register(probeTool(name, bodies))
      ctx.patentCasePolicy.registerManagedToolDeclaration({
        ...declaration,
        name,
        owner: 'policy-test',
      })
      expect(await call(ctx, agent, name, {}), name).toMatchObject({ isError: false })
      expect(bodies.get(name), name).toBe(1)
    }
  })

  it('fails at the first reachable point when a parser disagrees with its declaration', async () => {
    const { ctx, workspace, bodies } = await fixture()
    const agent = await makeAgent(ctx, workspace, 'decl-mismatch')
    await ctx.patentCasePolicy.bindSession(agent, { workspaceRoot: workspace, matterId })
    ctx.tools.register(probeTool('mismatch_probe', bodies))
    declareReadOnly(ctx, 'mismatch_probe', () => ({ kind: 'managed-operation', action: 'wrong' }))
    expect(await call(ctx, agent, 'mismatch_probe', {}))
      .toMatchObject({ isError: true, error: { info: { code: 'POLICY_DENIED' } } })
    expect(bodies.get('mismatch_probe') ?? 0).toBe(0)

    ctx.tools.register(probeTool('domain_probe', bodies))
    ctx.patentCasePolicy.registerManagedToolDeclaration({
      name: 'domain_probe',
      owner: 'test',
      category: 'managed-write',
      caseAccess: 'write',
      resourceDomain: 'domain-a',
      baseRevisionMode: 'current-head',
      parseRequest: () => ({ kind: 'managed-operation', action: 'write', targetDomainType: 'domain-b' }),
    })
    expect(await call(ctx, agent, 'domain_probe', {}))
      .toMatchObject({ isError: true, error: { info: { code: 'POLICY_DENIED' } } })
    expect(bodies.get('domain_probe') ?? 0).toBe(0)

    ctx.tools.register(probeTool('explicit_probe', bodies))
    ctx.patentCasePolicy.registerManagedToolDeclaration({
      name: 'explicit_probe',
      owner: 'test',
      category: 'managed-write',
      caseAccess: 'write',
      resourceDomain: 'domain-a',
      baseRevisionMode: 'explicit',
      parseRequest: () => ({ kind: 'managed-operation', action: 'write', targetDomainType: 'domain-a' }),
    })
    expect(await call(ctx, agent, 'explicit_probe', {}))
      .toMatchObject({ isError: true, error: { info: { code: 'POLICY_DENIED' } } })
    expect(bodies.get('explicit_probe') ?? 0).toBe(0)

    ctx.tools.register(probeTool('new_resource_probe', bodies))
    ctx.patentCasePolicy.registerManagedToolDeclaration({
      name: 'new_resource_probe',
      owner: 'test',
      category: 'managed-write',
      caseAccess: 'write',
      resourceDomain: 'domain-a',
      baseRevisionMode: 'current-head',
      parseRequest: () => ({
        kind: 'managed-operation',
        action: 'write',
        newResources: [{ domainType: 'domain-a' }],
      }),
    })
    expect(await call(ctx, agent, 'new_resource_probe', {}))
      .toMatchObject({ isError: true, error: { info: { code: 'POLICY_DENIED' } } })
    expect(bodies.get('new_resource_probe') ?? 0).toBe(0)

    ctx.tools.register(probeTool('new_resource_domain_probe', bodies))
    ctx.patentCasePolicy.registerManagedToolDeclaration({
      name: 'new_resource_domain_probe',
      owner: 'test',
      category: 'managed-write',
      caseAccess: 'write',
      resourceDomain: 'domain-a',
      baseRevisionMode: 'explicit',
      parseRequest: () => ({
        kind: 'managed-operation',
        action: 'write',
        newResources: [{ domainType: 'domain-b' }],
      }),
    })
    expect(await call(ctx, agent, 'new_resource_domain_probe', {}))
      .toMatchObject({ isError: true, error: { info: { code: 'POLICY_DENIED' } } })
    expect(bodies.get('new_resource_domain_probe') ?? 0).toBe(0)
  })

  it('rejects a stale declaration when the same tool later registers with an access class', async () => {
    const { ctx, workspace, bodies } = await fixture()
    const agent = await makeAgent(ctx, workspace, 'decl-stale')
    await ctx.patentCasePolicy.bindSession(agent, { workspaceRoot: workspace, matterId })
    const disposeTool = ctx.tools.register(probeTool('stale_probe', bodies))
    const disposeDeclaration = declareWrite(ctx, 'stale_probe')
    expect(await call(ctx, agent, 'stale_probe', {})).toMatchObject({ isError: false })
    disposeTool()
    ctx.tools.register(probeTool('stale_probe', bodies, 'file'))
    expect(await call(ctx, agent, 'stale_probe', { file_path: 'file.txt' }))
      .toMatchObject({ isError: true, error: { info: { code: 'POLICY_DENIED' } } })
    expect(bodies.get('stale_probe')).toBe(1)
    disposeDeclaration()
    expect(ctx.patentCasePolicy.readManagedToolDeclarations().some(item => item.name === 'stale_probe')).toBe(false)
  })

  it('removes installed declarations when the owning plugin unloads', async () => {
    const { ctx, bodies } = await fixture()
    const fiber = await ctx.plugin({
      name: 'declaration-owner-probe',
      inject: ['tools'],
      apply(child: Context) {
        child.tools.register(probeTool('unload_probe', bodies))
        child.inject(['patentCasePolicy'], (scope) => {
          scope.effect(() => scope.patentCasePolicy.registerManagedToolDeclaration({
            name: 'unload_probe',
            owner: 'probe-owner',
            category: 'pure-compute',
            caseAccess: 'none',
            baseRevisionMode: 'none',
          }), 'probe-owner: unload_probe')
        })
      },
    })
    expect(ctx.tools.get('unload_probe')).toBeDefined()
    expect(ctx.patentCasePolicy.readManagedToolDeclarations()).toContainEqual(expect.objectContaining({
      name: 'unload_probe',
      owner: 'probe-owner',
      category: 'pure-compute',
      requestParser: false,
    }))
    await fiber.dispose()
    expect(ctx.tools.get('unload_probe')).toBeUndefined()
    expect(ctx.patentCasePolicy.readManagedToolDeclarations().some(item => item.name === 'unload_probe')).toBe(false)
  })
})
