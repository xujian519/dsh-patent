import { afterEach, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { ToolExecutionToken } from '@deepseek-ai/dsh-tools/src/contracts.ts'
import type { PatentModelPort, WorkflowContext } from '@deepseek-ai/dsh-patent-core'
import {
  artifactRef,
  putArtifact,
  type ArtifactName,
} from '@deepseek-ai/dsh-patent-workflow/artifacts'
import { PatentToolError } from '../src/error.ts'
import {
  createPatentWorkflowRunTool,
  renderWorkflowRun,
  type PatentWorkflowRunDeps,
  type PatentWorkflowRunOutput,
} from '../src/tool/patent-workflow-run.ts'
import { resolveWorkflowArtifactInputs } from '../src/tool/internal/workflow-artifacts.ts'

let caseDir: string | undefined

afterEach(async () => {
  if (caseDir !== undefined) {
    await rm(caseDir, { recursive: true, force: true })
    caseDir = undefined
  }
})

async function makeCase(): Promise<string> {
  caseDir = await mkdtemp(join(tmpdir(), 'dsh-wf-artifact-input-'))
  return caseDir
}

/** Write one artifact and return its ref. */
async function seedArtifact(
  dir: string,
  name: ArtifactName,
  text: string,
  stageId = 'draft_claims',
): Promise<string> {
  const meta = await putArtifact(dir, { name, text, stageId, manifestId: 'test', runId: 'run-1' })
  return meta.ref
}

const ARTIFACT_STATE_KEYS: readonly (readonly [ArtifactName, readonly string[]])[] = [
  ['claims_draft', ['claims']],
  ['oa_previous_claims', ['previous_claims', 'claims']],
  ['spec_draft', ['previous_specification']],
  ['claim_strategy', ['previous_claim_strategy']],
  ['oa_previous_claim_strategy', ['previous_claim_strategy']],
  ['feature_table', ['previous_feature_table']],
  ['search_summary', ['previous_search_summary']],
  ['response_plan', ['previous_response_plan']],
]

describe('resolveWorkflowArtifactInputs', () => {
  it.each(ARTIFACT_STATE_KEYS)('maps %s to %j', async (name, stateKeys) => {
    const dir = await makeCase()
    const text = `${name} 的内容`
    const ref = await seedArtifact(dir, name, text)

    const resolved = await resolveWorkflowArtifactInputs(dir, [{ name, ref }], { claimsProvided: false })

    expect(resolved.state).toEqual(Object.fromEntries(stateKeys.map(key => [key, text])))
    expect(resolved.resolved).toEqual([{ name, digest: ref.slice(name.length + 1), stageId: 'draft_claims' }])
    expect(resolved.overridden).toEqual([])
  })

  it('returns empty results for an empty list', async () => {
    const dir = await makeCase()
    await expect(resolveWorkflowArtifactInputs(dir, [], { claimsProvided: false }))
      .resolves.toEqual({ state: {}, resolved: [], overridden: [] })
  })

  it('lets explicit claims win for claims_draft and reports the skipped artifact', async () => {
    const dir = await makeCase()
    const ref = await seedArtifact(dir, 'claims_draft', '本轮权项')

    const resolved = await resolveWorkflowArtifactInputs(dir, [{ name: 'claims_draft', ref }], {
      claimsProvided: true,
    })

    expect(resolved.state).toEqual({})
    expect(resolved.overridden).toEqual([{ name: 'claims_draft', digest: ref.split('@')[1] }])
  })

  it('keeps previous_claims while explicit claims wins', async () => {
    const dir = await makeCase()
    const ref = await seedArtifact(dir, 'oa_previous_claims', '上一轮权项')

    const resolved = await resolveWorkflowArtifactInputs(dir, [{ name: 'oa_previous_claims', ref }], {
      claimsProvided: true,
    })

    expect(resolved.state).toEqual({ previous_claims: '上一轮权项' })
    expect(resolved.overridden).toEqual([])
  })

  it('falls back to the known producer stage when the index is absent', async () => {
    const dir = await makeCase()
    const ref = await seedArtifact(dir, 'spec_draft', '说明书', 'draft_specification')
    await rm(join(dir, 'artifacts', 'index.json'))

    const resolved = await resolveWorkflowArtifactInputs(dir, [{ name: 'spec_draft', ref }], {
      claimsProvided: false,
    })

    expect(resolved.resolved[0]?.stageId).toBe('draft_specification')
  })

  it('rejects a duplicate name before reading', async () => {
    const dir = await makeCase()
    const ref = await seedArtifact(dir, 'claims_draft', '权项')
    await expect(resolveWorkflowArtifactInputs(dir, [
      { name: 'claims_draft', ref },
      { name: 'claims_draft', ref },
    ], { claimsProvided: false })).rejects.toThrow('重复')
  })

  it('rejects two names that map to the same state key', async () => {
    const dir = await makeCase()
    const claims = await seedArtifact(dir, 'claims_draft', '本轮权项')
    const previous = await seedArtifact(dir, 'oa_previous_claims', '上一轮权项')
    await expect(resolveWorkflowArtifactInputs(dir, [
      { name: 'claims_draft', ref: claims },
      { name: 'oa_previous_claims', ref: previous },
    ], { claimsProvided: false })).rejects.toThrow('都映射到 state 键 "claims"')
  })

  it('rejects a ref whose name differs from the entry name', async () => {
    const dir = await makeCase()
    const ref = await seedArtifact(dir, 'spec_draft', '说明书')
    await expect(resolveWorkflowArtifactInputs(dir, [{ name: 'claims_draft', ref }], { claimsProvided: false }))
      .rejects.toThrow('不一致')
  })

  it('rejects a name outside the whitelist', async () => {
    const dir = await makeCase()
    await expect(resolveWorkflowArtifactInputs(dir, [{ name: 'bogus', ref: 'bogus@000000000000' }], {
      claimsProvided: false,
    })).rejects.toThrow('不在白名单')
  })

  it('rejects a figure evidence artifact name as a workflow input', async () => {
    const dir = await makeCase()
    const ref = await seedArtifact(dir, 'figure_acceptance', '{}')
    await expect(resolveWorkflowArtifactInputs(dir, [{ name: 'figure_acceptance', ref }], {
      claimsProvided: false,
    })).rejects.toThrow('只能由成文复核读取')
  })

  it('rejects a ref that resolves to a figure evidence artifact', async () => {
    const dir = await makeCase()
    const ref = await seedArtifact(dir, 'figure_review', '{}')
    await expect(resolveWorkflowArtifactInputs(dir, [{ name: 'claims_draft', ref }], {
      claimsProvided: false,
    })).rejects.toThrow('不能作为工作流输入')
  })

  it('rejects a malformed ref', async () => {
    const dir = await makeCase()
    await expect(resolveWorkflowArtifactInputs(dir, [{ name: 'claims_draft', ref: 'not-a-ref' }], {
      claimsProvided: false,
    })).rejects.toThrow('格式无效')
  })

  it('reports a missing artifact instead of falling back', async () => {
    const dir = await makeCase()
    await expect(resolveWorkflowArtifactInputs(dir, [{ name: 'claims_draft', ref: artifactRef('claims_draft', '缺失') }], {
      claimsProvided: false,
    })).rejects.toBeInstanceOf(PatentToolError)
    await expect(resolveWorkflowArtifactInputs(dir, [{ name: 'claims_draft', ref: artifactRef('claims_draft', '缺失') }], {
      claimsProvided: false,
    })).rejects.toMatchObject({ code: 'file_not_found' })
  })

  it('reports a digest mismatch', async () => {
    const dir = await makeCase()
    await mkdir(join(dir, 'artifacts'), { recursive: true })
    await writeFile(join(dir, 'artifacts', 'claims_draft@000000000000.md'), '与 digest 不符的内容')
    const entries = [{ name: 'claims_draft', ref: 'claims_draft@000000000000' }]
    await expect(resolveWorkflowArtifactInputs(dir, entries, { claimsProvided: false }))
      .rejects.toMatchObject({ code: 'file_not_found' })
    await expect(resolveWorkflowArtifactInputs(dir, entries, { claimsProvided: false }))
      .rejects.toThrow('digest 与引用不符')
  })

  it('reports an unreadable index', async () => {
    const dir = await makeCase()
    const ref = await seedArtifact(dir, 'claims_draft', '权项')
    await rm(join(dir, 'artifacts', 'index.json'))
    await mkdir(join(dir, 'artifacts', 'index.json'))
    await expect(resolveWorkflowArtifactInputs(dir, [{ name: 'claims_draft', ref }], { claimsProvided: false }))
      .rejects.toMatchObject({ code: 'file_not_found' })
  })

  it('reports a storage read failure as tool_execution_failed', async () => {
    const dir = await makeCase()
    await writeFile(join(dir, 'artifacts'), 'blocker')
    await expect(resolveWorkflowArtifactInputs(dir, [
      { name: 'claims_draft', ref: 'claims_draft@000000000000' },
    ], { claimsProvided: false })).rejects.toMatchObject({ code: 'tool_execution_failed' })
  })

  it.each([
    ['null', null],
    ['an array', []],
    ['a missing name', { ref: 'claims_draft@000000000000' }],
    ['an empty name', { name: '', ref: 'claims_draft@000000000000' }],
    ['a non-string name', { name: 1, ref: 'claims_draft@000000000000' }],
    ['a missing ref', { name: 'claims_draft' }],
    ['an empty ref', { name: 'claims_draft', ref: '' }],
    ['a non-string ref', { name: 'claims_draft', ref: 1 }],
  ])('rejects %s', async (_label, entry) => {
    const dir = await makeCase()
    await expect(resolveWorkflowArtifactInputs(dir, [entry], { claimsProvided: false }))
      .rejects.toMatchObject({ code: 'invalid_tool_input' })
  })
})

function toolExec(): ToolRunContext {
  const callId = ToolCallId('call-artifacts')
  return {
    callId,
    rootCallId: callId,
    name: 'patent_workflow_run',
    arguments: {},
    signal: new AbortController().signal,
    token: Symbol('test-execution') as ToolExecutionToken,
    deferContext: () => {},
    concludeTurn: () => {},
  }
}

function fakeModel(): PatentModelPort {
  return {
    stream: async function* () {
      yield { type: 'delta', text: '{}' }
      yield { type: 'done' }
    },
  }
}

/** A workflow seam that records the context the tool hands to its runner. */
function capturingWorkflow(): {
  workflow: NonNullable<PatentWorkflowRunDeps['workflow']>
  ctx: () => WorkflowContext | undefined
} {
  let captured: WorkflowContext | undefined
  return {
    ctx: () => captured,
    workflow: () => ({
      runWorkflow: async (manifest, ctx) => {
        captured = ctx
        return {
          manifestId: manifest.id,
          caseType: manifest.caseType,
          completed: true,
          stages: [],
          degradedSteps: [],
          summary: 'ok',
        }
      },
      appendPlanCompiledEvent: () => {},
    }),
  }
}

describe('patent_workflow_run artifacts input', () => {
  it('injects resolved artifacts into the run context and reports receipts', async () => {
    const dir = await makeCase()
    const claims = await seedArtifact(dir, 'claims_draft', '权利要求 1', 'draft_claims')
    const spec = await seedArtifact(dir, 'spec_draft', '说明书正文', 'draft_specification')
    const seam = capturingWorkflow()
    const tool = createPatentWorkflowRunTool({
      model: fakeModel(),
      workflow: seam.workflow,
    })

    const value = (await tool.execute({
      manifestId: 'patent_disclosure_v1',
      caseId: dir,
      input: 'material',
      approveStageIds: [],
      artifacts: [
        { name: 'claims_draft', ref: claims },
        { name: 'spec_draft', ref: spec },
      ],
    }, toolExec())) as PatentWorkflowRunOutput

    expect(seam.ctx()?.['claims']).toBe('权利要求 1')
    expect(seam.ctx()?.['previous_specification']).toBe('说明书正文')
    expect(value.artifactsResolved).toEqual([
      { name: 'claims_draft', digest: claims.split('@')[1], stageId: 'draft_claims' },
      { name: 'spec_draft', digest: spec.split('@')[1], stageId: 'draft_specification' },
    ])
    expect(value.artifactsOverridden).toBeUndefined()
    expect(renderWorkflowRun(value)).toContain('制品: 已解析')
  })

  it('keeps explicit claims, reports the skipped claims_draft, and injects nothing', async () => {
    const dir = await makeCase()
    const ref = await seedArtifact(dir, 'claims_draft', '本轮权项')
    const seam = capturingWorkflow()
    const tool = createPatentWorkflowRunTool({
      model: fakeModel(),
      workflow: seam.workflow,
    })

    const value = (await tool.execute({
      manifestId: 'patent_disclosure_v1',
      caseId: dir,
      input: 'material',
      claims: '本轮权项',
      artifacts: [{ name: 'claims_draft', ref }],
    }, toolExec())) as PatentWorkflowRunOutput

    expect(seam.ctx()?.['claims']).toBe('本轮权项')
    expect(value.artifactsOverridden).toEqual([{ name: 'claims_draft', digest: ref.split('@')[1] }])
    expect(renderWorkflowRun(value)).toContain('显式 claims 优先')
  })

  it('keeps previous_claims while explicit claims wins', async () => {
    const dir = await makeCase()
    const ref = await seedArtifact(dir, 'oa_previous_claims', '上一轮权项')
    const seam = capturingWorkflow()
    const tool = createPatentWorkflowRunTool({
      model: fakeModel(),
      workflow: seam.workflow,
    })

    const value = (await tool.execute({
      manifestId: 'patent_disclosure_v1',
      caseId: dir,
      input: 'material',
      claims: '本轮权项',
      artifacts: [{ name: 'oa_previous_claims', ref }],
    }, toolExec())) as PatentWorkflowRunOutput

    expect(seam.ctx()?.['claims']).toBe('本轮权项')
    expect(seam.ctx()?.['previous_claims']).toBe('上一轮权项')
    expect(value.artifactsOverridden).toBeUndefined()
  })

  it('injects the artifact when claims is whitespace only', async () => {
    const dir = await makeCase()
    const ref = await seedArtifact(dir, 'oa_previous_claims', '上一轮权项')
    const seam = capturingWorkflow()
    const tool = createPatentWorkflowRunTool({
      model: fakeModel(),
      workflow: seam.workflow,
    })

    await tool.execute({
      manifestId: 'patent_disclosure_v1',
      caseId: dir,
      input: 'material',
      claims: '   ',
      artifacts: [{ name: 'oa_previous_claims', ref }],
    }, toolExec())

    expect(seam.ctx()?.['claims']).toBe('上一轮权项')
    expect(seam.ctx()?.['previous_claims']).toBe('上一轮权项')
  })

  it('accepts an empty artifacts list without a case id', async () => {
    const seam = capturingWorkflow()
    const tool = createPatentWorkflowRunTool({
      model: fakeModel(),
      workflow: seam.workflow,
    })

    const value = (await tool.execute({
      manifestId: 'patent_disclosure_v1',
      input: 'material',
      artifacts: [],
    }, toolExec())) as PatentWorkflowRunOutput

    expect(value.ok).toBe(true)
    expect(value.artifactsResolved).toBeUndefined()
  })

  it('requires a case id', async () => {
    const tool = createPatentWorkflowRunTool({ model: fakeModel() })
    await expect(tool.execute({
      manifestId: 'patent_disclosure_v1',
      input: 'material',
      artifacts: [{ name: 'claims_draft', ref: 'claims_draft@000000000000' }],
    }, toolExec())).rejects.toThrow('需要 caseId')
  })

  it('rejects artifacts together with approveStageIds', async () => {
    const dir = await makeCase()
    const tool = createPatentWorkflowRunTool({ model: fakeModel() })
    await expect(tool.execute({
      manifestId: 'patent_disclosure_v1',
      caseId: dir,
      input: 'material',
      approveStageIds: ['review_gate'],
      artifacts: [{ name: 'claims_draft', ref: 'claims_draft@000000000000' }],
    }, toolExec())).rejects.toThrow('不能同时使用')
  })

  it('rejects artifacts on the graph path', async () => {
    const tool = createPatentWorkflowRunTool({ model: fakeModel() })
    await expect(tool.execute({
      graph: 'novelty',
      input: 'material',
      artifacts: [{ name: 'claims_draft', ref: 'claims_draft@000000000000' }],
    }, toolExec())).rejects.toThrow('仅支持 manifest 路径')
  })
})
