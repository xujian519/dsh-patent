import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { PipelineState, WorkflowRunResult, WorkflowStageResult } from '@deepseek-ai/dsh-patent-core'
import {
  backfillArtifacts,
  collectStageArtifacts,
  createArtifactCollector,
  getArtifact,
  listArtifacts,
} from '@deepseek-ai/dsh-patent-workflow/artifacts'

let temp: string | undefined

afterEach(async () => {
  if (temp !== undefined) {
    await rm(temp, { recursive: true, force: true })
    temp = undefined
  }
})

async function makeCase(): Promise<string> {
  temp = await mkdtemp(join(tmpdir(), 'dsh-artifact-collect-'))
  return temp
}

function resumeFrom(stages: WorkflowRunResult['stages']): WorkflowRunResult {
  return {
    manifestId: 'patent_disclosure_v1',
    caseType: 'disclosure',
    completed: false,
    stages,
    degradedSteps: [],
    summary: '',
    interrupted: { stageId: 'gate', message: 'wait', data: {} },
    recovery: {
      nextStageIndex: stages.length,
      state: {},
      rewindCounts: {},
      pendingRevisions: [],
    },
  }
}

describe('collectStageArtifacts', () => {
  it('maps the six named outputs and serializes structured state', () => {
    const state: PipelineState = {
      claims_draft: '权利要求 1',
      specification: '说明书',
      claim_strategy_report: '策略报告',
      claim_strategy: { nodes: [{ number: 1 }] },
      search_summary: '检索摘要',
      response_plan: { strategy: '争辩' },
    }
    expect(collectStageArtifacts('draft_claims', state)).toEqual([{ name: 'claims_draft', text: '权利要求 1' }])
    expect(collectStageArtifacts('draft_specification', state)).toEqual([{ name: 'spec_draft', text: '说明书' }])
    expect(collectStageArtifacts('search', state)).toEqual([{ name: 'search_summary', text: '检索摘要' }])
    expect(collectStageArtifacts('response-plan', state)).toEqual([
      { name: 'response_plan', text: JSON.stringify({ strategy: '争辩' }, null, 2) },
    ])
    expect(collectStageArtifacts('claim_strategy', state)).toEqual([
      { name: 'claim_strategy', text: '策略报告' },
      { name: 'feature_table', text: JSON.stringify({ nodes: [{ number: 1 }] }, null, 2) },
    ])
  })

  it('falls back from a missing report to the structured strategy and skips empty values', () => {
    const state: PipelineState = {
      claim_strategy_report: '   ',
      claim_strategy: { nodes: [] },
      search_summary: '',
    }
    expect(collectStageArtifacts('claim_strategy', state)).toEqual([
      { name: 'claim_strategy', text: JSON.stringify({ nodes: [] }, null, 2) },
      { name: 'feature_table', text: JSON.stringify({ nodes: [] }, null, 2) },
    ])
    expect(collectStageArtifacts('search', state)).toEqual([])
    expect(collectStageArtifacts('unknown-stage', state)).toEqual([])
    expect(collectStageArtifacts('draft_claims', state)).toEqual([])
    expect(collectStageArtifacts('draft_claims', { claims_draft: null })).toEqual([])
    expect(collectStageArtifacts('draft_claims', { claims_draft: 42 })).toEqual([{ name: 'claims_draft', text: '42' }])
    expect(collectStageArtifacts('draft_claims', { claims_draft: Symbol('ignored') })).toEqual([])
  })
})

describe('createArtifactCollector', () => {
  it('queues writes and flushes them before returning warnings', async () => {
    const caseDir = await makeCase()
    const collector = createArtifactCollector({ caseDir, manifestId: 'patent_disclosure_v1', runId: 'run-1' })
    collector.onStageOutput('draft_claims', { claims_draft: '权利要求 1' })
    collector.onStageOutput('search', { search_summary: '检索摘要' })
    await collector.flush()
    const metas = await listArtifacts(caseDir)
    expect(metas.map(meta => meta.name).sort()).toEqual(['claims_draft', 'search_summary'])
    const claims = metas.find(meta => meta.name === 'claims_draft')
    if (claims === undefined) throw new Error('claims_draft artifact missing')
    await expect(getArtifact(caseDir, claims.ref)).resolves.toMatchObject({ text: '权利要求 1' })
    expect(await collector.flush()).toEqual([])
  })

  it('turns a write failure into a warning and keeps the run path alive', async () => {
    const caseDir = await makeCase()
    await writeFile(join(caseDir, 'artifacts'), 'blocker')
    const collector = createArtifactCollector({ caseDir, manifestId: 'patent_disclosure_v1', runId: 'run-1' })
    collector.onStageOutput('draft_claims', { claims_draft: '权利要求 1' })
    const warnings = await collector.flush()
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain('claims_draft 写入失败')
  })
})

describe('backfillArtifacts', () => {
  it('backfills the primary artifact from a resumed stage output and marks the source run', async () => {
    const caseDir = await makeCase()
    const warnings = await backfillArtifacts({
      caseDir,
      manifestId: 'patent_disclosure_v1',
      sourceRunId: 'case__patent_disclosure_v1',
      resumeFrom: resumeFrom([
        { stageId: 'draft_claims', strategy: 'chain', output: '权利要求 1', degraded: false, retries: 0 },
        { stageId: 'unknown', strategy: 'chain', output: '忽略', degraded: false, retries: 0 },
        { stageId: 'search', strategy: 'chain', output: '  ', degraded: false, retries: 0 },
      ]),
    })
    expect(warnings).toEqual([])
    const [meta] = await listArtifacts(caseDir)
    expect(meta).toMatchObject({
      name: 'claims_draft',
      stageId: 'draft_claims',
      manifestId: 'patent_disclosure_v1',
      runId: 'case__patent_disclosure_v1',
      recoveredFromRun: 'case__patent_disclosure_v1',
    })
  })

  it('reports a backfill failure without throwing', async () => {
    const caseDir = await makeCase()
    await writeFile(join(caseDir, 'artifacts'), 'blocker')
    const warnings = await backfillArtifacts({
      caseDir,
      manifestId: 'patent_disclosure_v1',
      sourceRunId: 'case__patent_disclosure_v1',
      resumeFrom: resumeFrom([
        { stageId: 'draft_claims', strategy: 'chain', output: '权利要求 1', degraded: false, retries: 0 },
      ]),
    })
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain('补采失败')
  })

  it('formats a non-Error backfill failure', async () => {
    const caseDir = await makeCase()
    const throwingStage: WorkflowStageResult = {
      stageId: 'draft_claims',
      strategy: 'chain',
      degraded: false,
      retries: 0,
      get output(): string {
        throw 'plain'
      },
    }
    const warnings = await backfillArtifacts({
      caseDir,
      manifestId: 'patent_disclosure_v1',
      sourceRunId: 'case__patent_disclosure_v1',
      resumeFrom: resumeFrom([throwingStage]),
    })
    expect(warnings).toEqual(['阶段 draft_claims 的制品 claims_draft 补采失败: plain'])
  })
})
