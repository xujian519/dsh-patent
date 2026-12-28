import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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
import type { CaseToolProducer } from '@deepseek-ai/dsh-patent-case-tools'
import type { SessionId } from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SessionStore from '@deepseek-ai/dsh-session-store'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import WorkingDirectory from '@deepseek-ai/dsh-working-directory'
import { resolveManagedToolAccess } from '../src/managed-scope.ts'
import {
  MANAGED_MATTER_EVENT_KIND,
  MATTER_LOG_FILE,
  createMatterLogAppendTool,
  hasCommittedCandidate,
  managedMatterEvents,
  parseManagedMatterEventBody,
  renderManagedMatterLog,
} from '../src/tool/matter-log-append.ts'

const matterId = 'matter_11111111111111111111111111111111' as MatterId
const resourceId = 'resource_11111111111111111111111111111111' as ResourceId
const revisionId = 'revision_11111111111111111111111111111111' as RevisionId
const producerRecord = {
  kind: 'service',
  id: 'patent-tools-managed-log-test',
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

function operation(action = 'test.write') {
  sequence += 1
  return {
    operationId: `operation_${sequence.toString(16).padStart(32, '0')}` as OperationId,
    requestDigest: `sha256:${sequence.toString(16).padStart(64, '0')}` as Digest,
    matterId,
    projectId: null,
    baseRevisions: [],
    restrictionGeneration: 0,
    action,
  }
}

function record(kind: string, body: Record<string, unknown>) {
  return {
    schemaVersion: 1,
    kind,
    createdAt: '2026-12-22T00:00:00.000Z',
    producer: producerRecord,
    body,
  }
}

async function fixture() {
  const workspace = await mkdtemp(join(tmpdir(), 'dsh-managed-log-workspace-'))
  const deviceRoot = await mkdtemp(join(tmpdir(), 'dsh-managed-log-device-'))
  roots.push(workspace, deviceRoot)
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt, { personaPrefix: '', personaSuffix: '' })
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(AgentLoop, {})
  await ctx.plugin(LocalFileSystem, { cwd: workspace })
  await ctx.plugin(WorkingDirectory, { defaultDirectory: workspace })
  await ctx.plugin(PatentCase, { deviceRoot, workspaces: [workspace] })
  await ctx.plugin(PatentCasePolicy, { workspaces: [workspace] })
  ctx.patentCasePolicy.registerManagedToolDeclaration({
    name: 'matter_log_append',
    owner: 'test',
    category: 'managed-write',
    caseAccess: 'write',
    baseRevisionMode: 'case-level',
    parseRequest: (args) => {
      const record = typeof args === 'object' && args !== null && !Array.isArray(args)
        ? args as Record<string, unknown>
        : undefined
      const caseDir = typeof record?.case_dir === 'string' ? record.case_dir : undefined
      const caseId = caseDir !== undefined && /^matter_[0-9a-f]{32}$/u.test(caseDir) ? caseDir : undefined
      return {
        kind: 'managed-operation',
        action: 'matter.log.append',
        ...(caseId === undefined ? {} : { caseId }),
        caseLevel: true,
      }
    },
  })
  const host = createCaseHostWriter(ctx.patentCase)
  const create = await ctx.patentCase.beginOperation(operation('case.create'))
  await host.initializeCasePackage(create.context, workspace, record('case.bootstrap', {
    matterId,
    source: { kind: 'new' },
    operationId: create.context.operationId,
  }))
  const bytes = new TextEncoder().encode('受管版本一')
  const object = await host.putCaseObject(create.context, workspace, bytes)
  const resource = await ctx.patentCase.beginOperation(operation())
  await host.putCaseRecord(resource.context, workspace, record('case.resource', {
    resourceId,
    scope: 'shared',
    domainType: 'patent.filing.draft',
    operationId: resource.context.operationId,
  }))
  const revision = await ctx.patentCase.beginOperation(operation())
  await host.putCaseRecord(revision.context, workspace, record('case.revision', {
    revisionId,
    resourceId,
    parentRevisionIds: [],
    snapshotDigest: object.digest,
    mediaType: 'text/markdown',
    byteLength: bytes.byteLength,
    domainRecordIds: [],
  }))
  sequence += 1
  const candidateOp = await ctx.patentCase.beginOperation({
    operationId: `operation_${sequence.toString(16).padStart(32, '0')}` as OperationId,
    requestDigest: `sha256:${sequence.toString(16).padStart(64, '0')}` as Digest,
    matterId,
    projectId: null,
    baseRevisions: [{ resourceId, revisionId: null }],
    restrictionGeneration: 0,
    action: 'test.write',
  })
  const candidate = await host.putCaseRecord(candidateOp.context, workspace, record('case.candidate', {
    candidateId: 'candidate_11111111111111111111111111111111',
    operationId: candidateOp.context.operationId,
    targets: [{ resourceId, baseRevisionId: null }],
    artifactDigests: [object.digest],
    domainRecordIds: [],
    inputRefs: [],
    restrictionGeneration: 0,
    requestDigest: candidateOp.context.requestDigest,
  }))
  const commit = await ctx.patentCase.beginOperation(operation())
  await host.publishCaseCommit(commit.context, workspace, record('case.commit', {
    operationId: commit.context.operationId,
    parentCommitIds: [],
    revisions: [{ resourceId, revisionId }],
    recordRefs: [candidate.digest],
    restrictionGeneration: 0,
  }))
  const materialize = await ctx.patentCase.beginOperation(operation())
  await ctx.patentCase.materializeCaseRevision(materialize.context, workspace, {
    resourceId,
    revisionId,
    relativePath: 'drafts/v1.md',
  })
  const plainResourceId = 'resource_22222222222222222222222222222222' as ResourceId
  const plainRevisionId = 'revision_22222222222222222222222222222222' as RevisionId
  const plainBytes = new TextEncoder().encode('未随候选提交的版本')
  const plainObject = await host.putCaseObject(create.context, workspace, plainBytes)
  const plainResource = await ctx.patentCase.beginOperation(operation())
  await host.putCaseRecord(plainResource.context, workspace, record('case.resource', {
    resourceId: plainResourceId,
    scope: 'shared',
    domainType: 'patent.filing.draft',
    operationId: plainResource.context.operationId,
  }))
  const plainRevision = await ctx.patentCase.beginOperation(operation())
  await host.putCaseRecord(plainRevision.context, workspace, record('case.revision', {
    revisionId: plainRevisionId,
    resourceId: plainResourceId,
    parentRevisionIds: [],
    snapshotDigest: plainObject.digest,
    mediaType: 'text/markdown',
    byteLength: plainBytes.byteLength,
    domainRecordIds: [],
  }))
  const plainCommit = await ctx.patentCase.beginOperation(operation())
  await host.publishCaseCommit(plainCommit.context, workspace, record('case.commit', {
    operationId: plainCommit.context.operationId,
    parentCommitIds: [],
    revisions: [{ resourceId: plainResourceId, revisionId: plainRevisionId }],
    recordRefs: [],
    restrictionGeneration: 0,
  }))
  const plainMaterialize = await ctx.patentCase.beginOperation(operation())
  await ctx.patentCase.materializeCaseRevision(plainMaterialize.context, workspace, {
    resourceId: plainResourceId,
    revisionId: plainRevisionId,
    relativePath: 'drafts/plain.md',
  })
  ctx.tools.register(createMatterLogAppendTool({
    resolveCwd: async () => workspace,
    resolveManagedAccess: (exec, args) => resolveManagedToolAccess(ctx, exec, {
      action: 'matter.log.append',
      caseLevel: true,
      request: args,
      producer,
    }),
  }))
  const agent = await createTestAgent(ctx,
    brandString<SessionId>('managed-log-agent'),
    { provider: 'mock', model: 'mock' },
    { cwd: workspace },
  )
  await ctx.patentCasePolicy.bindSession(agent, { workspaceRoot: workspace, matterId })
  return { ctx, workspace, agent, candidateRecordId: candidate.digest }
}

