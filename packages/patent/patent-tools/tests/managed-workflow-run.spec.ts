import { afterEach, describe, expect, it } from 'vitest'
import { existsSync } from 'node:fs'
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
  type OperationId,
  type ResourceId,
  type RevisionId,
} from '@deepseek-ai/dsh-patent-case'
import { createCaseHostWriter } from '@deepseek-ai/dsh-patent-case/host'
import PatentCasePolicy from '@deepseek-ai/dsh-patent-case-policy'
import type { CaseToolProducer } from '@deepseek-ai/dsh-patent-case-tools'
import {
  FILING_REVIEW_MANIFEST_ID,
  filingDraftProjectionDigest,
  filingDraftProjectionFromDraft,
  globalAtomRegistry,
  globalStageHandlerRegistry,
  registerBuiltinAtoms,
  type PatentModelPort,
  type SpecDraft,
} from '@deepseek-ai/dsh-patent-core'
import {
  MANAGED_FILING_DRAFT_DOMAIN_TYPE,
  filingTextsFromDraft,
  serializeManagedFilingDraft,
} from '@deepseek-ai/dsh-patent-filing'
import type { SessionId } from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SessionStore from '@deepseek-ai/dsh-session-store'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import ToolRuntime, { type ToolDefinition, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import WorkingDirectory from '@deepseek-ai/dsh-working-directory'
import { legalGapsAtom, LegalGapsHandler } from '../src/atoms/legal-gaps.ts'
import { specCheckAtom, SpecCheckHandler } from '../src/atoms/spec-check.ts'
import { figureConsistencyAtom } from '../src/atoms/figure-consistency.ts'
import { resolveManagedWorkflowScope } from '../src/managed-workflow.ts'
import {
  createPatentWorkflowRunTool,
  type PatentWorkflowRunDeps,
  type PatentWorkflowRunOutput,
} from '../src/tool/patent-workflow-run.ts'

registerBuiltinAtoms()
globalAtomRegistry.register(specCheckAtom)
globalStageHandlerRegistry.register(new SpecCheckHandler())
globalAtomRegistry.register(legalGapsAtom)
globalStageHandlerRegistry.register(new LegalGapsHandler())
globalAtomRegistry.register(figureConsistencyAtom)
globalStageHandlerRegistry.register({
  name: 'figure-consistency',
  category: 'gate',
  async execute(input) {
    const drawings = input.state['has_drawings'] === true
    return {
      figure_consistency_report: drawings ? '附图标记一致性检查：通过。' : '附图标记一致性检查：不适用。',
      figure_consistency_passed: true,
      figure_consistency_findings: [],
      figure_consistency_scope: drawings ? 'case' : 'not_applicable',
      figure_consistency_status: drawings ? 'passed' : 'not_applicable',
      figure_consistency_coverage: { status: drawings ? 'complete' : 'not_applicable', figures: [], unassignedNumerals: [], limitations: [] },
    }
  },
})

const matterId = 'matter_11111111111111111111111111111111' as MatterId
const producer: CaseToolProducer = { id: 'patent-tools', version: '0.3.0', actorName: 'patent-tools' }
const producerRecord = {
  kind: 'service',
  id: 'patent-tools-managed-workflow-test',
  version: '0.3.0',
  actorName: '测试用户',
  actorId: 'actor_11111111111111111111111111111111',
  deviceId: 'device_22222222222222222222222222222222',
} as const
const roots: string[] = []
const contexts: Context[] = []
let sequence = 0

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

function operation(action = 'case.create') {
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

function draftFixture(): SpecDraft {
  return {
    meta: {
      caseNumber: 'CN2026-0001',
      title: '一种检测装置',
      applicant: '示例申请人',
      inventor: '示例发明人',
      agent: '示例代理机构',
      date: '2026-12-22',
    },
    claims: ['一种检测装置，其特征在于，包括壳体。'],
    abstract: ['本发明公开一种检测装置，包括壳体。'],
    figureFiles: [],
    patentType: 'invention',
    sections: {
      technicalField: [{ kind: 'paragraph', text: '本发明涉及检测装置技术领域。' }],
      background: [{ kind: 'paragraph', text: '现有检测装置精度不足。' }],
      summary: [{ kind: 'paragraph', text: '本发明要解决的技术问题是现有检测装置精度不足。本发明提供一种检测装置，包括壳体。本发明的有益效果是：检测精度提高。' }],
      drawingDescriptions: [],
      embodiment: [{ kind: 'paragraph', text: '实施例1：包括壳体，检测精度提高。' }],
    },
  }
}

function model(): PatentModelPort {
  return {
    stream: async function* (request) {
      const prompt = request.messages.map(message => message.content).join('\n')
      let text = '{}'
      if (prompt.includes('你是不利方的专利审查员')) {
        text = JSON.stringify({ disputes: [], notes: '通过' })
      } else if (prompt.includes('充分公开，能够实现')) {
        text = JSON.stringify({
          records: [{
            feature_id: 'C1F1',
            quote: '包括壳体',
            embodiment_id: '实施例1',
            parameter_or_effect: '检测精度提高',
            enabled: true,
          }],
          notes: '支持',
        })
      } else if (prompt.includes('概括范围得到说明书支持')) {
        text = JSON.stringify({
          records: [{
            claim_no: 1,
            generalization: '检测装置',
            quote: '包括壳体',
            parallel_lower_levels: ['包括壳体'],
            all_parallel_same_effect: true,
            defect: 'none',
            reason: '实施例1支持',
          }],
          notes: '支持',
        })
      }
      yield { type: 'delta', text }
      yield { type: 'done' }
    },
  }
}

async function fixture() {
  const workspace = await mkdtemp(join(tmpdir(), 'dsh-managed-workflow-workspace-'))
  const deviceRoot = await mkdtemp(join(tmpdir(), 'dsh-managed-workflow-device-'))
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
  const hostWriter = createCaseHostWriter(ctx.patentCase)
  const create = await ctx.patentCase.beginOperation(operation())
  await hostWriter.initializeCasePackage(create.context, workspace, record('case.bootstrap', {
    matterId,
    source: { kind: 'new' },
    operationId: create.context.operationId,
  }))
  return { ctx, workspace }
}

async function makeAgent(ctx: Context, cwd: string, id: string): Promise<Agent> {
  return createTestAgent(ctx,
    brandString<SessionId>(id),
    { provider: 'mock', model: 'mock' },
    { cwd },
  )
}

async function seedDraft(
  ctx: Context,
  workspace: string,
  draft: SpecDraft,
  bytes = serializeManagedFilingDraft(draft).bytes,
): Promise<{ readonly resourceId: ResourceId; readonly revisionId: RevisionId }> {
  const hostWriter = createCaseHostWriter(ctx.patentCase)
  sequence += 1
  const hex = sequence.toString(16).padStart(32, '0')
  const resourceId = brandString<ResourceId>(`resource_${hex}`)
  const revisionId = brandString<RevisionId>(`revision_${hex}`)
  const resourceStart = await ctx.patentCase.beginOperation(operation('test.draft.resource'))
  await hostWriter.putCaseRecord(resourceStart.context, workspace, record('case.resource', {
    resourceId,
    scope: 'shared',
    domainType: MANAGED_FILING_DRAFT_DOMAIN_TYPE,
    operationId: resourceStart.context.operationId,
  }))
  const revisionStart = await ctx.patentCase.beginOperation(operation('test.draft.revision'))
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
  const commitStart = await ctx.patentCase.beginOperation(operation('test.draft.commit'))
  await hostWriter.publishCaseCommit(commitStart.context, workspace, record('case.commit', {
    operationId: commitStart.context.operationId,
    parentCommitIds: [],
    revisions: [{ resourceId, revisionId }],
    recordRefs: [],
    restrictionGeneration: 0,
  }))
  return { resourceId, revisionId }
}

async function addRestriction(
  ctx: Context,
  workspace: string,
  action: string,
  generation: number,
) {
  const hostWriter = createCaseHostWriter(ctx.patentCase)
  const start = await ctx.patentCase.beginOperation(operation('case.restriction'))
  await hostWriter.putCaseRecord(start.context, workspace, record('case.restriction', {
    restrictionId: `restriction_${String(generation).repeat(32)}`,
    generation,
    parentRestrictionIds: [],
    mode: 'restrict',
    rules: [{ ruleId: 'workflow-guard', effect: 'deny', action }],
    operationId: start.context.operationId,
  }))
}

function toolExec(agent: Agent, callId = 'call-1'): ToolRunContext {
  return {
    agent,
    name: 'patent_workflow_run',
    callId: brandString<ToolCallId>(callId),
    signal: new AbortController().signal,
  } as never
}

function workflowTool(
  ctx: Context,
  workspace: string,
  options: Pick<PatentWorkflowRunDeps, 'model' | 'resolveManagedScope'> = {},
): ToolDefinition {
  return createPatentWorkflowRunTool({
    model: options.model ?? model(),
    search: async () => [],
    cwd: workspace,
    resolveManagedScope: options.resolveManagedScope ?? ((exec, input) => resolveManagedWorkflowScope(ctx, exec, {
      ...(input.graph === undefined ? {} : { graph: input.graph }),
      ...(input.manifestId === undefined ? {} : { manifestId: input.manifestId }),
      ...(input.caseId === undefined ? {} : { caseId: input.caseId }),
      ...(input.draft_resource_id === undefined ? {} : { draftResourceId: input.draft_resource_id }),
      ...(input.draft_revision_id === undefined ? {} : { draftRevisionId: input.draft_revision_id }),
      request: input,
    }, producer)),
  })
}

async function runManaged(
  ctx: Context,
  workspace: string,
  agent: Agent,
  args: Record<string, unknown>,
  options: Pick<PatentWorkflowRunDeps, 'model' | 'resolveManagedScope'> = {},
): Promise<PatentWorkflowRunOutput> {
  const tool = workflowTool(ctx, workspace, options)
  return await tool.execute(args, toolExec(agent)) as PatentWorkflowRunOutput
}

describe('managed patent_workflow_run', () => {
  it('runs filing review against the committed managed draft and writes only managed records', async () => {
    const { ctx, workspace } = await fixture()
    const agent = await makeAgent(ctx, workspace, 'managed-workflow-success')
    const draft = draftFixture()
    const seeded = await seedDraft(ctx, workspace, draft)
    const figureEvidenceRef = `figure_acceptance@${'d'.repeat(64)}`
    const value = await runManaged(ctx, workspace, agent, {
      manifestId: FILING_REVIEW_MANIFEST_ID,
      caseId: String(matterId),
      input: '',
      figureEvidenceRefs: [figureEvidenceRef],
    })
    expect(value.ok).toBe(true)
    expect(value.evaluated).toBe(true)
    expect(value.completed).toBe(true)
    expect(value.persistNote).toContain('受管案件操作')
    expect(value.runId).toMatch(new RegExp(`^${matterId}__${FILING_REVIEW_MANIFEST_ID}__operation_[0-9a-f]{32}$`))
    const receipt = value.filingReview?.receipt
    if (receipt === undefined) throw new Error('missing managed filing review receipt')
    expect(receipt).toMatchObject({
      manifestId: FILING_REVIEW_MANIFEST_ID,
      caseId: String(matterId),
      evaluated: true,
      completed: true,
      readiness: 'checks-clear',
    })
    expect(receipt.draftDigest).toBe(filingDraftProjectionDigest(
      filingDraftProjectionFromDraft(draft, filingTextsFromDraft(draft), {
        figureEvidenceRefs: [figureEvidenceRef],
      }),
    ))
    const receiptRef = value.filingReview?.receiptRef
    expect(receiptRef).toMatch(/^filing_review@[0-9a-f]{64}$/)
    const projection = await ctx.patentCase.readCaseProjection(workspace, matterId)
    const artifactRefs = projection.records.flatMap(state =>
      state.status === 'valid'
      && state.record.kind === 'patent.tools.artifact'
      && state.record.body.registration === 'evidence'
      && typeof state.record.body.ref === 'string'
        ? [state.record.body.ref]
        : [])
    expect(artifactRefs).toContain(receiptRef)
    const candidateBodies = projection.records.flatMap(state =>
      state.status === 'valid' && state.record.kind === 'case.candidate'
        ? [state.record.body]
        : [])
    expect(candidateBodies).toHaveLength(1)
    const candidate = candidateBodies[0]
    expect(candidate?.targets).toEqual([
      { resourceId: seeded.resourceId, baseRevisionId: seeded.revisionId },
    ])
    expect(candidate?.artifactDigests).toEqual([`sha256:${receiptRef?.slice('filing_review@'.length)}`])
    expect(candidate?.inputRefs).toContain(receiptRef)
    expect(candidate?.inputRefs).toContain(figureEvidenceRef)
    expect(existsSync(join(workspace, 'data'))).toBe(false)
  })

  it('can lock an explicit committed draft revision and reject invalid stored drafts', async () => {
    const { ctx, workspace } = await fixture()
    const agent = await makeAgent(ctx, workspace, 'managed-workflow-explicit')
    const draft = draftFixture()
    draft.figureFiles = [`drawing_artifact@${'a'.repeat(64)}`]
    draft.figureContents = [{ content: 'structure', source: 'line-art', purpose: '整体结构示意图' }]
    draft.sections.drawingDescriptions = [{ kind: 'list', items: ['整体结构示意图'] }]
    const seeded = await seedDraft(ctx, workspace, draft)
    const explicit = await runManaged(ctx, workspace, agent, {
      manifestId: FILING_REVIEW_MANIFEST_ID,
      caseId: String(matterId),
      input: '',
      draft_resource_id: seeded.resourceId,
      draft_revision_id: seeded.revisionId,
    })
    expect(explicit.evaluated).toBe(true)
    expect(explicit.filingReview?.receipt.caseId).toBe(String(matterId))

    const invalidJsonFixture = await fixture()
    const invalidJsonAgent = await makeAgent(invalidJsonFixture.ctx, invalidJsonFixture.workspace, 'managed-workflow-bad-json')
    const invalidJsonResource = await seedDraft(
      invalidJsonFixture.ctx,
      invalidJsonFixture.workspace,
      draft,
      new TextEncoder().encode('{bad'),
    )
    await expect(runManaged(invalidJsonFixture.ctx, invalidJsonFixture.workspace, invalidJsonAgent, {
      manifestId: FILING_REVIEW_MANIFEST_ID,
      caseId: String(matterId),
      input: '',
      draft_resource_id: invalidJsonResource.resourceId,
      draft_revision_id: invalidJsonResource.revisionId,
    })).rejects.toMatchObject({ code: 'invalid_tool_input' })

    const invalidDraftFixture = await fixture()
    const invalidDraftAgent = await makeAgent(invalidDraftFixture.ctx, invalidDraftFixture.workspace, 'managed-workflow-bad-draft')
    const invalidDraftResource = await seedDraft(
      invalidDraftFixture.ctx,
      invalidDraftFixture.workspace,
      draft,
      new TextEncoder().encode('{}'),
    )
    await expect(runManaged(invalidDraftFixture.ctx, invalidDraftFixture.workspace, invalidDraftAgent, {
      manifestId: FILING_REVIEW_MANIFEST_ID,
      caseId: String(matterId),
      input: '',
      draft_resource_id: invalidDraftResource.resourceId,
      draft_revision_id: invalidDraftResource.revisionId,
    })).rejects.toMatchObject({ code: 'invalid_tool_input' })
  })

  it('rejects unadapted managed workflow calls and unsupported managed request forms before running', async () => {
    const { ctx, workspace } = await fixture()
    const agent = await makeAgent(ctx, workspace, 'managed-workflow-reject')
    await ctx.patentCasePolicy.bindSession(agent, { workspaceRoot: workspace, matterId })
    const draft = draftFixture()
    const seeded = await seedDraft(ctx, workspace, draft)
    const tool = workflowTool(ctx, workspace)
    await expect(tool.execute({
      manifestId: 'patent_disclosure_v1',
      caseId: String(matterId),
      input: 'x',
    }, toolExec(agent, 'reject-manifest'))).rejects.toMatchObject({ code: 'unsupported_tool' })
    await expect(tool.execute({
      graph: 'novelty',
      caseId: String(matterId),
      input: 'x',
    }, toolExec(agent, 'reject-graph'))).rejects.toMatchObject({ code: 'unsupported_tool' })
    await expect(tool.execute({
      manifestId: FILING_REVIEW_MANIFEST_ID,
      caseId: String(matterId),
      input: '',
      draft,
    }, toolExec(agent, 'reject-inline-draft'))).rejects.toMatchObject({ code: 'invalid_tool_input' })
    await expect(tool.execute({
      manifestId: FILING_REVIEW_MANIFEST_ID,
      caseId: String(matterId),
      input: '',
      run_in_background: true,
    }, toolExec(agent, 'reject-background'))).rejects.toMatchObject({ code: 'invalid_tool_input' })
    await expect(tool.execute({
      manifestId: FILING_REVIEW_MANIFEST_ID,
      caseId: String(matterId),
      input: '',
      artifacts: [{ name: 'claims_draft', ref: `claims_draft@${'a'.repeat(12)}` }],
    }, toolExec(agent, 'reject-artifacts'))).rejects.toMatchObject({ code: 'invalid_tool_input' })
    await expect(tool.execute({
      manifestId: FILING_REVIEW_MANIFEST_ID,
      caseId: String(matterId),
      input: '',
      draft_resource_id: seeded.resourceId,
    }, toolExec(agent, 'reject-unpaired'))).rejects.toMatchObject({ code: 'invalid_tool_input' })

    const invalidBaseTool = workflowTool(ctx, workspace, {
      resolveManagedScope: async (exec, input) => {
        const resolved = await resolveManagedWorkflowScope(ctx, exec, {
          manifestId: input.manifestId,
          caseId: input.caseId,
          request: input,
        }, producer)
        if (resolved?.kind !== 'supported') return resolved
        return {
          kind: 'supported',
          scope: { ...resolved.scope, baseRevisions: [] },
        }
      },
    })
    await expect(invalidBaseTool.execute({
      manifestId: FILING_REVIEW_MANIFEST_ID,
      caseId: String(matterId),
      input: '',
    }, toolExec(agent, 'reject-invalid-base'))).rejects.toMatchObject({ code: 'invalid_tool_input' })

    const legacy = workflowTool(ctx, workspace, {
      resolveManagedScope: async () => undefined,
    })
    await expect(legacy.execute({
      manifestId: FILING_REVIEW_MANIFEST_ID,
      caseId: 'CN-Q5-0001',
      input: '',
      draft,
      draft_resource_id: seeded.resourceId,
      draft_revision_id: seeded.revisionId,
    }, toolExec(agent, 'reject-legacy-ids'))).rejects.toMatchObject({ code: 'invalid_tool_input' })
  })

  it('rejects a restriction change before writing the receipt or candidate', async () => {
    const { ctx, workspace } = await fixture()
    const agent = await makeAgent(ctx, workspace, 'managed-workflow-restriction')
    await seedDraft(ctx, workspace, draftFixture())
    let changed = false
    const tool = workflowTool(ctx, workspace, {
      model: {
        stream: async function* () {
          if (!changed) {
            changed = true
            await addRestriction(ctx, workspace, 'filing.review', 1)
          }
          yield { type: 'delta', text: '{}' }
          yield { type: 'done' }
        },
      },
    })
    await expect(tool.execute({
      manifestId: FILING_REVIEW_MANIFEST_ID,
      caseId: String(matterId),
      input: '',
    }, toolExec(agent))).rejects.toMatchObject({ code: 'RESTRICTION_CHANGED' })
    const projection = await ctx.patentCase.readCaseProjection(workspace, matterId)
    expect(projection.records.some(state =>
      state.status === 'valid' && state.record.kind === 'patent.tools.artifact')).toBe(false)
    expect(projection.candidates).toEqual([])
  })

  it('reports managed receipt storage mismatches and unexpected storage failures', async () => {
    const mismatch = await fixture()
    const mismatchAgent = await makeAgent(mismatch.ctx, mismatch.workspace, 'managed-workflow-mismatch')
    await seedDraft(mismatch.ctx, mismatch.workspace, draftFixture())
    await expect(runManaged(mismatch.ctx, mismatch.workspace, mismatchAgent, {
      manifestId: FILING_REVIEW_MANIFEST_ID,
      caseId: String(matterId),
      input: '',
    }, {
      resolveManagedScope: async (exec, input) => {
        const resolved = await resolveManagedWorkflowScope(mismatch.ctx, exec, {
          manifestId: input.manifestId,
          caseId: input.caseId,
          request: input,
        }, producer)
        if (resolved?.kind !== 'supported') return resolved
        return {
          kind: 'supported',
          scope: {
            ...resolved.scope,
            artifacts: {
              ...resolved.scope.artifacts,
              putContentAddressed: async () => ({
                ref: `filing_review@${'0'.repeat(64)}`,
                digest: '0'.repeat(64),
              }),
            },
          },
        }
      },
    })).rejects.toMatchObject({ code: 'tool_execution_failed' })
    const mismatchProjection = await mismatch.ctx.patentCase.readCaseProjection(mismatch.workspace, matterId)
    expect(mismatchProjection.candidates).toEqual([])

    const explosion = await fixture()
    const explosionAgent = await makeAgent(explosion.ctx, explosion.workspace, 'managed-workflow-explosion')
    await seedDraft(explosion.ctx, explosion.workspace, draftFixture())
    await expect(runManaged(explosion.ctx, explosion.workspace, explosionAgent, {
      manifestId: FILING_REVIEW_MANIFEST_ID,
      caseId: String(matterId),
      input: '',
    }, {
      resolveManagedScope: async (exec, input) => {
        const resolved = await resolveManagedWorkflowScope(explosion.ctx, exec, {
          manifestId: input.manifestId,
          caseId: input.caseId,
          request: input,
        }, producer)
        if (resolved?.kind !== 'supported') return resolved
        return {
          kind: 'supported',
          scope: {
            ...resolved.scope,
            artifacts: {
              ...resolved.scope.artifacts,
              putContentAddressed: async () => {
                throw new Error('storage exploded')
              },
            },
          },
        }
      },
    })).rejects.toMatchObject({ code: 'tool_execution_failed' })
  })

  it('classifies legacy and unsupported managed workflow calls without policy side effects', async () => {
    const noPolicy = new Context()
    await expect(resolveManagedWorkflowScope(noPolicy, {} as never, {
      request: {},
    }, producer)).resolves.toBeUndefined()
    const { ctx, workspace } = await fixture()
    const other = await mkdtemp(join(tmpdir(), 'dsh-managed-workflow-legacy-'))
    roots.push(other)
    const legacyAgent = await makeAgent(ctx, workspace, 'managed-workflow-legacy-scope')
    await expect(resolveManagedWorkflowScope(ctx, {
      agent: legacyAgent,
      name: 'patent_workflow_run',
      callId: brandString<ToolCallId>('legacy-scope'),
      signal: new AbortController().signal,
    }, {
      manifestId: FILING_REVIEW_MANIFEST_ID,
      request: {},
    }, producer)).resolves.toBeUndefined()
    await expect(resolveManagedWorkflowScope(ctx, {
      agent: legacyAgent,
      name: 'patent_workflow_run',
      callId: brandString<ToolCallId>('legacy-non-filing-scope'),
      signal: new AbortController().signal,
    }, {
      manifestId: 'patent_disclosure_v1',
      request: {},
    }, producer)).resolves.toBeUndefined()
    const unmanagedAgent = await makeAgent(ctx, other, 'managed-workflow-unmanaged')
    await expect(resolveManagedWorkflowScope(ctx, {
      agent: unmanagedAgent,
      name: 'patent_workflow_run',
      callId: brandString<ToolCallId>('unmanaged-scope'),
      signal: new AbortController().signal,
    }, {
      manifestId: FILING_REVIEW_MANIFEST_ID,
      request: {},
    }, producer)).resolves.toBeUndefined()
  })
})
