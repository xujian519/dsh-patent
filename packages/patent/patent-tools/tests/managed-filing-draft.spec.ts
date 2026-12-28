import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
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
  type OperationContext,
  type OperationId,
  type ResourceId,
  type RevisionId,
} from '@deepseek-ai/dsh-patent-case'
import { createCaseHostWriter } from '@deepseek-ai/dsh-patent-case/host'
import PatentCasePolicy from '@deepseek-ai/dsh-patent-case-policy'
import type { CaseToolProducer } from '@deepseek-ai/dsh-patent-case-tools'
import type { SpecDraft } from '@deepseek-ai/dsh-patent-core'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { MANAGED_FILING_DRAFT_DOMAIN_TYPE } from '@deepseek-ai/dsh-patent-filing'
import { createSavePatentFilingDraftTool } from '@deepseek-ai/dsh-patent-filing'
import { parseSavePatentFilingDraftRequest } from '@deepseek-ai/dsh-patent-filing/src/managed-declarations.ts'
import type { SessionId } from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SessionStore from '@deepseek-ai/dsh-session-store'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import WorkingDirectory from '@deepseek-ai/dsh-working-directory'
import { createManagedFilingHost } from '../src/managed-filing-host.ts'

const matterId = 'matter_11111111111111111111111111111111' as MatterId
const producerRecord = {
  kind: 'service',
  id: 'patent-tools-managed-draft-test',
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

function operation(
  action = 'case.create',
  baseRevisions: OperationContext['baseRevisions'] = [],
) {
  sequence += 1
  return {
    operationId: `operation_${sequence.toString(16).padStart(32, '0')}` as OperationId,
    requestDigest: `sha256:${sequence.toString(16).padStart(64, '0')}` as Digest,
    matterId,
    projectId: null,
    baseRevisions,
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

function draftFixture(title = '一种装置'): SpecDraft {
  return {
    meta: {
      caseNumber: 'CN2026-0001',
      title,
      applicant: '示例申请人',
      inventor: '示例发明人',
      agent: '示例代理',
      date: '2026-12-22',
    },
    claims: ['一种装置，其特征在于，包括本体。'],
    abstract: ['摘要正文。'],
    figureFiles: [],
    sections: {
      technicalField: [{ kind: 'paragraph', text: '本发明属于机械领域。' }],
      background: [{ kind: 'paragraph', text: '现有技术存在不足。' }],
      summary: [{ kind: 'paragraph', text: '本发明提供一种装置。' }],
      drawingDescriptions: [],
      embodiment: [{ kind: 'paragraph', text: '下面结合附图说明。' }],
    },
  }
}

async function fixture(options: { readonly mountPolicy?: boolean } = {}) {
  const workspace = await mkdtemp(join(tmpdir(), 'dsh-managed-draft-workspace-'))
  const deviceRoot = await mkdtemp(join(tmpdir(), 'dsh-managed-draft-device-'))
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
  if (options.mountPolicy !== false) await ctx.plugin(PatentCasePolicy, { workspaces: [workspace] })
  const hostWriter = createCaseHostWriter(ctx.patentCase)
  const create = await ctx.patentCase.beginOperation(operation())
  await hostWriter.initializeCasePackage(create.context, workspace, record('case.bootstrap', {
    matterId,
    source: { kind: 'new' },
    operationId: create.context.operationId,
  }))
  ctx.provide('patentFilingManaged', createManagedFilingHost(ctx, producer, { trustedIssuers: [] }))
  ctx.tools.register(createSavePatentFilingDraftTool({
    managedHost: () => ctx.get('patentFilingManaged'),
  }))
  if (options.mountPolicy !== false) {
    ctx.patentCasePolicy.registerManagedToolDeclaration({
      name: 'save_patent_filing_draft',
      owner: 'test',
      category: 'managed-write',
      caseAccess: 'write',
      resourceDomain: 'patent.filing.draft',
      baseRevisionMode: 'explicit',
      parseRequest: parseSavePatentFilingDraftRequest,
    })
  }
  return { ctx, workspace }
}

async function addRestriction(
  ctx: Context,
  workspace: string,
  action: string,
  generation: number,
) {
  const hostWriter = createCaseHostWriter(ctx.patentCase)
  const start = await ctx.patentCase.beginOperation({
    ...operation('case.restriction'),
    restrictionGeneration: generation - 1,
  })
  await hostWriter.putCaseRecord(start.context, workspace, record('case.restriction', {
    restrictionId: `restriction_${String(generation).repeat(32)}`,
    generation,
    parentRestrictionIds: [],
    mode: 'restrict',
    rules: [{ ruleId: `draft-guard-${String(generation)}`, effect: 'deny', action }],
    operationId: start.context.operationId,
  }))
}

async function addRootCommit(
  ctx: Context,
  workspace: string,
  domainType: string,
  parentCommitIds: Digest[] = [],
): Promise<{ readonly resourceId: ResourceId; readonly revisionId: RevisionId; readonly commitId: Digest }> {
  const hostWriter = createCaseHostWriter(ctx.patentCase)
  sequence += 1
  const hex = sequence.toString(16).padStart(32, '0')
  const resourceId = brandString<ResourceId>(`resource_${hex}`)
  const revisionId = brandString<RevisionId>(`revision_${hex}`)
  const resourceStart = await ctx.patentCase.beginOperation(operation('test.resource'))
  await hostWriter.putCaseRecord(resourceStart.context, workspace, record('case.resource', {
    resourceId,
    scope: 'shared',
    domainType,
    operationId: resourceStart.context.operationId,
  }))
  const bytes = new TextEncoder().encode(`{"resource":${JSON.stringify(hex)}}`)
  const revisionStart = await ctx.patentCase.beginOperation(operation('test.revision'))
  const object = await hostWriter.putCaseObject(revisionStart.context, workspace, bytes)
  await hostWriter.putCaseRecord(revisionStart.context, workspace, record('case.revision', {
    revisionId,
    resourceId,
    parentRevisionIds: [],
    snapshotDigest: object.digest,
    mediaType: 'application/json',
    byteLength: bytes.byteLength,
    domainRecordIds: [],
  }))
  const commitStart = await ctx.patentCase.beginOperation(operation('test.commit'))
  const commit = await hostWriter.publishCaseCommit(commitStart.context, workspace, record('case.commit', {
    operationId: commitStart.context.operationId,
    parentCommitIds,
    revisions: [{ resourceId, revisionId }],
    recordRefs: [],
    restrictionGeneration: 0,
  }))
  return { resourceId, revisionId, commitId: commit.digest }
}

async function makeAgent(ctx: Context, workspace: string, id: string): Promise<Agent> {
  return createTestAgent(ctx,
    brandString<SessionId>(id),
    { provider: 'mock', model: 'mock' },
    { cwd: workspace },
  )
}

async function saveDraft(
  ctx: Context,
  agent: Agent | undefined,
  callId: string,
  args: Record<string, unknown>,
) {
  const batch = await ctx.tools.execute({
    calls: [{
      type: 'tool-call',
      id: brandString<ToolCallId>(callId),
      name: 'save_patent_filing_draft',
      arguments: JSON.stringify(args),
    }],
    ...(agent === undefined ? {} : { agent }),
    signal: new AbortController().signal,
  })
  const result = batch.results[0]?.result
  if (result === undefined) throw new Error('save_patent_filing_draft returned no result')
  return result
}

interface SavedDraft {
  readonly status: 'committed' | 'replayed'
  readonly candidateId: string
  readonly candidateRecordId: string
  readonly commitId: string
  readonly resourceId: string
  readonly revisionId: string
  readonly snapshotDigest: string
  readonly byteLength: number
}

function savedDraft(value: JsonValue): SavedDraft {
  const object = value as { readonly [key: string]: JsonValue }
  if (object.status !== 'committed' && object.status !== 'replayed') {
    throw new Error('save_patent_filing_draft returned an unexpected status')
  }
  if (typeof object.candidateId !== 'string'
    || typeof object.candidateRecordId !== 'string'
    || typeof object.commitId !== 'string'
    || typeof object.resourceId !== 'string'
    || typeof object.revisionId !== 'string'
    || typeof object.snapshotDigest !== 'string'
    || typeof object.byteLength !== 'number') {
    throw new Error('save_patent_filing_draft returned an unexpected result')
  }
  return {
    status: object.status,
    candidateId: object.candidateId,
    candidateRecordId: object.candidateRecordId,
    commitId: object.commitId,
    resourceId: object.resourceId,
    revisionId: object.revisionId,
    snapshotDigest: object.snapshotDigest,
    byteLength: object.byteLength,
  }
}

describe('managed filing draft writer', () => {
  it('commits new and updated draft revisions, replays one call, and exposes exact committed bytes', async () => {
    const { ctx, workspace } = await fixture()
    const agent = await makeAgent(ctx, workspace, 'managed-draft-commit')
    const firstResult = await saveDraft(ctx, agent, 'save-draft-1', {
      draft: draftFixture(),
      caseId: String(matterId),
    })
    expect(firstResult.isError).toBe(false)
    if (firstResult.isError) throw new Error(firstResult.content.map(block => block.type === 'text' ? block.text : '').join('\n'))
    const first = savedDraft(firstResult.value)
    expect(first.status).toBe('committed')
    expect(typeof first.byteLength).toBe('number')
    expect(first.resourceId).toMatch(/^resource_[0-9a-f]{32}$/)
    expect(first.revisionId).toMatch(/^revision_[0-9a-f]{32}$/)
    expect(first.snapshotDigest).toMatch(/^sha256:[0-9a-f]{64}$/)
    expect(firstResult.content.map(block => block.type === 'text' ? block.text : '').join('\n'))
      .toContain(`资源 ${first.resourceId}，版本 ${first.revisionId}`)

    const resourceId = brandString<ResourceId>(first.resourceId)
    const revisionId = brandString<RevisionId>(first.revisionId)
    const committed = await ctx.patentCase.readCaseRevision(workspace, matterId, resourceId, revisionId)
    expect(committed.mediaType).toBe('application/json')
    expect(JSON.parse(new TextDecoder().decode(committed.bytes))).toMatchObject({
      meta: { title: '一种装置' },
    })
    expect(ctx.patentCase.digestContent(committed.bytes)).toBe(first.snapshotDigest)
    await expect(ctx.patentCasePolicy.readSessionBinding(agent.session)).resolves.toMatchObject({
      kind: 'bound',
      binding: { workspaceRoot: workspace, matterId },
    })

    const replayResult = await saveDraft(ctx, agent, 'save-draft-1', {
      draft: draftFixture(),
      caseId: String(matterId),
    })
    expect(replayResult.isError).toBe(false)
    if (replayResult.isError) throw new Error('replay failed')
    const replayed = savedDraft(replayResult.value)
    expect(replayed).toEqual({ ...first, status: 'replayed' })
    let projection = await ctx.patentCase.readCaseProjection(workspace, matterId)
    expect(projection.resources).toContainEqual(expect.objectContaining({
      resourceId,
      domainType: MANAGED_FILING_DRAFT_DOMAIN_TYPE,
      heads: [expect.objectContaining({ revisionId })],
    }))
    expect(projection.records.filter(state => state.status === 'valid' && state.record.kind === 'case.commit')).toHaveLength(1)
    expect(projection.records.filter(state => state.status === 'valid' && state.record.kind === 'case.candidate')).toHaveLength(1)

    const updateResult = await saveDraft(ctx, agent, 'save-draft-2', {
      draft: draftFixture('一种改进装置'),
      draft_resource_id: first.resourceId,
      draft_revision_id: first.revisionId,
      caseId: String(matterId),
    })
    expect(updateResult.isError).toBe(false)
    if (updateResult.isError) throw new Error('update failed')
    const updated = savedDraft(updateResult.value)
    expect(updated).toMatchObject({
      status: 'committed',
      resourceId: first.resourceId,
    })
    expect(updated.revisionId).not.toBe(first.revisionId)
    const updatedRevision = await ctx.patentCase.readCaseRevision(
      workspace,
      matterId,
      resourceId,
      brandString<RevisionId>(updated.revisionId),
    )
    expect(updatedRevision.parentRevisionIds).toEqual([revisionId])
    expect(JSON.parse(new TextDecoder().decode(updatedRevision.bytes))).toMatchObject({
      meta: { title: '一种改进装置' },
    })

    const staleResult = await saveDraft(ctx, agent, 'save-draft-stale', {
      draft: draftFixture('过期版本'),
      draft_resource_id: first.resourceId,
      draft_revision_id: first.revisionId,
      caseId: String(matterId),
    })
    expect(staleResult).toMatchObject({ isError: true, error: { info: { code: 'REVISION_STALE' } } })

    const updateReplayResult = await saveDraft(ctx, agent, 'save-draft-2', {
      draft: draftFixture('一种改进装置'),
      draft_resource_id: first.resourceId,
      draft_revision_id: first.revisionId,
      caseId: String(matterId),
    })
    expect(updateReplayResult.isError).toBe(false)
    if (updateReplayResult.isError) throw new Error('update replay failed')
    expect(savedDraft(updateReplayResult.value)).toEqual({ ...updated, status: 'replayed' })
    projection = await ctx.patentCase.readCaseProjection(workspace, matterId)
    expect(projection.records.filter(state => state.status === 'valid' && state.record.kind === 'case.commit')).toHaveLength(2)

    const additionalResult = await saveDraft(ctx, agent, 'save-draft-3', {
      draft: draftFixture('另一种装置'),
    })
    expect(additionalResult.isError).toBe(false)
    if (additionalResult.isError) throw new Error('additional create failed')
    const additional = savedDraft(additionalResult.value)
    expect(additional.status).toBe('committed')
    expect(additional.resourceId).not.toBe(first.resourceId)
    projection = await ctx.patentCase.readCaseProjection(workspace, matterId)
    expect(projection.records.filter(state => state.status === 'valid' && state.record.kind === 'case.commit')).toHaveLength(3)
  })

  it('rejects invalid drafts, unmatched ids, denied restrictions, and legacy calls without writes', async () => {
    const { ctx, workspace } = await fixture()
    const agent = await makeAgent(ctx, workspace, 'managed-draft-reject')
    const invalidFigure = draftFixture()
    invalidFigure.figureFiles = ['local.svg']
    invalidFigure.sections.drawingDescriptions = [{ kind: 'list', items: ['整体结构示意图'] }]
    const badDraft = await saveDraft(ctx, agent, 'save-bad-figure', {
      draft: invalidFigure,
      caseId: String(matterId),
    })
    expect(badDraft).toMatchObject({ isError: true, error: { info: { code: 'invalid_tool_input' } } })

    const unmatched = await saveDraft(ctx, agent, 'save-unmatched', {
      draft: draftFixture(),
      draft_resource_id: 'resource_11111111111111111111111111111111',
      caseId: String(matterId),
    })
    expect(unmatched).toMatchObject({ isError: true, error: { info: { code: 'POLICY_DENIED' } } })

    const legacy = await saveDraft(ctx, undefined, 'save-legacy', { draft: draftFixture() })
    expect(legacy).toMatchObject({ isError: true, error: { info: { code: 'setup_required' } } })

    await addRestriction(ctx, workspace, 'filing.draft.save', 1)
    const denied = await saveDraft(ctx, agent, 'save-denied', {
      draft: draftFixture(),
      caseId: String(matterId),
    })
    expect(denied).toMatchObject({ isError: true, error: { info: { code: 'POLICY_DENIED' } } })
    const projection = await ctx.patentCase.readCaseProjection(workspace, matterId)
    expect(projection.resources).toEqual([])
    expect(projection.candidates).toEqual([])
  })

  it('rejects a legacy-resolution call through the host when no Agent or policy is present', async () => {
    const { ctx } = await fixture()
    const host = ctx.get('patentFilingManaged')
    if (host === undefined) throw new Error('managed filing host missing')
    const request = {
      draft: draftFixture(),
      request: {},
    }
    await expect(host.saveManagedFilingDraft({
      signal: new AbortController().signal,
    } as never, request)).resolves.toBeUndefined()

    const noPolicy = await fixture({ mountPolicy: false })
    const noPolicyHost = noPolicy.ctx.get('patentFilingManaged')
    if (noPolicyHost === undefined) throw new Error('managed filing host missing')
    const agent = await makeAgent(noPolicy.ctx, noPolicy.workspace, 'managed-draft-no-policy')
    await expect(noPolicyHost.saveManagedFilingDraft({
      agent,
      name: 'save_patent_filing_draft',
      callId: brandString<ToolCallId>('no-policy'),
      signal: new AbortController().signal,
    } as never, request)).resolves.toBeUndefined()
    await expect(noPolicyHost.saveManagedFilingDraft({
      agent,
      name: 'save_patent_filing_draft',
      callId: brandString<ToolCallId>('mismatch'),
      signal: new AbortController().signal,
    } as never, {
      draft: draftFixture(),
      draftResourceId: 'resource_11111111111111111111111111111111',
      request: {},
    })).rejects.toMatchObject({ code: 'RECORD_INVALID' })
  })

  it('rejects a changed restriction generation before committing the staged candidate', async () => {
    const { ctx, workspace } = await fixture()
    const agent = await makeAgent(ctx, workspace, 'managed-draft-restriction-race')
    const seedResult = await saveDraft(ctx, agent, 'save-restriction-seed', {
      draft: draftFixture(),
      caseId: String(matterId),
    })
    if (seedResult.isError) throw new Error('seed failed')
    const seed = savedDraft(seedResult.value)
    const original = ctx.patentCasePolicy.resolveManagedToolOperation.bind(ctx.patentCasePolicy)
    const spy = vi.spyOn(ctx.patentCasePolicy, 'resolveManagedToolOperation').mockImplementation(async (exec, request) => {
      if (request.action === 'filing.draft.commit') {
        await addRestriction(ctx, workspace, 'model.call', 1)
      }
      return original(exec, request)
    })
    try {
      const result = await saveDraft(ctx, agent, 'save-restriction-race', {
        draft: draftFixture('受限版本'),
        draft_resource_id: seed.resourceId,
        draft_revision_id: seed.revisionId,
        caseId: String(matterId),
      })
      expect(result).toMatchObject({ isError: true, error: { info: { code: 'RESTRICTION_CHANGED' } } })
    } finally {
      spy.mockRestore()
    }
  })

  it('surfaces commit-stage service loss and concurrent head changes', async () => {
    const { ctx, workspace } = await fixture()
    const agent = await makeAgent(ctx, workspace, 'managed-draft-commit-race')
    const seedResult = await saveDraft(ctx, agent, 'save-race-seed', {
      draft: draftFixture(),
      caseId: String(matterId),
    })
    if (seedResult.isError) throw new Error('seed failed')
    const seed = savedDraft(seedResult.value)
    const original = ctx.patentCasePolicy.resolveManagedToolOperation.bind(ctx.patentCasePolicy)

    const unavailableSpy = vi.spyOn(ctx.patentCasePolicy, 'resolveManagedToolOperation').mockImplementation(async (exec, request) => {
      if (request.action === 'filing.draft.commit') return undefined
      return original(exec, request)
    })
    try {
      const unavailable = await saveDraft(ctx, agent, 'save-commit-unavailable', {
        draft: draftFixture('无法提交'),
        draft_resource_id: seed.resourceId,
        draft_revision_id: seed.revisionId,
        caseId: String(matterId),
      })
      expect(unavailable).toMatchObject({ isError: true, error: { info: { code: 'SERVICE_UNAVAILABLE' } } })
    } finally {
      unavailableSpy.mockRestore()
    }

    const raceSpy = vi.spyOn(ctx.patentCasePolicy, 'resolveManagedToolOperation').mockImplementation(async (exec, request) => {
      if (request.action === 'filing.draft.commit') {
        const hostWriter = createCaseHostWriter(ctx.patentCase)
        const nextRevision = brandString<RevisionId>(`revision_${'9'.repeat(32)}`)
        const bytes = new TextEncoder().encode('{"concurrent":true}')
        const revisionStart = await ctx.patentCase.beginOperation(operation('test.concurrent.revision', [
          { resourceId: brandString<ResourceId>(seed.resourceId), revisionId: brandString<RevisionId>(seed.revisionId) },
        ]))
        const object = await hostWriter.putCaseObject(revisionStart.context, workspace, bytes)
        await hostWriter.putCaseRecord(revisionStart.context, workspace, record('case.revision', {
          revisionId: nextRevision,
          resourceId: seed.resourceId,
          parentRevisionIds: [seed.revisionId],
          snapshotDigest: object.digest,
          mediaType: 'application/json',
          byteLength: bytes.byteLength,
          domainRecordIds: [],
        }))
        const commitStart = await ctx.patentCase.beginOperation(operation('test.concurrent.commit'))
        await hostWriter.publishCaseCommit(commitStart.context, workspace, record('case.commit', {
          operationId: commitStart.context.operationId,
          parentCommitIds: [brandString<Digest>(seed.commitId)],
          revisions: [{ resourceId: seed.resourceId, revisionId: nextRevision }],
          recordRefs: [],
          restrictionGeneration: 0,
        }))
      }
      return original(exec, request)
    })
    try {
      const raced = await saveDraft(ctx, agent, 'save-commit-raced', {
        draft: draftFixture('并发提交'),
        draft_resource_id: seed.resourceId,
        draft_revision_id: seed.revisionId,
        caseId: String(matterId),
      })
      expect(raced).toMatchObject({ isError: true, error: { info: { code: 'REVISION_STALE' } } })
    } finally {
      raceSpy.mockRestore()
    }
  })

  it('rejects a new-resource identity that already has a committed head', async () => {
    const { ctx, workspace } = await fixture()
    const agent = await makeAgent(ctx, workspace, 'managed-draft-existing-head')
    const callId = brandString<ToolCallId>('save-existing-head')
    const signal = new AbortController().signal
    const prepared = await ctx.patentCasePolicy.resolveManagedToolOperation({
      agent,
      name: 'save_patent_filing_draft',
      callId,
      signal,
    }, {
      action: 'filing.draft.save',
      operationKey: 'stage',
      request: {},
      caseId: String(matterId),
      newResources: [{ domainType: MANAGED_FILING_DRAFT_DOMAIN_TYPE }],
    })
    const existingResourceId = prepared?.newResources[0]?.resourceId
    if (existingResourceId === undefined) throw new Error('missing derived resource id')
    const hostWriter = createCaseHostWriter(ctx.patentCase)
    const resourceStart = await ctx.patentCase.beginOperation(operation('test.existing.resource'))
    await hostWriter.putCaseRecord(resourceStart.context, workspace, record('case.resource', {
      resourceId: existingResourceId,
      scope: 'shared',
      domainType: MANAGED_FILING_DRAFT_DOMAIN_TYPE,
      operationId: resourceStart.context.operationId,
    }))
    const bytes = new TextEncoder().encode('{}')
    const revisionStart = await ctx.patentCase.beginOperation(operation('test.existing.revision'))
    const object = await hostWriter.putCaseObject(revisionStart.context, workspace, bytes)
    const existingRevisionId = brandString<RevisionId>(`revision_${'8'.repeat(32)}`)
    await hostWriter.putCaseRecord(revisionStart.context, workspace, record('case.revision', {
      revisionId: existingRevisionId,
      resourceId: existingResourceId,
      parentRevisionIds: [],
      snapshotDigest: object.digest,
      mediaType: 'application/json',
      byteLength: bytes.byteLength,
      domainRecordIds: [],
    }))
    const commitStart = await ctx.patentCase.beginOperation(operation('test.existing.commit'))
    await hostWriter.publishCaseCommit(commitStart.context, workspace, record('case.commit', {
      operationId: commitStart.context.operationId,
      parentCommitIds: [],
      revisions: [{ resourceId: existingResourceId, revisionId: existingRevisionId }],
      recordRefs: [],
      restrictionGeneration: 0,
    }))
    const result = await saveDraft(ctx, agent, callId, {
      draft: draftFixture(),
      caseId: String(matterId),
    })
    expect(result).toMatchObject({ isError: true, error: { info: { code: 'REVISION_STALE' } } })
  })

  it('rejects commits when the case has multiple heads', async () => {
    const { ctx, workspace } = await fixture()
    const agent = await makeAgent(ctx, workspace, 'managed-draft-multiple-heads')
    await addRootCommit(ctx, workspace, 'test.other.one')
    await addRootCommit(ctx, workspace, 'test.other.two')
    const result = await saveDraft(ctx, agent, 'save-multiple-heads', {
      draft: draftFixture(),
      caseId: String(matterId),
    })
    expect(result).toMatchObject({ isError: true, error: { info: { code: 'WORKSPACE_CONFLICT' } } })
  })

  it('leaves no draft resource behind when commit cannot start, and a later create still resolves its head', async () => {
    const { ctx, workspace } = await fixture()
    const agent = await makeAgent(ctx, workspace, 'managed-draft-commit-unavailable-create')
    const original = ctx.patentCasePolicy.resolveManagedToolOperation.bind(ctx.patentCasePolicy)
    const spy = vi.spyOn(ctx.patentCasePolicy, 'resolveManagedToolOperation').mockImplementation(async (exec, request) => {
      if (request.action === 'filing.draft.commit') return undefined
      return original(exec, request)
    })
    try {
      const unavailable = await saveDraft(ctx, agent, 'save-create-unavailable', {
        draft: draftFixture(),
        caseId: String(matterId),
      })
      expect(unavailable).toMatchObject({ isError: true, error: { info: { code: 'SERVICE_UNAVAILABLE' } } })
    } finally {
      spy.mockRestore()
    }
    let projection = await ctx.patentCase.readCaseProjection(workspace, matterId)
    expect(projection.resources).toEqual([])
    expect(projection.records.filter(state => state.status === 'valid' && state.record.kind === 'case.commit')).toEqual([])

    const retried = await saveDraft(ctx, agent, 'save-create-after-unavailable', {
      draft: draftFixture(),
      caseId: String(matterId),
    })
    expect(retried.isError).toBe(false)
    if (retried.isError) throw new Error('retried create failed')
    const saved = savedDraft(retried.value)
    projection = await ctx.patentCase.readCaseProjection(workspace, matterId)
    expect(projection.resources).toContainEqual(expect.objectContaining({
      resourceId: saved.resourceId,
      heads: [expect.objectContaining({ revisionId: saved.revisionId })],
    }))
    const resolved = await ctx.patentCasePolicy.resolveManagedToolOperation({
      agent,
      name: 'build_patent_filing',
      callId: brandString<ToolCallId>('resolve-after-create'),
      signal: new AbortController().signal,
    }, {
      action: 'filing.review',
      request: {},
      caseId: String(matterId),
      targetDomainType: MANAGED_FILING_DRAFT_DOMAIN_TYPE,
    })
    expect(resolved?.operation.baseRevisions).toEqual([
      { resourceId: brandString<ResourceId>(saved.resourceId), revisionId: brandString<RevisionId>(saved.revisionId) },
    ])
  })

  it('recovers a create call whose derived resource record exists without a head', async () => {
    const { ctx, workspace } = await fixture()
    const agent = await makeAgent(ctx, workspace, 'managed-draft-orphan-resource')
    const callId = brandString<ToolCallId>('save-orphan-recovery')
    const prepared = await ctx.patentCasePolicy.resolveManagedToolOperation({
      agent,
      name: 'save_patent_filing_draft',
      callId,
      signal: new AbortController().signal,
    }, {
      action: 'filing.draft.save',
      operationKey: 'stage',
      request: {},
      caseId: String(matterId),
      newResources: [{ domainType: MANAGED_FILING_DRAFT_DOMAIN_TYPE }],
    })
    const orphanResourceId = prepared?.newResources[0]?.resourceId
    if (orphanResourceId === undefined) throw new Error('missing derived resource id')
    const hostWriter = createCaseHostWriter(ctx.patentCase)
    const resourceStart = await ctx.patentCase.beginOperation(operation('test.orphan.resource'))
    await hostWriter.putCaseRecord(resourceStart.context, workspace, record('case.resource', {
      resourceId: orphanResourceId,
      scope: 'shared',
      domainType: MANAGED_FILING_DRAFT_DOMAIN_TYPE,
      operationId: resourceStart.context.operationId,
    }))
    const result = await saveDraft(ctx, agent, callId, {
      draft: draftFixture(),
      caseId: String(matterId),
    })
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('orphan recovery failed')
    const saved = savedDraft(result.value)
    expect(saved.resourceId).toBe(orphanResourceId)
    const projection = await ctx.patentCase.readCaseProjection(workspace, matterId)
    expect(projection.resources).toContainEqual(expect.objectContaining({
      resourceId: orphanResourceId,
      heads: [expect.objectContaining({ revisionId: saved.revisionId })],
    }))
  })
})