async function callMatterLog(
  ctx: Context,
  agent: Agent,
  callId: string,
  args: Record<string, unknown>,
) {
  const batch = await ctx.tools.execute({
    calls: [{
      type: 'tool-call',
      id: brandString<ToolCallId>(callId),
      name: 'matter_log_append',
      arguments: JSON.stringify({ case_dir: String(matterId), ...args }),
    }],
    agent,
    signal: new AbortController().signal,
  })
  const result = batch.results[0]?.result
  if (result === undefined) throw new Error('probe returned no result')
  return result
}

describe('matter_log_append managed event log', () => {
  it('records a verified immutable event and rebuilds the derived log view', async () => {
    const { ctx, workspace, agent, candidateRecordId } = await fixture()
    const result = await callMatterLog(ctx, agent, 'managed-log-1', {
      action: '交付',
      artifacts: ['drafts/v1.md'],
      changes: '登记已提交草案。',
      approver: '用户',
      note: '补充说明',
    })
    expect(result).toMatchObject({ isError: false })
    const projection = await ctx.patentCase.readCaseProjection(workspace, matterId)
    const events = projection.records.filter(state => state.status === 'valid'
      && state.record.kind === MANAGED_MATTER_EVENT_KIND)
    expect(events).toHaveLength(1)
    const event = events[0]
    if (event?.status !== 'valid' || event.record.kind !== MANAGED_MATTER_EVENT_KIND) {
      throw new Error('event missing')
    }
    expect(event.record.body).toMatchObject({
      schemaVersion: 1,
      action: '交付',
      artifacts: ['drafts/v1.md'],
      artifactRefs: [`${resourceId}@${revisionId}`],
      supersedes: [],
      changes: '登记已提交草案。',
      approver: '用户',
      note: '补充说明',
    })
    expect(event.record.body.operationId).toMatch(/^operation_/)
    expect(event.record.body.eventId).toMatch(/^matter_event_[0-9a-f]{32}$/)
    const log = await readFile(join(workspace, MATTER_LOG_FILE), 'utf8')
    expect(log).toContain('| 交付 | 产物 drafts/v1.md | 取代 — | 用户 | 登记已提交草案。（备注：补充说明）')
    expect(candidateRecordId).toMatch(/^sha256:/)
  })

  it('rejects unverified artifacts and paths outside the managed workspace', async () => {
    const { ctx, agent } = await fixture()
    const missing = await callMatterLog(ctx, agent, 'managed-log-missing', {
      action: '撰写',
      artifacts: ['drafts/missing.md'],
      changes: '未提交文件。',
    })
    expect(missing).toMatchObject({ isError: true })
    expect(JSON.stringify(missing)).toContain('artifact_not_committed')

    const outside = await callMatterLog(ctx, agent, 'managed-log-outside', {
      action: '撰写',
      artifacts: [join(tmpdir(), 'elsewhere.md')],
      changes: '越界路径。',
    })
    expect(outside).toMatchObject({ isError: true })
    expect(JSON.stringify(outside)).toContain('不在受管案件工作目录内')

    const uncommitted = await callMatterLog(ctx, agent, 'managed-log-uncommitted-delivery', {
      action: '交付',
      artifacts: ['drafts/plain.md'],
      changes: '测试候选提交事实。',
    })
    expect(uncommitted).toMatchObject({ isError: true })
    expect(JSON.stringify(uncommitted)).toContain('delivery_not_committed')
  })

  it('replays one operation without duplicating the event and rebuilds supersede chains', async () => {
    const { ctx, workspace, agent } = await fixture()
    const first = await callMatterLog(ctx, agent, 'managed-log-replay', {
      action: '交付',
      artifacts: ['drafts/v1.md'],
      changes: '登记交付。',
    })
    expect(first).toMatchObject({ isError: false })
    const replay = await callMatterLog(ctx, agent, 'managed-log-replay', {
      action: '交付',
      artifacts: ['drafts/v1.md'],
      changes: '登记交付。',
    })
    expect(replay).toMatchObject({ isError: false })

    const noted = await callMatterLog(ctx, agent, 'managed-log-noted', {
      action: '交付',
      artifacts: ['drafts/v1.md'],
      changes: '登记交付。',
      approver: '用户',
      note: '备注',
    })
    expect(noted).toMatchObject({ isError: false })
    expect(await callMatterLog(ctx, agent, 'managed-log-noted', {
      action: '交付',
      artifacts: ['drafts/v1.md'],
      changes: '登记交付。',
      approver: '用户',
      note: '备注',
    })).toMatchObject({ isError: false })
    let projection = await ctx.patentCase.readCaseProjection(workspace, matterId)
    expect(projection.records.filter(state => state.status === 'valid'
      && state.record.kind === MANAGED_MATTER_EVENT_KIND)).toHaveLength(2)

    const revised = await callMatterLog(ctx, agent, 'managed-log-revision', {
      action: '修订',
      artifacts: ['drafts/plain.md'],
      supersedes: ['drafts/v1.md'],
      changes: '另存修订版本。',
    })
    expect(revised).toMatchObject({ isError: false })
    expect(await callMatterLog(ctx, agent, 'managed-log-revision', {
      action: '修订',
      artifacts: ['drafts/plain.md'],
      supersedes: ['drafts/v1.md'],
      changes: '另存修订版本。',
    })).toMatchObject({ isError: false })
    projection = await ctx.patentCase.readCaseProjection(workspace, matterId)
    expect(projection.records.filter(state => state.status === 'valid'
      && state.record.kind === MANAGED_MATTER_EVENT_KIND)).toHaveLength(3)
    const log = await readFile(join(workspace, MATTER_LOG_FILE), 'utf8')
    expect(log).toContain('| 修订 | 产物 drafts/plain.md | 取代 drafts/v1.md | — | 另存修订版本。')
  })

  it('validates stored event bodies and orders events deterministically', () => {
    const valid = {
      schemaVersion: 1,
      eventId: 'matter_event_11111111111111111111111111111111',
      operationId: 'operation_11111111111111111111111111111111',
      action: '撰写',
      artifacts: ['a.md'],
      artifactRefs: ['resource@revision'],
      supersedes: [],
      changes: '首版。',
    }
    expect(parseManagedMatterEventBody(valid, 'event-1')).toEqual(valid)
    const bad = (overrides: Record<string, unknown>) => {
      expect(() => parseManagedMatterEventBody({ ...valid, ...overrides }, 'event-1'))
        .toThrow(expect.objectContaining({ code: 'RECORD_INVALID' }))
    }
    expect(() => parseManagedMatterEventBody(null, 'event-1')).toThrow(/正文格式无效/)
    bad({ schemaVersion: 2 })
    bad({ action: ' ' })
    bad({ action: 7 })
    bad({ eventId: 1 })
    bad({ operationId: null })
    bad({ changes: 3 })
    bad({ approver: 1 })
    bad({ note: 1 })
    bad({ artifacts: 'a.md' })
    bad({ artifactRefs: [1] })
    bad({ supersedes: null })

    const projection = {
      records: [
        {
          id: 'sha256:' + 'b'.repeat(64),
          status: 'valid',
          kind: MANAGED_MATTER_EVENT_KIND,
          record: { createdAt: '2026-12-22T00:00:00.000Z', body: { ...valid, eventId: 'b' } },
        },
        {
          id: 'sha256:' + 'a'.repeat(64),
          status: 'valid',
          kind: MANAGED_MATTER_EVENT_KIND,
          record: { createdAt: '2026-12-22T00:00:00.000Z', body: { ...valid, eventId: 'a' } },
        },
        { id: 'sha256:' + 'c'.repeat(64), status: 'valid', kind: 'other.record', record: { body: {} } },
      ],
    }
    const events = managedMatterEvents(projection as never)
    expect(events.map(event => event.body.eventId)).toEqual(['a', 'b'])
    expect(renderManagedMatterLog(events)).toContain('产物 a.md')
    expect(() => managedMatterEvents({
      records: [{ id: 'sha256:' + 'd'.repeat(64), status: 'invalid', kind: MANAGED_MATTER_EVENT_KIND, message: '损坏' }],
    } as never)).toThrow(/不可用/)
  })

  it('requires a ready commit that references a valid candidate for delivery evidence', () => {
    const binding = { resourceId: 'resource_1', revisionId: 'revision_1', relativePath: 'drafts/v1.md' }
    const candidate = {
      id: `sha256:${'1'.repeat(64)}`,
      status: 'valid',
      kind: 'case.candidate',
      record: { kind: 'case.candidate', body: {} },
    }
    const commit = (id: string, recordRefs: readonly string[], revisionId = 'revision_1') => ({
      id: `sha256:${id.repeat(64)}`,
      status: 'valid',
      kind: 'case.commit',
      record: {
        kind: 'case.commit',
        body: {
          recordRefs,
          revisions: [{ resourceId: 'resource_1', revisionId }],
        },
      },
    })
    expect(hasCommittedCandidate({
      commits: [{ recordId: `sha256:${'2'.repeat(64)}`, status: 'waiting' }],
      records: [candidate, commit('2', [candidate.id])],
    } as never, binding)).toBe(false)
    expect(hasCommittedCandidate({
      commits: [{ recordId: `sha256:${'3'.repeat(64)}`, status: 'ready' }],
      records: [candidate, commit('3', [])],
    } as never, binding)).toBe(false)
    expect(hasCommittedCandidate({
      commits: [{ recordId: `sha256:${'4'.repeat(64)}`, status: 'ready' }],
      records: [candidate, commit('4', [candidate.id], 'revision_2')],
    } as never, binding)).toBe(false)
    expect(hasCommittedCandidate({
      commits: [{ recordId: `sha256:${'5'.repeat(64)}`, status: 'ready' }],
      records: [{ id: 'invalid', status: 'invalid', kind: 'case.commit' }, candidate, commit('5', [candidate.id])],
    } as never, binding)).toBe(true)
  })
})
