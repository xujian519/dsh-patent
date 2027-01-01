import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry, { type Agent } from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { createTestAgent, MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import LlmRuntime, { type ToolCallId } from '@deepseek-ai/dsh-llm'
import PatentCase, {
  type Digest,
  type MatterId,
  type OperationId,
  type ResourceId,
  type RevisionId,
} from '@deepseek-ai/dsh-patent-case'
import { createCaseHostWriter } from '@deepseek-ai/dsh-patent-case/host'
import PatentCasePolicy from '@deepseek-ai/dsh-patent-case-policy'
import { putGateValidation, type CaseToolProducer, type CaseToolScope } from '@deepseek-ai/dsh-patent-case-tools'
import {
  approvalCaseId,
  signApprovalReceipt,
  type ApprovalReceipt,
  type SpecDraft,
} from '@deepseek-ai/dsh-patent-core'
import type { ManagedFilingScopeRequest } from '@deepseek-ai/dsh-patent-capabilities'
import { MANAGED_FILING_DRAFT_DOMAIN_TYPE } from '@deepseek-ai/dsh-patent-filing'
import { PatentKnowledge } from '@deepseek-ai/dsh-patent-knowledge'
import * as PatentDocument from '@deepseek-ai/dsh-patent-document'
import { putApprovalReceiptInStore } from '@deepseek-ai/dsh-patent-workflow/artifacts'
import type { SessionId } from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SessionStore from '@deepseek-ai/dsh-session-store'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import ToolRuntime, { defineTool, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import WorkingDirectory from '@deepseek-ai/dsh-working-directory'
import {
  createManagedApprovalVerifier,
  MANAGED_FIGURE_PROJECTION_DOMAIN_TYPE,
  resolveManagedToolScope,
} from '../src/managed-scope.ts'
import { managedFilingInputRequirements } from '../src/managed-gate.ts'
import { registerPatentTools } from '../src/wiring.ts'
import { createMemoryFigurePort } from './managed-scope-fixture.ts'
import { ApplicationProjectService } from '../src/application/project-service.ts'

const matterId = 'matter_11111111111111111111111111111111' as MatterId
const secondMatterId = 'matter_22222222222222222222222222222222' as MatterId
const resourceId = 'resource_11111111111111111111111111111111' as ResourceId
const revisionId = 'revision_11111111111111111111111111111111' as RevisionId
const producerRecord = {
  kind: 'service',
  id: 'patent-tools-managed-scope-test',
  version: '0.3.0',
  actorName: '测试用户',
  actorId: 'actor_11111111111111111111111111111111',
  deviceId: 'device_22222222222222222222222222222222',
} as const
const producer: CaseToolProducer = { id: 'patent-tools', version: '0.3.0', actorName: 'patent-tools' }
const roots: string[] = []
const contexts: Context[] = []
let sequence = 0

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

function operation(matter = matterId, action = 'test.write', restrictionGeneration = 0) {
  sequence += 1
  return {
    operationId: `operation_${sequence.toString(16).padStart(32, '0')}` as OperationId,
    requestDigest: `sha256:${sequence.toString(16).padStart(64, '0')}` as Digest,
    matterId: matter,
    projectId: null,
    baseRevisions: [],
    restrictionGeneration,
    action,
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

async function fixture(options: { readonly mountCase?: boolean; readonly mountPolicy?: boolean } = {}) {
  const workspace = await mkdtemp(join(tmpdir(), 'dsh-managed-scope-workspace-'))
  const deviceRoot = await mkdtemp(join(tmpdir(), 'dsh-managed-scope-device-'))
  roots.push(workspace, deviceRoot)
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.use(LlmRuntime)
  await ctx.use(MemorySessionDataService)
  await ctx.use(SessionStore)
  await ctx.use(SessionProjectionRegistry)
  await ctx.use(SystemPrompt, { personaPrefix: '', personaSuffix: '' })
  await ctx.use(ToolRuntime)
  await ctx.use(NativeToolRegistry)
  await ctx.use(AgentRegistry)
  await ctx.use(AgentLoop, {})
  await ctx.use(LocalFileSystem, { cwd: workspace })
  await ctx.use(WorkingDirectory, { defaultDirectory: workspace })
  if (options.mountCase !== false) {
    await ctx.use(PatentCase, { deviceRoot, workspaces: [workspace] })
  }
  let policyFiber: ReturnType<Context['plugin']> | undefined
  if (options.mountPolicy !== false) {
    policyFiber = ctx.use(PatentCasePolicy, { workspaces: [workspace] })
    await policyFiber
  }
  return { ctx, workspace, policyFiber }
}

async function initializeCase(ctx: Context, workspace: string, matter = matterId): Promise<void> {
  const host = createCaseHostWriter(ctx.patentCase)
  const create = await ctx.patentCase.beginOperation(operation(matter, 'case.create'))
  await host.initializeCasePackage(create.context, workspace, record('case.bootstrap', {
    matterId: matter,
    source: { kind: 'new' },
    operationId: create.context.operationId,
  }))
}

async function addFigureProjection(
  ctx: Context,
  workspace: string,
  matter = matterId,
  domainType = MANAGED_FIGURE_PROJECTION_DOMAIN_TYPE,
): Promise<void> {
  const host = createCaseHostWriter(ctx.patentCase)
  const resource = await ctx.patentCase.beginOperation(operation(matter))
  await host.putCaseRecord(resource.context, workspace, record('case.resource', {
    resourceId,
    scope: 'shared',
    domainType,
    operationId: resource.context.operationId,
  }))
  const revision = await ctx.patentCase.beginOperation(operation(matter))
  const bytes = new TextEncoder().encode('{}')
  const object = await host.putCaseObject(revision.context, workspace, bytes)
  await host.putCaseRecord(revision.context, workspace, record('case.revision', {
    revisionId,
    resourceId,
    parentRevisionIds: [],
    snapshotDigest: object.digest,
    mediaType: 'application/json',
    byteLength: bytes.byteLength,
    domainRecordIds: [],
  }))
  const commit = await ctx.patentCase.beginOperation(operation(matter))
  await host.publishCaseCommit(commit.context, workspace, record('case.commit', {
    operationId: commit.context.operationId,
    parentCommitIds: [],
    revisions: [{ resourceId, revisionId }],
    recordRefs: [],
    restrictionGeneration: 0,
  }))
}

async function addProjectScopedResource(ctx: Context, workspace: string, projectId: string): Promise<void> {
  const host = createCaseHostWriter(ctx.patentCase)
  const caseResourceId = ctx.patentCase.createId('resource')
  const resource = await ctx.patentCase.beginOperation(operation(matterId))
  await host.putCaseRecord(resource.context, workspace, record('case.resource', {
    resourceId: caseResourceId,
    scope: 'project',
    projectId,
    domainType: 'patent.test.project',
    operationId: resource.context.operationId,
  }))
  const revision = await ctx.patentCase.beginOperation(operation(matterId))
  const bytes = new TextEncoder().encode('{}')
  const object = await host.putCaseObject(revision.context, workspace, bytes)
  const caseRevisionId = ctx.patentCase.createId('revision')
  await host.putCaseRecord(revision.context, workspace, record('case.revision', {
    revisionId: caseRevisionId,
    resourceId: caseResourceId,
    parentRevisionIds: [],
    snapshotDigest: object.digest,
    mediaType: 'application/json',
    byteLength: bytes.byteLength,
    domainRecordIds: [],
  }))
  const commit = await ctx.patentCase.beginOperation(operation(matterId))
  await host.publishCaseCommit(commit.context, workspace, record('case.commit', {
    operationId: commit.context.operationId,
    parentCommitIds: [],
    revisions: [{ resourceId: caseResourceId, revisionId: caseRevisionId }],
    recordRefs: [],
    restrictionGeneration: 0,
  }))
}

async function addProjectMetadata(ctx: Context, workspace: string): Promise<string> {
  const service = new ApplicationProjectService({
    patentCase: ctx.patentCase,
    workspaceRoot: workspace,
    producer,
  })
  const projectId = service.newProjectId()
  await service.createProject({
    operationId: ctx.patentCase.createId('operation'),
    matterId,
    projectId,
    title: '项目',
    applicationType: 'invention',
  })
  return String(projectId)
}

async function addRestriction(ctx: Context, workspace: string, generation: number, action = 'figure.verify'): Promise<void> {
  const host = createCaseHostWriter(ctx.patentCase)
  const opened = await ctx.patentCase.beginOperation(operation(matterId, 'case.restriction', generation - 1))
  await host.putCaseRecord(opened.context, workspace, record('case.restriction', {
    restrictionId: `restriction_${String(generation).repeat(32)}`,
    generation,
    parentRestrictionIds: [],
    mode: 'restrict',
    rules: [{ ruleId: 'managed-scope-guard', effect: 'deny', action }],
    operationId: opened.context.operationId,
  }))
}

async function makeAgent(ctx: Context, workspace: string, id: string): Promise<Agent> {
  return createTestAgent(ctx,
    brandString<SessionId>(id),
    { provider: 'mock', model: 'mock' },
    { cwd: workspace },
  )
}

async function callTool(
  ctx: Context,
  agent: Agent | undefined,
  name: string,
  callId: string,
  signal: AbortSignal,
  args: Record<string, unknown> = {},
) {
  const batch = await ctx.tools.execute({
    calls: [{ type: 'tool-call', id: brandString<ToolCallId>(callId), name, arguments: JSON.stringify(args) }],
    ...(agent === undefined ? {} : { agent }),
    signal,
  })
  const result = batch.results[0]?.result
  if (result === undefined) throw new Error('probe returned no result')
  return result
}

function installScopeProbe(
  ctx: Context,
  options: {
    readonly explicit?: { readonly resourceId: ResourceId; readonly revisionId: RevisionId }
    readonly newResources?: readonly { readonly domainType: string }[]
    readonly operationKey?: string
    readonly projectId?: string
  } = {},
) {
  let script: (scope: CaseToolScope | undefined, exec: ToolRunContext) => Promise<void> = async () => undefined
  let caseId: string | undefined = String(matterId)
  ctx.tools.register(defineTool({
    name: 'managed_scope_probe',
    description: 'managed scope probe',
    parameters: {},
    output: {
      schema: { type: 'object', additionalProperties: false, properties: { ok: { type: 'boolean', required: true } } },
      render: () => [{ type: 'text', text: 'ok' }],
    },
    execute: async (_args, exec) => {
      const scope = await resolveManagedToolScope(ctx, exec, {
        action: 'figure.verify',
        ...(caseId === undefined ? {} : { caseId }),
        ...(options.projectId === undefined ? {} : { projectId: options.projectId }),
        ...(options.newResources !== undefined ? { newResources: options.newResources } : {}),
        ...(options.newResources === undefined && options.explicit !== undefined
          ? { baseRevisions: [options.explicit] }
          : {}),
        ...(options.newResources === undefined && options.explicit === undefined
          ? { targetDomainType: MANAGED_FIGURE_PROJECTION_DOMAIN_TYPE }
          : {}),
        ...(options.operationKey === undefined ? {} : { operationKey: options.operationKey }),
        request: { probe: true },
        producer,
      })
      await script(scope, exec)
      return { ok: true }
    },
  }))
  const dispose = ctx.get('patentCasePolicy')?.registerManagedToolDeclaration({
    name: 'managed_scope_probe',
    owner: 'test',
    category: 'managed-write',
    caseAccess: 'write',
    baseRevisionMode: 'case-level',
    parseRequest: () => ({ kind: 'managed-operation', action: 'policy.probe', caseLevel: true }),
  }) ?? (() => undefined)
  const run = async (
    agent: Agent | undefined,
    next: (scope: CaseToolScope | undefined, exec: ToolRunContext) => Promise<void>,
    options: { readonly caseId?: string | null; readonly signal?: AbortSignal } = {},
  ) => {
    script = next
    caseId = options.caseId === undefined ? String(matterId) : options.caseId ?? undefined
    return callTool(ctx, agent, 'managed_scope_probe', 'managed-scope-call', options.signal ?? new AbortController().signal)
  }
  return { run, dispose }
}

describe('managed tool scope host wiring', () => {
  it('binds an unbound Session and routes every artifact, object, and candidate operation through the case', async () => {
    const { ctx, workspace } = await fixture()
    await initializeCase(ctx, workspace)
    await addFigureProjection(ctx, workspace)
    const agent = await makeAgent(ctx, workspace, 'managed-scope-bind')
    const probe = installScopeProbe(ctx)
    const seen: Record<string, unknown> = {}
    let writtenObject: { readonly digest: string; readonly byteLength: number } | undefined
    let readRevisionResult: Awaited<ReturnType<CaseToolScope['readRevision']>> | undefined
    let readValidationsResult: Awaited<ReturnType<CaseToolScope['readValidations']>> | undefined
    let writtenEvidence: { readonly ref: string; readonly digest: string } | undefined

    const result = await probe.run(agent, async (scope) => {
      if (scope === undefined) throw new Error('managed scope missing')
      seen.baseRevisions = scope.baseRevisions
      seen.restrictionGeneration = scope.restrictionGeneration
      const stored = await scope.artifacts.putArtifact({
        name: 'claims_draft',
        text: '权利要求 1',
        stageId: 'draft_claims',
        manifestId: 'patent_disclosure_v1',
        runId: 'run-managed',
      })
      const receipt = await scope.artifacts.putContentAddressed('figure_review', '{"version":1}')
      writtenEvidence = await scope.putOperationEvidence('drawing_artifact', '{"drawing":1}')
      seen.loaded = await scope.artifacts.getArtifact(stored.ref)
      seen.listed = await scope.artifacts.listArtifacts()
      const object = await scope.putObject('managed-object')
      writtenObject = object
      seen.read = await scope.readObject(object.digest)
      readRevisionResult = await scope.readRevision(resourceId, revisionId)
      seen.validation = await scope.putValidation({
        capability: 'figure.check',
        implementationVersion: '1.0.0',
        ruleVersion: '1',
        inputRefs: [stored.ref],
        outputDigests: [`sha256:${receipt.digest}` as Digest],
        outcome: 'passed',
        conditions: [],
      })
      seen.candidate = await scope.registerCandidate({ inputRefs: ['fig-1'] })
      readValidationsResult = await scope.readValidations()
      seen.gateValidations = await scope.readGateValidations()
      seen.receipt = receipt
      seen.artifactRefs = scope.artifactRefs
    })

    expect(result.isError).toBe(false)
    expect(seen.baseRevisions).toEqual([{ resourceId, revisionId }])
    expect(seen.restrictionGeneration).toBe(0)
    expect(writtenObject?.digest).toMatch(/^sha256:[0-9a-f]{64}$/)
    expect(writtenObject?.byteLength).toBe(14)
    expect(readRevisionResult).toMatchObject({ matterId, resourceId, revisionId })
    expect(readRevisionResult?.snapshotDigest).toMatch(/^sha256:[0-9a-f]{64}$/)
    expect(readRevisionResult?.mediaType).toBe('application/json')
    expect(readRevisionResult?.byteLength).toBe(2)
    expect(new TextDecoder().decode(readRevisionResult?.bytes)).toBe('{}')
    expect(readValidationsResult).toHaveLength(1)
    expect(readValidationsResult?.[0]?.body).toMatchObject({
      capability: 'figure.check',
      outcome: 'passed',
    })
    expect(seen.gateValidations).toHaveLength(1)
    expect(seen.candidate).toMatchObject({ status: 'recorded' })
    expect(writtenEvidence?.ref).toMatch(/^drawing_artifact@[0-9a-f]{64}$/)
    expect(writtenEvidence?.digest).toMatch(/^[0-9a-f]{64}$/)
    expect(seen.artifactRefs).toHaveLength(3)
    const projection = await ctx.patentCase.readCaseProjection(workspace, matterId)
    expect(projection.candidates).toHaveLength(1)
    expect(projection.records.some(item => item.status === 'valid' && item.record.kind === 'case.candidate')).toBe(true)
    await expect(ctx.patentCasePolicy.readSessionBinding(agent.session)).resolves.toMatchObject({
      kind: 'bound', binding: { workspaceRoot: workspace, matterId },
    })
    await expect(stat(join(workspace, 'artifacts'))).rejects.toMatchObject({ code: 'ENOENT' })
    const withoutCaseId = await probe.run(agent, async (scope) => { seen.implicitCaseScope = scope !== undefined }, { caseId: null })
    expect(withoutCaseId.isError).toBe(false)
    expect(seen.implicitCaseScope).toBe(true)
    probe.dispose()
  })

  it('passes new resource declarations and operation keys through the guarded resolver', async () => {
    const { ctx, workspace } = await fixture()
    await initializeCase(ctx, workspace)
    const agent = await makeAgent(ctx, workspace, 'managed-scope-new-resource')
    const probe = installScopeProbe(ctx, {
      newResources: [{ domainType: 'patent.test.resource' }],
      operationKey: 'stage',
    })
    let baseRevisions: CaseToolScope['baseRevisions'] | undefined
    const result = await probe.run(agent, async (scope) => {
      if (scope === undefined) throw new Error('managed scope missing')
      baseRevisions = scope.baseRevisions
    })
    expect(result.isError).toBe(false)
    expect(baseRevisions).toHaveLength(1)
    expect(baseRevisions?.[0]?.resourceId).toMatch(/^resource_[0-9a-f]{32}$/)
    expect(baseRevisions?.[0]?.revisionId).toBeNull()
    probe.dispose()
  })

  it('fails before a late write when restrictions change after scope resolution', async () => {
    const { ctx, workspace } = await fixture()
    await initializeCase(ctx, workspace)
    await addFigureProjection(ctx, workspace)
    const agent = await makeAgent(ctx, workspace, 'managed-scope-restriction')
    await ctx.patentCasePolicy.bindSession(agent, { workspaceRoot: workspace, matterId })
    const probe = installScopeProbe(ctx)

    const result = await probe.run(agent, async (scope) => {
      if (scope === undefined) throw new Error('managed scope missing')
      await addRestriction(ctx, workspace, 1)
      await scope.artifacts.putArtifact({ name: 'claims_draft', text: 'late', stageId: 'draft_claims', manifestId: 'm', runId: 'r' })
    })

    expect(result).toMatchObject({ isError: true, error: { info: { code: 'RESTRICTION_CHANGED' } } })
    const projection = await ctx.patentCase.readCaseProjection(workspace, matterId)
    expect(projection.candidates).toHaveLength(0)
    probe.dispose()
  })

  it('fails before a late write when the Session binding becomes invalid', async () => {
    const { ctx, workspace } = await fixture()
    await initializeCase(ctx, workspace)
    await addFigureProjection(ctx, workspace)
    const agent = await makeAgent(ctx, workspace, 'managed-scope-invalid-binding')
    await ctx.patentCasePolicy.bindSession(agent, { workspaceRoot: workspace, matterId })
    const probe = installScopeProbe(ctx)

    const result = await probe.run(agent, async (scope) => {
      if (scope === undefined) throw new Error('managed scope missing')
      agent.session.append('patent-case/session-binding', {
        schemaVersion: 1,
        workspaceRoot: workspace,
        matterId: secondMatterId,
      })
      await scope.putObject('late')
    })

    expect(result).toMatchObject({ isError: true, error: { info: { code: 'POLICY_DENIED' } } })
    probe.dispose()
  })

  it('propagates caller cancellation before a late write', async () => {
    const { ctx, workspace } = await fixture()
    await initializeCase(ctx, workspace)
    await addFigureProjection(ctx, workspace)
    const agent = await makeAgent(ctx, workspace, 'managed-scope-cancel')
    await ctx.patentCasePolicy.bindSession(agent, { workspaceRoot: workspace, matterId })
    const probe = installScopeProbe(ctx)
    const controller = new AbortController()

    const result = await probe.run(agent, async (scope) => {
      if (scope === undefined) throw new Error('managed scope missing')
      controller.abort()
      await scope.putObject('late')
    }, { signal: controller.signal })

    expect(result).toMatchObject({ isError: true })
    probe.dispose()
  })

  it('rejects a malformed explicit project id before reading the case', async () => {
    const { ctx, workspace } = await fixture()
    await initializeCase(ctx, workspace)
    await addFigureProjection(ctx, workspace)
    const agent = await makeAgent(ctx, workspace, 'managed-scope-malformed-project')
    await ctx.patentCasePolicy.bindSession(agent, { workspaceRoot: workspace, matterId })

    const probe = installScopeProbe(ctx, { projectId: 'not-a-project-id' })
    const rejected = await probe.run(agent, async () => undefined)
    expect(rejected).toMatchObject({ isError: true, error: { info: { code: 'RECORD_INVALID' } } })
    probe.dispose()
  })

  it('accepts an explicit project id backed by a project-scoped resource', async () => {
    const { ctx, workspace } = await fixture()
    await initializeCase(ctx, workspace)
    await addFigureProjection(ctx, workspace)
    const agent = await makeAgent(ctx, workspace, 'managed-scope-project-resource')
    await ctx.patentCasePolicy.bindSession(agent, { workspaceRoot: workspace, matterId })

    const projectId = String(ctx.patentCase.createId('project'))
    await addProjectScopedResource(ctx, workspace, projectId)
    const probe = installScopeProbe(ctx, { projectId })
    let observed: CaseToolScope | undefined
    const accepted = await probe.run(agent, async (scope) => { observed = scope })
    expect(accepted.isError, JSON.stringify(accepted)).toBe(false)
    expect(String(observed?.projectId)).toBe(projectId)
    probe.dispose()
  })

  it('resolves a scope from an explicit committed resource revision', async () => {
    const { ctx, workspace } = await fixture()
    await initializeCase(ctx, workspace)
    await addFigureProjection(ctx, workspace)
    const agent = await makeAgent(ctx, workspace, 'managed-scope-explicit')
    const probe = installScopeProbe(ctx, { explicit: { resourceId, revisionId } })
    let observed: CaseToolScope | undefined
    const result = await probe.run(agent, async (scope) => {
      if (scope === undefined) throw new Error('managed scope missing')
      observed = scope
      await scope.putObject('explicit')
    })
    expect(result.isError).toBe(false)
    expect(observed?.baseRevisions).toEqual([{ resourceId, revisionId }])
    expect(observed?.context.baseRevisions).toEqual([{ resourceId, revisionId }])
    probe.dispose()
  })

  it('returns no scope for legacy ids and callers without an Agent', async () => {
    const { ctx, workspace } = await fixture()
    await initializeCase(ctx, workspace)
    const agent = await makeAgent(ctx, workspace, 'managed-scope-legacy')
    const probe = installScopeProbe(ctx)
    let observed: CaseToolScope | undefined

    const legacy = await probe.run(agent, async (scope) => { observed = scope }, { caseId: 'legacy-case-1' })
    expect(legacy.isError).toBe(false)
    expect(observed).toBeUndefined()
    const standalone = await probe.run(undefined, async (scope) => { observed = scope })
    expect(standalone.isError).toBe(false)
    expect(observed).toBeUndefined()
    probe.dispose()
  })

  it('fails when the case or policy service needed by a managed scope is unavailable', async () => {
    const noCase = await fixture({ mountCase: false, mountPolicy: false })
    const agent = await makeAgent(noCase.ctx, noCase.workspace, 'managed-scope-no-service')
    const policyKey: string = 'patentCasePolicy'
    noCase.ctx.provide(policyKey, {
      resolveManagedToolOperation: async () => ({
        workspaceRoot: noCase.workspace,
        operation: operation(),
        admission: { action: 'figure.verify' },
        newResources: [],
      }),
      registerManagedToolDeclaration: () => () => undefined,
    })
    const noCaseProbe = installScopeProbe(noCase.ctx)
    const missingCase = await noCaseProbe.run(agent, async () => undefined)
    expect(missingCase).toMatchObject({ isError: true, error: { info: { code: 'SERVICE_UNAVAILABLE' } } })
    noCaseProbe.dispose()

    const noPolicy = await fixture({ mountPolicy: false })
    await initializeCase(noPolicy.ctx, noPolicy.workspace)
    const legacyAgent = await makeAgent(noPolicy.ctx, noPolicy.workspace, 'managed-scope-no-policy')
    const noPolicyProbe = installScopeProbe(noPolicy.ctx)
    let observed: CaseToolScope | undefined
    const legacy = await noPolicyProbe.run(legacyAgent, async (scope) => { observed = scope })
    expect(legacy.isError).toBe(false)
    expect(observed).toBeUndefined()
    noPolicyProbe.dispose()
  })

  it('rechecks that the policy service is still mounted before delegated writes', async () => {
    const { ctx, workspace, policyFiber } = await fixture()
    await initializeCase(ctx, workspace)
    await addFigureProjection(ctx, workspace)
    const agent = await makeAgent(ctx, workspace, 'managed-scope-unloaded-policy')
    await ctx.patentCasePolicy.bindSession(agent, { workspaceRoot: workspace, matterId })
    const probe = installScopeProbe(ctx)

    const result = await probe.run(agent, async (scope) => {
      if (scope === undefined) throw new Error('managed scope missing')
      await policyFiber?.dispose()
      await scope.putObject('late')
    })

    expect(result).toMatchObject({ isError: true, error: { info: { code: 'SERVICE_UNAVAILABLE' } } })
    probe.dispose()
  })

  it('declares the adapted figure tools and connects the production resolver to the policy', async () => {
    const { ctx, workspace } = await fixture()
    await initializeCase(ctx, workspace)
    await addFigureProjection(ctx, workspace)
    const sandboxKey: string = 'sandboxPolicy'
    ctx.provide(sandboxKey, { workspaceRoot: workspace })
    const approvalKey: string = 'approval'
    ctx.provide(approvalKey, {
      policyOf: () => 'ask',
      request: async () => 'rejected',
    })
    registerPatentTools(ctx, {
      workbenchCaseRoot: workspace,
      workflowStageBudget: 32,
      figureApprovalIssuer: 'dsh-patent',
      figureApprovalKey: 'secret',
    })
    const agent = await makeAgent(ctx, workspace, 'managed-scope-production-wiring')

    const verified = await callTool(ctx, agent, 'verify_patent_figure', 'managed-verify', new AbortController().signal, {
      svg_path: 'missing.svg',
      case_id: String(matterId),
    })
    expect(verified).toMatchObject({ isError: true })
    expect(verified).not.toMatchObject({ isError: true, error: { info: { code: 'TOOL_NOT_ADAPTED' } } })
    await expect(ctx.patentCasePolicy.readSessionBinding(agent.session)).resolves.toMatchObject({
      kind: 'bound', binding: { workspaceRoot: workspace, matterId },
    })
    const reviewed = await callTool(ctx, agent, 'record_figure_review', 'managed-review', new AbortController().signal, {
      case_id: String(matterId),
      scope: 'figure-semantic',
      semantic_digest: 'a'.repeat(64),
    })
    expect(reviewed).toMatchObject({ isError: true, error: { info: { code: 'permission_denied' } } })
    const generated = await callTool(ctx, agent, 'generate_patent_figure', 'managed-generate', new AbortController().signal)
    expect(generated).toMatchObject({ isError: true, error: { info: { code: 'TOOL_NOT_ADAPTED' } } })
    expect(ctx.get('patentFilingManaged')).toBeDefined()
  })

  it('classifies stage 2 tools through production wiring and keeps legacy delivery paths denied', async () => {
    const { ctx, workspace } = await fixture()
    await initializeCase(ctx, workspace)
    const subprocessKey: string = 'subprocess'
    ctx.provide(subprocessKey, {})
    await ctx.use(PatentDocument, {})
    const sandboxKey: string = 'sandboxPolicy'
    ctx.provide(sandboxKey, { workspaceRoot: workspace })
    const approvalKey: string = 'approval'
    ctx.provide(approvalKey, { policyOf: () => 'ask', request: async () => 'rejected' })
    registerPatentTools(ctx, {
      workbenchCaseRoot: workspace,
      workflowStageBudget: 32,
      figureApprovalIssuer: 'dsh-patent',
      figureApprovalKey: 'secret',
      figureMinFontMm: 2,
    })
    const agent = await makeAgent(ctx, workspace, 'managed-stage2-admission')
    await ctx.patentCasePolicy.bindSession(agent, { workspaceRoot: workspace, matterId })
    const signal = new AbortController().signal

    const pureTools = [
      'draft_claims',
      'draft_specification',
      'validate_specification',
      'claim_lint',
      'rule_check',
      'law_verify',
      'domain_check',
      'parse_office_action',
      'patent_worker_validate',
      'patent_eval',
      'patent_plan_task',
      'evaluate_evidence',
      'check_claim_figure_coverage',
      'check_patent_figure_consistency',
      'compare_patent_figure_analysis',
      'patent_case_search',
      'patent_case_anchors',
      'law_search',
      'patent_corpus_status',
      'patent_wiki_search',
      'patent_kg_query',
    ]
    for (const name of pureTools) {
      if (ctx.tools.get(name) === undefined) continue
      const result = await callTool(ctx, agent, name, `managed-pure-${name}`, signal, {})
      expect(result, name).not.toMatchObject({ isError: true, error: { info: { code: 'TOOL_NOT_ADAPTED' } } })
    }
    const lint = await callTool(ctx, agent, 'claim_lint', 'managed-pure-claim-lint', signal, {
      text: '1. 一种装置，其特征在于，包括壳体。',
    })
    expect(lint).toMatchObject({ isError: false })

    for (const name of ['verify_patent_figure', 'record_figure_review', 'patent_workflow_run', 'matter_log_append']) {
      const result = await callTool(ctx, agent, name, `managed-adapted-${name}`, signal, {})
      expect(result, name).not.toMatchObject({ isError: true, error: { info: { code: 'TOOL_NOT_ADAPTED' } } })
    }

    const deniedTools = [
      'generate_patent_figure',
      'build_pdir_figure_artifact',
      'generate_structure_figure',
      'assemble_patent_figures',
      'add_patent_figure_references',
      'preview_patent_figure',
      'render_cad_base_drawing',
      'analyze_patent_figure',
      'response_diff',
      'review_patent_application',
      'render_patent_document',
      'verify_deliverable',
      'patent_pdf_download',
      'knowledge_note_save',
      'workbench_link_patent_case',
      'flexible_plan',
      'patent_analysis_report',
      'claim_chart_build',
      'triz_contradiction_analysis',
      'recognize_chemical_structure',
    ]
    for (const name of deniedTools) {
      expect(ctx.tools.get(name), name).toBeDefined()
      const result = await callTool(ctx, agent, name, `managed-denied-${name}`, signal, {})
      expect(result, name).toMatchObject({ isError: true, error: { info: { code: 'TOOL_NOT_ADAPTED' } } })
    }
    for (const name of ['search_patent_figure', 'patent_search', 'patent_metadata', 'patent_legal_status']) {
      expect(ctx.tools.get(name), name).toBeDefined()
      const result = await callTool(ctx, agent, name, `managed-readonly-${name}`, signal, {})
      expect(result, name).toMatchObject({ isError: true, error: { info: { code: 'INVALID_ARGS' } } })
    }
  })

  it('guards search_patent_figure as a case-derived read through production wiring', async () => {
    const { ctx, workspace } = await fixture()
    await initializeCase(ctx, workspace)
    const sandboxKey: string = 'sandboxPolicy'
    ctx.provide(sandboxKey, { workspaceRoot: workspace })
    registerPatentTools(ctx, { workbenchCaseRoot: workspace, workflowStageBudget: 32 })
    const signal = new AbortController().signal

    const unbound = await makeAgent(ctx, workspace, 'managed-figure-search-unbound')
    expect(await callTool(ctx, unbound, 'search_patent_figure', 'managed-figure-search-unbound', signal, { query: '壳体' }))
      .toMatchObject({ isError: true, error: { info: { code: 'CASE_NOT_ADOPTED' } } })
    expect(ctx.patentCasePolicy.readManagedToolDeclarations()).toContainEqual(expect.objectContaining({
      name: 'search_patent_figure',
      category: 'read-only',
      caseAccess: 'read',
      requestParser: true,
    }))

    const bound = await makeAgent(ctx, workspace, 'managed-figure-search-bound')
    await ctx.patentCasePolicy.bindSession(bound, { workspaceRoot: workspace, matterId })
    await addRestriction(ctx, workspace, 1, 'figure.search')
    expect(await callTool(ctx, bound, 'search_patent_figure', 'managed-figure-search-denied', signal, { query: '壳体' }))
      .toMatchObject({ isError: true, error: { info: { code: 'POLICY_DENIED' } } })
  })

  it('admits real read-only knowledge and evidence tools while rejecting legacy delivery writers', async () => {
    const { ctx, workspace } = await fixture()
    await initializeCase(ctx, workspace)
    const knowledgeDir = join(workspace, 'knowledge-fixture')
    mkdirSync(knowledgeDir, { recursive: true })
    const db = new DatabaseSync(join(knowledgeDir, 'knowledge.db'))
    db.exec('CREATE TABLE kg_nodes (id TEXT, node_type TEXT, name TEXT, title TEXT, content TEXT, law_refs TEXT, source TEXT, full_ref TEXT, chapter TEXT, article_number TEXT)')
    db.exec('CREATE TABLE kg_edges (source_id TEXT, target_id TEXT, relation TEXT)')
    db.close()
    new PatentKnowledge(ctx, { knowledgeDir, sourceDbPath: join(knowledgeDir, 'knowledge.db') })
    const subprocessKey: string = 'subprocess'
    ctx.provide(subprocessKey, {})
    const sandboxKey: string = 'sandboxPolicy'
    ctx.provide(sandboxKey, { workspaceRoot: workspace })
    await ctx.use(PatentDocument, {})
    registerPatentTools(ctx, { workbenchCaseRoot: workspace, workflowStageBudget: 32 })
    const agent = await makeAgent(ctx, workspace, 'managed-real-run')
    await ctx.patentCasePolicy.bindSession(agent, { workspaceRoot: workspace, matterId })
    const signal = new AbortController().signal

    expect(await callTool(ctx, agent, 'patent_kg_query', 'managed-kg-query', signal, { query: '创造性' }))
      .toMatchObject({ isError: false })
    expect(await callTool(ctx, agent, 'evaluate_evidence', 'managed-evidence', signal, {
      snippet: '一份用于证明现有技术的公开出版物。',
    })).toMatchObject({ isError: false })
    expect(await callTool(ctx, agent, 'render_patent_document', 'managed-legacy-render', signal, {}))
      .toMatchObject({ isError: true, error: { info: { code: 'TOOL_NOT_ADAPTED' } } })
  })

  it('resolves managed filing scopes with explicit revisions, current heads, and scoped figure providers', async () => {
    const { ctx, workspace } = await fixture()
    await initializeCase(ctx, workspace)
    await addFigureProjection(ctx, workspace, matterId, MANAGED_FILING_DRAFT_DOMAIN_TYPE)
    const explicitProjectId = await addProjectMetadata(ctx, workspace)
    const sandboxKey: string = 'sandboxPolicy'
    ctx.provide(sandboxKey, { workspaceRoot: workspace })
    registerPatentTools(ctx, {
      workbenchCaseRoot: workspace,
      workflowStageBudget: 32,
      figureApprovalIssuer: 'dsh-patent',
      figureApprovalKey: 'secret',
      figureMinFontMm: 2,
    })
    const host = ctx.get('patentFilingManaged')
    if (host === undefined) throw new Error('managed filing host missing')
    let payload: ManagedFilingScopeRequest = { request: {} }
    let observed: {
      readonly baseRevisions: unknown
      readonly action: string
      readonly projectId: unknown
      readonly providerKeys: string[]
      readonly bytes: string
    } | undefined
    let sawLegacy = false
    let inputCheckRejection: unknown
    let inputCheckResult: unknown
    let inputChecksSeeded = false
    const draft: SpecDraft = {
      meta: {
        caseNumber: 'CN2026100001',
        title: '测试方法',
        applicant: '申请人',
        inventor: '发明人',
        agent: '代理人',
        date: '2027-01-01',
      },
      claims: ['一种测试方法。'],
      abstract: ['一种测试方法。'],
      figureFiles: [],
      sections: {
        technicalField: [{ kind: 'paragraph', text: '技术领域。' }],
        background: [{ kind: 'paragraph', text: '背景技术。' }],
        summary: [{ kind: 'paragraph', text: '发明内容。' }],
        drawingDescriptions: [],
        embodiment: [{ kind: 'paragraph', text: '具体实施方式。' }],
      },
    }
    ctx.tools.register(defineTool({
      name: 'managed_filing_probe',
      description: 'managed filing host probe',
      parameters: {},
      output: {
        schema: { type: 'object', additionalProperties: false, properties: { ok: { type: 'boolean', required: true } } },
        render: () => [{ type: 'text', text: 'ok' }],
      },
      async execute(_args, exec) {
        const resolved = await host.resolveManagedFilingScope(exec, payload)
        if (resolved === undefined) {
          sawLegacy = true
          return { ok: true }
        }
        const revision = await resolved.scope.readRevision(resourceId, revisionId)
        observed = {
          baseRevisions: resolved.scope.baseRevisions,
          action: resolved.scope.action,
          projectId: (resolved.scope as CaseToolScope).projectId,
          providerKeys: Object.keys(resolved.figureCapabilities).sort(),
          bytes: new TextDecoder().decode(revision.bytes),
        }
        if (!inputChecksSeeded) {
          inputChecksSeeded = true
          try {
            await resolved.inputChecks({ draft, profile: 'review' })
          } catch (error) {
            inputCheckRejection = error
          }
          for (const requirement of managedFilingInputRequirements(draft)) {
            await putGateValidation(resolved.scope as CaseToolScope, {
              capability: requirement.capability,
              implementationVersion: requirement.implementationVersion,
              ruleVersion: requirement.ruleVersion,
              inputRefs: requirement.inputRefs,
              outcome: 'passed',
            })
          }
        }
        inputCheckResult = await resolved.inputChecks({ draft, profile: 'review' })
        return { ok: true }
      },
    }))
    const dispose = ctx.patentCasePolicy.registerManagedToolDeclaration({
      name: 'managed_filing_probe',
      owner: 'test',
      category: 'managed-write',
      caseAccess: 'write',
      baseRevisionMode: 'case-level',
      parseRequest: () => ({ kind: 'managed-operation', action: 'policy.probe', caseLevel: true }),
    })
    try {
      const agent = await makeAgent(ctx, workspace, 'managed-filing-host')
      const signal = new AbortController().signal
      payload = {
        caseId: String(matterId),
        projectId: explicitProjectId,
        draftRevision: { resourceId: String(resourceId), revisionId: String(revisionId) },
        request: { probe: 'explicit' },
      }
      const explicit = await callTool(ctx, agent, 'managed_filing_probe', 'managed-filing-explicit', signal)
      expect(explicit.isError, JSON.stringify(explicit)).toBe(false)
      expect(observed).toEqual({
        baseRevisions: [{ resourceId, revisionId }],
        action: 'filing.review',
        projectId: explicitProjectId,
        providerKeys: [
          'approvals',
          'artifacts',
          'caseChecks',
          'deliveries',
          'filingPreflight',
          'filingReview',
          'verification',
        ],
        bytes: '{}',
      })
      expect(String(inputCheckRejection)).toContain('受管成文缺少当前草案的有效检查记录')
      expect(inputCheckResult).toMatchObject({ warnings: [] })

      observed = undefined
      payload = { request: { probe: 'head' } }
      const head = await callTool(ctx, agent, 'managed_filing_probe', 'managed-filing-head', signal)
      expect(head.isError).toBe(false)
      expect(observed).toMatchObject({
        baseRevisions: [{ resourceId, revisionId }],
        action: 'filing.review',
        projectId: null,
      })

      observed = undefined
      payload = {
        projectId: `project_${'f'.repeat(32)}`,
        request: { probe: 'unknown-project' },
      }
      const unknownProject = await callTool(ctx, agent, 'managed_filing_probe', 'managed-filing-unknown-project', signal)
      expect(unknownProject.isError).toBe(true)
      expect(JSON.stringify(unknownProject)).toContain('不存在项目')
      expect(observed).toBeUndefined()
      payload = { request: { probe: 'retry-after-invalid-project' } }
      const retry = await callTool(ctx, agent, 'managed_filing_probe', 'managed-filing-unknown-project', signal)
      expect(retry.isError, JSON.stringify(retry)).toBe(false)
      expect(observed).toMatchObject({ action: 'filing.review', projectId: null })

      observed = undefined
      payload = { request: { probe: 'legacy' } }
      const legacy = await callTool(ctx, undefined, 'managed_filing_probe', 'managed-filing-legacy', signal)
      expect(legacy.isError).toBe(false)
      expect(sawLegacy).toBe(true)
      expect(observed).toBeUndefined()
    } finally {
      dispose()
    }
  })
})

describe('managed approval verifier', () => {
  it('reads signed receipts through the supplied scope and refuses unsigned deployments', async () => {
    const port = createMemoryFigurePort(String(matterId))
    const scope = port.scopeFor({ action: 'figure.review' })
    const receipt: ApprovalReceipt = {
      version: 1,
      caseId: approvalCaseId(String(matterId)),
      scope: 'figure-semantic',
      decision: 'approved',
      reviewer: 'tester',
      reviewedAt: '2026-12-20T00:00:00.000Z',
      issuer: 'dsh-patent',
      semanticDigest: 'a'.repeat(64),
    }
    const signed = signApprovalReceipt(receipt, 'secret')
    const stored = await putApprovalReceiptInStore(scope.artifacts, signed, 'secret')
    const verifier = createManagedApprovalVerifier(scope, { issuer: 'dsh-patent', signingKey: 'secret' })

    await expect(verifier.verify({
      caseDir: '/unused',
      caseId: receipt.caseId,
      receiptRef: stored.receiptRef,
      expected: { scope: 'figure-semantic', semanticDigest: receipt.semanticDigest },
    })).resolves.toMatchObject({ issuer: 'dsh-patent', decision: 'approved' })
    expect(() => createManagedApprovalVerifier(scope, { issuer: 'dsh-patent' })).toThrow(/签名密钥/)
    expect(() => createManagedApprovalVerifier(scope, { issuer: '  ', signingKey: 'secret' })).toThrow(/签发方/)
    expect(() => createManagedApprovalVerifier(scope, { issuer: 'dsh-patent', signingKey: '' })).toThrow(/签名密钥/)
    expect(createManagedApprovalVerifier(scope, {})).toBeDefined()
    const normalized = createManagedApprovalVerifier(scope, { issuer: ' dsh-patent ', signingKey: 'secret' })
    await expect(normalized.verify({
      caseDir: '/unused',
      caseId: receipt.caseId,
      receiptRef: stored.receiptRef,
      expected: { scope: 'figure-semantic', semanticDigest: receipt.semanticDigest },
    })).resolves.toMatchObject({ issuer: 'dsh-patent', decision: 'approved' })
  })

})
